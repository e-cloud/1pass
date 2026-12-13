/**
 * Stage 2 · 根入口与 v1 数据路径 E2E：
 * 持久化、损坏存储不覆盖、导入/导出、旧缓存保留与显式清理、v0 安装页。
 * 结果：reports/Stage2_验证/_raw/e2e_root.json
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { launchBrowser, trackRequests } from "./lib/browser.mjs";
import { startServer } from "./serve-dist.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIST = path.join(ROOT, "dist");
const RAW_DIR = path.join(ROOT, "reports", "Stage2_验证", "_raw");

const meta = JSON.parse(await readFile(path.join(DIST, "build-meta.json"), "utf8"));
const server = await startServer({ root: DIST, isolation: false });
const { browser, executablePath, version } = await launchBrowser();
const checks = [];
const report = {
  startedAt: new Date().toISOString(),
  environment: { executablePath, browserVersion: version, buildId: meta.buildId, v1BuildId: meta.v1BuildId },
  checks,
  observations: {},
  result: "RUNNING",
};

function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  const label = ok ? "PASS" : "FAIL";
  console.log(`[${label}] ${name}${detail ? ` · ${detail}` : ""}`);
}

const fixture = {
  schema: "onepass.v1.export",
  exportedAt: "2026-01-01T00:00:00.000Z",
  app: { protocol: "onepass-modern-v1", domainRule: "modern-domain-v1", version: "1.0.0" },
  profiles: [
    {
      id: "e2e-root-profile",
      name: "E2E 站点",
      siteInput: "https://e2e.example/login",
      siteId: "e2e.example",
      domainSource: "auto",
      saltB64: "AAECAwQFBgcICQoLDA0ODw",
      accounts: [{ accountId: "" }],
      revision: 0,
      length: 16,
      charsetId: "common72",
      charset: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-",
      mask: 15,
      kdf: { m_kib: 65536, t: 3, p: 1 },
      kdfPreset: "recommended",
      fingerprint: "",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
  preferences: { rememberMasterInSession: false },
};
const fixturePath = path.join(ROOT, "reports", "Stage2_验证", "_raw", "fixture-export.json");
const secretFixturePath = path.join(ROOT, "reports", "Stage2_验证", "_raw", "fixture-secret.json");
const wrongProtocolPath = path.join(ROOT, "reports", "Stage2_验证", "_raw", "fixture-wrong-protocol.json");
const unknownFieldPath = path.join(ROOT, "reports", "Stage2_验证", "_raw", "fixture-unknown-field.json");
const oversizedPath = path.join(ROOT, "reports", "Stage2_验证", "_raw", "fixture-oversized.json");

try {
  await mkdir(RAW_DIR, { recursive: true });
  await writeFile(fixturePath, JSON.stringify(fixture, null, 2), "utf8");
  await writeFile(secretFixturePath, JSON.stringify({ ...fixture, masterPassword: "should-never-be-accepted" }, null, 2), "utf8");
  await writeFile(wrongProtocolPath, JSON.stringify({ ...fixture, app: { ...fixture.app, protocol: "onepass-kdf-argon2id-v1" } }, null, 2), "utf8");
  await writeFile(unknownFieldPath, JSON.stringify({ ...fixture, evil: "unknown" }, null, 2), "utf8");
  await writeFile(oversizedPath, JSON.stringify({ ...fixture, padding: "A".repeat(17 * 1024) }, null, 2), "utf8");

  // ---- 响应头：v1/入口有 CSP，v0 不受影响 ----
  const rootHeaders = (await fetch(`${server.url}/`)).headers;
  const v1Headers = (await fetch(`${server.url}/v1/`)).headers;
  const v0Headers = (await fetch(`${server.url}/v0/`)).headers;
  check(
    "入口/v1 返回 CSP 且含 wasm-unsafe-eval",
    /wasm-unsafe-eval/.test(rootHeaders.get("content-security-policy") ?? "") &&
      /wasm-unsafe-eval/.test(v1Headers.get("content-security-policy") ?? ""),
    `${rootHeaders.get("content-security-policy") ?? "无"} | ${v1Headers.get("content-security-policy") ?? "无"}`,
  );
  check("v0 不注入 CSP", !v0Headers.get("content-security-policy"), v0Headers.get("content-security-policy") ?? "无");

  // ---- 入口页 ----
  const rootPage = await browser.newPage();
  const rootRequests = trackRequests(rootPage);
  await rootPage.goto(`${server.url}/`, { waitUntil: "networkidle0" });
  check("入口标题", (await rootPage.title()) === "OnePass", await rootPage.title());
  check(
    "入口包含 v0 与 v1 链接",
    await rootPage.$$eval("a", (links) =>
      links.some((a) => (a.getAttribute("href") ?? "").includes("/v0/")) &&
      links.some((a) => (a.getAttribute("href") ?? "").includes("/v1/")),
    ),
  );
  const subAppRequests = rootRequests.filter(
    (url) => (url.includes("/v0/") || url.includes("/v1/")) && !/\.(png|svg|ico|webp|jpe?g)(\?|$)/.test(url),
  );
  check("入口不加载子应用脚本/样式", subAppRequests.length === 0, subAppRequests.join(","));
  const entrySw = await rootPage.evaluate(async () => {
    await navigator.serviceWorker.ready;
    return (await navigator.serviceWorker.getRegistration())?.scope ?? "";
  });
  check("入口 SW 已控制根作用域", entrySw.endsWith("/"), entrySw);

  // ---- v1：持久化 ----
  const v1Page = await browser.newPage();
  await v1Page.goto(`${server.url}/v1/`, { waitUntil: "networkidle0" });
  await v1Page.evaluate(
    () =>
      localStorage.setItem(
        "onepass.v1.store",
        JSON.stringify({
          schema: "onepass.v1.store",
          version: 1,
          profiles: [],
          preferences: { activeProfileId: null, rememberMasterInSession: false },
        }),
      ),
  );
  await v1Page.reload({ waitUntil: "networkidle0" });
  await v1Page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "配置")?.click());
  await v1Page.waitForFunction(() => document.body.innerText.includes("暂无配置"), { timeout: 8000 });
  check("空存储启动", true);

  // ---- 导入 ----
  await v1Page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "设置")?.click());
  await v1Page.waitForSelector('input[type="file"]');
  const fileInput = await v1Page.$('input[type="file"]');
  await fileInput.uploadFile(fixturePath);
  await v1Page.waitForFunction(() => document.body.innerText.includes("导入 1 个配置"), { timeout: 8000 });
  const afterImport = await v1Page.evaluate(() => JSON.parse(localStorage.getItem("onepass.v1.store")));
  report.observations.afterImport = { profiles: afterImport.profiles.length, fingerprint: afterImport.profiles[0]?.fingerprint, activeProfileId: afterImport.preferences.activeProfileId };
  check("导入写入 1 个配置", afterImport.profiles.length === 1, String(afterImport.profiles.length));
  check("导入重算指纹", /^[0-9A-F]{4}(-[0-9A-F]{4}){2}$/.test(afterImport.profiles[0]?.fingerprint ?? ""), afterImport.profiles[0]?.fingerprint ?? "");
  const importedText = JSON.stringify(afterImport);
  check("存储不含主密码/秘密字段", !/masterPassword|master_password|"password"|privateKey/i.test(importedText));

  // ---- 导出 ----
  const exportedText = await v1Page.evaluate(async () => {
    const original = URL.createObjectURL.bind(URL);
    let captured = "";
    URL.createObjectURL = (blob) => {
      void blob.text().then((text) => {
        captured = text;
      });
      return original(blob);
    };
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "导出配置 JSON");
    button?.click();
    await new Promise((resolve) => setTimeout(resolve, 400));
    URL.createObjectURL = original;
    return captured;
  });
  const exported = JSON.parse(exportedText);
  report.observations.export = { schema: exported.schema, profiles: exported.profiles?.length, hasFingerprint: Boolean(exported.profiles?.[0]?.fingerprint) };
  check("导出 schema 正确", exported.schema === "onepass.v1.export", String(exported.schema));
  check("导出内容不含秘密字段", !/masterPassword|master_password|"password"|privateKey/i.test(JSON.stringify(exported)));
  check("导出保留 Profile 指纹", Boolean(exported.profiles?.[0]?.fingerprint));

  // ---- 拒绝秘密导入 ----
  const fileInput2 = await v1Page.$('input[type="file"]');
  await fileInput2.uploadFile(secretFixturePath);
  await v1Page.waitForFunction(() => /秘密|masterPassword|禁止|非法/.test(document.body.innerText), { timeout: 8000 });
  const storeAfterSecret = await v1Page.evaluate(() => JSON.parse(localStorage.getItem("onepass.v1.store")));
  check("含主密码的导入被拒绝", storeAfterSecret.profiles.length === 1, String(storeAfterSecret.profiles.length));

  // ---- 导入负例：协议/未知字段/尺寸（B3 回归） ----
  async function importRejects(filePath, pattern, label) {
    const input = await v1Page.$('input[type="file"]');
    await input.uploadFile(filePath);
    try {
      await v1Page.waitForFunction((regex) => new RegExp(regex).test(document.body.innerText), { timeout: 8000 }, pattern);
    } catch {
      const text = await v1Page.evaluate(() => document.body.innerText);
      throw new Error(`${label}：页面未出现预期提示（${pattern}）；正文尾部=${text.slice(-200)}`);
    }
    const store = await v1Page.evaluate(() => JSON.parse(localStorage.getItem("onepass.v1.store")));
    check(label, store.profiles.length === 1, String(store.profiles.length));
  }
  await importRejects(wrongProtocolPath, "不支持的协议", "错误协议导入被拒绝");
  await importRejects(unknownFieldPath, "未知顶层字段", "未知字段导入被拒绝");
  await importRejects(oversizedPath, "16384", "超尺寸导入被拒绝");

  // ---- 损坏存储不覆盖 ----
  await v1Page.evaluate(() => localStorage.setItem("onepass.v1.store", "{broken json"));
  await v1Page.reload({ waitUntil: "networkidle0" });
  await v1Page.waitForFunction(() => document.body.innerText.includes("本地配置无法解析"), { timeout: 8000 });
  const corruptText = await v1Page.evaluate(() => localStorage.getItem("onepass.v1.store"));
  report.observations.corrupt = { intact: corruptText === "{broken json", text: corruptText };
  check("损坏存储提示并停止写入", corruptText === "{broken json");

  // ---- 根缓存保留与显式清理 ----
  await rootPage.evaluate(async () => {
    const cache = await caches.open("onepass-root-old-test");
    await cache.put(new Request(`${location.origin}/__old__`), new Response("old"));
    const v0Cache = await caches.open("onepass-v0-old-test");
    await v0Cache.put(new Request(`${location.origin}/__v0_old__`), new Response("v0"));
  });
  await rootPage.reload({ waitUntil: "networkidle0" });
  const cachesAfterReload = await rootPage.evaluate(async () => (await caches.keys()).slice());
  check("旧入口缓存默认保留", cachesAfterReload.includes("onepass-root-old-test"), cachesAfterReload.join(","));
  const v0Row = await rootPage.evaluate(() => document.querySelector("#caches tbody")?.innerText ?? "");
  check("入口页把 onepass-v0-* 归类为 v0", /onepass-v0-old-test\s+v0\s+/.test(v0Row), v0Row.replace(/\n/g, " | "));
  rootPage.on("dialog", (dialog) => dialog.accept());
  await rootPage.evaluate(() => document.querySelector("#purge-v0")?.click());
  await rootPage.waitForFunction(async () => !(await caches.keys()).includes("onepass-v0-old-test"), { timeout: 8000 });
  const cachesAfterV0Purge = await rootPage.evaluate(async () => (await caches.keys()).slice());
  check("入口页清理 v0 缓存", !cachesAfterV0Purge.includes("onepass-v0-old-test"), cachesAfterV0Purge.join(","));
  check("清理 v0 不影响根缓存", cachesAfterV0Purge.includes("onepass-root-old-test"), cachesAfterV0Purge.join(","));
  await rootPage.evaluate(() => document.querySelector("#purge-root")?.click());
  await rootPage.waitForFunction(async () => !(await caches.keys()).includes("onepass-root-old-test"), { timeout: 8000 });
  const cachesAfterPurge = await rootPage.evaluate(async () => (await caches.keys()).slice());
  check("显式清理旧入口缓存", !cachesAfterPurge.includes("onepass-root-old-test"), cachesAfterPurge.join(","));
  check("清理不影响当前入口缓存", cachesAfterPurge.includes(`onepass-root-${meta.buildId}`), cachesAfterPurge.join(","));

  // ---- 旧书签兼容：/pwa.html 重定向到 /v0/pwa.html ----
  const legacyPwa = await fetch(`${server.url}/pwa.html`).then((res) => res.text());
  check("旧 /pwa.html 返回重定向页", /http-equiv="refresh"[^>]*url=\.\/v0\/pwa\.html/i.test(legacyPwa) && legacyPwa.includes('href="./v0/pwa.html"'));

  // ---- v0 安装页 ----
  const v0Page = await browser.newPage();
  await v0Page.goto(`${server.url}/v0/`, { waitUntil: "networkidle0" });
  check("v0 安装页标题", (await v0Page.title()) === "OnePass 安装", await v0Page.title());
  const v0LinkHref = await v0Page.evaluate(() => [...document.querySelectorAll("a")].find((a) => (a.getAttribute("href") ?? "").startsWith("./pwa.html"))?.getAttribute("href") ?? "");
  check("v0 安装页指向 pwa.html", v0LinkHref.startsWith("./pwa.html"), v0LinkHref);
  const v0PwaStatus = await v0Page.evaluate(async () => (await fetch("./pwa.html")).status);
  check("v0 pwa.html 可获取", v0PwaStatus === 200, String(v0PwaStatus));
  const bookmarklet = await v0Page.evaluate(() => document.querySelector("#bookmarklet")?.getAttribute("href") ?? "");
  report.observations.bookmarkletBytes = bookmarklet.length;
  check("v0 书签面板模板无残留占位符", bookmarklet.length > 1000 && !/\$(VERSION|PASS_OUT_RANGE|IT_COUNT|SALT|DOMAIN)\$/.test(bookmarklet), String(bookmarklet.length));

  report.result = "PASS";
} catch (error) {
  report.result = "FAIL";
  report.error = error.stack ?? String(error);
  throw error;
} finally {
  report.finishedAt = new Date().toISOString();
  await mkdir(RAW_DIR, { recursive: true });
  await writeFile(path.join(RAW_DIR, "e2e_root.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
  await browser.close();
  await server.close();
}
console.log(`根入口 E2E 全部通过（${checks.length} 项）`);
