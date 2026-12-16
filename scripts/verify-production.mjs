/**
 * Stage 3 §六：生产/离线验收（GitHub Pages 等价子路径）。
 *
 * 与 scripts/serve-dist.mjs 的关键区别：
 *   - 把产物挂在 BASE 前缀（默认 /1pass/）下，模拟 GitHub Pages 项目子路径；
 *   - **不注入任何额外响应头**（无 COOP/COEP/CSP/no-cors），与 Pages 行为一致；
 *   - 完整离线生成：在线生成 → 关闭页面 → 断网 → 重开 → 仍能创建 Worker 并复现 GV-001。
 *
 * 断言失败即非零退出；原始结果写入 --out（默认 reports/Stage3_验证/_raw/production_offline.json）。
 * 用法：node scripts/verify-production.mjs [--dist=dist] [--base=/1pass] [--port=48120]
 */
import { createServer } from "node:http";
import { readFile, mkdir, writeFile, stat, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser, trackRequests } from "./lib/browser.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Map(
  process.argv
    .slice(2)
    .filter((item) => item.startsWith("--"))
    .map((item) => {
      const [key, ...rest] = item.slice(2).split("=");
      return [key, rest.join("=")];
    }),
);
const DIST = path.resolve(ROOT, args.get("dist") ?? "dist");
const BASE = (args.get("base") ?? "/1pass").replace(/\/$/, "");
const PORT = Number(args.get("port") ?? 48120);
const OUT = path.resolve(ROOT, args.get("out") ?? "reports/Stage3_验证/_raw/production_offline.json");

const GOLDEN = {
  siteId: "example.com",
  accountId: "",
  revision: 0,
  length: 16,
  mask: 15,
  charset: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-",
  saltB64: "AAECAwQFBgcICQoLDA0ODw",
  master: "test-only-master-🔒",
  password: "YFyzkdYua9m$Z6_p",
};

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
  ".xml": "text/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? " · " + detail : ""}`);
  if (!ok) throw new Error(`断言失败：${name} ${detail}`);
}

/** 纯静态服务器：只做文件映射与最小 MIME，不加任何额外响应头。 */
function createStaticServer(root) {
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      let pathname = decodeURIComponent(url.pathname);
      if (!pathname.startsWith(BASE)) {
        response.writeHead(404).end("not found");
        return;
      }
      pathname = pathname.slice(BASE.length) || "/";
      if (pathname.endsWith("/")) pathname += "index.html";
      const target = path.join(root, pathname);
      if (!target.startsWith(root)) {
        response.writeHead(403).end("forbidden");
        return;
      }
      let filePath = target;
      const info = await stat(target).catch(() => null);
      if (info?.isDirectory()) filePath = path.join(target, "index.html");
      const data = await readFile(filePath);
      response.writeHead(200, {
        "content-type": MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
        "content-length": data.length,
        "cache-control": "no-store",
      });
      response.end(data);
    } catch {
      response.writeHead(404).end("not found");
    }
  });
  return new Promise((resolve) => server.listen(PORT, "127.0.0.1", () => resolve(server)));
}

function seedStore() {
  // Stage 3：存储 v2 = 固定 KDF（候选 B）+ 单一活动配置，Profile 中不再有 kdf/kdfPreset。
  return {
    schema: "onepass.v1.store",
    version: 2,
    profiles: [
      {
        id: "p-prod-golden",
        name: "prod example.com",
        siteInput: "example.com",
        siteId: GOLDEN.siteId,
        domainSource: "auto",
        saltB64: GOLDEN.saltB64,
        accounts: [{ accountId: "" }],
        revision: GOLDEN.revision,
        length: GOLDEN.length,
        charsetId: "common72",
        charset: GOLDEN.charset,
        mask: GOLDEN.mask,
        fingerprint: "PROD-0000-0000",
        createdAt: "2026-12-13T00:00:00.000Z",
        updatedAt: "2026-12-13T00:00:00.000Z",
        archived: false,
        archivedReason: "",
      },
    ],
    preferences: { activeProfileId: "p-prod-golden", rememberMasterInSession: false },
  };
}

async function scanAssets() {
  const assetsDir = path.join(DIST, "v1", "assets");
  const found = [];
  const entries = await readdir(assetsDir, { withFileTypes: true }).catch(() => []);
  const files = entries.filter((entry) => entry.isFile()).map((entry) => path.join(assetsDir, entry.name));
  files.push(path.join(DIST, "v1", "index.html"), path.join(DIST, "v1", "sw.js"));
  const markers = [
    ["test-only-master", "测试主密码"],
    ["hash-wasm", "测试参考库进入生产包"],
    ["E2E0-E2E0", "E2E 测试指纹"],
    ["__onepassE2E", "E2E 调试入口"],
  ];
  for (const file of files) {
    const text = await readFile(file, "utf8").catch(() => "");
    for (const [marker, label] of markers) {
      if (text.includes(marker)) found.push(`${label} (${marker}) @ ${path.relative(ROOT, file)}`);
    }
  }
  return found;
}

const server = await createStaticServer(DIST);
const base = `http://127.0.0.1:${PORT}${BASE}/`;
const { browser, executablePath, version } = await launchBrowser();
const report = { browser: version, executablePath, base, startedAt: new Date().toISOString(), checks, observations: {} };
try {
  const context = browser.defaultBrowserContext();

  // ---- 1. v1 在线：子路径、非隔离、真实生成 ----
  const page = await context.newPage();
  const v1Requests = trackRequests(page);
  const v1Headers = [];
  page.on("response", (response) => {
    if (response.url().includes("/v1/")) v1Headers.push({ url: response.url(), headers: response.headers() });
  });
  await page.setViewport({ width: 1000, height: 880 });
  await page.goto(`${base}v1/`, { waitUntil: "networkidle0" });
  await page.evaluate((store) => localStorage.setItem("onepass.v1.store", JSON.stringify(store)), seedStore());
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForFunction(() => document.body.innerText.includes("生成密码"), { timeout: 15000 });

  report.observations.isolation = await page.evaluate(() => ({
    coi: Boolean(globalThis.crossOriginIsolated),
    href: location.href,
  }));
  check("子路径加载 v1", (await page.url()).includes(`${BASE}/v1/`), page.url());
  check("非跨源隔离环境", report.observations.isolation.coi === false, String(report.observations.isolation.coi));
  check("v1 无三方请求", v1Requests.every((u) => u.startsWith(`http://127.0.0.1:${PORT}`)), v1Requests.filter((u) => !u.startsWith(`http://127.0.0.1:${PORT}`)).join(","));
  const htmlHeaders = v1Headers.find((item) => item.url.endsWith("/v1/") || item.url.endsWith("/v1/index.html"))?.headers ?? {};
  report.observations.v1HtmlHeaders = htmlHeaders;
  check("无 COOP/COEP 响应头", !htmlHeaders["cross-origin-opener-policy"] && !htmlHeaders["cross-origin-embedder-policy"], JSON.stringify(htmlHeaders));

  await page.type('[data-testid="site-input"]', GOLDEN.siteId);
  await page.type('[data-testid="master-input"]', GOLDEN.master);
  await page.click('[data-testid="generate-button"]');
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 40000 });
  await page.click('[data-testid="toggle-visibility"]');
  await page.waitForFunction(() => !(document.querySelector('[data-testid="generated-password"]')?.textContent ?? "").includes("•"), { timeout: 5000 });
  const onlinePassword = await page.$eval('[data-testid="generated-password"]', (node) => node.textContent?.trim() ?? "");
  check("在线 GV-001", onlinePassword === GOLDEN.password, onlinePassword);
  check("结果区展示", Boolean(await page.$('[data-testid="result-panel"]')));

  const swInfo = await page.evaluate(async () => {
    const ready = await Promise.race([navigator.serviceWorker.ready, new Promise((resolve) => setTimeout(() => resolve(null), 8000))]);
    return { scope: ready?.scope ?? "", controller: navigator.serviceWorker.controller?.scriptURL ?? "", keys: await caches.keys() };
  });
  report.observations.serviceWorker = swInfo;
  check("v1 SW scope 位于子路径", swInfo.scope.includes(`${BASE}/v1/`), swInfo.scope);
  check("v1 缓存已建立", swInfo.keys.some((k) => k.startsWith("onepass-v1-")), swInfo.keys.join(","));
  const buildMeta = JSON.parse(await readFile(path.join(DIST, "build-meta.json"), "utf8"));
  report.observations.buildMeta = { buildId: buildMeta.buildId, v1BuildId: buildMeta.v1BuildId, v0Version: buildMeta.v0Version };
  check(
    "v1 缓存名与 build-meta.v1BuildId 一致",
    swInfo.keys.includes(`onepass-v1-${buildMeta.v1BuildId}`),
    `${swInfo.keys.join(",")} vs ${buildMeta.v1BuildId}`,
  );

  const secretsInStorage = await page.evaluate(() => {
    const found = [];
    for (const key of Object.keys(localStorage)) {
      const value = localStorage.getItem(key) ?? "";
      if (/test-only-master|YFyzkdYua9m/.test(value)) found.push(key);
    }
    return found;
  });
  check("本地存储无主密码/密码", secretsInStorage.length === 0, secretsInStorage.join(","));

  // ---- 2. 完整离线：关页面 → 断网 → 重开 → 生成 ----
  await page.close();
  const offlinePage = await context.newPage();
  offlinePage.on("console", (message) => {
    report.observations.offlineConsole = report.observations.offlineConsole ?? [];
    if (report.observations.offlineConsole.length < 20) report.observations.offlineConsole.push(message.text().slice(0, 200));
  });
  await offlinePage.setOfflineMode(true);
  let offlineLoaded = false;
  try {
    await offlinePage.goto(`${base}v1/`, { waitUntil: "domcontentloaded", timeout: 20000 });
    await offlinePage.waitForFunction(() => document.body.innerText.includes("生成密码"), { timeout: 15000 });
    offlineLoaded = true;
  } catch (error) {
    report.offlineError = error.stack ?? String(error);
  }
  check("断网后重开 v1 外壳", offlineLoaded, report.offlineError ?? "");

  await offlinePage.type('[data-testid="site-input"]', GOLDEN.siteId);
  await offlinePage.type('[data-testid="master-input"]', GOLDEN.master);
  await offlinePage.click('[data-testid="generate-button"]');
  let offlinePassword = "";
  let offlineDetail = "";
  try {
    await offlinePage.waitForSelector('[data-testid="generated-password"]', { timeout: 60000 });
    await offlinePage.click('[data-testid="toggle-visibility"]');
    await offlinePage.waitForFunction(() => !(document.querySelector('[data-testid="generated-password"]')?.textContent ?? "").includes("•"), { timeout: 5000 });
    offlinePassword = await offlinePage.$eval('[data-testid="generated-password"]', (node) => node.textContent?.trim() ?? "");
  } catch {
    offlineDetail = await offlinePage.evaluate(() => document.querySelector(".error")?.textContent?.trim() ?? "无结果").catch(() => "");
  }
  check("断网重开后 GV-001 一致", offlinePassword === GOLDEN.password, `${offlinePassword} ${offlineDetail}`);
  check("断网结果区展示", Boolean(await offlinePage.$('[data-testid="result-panel"]')));
  await offlinePage.setOfflineMode(false);

  // ---- 3. manifest ----
  const manifestResponse = await fetch(`${base}v1/site.webmanifest`);
  check("manifest 200", manifestResponse.status === 200, String(manifestResponse.status));
  const manifest = await manifestResponse.json().catch(() => null);
  report.observations.manifest = manifest;
  check("manifest 使用相对 start_url", manifest?.start_url === "./" || manifest?.start_url === "./index.html", String(manifest?.start_url));
  check("manifest 安装身份为 /1pass/v1/", manifest?.id === "/1pass/v1/" && manifest?.scope === "./", JSON.stringify({ id: manifest?.id, scope: manifest?.scope }));
  check("manifest 名称与图标路径相对", manifest?.name === "OnePass V1" && Array.isArray(manifest.icons) && manifest.icons.length > 0 && manifest.icons.every((icon) => typeof icon.src === "string" && icon.src.startsWith("./")), JSON.stringify(manifest?.icons?.map((icon) => icon.src)));
  const v0ManifestResponse = await fetch(`${base}v0/manifest.json`);
  const v0Manifest = await v0ManifestResponse.json().catch(() => null);
  report.observations.v0Manifest = v0Manifest;
  check(
    "v0 manifest 显式安装身份为 /1pass/v0/pwa.html",
    v0ManifestResponse.status === 200 && v0Manifest?.id === "/1pass/v0/pwa.html",
    JSON.stringify({ status: v0ManifestResponse.status, id: v0Manifest?.id }),
  );
  for (const rel of ["favicon.ico", "favicon-16x16.png", "favicon-32x32.png", "apple-touch-icon.png", "logo.svg", "android-chrome-192x192.png", "android-chrome-512x512.png"]) {
    const iconResponse = await fetch(`${base}v1/${rel}`);
    check(`图标可访问 ${rel}`, iconResponse.status === 200, String(iconResponse.status));
  }

  // ---- 4. v0 子路径 + 独立 SW ----
  const v0Page = await context.newPage();
  const v0Requests = trackRequests(v0Page);
  await v0Page.goto(`${base}v0/`, { waitUntil: "domcontentloaded" });
  await v0Page.waitForFunction(() => document.readyState === "complete", { timeout: 20000 });
  check("子路径加载 v0", v0Page.url().includes(`${BASE}/v0/`), v0Page.url());
  check("v0 不请求 v1 资源", v0Requests.every((u) => !u.includes("/v1/")), v0Requests.filter((u) => u.includes("/v1/")).join(","));
  await v0Page.goto(`${base}v0/pwa.html`, { waitUntil: "domcontentloaded" });
  await v0Page.waitForFunction(() => document.readyState === "complete", { timeout: 20000 });
  const v0Sw = await v0Page.evaluate(async () => {
    const ready = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 8000))]);
    return { scope: ready?.scope ?? "", script: ready?.active?.scriptURL ?? "" };
  }).catch(() => ({ scope: "", script: "" }));
  report.observations.v0ServiceWorker = v0Sw;
  check("v0 SW scope 子路径", v0Sw.scope.includes(`${BASE}/v0/`), v0Sw.scope);

  // ---- 5. 生产构建扫描 ----
  const forbidden = await scanAssets();
  report.observations.forbiddenMarkers = forbidden;
  check("生产包无测试密钥/参考库/调试入口", forbidden.length === 0, forbidden.join("; "));

  report.result = "PASS";
} catch (error) {
  report.result = "FAIL";
  report.error = error.stack ?? String(error);
  throw error;
} finally {
  report.finishedAt = new Date().toISOString();
  await mkdir(path.dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(report, null, 2) + "\n", "utf8");
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
console.log(`生产/离线验收通过（${checks.length} 项）→ ${path.relative(ROOT, OUT)}`);
