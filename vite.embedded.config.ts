import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

export default defineConfig({
  plugins: [
    solid(),
    {
      name: "embedded-license",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "LICENSE", source: readFileSync("LICENSE") });
      },
    },
  ],
  build: {
    target: "es2020",
    outDir: "embedded/dist",
    lib: { entry: "src/embedded/index.tsx", formats: ["es"], fileName: "index", cssFileName: "viewer" },
    rolldownOptions: { external: /^solid-js(\/|$)/ },
  },
});
