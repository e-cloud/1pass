/**
 * 用真实 Chrome 截图预览（不依赖浏览器扩展桥）。
 * 用法：node scripts/screenshot-pages.mjs [--base=http://127.0.0.1:48200/1pass] [--out=reports/Stage3_验证/_raw/screenshots]
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { launchBrowser } from "./lib/browser.mjs";

const args = new Map(
  process.argv
    .slice(2)
    .filter((item) => item.startsWith("--"))
    .map((item) => {
      const [key, ...rest] = item.slice(2).split("=");
      return [key, rest.join("=")];
    }),
);
const BASE = (args.get("base") ?? "http://127.0.0.1:48200/1pass").replace(/\/$/, "");
const OUT = path.resolve(args.get("out") ?? "reports/Stage3_验证/_raw/screenshots");

const pages = [
  { name: "root", url: `${BASE}/`, width: 1100, height: 800 },
  { name: "v1-generate", url: `${BASE}/v1/`, width: 1100, height: 900, seedStore: true },
  { name: "v1-profiles", url: `${BASE}/v1/`, width: 1100, height: 900, seedStore: true, click: "配置" },
  { name: "v1-settings", url: `${BASE}/v1/`, width: 1100, height: 900, seedStore: true, click: "设置" },
  { name: "v0-install", url: `${BASE}/v0/`, width: 1100, height: 900 },
  { name: "v0-pwa", url: `${BASE}/v0/pwa.html`, width: 1100, height: 900 },
];

const store = {
  schema: "onepass.v1.store",
  version: 1,
  profiles: [
    {
      id: "p-shot",
      name: "预览 example.com",
      siteInput: "https://example.com/login",
      siteId: "example.com",
      domainSource: "auto",
      saltB64: "AAECAwQFBgcICQoLDA0ODw",
      accounts: [{ accountId: "" }, { accountId: "bob" }],
      revision: 0,
      length: 16,
      charsetId: "common72",
      charset: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-",
      mask: 15,
      kdf: { m_kib: 65536, t: 3, p: 1 },
      kdfPreset: "recommended",
      fingerprint: "8930-40B6-30F2",
      createdAt: "2026-12-13T00:00:00.000Z",
      updatedAt: "2026-12-13T00:00:00.000Z",
    },
  ],
  preferences: { activeProfileId: "p-shot", rememberMasterInSession: false },
};

await mkdir(OUT, { recursive: true });
const { browser, version } = await launchBrowser();
console.log(`[screenshot] ${version}`);
try {
  const context = browser.defaultBrowserContext();
  for (const item of pages) {
    const page = await context.newPage();
    await page.setViewport({ width: item.width, height: item.height, deviceScaleFactor: 1 });
    await page.goto(item.url, { waitUntil: "networkidle0" }).catch(() => page.goto(item.url, { waitUntil: "domcontentloaded" }));
    if (item.seedStore) {
      await page.evaluate((value) => localStorage.setItem("onepass.v1.store", JSON.stringify(value)), store);
      await page.reload({ waitUntil: "networkidle0" });
    }
    if (item.click) {
      await page.evaluate((label) => {
        [...document.querySelectorAll("nav button")].find((button) => button.textContent?.trim() === label)?.click();
      }, item.click);
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
    await page.waitForFunction(() => document.body.innerText.trim().length > 0, { timeout: 15000 }).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 400));
    const file = path.join(OUT, `${item.name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    console.log(`[screenshot] ${file}`);
    await page.close();
  }
} finally {
  await browser.close();
}
