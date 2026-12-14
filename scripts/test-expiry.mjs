/**
 * Stage 5 S5-08：结果过期机制验证（真实 120 秒 + 测试时钟边界）。
 *
 * 覆盖：
 *  1) 真实墙钟等待 120 秒，结果自动清除；
 *  2) 后台定时器延迟不延长逻辑有效期（恢复可见时按绝对截止时间补算）；
 *  3) 点击“显示”前检查过期（不产生明文）；
 *  4) 点击“复制”前检查过期（不读取已过期结果）；
 *  5) 旧截止时间不会清除新结果（计时器按代际作废）。
 *
 * 说明：第 2–5 项通过覆盖 window.Date.now 的测试时钟模拟，报告会明确标注；
 * 只有第 1 项是真实墙钟测试。模拟时间推进不承诺等于真实时间流逝。
 *
 * 用法：node scripts/test-expiry.mjs [--dist v1/dist] [--json reports/Stage5_验证/_raw/expiry.json]
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./lib/browser.mjs";
import { startServer } from "./serve-dist.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const DIST = path.resolve(ROOT, argValue("--dist", "v1/dist"));
const OUT = path.resolve(ROOT, argValue("--json", "reports/Stage5_验证/_raw/expiry.json"));
const PORT = Number(argValue("--port", "48133"));
const SKIP_REAL = process.argv.includes("--skip-real");
const GOLDEN_SALT = "AAECAwQFBgcICQoLDA0ODw";
const COMMON72 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-";
const MASTER = "test-only-master-🔒";
const PASSWORD = "YFyzkdYua9m$Z6_p";

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` · ${detail}` : ""}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function goldenStore() {
  return {
    schema: "onepass.v1.store",
    version: 3,
    profile: {
      id: "p-golden",
      name: "Golden",
      protocol: "onepass-modern-v1",
      saltB64: GOLDEN_SALT,
      domainRule: "modern-domain-v1",
      defaults: { length: 16, charset: COMMON72, requiredMask: 15 },
      fingerprint: "F5C5-70C8-9E20",
      createdAt: "2026-12-13T00:00:00.000Z",
      updatedAt: "2026-12-13T00:00:00.000Z",
    },
    legacy: [],
    migration: { pending: false, candidateId: null, notes: [] },
    preferences: {},
  };
}

async function seed(page) {
  await page.evaluate((value) => localStorage.setItem("onepass.v1.store", JSON.stringify(value)), goldenStore());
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
  await sleep(60);
}

async function generate(page, { site = "example.com", reveal = false } = {}) {
  await setValue(page, "site-input", site);
  await setValue(page, "master-input", MASTER);
  try {
    await page.waitForSelector('[data-testid="generate-button"]:not([disabled])', { timeout: 15000 });
  } catch (error) {
    const dump = await page.evaluate(() => ({
      site: document.querySelector('[data-testid="site-input"]')?.value ?? "",
      masterLength: document.querySelector('[data-testid="master-input"]')?.value?.length ?? 0,
      disabled: document.querySelector('[data-testid="generate-button"]')?.disabled ?? null,
      policyError: document.querySelector('[data-testid="policy-errors-main"]')?.textContent?.trim() ?? "",
      notice: document.querySelector('[role="status"]')?.textContent?.trim() ?? "",
      hasResult: Boolean(document.querySelector('[data-testid="generated-password"]')),
      siteConfirm: Boolean(document.querySelector('[data-testid="site-confirm"]')),
    }));
    throw new Error(`${error.message} :: ${JSON.stringify(dump)}`);
  }
  await page.click('[data-testid="generate-button"]');
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 40000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="generated-password"]')?.textContent?.trim().length > 0, {
    timeout: 40000,
  });
  if (reveal) {
    await page.click('[data-testid="toggle-visibility"]');
    await page.waitForFunction(
      () => {
        const text = document.querySelector('[data-testid="generated-password"]')?.textContent?.trim() ?? "";
        return text.length > 0 && !text.includes("•");
      },
      { timeout: 10000 },
    );
  }
}

const server = await startServer({ root: DIST, port: PORT, host: "127.0.0.1" });
const { browser } = await launchBrowser(true);
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (err) => errors.push(err.message));

try {
  await page.goto(`${server.url}/`, { waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="create-profile"]', { timeout: 15000 });
  await seed(page);

  // ---------- 1. 真实 120 秒等待（--skip-real 跳过，仅用于本地调试） ----------
  if (!SKIP_REAL) {
  const start = Date.now();
  await generate(page);
  await page.click('[data-testid="toggle-visibility"]');
  const visible = await page.evaluate(
    () => document.querySelector('[data-testid="generated-password"]')?.textContent?.trim() ?? "",
  );
  check("真实等待前结果可读且与 GV-001 一致", visible === PASSWORD, visible);
  let elapsed = 0;
  let cleared = false;
  while (Date.now() - start < 130_000) {
    cleared = await page.evaluate(() => !document.querySelector('[data-testid="generated-password"]'));
    if (cleared) break;
    await sleep(1000);
  }
  elapsed = Date.now() - start;
  check("真实 120 秒后结果自动清除", cleared, `elapsed=${elapsed}ms`);
  check("真实过期耗时不早于 120 秒", elapsed >= 118_000, `elapsed=${elapsed}ms`);
  check("真实过期耗时不明显超过 120 秒（轮询误差内）", elapsed <= 126_000, `elapsed=${elapsed}ms`);
  const expiredNotice = await page.evaluate(
    () => document.querySelector('[role="status"]')?.textContent?.trim() ?? "",
  );
  check("真实过期有明确提示", expiredNotice.includes("自动清除"), expiredNotice);
  check("真实等待期间无未捕获错误", errors.length === 0, errors.join(" | "));
  }

  // ---------- 2. 后台延迟：恢复可见时按绝对截止时间补算 ----------
  await generate(page);
  await page.evaluate(() => {
    window.__realNow = Date.now.bind(Date);
    window.__shift = 121_000;
    Date.now = () => window.__realNow() + window.__shift;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await sleep(200);
  const bgCleared = await page.evaluate(() => !document.querySelector('[data-testid="generated-password"]'));
  check("后台延迟后恢复可见：按真实截止时间清除", bgCleared);
  await page.evaluate(() => {
    Date.now = window.__realNow;
  });

  // ---------- 3. 点击显示前检查过期 ----------
  await generate(page);
  await page.evaluate(() => {
    window.__realNow = Date.now.bind(Date);
    Date.now = () => window.__realNow() + 121_000;
  });
  await page.click('[data-testid="toggle-visibility"]');
  await sleep(100);
  const revealBlocked = await page.evaluate(() => {
    const node = document.querySelector('[data-testid="generated-password"]');
    const text = node?.textContent ?? "";
    return { absent: node === null, hasPlaintext: text.includes(window.__expected ?? "YFyzkdYua9m$Z6_p") };
  });
  check("过期后点击“显示”不产生明文，且结果被清除", revealBlocked.absent && !revealBlocked.hasPlaintext, JSON.stringify(revealBlocked));
  await page.evaluate(() => {
    Date.now = window.__realNow;
  });

  // ---------- 4. 点击复制前检查过期 ----------
  await generate(page);
  await page.evaluate(() => {
    window.__realNow = Date.now.bind(Date);
    Date.now = () => window.__realNow() + 121_000;
  });
  await page.click('[data-testid="copy-password"]');
  await sleep(100);
  const copyBlocked = await page.evaluate(() => ({
    absent: !document.querySelector('[data-testid="generated-password"]'),
    feedback: document.querySelector('[data-testid="copy-feedback"]')?.textContent?.trim() ?? "",
  }));
  check("过期后点击“复制”不读取已过期结果", copyBlocked.absent, JSON.stringify(copyBlocked));
  await page.evaluate(() => {
    Date.now = window.__realNow;
  });

  // ---------- 5. 旧截止时间不能清除新结果 ----------
  await generate(page, { reveal: true });
  const staleDeadline = await page.evaluate(() => Date.now() + 120_000);
  await sleep(250); // 拉开两次生成的截止时间差，确保“越过旧截止、仍早于新截止”存在稳定窗口。
  // 用不同站点生成新结果：等待明文变化，确保拿到的是第二次派生而非旧 DOM。
  await generate(page, { site: "example.org", reveal: true });
  await page.waitForFunction(
    () => {
      const text = document.querySelector('[data-testid="generated-password"]')?.textContent?.trim() ?? "";
      return text.length > 0 && text !== "YFyzkdYua9m$Z6_p";
    },
    { timeout: 40000 },
  );
  await page.evaluate((deadline) => {
    window.__realNow = Date.now.bind(Date);
    // 越过旧结果的截止时间（+200ms），但仍早于新结果的截止时间。
    Date.now = () => deadline + 200;
    document.dispatchEvent(new Event("visibilitychange"));
  }, staleDeadline);
  await sleep(200);
  const newResultAlive = await page.evaluate(() => ({
    alive: Boolean(document.querySelector('[data-testid="generated-password"]')),
    notice: document.querySelector('[role="status"]')?.textContent?.trim() ?? "",
    panelText: document.querySelector('[data-testid="result-panel"]')?.textContent?.trim()?.slice(0, 80) ?? "",
  }));
  check("旧截止时间不会清除新结果", newResultAlive.alive, JSON.stringify(newResultAlive));
  await page.evaluate(() => {
    Date.now = window.__realNow;
  });
} catch (error) {
  check("过期测试执行未抛错", false, error.stack ?? String(error));
} finally {
  const failed = checks.filter((item) => !item.ok);
  const report = {
    generatedAt: new Date().toISOString(),
    dist: path.relative(ROOT, DIST).replaceAll("\\", "/"),
    note: "仅第 1 项为真实墙钟等待；第 2–5 项用覆盖 Date.now 的测试时钟模拟，不代表真实时间流逝。",
    result: failed.length === 0 ? "PASS" : "FAIL",
    checks,
  };
  await mkdir(path.dirname(OUT), { recursive: true });
  await writeFile(OUT, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await browser.close();
  await server.close();
  console.log(`\n${failed.length === 0 ? "过期测试通过" : "过期测试失败"}（${checks.length} 项）→ ${path.relative(ROOT, OUT)}`);
  if (failed.length > 0) process.exitCode = 1;
}
