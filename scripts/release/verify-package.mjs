/**
 * Stage 3 §七：发行包自检。
 *
 * 1) 解包 .zip/.tar.gz 到 release/onepass-verify/；
 * 2) 逐条校验 SHA256SUMS.txt（任何不一致即失败）；
 * 3) 用 verify-production.mjs 在解包目录上跑“子路径 + 非隔离 + 在线/断网 GV-001”；
 * 4) 单独把 offline-v1/ 挂到 /1pass/v1/ 验证“仅 Modern 离线包”可用。
 *
 * 用法：node scripts/release/verify-package.mjs [--archive=release/xxx.zip]
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "../lib/browser.mjs";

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

const releaseRoot = path.join(ROOT, "release");
let archive = args.get("archive") ? path.resolve(ROOT, args.get("archive")) : "";
if (!archive) {
  const entries = (await readdir(releaseRoot)).filter((name) => /^onepass-.+\.(zip|tar\.gz)$/.test(name)).sort();
  if (entries.length === 0) throw new Error("release/ 下没有发行归档，请先运行 archive.mjs");
  archive = path.join(releaseRoot, entries.at(-1));
}

const verifyRoot = path.join(releaseRoot, "onepass-verify");
await rm(verifyRoot, { recursive: true, force: true });
await mkdir(verifyRoot, { recursive: true });

const extract = spawnSync("tar", ["-xf", archive], { cwd: verifyRoot, encoding: "utf8" });
if (extract.status !== 0) throw new Error(`解包失败：${(extract.stderr || "").trim()}`);
const unpacked = (await readdir(verifyRoot, { withFileTypes: true })).find((entry) => entry.isDirectory());
if (!unpacked) throw new Error("解包后没有目录");
const pkgRoot = path.join(verifyRoot, unpacked.name);

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? " · " + detail : ""}`);
  if (!ok) throw new Error(`断言失败：${name} ${detail}`);
}

// ---- 1. 校验和 ----
const sums = (await readFile(path.join(pkgRoot, "SHA256SUMS.txt"), "utf8"))
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line) => {
    const match = /^([0-9a-f]{64})\s{2}(.+)$/.exec(line);
    if (!match) throw new Error(`SHA256SUMS.txt 行格式错误：${line}`);
    return { digest: match[1], rel: match[2] };
  });
let bad = [];
for (const item of sums) {
  const actual = createHash("sha256").update(await readFile(path.join(pkgRoot, item.rel))).digest("hex");
  if (actual !== item.digest) bad.push(item.rel);
}
check("发行包 SHA256 全部一致", bad.length === 0, `${sums.length} 条，异常 ${bad.join(",")}`);

// ---- 2. 完整站点验收 ----
const siteResult = spawnSync(process.execPath, [
  path.join(ROOT, "scripts", "verify-production.mjs"),
  `--dist=${path.join(pkgRoot, "site")}`,
  "--base=/1pass",
  "--port=48130",
  `--out=${path.join(verifyRoot, "production_offline.json")}`,
], { cwd: ROOT, encoding: "utf8" });
if (siteResult.status !== 0) {
  console.error(siteResult.stdout);
  console.error(siteResult.stderr);
  throw new Error("解包站点的生产/离线验收失败");
}

// ---- 3. 仅 Modern 离线包 ----
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
};
const offlineRoot = path.join(verifyRoot, "offline-only");
await cp(path.join(pkgRoot, "offline-v1"), path.join(offlineRoot, "v1"), { recursive: true });
const server = createServer(async (request, response) => {
  try {
    let pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
    if (!pathname.startsWith("/1pass/")) {
      response.writeHead(404).end("not found");
      return;
    }
    pathname = pathname.slice("/1pass/".length);
    if (pathname.endsWith("/")) pathname += "index.html";
    const target = path.join(offlineRoot, pathname);
    if (!target.startsWith(offlineRoot)) {
      response.writeHead(403).end("forbidden");
      return;
    }
    const data = await readFile(target);
    response.writeHead(200, {
      "content-type": MIME[path.extname(target).toLowerCase()] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    response.end(data);
  } catch {
    response.writeHead(404).end("not found");
  }
});
await new Promise((resolve) => server.listen(48131, "127.0.0.1", resolve));

const { browser } = await launchBrowser();
let offlineOk = false;
try {
  const page = await browser.defaultBrowserContext().newPage();
  const failed = [];
  const consoleMsgs = [];
  page.on("console", (message) => consoleMsgs.push(`${message.type()}: ${message.text()}`.slice(0, 300)));
  page.on("pageerror", (error) => consoleMsgs.push(`pageerror: ${error.message}`.slice(0, 300)));
  page.on("requestfailed", (request) => failed.push(`${request.url()} ${request.failure()?.errorText ?? ""}`));
  page.on("response", (response) => {
    if (response.status() >= 400) failed.push(`${response.status()} ${response.url()}`);
  });
  await page.goto("http://127.0.0.1:48131/1pass/v1/", { waitUntil: "networkidle0" });
  // 只验证“离线包可独立挂载并启动”：无根入口也能完成外壳渲染与 SW 注册；
  // 完整 GV-001/断网验收由 verify-production.mjs 在完整站点上覆盖。
  await page.waitForFunction(() => (document.querySelector("#app")?.children.length ?? 0) > 0, { timeout: 15000 }).catch(() => {});
  offlineOk = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return {
      booted: (document.querySelector("#app")?.children.length ?? 0) > 0,
      sw: registration?.active?.scriptURL ?? registration?.installing?.scriptURL ?? registration?.waiting?.scriptURL ?? "",
      caches: (await caches.keys()).length,
      text: document.body.innerText.slice(0, 80).replace(/\s+/g, " "),
    };
  });
  const relevantFailures = failed.filter((item) => item.includes("/1pass/"));
  check("仅 offline-v1 可独立挂载", offlineOk.booted && relevantFailures.length === 0, `${JSON.stringify(offlineOk)} failed=${relevantFailures.join("; ")} console=${consoleMsgs.slice(0, 5).join(" | ")}`);
  check("offline-v1 的 SW 注册在自身路径下", offlineOk.sw.includes("/1pass/v1/"), offlineOk.sw);
} catch (error) {
  check("仅 offline-v1 可独立挂载", false, error.message);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

await writeFile(path.join(verifyRoot, "verify_package.json"), JSON.stringify({ archive: path.relative(ROOT, archive), checks, sums: sums.length }, null, 2) + "\n", "utf8");
console.log(`发行包自检通过（${checks.length} 项）→ ${path.relative(ROOT, verifyRoot)}`);
