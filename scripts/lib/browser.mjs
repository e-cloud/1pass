/**
 * 浏览器自动化辅助：本机 Chrome/Edge 的真实内核，不使用下载版 Chromium。
 * 找不到浏览器时直接失败并提示设置 CHROME_PATH，绝不以“无头成功”冒充真实验证。
 */
import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";

const CANDIDATES = [
  process.env.CHROME_PATH,
  // Windows
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  // Linux（CI / ubuntu-latest）
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

export function findBrowser() {
  for (const candidate of CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("未找到 Chrome/Edge；请设置 CHROME_PATH 指向浏览器可执行文件");
}

export async function launchBrowser(options = {}) {
  const executablePath = options.executablePath ?? findBrowser();
  const headless = options.headless ?? true;
  const browser = await puppeteer.launch({
    executablePath,
    headless,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--lang=zh-CN", ...(options.args ?? [])],
  });
  const version = await browser.version();
  return { browser, executablePath, version };
}

/** 收集页面的所有请求，用于同源/隔离断言。 */
export function trackRequests(page) {
  const seen = [];
  page.on("request", (request) => seen.push(request.url()));
  return seen;
}
