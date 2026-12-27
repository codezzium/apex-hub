import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const hub = process.env.APEX_HUB_DEV_TARGET ?? "http://127.0.0.1:8080";

const PDF_PARTS = ["cmaps", "iccs", "standard_fonts", "wasm"] as const;

function pdfParts(): Plugin {
  return {
    name: "pdf-parts",
    apply: "build",
    generateBundle() {
      const chat = createRequire(new URL("../../packages/web/chat/package.json", import.meta.url));
      const manifest = chat.resolve("pdfjs-dist/package.json");
      const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version: string };
      for (const part of PDF_PARTS) {
        const folder = join(dirname(manifest), part);
        for (const name of readdirSync(folder)) {
          this.emitFile({
            type: "asset",
            fileName: `assets/pdf-${version}/${part}/${name}`,
            source: readFileSync(join(folder, name)),
          });
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfParts()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: hub, changeOrigin: false },
      "/health": hub,
      "/ws": { target: hub, ws: true },
    },
  },
  worker: { format: "es" },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    modulePreload: { polyfill: false },
    rolldownOptions: { input: ["index.html", "open.html"] },
  },
});
