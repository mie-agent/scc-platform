import { defineConfig } from "astro/config";

// Static site served by the Worker's assets binding. All dynamic data comes from /api/v1.
export default defineConfig({
  output: "static",
  outDir: "../dist",
  trailingSlash: "ignore",
  build: { format: "directory", inlineStylesheets: "never" },
  server: { port: 4321 },
  vite: {
    server: { proxy: { "/api": { target: "http://127.0.0.1:8787", ws: true } } },
  },
});
