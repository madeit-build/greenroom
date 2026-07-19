import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/health": "http://127.0.0.1:8061",
      "/session": "http://127.0.0.1:8061",
      "/presence": "http://127.0.0.1:8061",
      "/threads": "http://127.0.0.1:8061",
      "/bridge": "http://127.0.0.1:8061",
      "/agents": "http://127.0.0.1:8061",
      "/ws": { target: "ws://127.0.0.1:8061", ws: true },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    // Node's own experimental global `localStorage` (which Mantine's color-scheme
    // manager reads directly, not via `window.localStorage`) warns on every access
    // unless backed by a file. Silence it so test output stays pristine.
    poolOptions: {
      forks: { execArgv: ["--localstorage-file=.vitest-localstorage.db"] },
      threads: { execArgv: ["--localstorage-file=.vitest-localstorage.db"] },
    },
  },
});
