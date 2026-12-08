import { defineConfig } from "vite";

export default defineConfig({
  root: "client",
  build: { outDir: "../dist/client", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  server: {
    host: true,
    proxy: {
      "/api": { target: "http://localhost:8787" },
      "/ws": { target: "ws://localhost:8787", ws: true },
    },
  },
});
