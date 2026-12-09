import type { DetectedObject, RawMatchHint } from '../types/vocab';

interface ActiveTrack {
  trackId: number;
  label: string;
  bbox: [number, number, number, number];
  emaScore: number;
  peakScore: number;
  hits: number;
  misses: number;
  confirmed: boolean;
}

export interface TrackerUpdateOptions {
  minConfidence: number;
  highConfidence: number;
  /** Minimum raw score allowed to promote a persistent 3+ frame track (used for OIV7). */
  persistentFloor: number;
  /** Number of overlapping frames required to promote a below-threshold persistent object. */
  persistentHitsRequired: number;
  /** When true, tracks boxes purely by IoU overlap regardless of class flicker (Boxes-Only mode). */
  classAgnostic?: boolean;
}

export interface TrackerUpdateResult {
  confirmed: DetectedObject[];
  stabilizingHint: RawMatchHint | null;
}

export function computeBboxIoU(
  a: [number, number, number, number],
  b: [number, number, number, number]
): number {
  const ax2 = a[0] + a[2];
  const ay2 = a[1] + a[3];
  const bx2 = b[0] + b[2];
  const by2 = b[1] + b[3];

  const interX1 = Math.max(a[0], b[0]);
  const interY1 = Math.max(a[1], b[1]);
  const interX2 = Math.min(ax2, bx2);
  const interY2 = Math.min(ay2, by2);

  const interW = Math.max(0, interX2 - interX1);
  const interH = Math.max(0, interY2 - interY1);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;

  const areaA = Math.max(1, a[2] * a[3]);
  const areaB = Math.max(1, b[2] * b[3]);
  return interArea / (areaA + areaB - interArea);
}

/**
 * Multi-frame IoU object tracker with:
 * - EMA bounding-box & score smoothing (reduces box jitter)
 * - 3-tier confirmation (instant high-conf, 2-frame standard, 3-frame persistent low-conf)
 * - 2-frame coasting for already-confirmed tracks (prevents single-frame flicker)
 */
export class MultiFrameDetectionTracker {
  private tracks: ActiveTrack[] = [];
  private nextTrackId = 1;

  reset(): void {
    this.tracks = [];
  }

  getConfirmedSnapshot(): DetectedObject[] {
    return this.tracks
      .filter((t) => t.confirmed)
      .sort((a, b) => b.emaScore - a.emaScore)
      .map((t) => ({
        id: `track-${t.trackId}-${t.label}`,
        label: t.label,
        score: t.emaScore,
        bbox: [...t.bbox] as [number, number, number, number],
      }));
  }

  update(
    candidates: DetectedObject[],
    options: TrackerUpdateOptions
  ): TrackerUpdateResult {
    const matchedTrackIndices = new Set<number>();
    const matchedCandIndices = new Set<number>();

    // Greedy best-IoU matching (same-label in normal mode, label-agnostic in Boxes-Only mode)
    const pairs: Array<{ trackIdx: number; candIdx: number; iou: number }> = [];
    for (let ti = 0; ti < this.tracks.length; ti++) {
      const track = this.tracks[ti];
      for (let ci = 0; ci < candidates.length; ci++) {
        const cand = candidates[ci];
        if (!options.classAgnostic && track.label !== cand.label) continue;
        const iou = computeBboxIoU(track.bbox, cand.bbox);
        if (iou >= (options.classAgnostic ? 0.3 : 0.28)) {
          pairs.push({ trackIdx: ti, candIdx: ci, iou });
        }
      }
    }

    pairs.sort((a, b) => b.iou - a.iou);

    for (const pair of pairs) {
      if (matchedTrackIndices.has(pair.trackIdx) || matchedCandIndices.has(pair.candIdx)) {
        continue;
      }
      matchedTrackIndices.add(pair.trackIdx);
      matchedCandIndices.add(pair.candIdx);

      const track = this.tracks[pair.trackIdx];
      const cand = candidates[pair.candIdx];

      const boxAlpha = 0.55;
      track.bbox = [
        track.bbox[0] * (1 - boxAlpha) + cand.bbox[0] * boxAlpha,
        track.bbox[1] * (1 - boxAlpha) + cand.bbox[1] * boxAlpha,
        track.bbox[2] * (1 - boxAlpha) + cand.bbox[2] * boxAlpha,
        track.bbox[3] * (1 - boxAlpha) + cand.bbox[3] * boxAlpha,
      ];
      track.emaScore = track.emaScore * 0.45 + cand.score * 0.55;
      if (options.classAgnostic && cand.score >= track.peakScore) {
        track.label = cand.label;
      }
      track.peakScore = Math.max(track.peakScore * 0.96, cand.score);
      track.hits += 1;
      track.misses = 0;

      if (
        cand.score >= options.highConfidence ||
        (track.emaScore >= options.minConfidence && track.hits >= 2) ||
        (track.peakScore >= options.minConfidence && track.hits >= 2) ||
        (track.emaScore >= options.persistentFloor &&
          track.hits >= options.persistentHitsRequired)
      ) {
        track.confirmed = true;
      }
    }

    // Age unmatched tracks (keep confirmed tracks alive briefly to prevent blinking)
    for (let ti = 0; ti < this.tracks.length; ti++) {
      if (matchedTrackIndices.has(ti)) continue;
      const track = this.tracks[ti];
      track.misses += 1;
      track.emaScore *= 0.92;
    }

    this.tracks = this.tracks.filter((track) => {
      if (track.confirmed) return track.misses <= 2;
      // Allow 1 missed frame while accumulating hits so a steady low-confidence object
      // (e.g., 9%–14%) does not reset its counter on a single flickering frame.
      return track.misses <= 1;
    });

    // Spawn new tracks for unmatched candidates
    for (let ci = 0; ci < candidates.length; ci++) {
      if (matchedCandIndices.has(ci)) continue;
      const cand = candidates[ci];
      if (cand.score < options.persistentFloor) continue;

      const confirmed = cand.score >= options.highConfidence;
      this.tracks.push({
        trackId: this.nextTrackId++,
        label: cand.label,
        bbox: [...cand.bbox] as [number, number, number, number],
        emaScore: cand.score,
        peakScore: cand.score,
        hits: 1,
        misses: 0,
        confirmed,
      });
    }

    const confirmed: DetectedObject[] = this.tracks
      .filter((t) => t.confirmed)
      .sort((a, b) => b.emaScore - a.emaScore)
      .slice(0, 12)
      .map((t) => ({
        id: `track-${t.trackId}-${t.label}`,
        label: t.label,
        // Keep displayed score honest, using smoothed EMA score
        score: Math.min(0.99, t.emaScore),
        bbox: [...t.bbox] as [number, number, number, number],
      }));

    let stabilizingHint: RawMatchHint | null = null;
    if (confirmed.length === 0) {
      const bestPending = this.tracks
        .filter((t) => !t.confirmed && t.misses === 0)
        .sort((a, b) => b.emaScore - a.emaScore)[0];
      if (bestPending && bestPending.emaScore >= options.persistentFloor) {
        stabilizingHint = {
          label: bestPending.label,
          score: bestPending.emaScore,
          reason: bestPending.emaScore >= options.minConfidence ? 'stabilizing' : 'below-threshold',
          bbox: [...bestPending.bbox] as [number, number, number, number],
        };
      }
    }

    return { confirmed, stabilizingHint };
  }
}

/**
 * When freezing a live camera frame, merges strong still detections with any
 * persistent tracked objects that still overlap a candidate on the frozen image.
 */
export function mergeFrozenStillDetections(
  stillObjects: DetectedObject[],
  stillCandidates: DetectedObject[],
  liveConfirmed: DetectedObject[],
  classAgnostic = false
): DetectedObject[] {
  if (liveConfirmed.length === 0) return stillObjects;

  const merged = [...stillObjects];

  for (const liveObj of liveConfirmed) {
    const alreadyPresent = merged.some(
      (obj) =>
        (classAgnostic || obj.label === liveObj.label) &&
        computeBboxIoU(obj.bbox, liveObj.bbox) >= 0.25
    );
    if (alreadyPresent) continue;

    // Look for a matching candidate on the frozen frame (even if slightly below minConfidence)
    const matchingCand = stillCandidates.find(
      (cand) =>
        (classAgnostic || cand.label === liveObj.label) &&
        computeBboxIoU(cand.bbox, liveObj.bbox) >= 0.25
    );
    if (matchingCand) {
      merged.push({
        ...matchingCand,
        id: liveObj.id,
        score: Math.max(matchingCand.score, liveObj.score),
      });
    }
  }

  return merged.sort((a, b) => b.score - a.score).slice(0, 12);
}
