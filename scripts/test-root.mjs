/**
 * Stage 3 根入口 E2E：验证「版本选择页」收敛后的真实浏览器行为。
 *
 * 覆盖：
 *   1. 静态产物：根文件齐全、无 sw.js、build-meta 结构与尺寸、pwa.html 迁移页写法；
 *   2. 根页面：标题/两版入口卡片/构建元数据渲染、无缓存管理 UI、无根 SW 注册；
 *   3. 旧入口兼容：/pwa.html?x=1#h 跳转到 /v0/pwa.html?x=1#h（保留 query 与 hash）；
 *   4. 子应用资源：/v0/ 与 /v1/ 可加载、关键资源 200、目录 301 行为与 GitHub Pages 等价；
 *   5. 历史根 SW 退役：在隔离的 fixture 站点注册假旧根 SW 与 1pass-/image-cache/onepass-root-* 缓存，
 *      刷新后验证被注销/删除，而 onepass-v0-*、onepass-v1-*、other-cache 保留，/v0/ 子 scope 注册不受影响；
 *      无旧根 SW 注册时保留通用名 image-cache；二次刷新验证幂等（不重复注销/删除、不报错），并检查控制台可见退役日志；
 *   6. 根入口不产生跨 origin 请求；
 *   7. V0 历史配置恢复：从同源 localStorage 恢复密码长度与迭代次数，并生成一致密码。
 *
 * 结果写入 reports/Stage3_验证/_raw/root/e2e_root.json（不覆盖 Stage 2 的既有证据）。
 */
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { launchBrowser, trackRequests } from "./lib/browser.mjs";
import { copyTree, readText, writeText } from "./lib/fsx.mjs";
import { startServer } from "./serve-dist.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argValue = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const DIST = path.resolve(ROOT, argValue("--dist", "dist"));
const RAW_DIR = path.join(ROOT, "reports", "Stage3_验证", "_raw", "root");
const RESULT_FILE = path.join(RAW_DIR, "e2e_root.json");
const LEGACY_SW_SOURCE = `// 测试用假旧根 SW：只用于验证根入口的退役逻辑，不缓存任何东西。
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
`;

// 子 scope（/v0/）注册：验证根入口的退役只处理根 scope，不碰子应用自己的 SW。
const SUB_SCOPE_SW_SOURCE = `// 测试用：子应用 SW。
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
`;

// 升级路径回归：模拟旧 0.5.x 根 SW 用 cacheFirst 遮蔽 /app.js 与 /styles.css。
// 旧页面脚本被换成一段无效内容，验证退役只依赖内联脚本（不依赖根 app.js）。
const BLOCKING_SW_SOURCE = `// 测试用：遮蔽入口资源的旧根 SW。
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open("1pass-precache-shadow")
      .then((cache) =>
        cache.put("./app.js", new Response("/* old 0.5.0 app.js */", { headers: { "content-type": "text/javascript" } })),
      ),
  );
});
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.endsWith("/app.js") || url.pathname.endsWith("/styles.css")) {
    event.respondWith(caches.match("./app.js").then((cached) => cached || fetch(event.request)));
  }
});
`;

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok: Boolean(ok), detail: String(detail ?? "") });
}
function checkEqual(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `实际=${JSON.stringify(actual)} 预期=${JSON.stringify(expected)}`);
}

async function startServerWithFallback(options) {
  try {
    return await startServer(options);
  } catch (error) {
    if (error?.code !== "EADDRINUSE") throw error;
    console.warn(`[root] 端口 ${options.port} 被占用，改用随机端口`);
    return await startServer({ ...options, port: 0 });
  }
}

function stripJsComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

let browser = null;
const tempDirs = [];
const servers = [];

async function main() {
  const meta = JSON.parse(await readText(path.join(DIST, "build-meta.json")));
  const sizeOf = async (rel) => (await stat(path.join(DIST, rel))).size;

  // -------------------------------------------------------------------------
  // 1. 静态产物
  // -------------------------------------------------------------------------
  const ROOT_FILES = ["index.html", "styles.css", "app.js", "pwa.html", "build-meta.json", "favicon.ico"];
  const missing = ROOT_FILES.filter((file) => !existsSync(path.join(DIST, file)));
  check("dist 根文件齐全（6 个）", missing.length === 0, missing.length ? `缺失：${missing.join(", ")}` : ROOT_FILES.join(", "));
  check("dist/sw.js 不存在", !existsSync(path.join(DIST, "sw.js")));

  check("build-meta.schemaVersion ≥ 2", meta.schemaVersion >= 2, `实际=${meta.schemaVersion}`);
  check(
    "build-meta 保留 buildId/v1BuildId/v0Version/builtAt/sizes",
    ["version", "buildId", "v1BuildId", "v0Version", "builtAt", "sizes"].every((key) => key in meta),
    Object.keys(meta).join(", "),
  );
  check("build-meta.serviceWorker.root === none", meta.serviceWorker?.root === "none", JSON.stringify(meta.serviceWorker));
  check("build-meta v1 缓存命名 onepass-v1-<v1BuildId>", meta.serviceWorker?.v1 === `onepass-v1-${meta.v1BuildId}`, meta.serviceWorker?.v1);
  check("build-meta v0 缓存命名为 onepass-v0-*", meta.serviceWorker?.v0 === "onepass-v0-*", meta.serviceWorker?.v0);

  const sizeKeys = ["rootIndexBytes", "rootAppBytes", "rootStylesBytes", "rootPwaBytes", "v1AssetsBytes", "v0TotalBytes"];
  check("build-meta.sizes 含 6 个尺寸字段", sizeKeys.every((key) => Number.isFinite(meta.sizes?.[key])), JSON.stringify(meta.sizes));
  check("sizes.rootIndexBytes 与磁盘一致", meta.sizes.rootIndexBytes === (await sizeOf("index.html")));
  check("sizes.rootAppBytes 与磁盘一致", meta.sizes.rootAppBytes === (await sizeOf("app.js")));
  check("sizes.rootPwaBytes 与磁盘一致", meta.sizes.rootPwaBytes === (await sizeOf("pwa.html")));

  const indexHtml = await readText(path.join(DIST, "index.html"));
  const appJs = await readText(path.join(DIST, "app.js"));
  const pwaHtml = await readText(path.join(DIST, "pwa.html"));
  check(
    "index.html 不注册/更新 Service Worker",
    !/serviceWorker\.register|serviceWorker\.ready|\.update\(\)/.test(indexHtml),
  );
  check(
    "index.html 内联历史根 SW 退役脚本（不依赖根 app.js）",
    /getRegistrations/.test(indexHtml) &&
      /unregister\(\)/.test(indexHtml) &&
      indexHtml.includes("1pass-") &&
      indexHtml.includes("image-cache") &&
      indexHtml.includes("onepass-root-"),
  );
  check(
    "index.html 入口资源带构建号（绕过旧根 SW 缓存）",
    indexHtml.includes(`./app.js?v=${meta.buildId}`) && indexHtml.includes(`./styles.css?v=${meta.buildId}`),
    `buildId=${meta.buildId}`,
  );
  check("app.js 不再读写 onepass.v1.store", !stripJsComments(appJs).includes("onepass.v1.store"));
  check("app.js 不注册 Service Worker", !/serviceWorker\.register/.test(appJs));
  check("app.js 不读写版本配置存储", !/localStorage\.(get|set)Item|indexedDB/.test(appJs));

  check("pwa.html 使用 location.replace 跳转", pwaHtml.includes("location.replace"));
  check("pwa.html 保留 query 与 hash", pwaHtml.includes("location.search") && pwaHtml.includes("location.hash"));
  check('pwa.html 目标为 "./v0/pwa.html"', pwaHtml.includes('"./v0/pwa.html"'));
  check("pwa.html 含 noscript meta refresh 兜底", /<noscript>[\s\S]*?http-equiv="refresh"[\s\S]*?<\/noscript>/i.test(pwaHtml));
  const withoutNoscript = pwaHtml.replace(/<noscript>[\s\S]*?<\/noscript>/i, "");
  check(
    "pwa.html 的 meta refresh 只出现在 noscript 内（不会丢参数）",
    !/<meta[^>]*http-equiv="refresh"/i.test(withoutNoscript),
  );

  // -------------------------------------------------------------------------
  // 2. 启动服务与浏览器
  // -------------------------------------------------------------------------
  const port = Number(process.env.ROOT_TEST_PORT ?? 48102);
  const mainServer = await startServerWithFallback({ root: DIST, port });
  servers.push(mainServer);

  const fixtureDir = await mkdtemp(path.join(os.tmpdir(), "onepass-root-legacy-sw-"));
  tempDirs.push(fixtureDir);
  await copyTree(DIST, fixtureDir);
  await writeText(path.join(fixtureDir, "sw.js"), LEGACY_SW_SOURCE);
  await writeText(path.join(fixtureDir, "v0", "e2e-scope-sw.js"), SUB_SCOPE_SW_SOURCE);
  const legacyServer = await startServer({ root: fixtureDir, port: 0 });
  servers.push(legacyServer);

  const launched = await launchBrowser();
  browser = launched.browser;
  console.log(`[root] 浏览器 ${launched.version}`);

  // -------------------------------------------------------------------------
  // 3. 根页面
  // -------------------------------------------------------------------------
  const page = await browser.newPage();
  const requests = trackRequests(page);
  const pageConsole = [];
  page.on("console", (message) => pageConsole.push(message.text()));
  await page.goto(`${mainServer.url}/`, { waitUntil: "load" });
  await page
    .waitForFunction(
      (expected) => document.querySelector("#meta-v1-build")?.textContent?.trim() === expected,
      { timeout: 15000 },
      meta.v1BuildId,
    )
    .catch(() => {});
  await page
    .waitForFunction(() => document.documentElement.dataset.legacyRootSw === "retired", { timeout: 15000 })
    .catch(() => {});

  const dom = await page.evaluate(() => {
    const text = (el) => (el ? el.textContent.trim() : "");
    return {
      title: document.title,
      h1: text(document.querySelector("h1")),
      links: [...document.querySelectorAll(".cards a")].map((a) => a.getAttribute("href")),
      pills: [...document.querySelectorAll(".pill")].map((el) => el.textContent.trim()),
      v0Version: text(document.querySelector("#meta-v0-version")),
      v0VersionMeta: text(document.querySelector("#meta-v0-version-meta")),
      v1Build: text(document.querySelector("#meta-v1-build")),
      build: text(document.querySelector("#meta-build")),
      builtAt: text(document.querySelector("#meta-built-at")),
      builtAtAttr: document.querySelector("#meta-built-at")?.getAttribute("datetime") ?? null,
      notice: text(document.querySelector(".notice")),
      managementUi: Boolean(document.querySelector("button, table, input, select, #purge-root, #refresh, #export")),
    };
  });

  check("根入口标题为 OnePass", dom.title === "OnePass" && dom.h1 === "OnePass", `title=${dom.title} h1=${dom.h1}`);
  checkEqual("版本入口卡片链接", dom.links, ["./v1/", "./v0/", "./v0/pwa.html"]);
  check(
    `卡片标注 Legacy v0 / v1 v${meta.version}（正式冻结）`,
    dom.pills.some((item) => item.includes("Legacy")) && dom.pills.some((item) => item.includes(`v${meta.version}`)),
    dom.pills.join(" | "),
  );
  check("渲染 v0 版本（卡片 + 元数据）", dom.v0Version === meta.v0Version && dom.v0VersionMeta === meta.v0Version, `${dom.v0Version} / ${dom.v0VersionMeta}`);
  check("渲染 v1 构建号", dom.v1Build === meta.v1BuildId, dom.v1Build);
  check("渲染入口构建号", dom.build === meta.buildId, dom.build);
  check(
    "渲染构建时间",
    dom.builtAt !== "…" && dom.builtAt !== "—" && dom.builtAtAttr === meta.builtAt,
    `${dom.builtAt} / ${dom.builtAtAttr}`,
  );
  check(
    "包含旧入口 /pwa.html 迁移说明与缓存边界",
    dom.notice.includes("/pwa.html") &&
      dom.notice.includes("1pass-") &&
      dom.notice.includes("image-cache") &&
      dom.notice.includes("仅在检测到旧根 SW"),
  );
  check("已移除缓存管理/清理 UI", !dom.managementUi);

  const swState = await page.evaluate(async () => {
    const registrations = await navigator.serviceWorker.getRegistrations();
    return {
      registrations: registrations.map((registration) => {
        const worker = registration.active || registration.waiting || registration.installing;
        return `${registration.scope} ${worker?.scriptURL ?? ""}`;
      }),
      controller: navigator.serviceWorker.controller?.scriptURL ?? null,
      dataset: { ...document.documentElement.dataset },
    };
  });
  check("页面报告历史根 SW 退役完成", swState.dataset.legacyRootSw === "retired", JSON.stringify(swState.dataset));
  check(
    "控制台输出退役日志",
    pageConsole.some((line) => line.startsWith("[root] retired legacy service worker:")),
    pageConsole.filter((line) => line.startsWith("[root]")).join(" | ") || "无 [root] 日志",
  );
  check("无根 SW 注册（含 /sw.js）", swState.registrations.length === 0, swState.registrations.join(" | "));
  check("页面不受 Service Worker 控制", swState.controller === null, swState.controller);

  const foreignRequests = requests.filter((url) => !url.startsWith(mainServer.url));
  check("根入口无跨 origin 请求", foreignRequests.length === 0, foreignRequests.join(", "));
  const swRequests = requests.filter((url) => /\/sw\.js(\?|$)/.test(url));
  check("根入口未请求 /sw.js", swRequests.length === 0, swRequests.join(", "));
  const subAppRequests = requests.filter((url) => /\/(v0|v1)\//.test(url));
  check("根入口不加载 v0/v1 业务资源", subAppRequests.length === 0, subAppRequests.join(", "));

  const swResponse = await fetch(`${mainServer.url}/sw.js`, { redirect: "manual" });
  check("/sw.js 返回 404（根 SW 已移除）", swResponse.status === 404, String(swResponse.status));

  // 没有旧根 SW 注册时，不得删除通用名 image-cache（避免误删同源其它应用的缓存）。
  const cacheGuardPage = await browser.newPage();
  await cacheGuardPage.goto(`${mainServer.url}/`, { waitUntil: "load" });
  await cacheGuardPage.evaluate(async () => {
    await caches.open("image-cache");
    await caches.open("other-cache");
  });
  await cacheGuardPage
    .waitForFunction(() => document.documentElement.dataset.legacyRootSw === "retired", { timeout: 15000 })
    .catch(() => {});
  await cacheGuardPage.reload({ waitUntil: "load" });
  await cacheGuardPage
    .waitForFunction(() => document.documentElement.dataset.legacyRootSw === "retired", { timeout: 15000 })
    .catch(() => {});
  const cacheGuard = await cacheGuardPage.evaluate(async () => ({
    caches: await caches.keys(),
    dataset: { ...document.documentElement.dataset },
  }));
  check(
    "无旧根 SW 注册时保留 image-cache",
    cacheGuard.caches.includes("image-cache") && cacheGuard.dataset.legacyRootCacheDeleted === "0",
    JSON.stringify(cacheGuard),
  );
  check(
    "无旧根 SW 注册时保留其它应用缓存",
    cacheGuard.caches.includes("other-cache"),
    cacheGuard.caches.join(", "),
  );
  await cacheGuardPage.close();

  // -------------------------------------------------------------------------
  // 4. 旧入口 /pwa.html 兼容
  // -------------------------------------------------------------------------
  await page.goto(`${mainServer.url}/pwa.html?x=1#h`, { waitUntil: "domcontentloaded" });
  await page
    .waitForFunction(() => location.pathname.endsWith("/v0/pwa.html"), { timeout: 20000 })
    .catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 300));
  const finalUrl = page.url();
  check("旧入口 /pwa.html 跳转保留 query 与 hash", finalUrl === `${mainServer.url}/v0/pwa.html?x=1#h`, finalUrl);

  // -------------------------------------------------------------------------
  // 5. 子应用资源
  // -------------------------------------------------------------------------
  const v0Page = await browser.newPage();
  const v0Response = await v0Page.goto(`${mainServer.url}/v0/`, { waitUntil: "domcontentloaded" });
  const v0Title = await v0Page.title();
  check("/v0/ 可加载", v0Response.status() === 200 && v0Title.length > 0, `${v0Response.status()} ${v0Title}`);
  const v0Assets = await v0Page.evaluate(async () => {
    const list = ["./bundle.js", "./app.js", "./sw.js", "./pwa.html"];
    const out = {};
    for (const rel of list) {
      try {
        const response = await fetch(rel, { cache: "no-store" });
        out[rel] = response.status;
      } catch {
        out[rel] = "ERR";
      }
    }
    return out;
  });
  check("/v0/ 关键资源 200", Object.values(v0Assets).every((status) => status === 200), JSON.stringify(v0Assets));

  const v1Page = await browser.newPage();
  const v1Response = await v1Page.goto(`${mainServer.url}/v1/`, { waitUntil: "domcontentloaded" });
  const v1Title = await v1Page.title();
  check("/v1/ 可加载", v1Response.status() === 200 && v1Title.length > 0, `${v1Response.status()} ${v1Title}`);
  const v1Assets = await v1Page.evaluate(async () => {
    const list = ["./site.webmanifest", "./sw.js", "./favicon.ico", "./favicon-32x32.png", "./logo.svg", "./android-chrome-192x192.png"];
    const out = {};
    for (const rel of list) {
      try {
        const response = await fetch(rel, { cache: "no-store" });
        out[rel] = response.status;
      } catch {
        out[rel] = "ERR";
      }
    }
    return out;
  });
  check("/v1/ 关键资源 200", Object.values(v1Assets).every((status) => status === 200), JSON.stringify(v1Assets));

  const slashRedirect = await fetch(`${mainServer.url}/v1`, { redirect: "manual" });
  check(
    "目录请求 301 到带斜杠路径（与 GitHub Pages 一致）",
    slashRedirect.status === 301 && slashRedirect.headers.get("location") === "/v1/",
    `${slashRedirect.status} ${slashRedirect.headers.get("location")}`,
  );

  // -------------------------------------------------------------------------
  // 6. V0 历史配置恢复（同源 localStorage；使用合成配置，不接触真实用户数据）
  // -------------------------------------------------------------------------
  const v0Config = {
    salt: "test-only-v0-salt-2026",
    itCount: "50",
    charset: "94",
    passOutLen: "16",
    domain: "migration-test.example",
    username: "synthetic-user",
    master: "test-only-v0-master",
  };
  const v0Errors = [];
  v0Page.on("pageerror", (error) => v0Errors.push(String(error)));
  v0Page.on("dialog", (dialog) => dialog.accept());
  await v0Page.goto(`${mainServer.url}/v0/pwa.html`, { waitUntil: "domcontentloaded" });
  await v0Page.waitForSelector("#onePass");
  await v0Page.bringToFront();
  await v0Page.evaluate(() => {
    for (const key of ["onepass.salt", "onepass.itCount", "onepass.charset", "onepass.passOutLen", "onepass.user-confirm"]) {
      localStorage.removeItem(key);
    }
  });
  await v0Page.evaluate((config) => {
    localStorage.setItem("onepass.salt", config.salt);
    localStorage.setItem("onepass.itCount", config.itCount);
    localStorage.setItem("onepass.charset", config.charset);
    localStorage.setItem("onepass.passOutLen", config.passOutLen);
    localStorage.setItem("onepass.user-confirm", "true");
  }, v0Config);
  await v0Page.reload({ waitUntil: "domcontentloaded" });
  await v0Page.waitForSelector("#onePass");
  const v0Restored = await v0Page.evaluate(() => ({
    salt: document.querySelector("#salt")?.value ?? null,
    itCount: document.querySelector("#itCount")?.value ?? null,
    passOutLen: document.querySelector("#passOutLen")?.value ?? null,
  }));
  check(
    "V0 从 localStorage 恢复历史 salt、密码长度与迭代次数",
    v0Restored.salt === v0Config.salt &&
      v0Restored.itCount === v0Config.itCount &&
      v0Restored.passOutLen === v0Config.passOutLen,
    JSON.stringify(v0Restored),
  );
  await v0Page.evaluate((config) => {
    const set = (selector, value) => {
      document.querySelector(selector).value = value;
    };
    set("#domain", config.domain);
    set("#name", config.username);
    set("#pass", config.master);
    document.querySelector("#op_keygen").textContent = "";
  }, v0Config);
  await v0Page.click('#onePass button[type="submit"]');
  await v0Page.waitForFunction(
    () => document.querySelector("#op_keygen")?.textContent?.trim().length > 0,
    { timeout: 15000 },
  );
  const v0Password = await v0Page.$eval("#op_keygen", (element) => element.textContent.trim());
  check(
    "V0 使用恢复配置生成与历史页面一致的密码",
    v0Password === "OBoN'h)2oC=CzPh$" && v0Errors.length === 0,
    `${v0Password} / ${v0Errors.join(" | ") || "无页面错误"}`,
  );
  await v0Page.evaluate(() => {
    for (const key of ["onepass.salt", "onepass.itCount", "onepass.charset", "onepass.passOutLen", "onepass.user-confirm"]) {
      localStorage.removeItem(key);
    }
  });
  await v0Page.close();

  // -------------------------------------------------------------------------
  // 7. 历史根 SW 退役（隔离 fixture 站点，避免污染主站断言）
  // -------------------------------------------------------------------------
  const legacyPage = await browser.newPage();
  const legacyConsole = [];
  const legacyErrors = [];
  legacyPage.on("console", (message) => legacyConsole.push(message.text()));
  legacyPage.on("pageerror", (error) => legacyErrors.push(String(error)));
  await legacyPage.goto(`${legacyServer.url}/`, { waitUntil: "load" });
  const registered = await legacyPage.evaluate(async () => {
    const registration = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    await navigator.serviceWorker.ready;
    // 子 scope 注册：根入口退役不得触碰它。
    const subScope = await navigator.serviceWorker.register("./v0/e2e-scope-sw.js", { scope: "./v0/" });
    await new Promise((resolve) => {
      const timer = setInterval(() => {
        if (subScope.active) {
          clearInterval(timer);
          resolve();
        }
      }, 50);
      setTimeout(() => {
        clearInterval(timer);
        resolve();
      }, 5000);
    });
    const names = [
      "1pass-precache-e2e",
      "image-cache",
      "onepass-root-e2e-probe",
      "onepass-v0-e2e-probe",
      "onepass-v1-e2e-probe",
      "other-cache",
    ];
    for (const name of names) await caches.open(name);
    const worker = registration.active || registration.waiting || registration.installing;
    return {
      scope: registration.scope,
      script: worker?.scriptURL ?? "",
      subScope: subScope.scope,
      caches: await caches.keys(),
    };
  });
  check(
    "前置：假旧根 SW 已注册到 /sw.js",
    registered.scope === `${legacyServer.url}/` && registered.script.endsWith("/sw.js"),
    `${registered.scope} ${registered.script}`,
  );
  check(
    "前置：子 scope 假 SW 已注册到 /v0/",
    registered.subScope === `${legacyServer.url}/v0/`,
    registered.subScope,
  );
  check(
    "前置：1pass-*/image-cache/onepass-root-*/onepass-v*/other 测试缓存已建立",
    [
      "1pass-precache-e2e",
      "image-cache",
      "onepass-root-e2e-probe",
      "onepass-v0-e2e-probe",
      "onepass-v1-e2e-probe",
      "other-cache",
    ].every((name) => registered.caches.includes(name)),
    registered.caches.join(", "),
  );

  await legacyPage.reload({ waitUntil: "load" });
  await legacyPage
    .waitForFunction(() => document.documentElement.dataset.legacyRootSw === "retired", { timeout: 20000 })
    .catch(() => {});
  const retired = await legacyPage.evaluate(async () => {
    const registrations = await navigator.serviceWorker.getRegistrations();
    return {
      registrations: registrations.map((registration) => {
        const worker = registration.active || registration.waiting || registration.installing;
        return { scope: registration.scope, script: worker?.scriptURL ?? "" };
      }),
      caches: await caches.keys(),
      dataset: { ...document.documentElement.dataset },
    };
  });
  const rootRegistrations = retired.registrations.filter((entry) => entry.scope === `${legacyServer.url}/`);
  const subScopeRegistrations = retired.registrations.filter((entry) => entry.scope === `${legacyServer.url}/v0/`);

  check("前置：退役逻辑已执行", retired.dataset.legacyRootSw === "retired", JSON.stringify(retired.dataset));
  check(
    "历史根 SW 已被注销",
    rootRegistrations.length === 0,
    rootRegistrations.map((entry) => entry.scope).join(", ") || "无根注册",
  );
  check(
    "子 scope（/v0/）注册未被触碰",
    subScopeRegistrations.length === 1 && subScopeRegistrations[0].script.endsWith("/v0/e2e-scope-sw.js"),
    subScopeRegistrations.map((entry) => `${entry.scope} ${entry.script}`).join(" | ") || "无子 scope 注册",
  );
  check(
    "控制台输出退役日志（fixture）",
    legacyConsole.some((line) => line.startsWith("[root] retired legacy service worker:")),
    legacyConsole.filter((line) => line.startsWith("[root]")).join(" | ") || "无 [root] 日志",
  );
  check("旧根缓存 1pass-* 已删除", !retired.caches.includes("1pass-precache-e2e"), retired.caches.join(", "));
  check("旧根缓存 image-cache 已删除", !retired.caches.includes("image-cache"), retired.caches.join(", "));
  check("旧根缓存 onepass-root-* 已删除", !retired.caches.includes("onepass-root-e2e-probe"), retired.caches.join(", "));
  check("onepass-v0-* 缓存保留", retired.caches.includes("onepass-v0-e2e-probe"), retired.caches.join(", "));
  check("onepass-v1-* 缓存保留", retired.caches.includes("onepass-v1-e2e-probe"), retired.caches.join(", "));
  check("其它应用缓存 other-cache 保留", retired.caches.includes("other-cache"), retired.caches.join(", "));
  check(
    "退役计数只覆盖旧根资源",
    Number(retired.dataset.legacyRootSwUnregistered) === 1 && Number(retired.dataset.legacyRootCacheDeleted) === 3,
    JSON.stringify(retired.dataset),
  );
  const legacyHeading = await legacyPage.$eval("h1", (element) => element.textContent.trim());
  check("退役过程不阻塞页面渲染", legacyHeading === "OnePass", legacyHeading);

  // 幂等：退役完成后再刷新，不应重复注销/重复删除，也不应报错。
  legacyErrors.length = 0;
  await legacyPage.reload({ waitUntil: "load" });
  await legacyPage
    .waitForFunction(() => document.documentElement.dataset.legacyRootSw === "retired", { timeout: 20000 })
    .catch(() => {});
  const secondLoad = await legacyPage.evaluate(async () => ({
    dataset: { ...document.documentElement.dataset },
    registrations: (await navigator.serviceWorker.getRegistrations()).map((registration) => registration.scope),
    heading: document.querySelector("h1")?.textContent.trim() ?? "",
  }));
  check(
    "二次加载幂等：不再重复注销/删除",
    secondLoad.dataset.legacyRootSw === "retired" &&
      secondLoad.dataset.legacyRootSwUnregistered === "0" &&
      secondLoad.dataset.legacyRootCacheDeleted === "0",
    JSON.stringify(secondLoad.dataset),
  );
  check(
    "二次加载幂等：页面无报错且子 scope 仍在",
    legacyErrors.length === 0 &&
      secondLoad.heading === "OnePass" &&
      secondLoad.registrations.includes(`${legacyServer.url}/v0/`),
    `${legacyErrors.join(" | ") || "无报错"} / ${secondLoad.registrations.join(", ")}`,
  );

  // -------------------------------------------------------------------------
  // 8. 升级路径回归：旧根 SW 遮蔽 /app.js 时，内联退役必须仍然生效
  //    （0.5.x 升级到本版时旧 SW 用 cacheFirst 返回旧 app.js；若退役依赖 app.js，
  //    旧注册与旧缓存将永远清不掉，且旧 SW 的 sw.js 更新请求 404 造成死锁。）
  // -------------------------------------------------------------------------
  const shadowDir = await mkdtemp(path.join(os.tmpdir(), "onepass-root-shadow-sw-"));
  tempDirs.push(shadowDir);
  await copyTree(DIST, shadowDir);
  await writeText(path.join(shadowDir, "sw.js"), BLOCKING_SW_SOURCE);
  const shadowServer = await startServer({ root: shadowDir, port: 0 });
  servers.push(shadowServer);

  const shadowPage = await browser.newPage();
  await shadowPage.goto(`${shadowServer.url}/`, { waitUntil: "load" });
  await shadowPage.evaluate(async () => {
    await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    await navigator.serviceWorker.ready;
  });
  await shadowPage.reload({ waitUntil: "load" });
  const shadowControlled = await shadowPage.evaluate(() => Boolean(navigator.serviceWorker.controller));
  await shadowPage
    .waitForFunction(() => document.documentElement.dataset.legacyRootSw === "retired", { timeout: 20000 })
    .catch(() => {});
  const shadow = await shadowPage.evaluate(async () => ({
    dataset: { ...document.documentElement.dataset },
    registrations: (await navigator.serviceWorker.getRegistrations()).map((registration) => registration.scope),
    caches: await caches.keys(),
    heading: document.querySelector("h1")?.textContent.trim() ?? "",
    appScript: document.querySelector('script[src*="app.js"]')?.getAttribute("src") ?? "",
  }));
  check("前置：页面已被遮蔽资源的旧根 SW 控制", shadowControlled);
  check("旧 SW 遮蔽 app.js 时仍完成退役", shadow.dataset.legacyRootSw === "retired", JSON.stringify(shadow.dataset));
  check("旧 SW 遮蔽 app.js 时旧根 SW 已注销", shadow.registrations.length === 0, shadow.registrations.join(", "));
  check("旧 SW 遮蔽 app.js 时旧根缓存已删除", shadow.caches.every((name) => !name.startsWith("1pass-")), shadow.caches.join(", "));
  check("旧 SW 遮蔽 app.js 时页面仍渲染版本选择页", shadow.heading === "OnePass", shadow.heading);
  check("入口脚本按构建号引用", shadow.appScript.includes(`?v=${meta.buildId}`), shadow.appScript);

  return { meta, launched, mainServer, legacyServer, shadowServer };
}

let context = null;
try {
  context = await main();
} catch (error) {
  check("E2E 执行未中断", false, error?.stack ?? String(error));
} finally {
  if (browser) await browser.close().catch(() => {});
  await Promise.all(servers.map((server) => server.close().catch(() => {})));
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true }).catch(() => {});

  for (const item of checks) {
    console.log(`${item.ok ? "  ✓" : "  ✗"} ${item.name}${item.ok || !item.detail ? "" : ` — ${item.detail}`}`);
  }
  const failed = checks.filter((item) => !item.ok);
  const result = {
    stage: "Stage3",
    suite: "root-entry",
    generatedAt: new Date().toISOString(),
    browser: context?.launched ? { executablePath: context.launched.executablePath, version: context.launched.version } : null,
    servers: context
      ? { main: context.mainServer.url, legacyFixture: context.legacyServer.url, shadowFixture: context.shadowServer.url }
      : null,
    buildMeta: context?.meta
      ? {
          buildId: context.meta.buildId,
          v1BuildId: context.meta.v1BuildId,
          v0Version: context.meta.v0Version,
          builtAt: context.meta.builtAt,
        }
      : null,
    total: checks.length,
    passed: checks.length - failed.length,
    failed: failed.map((item) => ({ name: item.name, detail: item.detail })),
    checks,
  };
  await writeText(RESULT_FILE, JSON.stringify(result, null, 2) + "\n");

  if (failed.length > 0) {
    console.error(`\n根入口 E2E 失败 ${failed.length}/${checks.length} 项 · 结果：${RESULT_FILE}`);
    process.exitCode = 1;
  } else {
    console.log(`\n根入口 E2E 全部通过（${checks.length} 项）· 结果：${RESULT_FILE}`);
  }
}
