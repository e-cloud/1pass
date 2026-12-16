#!/usr/bin/env node
/**
 * CI 门禁：构建产物 dist/ 的结构与内容校验。
 *
 * 覆盖：
 * 1. 三套产物齐全（根入口 / v1 / v0）；
 * 2. build-meta.json 的尺寸与磁盘实际一致（防止 meta 过期）；
 * 3. 模板 token 已全部替换（__CACHE_NAME__ 等不得残留）；
 * 4. 缓存命名空间符合约定（onepass-v1-* / onepass-v0*）；根入口不再有 Service Worker；
 * 5. /pwa.html 是保留 query/hash 的跳转页；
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
const EXPECTED_ROOT = ["app.js", "build-meta.json", "favicon.ico", "index.html", "pwa.html", "styles.css"].sort();
check("根入口文件集合", JSON.stringify(rootFiles) === JSON.stringify(EXPECTED_ROOT), rootFiles.join(", "));
check("根入口不产出 sw.js", !rels.includes("sw.js"));
const rootIndexHtml = readFileSync(path.join(DIST, "index.html"), "utf8");
check("根入口 index.html 不注册/更新 SW", !/serviceWorker\.register|serviceWorker\.ready/.test(rootIndexHtml));
check("根入口 index.html 内联历史根 SW 退役", rootIndexHtml.includes("getRegistrations") && rootIndexHtml.includes("unregister("));
check("v1 产物齐全", [
  "v1/index.html",
  "v1/sw.js",
  "v1/site.webmanifest",
  "v1/favicon.ico",
  "v1/favicon-16x16.png",
  "v1/favicon-32x32.png",
  "v1/apple-touch-icon.png",
  "v1/android-chrome-192x192.png",
  "v1/android-chrome-512x512.png",
  "v1/logo.svg",
].every((p) => rels.includes(p)), v1Files.length + " 个文件");
check("v1 不再包含旧 manifest/icons", !rels.includes("v1/manifest.webmanifest") && !rels.some((p) => p.startsWith("v1/icons/")), v1Files.filter((p) => p.includes("manifest") || p.startsWith("v1/icons/")).join(", "));
const v1IndexHtml = readFileSync(path.join(DIST, "v1/index.html"), "utf8");
check("v1 index 引用新图标与 site.webmanifest", v1IndexHtml.includes('href="./site.webmanifest"') && v1IndexHtml.includes("./favicon-32x32.png") && v1IndexHtml.includes("./apple-touch-icon.png"));
const v1Manifest = JSON.parse(readFileSync(path.join(DIST, "v1/site.webmanifest"), "utf8"));
check("v1 manifest 相对路径与图标齐全", v1Manifest.start_url === "./" && v1Manifest.icons.every((icon) => icon.src.startsWith("./") && rels.includes("v1/" + icon.src.slice(2))), JSON.stringify(v1Manifest.icons.map((icon) => icon.src)));
check("v1 manifest 安装身份为 /1pass/v1/", v1Manifest.id === "/1pass/v1/" && v1Manifest.scope === "./", JSON.stringify({ id: v1Manifest.id, scope: v1Manifest.scope }));
const v0Manifest = JSON.parse(readFileSync(path.join(DIST, "v0/manifest.json"), "utf8"));
check(
  "v0 manifest 显式安装身份为 /1pass/v0/pwa.html",
  v0Manifest.id === "/1pass/v0/pwa.html" && v0Manifest.start_url === "./pwa.html" && v0Manifest.scope === "./",
  JSON.stringify({ id: v0Manifest.id, start_url: v0Manifest.start_url, scope: v0Manifest.scope }),
);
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
  check("build-meta schemaVersion ≥ 2", meta.schemaVersion >= 2, String(meta.schemaVersion));
  const releaseVersion = JSON.parse(readFileSync(path.join(ROOT, "v1", "package.json"), "utf8")).version;
  check("build-meta 正式版本与 v1/package.json 一致", meta.version === releaseVersion, `${meta.version}/${releaseVersion}`);
  if (process.env.GITHUB_ACTIONS === "true") {
    const source = meta.source;
    check("build-meta 包含 CI 来源", Boolean(source && typeof source === "object"), JSON.stringify(source));
    if (source && typeof source === "object") {
      check(
        "build-meta CI 来源字段与运行环境一致",
        source.commit === process.env.GITHUB_SHA &&
          source.ref === process.env.GITHUB_REF &&
          source.event === process.env.GITHUB_EVENT_NAME &&
          source.repository === process.env.GITHUB_REPOSITORY &&
          source.runId === process.env.GITHUB_RUN_ID &&
          source.runAttempt === Number(process.env.GITHUB_RUN_ATTEMPT),
        JSON.stringify(source),
      );
    }
  }
  check("build-meta 构建号格式", /^[a-z0-9]{4,}$/.test(String(meta.buildId)) && /^[a-z0-9]{4,}$/.test(String(meta.v1BuildId)), `${meta.buildId}/${meta.v1BuildId}`);
  check("build-meta v0 版本", meta.v0Version === "0.5.2", String(meta.v0Version));
  check("build-meta 声明根入口无 SW", meta.serviceWorker?.root === "none", JSON.stringify(meta.serviceWorker));
  check("build-meta v1 缓存命名空间", meta.serviceWorker?.v1 === `onepass-v1-${meta.v1BuildId}`, String(meta.serviceWorker?.v1));
  check("build-meta v0 缓存命名空间", meta.serviceWorker?.v0 === "onepass-v0-*", String(meta.serviceWorker?.v0));
  check(
    "根入口资源引用带构建号",
    rootIndexHtml.includes(`./app.js?v=${meta.buildId}`) && rootIndexHtml.includes(`./styles.css?v=${meta.buildId}`),
    `buildId=${meta.buildId}`,
  );

  const sum = (list) => list.reduce((acc, p) => acc + statSync(path.join(DIST, p)).size, 0);
  const v1Assets = v1Files.filter((p) => p.startsWith("v1/assets/"));
  const actual = {
    rootIndexBytes: statSync(path.join(DIST, "index.html")).size,
    rootAppBytes: statSync(path.join(DIST, "app.js")).size,
    rootStylesBytes: statSync(path.join(DIST, "styles.css")).size,
    rootPwaBytes: statSync(path.join(DIST, "pwa.html")).size,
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

// 4. 缓存命名与内容（根入口无 SW，只校验两个子应用）
const v1Sw = readFileSync(path.join(DIST, "v1/sw.js"), "utf8");
check("v1 SW 缓存命名 onepass-v1-<buildId>",
  v1Sw.includes("onepass-v1-") && (meta ? v1Sw.includes(meta.v1BuildId) : true));

const v0Sw = readFileSync(path.join(DIST, "v0/sw.js"), "utf8");
check("v0 SW 缓存命名 onepass-v0*", v0Sw.includes("onepass-v0"));

// 5. 重定向页
const redirect = readFileSync(path.join(DIST, "pwa.html"), "utf8");
check("/pwa.html 用 location.replace 跳到 ./v0/pwa.html",
  redirect.includes("location.replace") && redirect.includes('"./v0/pwa.html"'));
check("/pwa.html 保留 query 与 hash",
  redirect.includes("location.search") && redirect.includes("location.hash"));
check("/pwa.html 仅用 noscript meta refresh 兜底",
  /<noscript>[\s\S]*?http-equiv="refresh"[\s\S]*?<\/noscript>/i.test(redirect) &&
    !/<meta[^>]*http-equiv="refresh"/i.test(redirect.replace(/<noscript>[\s\S]*?<\/noscript>/i, "")));

// 6. 卫生
check("无 sourcemap 文件", !files.some((f) => f.endsWith(".map")));

// 7. 生产卫生：Stage 4 的 E2E 诊断钩子与测试主密码不得进入生产产物
const codeFiles = files.filter((f) => TEXT.test(f) || f.endsWith(".js"));
const v1Code = codeFiles.filter((f) => rel(f).startsWith("v1/"));
const debugHits = v1Code.filter((f) => readFileSync(f, "utf8").includes("__onepassV1Debug")).map(rel);
check("生产产物无 E2E 诊断钩子 __onepassV1Debug", debugHits.length === 0, debugHits.slice(0, 3).join(", "));
const e2eSecretHits = codeFiles.filter((f) => readFileSync(f, "utf8").includes("test-only-master")).map(rel);
check("生产产物无 E2E 测试主密码", e2eSecretHits.length === 0, e2eSecretHits.slice(0, 3).join(", "));

const totalBytes = files.reduce((acc, f) => acc + statSync(f).size, 0);
console.log(`\n产物：根 ${rootFiles.length} / v1 ${v1Files.length} / v0 ${v0Files.length}，共 ${files.length} 个文件，${(totalBytes / 1024).toFixed(1)} KiB。`);

console.log(`\n产物校验：${passed} 项通过，${failures.length} 项失败。`);
if (failures.length > 0) {
  console.error(`失败项：${failures.join(" | ")}`);
  process.exit(1);
}
