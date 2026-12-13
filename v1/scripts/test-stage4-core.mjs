/**
 * Stage 4 核心逻辑测试运行器。
 *
 * v1 使用 Vite 8 + Rolldown，仓库里没有 esbuild/ts-node；这里用 Vite 的 SSR 构建把
 * scripts/stage4-core-entry.ts 打成一个 Node ESM 包再执行，避免为测试额外引入运行时依赖。
 */
import { build } from "vite";
import { mkdir, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const outDir = path.join(root, "node_modules/.cache/stage4-core");
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

await build({
  configFile: false,
  root,
  logLevel: "error",
  build: {
    ssr: "scripts/stage4-core-entry.ts",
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

const entry = path.join(outDir, "entry.mjs");
await import(pathToFileURL(entry).href);
