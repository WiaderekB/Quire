import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    outDir: "dist/cloud",
    emptyOutDir: true,
    license: { fileName: "CLOUD-LICENSES.md" },
    rolldownOptions: { input: "cloud.html" },
  },
});
