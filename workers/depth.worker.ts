// Camera depth model, run off the main thread. Bundled to public/depth-worker.js by scripts/build-worker.mjs.
// Input: a small RGBA copy of the camera picture (exactly what's on screen). Output: relative inverse
// depth per pixel (bigger = closer); lib/camdepth.ts turns it into metres using the floor.
import { AutoModel, Tensor, env } from "@huggingface/transformers";

env.allowLocalModels = false;
const MODEL = "onnx-community/depth-anything-v2-small";
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

type Try = { device: "webgpu" | "wasm"; dtype: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let model: any = null;
const post = (m: unknown, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);

function halfToFloat(h: number) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7c00) >> 10, f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -1 : 1) * Infinity;
  return (s ? -1 : 1) * 2 ** (e - 15) * (1 + f / 1024);
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.type === "init") {
    for (const t of m.tries as Try[]) {
      try {
        model = await AutoModel.from_pretrained(MODEL, {
          device: t.device,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          dtype: t.dtype as any,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          progress_callback: (p: any) => {
            if (p.status === "progress" && p.file?.endsWith(".onnx")) post({ type: "progress", loaded: p.loaded, total: p.total });
          },
        });
        post({ type: "ready", device: t.device, dtype: t.dtype });
        return;
      } catch (err) {
        post({ type: "warn", text: `${t.device}/${t.dtype}: ${String(err).slice(0, 200)}` });
      }
    }
    post({ type: "fail" });
    return;
  }
  if (m.type === "run" && model) {
    const { w, h, px, id } = m as { w: number; h: number; px: Uint8ClampedArray; id: number };
    const n = w * h;
    const f = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) {
      f[i] = (px[i * 4] / 255 - MEAN[0]) / STD[0];
      f[n + i] = (px[i * 4 + 1] / 255 - MEAN[1]) / STD[1];
      f[2 * n + i] = (px[i * 4 + 2] / 255 - MEAN[2]) / STD[2];
    }
    const t0 = performance.now();
    try {
      const out = await model({ pixel_values: new Tensor("float32", f, [1, 3, h, w]) });
      const d = out.predicted_depth;
      const dims: number[] = d.dims;
      const H = dims[dims.length - 2], W = dims[dims.length - 1];
      let data: Float32Array;
      if (d.data instanceof Float32Array) data = new Float32Array(d.data);
      else if (d.data instanceof Uint16Array) {
        data = new Float32Array(d.data.length);
        for (let i = 0; i < data.length; i++) data[i] = halfToFloat(d.data[i]);
      } else data = Float32Array.from(d.data as ArrayLike<number>);
      post({ type: "depth", id, w: W, h: H, data, ms: performance.now() - t0 }, [data.buffer]);
    } catch (err) {
      post({ type: "error", id, text: String(err).slice(0, 200) });
    }
  }
};
