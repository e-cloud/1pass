/**
 * 统一构建：v1 → v0 → 入口，产出可直接静态托管的 dist/。
 *
 * dist/
 *   index.html, styles.css, app.js, sw.js, build-meta.json, favicon.ico
 *   v0/...  （Legacy 子应用，独立 SW、独立缓存命名空间）
 *   v1/...  （Modern 子应用，独立 SW、独立缓存命名空间）
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dirSize, fillTokens, readText, writeText } from "./lib/fsx.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const V1_DIR = path.join(ROOT, "v1");
const V0_DIR = path.join(ROOT, "v0");

function makeId(envValue) {
  const provided = (envValue ?? "").trim();
  if (provided) return provided;
  // 只返回时间戳令牌；缓存名前缀由使用方拼接（onepass-root-/onepass-v1-），
  // 避免出现 onepass-root-root-<ts> 这类双前缀。
  return Date.now().toString(36);
}

function run(command, commandArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const shell = options.shell ?? process.platform === "win32";
    const child = spawn(command, commandArgs, { stdio: "inherit", ...options, shell });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${command} 退出码 ${code}`))));
  });
}

const buildId = makeId(process.env.ONEPASS_BUILD_ID);
const v1BuildId = makeId(process.env.ONEPASS_V1_BUILD_ID);
const v0Version = JSON.parse(readFileSync(path.join(V0_DIR, "package.json"), "utf8")).version;

console.log(`[site] buildId=${buildId} · v1BuildId=${v1BuildId} · v0Version=${v0Version}`);

await run("npm", ["--prefix", V1_DIR, "run", "build"], {
  env: { ...process.env, ONEPASS_V1_BUILD_ID: v1BuildId },
});
if (!(await readdir(path.join(V1_DIR, "dist"))).length) throw new Error("v1/dist 为空");

await run(process.execPath, [path.join(ROOT, "scripts", "build-v0.mjs")], { shell: false });

await rm(DIST, { recursive: true, force: true });
await mkdir(DIST, { recursive: true });
await cp(path.join(V1_DIR, "dist"), path.join(DIST, "v1"), { recursive: true });
await cp(path.join(V0_DIR, "dist"), path.join(DIST, "v0"), { recursive: true });

const entryIndex = fillTokens(await readText(path.join(ROOT, "site", "index.html")), {
  BUILD_ID: buildId,
  V1_BUILD_ID: v1BuildId,
  V0_VERSION: v0Version,
});
await writeText(path.join(DIST, "index.html"), entryIndex);
await cp(path.join(ROOT, "site", "styles.css"), path.join(DIST, "styles.css"));
await cp(path.join(ROOT, "site", "app.js"), path.join(DIST, "app.js"));
await cp(path.join(ROOT, "site", "pwa.html"), path.join(DIST, "pwa.html"));
await cp(path.join(V1_DIR, "dist", "favicon.ico"), path.join(DIST, "favicon.ico"));

const precache = ["./", "./index.html", "./styles.css", "./app.js", "./pwa.html", "./build-meta.json", "./favicon.ico"];
const swSource = fillTokens(await readText(path.join(ROOT, "site", "sw.template.js")), {
  BUILD_ID: buildId,
  PRECACHE: JSON.stringify(precache),
});
await writeText(path.join(DIST, "sw.js"), swSource);

const meta = {
  schemaVersion: 1,
  buildId,
  v1BuildId,
  v0Version,
  builtAt: new Date().toISOString(),
  caches: {
    root: `onepass-root-${buildId}`,
    v1: `onepass-v1-${v1BuildId}`,
    v0: "onepass-v0-*",
  },
  sizes: {
    rootIndexBytes: Buffer.byteLength(entryIndex),
    rootAppBytes: Buffer.byteLength(await readText(path.join(ROOT, "site", "app.js"))),
    v1AssetsBytes: await dirSize(path.join(DIST, "v1", "assets")),
    v0TotalBytes: await dirSize(path.join(DIST, "v0")),
  },
};
await writeText(path.join(DIST, "build-meta.json"), JSON.stringify(meta, null, 2) + "\n");

console.log(`[site] build ok · cache=onepass-root-${buildId}`);
const entries = await readdir(DIST, { recursive: true, withFileTypes: true });
const fileCount = entries.filter((entry) => entry.isFile()).length;
const dirCount = entries.length - fileCount;
console.log(`[site] dist ${fileCount} 个文件 / ${dirCount} 个目录 · 见 dist/build-meta.json`);
