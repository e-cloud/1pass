/**
 * 统一构建：v1 → v0 → 根入口，产出可直接静态托管的 dist/。
 *
 * Stage 3：根入口收敛为“版本选择页”，不再生成也不再注册根 Service Worker。
 *
 * dist/
 *   index.html, styles.css, app.js, pwa.html, build-meta.json, favicon.ico
 *   v0/...  （Legacy 子应用，独立 SW、独立缓存命名空间）
 *   v1/...  （Modern 子应用，独立 SW、独立缓存命名空间）
 *
 * 明确不产出：dist/sw.js（历史根 SW 由页面在新版首次加载时退役）。
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dirSize, writeText } from "./lib/fsx.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const SITE = path.join(ROOT, "site");
const V1_DIR = path.join(ROOT, "v1");
const V0_DIR = path.join(ROOT, "v0");
const V0_DIST = path.join(V0_DIR, "dist");

/** 根入口文件（显式清单：任何额外文件都应先在此登记，避免误发布）。 */
const ROOT_FILES = ["index.html", "styles.css", "app.js", "pwa.html"];
/** 原样拷贝的入口文件；index.html 走构建号注入。 */
const ROOT_COPY_FILES = ROOT_FILES.filter((file) => file !== "index.html");

function makeId(envValue) {
  const provided = (envValue ?? "").trim();
  if (provided) return provided;
  // 只返回时间戳令牌；缓存名前缀由使用方拼接（onepass-v1-<ts>），
  // 避免出现 onepass-v1-v1-<ts> 这类双前缀。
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

// ---- 1. 子应用构建 ----
await run("npm", ["--prefix", V1_DIR, "run", "build"], {
  env: { ...process.env, ONEPASS_V1_BUILD_ID: v1BuildId },
});
if (!(await readdir(path.join(V1_DIR, "dist"))).length) throw new Error("v1/dist 为空");

await run(process.execPath, [path.join(ROOT, "scripts", "build-v0.mjs")], { shell: false });
if (!(await readdir(V0_DIST)).length) throw new Error("v0/dist 为空");

// ---- 2. 组装 dist/ ----
await rm(DIST, { recursive: true, force: true });
await mkdir(DIST, { recursive: true });
await cp(path.join(V1_DIR, "dist"), path.join(DIST, "v1"), { recursive: true });
await cp(V0_DIST, path.join(DIST, "v0"), { recursive: true });

for (const file of ROOT_COPY_FILES) {
  await cp(path.join(SITE, file), path.join(DIST, file));
}

// index.html 注入构建号：旧 0.5.x 根 SW 按完整 URL 预缓存 ./app.js 与 ./styles.css，
// 带查询串的引用可以绕过旧缓存，保证入口脚本与样式按新版本加载。
const indexSource = await readFileSync(path.join(SITE, "index.html"), "utf8");
if (!indexSource.includes("__BUILD_ID__")) {
  throw new Error("site/index.html 缺少 __BUILD_ID__ 占位符：入口资源必须带构建号");
}
await writeText(path.join(DIST, "index.html"), indexSource.replaceAll("__BUILD_ID__", buildId));
await cp(path.join(V1_DIR, "dist", "favicon.ico"), path.join(DIST, "favicon.ico"));

// 根 SW 必须不存在：这是 Stage 3 的结构性约束，防止模板/旧逻辑被重新引入。
if (existsSync(path.join(DIST, "sw.js"))) {
  throw new Error("dist/sw.js 不应存在：根入口已不再注册 Service Worker");
}

// ---- 3. 构建元数据 ----
const sizeOf = async (rel) => (await stat(path.join(DIST, rel))).size;
const meta = {
  schemaVersion: 2,
  buildId,
  v1BuildId,
  v0Version,
  builtAt: new Date().toISOString(),
  // 根入口不注册 SW；两个子应用各自管理自己的命名空间。
  serviceWorker: {
    root: "none",
    v1: `onepass-v1-${v1BuildId}`,
    v0: "onepass-v0-*",
  },
  entry: {
    root: "/",
    v0: "/v0/",
    v1: "/v1/",
    legacyPwa: "/pwa.html",
  },
  sizes: {
    rootIndexBytes: await sizeOf("index.html"),
    rootAppBytes: await sizeOf("app.js"),
    rootStylesBytes: await sizeOf("styles.css"),
    rootPwaBytes: await sizeOf("pwa.html"),
    v1AssetsBytes: await dirSize(path.join(DIST, "v1", "assets")),
    v0TotalBytes: await dirSize(path.join(DIST, "v0")),
  },
};
await writeText(path.join(DIST, "build-meta.json"), JSON.stringify(meta, null, 2) + "\n");

// ---- 4. 汇总 ----
console.log(`[site] build ok · root SW=none · v1 cache=onepass-v1-${v1BuildId}`);
const entries = await readdir(DIST, { recursive: true, withFileTypes: true });
const fileCount = entries.filter((entry) => entry.isFile()).length;
const dirCount = entries.length - fileCount;
console.log(`[site] dist ${fileCount} 个文件 / ${dirCount} 个目录 · 见 dist/build-meta.json`);
