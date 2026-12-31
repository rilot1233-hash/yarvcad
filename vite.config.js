import { defineConfig } from "vite";

export default defineConfig({
  assetsInclude: ["**/*.wasm"],
  optimizeDeps: {
    exclude: ["opencascade.js"]
  },
  build: {
    target: "esnext",
    assetsInlineLimit: 0
  }
});