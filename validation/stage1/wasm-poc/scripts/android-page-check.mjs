/**
 * 验证 Android 手动页本身可用（桌面 Chrome 通过 HTTPS 走一遍按钮流程）。
 * 这不替代真机验证：真机结果仍为 UNVERIFIED，需要用户用手机打开后回传 JSON。
 *
 * 用法：node scripts/android-page-check.mjs [--browser=chrome|edge]
 * 输出：reports/_raw/android_page_check.json
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { ensureCert } from "./selfsigned.mjs";
import { startServer } from "./serve-dist.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const stage1 = resolve(root, "..");
const dist = join(root, "dist");

const argv = new Map(
  process.argv.slice(2).map((arg) => {
    const [k, ...rest] = arg.split("=");
    return [k.replace(/^--/, ""), rest.join("=")];
  }),
);
const BROWSER = argv.get("browser") ?? "chrome";

function findBrowser(name) {
  const candidates = {
    chrome: [
      process.env.PUPPETEER_EXECUTABLE_PATH,
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      join(process.env.LOCALAPPDATA ?? "", "Google\\Chrome\\Application\\chrome.exe"),
    ],
    edge: [
      process.env.PUPPETEER_EXECUTABLE_PATH,
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    ],
  }[name];
  const found = (candidates ?? []).filter(Boolean).find((p) => existsSync(p));
  if (!found) throw new Error(`未找到 ${name}`);
  return found;
}

if (!existsSync(join(dist, "android.html"))) throw new Error("缺少 dist/android.html，请先 npm run build");
const cert = ensureCert({ dir: join(stage1, "reports/_raw/android-page-cert"), sanIp: "127.0.0.1" });
const { url, close } = await startServer({
  root: dist, port: 0, host: "127.0.0.1", isolation: false, tls: { key: cert.key, cert: cert.cert },
});

const results = {
  schema: "onepass-modern-stage1/android-page-check/v1",
  generatedAt: new Date().toISOString(),
  browser: { name: BROWSER, version: null },
  url: `${url}android.html`,
  tls: { san: cert.san, openssl: cert.opensslVersion },
  cases: {},
};

const browser = await puppeteer.launch({
  executablePath: findBrowser(BROWSER),
  headless: true,
  ignoreHTTPSErrors: true,
  args: [
    "--disable-extensions",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-dev-shm-usage",
    // 自签证书页面专用：仅此本地验证脚本使用，验收断言仍包含真正的 TLS 握手。
    "--ignore-certificate-errors",
  ],
});
results.browser.version = await browser.version();

async function waitResult(page, path, timeout = 180000) {
  await page.waitForFunction(
    (p) => {
      const el = document.getElementById("result");
      if (!el) return false;
      try {
        const data = JSON.parse(el.value);
        return p.split(".").reduce((acc, key) => acc?.[key], data) !== undefined;
      } catch {
        return false;
      }
    },
    { timeout },
    path,
  );
  return page.$eval("#result", (el) => JSON.parse(el.value));
}

async function waitIdle(page) {
  await page.waitForFunction(
    () => [...document.querySelectorAll("button")].every((b) => !b.disabled),
    { timeout: 20000 },
  );
}

try {
  const page = await browser.newPage();
  const consoleMessages = [];
  page.on("console", (msg) => consoleMessages.push({ type: msg.type(), text: msg.text() }));
  page.on("pageerror", (err) => consoleMessages.push({ type: "pageerror", text: String(err?.message ?? err) }));
  await page.goto(`${url}android.html`, { waitUntil: "networkidle0", timeout: 60000 });
  await page.waitForFunction("typeof window.poc === 'object' && typeof window.poc.boot === 'function'", { timeout: 20000 });
  results.cases.env = await page.evaluate(() => ({
    secureContext: window.isSecureContext,
    crossOriginIsolated: window.crossOriginIsolated,
  }));

  await page.click("#btn-quick");
  let data = await waitResult(page, "cases.quick");
  results.cases.quick = data.cases.quick;
  results.cases.boot = data.cases.boot;
  results.cases.meta = data.cases.meta;
  await waitIdle(page);

  await page.click("#btn-perf");
  data = await waitResult(page, "cases.perf");
  results.cases.perf = data.cases.perf;
  await waitIdle(page);

  await page.click("#btn-cancel");
  data = await waitResult(page, "cases.cancel");
  results.cases.cold = data.cases.cold;
  results.cases.cancel = data.cases.cancel;
  results.errors = data.errors;

  results.cases.console = consoleMessages.filter((m) => m.type === "pageerror" || m.type === "error");
  results.summary = {
    pass:
      results.cases.env.secureContext === true &&
      results.cases.quick?.pass === true &&
      results.cases.quick?.simdUsed === true &&
      results.cases.quick?.mismatchedFields === 0 &&
      results.cases.perf?.profiles?.A?.deriveP50Ms > 0 &&
      results.cases.perf?.profiles?.B?.deriveP50Ms > 0 &&
      results.cases.cold?.passwordMatchesGolden === true &&
      results.cases.cold?.terminated === true &&
      results.cases.cancel?.pass === true &&
      results.errors.length === 0,
  };
  await page.close();
} finally {
  await browser.close();
  await close();
}

const outPath = join(stage1, "reports/_raw/android_page_check.json");
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
console.log(`[android-page] ${results.summary.pass ? "PASS" : "FAIL"}；输出 ${outPath}`);
process.exitCode = results.summary.pass ? 0 : 1;
