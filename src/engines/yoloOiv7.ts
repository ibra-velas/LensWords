import type { DetectedObject, DetectionRunResult, RawMatchHint } from '../types/vocab';

export type YoloProvider = 'webgpu' | 'wasm';

interface WorkerInitResult {
  type: 'init-result';
  id: number;
  ok: true;
  provider: YoloProvider;
}

interface WorkerDetectResult {
  type: 'detect-result';
  id: number;
  ok: true;
  objects: DetectedObject[];
  trackCandidates: DetectedObject[];
  topRawHint: RawMatchHint | null;
  provider: YoloProvider;
  inferenceMs: number;
}

interface WorkerErrorResult {
  type: 'error';
  id: number;
  ok: false;
  message: string;
}

type WorkerResponse = WorkerInitResult | WorkerDetectResult | WorkerErrorResult;

const MODEL_INPUT_SIZE = 640;

let workerInstance: Worker | null = null;
let sessionReady = false;
let initPromise: Promise<YoloProvider> | null = null;
let activeProvider: YoloProvider | null = null;
let nextRequestId = 1;

const pendingRequests = new Map<
  number,
  {
    resolve: (res: WorkerInitResult | WorkerDetectResult) => void;
    reject: (err: Error) => void;
  }
>();

let letterboxCanvas: HTMLCanvasElement | null = null;

function getAbsoluteModelUrl(): string {
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return new URL(`${normalizedBase}models/yolov8s-oiv7.onnx`, window.location.href).href;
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

function rejectAllPending(reason: string): void {
  const err = new Error(reason);
  for (const [, entry] of pendingRequests) {
    entry.reject(err);
  }
  pendingRequests.clear();
}

function ensureWorker(): Worker {
  if (workerInstance) return workerInstance;

  const worker = new Worker(new URL('./yoloOiv7.worker.ts', import.meta.url), {
    type: 'module',
  });

  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const data = event.data;
    const entry = pendingRequests.get(data.id);
    if (!entry) return;
    pendingRequests.delete(data.id);

    if (!data.ok) {
      entry.reject(new Error(data.message || 'YOLOv8 worker error'));
      return;
    }

    activeProvider = data.provider;
    entry.resolve(data);
  };

  worker.onerror = (event: ErrorEvent) => {
    const msg = event.message || 'YOLOv8 worker crashed unexpectedly';
    sessionReady = false;
    initPromise = null;
    workerInstance = null;
    rejectAllPending(msg);
  };

  workerInstance = worker;
  return worker;
}

export async function loadYoloOiv7Session(): Promise<YoloProvider> {
  if (sessionReady && activeProvider && workerInstance) {
    return activeProvider;
  }

  if (!initPromise) {
    initPromise = (async () => {
      const worker = ensureWorker();
      const id = nextRequestId++;
      const modelUrl = getAbsoluteModelUrl();

      const res = await new Promise<WorkerInitResult>((resolve, reject) => {
        pendingRequests.set(id, {
          resolve: (r) => resolve(r as WorkerInitResult),
          reject,
        });
        worker.postMessage({ type: 'init', id, modelUrl });
      });

      sessionReady = true;
      activeProvider = res.provider;
      return res.provider;
    })().catch((err) => {
      initPromise = null;
      sessionReady = false;
      throw err;
    });
  }

  return initPromise;
}

export function resetYoloOiv7Session(): void {
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  sessionReady = false;
  initPromise = null;
  activeProvider = null;
  rejectAllPending('YOLOv8 worker reset');
}

export function isYoloOiv7Loaded(): boolean {
  return sessionReady && workerInstance !== null;
}

export function getYoloOiv7Provider(): YoloProvider | null {
  return activeProvider;
}

export async function detectWithYoloOiv7(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  options?: {
    minScore?: number;
    trackingFloor?: number;
    hideBroadLabels?: boolean;
    maxResults?: number;
  }
): Promise<DetectionRunResult> {
  const minScore = options?.minScore ?? 0.2;
  const trackingFloor = options?.trackingFloor ?? Math.max(0.08, Math.min(minScore, minScore * 0.45));
  const hideBroadLabels = options?.hideBroadLabels ?? true;
  const maxResults = options?.maxResults ?? 12;

  const { width: srcW, height: srcH } = getSourceSize(source);
  if (!srcW || !srcH) return { objects: [], topRawHint: null, trackCandidates: [] };

  await loadYoloOiv7Session();
  const worker = ensureWorker();

  // Letterbox source image onto 640x640 canvas (RGB 114 gray padding matching Ultralytics)
  if (!letterboxCanvas) {
    letterboxCanvas = document.createElement('canvas');
    letterboxCanvas.width = MODEL_INPUT_SIZE;
    letterboxCanvas.height = MODEL_INPUT_SIZE;
  }
  const ctx = letterboxCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { objects: [], topRawHint: null, trackCandidates: [] };

  const scale = Math.min(MODEL_INPUT_SIZE / srcW, MODEL_INPUT_SIZE / srcH);
  const newW = Math.round(srcW * scale);
  const newH = Math.round(srcH * scale);
  const padX = Math.floor((MODEL_INPUT_SIZE - newW) / 2);
  const padY = Math.floor((MODEL_INPUT_SIZE - newH) / 2);

  ctx.fillStyle = 'rgb(114, 114, 114)';
  ctx.fillRect(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
  ctx.drawImage(source, 0, 0, srcW, srcH, padX, padY, newW, newH);

  // Zero-copy transfer of RGBA pixels to the Web Worker (tensor packing + inference + NMS run off-thread)
  const imageData = ctx.getImageData(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
  const rgbaBuffer = imageData.data.buffer;

  const id = nextRequestId++;
  const res = await new Promise<WorkerDetectResult>((resolve, reject) => {
    pendingRequests.set(id, {
      resolve: (r) => resolve(r as WorkerDetectResult),
      reject,
    });
    worker.postMessage(
      {
        type: 'detect',
        id,
        rgbaBuffer,
        inputSize: MODEL_INPUT_SIZE,
        srcW,
        srcH,
        padX,
        padY,
        scale,
        minScore,
        trackingFloor,
        hideBroadLabels,
        maxResults,
      },
      [rgbaBuffer]
    );
  });

  return {
    objects: res.objects,
    trackCandidates: res.trackCandidates,
    topRawHint: res.topRawHint,
    provider: res.provider,
    inferenceMs: res.inferenceMs,
  };
}
