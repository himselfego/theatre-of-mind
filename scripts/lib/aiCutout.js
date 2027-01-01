// Lazy-loaded in-browser AI portrait background removal powered by Transformers.js + briaai/RMBG-1.4 (q8).
// Never loaded on startup and never loaded for players — only fetched on-demand when GM opens AI cutout.
// Model weights (~44 MB) are cached automatically by the browser after the first download.

const TRANSFORMERS_VERSION = "3.7.1";
const CDN_BASE = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${TRANSFORMERS_VERSION}/dist/`;
const CDN_ENTRY = `${CDN_BASE}transformers.web.min.js`;
const MODEL_ID = "briaai/RMBG-1.4";

const PROCESSOR_CONFIG = Object.freeze({
  do_normalize: true,
  do_pad: false,
  do_rescale: true,
  do_resize: true,
  image_mean: [0.5, 0.5, 0.5],
  feature_extractor_type: "ImageFeatureExtractor",
  image_std: [1, 1, 1],
  resample: 2,
  rescale_factor: 0.00392156862745098,
  size: { width: 1024, height: 1024 }
});

let runtimePromise = null;
let runtimeReady = false;

export function isAiModelReady() {
  return runtimeReady;
}

async function loadAiRuntime(onProgress) {
  if (runtimePromise) return runtimePromise;

  runtimePromise = (async () => {
    onProgress?.({ stage: "library", percent: 0 });
    const transformers = await import(/* webpackIgnore: true */ CDN_ENTRY);
    const { AutoModel, AutoProcessor, RawImage, env } = transformers;

    env.allowLocalModels = false;
    if (env.backends?.onnx?.wasm) {
      env.backends.onnx.wasm.wasmPaths = CDN_BASE;
      env.backends.onnx.wasm.proxy = false;
      if (!globalThis.crossOriginIsolated) {
        env.backends.onnx.wasm.numThreads = 1;
      }
    }

    onProgress?.({ stage: "model", percent: 2 });

    const fileProgress = new Map();
    const handleProgress = info => {
      if (!info) return;
      if (info.status === "progress" && info.file) {
        const pct = Number.isFinite(info.progress)
          ? info.progress
          : (info.total > 0 ? (info.loaded / info.total) * 100 : 0);
        fileProgress.set(info.file, Math.max(0, Math.min(100, pct)));
        const values = Array.from(fileProgress.values());
        const avg = values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
        onProgress?.({ stage: "model", percent: Math.round(avg) });
      }
    };

    const [model, processor] = await Promise.all([
      AutoModel.from_pretrained(MODEL_ID, {
        config: { model_type: "custom" },
        dtype: "q8",
        device: "wasm",
        progress_callback: handleProgress
      }),
      AutoProcessor.from_pretrained(MODEL_ID, {
        config: PROCESSOR_CONFIG
      })
    ]);

    runtimeReady = true;
    return { model, processor, RawImage };
  })();

  try {
    return await runtimePromise;
  } catch (error) {
    runtimePromise = null;
    runtimeReady = false;
    throw error;
  }
}

/**
 * Predict a full-resolution soft alpha matte (Uint8Array, length = width * height, values 0..255)
 * for an HTMLCanvasElement containing the source portrait.
 */
export async function predictAiAlphaMask(canvas, { onProgress = null } = {}) {
  const { model, processor, RawImage } = await loadAiRuntime(onProgress);

  onProgress?.({ stage: "infer", percent: 100 });
  // Yield one paint frame so the status message updates before WASM inference blocks briefly.
  await new Promise(resolve => requestAnimationFrame(() => resolve()));

  const image = RawImage.fromCanvas(canvas).rgb();
  const { pixel_values } = await processor(image);
  const { output } = await model({ input: pixel_values });

  const rawMask = output[0].mul(255).to("uint8");
  const resized = await RawImage.fromTensor(rawMask).resize(image.width, image.height);
  const total = image.width * image.height;
  const stride = Math.max(1, resized.channels || Math.round(resized.data.length / total));

  if (stride === 1 && resized.data.length === total) {
    return new Uint8Array(resized.data);
  }
  const alpha = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    alpha[i] = resized.data[i * stride];
  }
  return alpha;
}
