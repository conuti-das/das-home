/**
 * Builds the standalone Lovelace card `das-home-insights.js`.
 *
 *   pnpm build:lovelace   ->  dist-lovelace/das-home-insights.js
 *
 * Single ES module, no React, no prince-ui, no external imports, so it can be
 * served from /config/www (or by HACS) and loaded as a dashboard resource.
 */
import { defineConfig } from "vite";
import { resolve } from "path";

export default defineConfig({
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
    },
  },
  build: {
    outDir: "dist-lovelace",
    emptyOutDir: true,
    sourcemap: false,
    target: "es2020",
    lib: {
      entry: resolve(__dirname, "src/lovelace/insights/index.ts"),
      formats: ["es"],
      fileName: () => "das-home-insights.js",
    },
  },
});
