/**
 * 把 reference/vectors/golden_vectors.json 复制到 public/vectors/，
 * 并写 manifest（源文件 SHA-256），供浏览器端 PoC 校验“加载的向量就是参考实现产物”。
 */
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const source = resolve(root, "../reference/vectors/golden_vectors.json");
const outDir = join(root, "public/vectors");
const target = join(outDir, "golden_vectors.json");

mkdirSync(outDir, { recursive: true });
const bytes = readFileSync(source);
copyFileSync(source, target);
const sha256 = createHash("sha256").update(bytes).digest("hex");
writeFileSync(
  join(outDir, "manifest.json"),
  `${JSON.stringify(
    {
      sourceRelativePath: "../reference/vectors/golden_vectors.json",
      sha256,
      bytes: bytes.length,
      generatedBy: "wasm-poc/scripts/copy-vectors.mjs",
    },
    null,
    2,
  )}\n`,
  "utf8",
);
console.log(`[copy-vectors] ${target}`);
console.log(`[copy-vectors] sha256=${sha256} bytes=${bytes.length}`);
