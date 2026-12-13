/**
 * 诊断：记录页面加载期间的失败请求与控制台错误，用于解释浏览器验证里的 console error。
 * 用途：V05 报告中「唯一 404 是 /favicon.ico」的复现证据。
 * 用法：
 *   cd wasm-poc
 *   node scripts\diag-console.mjs                 # 默认 Chrome，输出 reports/_raw/v05_console_probe.json
 *   node scripts\diag-console.mjs --browser=edge
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { startServer } from "./serve-dist.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const stage1 = resolve(root, "..");
const raw = join(stage1, "reports/_raw");

const argv = new Map(
  process.argv.slice(2).map((arg) => {
    const [k, ...rest] = arg.split("=");
    return [k.replace(/^--/, ""), rest.join("=")];
  }),
);
const BROWSER = argv.get("browser") ?? "chrome";
const PAGE = argv.get("page") ?? "v05.html";

const CANDIDATES = {
  chrome: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    join(process.env.LOCALAPPDATA ?? "", "Google\\Chrome\\Application\\chrome.exe"),
  ],
  edge: [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ],
};
const exe = (CANDIDATES[BROWSER] ?? []).filter(Boolean).find((p) => existsSync(p));
if (!exe) throw new Error(`未找到 ${BROWSER} 可执行文件`);

const { server, url } = await startServer({ root: "dist", port: 0 });
const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();
const failedResponses = [];
const requestFailures = [];
const consoleMessages = [];
page.on("response", (res) => {
  if (res.status() >= 400) failedResponses.push({ status: res.status(), url: res.url() });
});
page.on("requestfailed", (req) => requestFailures.push({ url: req.url(), error: req.failure()?.errorText }));
page.on("console", (msg) => consoleMessages.push({ type: msg.type(), text: msg.text() }));
await page.goto(`${url.replace(/\/+$/, "")}/${PAGE}`, { waitUntil: "networkidle0" });

const payload = {
  generatedAt: new Date().toISOString(),
  browser: { name: BROWSER, executablePath: exe, version: await browser.version() },
  page: PAGE,
  url,
  failedResponses,
  requestFailures,
  consoleMessages,
  conclusion: failedResponses.length === 1 && failedResponses[0].url.endsWith("/favicon.ico")
    ? "唯一 4xx 为浏览器自动请求的 /favicon.ico；与页面逻辑无关"
    : "存在非 favicon 的失败请求，需要排查",
};
mkdirSync(raw, { recursive: true });
const out = join(raw, `v05_console_probe_${BROWSER}.json`);
writeFileSync(out, JSON.stringify(payload, null, 2) + "\n", "utf-8");
console.log(JSON.stringify({ failedResponses, requestFailures, console: consoleMessages.length }, null, 2));
console.log(`output ${out}`);
await browser.close();
server.close();
