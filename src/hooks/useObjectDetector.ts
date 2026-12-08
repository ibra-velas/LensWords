import { useCallback, useEffect, useState } from 'react';
import {
  FilesetResolver,
  ImageClassifier,
  ObjectDetector,
} from '@mediapipe/tasks-vision';
import type { DetectedObject, LabelSuggestion } from '../types/vocab';
import { cleanModelLabel } from '../data/cocoDictionary';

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

async function createDetectorWithFallback(vision: VisionFileset): Promise<ObjectDetector> {
  const baseOptions = {
    modelAssetPath: OBJECT_DETECTOR_MODEL_URL,
  };
  const commonOptions = {
    runningMode: 'IMAGE' as const,
    maxResults: 10,
    scoreThreshold: 0.25,
  };

  try {
    return await ObjectDetector.createFromOptions(vision, {
      ...commonOptions,
      baseOptions: { ...baseOptions, delegate: 'GPU' },
    });
  } catch (gpuErr) {
    console.warn('MediaPipe GPU delegate unavailable for ObjectDetector, falling back to CPU:', gpuErr);
    return await ObjectDetector.createFromOptions(vision, {
      ...commonOptions,
      baseOptions: { ...baseOptions, delegate: 'CPU' },
    });
  }
}

async function createClassifierWithFallback(vision: VisionFileset): Promise<ImageClassifier> {
  const baseOptions = {
    modelAssetPath: IMAGE_CLASSIFIER_MODEL_URL,
  };
  const commonOptions = {
    runningMode: 'IMAGE' as const,
    maxResults: 5,
    scoreThreshold: 0.08,
  };

  try {
    return await ImageClassifier.createFromOptions(vision, {
      ...commonOptions,
      baseOptions: { ...baseOptions, delegate: 'GPU' },
    });
  } catch (gpuErr) {
    console.warn('MediaPipe GPU delegate unavailable for ImageClassifier, falling back to CPU:', gpuErr);
    return await ImageClassifier.createFromOptions(vision, {
      ...commonOptions,
      baseOptions: { ...baseOptions, delegate: 'CPU' },
    });
  }
}

async function loadSharedDetector(): Promise<ObjectDetector> {
  if (sharedDetectorInstance) return sharedDetectorInstance;
  if (!sharedDetectorPromise) {
    sharedDetectorPromise = (async () => {
      const vision = await getVisionFileset();
      const detector = await createDetectorWithFallback(vision);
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
      const classifier = await createClassifierWithFallback(vision);
      sharedClassifierInstance = classifier;
      return classifier;
    })();
  }
  return sharedClassifierPromise;
}

/**
 * Converts a live video frame into a crisp offscreen canvas so MediaPipe IMAGE mode
 * runs uniformly across live video, frozen frames, and uploaded photos.
 */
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

export function useObjectDetector() {
  const [status, setStatus] = useState<DetectorStatus>(
    sharedDetectorInstance ? 'ready' : 'loading'
  );
  const [classifierReady, setClassifierReady] = useState<boolean>(
    Boolean(sharedClassifierInstance)
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    const init = async () => {
      try {
        if (!sharedDetectorInstance) {
          setStatus('loading');
        }
        await loadSharedDetector();
        if (!active) return;
        setStatus('ready');
        setError(null);

        // Preload the 1,000-class ImageClassifier quietly in the background
        loadSharedClassifier()
          .then(() => {
            if (active) setClassifierReady(true);
          })
          .catch((err) => {
            console.warn('Optional 1,000-class classifier failed to preload:', err);
          });
      } catch (err) {
        console.error('Failed to load MediaPipe EfficientDet-Lite2:', err);
        sharedDetectorPromise = null;
        sharedVisionPromise = null;
        if (active) {
          setStatus('error');
          setError(
            'Could not load the on-device MediaPipe AI model. Connect once to cache it for offline use.'
          );
        }
      }
    };

    init();
    return () => {
      active = false;
    };
  }, []);

  const detect = useCallback(
    async (
      source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
      minScore = 0.55
    ): Promise<DetectedObject[]> => {
      const prepared = prepareInputCanvas(source);
      if (!prepared) return [];

      const detector = sharedDetectorInstance ?? (await loadSharedDetector());
      const result = detector.detect(prepared.input);
      const rawDetections = result.detections ?? [];

      const mapped: DetectedObject[] = [];
      for (let i = 0; i < rawDetections.length; i++) {
        const det = rawDetections[i];
        const topCat = det.categories?.[0];
        const box = det.boundingBox;
        if (!topCat || !box || topCat.score < minScore) continue;

        const rawName = (topCat.categoryName || topCat.displayName || '').trim();
        if (!rawName) continue;

        const x = box.originX * prepared.scaleX;
        const y = box.originY * prepared.scaleY;
        const w = box.width * prepared.scaleX;
        const h = box.height * prepared.scaleY;
        if (w < 8 || h < 8) continue;

        mapped.push({
          id: `${rawName}-${i}-${Math.round(x)}-${Math.round(y)}`,
          label: rawName,
          score: topCat.score,
          bbox: [x, y, w, h],
        });
      }

      return mapped.sort((a, b) => b.score - a.score);
    },
    []
  );

  /**
   * Classifies a cropped object thumbnail or center frame using 1,000-class EfficientNet-Lite2
   * so objects outside the 80 COCO classes (glasses, headphones, mug, watch, pen, etc.) are recognized.
   */
  const classifyImage = useCallback(
    async (
      source: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement,
      topK = 4
    ): Promise<LabelSuggestion[]> => {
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
    sharedVisionPromise = null;
    sharedDetectorPromise = null;
    sharedDetectorInstance = null;
    sharedClassifierPromise = null;
    sharedClassifierInstance = null;
    setError(null);
    setStatus('loading');
    loadSharedDetector()
      .then(() => {
        setStatus('ready');
        loadSharedClassifier()
          .then(() => setClassifierReady(true))
          .catch(() => {});
      })
      .catch((err) => {
        console.error(err);
        sharedDetectorPromise = null;
        setStatus('error');
        setError('Still unable to load the model. Check your internet connection and try again.');
      });
  }, []);

  return { status, classifierReady, error, detect, classifyImage, retry };
}
