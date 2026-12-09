// Bundles the camera depth worker (and Transformers.js) into public/depth-worker.js.
// The model weights and the ONNX runtime's .wasm files are fetched by the phone at run time and cached.
import { build } from "esbuild";
await build({
  entryPoints: ["workers/depth.worker.ts"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  outfile: "public/depth-worker.js",
  logLevel: "warning",
});
