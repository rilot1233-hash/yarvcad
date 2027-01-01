import { brotliCompressSync, constants } from "node:zlib";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const assetsDir = "dist/assets";
const maxAssetBytes = 25 * 1024 * 1024;

if (!statSync("dist", { throwIfNoEntry: false }) || !statSync(assetsDir, { throwIfNoEntry: false })) {
  throw new Error("Vite output directory not found. WASM compression was not run.");
}

const wasmFiles = readdirSync(assetsDir).filter((name) => name.endsWith(".wasm"));
if (wasmFiles.length === 0) {
  throw new Error("No .wasm files found in dist/assets; refusing to deploy without the CAD kernel.");
}

for (const name of wasmFiles) {
  const path = join(assetsDir, name);
  const original = readFileSync(path);
  const compressed = brotliCompressSync(original, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 11,
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_GENERIC
    }
  });

  if (compressed.byteLength > maxAssetBytes) {
    throw new Error(
      `Compressed ${name} is still ${(compressed.byteLength / 1024 / 1024).toFixed(2)} MiB; Cloudflare's 25 MiB asset limit would still reject it.`
    );
  }

  writeFileSync(path, compressed);
  console.log(
    `Compressed ${name}: ${(original.byteLength / 1024 / 1024).toFixed(2)} MiB -> ${(compressed.byteLength / 1024 / 1024).toFixed(2)} MiB`
  );
}
