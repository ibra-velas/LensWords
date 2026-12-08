import * as ort from 'onnxruntime-web/wasm';
import { OIV7_BROAD_LABELS, OIV7_CLASSES } from '../data/oiv7Classes';
import type { DetectedObject, DetectionRunResult, RawMatchHint } from '../types/vocab';

const MODEL_INPUT_SIZE = 480;
const ORT_WASM_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

let sharedSession: ort.InferenceSession | null = null;
let sharedSessionPromise: Promise<ort.InferenceSession> | null = null;

let letterboxCanvas: HTMLCanvasElement | null = null;
let reusableTensorData: Float32Array | null = null;

function getModelUrl(): string {
  const base = import.meta.env.BASE_URL || '/';
  return `${base.endsWith('/') ? base : `${base}/`}models/yolov8n-oiv7.onnx`;
}

export async function loadYoloOiv7Session(): Promise<ort.InferenceSession> {
  if (sharedSession) return sharedSession;
  if (!sharedSessionPromise) {
    sharedSessionPromise = (async () => {
      ort.env.wasm.wasmPaths = ORT_WASM_CDN;
      // Single-threaded WASM works everywhere (including GitHub Pages without COOP/COEP headers)
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.simd = true;

      const session = await ort.InferenceSession.create(getModelUrl(), {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      sharedSession = session;
      return session;
    })();
  }
  return sharedSessionPromise;
}

export function resetYoloOiv7Session(): void {
  sharedSession = null;
  sharedSessionPromise = null;
}

export function isYoloOiv7Loaded(): boolean {
  return sharedSession !== null;
}

function getSourceSize(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement
): { width: number; height: number } {
  if (source instanceof HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  if (source instanceof HTMLImageElement) {
    return { width: source.naturalWidth, height: source.naturalHeight };
  }
  return { width: source.width, height: source.height };
}

interface RawCandidate {
  classIndex: number;
  label: string;
  score: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function computeIoU(a: RawCandidate, b: RawCandidate): number {
  const interX1 = Math.max(a.x1, b.x1);
  const interY1 = Math.max(a.y1, b.y1);
  const interX2 = Math.min(a.x2, b.x2);
  const interY2 = Math.min(a.y2, b.y2);

  const interW = Math.max(0, interX2 - interX1);
  const interH = Math.max(0, interY2 - interY1);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;

  const areaA = Math.max(1, (a.x2 - a.x1) * (a.y2 - a.y1));
  const areaB = Math.max(1, (b.x2 - b.x1) * (b.y2 - b.y1));
  return interArea / (areaA + areaB - interArea);
}

/**
 * Class-aware NMS + cross-class duplicate suppression (suppresses near-identical
 * overlapping boxes from OIV7 synonyms like Mug + Coffee cup on the exact same object).
 */
function applyNms(candidates: RawCandidate[], maxResults = 12): RawCandidate[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const kept: RawCandidate[] = [];

  for (const cand of sorted) {
    let suppressed = false;
    for (const prev of kept) {
      const iou = computeIoU(cand, prev);
      if (cand.classIndex === prev.classIndex && iou > 0.45) {
        suppressed = true;
        break;
      }
      if (iou > 0.78) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) {
      kept.push(cand);
      if (kept.length >= maxResults) break;
    }
  }

  return kept;
}

export async function detectWithYoloOiv7(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  options?: {
    minScore?: number;
    hideBroadLabels?: boolean;
    maxResults?: number;
  }
): Promise<DetectionRunResult> {
  const minScore = options?.minScore ?? 0.35;
  const hideBroadLabels = options?.hideBroadLabels ?? true;
  const maxResults = options?.maxResults ?? 12;

  const { width: srcW, height: srcH } = getSourceSize(source);
  if (!srcW || !srcH) return { objects: [], topRawHint: null };

  const session = await loadYoloOiv7Session();

  // 1. Letterbox source image onto 480x480 canvas (RGB 114 gray padding matching Ultralytics)
  if (!letterboxCanvas) {
    letterboxCanvas = document.createElement('canvas');
    letterboxCanvas.width = MODEL_INPUT_SIZE;
    letterboxCanvas.height = MODEL_INPUT_SIZE;
  }
  const ctx = letterboxCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { objects: [], topRawHint: null };

  const scale = Math.min(MODEL_INPUT_SIZE / srcW, MODEL_INPUT_SIZE / srcH);
  const newW = Math.round(srcW * scale);
  const newH = Math.round(srcH * scale);
  const padX = Math.floor((MODEL_INPUT_SIZE - newW) / 2);
  const padY = Math.floor((MODEL_INPUT_SIZE - newH) / 2);

  ctx.fillStyle = 'rgb(114, 114, 114)';
  ctx.fillRect(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
  ctx.drawImage(source, 0, 0, srcW, srcH, padX, padY, newW, newH);

  // 2. Pack RGBA pixels -> NCHW float32 [1, 3, 480, 480] normalized 0..1
  const imageData = ctx.getImageData(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE).data;
  const planeSize = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  if (!reusableTensorData || reusableTensorData.length !== 3 * planeSize) {
    reusableTensorData = new Float32Array(3 * planeSize);
  }
  const inputArr = reusableTensorData;
  const gOffset = planeSize;
  const bOffset = planeSize * 2;
  const inv255 = 1 / 255;

  for (let i = 0; i < planeSize; i++) {
    const p = i * 4;
    inputArr[i] = imageData[p] * inv255;
    inputArr[gOffset + i] = imageData[p + 1] * inv255;
    inputArr[bOffset + i] = imageData[p + 2] * inv255;
  }

  const inputTensor = new ort.Tensor('float32', inputArr, [
    1,
    3,
    MODEL_INPUT_SIZE,
    MODEL_INPUT_SIZE,
  ]);

  const inputName = session.inputNames[0] ?? 'images';
  const outputs = await session.run({ [inputName]: inputTensor });
  const outputName = session.outputNames[0] ?? 'output0';
  const outputTensor = outputs[outputName];

  const data = outputTensor.data as Float32Array;
  const [, numChannels, numAnchors] = outputTensor.dims; // [1, 605, 4725]
  const numClasses = numChannels - 4;

  // 3. Decode anchors -> candidate boxes above minScore + track best raw match hint
  const candidates: RawCandidate[] = [];
  const rawFloor = 0.08;
  let bestBelow: RawMatchHint | null = null;
  let bestFilteredBroad: RawMatchHint | null = null;

  for (let a = 0; a < numAnchors; a++) {
    let bestScore = rawFloor;
    let bestClass = -1;

    for (let c = 0; c < numClasses; c++) {
      const score = data[(4 + c) * numAnchors + a];
      if (score >= bestScore) {
        bestScore = score;
        bestClass = c;
      }
    }

    if (bestClass < 0) continue;

    const label = OIV7_CLASSES[bestClass] ?? `object-${bestClass}`;
    const cx = data[a];
    const cy = data[numAnchors + a];
    const w = data[2 * numAnchors + a];
    const h = data[3 * numAnchors + a];

    const x1 = Math.max(0, (cx - w / 2 - padX) / scale);
    const y1 = Math.max(0, (cy - h / 2 - padY) / scale);
    const x2 = Math.min(srcW, (cx + w / 2 - padX) / scale);
    const y2 = Math.min(srcH, (cy + h / 2 - padY) / scale);
    if (x2 - x1 < 8 || y2 - y1 < 8) continue;

    const isBroad = hideBroadLabels && OIV7_BROAD_LABELS.has(label);

    if (bestScore >= minScore) {
      if (isBroad) {
        if (!bestFilteredBroad || bestScore > bestFilteredBroad.score) {
          bestFilteredBroad = {
            label,
            score: bestScore,
            reason: 'filtered-broad',
            bbox: [x1, y1, x2 - x1, y2 - y1],
          };
        }
        continue;
      }

      candidates.push({
        classIndex: bestClass,
        label,
        score: bestScore,
        x1,
        y1,
        x2,
        y2,
      });
    } else if (!isBroad) {
      if (!bestBelow || bestScore > bestBelow.score) {
        bestBelow = {
          label,
          score: bestScore,
          reason: 'below-threshold',
          bbox: [x1, y1, x2 - x1, y2 - y1],
        };
      }
    }
  }

  const finalBoxes = applyNms(candidates, maxResults);

  const objects: DetectedObject[] = finalBoxes.map((box, idx) => ({
    id: `oiv7-${box.classIndex}-${idx}-${Math.round(box.x1)}-${Math.round(box.y1)}`,
    label: box.label,
    score: box.score,
    bbox: [box.x1, box.y1, box.x2 - box.x1, box.y2 - box.y1],
  }));

  let topRawHint: RawMatchHint | null = null;
  if (objects.length === 0) {
    // Prefer a specific object just below threshold if reasonably strong, otherwise show filtered broad match
    if (bestBelow && (!bestFilteredBroad || bestBelow.score >= 0.16)) {
      topRawHint = bestBelow;
    } else {
      topRawHint = bestFilteredBroad ?? bestBelow;
    }
  }

  return { objects, topRawHint };
}
