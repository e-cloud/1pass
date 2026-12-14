/**
 * Stage 5 S5-15：生产构建（无 VITE_E2E）的 UI→Worker 冒烟。
 *
 * 目的：证明生产包没有诊断钩子、CSP 生效、首次配置→生成→显示全链路可用，
 * 且密码长度/字符集/分类符合默认规则（不落任何真实密码，使用公开测试主密码）。
 * 用法：node scripts/test-prod-smoke.mjs [--dist v1/dist-prod] [--json reports/Stage5_验证/_raw/prod_smoke.json]
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
const COMMON72 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-";
const MASTER = "test-only-master-🔒";

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` · ${detail}` : ""}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const server = await startServer({ root: DIST, port: PORT, host: "127.0.0.1" });
const { browser, executablePath, version } = await launchBrowser(true);
const page = await browser.newPage();
const errors = [];
const requests = [];
page.on("pageerror", (err) => errors.push(err.message));
page.on("request", (req) => requests.push(req.url()));

try {
  await page.goto(`${server.url}/`, { waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="create-profile"]', { timeout: 15000 });
  check("生产包无诊断钩子", await page.evaluate(() => window.__onepassV1Debug === undefined));
  await page.click('[data-testid="create-profile"]');
  // generate-panel 是常驻外层容器；真正的“已建配置”信号是站点输入框出现。
  await page.waitForSelector('[data-testid="site-input"]', { timeout: 20000 });

  const cspBlocked = await page.evaluate(() => {
    const script = document.createElement("script");
    script.textContent = "window.__onepassInlineExecuted = true";
    document.head.appendChild(script);
    return window.__onepassInlineExecuted !== true;
  });
  check("CSP 阻止内联脚本执行", cspBlocked);

  await page.evaluate((value) => {
    const input = document.querySelector('[data-testid="site-input"]');
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, "example.com");
  await sleep(150);
  await page.evaluate((value) => {
    const input = document.querySelector('[data-testid="master-input"]');
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, MASTER);
  await page.click('[data-testid="generate-button"]');
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  await page.click('[data-testid="toggle-visibility"]');
  const password = await page.evaluate(
    () => document.querySelector('[data-testid="generated-password"]')?.textContent?.trim() ?? "",
  );
  check("生产包生成 16 位密码", password.length === 16, `${password.length}`);
  check(
    "密码字符集属于 common72",
    [...password].every((char) => COMMON72.includes(char)),
    [...new Set(password)].join(""),
  );
  check(
    "密码包含四类字符",
    /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password) && /[^A-Za-z0-9]/.test(password),
  );
  check(
    "生成确实经由 Worker",
    requests.some((url) => /\/assets\/worker-[^/]+\.js/.test(url)),
    requests.filter((url) => url.includes("worker")).join(","),
  );
  check("无未捕获错误", errors.length === 0, errors.join(" | "));
  check("无三方请求", requests.every((url) => url.startsWith(server.url)), requests.filter((url) => !url.startsWith(server.url)).join(","));

  // 生产包确定性：刷新后同一输入必须得到同一密码（不复用任何诊断钩子）。
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="site-input"]', { timeout: 20000 });
  await page.evaluate((value) => {
    const input = document.querySelector('[data-testid="site-input"]');
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, "example.com");
  await sleep(150);
  await page.evaluate((value) => {
    const input = document.querySelector('[data-testid="master-input"]');
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, MASTER);
  await page.click('[data-testid="generate-button"]');
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  await page.click('[data-testid="toggle-visibility"]');
  const second = await page.evaluate(
    () => document.querySelector('[data-testid="generated-password"]')?.textContent?.trim() ?? "",
  );
  check("刷新后同输入同输出（确定性）", second === password, second);

  const e2eParam = await browser.newPage();
  await e2eParam.goto(`${server.url}/?e2e=1`, { waitUntil: "networkidle0" });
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
