/**
 * Stage 5 S5-15：生产构建（无 VITE_E2E）的 UI→Worker 固定向量复现冒烟。
 *
 * 目的：证明生产包没有诊断钩子、CSP 生效，并在真实 UI 中（而非注入调试钩子）
 * 复现独立参考实现生成的向量：GV-001、非默认长度、Unicode 主密码+账号+Revision、
 * 以及自包含例外元数据（不同 Salt）。
 * 用法：node scripts/test-prod-smoke.mjs [--dist v1/dist-prod] [--json reports/Stage5_验证/_raw/prod_smoke.json]
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./lib/browser.mjs";
import { startServer } from "./serve-dist.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const DIST = path.resolve(ROOT, argValue("--dist", "v1/dist-prod"));
const OUT = path.resolve(ROOT, argValue("--json", "reports/Stage5_验证/_raw/prod_smoke.json"));
const PORT = Number(argValue("--port", "48131"));
/** 传入完整发行站点（根为版本入口）时用 --base-path /v1/ 指向 Modern 应用。 */
const BASE_PATH = (() => {
  const raw = argValue("--base-path", "/");
  return `/${raw.replace(/^\/+|\/+$/g, "")}${raw.trim() === "/" ? "" : "/"}`.replace(/\/+$/, "/");
})();
const COMMON72 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-";
const MASTER = "test-only-master-🔒";
const GOLDEN_SALT = "AAECAwQFBgcICQoLDA0ODw";
const OTHER_SALT = "AQIDBAUGBwgJCgsMDQ4PEA";

/** 与独立参考实现（validation/stage1/reference）生成的 s5_ui_vectors.json 一致。 */
const EXPECT = {
  golden: "YFyzkdYua9m$Z6_p",
  len11: "lE@tw7W2Bus",
  rev7Unicode: "cmLbo*!l3vC1!tgN",
  exceptionDigits: "293036797964",
};

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` · ${detail}` : ""}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function storeWithDefaults({ length = 16 } = {}) {
  return {
    schema: "onepass.v1.store",
    version: 3,
    profile: {
      id: "p-golden",
      name: "Golden",
      protocol: "onepass-modern-v1",
      saltB64: GOLDEN_SALT,
      domainRule: "modern-domain-v1",
      defaults: { length, charset: COMMON72, requiredMask: 15 },
      fingerprint: "11DA-DEFB-BDA1",
      createdAt: "2026-12-13T00:00:00.000Z",
      updatedAt: "2026-12-13T00:00:00.000Z",
    },
    legacy: [],
    migration: { pending: false, candidateId: null, notes: [] },
    preferences: {},
  };
}

async function seedStore(page, store) {
  await page.evaluate((value) => localStorage.setItem("onepass.v1.store", JSON.stringify(value)), store);
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="site-input"]', { timeout: 20000 });
}

async function setValue(page, testId, value) {
  await page.waitForSelector(`[data-testid="${testId}"]`, { timeout: 15000 });
  await page.evaluate(
    (args) => {
      const element = document.querySelector(`[data-testid="${args.testId}"]`);
      element.value = args.value;
      element.dispatchEvent(new Event("input", { bubbles: true }));
    },
    { testId, value },
  );
  await sleep(80);
}

async function click(page, testId) {
  await page.waitForSelector(`[data-testid="${testId}"]`, { timeout: 15000 });
  await page.click(`[data-testid="${testId}"]`);
}

async function generate(page, { site = "example.com", master = MASTER } = {}) {
  await setValue(page, "site-input", site);
  await setValue(page, "master-input", master);
  await page.waitForSelector('[data-testid="generate-button"]:not([disabled])', { timeout: 15000 });
  await click(page, "generate-button");
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 40000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="generated-password"]')?.textContent?.trim().length > 0, {
    timeout: 40000,
  });
  await click(page, "toggle-visibility");
  await sleep(80);
  return page.evaluate(() => document.querySelector('[data-testid="generated-password"]')?.textContent?.trim() ?? "");
}

const server = await startServer({ root: DIST, port: PORT, host: "127.0.0.1" });
const pageBase = `${server.url}${BASE_PATH}`;
const { browser, executablePath, version } = await launchBrowser(true);
const page = await browser.newPage();
const errors = [];
const requests = [];
page.on("pageerror", (err) => errors.push(err.message));
page.on("request", (req) => requests.push(req.url()));

try {
  await page.goto(pageBase, { waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="create-profile"]', { timeout: 15000 });
  check("生产包无诊断钩子", await page.evaluate(() => window.__onepassV1Debug === undefined));

  // 走一次真实“建立配置”流程，确认首次使用路径可用；随后替换为固定 Salt 的公开测试配置。
  await page.click('[data-testid="create-profile"]');
  await page.waitForSelector('[data-testid="site-input"]', { timeout: 20000 });

  const cspBlocked = await page.evaluate(() => {
    const script = document.createElement("script");
    script.textContent = "window.__onepassInlineExecuted = true";
    document.head.appendChild(script);
    return window.__onepassInlineExecuted !== true;
  });
  check("CSP 阻止内联脚本执行", cspBlocked);

  await seedStore(page, storeWithDefaults());
  const golden = await generate(page);
  check("S5-15 生产 UI 复现 GV-001", golden === EXPECT.golden, golden);

  // 刷新后同输入同输出（确定性），不依赖任何调试钩子。
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="site-input"]', { timeout: 20000 });
  const again = await generate(page);
  check("刷新后同输入同输出（确定性）", again === golden, again);

  await seedStore(page, storeWithDefaults({ length: 11 }));
  const len11 = await generate(page);
  check("S5-15 生产 UI 复现非默认长度向量", len11 === EXPECT.len11, len11);

  await seedStore(page, storeWithDefaults());
  await click(page, "account-toggle");
  await setValue(page, "account-input", "用户@例子");
  await setValue(page, "revision-input", "7");
  const rev7 = await generate(page, { master: "测试主密码-🔐" });
  check("S5-15 生产 UI 复现 Unicode 账号 + Revision 7 向量", rev7 === EXPECT.rev7Unicode, rev7);

  // 自包含例外元数据：不同 Salt、仅数字字符集、长度 12、Mask 4。
  await click(page, "open-exception");
  const exceptionMetadata = {
    protocol: "onepass-modern-v1",
    profileSalt: OTHER_SALT,
    siteId: "other.example",
    accountId: "",
    revision: 0,
    length: 12,
    charset: "0123456789",
    requiredMask: 4,
  };
  await setValue(page, "exception-json", JSON.stringify(exceptionMetadata));
  await setValue(page, "master-input", MASTER);
  await page.waitForSelector('[data-testid="exception-generate"]:not([disabled])', { timeout: 15000 });
  await click(page, "exception-generate");
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 40000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="generated-password"]')?.textContent?.trim().length > 0, {
    timeout: 40000,
  });
  await click(page, "toggle-visibility");
  await sleep(80);
  const exception = await page.evaluate(
    () => document.querySelector('[data-testid="generated-password"]')?.textContent?.trim() ?? "",
  );
  check("S5-15 生产 UI 复现例外 Salt 数字向量", exception === EXPECT.exceptionDigits, exception);

  check(
    "生成确实经由 Worker",
    requests.some((url) => /\/assets\/worker-[^/]+\.js/.test(url)),
    requests.filter((url) => url.includes("worker")).join(","),
  );
  check("无未捕获错误", errors.length === 0, errors.join(" | "));
  check("无三方请求", requests.every((url) => url.startsWith(server.url)), requests.filter((url) => !url.startsWith(server.url)).join(","));

  const e2eParam = await browser.newPage();
  await e2eParam.goto(`${pageBase}?e2e=1`, { waitUntil: "networkidle0" });
  check("?e2e=1 在生产包仍无钩子", await e2eParam.evaluate(() => window.__onepassV1Debug === undefined));
  await e2eParam.close();
} catch (error) {
  check("生产冒烟执行未抛错", false, error.stack ?? String(error));
} finally {
  const failed = checks.filter((item) => !item.ok);
  const report = {
    generatedAt: new Date().toISOString(),
    dist: path.relative(ROOT, DIST).replaceAll("\\", "/"),
    browser: version,
    executablePath,
    result: failed.length === 0 ? "PASS" : "FAIL",
    checks,
  };
  await mkdir(path.dirname(OUT), { recursive: true });
  await writeFile(OUT, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await browser.close();
  await server.close();
  console.log(`\n${failed.length === 0 ? "生产冒烟通过" : "生产冒烟失败"}（${checks.length} 项）→ ${path.relative(ROOT, OUT)}`);
  if (failed.length > 0) process.exitCode = 1;
}
