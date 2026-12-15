/**
 * T12：两个真实生产构建之间的 PWA 更新验收。
 *
 * 场景：构建 A 在 /onepass/ 下安装 SW 并建立缓存 → 同源替换为构建 B → 触发更新 →
 * 关闭旧页面后新版本接管；验证配置/指纹保留、旧缓存不误删、断网仍可重开并复现 GV-001。
 *
 * 用法：node scripts/test-pwa-update.mjs [--dist-a artifacts/dist/v1] [--report reports/Stage4.2_验证/_raw/pwa_update.json]
 */
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./lib/browser.mjs";
import { startServer } from "./serve-dist.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argValue = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const REPORT = path.resolve(ROOT, argValue("--report", "reports/Stage4.2_验证/_raw/pwa_update.json"));
const PORT = Number(argValue("--port", "48171"));
const DIST_A = path.resolve(ROOT, argValue("--dist-a", "v1/dist-prod"));
const DIST_B = path.join(ROOT, "v1/dist-prodB");
const GOLDEN_MASTER = "test-only-master-🔒";
const GOLDEN_PASSWORD = "YFyzkdYua9m$Z6_p";

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? " · " + detail : ""}`);
  if (!ok) throw new Error(`断言失败：${name} ${detail}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!existsSync(path.join(DIST_A, "index.html"))) throw new Error(`缺少构建 A：${DIST_A}`);
const npmArgs = ["--prefix", "v1", "run", "build", "--", "--outDir", "dist-prodB"];
execFileSync(process.platform === "win32" ? (process.env.ComSpec ?? "cmd.exe") : "npm", process.platform === "win32" ? ["/c", "npm", ...npmArgs] : npmArgs, {
  cwd: ROOT,
  env: { ...process.env, VITE_E2E: "", ONEPASS_V1_BUILD_ID: "stage42-b" },
  stdio: "pipe",
});
console.log("[build] A/B 生产构建就绪");

const dirA = path.join(os.tmpdir(), `onepass-a-${Date.now()}`);
const dirB = path.join(os.tmpdir(), `onepass-b-${Date.now()}`);
for (const [dir, dist] of [
  [dirA, DIST_A],
  [dirB, DIST_B],
]) {
  mkdirSync(path.join(dir, "onepass"), { recursive: true });
  cpSync(dist, path.join(dir, "onepass"), { recursive: true });
}

const buildA = /const BUILD_ID = "([^"]+)"/.exec((await import("node:fs")).readFileSync(path.join(DIST_A, "sw.js"), "utf8"))?.[1];
const buildB = /const BUILD_ID = "([^"]+)"/.exec((await import("node:fs")).readFileSync(path.join(DIST_B, "sw.js"), "utf8"))?.[1];
check("T12 两份构建的缓存命名空间不同", Boolean(buildA && buildB && buildA !== buildB), `${buildA} → ${buildB}`);

const store = {
  schema: "onepass.v1.store",
  version: 3,
  profile: {
    id: "p-golden",
    name: "Golden",
    protocol: "onepass-modern-v1",
    saltB64: "AAECAwQFBgcICQoLDA0ODw",
    domainRule: "modern-domain-v1",
    defaults: {
      length: 16,
      charset: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-",
      requiredMask: 15,
    },
    fingerprint: "F5C5-70C8-9E20",
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
  },
  legacy: [],
  migration: { pending: false, candidateId: null, notes: [] },
  preferences: {},
};

async function generate(page) {
  await page.type('[data-testid="site-input"]', "example.com");
  await page.type('[data-testid="master-input"]', GOLDEN_MASTER);
  await page.click('[data-testid="generate-button"]');
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 90000 });
  await page.click('[data-testid="toggle-visibility"]');
  await page.waitForFunction(() => !(document.querySelector('[data-testid="generated-password"]')?.textContent ?? "").includes("•"), { timeout: 5000 });
  const value = await page.$eval('[data-testid="generated-password"]', (node) => node.textContent?.trim() ?? "");
  await page.click('[data-testid="toggle-visibility"]');
  return value;
}

async function swState(page) {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return {
      controller: navigator.serviceWorker.controller?.scriptURL ?? null,
      scope: registration?.scope ?? null,
      active: registration?.active?.state ?? null,
      waiting: registration?.waiting?.state ?? null,
      caches: await caches.keys(),
    };
  });
}

const browserWrap = await launchBrowser();
const browser = browserWrap.browser;
let server = await startServer({ root: dirA, port: PORT, host: "127.0.0.1", isolation: false });
try {
  const page = await browser.newPage();
  await page.goto(`${server.url}/onepass/`, { waitUntil: "networkidle0" });
  await page.evaluate((value) => localStorage.setItem("onepass.v1.store", JSON.stringify(value)), store);
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="site-input"]', { timeout: 15000 });
  let state = { scope: null };
  for (let attempt = 0; attempt < 20 && !state.scope; attempt += 1) {
    await sleep(300);
    state = await swState(page);
  }
  check("T12-A SW 已激活", state.active === "activated", JSON.stringify(state));
  check("T12-A 缓存命名空间为构建 A", state.caches.includes(`onepass-v1-${buildA}`), state.caches.join(","));
  check("T12-A 复现 GV-001", (await generate(page)) === GOLDEN_PASSWORD);

  // 模拟历史/其它命名空间缓存：更新过程不得误删
  await page.evaluate(async () => {
    const cache = await caches.open("1pass-precache-v2-test");
    await cache.put("./legacy-marker", new Response("legacy"));
  });

  // 同源替换为构建 B
  await server.close();
  server = await startServer({ root: dirB, port: PORT, host: "127.0.0.1", isolation: false });

  const updateFound = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) return false;
    await registration.update();
    return true;
  });
  check("T12 触发 SW 更新检查", updateFound);
  let waiting = null;
  for (let attempt = 0; attempt < 40 && !waiting; attempt += 1) {
    await sleep(500);
    waiting = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return registration?.waiting?.state ?? null;
    });
  }
  check("T12 新版本已安装并等待接管", waiting === "installed", String(waiting));

  // 用户关闭旧标签页后重开：新 SW 接管
  await page.close();
  const next = await browser.newPage();
  await next.goto(`${server.url}/onepass/`, { waitUntil: "networkidle0" });
  await next.waitForSelector('[data-testid="site-input"]', { timeout: 15000 });
  await sleep(800);
  const after = await swState(next);
  check("T12 新版本接管且使用构建 B 缓存", after.caches.includes(`onepass-v1-${buildB}`), after.caches.join(","));
  check("T12 旧版本缓存未误删", after.caches.includes(`onepass-v1-${buildA}`), after.caches.join(","));
  check("T12 其它命名空间缓存保留", after.caches.includes("1pass-precache-v2-test"), after.caches.join(","));
  const updatedFp = await next.$eval(
    '[data-testid="profile-short-fingerprint"]',
    (node) => node.textContent?.replace(/[^0-9A-F]/g, "") ?? "",
  );
  // 头部短指纹按“前4…后4”缩写展示；去掉分隔符后即 F5C5 + 9E20。
  check("T12 更新后配置指纹保留", updatedFp === "F5C59E20", updatedFp);
  check("T12 更新后复现 GV-001", (await generate(next)) === GOLDEN_PASSWORD);

  // 断网重开
  const cdp = await next.createCDPSession();
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await next.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  await sleep(1200);
  check("T12 更新后断网可重开", await next.evaluate(() => Boolean(document.querySelector('[data-testid="generate-panel"]'))));
  check("T12 更新后断网复现 GV-001", (await generate(next)) === GOLDEN_PASSWORD);
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  mkdirSync(path.dirname(REPORT), { recursive: true });
  await writeFile(REPORT, `${JSON.stringify({ buildA, buildB, checks }, null, 2)}\n`);
  console.log(`T12 全部通过（${checks.length} 项）；报告 ${REPORT}`);
} finally {
  await browser.close();
  await server.close();
  rmSync(dirA, { recursive: true, force: true });
  rmSync(dirB, { recursive: true, force: true });
}
