import type { LabelSuggestion, SceneContext } from '../types/vocab';

interface WorkerInitResult {
  type: 'init-result';
  id: number;
  ok: true;
  labelCount: number;
}

interface WorkerClassifyResult {
  type: 'classify-result';
  id: number;
  ok: true;
  suggestions: LabelSuggestion[];
  inferenceMs: number;
}

interface WorkerErrorResult {
  type: 'error';
  id: number;
  ok: false;
  message: string;
}

type WorkerResponse = WorkerInitResult | WorkerClassifyResult | WorkerErrorResult;

const MODEL_INPUT_SIZE = 256;
// FP32 MobileCLIP-S0 (~45.5 MB) avoids RepMixer INT8 quantization collapse and runs on WebGPU + WASM
const VISION_MODEL_URL =
  'https://huggingface.co/Xenova/mobileclip_s0/resolve/main/onnx/vision_model.onnx';

let workerInstance: Worker | null = null;
let ready = false;
let initPromise: Promise<number> | null = null;
let nextRequestId = 1;

const pendingRequests = new Map<
  number,
  {
    resolve: (res: WorkerInitResult | WorkerClassifyResult) => void;
    reject: (err: Error) => void;
  }
>();

let preprocessCanvas: HTMLCanvasElement | null = null;

function resolveLocalAsset(relPath: string): string {
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return new URL(`${normalizedBase}${relPath}`, window.location.href).href;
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

  const worker = new Worker(
    new URL('./mobileClipClassifier.worker.ts', import.meta.url),
    { type: 'module' }
  );

  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const data = event.data;
    const entry = pendingRequests.get(data.id);
    if (!entry) return;
    pendingRequests.delete(data.id);

    if (!data.ok) {
      entry.reject(new Error(data.message || 'MobileCLIP worker error'));
      return;
    }

    entry.resolve(data);
  };

  worker.onerror = (event: ErrorEvent) => {
    const msg = event.message || 'MobileCLIP worker crashed unexpectedly';
    ready = false;
    initPromise = null;
    workerInstance = null;
    rejectAllPending(msg);
  };

  workerInstance = worker;
  return worker;
}

export async function loadMobileClipClassifier(): Promise<number> {
  if (ready && workerInstance) return 1;

  if (!initPromise) {
    initPromise = (async () => {
      const worker = ensureWorker();
      const id = nextRequestId++;

      const res = await new Promise<WorkerInitResult>((resolve, reject) => {
        pendingRequests.set(id, {
          resolve: (r) => resolve(r as WorkerInitResult),
          reject,
        });
        worker.postMessage({
          type: 'init',
          id,
          visionModelUrl: VISION_MODEL_URL,
          vocabJsonUrl: resolveLocalAsset('models/mobileclip-vocab.json'),
          vocabBinUrl: resolveLocalAsset('models/mobileclip-vocab.bin'),
        });
      });

      ready = true;
      return res.labelCount;
    })().catch((err) => {
      initPromise = null;
      ready = false;
      throw err;
    });
  }

  return initPromise;
}

export function isMobileClipLoaded(): boolean {
  return ready && workerInstance !== null;
}

export function resetMobileClipClassifier(): void {
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  ready = false;
  initPromise = null;
  rejectAllPending('MobileCLIP worker reset');
}

export async function classifyWithMobileClip(
  source: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement,
  topK = 4,
  sceneContext: SceneContext = 'all'
): Promise<LabelSuggestion[]> {
  const { width: srcW, height: srcH } = getSourceSize(source);
  if (!srcW || !srcH) return [];

  await loadMobileClipClassifier();
  const worker = ensureWorker();

  if (!preprocessCanvas) {
    preprocessCanvas = document.createElement('canvas');
    preprocessCanvas.width = MODEL_INPUT_SIZE;
    preprocessCanvas.height = MODEL_INPUT_SIZE;
  }
  const ctx = preprocessCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  // Preserve full object shape without distortion: cover-crop nearly square inputs,
  // or neutral-pad tall/wide crops so ends (e.g., bulb socket, bottle cap) stay intact.
  const aspect = Math.max(srcW / srcH, srcH / srcW);
  if (aspect <= 1.35) {
    const side = Math.min(srcW, srcH);
    const sx = Math.floor((srcW - side) / 2);
    const sy = Math.floor((srcH - side) / 2);
    ctx.drawImage(source, sx, sy, side, side, 0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
  } else {
    const scale = Math.min(MODEL_INPUT_SIZE / srcW, MODEL_INPUT_SIZE / srcH);
    const newW = Math.round(srcW * scale);
    const newH = Math.round(srcH * scale);
    const padX = Math.floor((MODEL_INPUT_SIZE - newW) / 2);
    const padY = Math.floor((MODEL_INPUT_SIZE - newH) / 2);
    ctx.fillStyle = 'rgb(128, 128, 128)';
    ctx.fillRect(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
    ctx.drawImage(source, 0, 0, srcW, srcH, padX, padY, newW, newH);
  }

  const imageData = ctx.getImageData(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
  const rgbaBuffer = imageData.data.buffer;

  const id = nextRequestId++;
  const res = await new Promise<WorkerClassifyResult>((resolve, reject) => {
    pendingRequests.set(id, {
      resolve: (r) => resolve(r as WorkerClassifyResult),
      reject,
    });
    worker.postMessage(
      {
        type: 'classify',
        id,
        rgbaBuffer,
        inputSize: MODEL_INPUT_SIZE,
        topK,
        sceneContext,
      },
      [rgbaBuffer]
    );
  });

  return res.suggestions;
}
