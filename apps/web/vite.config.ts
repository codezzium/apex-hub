import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const hub = process.env.APEX_HUB_DEV_TARGET ?? "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [react()],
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
