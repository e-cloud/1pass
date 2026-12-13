#!/usr/bin/env node
/**
 * CI 门禁：构建产物 dist/ 的结构与内容校验。
 *
 * 覆盖：
 * 1. 三套产物齐全（根入口 / v1 / v0）；
 * 2. build-meta.json 的尺寸与磁盘实际一致（防止 meta 过期）；
 * 3. 模板 token 已全部替换（__CACHE_NAME__ 等不得残留）；
 * 4. 缓存命名空间符合约定（onepass-root-* / onepass-v1-* / onepass-v0*）；
 * 5. /pwa.html 重定向页指向 ./v0/pwa.html；
 * 6. 不产生 sourcemap，产物不包含占位符。
 *
 * 用法：node scripts/ci/verify-dist.mjs
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIST = path.join(ROOT, "dist");
const failures = [];
let passed = 0;

function check(name, ok, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`[PASS] ${name}${detail ? `：${detail}` : ""}`);
  } else {
    failures.push(name);
    console.error(`[FAIL] ${name}${detail ? `：${detail}` : ""}`);
  }
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function rel(file) {
  return path.relative(DIST, file).split(path.sep).join("/");
}

check("dist/ 存在", existsSync(DIST), DIST);
if (!existsSync(DIST)) process.exit(1);

const files = walk(DIST);
const rels = files.map(rel);
const rootFiles = readdirSync(DIST, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort();
const v1Files = rels.filter((p) => p.startsWith("v1/"));
const v0Files = rels.filter((p) => p.startsWith("v0/"));

// 1. 结构
const EXPECTED_ROOT = ["app.js", "build-meta.json", "favicon.ico", "index.html", "pwa.html", "styles.css", "sw.js"].sort();
check("根入口文件集合", JSON.stringify(rootFiles) === JSON.stringify(EXPECTED_ROOT), rootFiles.join(", "));
check("v1 产物齐全", [
  "v1/index.html",
  "v1/sw.js",
  "v1/manifest.webmanifest",
  "v1/favicon.ico",
  "v1/icons/icon-192.png",
  "v1/icons/icon-310.png",
  "v1/icons/icon-512.png",
].every((p) => rels.includes(p)), v1Files.length + " 个文件");
check("v1 资产完整（worker / wasm / 主包 / 样式）",
  v1Files.some((p) => p.startsWith("v1/assets/worker-") && p.endsWith(".js")) &&
    v1Files.some((p) => p.startsWith("v1/assets/simd-") && p.endsWith(".wasm")) &&
    v1Files.some((p) => p.startsWith("v1/assets/no-simd-") && p.endsWith(".wasm")) &&
    v1Files.some((p) => p.startsWith("v1/assets/index-") && p.endsWith(".js")) &&
    v1Files.some((p) => p.startsWith("v1/assets/index-") && p.endsWith(".css")),
  v1Files.filter((p) => p.startsWith("v1/assets/")).join(", "));
check("v0 产物齐全", ["v0/index.html", "v0/sw.js", "v0/pwa.html"].every((p) => rels.includes(p)), v0Files.length + " 个文件");

// 2. build-meta
const metaPath = path.join(DIST, "build-meta.json");
check("build-meta.json 存在", existsSync(metaPath));
let meta = null;
if (existsSync(metaPath)) {
  meta = JSON.parse(readFileSync(metaPath, "utf8"));
  check("build-meta 字段", Boolean(meta.buildId && meta.v1BuildId && meta.v0Version && meta.builtAt && meta.sizes),
    JSON.stringify({ buildId: meta.buildId, v1BuildId: meta.v1BuildId, v0Version: meta.v0Version }));
  check("build-meta schemaVersion", meta.schemaVersion === 1, String(meta.schemaVersion));
  check("build-meta 构建号格式", /^[a-z0-9]{4,}$/.test(String(meta.buildId)) && /^[a-z0-9]{4,}$/.test(String(meta.v1BuildId)), `${meta.buildId}/${meta.v1BuildId}`);
  check("build-meta v0 版本", meta.v0Version === "0.5.1", String(meta.v0Version));

  const sum = (list) => list.reduce((acc, p) => acc + statSync(path.join(DIST, p)).size, 0);
  const v1Assets = v1Files.filter((p) => p.startsWith("v1/assets/"));
  const actual = {
    rootIndexBytes: statSync(path.join(DIST, "index.html")).size,
    rootAppBytes: statSync(path.join(DIST, "app.js")).size,
    v1AssetsBytes: sum(v1Assets),
    v0TotalBytes: sum(v0Files),
  };
  check("build-meta 尺寸与磁盘一致", Object.keys(actual).every((k) => meta.sizes[k] === actual[k]),
    JSON.stringify({ meta: meta.sizes, actual }));
}

// 3. token 残留
const TEXT = /\.(js|mjs|html|css|json|webmanifest)$/i;
const TOKENS = ["__CACHE_NAME__", "__PRECACHE__", "__BUILD_ID__", "__V1_BUILD_ID__", "__V1_VERSION__"];
const residue = [];
for (const file of files) {
  if (!TEXT.test(file)) continue;
  const text = readFileSync(file, "utf8");
  for (const token of TOKENS) if (text.includes(token)) residue.push(`${rel(file)}:${token}`);
}
check("模板 token 已全部替换", residue.length === 0, residue.slice(0, 5).join(", "));

// 4. 缓存命名与内容
const rootSw = readFileSync(path.join(DIST, "sw.js"), "utf8");
check("根 SW 缓存命名 onepass-root-<buildId>",
  rootSw.includes("onepass-root-") && (meta ? rootSw.includes(meta.buildId) : true));
check("根 SW 预缓存包含 build-meta/pwa/favicon",
  ["build-meta.json", "pwa.html", "favicon.ico"].every((p) => rootSw.includes(p)));

const v1Sw = readFileSync(path.join(DIST, "v1/sw.js"), "utf8");
check("v1 SW 缓存命名 onepass-v1-<buildId>",
  v1Sw.includes("onepass-v1-") && (meta ? v1Sw.includes(meta.v1BuildId) : true));

const v0Sw = readFileSync(path.join(DIST, "v0/sw.js"), "utf8");
check("v0 SW 缓存命名 onepass-v0*", v0Sw.includes("onepass-v0"));

// 5. 重定向页
const redirect = readFileSync(path.join(DIST, "pwa.html"), "utf8");
check("/pwa.html 指向 ./v0/pwa.html",
  redirect.includes('url=./v0/pwa.html') && redirect.includes('href="./v0/pwa.html"'));

// 6. 卫生
check("无 sourcemap 文件", !files.some((f) => f.endsWith(".map")));
const totalBytes = files.reduce((acc, f) => acc + statSync(f).size, 0);
console.log(`\n产物：根 ${rootFiles.length} / v1 ${v1Files.length} / v0 ${v0Files.length}，共 ${files.length} 个文件，${(totalBytes / 1024).toFixed(1)} KiB。`);

console.log(`\n产物校验：${passed} 项通过，${failures.length} 项失败。`);
if (failures.length > 0) {
  console.error(`失败项：${failures.join(" | ")}`);
  process.exit(1);
}
