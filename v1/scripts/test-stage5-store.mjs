/**
 * Stage 5 定向测试运行器：同 test-stage4-core.mjs，用 Vite SSR 打包后执行。
 */
import { build } from "vite";
import { mkdir, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const outDir = path.join(root, "node_modules/.cache/stage5-store");
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

await build({
  configFile: false,
  root,
  logLevel: "error",
  build: {
    ssr: "scripts/stage5-store-entry.ts",
    outDir,
    emptyOutDir: true,
    minify: false,
    target: "node20",
    rollupOptions: {
      output: { format: "esm", entryFileNames: "entry.mjs", codeSplitting: false },
      external: ["vue"],
    },
  },
});

await import(pathToFileURL(path.join(outDir, "entry.mjs")).href);
