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
      "/identities": "http://127.0.0.1:8061",
      "/ws": { target: "ws://127.0.0.1:8061", ws: true },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
  test: {
    environment: "jsdom",
    globals: true,
    // Node ships its own global localStorage, and vitest's jsdom environment
    // makes window === globalThis, so Node's shadows jsdom's and every test
    // sees whatever Node decided. Turning it off hands storage back to jsdom,
    // which gives each worker its own in-memory Storage. The alternative,
    // --localstorage-file, is sqlite-backed and every worker would share one
    // file: concurrent writes race for the lock and the loser fails whichever
    // test it happened to be running, and state survives between runs.
    poolOptions: {
      forks: { execArgv: ["--no-experimental-webstorage"] },
      threads: { execArgv: ["--no-experimental-webstorage"] },
    },
    setupFiles: ["./src/test/setup.ts"],
  },
});
