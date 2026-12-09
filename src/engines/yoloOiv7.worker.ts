/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/webgpu';
import { OIV7_BROAD_LABELS, OIV7_CLASSES } from '../data/oiv7Classes';
import type { DetectedObject, RawMatchHint } from '../types/vocab';

export type YoloProvider = 'webgpu' | 'wasm';

interface InitRequest {
  type: 'init';
  id: number;
  modelUrl: string;
}

interface DetectRequest {
  type: 'detect';
  id: number;
  rgbaBuffer: ArrayBuffer;
  inputSize: number;
  srcW: number;
  srcH: number;
  padX: number;
  padY: number;
  scale: number;
  minScore: number;
  trackingFloor: number;
  hideBroadLabels: boolean;
  maxResults: number;
}

type WorkerRequest = InitRequest | DetectRequest;

interface InitSuccessResponse {
  type: 'init-result';
  id: number;
  ok: true;
  provider: YoloProvider;
}

interface DetectSuccessResponse {
  type: 'detect-result';
  id: number;
  ok: true;
  objects: DetectedObject[];
  trackCandidates: DetectedObject[];
  topRawHint: RawMatchHint | null;
  provider: YoloProvider;
  inferenceMs: number;
}

interface ErrorResponse {
  type: 'error';
  id: number;
  ok: false;
  message: string;
}

type WorkerResponse = InitSuccessResponse | DetectSuccessResponse | ErrorResponse;

const ORT_WASM_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const IS_BROAD_CLASS_INDEX = OIV7_CLASSES.map((label) => OIV7_BROAD_LABELS.has(label));

let session: ort.InferenceSession | null = null;
let activeProvider: YoloProvider = 'wasm';
let loadedModelUrl: string | null = null;
let reusableTensorData: Float32Array | null = null;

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

function toDetectedObjects(boxes: RawCandidate[]): DetectedObject[] {
  return boxes.map((box, idx) => ({
    id: `oiv7-${box.classIndex}-${idx}-${Math.round(box.x1)}-${Math.round(box.y1)}`,
    label: box.label,
    score: box.score,
    bbox: [box.x1, box.y1, box.x2 - box.x1, box.y2 - box.y1],
  }));
}

async function hasUsableWebGpu(): Promise<boolean> {
  try {
    const nav = self.navigator as Navigator & {
      gpu?: { requestAdapter?: () => Promise<unknown | null> };
    };
    if (!nav?.gpu?.requestAdapter) return false;
    const adapter = await nav.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

function configureOrtEnv(): void {
  ort.env.wasm.wasmPaths = ORT_WASM_CDN;
  // Single-threaded WASM works everywhere (including GitHub Pages without COOP/COEP headers)
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;
  ort.env.logLevel = 'error';
}

async function createSessionWithProvider(
  modelUrl: string,
  provider: YoloProvider
): Promise<ort.InferenceSession> {
  configureOrtEnv();
  return ort.InferenceSession.create(modelUrl, {
    executionProviders: [provider],
    graphOptimizationLevel: 'all',
  });
}

async function ensureSession(modelUrl: string): Promise<YoloProvider> {
  if (session && loadedModelUrl === modelUrl) {
    return activeProvider;
  }

  if (session) {
    try {
      await session.release();
    } catch {
      // Ignore release errors
    }
    session = null;
  }

  const webGpuAvailable = await hasUsableWebGpu();
  if (webGpuAvailable) {
    try {
      session = await createSessionWithProvider(modelUrl, 'webgpu');
      activeProvider = 'webgpu';
      loadedModelUrl = modelUrl;
      return activeProvider;
    } catch (err) {
      console.warn('[YOLOv8 Worker] WebGPU session failed, falling back to WASM:', err);
    }
  }

  session = await createSessionWithProvider(modelUrl, 'wasm');
  activeProvider = 'wasm';
  loadedModelUrl = modelUrl;
  return activeProvider;
}

async function runInferenceWithFallback(inputTensor: ort.Tensor): Promise<ort.Tensor> {
  if (!session || !loadedModelUrl) {
    throw new Error('YOLOv8 session is not initialized.');
  }

  const inputName = session.inputNames[0] ?? 'images';
  const outputName = session.outputNames[0] ?? 'output0';

  try {
    const outputs = await session.run({ [inputName]: inputTensor });
    return outputs[outputName];
  } catch (err) {
    if (activeProvider === 'webgpu') {
      console.warn('[YOLOv8 Worker] WebGPU inference failed, recreating session on WASM:', err);
      try {
        await session.release();
      } catch {
        // Ignore release errors
      }
      session = await createSessionWithProvider(loadedModelUrl, 'wasm');
      activeProvider = 'wasm';
      const fallbackInputName = session.inputNames[0] ?? 'images';
      const fallbackOutputName = session.outputNames[0] ?? 'output0';
      const outputs = await session.run({ [fallbackInputName]: inputTensor });
      return outputs[fallbackOutputName];
    }
    throw err;
  }
}

async function handleDetect(req: DetectRequest): Promise<DetectSuccessResponse> {
  const start = performance.now();

  const rgba = new Uint8ClampedArray(req.rgbaBuffer);
  const planeSize = req.inputSize * req.inputSize;
  if (!reusableTensorData || reusableTensorData.length !== 3 * planeSize) {
    reusableTensorData = new Float32Array(3 * planeSize);
  }

  const inputArr = reusableTensorData;
  const gOffset = planeSize;
  const bOffset = planeSize * 2;
  const inv255 = 1 / 255;

  for (let i = 0; i < planeSize; i++) {
    const p = i * 4;
    inputArr[i] = rgba[p] * inv255;
    inputArr[gOffset + i] = rgba[p + 1] * inv255;
    inputArr[bOffset + i] = rgba[p + 2] * inv255;
  }

  const inputTensor = new ort.Tensor('float32', inputArr, [
    1,
    3,
    req.inputSize,
    req.inputSize,
  ]);

  const outputTensor = await runInferenceWithFallback(inputTensor);
  const data = outputTensor.data as Float32Array;
  const [, numChannels, numAnchors] = outputTensor.dims; // [1, 605, 4725]
  const numClasses = numChannels - 4;

  const rawFloor = Math.min(0.08, req.trackingFloor);
  const strongCandidates: RawCandidate[] = [];
  const trackingPool: RawCandidate[] = [];
  let bestBelow: RawMatchHint | null = null;
  let bestFilteredBroad: RawMatchHint | null = null;

  for (let a = 0; a < numAnchors; a++) {
    let bestScore = rawFloor;
    let bestClass = -1;
    let bestBroadScore = req.minScore;
    let bestBroadClass = -1;

    for (let c = 0; c < numClasses; c++) {
      const score = data[(4 + c) * numAnchors + a];
      if (req.hideBroadLabels && IS_BROAD_CLASS_INDEX[c]) {
        // Track broad labels separately so a hidden broad label (e.g., "cosmetics" 50% or
        // "human hand" 60%) NEVER shadows a real specific object (e.g., "light bulb" 38%) on the same anchor!
        if (score >= bestBroadScore) {
          bestBroadScore = score;
          bestBroadClass = c;
        }
        continue;
      }
      if (score >= bestScore) {
        bestScore = score;
        bestClass = c;
      }
    }

    if (bestClass < 0 && bestBroadClass < 0) continue;

    const cx = data[a];
    const cy = data[numAnchors + a];
    const w = data[2 * numAnchors + a];
    const h = data[3 * numAnchors + a];

    const x1 = Math.max(0, (cx - w / 2 - req.padX) / req.scale);
    const y1 = Math.max(0, (cy - h / 2 - req.padY) / req.scale);
    const x2 = Math.min(req.srcW, (cx + w / 2 - req.padX) / req.scale);
    const y2 = Math.min(req.srcH, (cy + h / 2 - req.padY) / req.scale);
    if (x2 - x1 < 8 || y2 - y1 < 8) continue;

    if (bestBroadClass >= 0 && (!bestFilteredBroad || bestBroadScore > bestFilteredBroad.score)) {
      bestFilteredBroad = {
        label: OIV7_CLASSES[bestBroadClass] ?? `object-${bestBroadClass}`,
        score: bestBroadScore,
        reason: 'filtered-broad',
        bbox: [x1, y1, x2 - x1, y2 - y1],
      };
    }

    if (bestClass < 0) continue;

    const label = OIV7_CLASSES[bestClass] ?? `object-${bestClass}`;

    if (bestScore >= req.minScore) {
      const cand: RawCandidate = {
        classIndex: bestClass,
        label,
        score: bestScore,
        x1,
        y1,
        x2,
        y2,
      };
      strongCandidates.push(cand);
      trackingPool.push(cand);
    } else {
      if (bestScore >= req.trackingFloor) {
        trackingPool.push({
          classIndex: bestClass,
          label,
          score: bestScore,
          x1,
          y1,
          x2,
          y2,
        });
      }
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

  const finalStrong = applyNms(strongCandidates, req.maxResults);
  const finalTracking = applyNms(trackingPool, Math.max(req.maxResults, 14));

  const objects = toDetectedObjects(finalStrong);
  const trackCandidates = toDetectedObjects(finalTracking);

  let topRawHint: RawMatchHint | null = null;
  if (objects.length === 0) {
    if (bestBelow && (!bestFilteredBroad || bestBelow.score >= 0.14)) {
      topRawHint = bestBelow;
    } else {
      topRawHint = bestFilteredBroad ?? bestBelow;
    }
  }

  const inferenceMs = Math.round(performance.now() - start);
  return {
    type: 'detect-result',
    id: req.id,
    ok: true,
    objects,
    trackCandidates,
    topRawHint,
    provider: activeProvider,
    inferenceMs,
  };
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'init') {
      const provider = await ensureSession(msg.modelUrl);
      const res: WorkerResponse = {
        type: 'init-result',
        id: msg.id,
        ok: true,
        provider,
      };
      self.postMessage(res);
      return;
    }

    if (msg.type === 'detect') {
      const res = await handleDetect(msg);
      self.postMessage(res);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const res: ErrorResponse = {
      type: 'error',
      id: msg.id,
      ok: false,
      message,
    };
    self.postMessage(res);
  }
};
