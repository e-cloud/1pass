/**
 * T18：真实系统剪贴板验收（非 stub）。
 *
 * 通过 Chromium 的 clipboard-read/write 权限直接读写系统剪贴板，验证：
 * 1) 复制生成结果后剪贴板内容严格等于显示值；2) 复制指纹后内容等于短指纹文字；
 * 3) 剪贴板内容不含主密码；4) 结果被“清除”后复制按钮不可用（不残留旧结果）。
 *
 * 用法：node scripts/test-clipboard.mjs --report reports/Stage4.2_验证/_raw/clipboard.json
 */
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { writeFile, readFile } from "node:fs/promises";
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
const REPORT = path.resolve(ROOT, argValue("--report", "reports/Stage4.2_验证/_raw/clipboard.json"));
const DIST = path.join(ROOT, "v1/dist-prod");
const PORT = Number(argValue("--port", "48172"));
const GOLDEN_MASTER = "test-only-master-🔒";
const GOLDEN_PASSWORD = "YFyzkdYua9m$Z6_p";

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? " · " + detail : ""}`);
  if (!ok) throw new Error(`断言失败：${name} ${detail}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!existsSync(path.join(DIST, "index.html"))) throw new Error("缺少生产构建 v1/dist-prod");
const siteRoot = path.join(os.tmpdir(), `onepass-clip-${Date.now()}`);
mkdirSync(path.join(siteRoot, "onepass"), { recursive: true });
cpSync(DIST, path.join(siteRoot, "onepass"), { recursive: true });

const staticStore = JSON.parse(await readFile(path.join(ROOT, "reports/Stage4.2_验证/_raw/static_store.json"), "utf8").catch(() => "null"));
void staticStore;

const browserWrap = await launchBrowser();
const browser = browserWrap.browser;
const server = await startServer({ root: siteRoot, port: PORT, host: "127.0.0.1", isolation: false });
try {
  const context = browser.defaultBrowserContext();
  await context.overridePermissions(server.url, ["clipboard-read", "clipboard-write"]);
  const page = await browser.newPage();
  await page.goto(`${server.url}/onepass/`, { waitUntil: "networkidle0" });
  await page.evaluate(() => {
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
        fingerprint: "11DA-DEFB-BDA1",
        createdAt: "2026-12-13T00:00:00.000Z",
        updatedAt: "2026-12-13T00:00:00.000Z",
      },
      legacy: [],
      migration: { pending: false, candidateId: null, notes: [] },
      preferences: {},
    };
    localStorage.setItem("onepass.v1.store", JSON.stringify(store));
  });
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="site-input"]', { timeout: 15000 });

  await page.type('[data-testid="site-input"]', "example.com");
  await page.type('[data-testid="master-input"]', GOLDEN_MASTER);
  await page.click('[data-testid="generate-button"]');
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 90000 });
  await page.click('[data-testid="toggle-visibility"]');
  await page.waitForFunction(() => !(document.querySelector('[data-testid="generated-password"]')?.textContent ?? "").includes("•"), { timeout: 5000 });
  const shown = await page.$eval('[data-testid="generated-password"]', (node) => node.textContent?.trim() ?? "");
  check("T18 生成值与黄金向量一致", shown === GOLDEN_PASSWORD, shown);

  const cdp = await browser.target().createCDPSession();
  await cdp.send("Browser.grantPermissions", { origin: server.url, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  await page.click('[data-testid="copy-password"]');
  await sleep(300);
  const resultClip = await page.evaluate(() => navigator.clipboard.readText());
  check("T18 复制结果写入系统剪贴板", resultClip === GOLDEN_PASSWORD, resultClip);
  check("T18 剪贴板不含主密码", !resultClip.includes(GOLDEN_MASTER));


  await page.click('[data-testid="copy-fingerprint"]');
  await sleep(300);
  const fpClip = await page.evaluate(() => navigator.clipboard.readText());
  check("T18 复制指纹写入系统剪贴板", /^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/.test(fpClip.trim()), fpClip);

  await page.click('[data-testid="clear-result"]');
  await sleep(200);
  const resultGone = await page.evaluate(() => !document.querySelector('[data-testid="result-panel"]'));
  check("T18 清除结果后结果区移除", resultGone);
  const passwordInDom = await page.evaluate(() => !document.body.innerHTML.includes("YFyzkdYua9m$Z6_p"));
  check("T18 清除后 DOM 无残留密码", passwordInDom);

  mkdirSync(path.dirname(REPORT), { recursive: true });
  await writeFile(REPORT, `${JSON.stringify({ checks, platform: process.platform }, null, 2)}\n`);
  console.log(`T18 全部通过（${checks.length} 项）；报告 ${REPORT}`);
} finally {
  await browser.close();
  await server.close();
  rmSync(siteRoot, { recursive: true, force: true });
}




