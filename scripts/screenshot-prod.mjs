/**
 * T20/T21：生产构建（无测试钩子）截图与体积/依赖事实采集。
 *
 * 用法：node scripts/screenshot-prod.mjs --dist v1/dist-prod --out reports/Stage4.2_验证/prod-screens
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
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
const DIST = path.resolve(ROOT, argValue("--dist", "v1/dist-prod"));
const OUT = path.resolve(ROOT, argValue("--out", "reports/Stage4.2_验证/prod-screens"));
const REPORT = path.resolve(ROOT, argValue("--report", "reports/Stage4.2_验证/_raw/prod_screens.json"));
const SERVE_ROOT = path.join(os.tmpdir(), `onepass-prodshot-${Date.now()}`);
const GOLDEN_MASTER = "test-only-master-🔒";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!existsSync(path.join(DIST, "index.html"))) throw new Error(`缺少生产构建：${DIST}`);
mkdirSync(OUT, { recursive: true });
mkdirSync(path.join(SERVE_ROOT, "onepass"), { recursive: true });
cpSync(DIST, path.join(SERVE_ROOT, "onepass"), { recursive: true });

// 体积
const files = [];
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else {
      const bytes = statSync(full).size;
      const gzip = /\.(js|css|html|svg)$/.test(entry.name) ? gzipSync(readFileSync(full)).length : null;
      files.push({ file: path.relative(DIST, full).split(path.sep).join("/"), bytes, gzip });
    }
  }
}
walk(DIST);
const total = files.reduce((sum, f) => sum + f.bytes, 0);
const totalGzip = files.reduce((sum, f) => sum + (f.gzip ?? 0), 0);

const swText = readFileSync(path.join(DIST, "sw.js"), "utf8");
const buildId = /const BUILD_ID = "([^"]+)"/.exec(swText)?.[1] ?? null;
const html = readFileSync(path.join(DIST, "index.html"), "utf8");
const external = [...html.matchAll(/https?:\/\/[^"' )]+/g)].map((m) => m[0]).filter((url) => !url.includes("127.0.0.1"));
const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1]?.replace(/<[^>]+>/g, "") ?? null;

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

const browserWrap = await launchBrowser();
const browser = browserWrap.browser;
const server = await startServer({ root: SERVE_ROOT, port: 48173, host: "127.0.0.1", isolation: false });
const shots = [];
async function shot(page, name) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  shots.push({ name, file: path.relative(ROOT, file).split(path.sep).join("/") });
}
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  await page.goto(`${server.url}/onepass/`, { waitUntil: "networkidle0" });
  await page.evaluate((value) => localStorage.setItem("onepass.v1.store", JSON.stringify(value)), store);
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="site-input"]');
  await shot(page, "01-generate-empty");

  await page.type('[data-testid="site-input"]', "example.com");
  await page.type('[data-testid="master-input"]', GOLDEN_MASTER);
  await page.click('[data-testid="generate-button"]');
  await page.waitForSelector('[data-testid="result-panel"]', { timeout: 90000 });
  await shot(page, "02-generate-result");

  await page.click('[data-testid="settings-button"]');
  await page.waitForSelector('[data-testid="settings-panel"]');
  await shot(page, "03-settings");
  await page.click('[data-testid="back-button"]');
  await page.waitForSelector('[data-testid="generate-panel"]');

  await page.click('[data-testid="policy-toggle"]');
  await sleep(250);
  await shot(page, "04-policy-editor");

  await page.click('[data-testid="account-toggle"]');
  await sleep(250);
  await shot(page, "05-account-expanded");

  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="site-input"]');
  await shot(page, "06-mobile");

  await page.setViewport({ width: 320, height: 720, deviceScaleFactor: 2 });
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="site-input"]');
  await shot(page, "07-mobile-320");

  mkdirSync(path.dirname(REPORT), { recursive: true });
  await writeFile(
    REPORT,
    `${JSON.stringify(
      {
        dist: path.relative(ROOT, DIST).split(path.sep).join("/"),
        buildId,
        htmlH1: h1,
        externalUrls: external,
        totalBytes: total,
        totalGzipBytes: totalGzip,
        v1Bytes: total,
        v1GzipBytes: totalGzip,
        files: files.sort((a, b) => b.bytes - a.bytes),
        shots,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`生产截图 ${shots.length} 张；总计 ${total} bytes（gzip ${totalGzip}）；构建 ${buildId}`);
  for (const shot of shots) console.log(` - ${shot.file}`);
} finally {
  await browser.close();
  await server.close();
  rmSync(SERVE_ROOT, { recursive: true, force: true });
}

