import { useCallback, useEffect, useState } from 'react';
import {
  FilesetResolver,
  ImageClassifier,
  ObjectDetector,
} from '@mediapipe/tasks-vision';
import type {
  DetectedObject,
  DetectionRunResult,
  InferenceBackend,
  LabelSuggestion,
  RawMatchHint,
  SceneContext,
} from '../types/vocab';
import { cleanModelLabel } from '../data/cocoDictionary';
import {
  detectWithYoloOiv7,
  getYoloOiv7Provider,
  isYoloOiv7Loaded,
  loadYoloOiv7Session,
  resetYoloOiv7Session,
} from '../engines/yoloOiv7';
import {
  classifyWithMobileClip,
  isMobileClipLoaded,
  loadMobileClipClassifier,
} from '../engines/mobileClipClassifier';

export type DetectorEngine = 'yolo-oiv7' | 'mediapipe';
type DetectorStatus = 'idle' | 'loading' | 'ready' | 'error';

const WASM_BASE_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm';
const OBJECT_DETECTOR_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/latest/efficientdet_lite2.tflite';
const IMAGE_CLASSIFIER_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_classifier/efficientnet_lite2/int8/1/efficientnet_lite2.tflite';

type VisionFileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;

let sharedVisionPromise: Promise<VisionFileset> | null = null;
let sharedDetectorPromise: Promise<ObjectDetector> | null = null;
let sharedDetectorInstance: ObjectDetector | null = null;
let sharedClassifierPromise: Promise<ImageClassifier> | null = null;
let sharedClassifierInstance: ImageClassifier | null = null;

let reusableFrameCanvas: HTMLCanvasElement | null = null;

function getVisionFileset(): Promise<VisionFileset> {
  if (!sharedVisionPromise) {
    sharedVisionPromise = FilesetResolver.forVisionTasks(WASM_BASE_URL);
  }
  return sharedVisionPromise;
}

async function createMediaPipeDetector(vision: VisionFileset): Promise<ObjectDetector> {
  return await ObjectDetector.createFromOptions(vision, {
    runningMode: 'IMAGE',
    maxResults: 10,
    scoreThreshold: 0.12,
    baseOptions: {
      modelAssetPath: OBJECT_DETECTOR_MODEL_URL,
      delegate: 'CPU',
    },
  });
}

async function createMediaPipeClassifier(vision: VisionFileset): Promise<ImageClassifier> {
  return await ImageClassifier.createFromOptions(vision, {
    runningMode: 'IMAGE',
    maxResults: 5,
    scoreThreshold: 0.08,
    baseOptions: {
      modelAssetPath: IMAGE_CLASSIFIER_MODEL_URL,
      delegate: 'CPU',
    },
  });
}

async function loadSharedMediaPipeDetector(): Promise<ObjectDetector> {
  if (sharedDetectorInstance) return sharedDetectorInstance;
  if (!sharedDetectorPromise) {
    sharedDetectorPromise = (async () => {
      const vision = await getVisionFileset();
      const detector = await createMediaPipeDetector(vision);
      sharedDetectorInstance = detector;
      return detector;
    })();
  }
  return sharedDetectorPromise;
}

async function loadSharedClassifier(): Promise<ImageClassifier> {
  if (sharedClassifierInstance) return sharedClassifierInstance;
  if (!sharedClassifierPromise) {
    sharedClassifierPromise = (async () => {
      const vision = await getVisionFileset();
      const classifier = await createMediaPipeClassifier(vision);
      sharedClassifierInstance = classifier;
      return classifier;
    })();
  }
  return sharedClassifierPromise;
}

function prepareInputCanvas(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement
): { input: HTMLImageElement | HTMLCanvasElement; scaleX: number; scaleY: number } | null {
  if (source instanceof HTMLVideoElement) {
    const vw = source.videoWidth;
    const vh = source.videoHeight;
    if (!vw || !vh) return null;

    const maxDim = 960;
    const scale = Math.min(1, maxDim / Math.max(vw, vh));
    const cw = Math.round(vw * scale);
    const ch = Math.round(vh * scale);

    if (!reusableFrameCanvas) {
      reusableFrameCanvas = document.createElement('canvas');
    }
    if (reusableFrameCanvas.width !== cw || reusableFrameCanvas.height !== ch) {
      reusableFrameCanvas.width = cw;
      reusableFrameCanvas.height = ch;
    }
    const ctx = reusableFrameCanvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, cw, ch);

    return {
      input: reusableFrameCanvas,
      scaleX: vw / cw,
      scaleY: vh / ch,
    };
  }

  return { input: source, scaleX: 1, scaleY: 1 };
}

export function useObjectDetector(initialEngine: DetectorEngine = 'yolo-oiv7') {
  const [engine, setEngine] = useState<DetectorEngine>(initialEngine);
  const [status, setStatus] = useState<DetectorStatus>(() => {
    if (initialEngine === 'yolo-oiv7') {
      return isYoloOiv7Loaded() ? 'ready' : 'loading';
    }
    return sharedDetectorInstance ? 'ready' : 'loading';
  });
  const [classifierReady, setClassifierReady] = useState<boolean>(
    Boolean(isMobileClipLoaded() || sharedClassifierInstance)
  );
  const [backend, setBackend] = useState<InferenceBackend | null>(() => {
    if (initialEngine === 'yolo-oiv7') return getYoloOiv7Provider();
    return sharedDetectorInstance ? 'mediapipe' : null;
  });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    const init = async () => {
      setError(null);
      try {
        if (engine === 'yolo-oiv7') {
          if (!isYoloOiv7Loaded()) setStatus('loading');
          const provider = await loadYoloOiv7Session();
          if (!active) return;
          setBackend(provider);
          setStatus('ready');
        } else {
          if (!sharedDetectorInstance) setStatus('loading');
          await loadSharedMediaPipeDetector();
          if (!active) return;
          setBackend('mediapipe');
          setStatus('ready');
        }
      } catch (err) {
        console.error(`Failed to load ${engine} detector:`, err);
        if (engine === 'yolo-oiv7') {
          resetYoloOiv7Session();
        } else {
          sharedDetectorPromise = null;
          sharedVisionPromise = null;
        }
        if (active) {
          setStatus('error');
          setError(
            engine === 'yolo-oiv7'
              ? 'Could not load YOLOv8 Open Images (601 classes). Try retrying or switch to MediaPipe (80 classes).'
              : 'Could not load MediaPipe EfficientDet-Lite2. Check your connection and try again.'
          );
        }
      }
    };

    init();
    return () => {
      active = false;
    };
  }, [engine]);

  // Gently preload MobileCLIP-S2 in its background worker once the primary detector is ready
  // so the first "Identify Center" or box-tap refinement responds immediately.
  useEffect(() => {
    if (status !== 'ready' || isMobileClipLoaded()) return;
    let active = true;
    const timer = window.setTimeout(() => {
      loadMobileClipClassifier()
        .then(() => {
          if (active) setClassifierReady(true);
        })
        .catch((err) => {
          console.warn('MobileCLIP background preload skipped (will fallback if needed):', err);
        });
    }, 1200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [status]);

  const detect = useCallback(
    async (
      source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
      minScore = 0.2,
      hideBroadLabels = true
    ): Promise<DetectionRunResult> => {
      if (engine === 'yolo-oiv7') {
        const res = await detectWithYoloOiv7(source, {
          minScore,
          trackingFloor: Math.max(0.08, Math.min(minScore, minScore * 0.45)),
          hideBroadLabels,
          maxResults: 12,
        });
        if (res.provider) {
          setBackend((prev) => (prev === res.provider ? prev : res.provider!));
        }
        return res;
      }

      const prepared = prepareInputCanvas(source);
      if (!prepared) return { objects: [], topRawHint: null, trackCandidates: [] };

      const detector = sharedDetectorInstance ?? (await loadSharedMediaPipeDetector());
      const result = detector.detect(prepared.input);
      const rawDetections = result.detections ?? [];

      const mapped: DetectedObject[] = [];
      const trackCandidates: DetectedObject[] = [];
      let bestBelow: RawMatchHint | null = null;

      for (let i = 0; i < rawDetections.length; i++) {
        const det = rawDetections[i];
        const topCat = det.categories?.[0];
        const box = det.boundingBox;
        if (!topCat || !box) continue;

        const rawName = (topCat.categoryName || topCat.displayName || '').trim();
        if (!rawName) continue;

        const x = box.originX * prepared.scaleX;
        const y = box.originY * prepared.scaleY;
        const w = box.width * prepared.scaleX;
        const h = box.height * prepared.scaleY;
        if (w < 8 || h < 8) continue;

        const candidateObj: DetectedObject = {
          id: `mp-${rawName}-${i}-${Math.round(x)}-${Math.round(y)}`,
          label: rawName,
          score: topCat.score,
          bbox: [x, y, w, h],
        };

        if (topCat.score >= minScore) {
          mapped.push(candidateObj);
          trackCandidates.push(candidateObj);
        } else {
          if (topCat.score >= Math.max(0.15, minScore * 0.5)) {
            trackCandidates.push(candidateObj);
          }
          if (!bestBelow || topCat.score > bestBelow.score) {
            bestBelow = {
              label: rawName,
              score: topCat.score,
              reason: 'below-threshold',
              bbox: [x, y, w, h],
            };
          }
        }
      }

      const objects = mapped.sort((a, b) => b.score - a.score);
      return {
        objects,
        trackCandidates: trackCandidates.sort((a, b) => b.score - a.score),
        topRawHint: objects.length === 0 ? bestBelow : null,
        provider: 'mediapipe',
      };
    },
    [engine]
  );

  const classifyImage = useCallback(
    async (
      source: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement,
      topK = 4,
      sceneContext: SceneContext = 'all'
    ): Promise<LabelSuggestion[]> => {
      // 1. Primary zero-shot classifier: MobileCLIP-S0 matched against our curated vocabulary
      try {
        const clipSuggestions = await classifyWithMobileClip(source, topK, sceneContext);
        setClassifierReady(true);
        if (clipSuggestions.length > 0) {
          return clipSuggestions;
        }
      } catch (err) {
        console.warn('MobileCLIP classification failed, falling back to MediaPipe 1K:', err);
      }

      // 2. Fallback: MediaPipe EfficientNet-Lite2 (1,000 ImageNet classes)
      const prepared = prepareInputCanvas(source);
      if (!prepared) return [];

      const classifier = sharedClassifierInstance ?? (await loadSharedClassifier());
      setClassifierReady(true);

      const result = classifier.classify(prepared.input);
      const categories = result.classifications?.[0]?.categories ?? [];

      const seen = new Set<string>();
      const suggestions: LabelSuggestion[] = [];

      for (const cat of categories) {
        const raw = (cat.displayName || cat.categoryName || '').trim();
        if (!raw) continue;
        const clean = cleanModelLabel(raw);
        const key = clean.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);

        suggestions.push({
          label: clean,
          score: cat.score,
          source: 'classifier',
        });

        if (suggestions.length >= topK) break;
      }

      return suggestions;
    },
    []
  );

  const retry = useCallback(() => {
    setError(null);
    setStatus('loading');
    if (engine === 'yolo-oiv7') {
      resetYoloOiv7Session();
      loadYoloOiv7Session()
        .then((provider) => {
          setBackend(provider);
          setStatus('ready');
        })
        .catch((err) => {
          console.error(err);
          resetYoloOiv7Session();
          setStatus('error');
          setError('Still unable to load YOLOv8 Open Images. You can switch to MediaPipe (80).');
        });
    } else {
      sharedVisionPromise = null;
      sharedDetectorPromise = null;
      sharedDetectorInstance = null;
      loadSharedMediaPipeDetector()
        .then(() => {
          setBackend('mediapipe');
          setStatus('ready');
        })
        .catch((err) => {
          console.error(err);
          sharedDetectorPromise = null;
          setStatus('error');
          setError('Still unable to load MediaPipe. Check your connection and try again.');
        });
    }
  }, [engine]);

  return { engine, setEngine, status, backend, classifierReady, error, detect, classifyImage, retry };
}
