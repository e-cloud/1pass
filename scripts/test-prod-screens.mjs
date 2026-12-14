// Stage 5 T20：生产构建的关键页面截图与黄金向量复核（不使用任何生产诊断钩子）。
// 用法：node scripts/test-prod-screens.mjs [--dist v1/dist-prod]
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { startServer } from "./serve-dist.mjs";
import { launchBrowser, trackRequests } from "./lib/browser.mjs";

const ROOT = process.cwd();
const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
};

const DIST = path.resolve(ROOT, argOf("dist", "v1/dist-prod"));
const OUT = path.join(ROOT, "reports", "Stage5_验证", "screens-prod");
const REPORT = path.join(ROOT, "reports", "Stage5_验证", "_raw", "prod_screens.json");
const PORT = 48151;

const GOLDEN_SALT_B64 = "AAECAwQFBgcICQoLDA0ODw";
const GOLDEN_CHARSET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-";
const GOLDEN_MASTER = "test-only-master-🔒";
const GOLDEN_PASSWORD = "YFyzkdYua9m$Z6_p";
const GOLDEN_FINGERPRINT = "11DA-DEFB-BDA1";

const store = {
  schema: "onepass.v1.store",
  version: 3,
  profile: {
    id: "p-golden",
    name: "Golden",
    protocol: "onepass-modern-v1",
    saltB64: GOLDEN_SALT_B64,
    domainRule: "modern-domain-v1",
    defaults: { length: 16, charset: GOLDEN_CHARSET, requiredMask: 15 },
    fingerprint: GOLDEN_FINGERPRINT,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
  },
  legacy: [],
  migration: { pending: false, candidateId: null, notes: [] },
  preferences: {},
};

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? " · " + detail : ""}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function shot(page, name, options = {}) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, fullPage: options.fullPage ?? false, captureBeyondViewport: false });
  const { width, height } = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  return { file, width, height };
}

async function setInput(page, testid, value) {
  await page.evaluate(
    ({ testid: id, value: v }) => {
      const input = document.querySelector(`[data-testid="${id}"]`);
      if (!input) throw new Error(`缺少 ${id}`);
      input.value = v;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    },
    { testid, value },
  );
}

async function readText(page, testid) {
  return page.evaluate((id) => document.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? "", testid);
}

async function seed(page) {
  await page.evaluate((value) => localStorage.setItem("onepass.v1.store", JSON.stringify(value)), store);
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="site-input"]', { timeout: 20000 });
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
mkdirSync(path.dirname(REPORT), { recursive: true });

const server = await startServer({ root: DIST, port: PORT });
const { browser } = await launchBrowser(true);

try {
  const page = await browser.newPage();
  const requests = trackRequests(page);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.setViewport({ width: 1280, height: 1500 });
  await page.goto(server.url + "/", { waitUntil: "networkidle0" });
  check("生产包不注入诊断钩子", (await page.evaluate(() => "__onepassV1Debug" in window)) === false);

  await seed(page);
  await setInput(page, "site-input", "example.com");
  await setInput(page, "master-input", GOLDEN_MASTER);
  await page.click('[data-testid="generate-button"]');
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  await page.click('[data-testid="toggle-visibility"]');
  const password = await readText(page, "generated-password");
  check("生产构建复现 GV-001", password === GOLDEN_PASSWORD, password);
  const statusText = await readText(page, "profile-status");
  check("生产构建指纹显示", statusText.includes(GOLDEN_FINGERPRINT), statusText);

  const shots = [];
  shots.push(await shot(page, "01-desktop-generate-result"));
  await page.click('[data-testid="policy-toggle"]');
  await sleep(200);
  shots.push(await shot(page, "02-desktop-policy-open", { fullPage: true }));

  await page.click('[data-testid="settings-button"]');
  await page.waitForSelector('[data-testid="settings-panel"]', { timeout: 15000 });
  shots.push(await shot(page, "03-desktop-settings", { fullPage: true }));
  const lifecycle = await page.$('[data-testid="settings-lifecycle"]');
  if (lifecycle) {
    await lifecycle.scrollIntoView();
    await sleep(150);
  }
  shots.push(await shot(page, "04-desktop-settings-lifecycle", { fullPage: true }));

  // 移动端
  const mobile = await browser.newPage();
  const mobileRequests = trackRequests(mobile);
  const mobileErrors = [];
  mobile.on("pageerror", (error) => mobileErrors.push(error.message));
  await mobile.setUserAgent(
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
  );
  await mobile.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await mobile.goto(server.url + "/", { waitUntil: "networkidle0" });
  await seed(mobile);
  await setInput(mobile, "site-input", "example.com");
  await setInput(mobile, "master-input", GOLDEN_MASTER);
  await mobile.click('[data-testid="generate-button"]');
  await mobile.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  await mobile.click('[data-testid="toggle-visibility"]');
  check("移动端生产构建复现 GV-001", (await readText(mobile, "generated-password")) === GOLDEN_PASSWORD);
  shots.push(await shot(mobile, "05-mobile-generate-result"));

  check("无未捕获错误", errors.length === 0 && mobileErrors.length === 0, [...errors, ...mobileErrors].join(" | "));
  check(
    "无第三方请求",
    requests.every((url) => url.startsWith(server.url)) && mobileRequests.every((url) => url.startsWith(server.url)),
  );
  await mobile.close();

  const result = {
    stage: "5",
    task: "T20",
    builtAt: new Date().toISOString(),
    dist: DIST,
    shots,
    checks,
    ok: checks.every((item) => item.ok),
  };
  const { writeFileSync } = await import("node:fs");
  writeFileSync(REPORT, JSON.stringify(result, null, 2), "utf8");
  console.log(`\n生产截图 ${result.ok ? "全部通过" : "存在失败"}（${checks.length} 项）→ ${REPORT}`);
  if (!result.ok) process.exitCode = 1;
} finally {
  await browser.close();
  await server.close();
}
