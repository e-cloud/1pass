/**
 * Stage 3 §七：把 release/onepass-<ver>-<buildId>/ 打成可分发归档。
 *
 * 用法：node scripts/release/archive.mjs [--dir=release/onepass-0.5.1-xxxx]
 *
 * 输出：同名 .zip（Windows bsdtar 支持；Linux 上若 tar 不支持 zip 会自动跳过并提示）
 *       与同名 .tar.gz（跨平台必产出）。
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = new Map(
  process.argv
    .slice(2)
    .filter((item) => item.startsWith("--"))
    .map((item) => {
      const [key, ...rest] = item.slice(2).split("=");
      return [key, rest.join("=")];
    }),
);

const releaseRoot = path.resolve(ROOT, args.get("dir") ? path.dirname(args.get("dir")) : "release");
let target = args.get("dir") ? path.resolve(ROOT, args.get("dir")) : "";
if (!target) {
  const entries = (await readdir(releaseRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("onepass-") && !entry.name.startsWith("onepass-verify"))
    .map((entry) => entry.name)
    .sort();
  if (entries.length === 0) throw new Error("release/ 下没有 onepass-* 目录，请先运行 package.mjs");
  target = path.join(releaseRoot, entries.at(-1));
}
const name = path.basename(target);

function run(command, commandArgs) {
  const result = spawnSync(command, commandArgs, { cwd: releaseRoot, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`${command} ${commandArgs.join(" ")} 失败：${(result.stderr || result.stdout || "").trim()}`);
  }
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

const archives = [];
const zipPath = path.join(releaseRoot, `${name}.zip`);
const zip = spawnSync("tar", ["-a", "-c", "-f", `${name}.zip`, name], { cwd: releaseRoot, encoding: "utf8" });
if (zip.status === 0) archives.push(zipPath);
else console.warn(`[archive] 跳过 zip（tar 不支持 zip 归档）：${(zip.stderr || "").trim().slice(0, 200)}`);

const tgzPath = path.join(releaseRoot, `${name}.tar.gz`);
run("tar", ["-czf", `${name}.tar.gz`, name]);
archives.push(tgzPath);

for (const file of archives) {
  const info = await stat(file);
  const digest = sha256(await readFile(file));
  console.log(`[archive] ${path.relative(ROOT, file)} · ${(info.size / 1024).toFixed(1)} KiB · sha256 ${digest}`);
}
