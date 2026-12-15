/**
 * Stage 5 S5-18：离线恢复包中的“例外元数据”恢复路径。
 *
 * 场景：没有任何全局配置（例如换机/清站点数据），只有离线恢复包与例外元数据。
 * 验证：离线包可加载；不依赖在线资源即可用自包含例外元数据生成正确密码。
 *
 * 用法：node scripts/test-offline-recovery.mjs [--pkg release/onepass-<v0Version>-<build>]
 */
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { writeFile, mkdir } from "node:fs/promises";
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
const resolvePackage = () => {
  const provided = argValue("--pkg", "");
  return provided || findLatestPackage();
};
const PKG = path.resolve(ROOT, resolvePackage());
const OUT = path.resolve(ROOT, argValue("--json", "reports/Stage5_验证/_raw/offline_recovery.json"));
const PORT = Number(argValue("--port", "48135"));

function findLatestPackage() {
  const release = path.join(ROOT, "release");
  if (!existsSync(release)) throw new Error("缺少 release/ 目录，请先运行 release:package");
  const metaPath = path.join(ROOT, "dist", "build-meta.json");
  if (!existsSync(metaPath)) throw new Error("缺少 dist/build-meta.json，请先构建");
  const version = JSON.parse(readFileSync(metaPath, "utf8")).v0Version;
  const packages = readdirSync(release).filter(
    (name) => name.startsWith("onepass-") && existsSync(path.join(release, name, "offline-v1")),
  );
  if (packages.length === 0) throw new Error("找不到含 offline-v1 的发行包");
  const matching = packages.filter((name) => name.startsWith(`onepass-${version}-`));
  const candidates = matching.length > 0 ? matching : packages;
  if (matching.length === 0) {
    console.warn(`[warn] 未找到 v0 ${version} 发行包，回退测试既有发行包（打包前门禁场景）`);
  }
  return path.join("release", candidates.sort().at(-1));
}

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` · ${detail}` : ""}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MASTER = "test-only-master-🔒";
const EXPECT = "293036797964";
const metadata = {
  protocol: "onepass-modern-v1",
  profileSalt: "AQIDBAUGBwgJCgsMDQ4PEA",
  siteId: "other.example",
  accountId: "",
  revision: 0,
  length: 12,
  charset: "0123456789",
  requiredMask: 4,
};

const layout = mkdtempSync(path.join(os.tmpdir(), "onepass-offline-"));
cpSync(path.join(PKG, "offline-v1"), path.join(layout, "v1"), { recursive: true });
check("离线恢复包包含 v1 入口与资源", existsSync(path.join(layout, "v1", "index.html")), PKG);

const server = await startServer({ root: layout, port: PORT, host: "127.0.0.1", isolation: false });
const { browser } = await launchBrowser();
const page = await browser.newPage();
const logs = [];
const requests = [];
page.on("pageerror", (error) => logs.push(`pageerror: ${error.message}`));
page.on("request", (request) => requests.push(request.url()));

async function setValue(testId, value) {
  await page.waitForSelector(`[data-testid="${testId}"]`, { timeout: 15000 });
  await page.evaluate(
    (args) => {
      const element = document.querySelector(`[data-testid="${args.testId}"]`);
      element.value = args.value;
      element.dispatchEvent(new Event("input", { bubbles: true }));
    },
    { testId, value },
  );
  await sleep(80);
}

try {
  await page.goto(`${server.url}/v1/`, { waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="no-profile"]', { timeout: 20000 });
  check("无全局配置时仍可进入离线包", true);
  check("离线包未发起第三方请求", requests.every((url) => url.startsWith(server.url)), requests.filter((url) => !url.startsWith(server.url)).join(","));

  await page.click('[data-testid="exception"]');
  await setValue("exception-json", JSON.stringify(metadata));
  await setValue("master-input", MASTER);
  await page.waitForSelector('[data-testid="exception-generate"]:not([disabled])', { timeout: 15000 });
  await page.click('[data-testid="exception-generate"]');
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 40000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="generated-password"]')?.textContent?.trim().length > 0, {
    timeout: 40000,
  });
  await page.click('[data-testid="toggle-visibility"]');
  await sleep(100);
  const password = await page.evaluate(
    () => document.querySelector('[data-testid="generated-password"]')?.textContent?.trim() ?? "",
  );
  check("离线包用例外元数据复现独立向量", password === EXPECT, password);
  check("离线恢复无未捕获错误", logs.length === 0, logs.join(" | "));
} catch (error) {
  check("离线恢复执行未抛错", false, error.stack ?? String(error));
} finally {
  const failed = checks.filter((item) => !item.ok);
  await mkdir(path.dirname(OUT), { recursive: true });
  await writeFile(
    OUT,
    `${JSON.stringify({ generatedAt: new Date().toISOString(), pkg: path.relative(ROOT, PKG).replaceAll("\\", "/"), result: failed.length === 0 ? "PASS" : "FAIL", checks }, null, 2)}\n`,
    "utf8",
  );
  await browser.close();
  server.close();
  rmSync(layout, { recursive: true, force: true });
  console.log(`\n${failed.length === 0 ? "离线恢复通过" : "离线恢复失败"}（${checks.length} 项）→ ${path.relative(ROOT, OUT)}`);
  if (failed.length > 0) process.exitCode = 1;
}
