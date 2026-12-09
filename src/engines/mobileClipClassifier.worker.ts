/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/webgpu';
import type { LabelSuggestion, SceneContext } from '../types/vocab';

interface InitRequest {
  type: 'init';
  id: number;
  visionModelUrl: string;
  vocabJsonUrl: string;
  vocabBinUrl: string;
}

interface ClassifyRequest {
  type: 'classify';
  id: number;
  rgbaBuffer: ArrayBuffer;
  inputSize: number;
  topK: number;
  sceneContext?: SceneContext;
}

type WorkerRequest = InitRequest | ClassifyRequest;

interface InitResult {
  type: 'init-result';
  id: number;
  ok: true;
  labelCount: number;
}

interface ClassifyResult {
  type: 'classify-result';
  id: number;
  ok: true;
  suggestions: LabelSuggestion[];
  inferenceMs: number;
}

interface ErrorResult {
  type: 'error';
  id: number;
  ok: false;
  message: string;
}

type WorkerResponse = InitResult | ClassifyResult | ErrorResult;

interface VocabMeta {
  modelId: string;
  dim: number;
  count: number;
  dtype: string;
  labels: string[];
  rooms?: string[][];
}

const ORT_WASM_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
// Softmax temperature over ~280 everyday labels calibrated for MobileCLIP-S0 cosine margins (~0.04-0.12)
const LOGIT_SCALE = 38;

let session: ort.InferenceSession | null = null;
let activeProvider: 'webgpu' | 'wasm' = 'wasm';
let loadedVisionUrl: string | null = null;
let vocabLabels: string[] = [];
let vocabRooms: string[][] = [];
let vocabEmbeddings: Float32Array | null = null;
let embeddingDim = 512;
let reusableInputTensor: Float32Array | null = null;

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

async function createVisionSession(modelUrl: string): Promise<ort.InferenceSession> {
  ort.env.wasm.wasmPaths = ORT_WASM_CDN;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = true;
  ort.env.logLevel = 'error';

  if (await hasUsableWebGpu()) {
    try {
      const s = await ort.InferenceSession.create(modelUrl, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all',
      });
      activeProvider = 'webgpu';
      return s;
    } catch (err) {
      console.warn('[MobileCLIP Worker] WebGPU init failed, falling back to WASM:', err);
    }
  }

  activeProvider = 'wasm';
  return ort.InferenceSession.create(modelUrl, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
}

async function ensureInitialized(req: InitRequest): Promise<number> {
  if (session && vocabEmbeddings && vocabLabels.length > 0 && loadedVisionUrl === req.visionModelUrl) {
    return vocabLabels.length;
  }

  // Fetch vocabulary metadata, embeddings, and initialize FP32 vision model in parallel
  const [metaRes, binRes, createdSession] = await Promise.all([
    fetch(req.vocabJsonUrl),
    fetch(req.vocabBinUrl),
    createVisionSession(req.visionModelUrl),
  ]);

  if (!metaRes.ok) {
    throw new Error(`Failed to load MobileCLIP vocabulary metadata (${metaRes.status})`);
  }
  if (!binRes.ok) {
    throw new Error(`Failed to load MobileCLIP vocabulary embeddings (${binRes.status})`);
  }

  const meta = (await metaRes.json()) as VocabMeta;
  const binBuffer = await binRes.arrayBuffer();
  const embeds = new Float32Array(binBuffer);

  if (embeds.length !== meta.count * meta.dim) {
    throw new Error(
      `MobileCLIP embedding size mismatch: expected ${meta.count * meta.dim}, got ${embeds.length}`
    );
  }

  vocabLabels = meta.labels;
  vocabRooms = meta.rooms ?? [];
  vocabEmbeddings = embeds;
  embeddingDim = meta.dim;
  session = createdSession;
  loadedVisionUrl = req.visionModelUrl;
  return vocabLabels.length;
}

async function handleClassify(req: ClassifyRequest): Promise<ClassifyResult> {
  if (!session || !vocabEmbeddings || vocabLabels.length === 0) {
    throw new Error('MobileCLIP classifier is not initialized.');
  }

  const start = performance.now();
  const rgba = new Uint8ClampedArray(req.rgbaBuffer);
  const planeSize = req.inputSize * req.inputSize;
  if (!reusableInputTensor || reusableInputTensor.length !== 3 * planeSize) {
    reusableInputTensor = new Float32Array(3 * planeSize);
  }

  // MobileCLIP-S2 preprocessor: RGB rescaled to 0..1 (do_normalize: false)
  const inputArr = reusableInputTensor;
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

  let rawEmbed: Float32Array;
  try {
    const inputName = session.inputNames[0] ?? 'pixel_values';
    const outputName = session.outputNames[0] ?? 'image_embeds';
    const outputs = await session.run({ [inputName]: inputTensor });
    rawEmbed = outputs[outputName].data as Float32Array;
  } catch (err) {
    if (activeProvider === 'webgpu' && loadedVisionUrl) {
      console.warn('[MobileCLIP Worker] WebGPU run failed, falling back to WASM:', err);
      session = await ort.InferenceSession.create(loadedVisionUrl, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      activeProvider = 'wasm';
      const inputName = session.inputNames[0] ?? 'pixel_values';
      const outputName = session.outputNames[0] ?? 'image_embeds';
      const outputs = await session.run({ [inputName]: inputTensor });
      rawEmbed = outputs[outputName].data as Float32Array;
    } else {
      throw err;
    }
  }

  // L2-normalize image embedding
  let normSq = 0;
  for (let d = 0; d < embeddingDim; d++) {
    normSq += rawEmbed[d] * rawEmbed[d];
  }
  const invNorm = 1 / Math.max(Math.sqrt(normSq), 1e-8);
  const imgVec = new Float32Array(embeddingDim);
  for (let d = 0; d < embeddingDim; d++) {
    imgVec[d] = rawEmbed[d] * invNorm;
  }

  // Filter indices by active scene/room context (eliminates outdoor/vehicle noise indoors!)
  const count = vocabLabels.length;
  const scene = req.sceneContext ?? 'all';
  const eligibleIndices: number[] = [];
  if (scene !== 'all' && vocabRooms.length === count) {
    for (let i = 0; i < count; i++) {
      if (vocabRooms[i]?.includes(scene)) {
        eligibleIndices.push(i);
      }
    }
  }
  if (eligibleIndices.length === 0) {
    for (let i = 0; i < count; i++) eligibleIndices.push(i);
  }

  // Cosine similarity against eligible precomputed vocabulary embeddings
  const sims = new Float32Array(count);
  let maxSim = -Infinity;

  for (let k = 0; k < eligibleIndices.length; k++) {
    const i = eligibleIndices[k];
    const offset = i * embeddingDim;
    let dot = 0;
    for (let d = 0; d < embeddingDim; d++) {
      dot += imgVec[d] * vocabEmbeddings[offset + d];
    }
    sims[i] = dot;
    if (dot > maxSim) maxSim = dot;
  }

  // Temperature-scaled softmax over top-32 eligible candidates
  eligibleIndices.sort((a, b) => sims[b] - sims[a]);

  const poolSize = Math.min(32, eligibleIndices.length);
  const expScores = new Float32Array(poolSize);
  let sumExp = 0;
  for (let i = 0; i < poolSize; i++) {
    const s = Math.exp((sims[eligibleIndices[i]] - maxSim) * LOGIT_SCALE);
    expScores[i] = s;
    sumExp += s;
  }

  const suggestions: LabelSuggestion[] = [];
  const limit = Math.min(req.topK, poolSize);
  for (let i = 0; i < limit; i++) {
    const idx = eligibleIndices[i];
    const prob = sumExp > 0 ? expScores[i] / sumExp : 0;
    // Only return meaningful matches after the top-1 match
    if (i > 0 && prob < 0.03) break;
    suggestions.push({
      label: vocabLabels[idx],
      score: Math.min(0.99, Math.max(0.01, prob)),
      source: 'classifier',
    });
  }

  return {
    type: 'classify-result',
    id: req.id,
    ok: true,
    suggestions,
    inferenceMs: Math.round(performance.now() - start),
  };
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'init') {
      const labelCount = await ensureInitialized(msg);
      const res: WorkerResponse = {
        type: 'init-result',
        id: msg.id,
        ok: true,
        labelCount,
      };
      self.postMessage(res);
      return;
    }

    if (msg.type === 'classify') {
      const res = await handleClassify(msg);
      self.postMessage(res);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const res: ErrorResult = {
      type: 'error',
      id: msg.id,
      ok: false,
      message,
    };
    self.postMessage(res);
  }
};
