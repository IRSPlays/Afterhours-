// Run before `next dev` and `next build`:
//  1. bundles the camera depth worker (and Transformers.js) into public/depth-worker.js;
//  2. writes the offline service worker public/sw.js with this build's version and file list.
// The model weights and the ONNX runtime's .wasm files are fetched by the phone at run time and cached.
import { build } from "esbuild";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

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

const files = [];
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (!/\.md$|^sw\.js$/.test(f)) files.push("/" + relative("public", p).split("\\").join("/"));
  }
};
walk("public");
const list = ["/", "/manifest.webmanifest", ...files.sort()];
const version = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
writeFileSync(
  "public/sw.js",
  readFileSync("scripts/sw.template.js", "utf8").replace("__VERSION__", version).replace("__PRECACHE__", JSON.stringify(list)),
);
console.log(`service worker ${version}: ${list.length} files to keep offline`);
