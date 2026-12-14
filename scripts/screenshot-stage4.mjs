#!/usr/bin/env node
/**
 * Stage 4 UI 截图（生成页 / 设置页 / 窄屏）。
 * 用法：node scripts/screenshot-stage4.mjs [--out=reports/Stage4_验证/screens]
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { launchBrowser } from "./lib/browser.mjs";
import { startServer } from "./serve-dist.mjs";

const args = new Map(
  process.argv
    .slice(2)
    .filter((item) => item.startsWith("--"))
    .map((item) => {
      const [key, ...rest] = item.slice(2).split("=");
      return [key, rest.join("=")];
    }),
);

const OUT = path.resolve(args.get("out") ?? path.join("reports", "Stage4_验证", "screens"));
await mkdir(OUT, { recursive: true });

const store = {
  schema: "onepass.v1.store",
  version: 3,
  profile: {
    id: "p-shot",
    name: "全局配置",
    protocol: "onepass-modern-v1",
    saltB64: "AAECAwQFBgcICQoLDA0ODw",
    domainRule: "modern-domain-v1",
    defaults: {
      length: 16,
      charset: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-",
      requiredMask: 15,
    },
    fingerprint: "F5C5-70C8-9E20",
  },
  legacy: [],
  migration: { pending: false, candidateId: null, notes: [] },
  preferences: {},
};

const server = await startServer({ root: "dist", port: 48130, isolation: false });
const { browser } = await launchBrowser();
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 900 });
  await page.goto(`${server.url}/v1/`, { waitUntil: "networkidle0" });
  await page.evaluate((value) => localStorage.setItem("onepass.v1.store", JSON.stringify(value)), store);
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="site-input"]');
  await page.screenshot({ path: path.join(OUT, "desktop-generate.png") });

  await page.evaluate(() => document.querySelector('[data-testid="tab-settings"]').click());
  await page.waitForSelector('[data-testid="settings-panel"]');
  await page.screenshot({ path: path.join(OUT, "desktop-settings.png"), fullPage: true });

  const narrow = await browser.newPage();
  await narrow.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await narrow.goto(`${server.url}/v1/`, { waitUntil: "networkidle0" });
  await narrow.evaluate((value) => localStorage.setItem("onepass.v1.store", JSON.stringify(value)), store);
  await narrow.reload({ waitUntil: "networkidle0" });
  await narrow.waitForSelector('[data-testid="site-input"]');
  await narrow.screenshot({ path: path.join(OUT, "narrow-generate.png") });

  console.log(JSON.stringify({ server: server.url, out: OUT, files: ["desktop-generate.png", "desktop-settings.png", "narrow-generate.png"] }, null, 2));
} finally {
  await browser.close();
  await server.close();
}
