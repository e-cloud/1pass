/**
 * Stage 2 T04 / T05 / T07 的浏览器验收：
 *   - v1 在真实 Chrome 内核中按黄金向量 GV-001 生成密码；
 *   - 入口页不加载 v0/v1 业务脚本，v1 页面不请求 v0 资源；
 *   - v1 与 v0 的 Service Worker 各自独立作用域，互不接管；
 *   - 断网后入口与 v1 外壳仍可加载（离线 UI）。
 *
 * 任何断言失败都以非零码退出，不吞错误。
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser, trackRequests } from "./lib/browser.mjs";
import { readText } from "./lib/fsx.mjs";
import { startServer } from "./serve-dist.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RAW_DIR = path.join(ROOT, "reports", "Stage2_验证", "_raw");
const GOLDEN = { siteId: "example.com", accountId: "", revision: 0, length: 16, mask: 15 };
const GOLDEN_CHARSET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-";
const GOLDEN_SALT_B64 = "AAECAwQFBgcICQoLDA0ODw";
const GOLDEN_MASTER = "test-only-master-🔒";
const GOLDEN_PASSWORD = "YFyzkdYua9m$Z6_p";

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? " · " + detail : ""}`);
  if (!ok) throw new Error(`断言失败：${name} ${detail}`);
}

function seedStore() {
  return {
    schema: "onepass.v1.store",
    version: 1,
    profiles: [
      {
        id: "p-e2e-golden",
        name: "E2E example.com",
        siteInput: "example.com",
        siteId: GOLDEN.siteId,
        domainSource: "auto",
        saltB64: GOLDEN_SALT_B64,
        accounts: [{ accountId: "" }],
        revision: GOLDEN.revision,
        length: GOLDEN.length,
        charsetId: "common72",
        charset: GOLDEN_CHARSET,
        mask: GOLDEN.mask,
        kdf: { m_kib: 65536, t: 3, p: 1 },
        kdfPreset: "recommended",
        fingerprint: "E2E0-E2E0-E2E0",
        createdAt: "2026-12-13T00:00:00.000Z",
        updatedAt: "2026-12-13T00:00:00.000Z",
      },
    ],
    preferences: { activeProfileId: "p-e2e-golden", rememberMasterInSession: false },
  };
}

const meta = JSON.parse(await readText(path.join(ROOT, "dist", "build-meta.json")));
const server = await startServer({ root: path.join(ROOT, "dist"), port: 48101, isolation: false });
const { browser, version } = await launchBrowser();
const report = { browser: version, meta, startedAt: new Date().toISOString(), checks, observations: {} };
try {
  const context = browser.defaultBrowserContext();
  const rootPage = await context.newPage();
  const rootRequests = trackRequests(rootPage);
  await rootPage.setViewport({ width: 1000, height: 720 });
  await rootPage.goto(`${server.url}/`, { waitUntil: "networkidle0" });
  check("入口标题", (await rootPage.title()) === "OnePass", await rootPage.title());
  const v1Link = await rootPage.$eval('a[href="./v1/"]', (a) => a.getAttribute("href"));
  const v0Link = await rootPage.$eval('a[href="./v0/"]', (a) => a.getAttribute("href"));
  check("入口包含 v1 链接", v1Link === "./v1/");
  check("入口包含 v0 链接", v0Link === "./v0/");
  check("入口不加载 v1 资源", rootRequests.every((u) => !u.includes("/v1/assets/")), "");
  check("入口不加载 v0 业务脚本", rootRequests.every((u) => !u.includes("/v0/")), "");
  check("入口无三方请求", rootRequests.every((u) => u.startsWith(server.url)), rootRequests.filter((u) => !u.startsWith(server.url)).join(","));
  await rootPage.waitForFunction(() => navigator.serviceWorker?.controller?.scriptURL.includes("/sw.js"), { timeout: 10000 });
  const rootCacheNames = await rootPage.evaluate(async () => (await caches.keys()).slice());
  report.observations.rootCaches = rootCacheNames;
  check("入口 SW 缓存已建立", rootCacheNames.includes(`onepass-root-${meta.buildId}`), rootCacheNames.join(","));

  // ---- v1：黄金向量 ----
  const page = await context.newPage();
  const v1Requests = trackRequests(page);
  await page.setViewport({ width: 1000, height: 860 });
  await page.goto(`${server.url}/v1/`, { waitUntil: "networkidle0" });
  await page.evaluate((store) => localStorage.setItem("onepass.v1.store", JSON.stringify(store)), seedStore());
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForFunction(() => document.body.innerText.includes("生成密码"), { timeout: 10000 });

  const filled = await page.evaluate(() => {
    const input = document.querySelector("input.secret-input");
    return Boolean(input);
  });
  check("v1 生成页渲染", filled);
  check("v1 无三方请求", v1Requests.every((u) => u.startsWith(server.url)), v1Requests.filter((u) => !u.startsWith(server.url)).join(","));
  check("v1 不请求 v0 资源", v1Requests.every((u) => !u.includes("/v0/")), "");

  await page.type("input.secret-input", GOLDEN_MASTER);
  const buttons = await page.$$eval("button", (items) => items.map((item) => item.textContent.trim()));
  const generateButton = buttons.includes("生成密码");
  check("存在生成按钮", generateButton, buttons.join("|"));
  await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((item) => item.textContent.trim() === "生成密码");
    button.click();
  });
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  const password = await page.$eval('[data-testid="generated-password"]', (node) => node.getAttribute("data-password"));
  check("GV-001 密码一致", password === GOLDEN_PASSWORD, password);
  const maskedText = await page.$eval('[data-testid="generated-password"]', (node) => node.textContent.trim());
  check("默认遮蔽显示", maskedText.length === password.length && !maskedText.includes(password.slice(0, 3)), maskedText);
  const summary = await page.$$eval("p.hint", (nodes) => nodes.map((node) => node.textContent).join(" "));
  check("GV-001 attempts=1", /尝试\s*1\s*次/.test(summary), summary);

  // ---- 例外 JSON 临时表单（不修改 Profile、不保存） ----
  await page.evaluate(() => {
    const clear = [...document.querySelectorAll("button")].find((item) => item.textContent.trim() === "清除");
    clear?.click();
  });
  const exception = {
    protocol: "onepass-modern-v1",
    profileSalt: "AAECAwQFBgcICQoLDA0ODw",
    siteId: "example.com",
    accountId: "",
    revision: 0,
    length: 16,
    charset: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-",
    requiredMask: 15,
  };
  await page.$eval("details.exception summary", (node) => node.click());
  await page.$eval("details.exception textarea", (node, text) => {
    node.value = text;
    node.dispatchEvent(new Event("input", { bubbles: true }));
  }, JSON.stringify(exception, null, 2));
  await page.type("input.secret-input", GOLDEN_MASTER);
  await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((item) => item.textContent.trim() === "解析并生成");
    button?.click();
  });
  try {
    await page.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  } catch (cause) {
    const detail = await page.$eval(".error", (node) => node.textContent.trim()).catch(() => "无错误提示");
    throw new Error(`例外生成未出现结果：${detail}`);
  }
  const exceptionPassword = await page.$eval('[data-testid="generated-password"]', (node) => node.getAttribute("data-password"));
  check("例外 JSON 直出 GV-001", exceptionPassword === GOLDEN_PASSWORD, exceptionPassword);

  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await navigator.serviceWorker.ready;
    return registration?.scope;
  });
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), { timeout: 15000 });
  const v1Controller = await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? "");
  check("v1 由 /v1/sw.js 控制", v1Controller.endsWith("/v1/sw.js"), v1Controller);
  const v1Caches = await page.evaluate(async () => (await caches.keys()).slice());
  report.observations.v1Caches = v1Caches;
  check("v1 缓存命名空间", v1Caches.includes(`onepass-v1-${meta.v1BuildId}`), v1Caches.join(","));
  check("v1 SW 不删除入口缓存", v1Caches.includes(`onepass-root-${meta.buildId}`));

  // ---- v1 设置页：onepass-v0-* 归类为 v0 并可显式清理 ----
  await page.evaluate(async () => {
    const cache = await caches.open("onepass-v0-e2e-probe");
    await cache.put(new Request(`${location.origin}/__v0_probe__`), new Response("v0"));
  });
  await page.evaluate(() => {
    [...document.querySelectorAll("nav.tabs button")].find((button) => button.textContent?.trim() === "设置")?.click();
  });
  await page.waitForFunction(() => document.body.innerText.includes("onepass-v0-e2e-probe"), { timeout: 8000 });
  const v0ScopeRow = await page.evaluate(() => {
    const row = [...document.querySelectorAll("tbody tr")].find((tr) => tr.innerText.includes("onepass-v0-e2e-probe"));
    return row ? row.innerText.replace(/\n/g, " | ") : "";
  });
  check("v1 设置页将 onepass-v0-* 归类为 v0", /onepass-v0-e2e-probe\s+v0\s+/.test(v0ScopeRow), v0ScopeRow);
  page.on("dialog", (dialog) => dialog.accept());
  await page.evaluate(() =>
    [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "清理 v0 缓存")?.click(),
  );
  await page.waitForFunction(async () => !(await caches.keys()).includes("onepass-v0-e2e-probe"), { timeout: 8000 });
  check("v1 设置页清理 v0 缓存", !(await page.evaluate(async () => (await caches.keys()).includes("onepass-v0-e2e-probe"))));
  await page.evaluate(() => {
    [...document.querySelectorAll("nav.tabs button")].find((button) => button.textContent?.trim() === "生成")?.click();
  });

  // ---- 离线：v1 外壳 ----
  await page.setOfflineMode(true);
  let offlineOk = false;
  let offlineError = "";
  try {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForFunction(() => document.body.innerText.includes("生成密码"), { timeout: 8000 });
    offlineOk = true;
  } catch (error) {
    offlineError = error.message;
  }
  await page.setOfflineMode(false);
  check("断网后 v1 外壳可加载", offlineOk, offlineError);

  // ---- v0 隔离 ----
  const v0Page = await context.newPage();
  const v0Requests = trackRequests(v0Page);
  await v0Page.goto(`${server.url}/v0/pwa.html`, { waitUntil: "domcontentloaded" });
  await v0Page.waitForFunction(() => document.readyState === "complete", { timeout: 15000 });
  const v0Title = await v0Page.title();
  report.observations.v0Title = v0Title;
  check("v0 页面可加载", v0Title.length > 0, v0Title);
  const v0Sw = await v0Page.evaluate(async () => {
    // v0 页面的 SW 注册发生在 load 之后；等待 active worker 就绪
    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 8000));
    const ready = navigator.serviceWorker.ready.then((registration) => registration);
    const registration = await Promise.race([ready, timeout]);
    if (registration) {
      const active = registration.active;
      return { scope: registration.scope, script: active?.scriptURL ?? "", state: active?.state ?? "" };
    }
    return { scope: "", script: "", state: "timeout" };
  });
  report.observations.v0ServiceWorker = v0Sw;
  check("v0 SW 作用域 /v0/", v0Sw.scope.endsWith("/v0/"), v0Sw.scope);
  check("v0 SW 脚本 /v0/sw.js", v0Sw.script.endsWith("/v0/sw.js"), v0Sw.script);
  check("v0 页面不请求 v1 资源", v0Requests.every((u) => !u.includes("/v1/")), v0Requests.filter((u) => u.includes("/v1/")).join(","));

  const v1StillThere = await rootPage.evaluate(async () => (await caches.keys()).slice());
  check("加载 v0 后 v1 缓存仍在", v1StillThere.includes(`onepass-v1-${meta.v1BuildId}`), v1StillThere.join(","));

  // ---- 离线：入口 ----
  await rootPage.setOfflineMode(true);
  let rootOfflineOk = false;
  try {
    await rootPage.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
    await rootPage.waitForFunction(() => document.body.innerText.includes("OnePass"), { timeout: 8000 });
    rootOfflineOk = true;
  } catch {
    rootOfflineOk = false;
  }
  await rootPage.setOfflineMode(false);
  check("断网后入口可加载", rootOfflineOk);

  report.result = "PASS";
} catch (error) {
  report.result = "FAIL";
  report.error = error.stack ?? String(error);
  throw error;
} finally {
  report.finishedAt = new Date().toISOString();
  await mkdir(RAW_DIR, { recursive: true });
  await writeFile(path.join(RAW_DIR, "e2e_v1.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
  await browser.close();
  await server.close();
}
console.log(`E2E 全部通过（${checks.length} 项）`);
