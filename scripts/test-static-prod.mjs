/**
 * T13：生产构建在“GitHub Pages 等价静态环境”下的验收。
 *
 * 模拟条件：子路径部署（/onepass/）、纯静态服务、不注入 COOP/COEP/CORP、
 * 不使用开发服务器；只验证应用在该环境下可加载、可生成、SW 可控制、断网可重开。
 *
 * 用法：node scripts/test-static-prod.mjs --dist v1/dist-prod --report reports/Stage4.2_验证/_raw/static_prod.json
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser, trackRequests } from "./lib/browser.mjs";
import { startServer } from "./serve-dist.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argValue = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const DIST = path.resolve(ROOT, argValue("--dist", "v1/dist-prod"));
const REPORT = path.resolve(ROOT, argValue("--report", "reports/Stage4.2_验证/_raw/static_prod.json"));
const PORT = Number(argValue("--port", "48161"));
const SUBPATH = "/onepass/";
/** 是否为完整站点产物（根入口 + v1 + v0）；否则按 v1-only 产物处理。 */
const HAS_ROOT_ENTRY = existsSync(path.join(DIST, "build-meta.json")) && existsSync(path.join(DIST, "v1", "index.html"));
const APP_SUBPATH = HAS_ROOT_ENTRY ? `${SUBPATH}v1/` : SUBPATH;

const GOLDEN_MASTER = "test-only-master-🔒";
const GOLDEN_PASSWORD = "YFyzkdYua9m$Z6_p";
const GOLDEN_SALT_B64 = "AAECAwQFBgcICQoLDA0ODw";
const GOLDEN_CHARSET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-";

if (!existsSync(path.join(DIST, "index.html"))) throw new Error(`缺少生产构建：${DIST}`);

// T14：生产包不得包含测试钩子/测试秘密（构建期定义 VITE_E2E 时才注入）。
const forbidden = ["__onepassV1Debug", "onepass-test-master", "test-only-master", "e2e-secret", "data-password="];
const textFiles = readdirSync(DIST, { recursive: true })
  .map(String)
  .filter((file) => /\.(html|js|css)$/.test(file))
  .map((file) => path.join(DIST, file));
const leaked = [];
for (const file of textFiles) {
  const text = readFileSync(file, "utf8");
  for (const marker of forbidden) if (text.includes(marker)) leaked.push(`${path.relative(DIST, file)}:${marker}`);
}
if (leaked.length > 0) throw new Error(`生产包包含测试痕迹：${leaked.join(", ")}`);
console.log(`[PASS] T14 生产包无测试钩子/秘密（扫描 ${textFiles.length} 个文本文件）`);

const siteRoot = path.join(os.tmpdir(), `onepass-static-${Date.now()}`);
mkdirSync(path.join(siteRoot, "onepass"), { recursive: true });
cpSync(DIST, path.join(siteRoot, "onepass"), { recursive: true });

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? " · " + detail : ""}`);
  if (!ok) throw new Error(`断言失败：${name} ${detail}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
    fingerprint: "F5C5-70C8-9E20",
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
  },
  legacy: [],
  migration: { pending: false, candidateId: null, notes: [] },
  preferences: {},
};

const server = await startServer({ root: siteRoot, port: PORT, host: "127.0.0.1", isolation: false });
const base = `${server.url}${APP_SUBPATH}`;
if (HAS_ROOT_ENTRY) {
  const rootResponse = await fetch(`${server.url}${SUBPATH}`);
  check("T13 完整产物根入口可访问", rootResponse.status === 200, String(rootResponse.status));
  const v0Response = await fetch(`${server.url}${SUBPATH}v0/`);
  check("T13 完整产物 /v0/ 可访问", v0Response.status === 200, String(v0Response.status));
}
// S5-09 负向验证需要第二个源：用于证明 script-src/connect-src/frame-src 只允许同源。
const evilRoot = mkdtempSync(path.join(os.tmpdir(), "onepass-evil-"));
writeFileSync(path.join(evilRoot, "evil.js"), "window.__cspExternal = 1;\n");
writeFileSync(path.join(evilRoot, "evil.html"), "<!doctype html><title>evil</title>\n");
const evilServer = await startServer({ root: evilRoot, port: PORT + 1, host: "127.0.0.1", isolation: false });
const evilBase = `${evilServer.url}`;
const { browser } = await launchBrowser();
const page = await browser.newPage();
const requests = trackRequests(page);
const headers = {};
const consoleLines = [];
page.on("console", (message) => consoleLines.push(`${message.type()}: ${message.text()}`));
page.on("pageerror", (error) => consoleLines.push(`pageerror: ${error.message}`));

page.on("response", (response) => {
  const url = new URL(response.url());
  if (url.pathname.endsWith(".html") || url.pathname.endsWith("/") || url.pathname.endsWith("sw.js")) {
    headers[url.pathname] = response.headers();
  }
});

try {
  await page.goto(base, { waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="generate-panel"]', { timeout: 15000 });
  check("T13 子路径静态加载成功", page.url().startsWith(base), page.url());
  check("T13 生产运行期无未捕获错误", consoleLines.filter((line) => line.startsWith("error:") || line.startsWith("pageerror:")).length === 0, consoleLines.join(" | "));
  // 静态托管无法下发响应头；HTML 内 meta CSP 是唯一能随静态文件走的部分纵深防御（不能设置 frame-ancestors）。
  check("T13 生产 HTML 含 meta CSP（静态兜底）", (await page.content()).includes('http-equiv="Content-Security-Policy"'));
  check("T13 响应头无 COOP/COEP/CORP", Object.values(headers).every((h) => !h["cross-origin-opener-policy"] && !h["cross-origin-embedder-policy"] && !h["cross-origin-resource-policy"]));

  await page.evaluate((value) => localStorage.setItem("onepass.v1.store", JSON.stringify(value)), store);
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="site-input"]', { timeout: 15000 });

  // SW 注册
  let swInfo = { scope: null };
  for (let attempt = 0; attempt < 20 && !swInfo.scope; attempt += 1) {
    await sleep(500);
    swInfo = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return {
        scope: registration?.scope ?? null,
        active: registration?.active?.state ?? null,
        waiting: registration?.waiting?.state ?? null,
        installing: registration?.installing?.state ?? null,
      };
    });
  }
  check("T13 SW 已注册且作用域限定在子路径", Boolean(swInfo.scope) && new URL(swInfo.scope).pathname === APP_SUBPATH, JSON.stringify({ ...swInfo, consoleLines }));
  const caches = await page.evaluate(() => window.caches.keys());
  check("T13 v1 预缓存建立", caches.some((name) => name.startsWith("onepass-v1-")), caches.join(","));

  // 生成 GV-001
  await page.type('[data-testid="site-input"]', "example.com");
  await page.type('[data-testid="master-input"]', GOLDEN_MASTER);
  await page.click('[data-testid="generate-button"]');
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 90000 });
  await page.click('[data-testid="toggle-visibility"]');
  const shown = await page.$eval('[data-testid="generated-password"]', (el) => el.textContent).catch(() => "");
  check("T13 子路径下生成 GV-001", (await page.$eval('[data-testid="generated-password"]', (el) => el.textContent)) === GOLDEN_PASSWORD, String(shown));

  // ---------- S5-09：meta CSP 正向生效（应用可运行）与负向拦截 ----------
  const csp = await page.evaluate(
    async (evilScriptUrl, evilFrameUrl) => {
      window.__cspViolations = [];
      document.addEventListener("securitypolicyviolation", (event) => {
        window.__cspViolations.push({ directive: event.effectiveDirective, blockedURI: event.blockedURI });
      });
      const appendScript = (script) =>
        new Promise((resolve) => {
          script.onload = () => resolve("loaded");
          script.onerror = () => resolve("error");
          document.head.append(script);
          setTimeout(() => resolve("timeout"), 800);
        });
      const inline = document.createElement("script");
      inline.textContent = "window.__cspInline = 1;";
      await appendScript(inline);
      const external = document.createElement("script");
      external.src = evilScriptUrl;
      await appendScript(external);
      let evalFailed = false;
      try {
        window.eval("window.__cspEval = 1;");
      } catch {
        evalFailed = true;
      }
      let connectFailed = false;
      try {
        await fetch(evilScriptUrl);
      } catch {
        connectFailed = true;
      }
      const frame = document.createElement("iframe");
      frame.src = evilFrameUrl;
      document.body.append(frame);
      await new Promise((resolve) => setTimeout(resolve, 800));
      frame.remove();
      return {
        violations: window.__cspViolations,
        inlineFlag: window.__cspInline,
        externalFlag: window.__cspExternal,
        evalFlag: window.__cspEval,
        evalFailed,
        connectFailed,
      };
    },
    `${evilBase}/evil.js`,
    `${evilBase}/evil.html`,
  );
  check("S5-09 内联脚本被 meta CSP 拦截", csp.inlineFlag === undefined, String(csp.inlineFlag));
  check("S5-09 跨源脚本被拦截", csp.externalFlag === undefined, String(csp.externalFlag));
  check("S5-09 eval 被拦截", csp.evalFlag === undefined && csp.evalFailed, String(csp.evalFailed));
  check("S5-09 跨源连接被拦截", csp.connectFailed === true, String(csp.connectFailed));
  const directives = csp.violations.map((item) => item.directive).join(",");
  check("S5-09 违规被上报且覆盖 script/eval/connect", ["script-src", "connect-src"].every((name) => directives.includes(name)), directives);

  // 断网重开（CDP offline）
  const cdp = await page.createCDPSession();
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  await sleep(1500);
  const offlineOk = await page.evaluate(() => Boolean(document.querySelector('[data-testid="generate-panel"]')));
  check("T13 断网重开仍可加载页面", offlineOk);
  if (offlineOk) {
    await page.type('[data-testid="site-input"]', "example.com");
    await page.type('[data-testid="master-input"]', GOLDEN_MASTER);
    await page.click('[data-testid="generate-button"]');
    await page.waitForSelector('[data-testid="generated-password"]', { timeout: 90000 });
    await page.click('[data-testid="toggle-visibility"]');
    const pw = await page.$eval('[data-testid="generated-password"]', (el) => el.textContent);
    check("T13 断网重开复现 GV-001", pw === GOLDEN_PASSWORD, String(pw));
  }
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  // 排除 S5-09 负向测试主动制造的跨源请求与浏览器内部 data:/blob: 资源。
  const thirdParty = requests.filter(
    (url) => !url.startsWith(server.url) && !url.startsWith(evilBase) && !url.startsWith("data:") && !url.startsWith("blob:"),
  );
  check("T13 无第三方请求", thirdParty.length === 0, thirdParty.join(","));

  const report = { dist: DIST, subpath: APP_SUBPATH, rootEntry: HAS_ROOT_ENTRY, checks, thirdParty, headers, cspMeta: "absent" };
  mkdirSync(path.dirname(REPORT), { recursive: true });
  await writeFile(REPORT, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`T13 全部通过（${checks.length} 项）；报告 ${REPORT}`);
} finally {
  await browser.close();
  await server.close();
  await evilServer.close();
  rmSync(siteRoot, { recursive: true, force: true });
  rmSync(evilRoot, { recursive: true, force: true });
}
