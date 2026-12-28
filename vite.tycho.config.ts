import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { appVersion } from "./scripts/version.mjs";

export default defineConfig({
  plugins: [solid()],
  define: { __APP_VERSION__: JSON.stringify(appVersion()) },
  publicDir: false,
  build: {
    target: "es2022", outDir: "embedded/dist", emptyOutDir: false,
    lib: { entry: "src/tycho.tsx", formats: ["iife"], name: "CompareCraft", fileName: () => "desktop.js", cssFileName: "desktop" },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
