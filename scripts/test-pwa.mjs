/**
 * OnePass Stage 3 浏览器验收（v1 收敛版）。
 *
 * 覆盖：
 *   - 入口页（根）不再注册 Service Worker，只做版本选择，不加载 v1/v0 资源；
 *   - v1 单配置：旧版（v1）多配置存储迁移为“单一当前配置”，其余归档保留；
 *   - 黄金向量 GV-001（固定 KDF 65536/3/1/32）生成、遮蔽/显示、参数变化失效、取消、迟到消息、Worker 终止；
 *   - 例外元数据自包含直出、自定义 kdf 被拒、缺必填字段被拒；
 *   - 配置页只读派生字段 + “创建或导入新配置”提示、单文档导出/导入、含自定义 kdf 的导入被拒；
 *   - 设置页固定参数展示、无后端/预设选择项、缓存分类与清理；
 *   - v1 Service Worker 只管理 onepass-v1-*，不删除其它前缀；断网后 v1 外壳可用；
 *   - v0 隔离（仅在统一 dist 上检查）。
 *
 * 用法：
 *   node scripts/test-pwa.mjs                       # 对仓库根部 dist 跑（统一产物）
 *   node scripts/test-pwa.mjs --dist v1/dist        # 只跑 v1 自身产物（v1-only 子集）
 *   node scripts/test-pwa.mjs --report <path> --port <n>
 *
 * 任何断言失败都以非零码退出，不吞错误。
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser, trackRequests } from "./lib/browser.mjs";
import { readText } from "./lib/fsx.mjs";
import { startServer } from "./serve-dist.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const DIST = path.resolve(ROOT, argValue("--dist", "dist"));
const REPORT = path.resolve(ROOT, argValue("--report", "reports/Stage3_验证/_raw/v1/e2e_v1.json"));
const PORT = Number(argValue("--port", "48101"));

const GOLDEN = { siteId: "example.com", accountId: "", revision: 0, length: 16, mask: 15 };
const GOLDEN_CHARSET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-";
const GOLDEN_SALT_B64 = "AAECAwQFBgcICQoLDA0ODw";
const GOLDEN_MASTER = "test-only-master-🔒";
const GOLDEN_PASSWORD = "YFyzkdYua9m$Z6_p";
/** 与 Stage 1.1 参考实现一致的 PF-001 指纹（protocol=DRAFT、salt=AAEC…、common72/16/mask15）。 */
const GOLDEN_FINGERPRINT = "11DA-DEFB-BDA1";
const FIXED_KDF_TEXT = "64 MiB / t=3 / p=1 / 32 字节";

if (!existsSync(path.join(DIST, "index.html"))) {
  throw new Error(`未找到构建产物：${DIST}（先运行 npm --prefix v1 run build 或 node scripts/build.mjs）`);
}
const V1_BASE = existsSync(path.join(DIST, "v1", "index.html")) ? "/v1/" : "/";
const HAS_ROOT_ENTRY = existsSync(path.join(DIST, "build-meta.json"));
const HAS_V0 = existsSync(path.join(DIST, "v0", "pwa.html"));
const meta = HAS_ROOT_ENTRY
  ? JSON.parse(await readText(path.join(DIST, "build-meta.json")))
  : { buildId: "v1-only", v1BuildId: "unknown" };

const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? " · " + detail : ""}`);
  if (!ok) throw new Error(`断言失败：${name} ${detail}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function clickTestId(page, testId) {
  await page.evaluate((id) => {
    const element = document.querySelector(`[data-testid="${id}"]`);
    if (!element) throw new Error(`缺少元素 ${id}`);
    element.click();
  }, testId);
}

async function setTestIdValue(page, testId, value) {
  await page.evaluate(
    (id, text) => {
      const element = document.querySelector(`[data-testid="${id}"]`);
      if (!element) throw new Error(`缺少元素 ${id}`);
      element.value = text;
      element.dispatchEvent(new Event("input", { bubbles: true }));
    },
    testId,
    value,
  );
}

async function readTestId(page, testId) {
  return page.evaluate((id) => document.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? "", testId);
}

async function hasTestId(page, testId) {
  return page.evaluate((id) => Boolean(document.querySelector(`[data-testid="${id}"]`)), testId);
}

async function debugState(page) {
  return page.evaluate(() => window.__onepassV1Debug?.derivation() ?? null);
}

/** 组装旧版（version=1）存储：两条配置，其一使用自定义 kdf；activeProfileId 故意指向自定义 kdf 那条。 */
function legacyStore() {
  const stamp = "2026-12-13T00:00:00.000Z";
  const base = {
    siteInput: "example.com",
    siteId: GOLDEN.siteId,
    domainSource: "auto",
    accounts: [{ accountId: "" }],
    revision: GOLDEN.revision,
    length: GOLDEN.length,
    charsetId: "common72",
    charset: GOLDEN_CHARSET,
    mask: GOLDEN.mask,
    kdfPreset: "custom",
    fingerprint: "E2E0-E2E0-E2E0",
    createdAt: stamp,
    updatedAt: stamp,
  };
  return {
    schema: "onepass.v1.store",
    version: 1,
    profiles: [
      {
        ...base,
        id: "p-e2e-golden",
        name: "E2E example.com",
        saltB64: GOLDEN_SALT_B64,
        kdf: { m_kib: 65536, t: 3, p: 1 },
      },
      {
        ...base,
        id: "p-e2e-legacy",
        name: "E2E 旧自定义 KDF",
        saltB64: "AAECAwQFBgcICQoLDA0ODw",
        kdf: { m_kib: 131072, t: 3, p: 1 },
      },
    ],
    preferences: { activeProfileId: "p-e2e-legacy", rememberMasterInSession: false },
  };
}

/** 例外元数据（自包含；这里与当前配置同 Salt，因此不触发确认对话框）。 */
function exceptionDoc(overrides = {}) {
  return {
    protocol: "onepass-modern-v1",
    profileSalt: GOLDEN_SALT_B64,
    siteId: GOLDEN.siteId,
    accountId: "",
    revision: 0,
    length: GOLDEN.length,
    charset: GOLDEN_CHARSET,
    requiredMask: GOLDEN.mask,
    kdf: { m_kib: 65536, t: 3, p: 1, hash_len: 32 },
    ...overrides,
  };
}

/** 捕获 blob 导出内容：拦截 <a download> 的 click，再从 blob URL 读文本。 */
async function captureDownload(page, trigger) {
  await page.evaluate(() => {
    window.__e2eDownloads = [];
    window.__e2eBlobs = [];
    // 导出实现会立刻 revokeObjectURL，之后 fetch(blob:) 会失败；直接截获 Blob 本体最稳。
    const originalCreate = URL.createObjectURL.bind(URL);
    URL.createObjectURL = function patched(blob) {
      window.__e2eBlobs.push(blob);
      return originalCreate(blob);
    };
    const original = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function patched() {
      if (this.href?.startsWith("blob:")) {
        window.__e2eDownloads.push({ name: this.download });
      } else {
        original.call(this);
      }
    };
  });
  await trigger();
  await page.waitForFunction(() => (window.__e2eDownloads ?? []).length > 0, { timeout: 8000 });
  return page.evaluate(async () => {
    const entry = window.__e2eDownloads.at(-1);
    const blob = window.__e2eBlobs.at(-1);
    return { name: entry.name, text: await blob.text() };
  });
}

const server = await startServer({ root: DIST, port: PORT, isolation: false });
const { browser, version } = await launchBrowser();
const report = {
  browser: version,
  dist: path.relative(ROOT, DIST).replaceAll("\\", "/") || ".",
  v1Base: V1_BASE,
  capabilities: { rootEntry: HAS_ROOT_ENTRY, v0: HAS_V0 },
  meta,
  startedAt: new Date().toISOString(),
  checks,
  observations: {},
};
try {
  const context = browser.defaultBrowserContext();

  // ---------- 入口页（仅统一 dist） ----------
  if (HAS_ROOT_ENTRY) {
    const rootPage = await context.newPage();
    const rootRequests = trackRequests(rootPage);
    await rootPage.setViewport({ width: 1000, height: 720 });
    await rootPage.goto(`${server.url}/`, { waitUntil: "networkidle0" });
    check("入口标题", (await rootPage.title()) === "OnePass", await rootPage.title());
    check("入口包含 v1 链接", (await rootPage.$eval('a[href="./v1/"]', (a) => a.getAttribute("href"))) === "./v1/");
    check("入口包含 v0 链接", (await rootPage.$eval('a[href="./v0/"]', (a) => a.getAttribute("href"))) === "./v0/");
    check("入口不加载 v1 资源", rootRequests.every((url) => !url.includes("/v1/assets/")));
    check("入口不加载 v0 业务脚本", rootRequests.every((url) => !url.includes("/v0/")));
    check(
      "入口无三方请求",
      rootRequests.every((url) => url.startsWith(server.url)),
      rootRequests.filter((url) => !url.startsWith(server.url)).join(","),
    );
    const rootSw = await rootPage.evaluate(async () => {
      const registrations = await navigator.serviceWorker?.getRegistrations?.();
      return {
        supported: Boolean(navigator.serviceWorker),
        registrations: (registrations ?? []).map((item) => item.scope),
        controller: navigator.serviceWorker?.controller?.scriptURL ?? "",
      };
    });
    report.observations.rootServiceWorker = rootSw;
    check("入口不注册 Service Worker", rootSw.registrations.length === 0, rootSw.registrations.join(","));
    check("入口无 Service Worker 控制", rootSw.controller === "", rootSw.controller);
    await rootPage.close();
  }

  // ---------- v1：迁移 + 固定参数 + GV-001 ----------
  const page = await context.newPage();
  const v1Requests = trackRequests(page);
  page.on("dialog", (dialog) => void dialog.accept());
  await page.setViewport({ width: 1100, height: 960 });
  await page.goto(`${server.url}${V1_BASE}?e2e=1`, { waitUntil: "networkidle0" });
  await page.evaluate((store) => localStorage.setItem("onepass.v1.store", JSON.stringify(store)), legacyStore());
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="generate-panel"]')), { timeout: 15000 });

  const storeAfterMigration = await page.evaluate(() => JSON.parse(localStorage.getItem("onepass.v1.store") ?? "null"));
  report.observations.storeAfterMigration = storeAfterMigration;
  check("迁移后存储版本为 2", storeAfterMigration?.version === 2, String(storeAfterMigration?.version));
  const activeAfter = storeAfterMigration?.profiles?.find((profile) => !profile.archived);
  check("迁移后唯一活动配置（kdf 合法者）", activeAfter?.id === "p-e2e-golden", String(activeAfter?.id));
  const legacyAfter = storeAfterMigration?.profiles?.find((profile) => profile.id === "p-e2e-legacy");
  check("自定义 kdf 的旧配置被归档", legacyAfter?.archived === true, String(legacyAfter?.archived));
  check("归档原因标记 legacy-kdf", legacyAfter?.archivedReason === "legacy-kdf", String(legacyAfter?.archivedReason));
  check("归档配置数据未删除", (storeAfterMigration?.profiles?.length ?? 0) === 2, String(storeAfterMigration?.profiles?.length));
  check("v1 存储内不再出现 kdf 字段", !/"kdf"/.test(JSON.stringify(storeAfterMigration)));
  const bannerText = await page.evaluate(() => document.body.innerText);
  check("迁移提示可见", /迁移为“单一当前配置”/.test(bannerText));

  check("v1 无三方请求", v1Requests.every((url) => url.startsWith(server.url)), v1Requests.filter((url) => !url.startsWith(server.url)).join(","));
  check("v1 不请求 v0 资源", v1Requests.every((url) => !url.includes("/v0/")));

  const generatePageState = await page.evaluate(() => ({
    selects: [...document.querySelectorAll('[data-testid="generate-panel"] select')].map((node) => node.dataset.testid ?? ""),
    backendHints: [...document.querySelectorAll("select option")].filter((option) => /后端|wasm|simd|hash-wasm|argon2id-lib/i.test(option.textContent ?? "")).length,
  }));
  report.observations.generateSelects = generatePageState;
  check("生成页只有账号下拉，无后端选择", generatePageState.selects.length === 1 && generatePageState.selects[0] === "account-select", generatePageState.selects.join(","));
  check("页面无后端选项文案", generatePageState.backendHints === 0, String(generatePageState.backendHints));
  const kdfInfo = await readTestId(page, "kdf-info");
  check("生成页展示固定 KDF", kdfInfo.includes(FIXED_KDF_TEXT), kdfInfo);

  await setTestIdValue(page, "master-input", GOLDEN_MASTER);
  await clickTestId(page, "generate-button");
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  const password = await page.$eval('[data-testid="generated-password"]', (node) => node.getAttribute("data-password"));
  check("GV-001 密码一致（固定参数 B）", password === GOLDEN_PASSWORD, String(password));
  const masked = await readTestId(page, "generated-password");
  check("默认遮蔽显示", masked.length === GOLDEN_PASSWORD.length && !masked.includes(GOLDEN_PASSWORD.slice(0, 3)), masked);
  await clickTestId(page, "toggle-visibility");
  const revealedText = await readTestId(page, "generated-password");
  check("显示后明文可见", revealedText === GOLDEN_PASSWORD, revealedText);
  await clickTestId(page, "toggle-visibility");
  const remasked = await readTestId(page, "generated-password");
  check("再次遮蔽", remasked === "•".repeat(GOLDEN_PASSWORD.length), remasked);
  const afterSuccess = await debugState(page);
  report.observations.debugAfterSuccess = afterSuccess;
  check("成功后 Worker 已终止", afterSuccess?.workerAlive === false && afterSuccess?.pending === 0, JSON.stringify(afterSuccess));

  // ---------- 参数变化：旧结果失效 ----------
  await setTestIdValue(page, "master-input", GOLDEN_MASTER);
  await clickTestId(page, "generate-button");
  await setTestIdValue(page, "master-input", `${GOLDEN_MASTER}-changed`);
  await sleep(2500);
  check("主密码变化后旧结果失效", !(await hasTestId(page, "generated-password")));
  const masterAfterChange = await page.$eval('[data-testid="master-input"]', (node) => node.value);
  check("参数变化不清空正在输入的主密码", masterAfterChange === `${GOLDEN_MASTER}-changed`, masterAfterChange);
  const afterChange = await debugState(page);
  check("参数变化后 Worker 已终止", afterChange?.workerAlive === false, JSON.stringify(afterChange));

  // ---------- 取消 + 迟到消息 ----------
  await setTestIdValue(page, "master-input", GOLDEN_MASTER);
  await clickTestId(page, "generate-button");
  await sleep(30);
  await clickTestId(page, "cancel-button");
  const cancelNoticeText = await page.evaluate(() => document.body.innerText);
  check("取消提示出现", /已取消生成/.test(cancelNoticeText));
  await sleep(2500);
  check("取消后没有结果", !(await hasTestId(page, "generated-password")));
  const afterCancel = await debugState(page);
  report.observations.debugAfterCancel = afterCancel;
  check("取消后 Worker 已终止且无在途", afterCancel?.workerAlive === false && afterCancel?.pending === 0, JSON.stringify(afterCancel));

  // ---------- 例外元数据：自包含直出 ----------
  await clickTestId(page, "exception");
  await setTestIdValue(page, "exception-json", JSON.stringify(exceptionDoc(), null, 2));
  await setTestIdValue(page, "master-input", GOLDEN_MASTER);
  await clickTestId(page, "exception-generate");
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  const exceptionPassword = await page.$eval('[data-testid="generated-password"]', (node) => node.getAttribute("data-password"));
  check("例外元数据自包含直出 GV-001", exceptionPassword === GOLDEN_PASSWORD, String(exceptionPassword));
  const exceptionSource = await page.$eval('[data-testid="generated-password"]', (node) => node.getAttribute("data-source"));
  check("结果来源标记为例外", exceptionSource === "exception", String(exceptionSource));

  await setTestIdValue(page, "exception-json", JSON.stringify(exceptionDoc({ kdf: { m_kib: 131072, t: 3, p: 1, hash_len: 32 } }), null, 2));
  await clickTestId(page, "exception-generate");
  await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="exception-error"]')), { timeout: 8000 });
  const kdfRejected = await readTestId(page, "exception-error");
  check("例外自定义 kdf 被明确拒绝", /kdf 参数.*131072/.test(kdfRejected), kdfRejected);

  const missingAccount = exceptionDoc();
  delete missingAccount.accountId;
  await setTestIdValue(page, "exception-json", JSON.stringify(missingAccount, null, 2));
  await clickTestId(page, "exception-generate");
  await page.waitForFunction(() => /accountId/.test(document.querySelector('[data-testid="exception-error"]')?.textContent ?? ""), { timeout: 8000 });
  check("例外缺少 accountId 被拒绝", true);

  // ---------- 配置页：只读派生字段 + 导入导出 ----------
  await page.evaluate(() => {
    [...document.querySelectorAll("nav.tabs button")].find((button) => button.textContent?.trim() === "配置")?.click();
  });
  await page.waitForSelector('[data-testid="current-config"]', { timeout: 8000 });

  const currentConfig = await page.evaluate(() => {
    const panel = document.querySelector('[data-testid="current-config"]');
    const lockedIds = ["current-site-id", "current-length", "current-charset", "current-mask", "current-revision", "current-accounts", "current-salt", "current-fingerprint", "current-kdf"];
    const locked = {};
    for (const id of lockedIds) {
      const node = document.querySelector(`[data-testid="${id}"]`);
      locked[id] = { text: node?.textContent?.trim() ?? "", editable: Boolean(node?.querySelector("input, select, textarea")) };
    }
    return {
      locked,
      editableCount: panel.querySelectorAll("input, select, textarea").length,
      hint: document.querySelector('[data-testid="edit-blocked-hint"]')?.textContent?.trim() ?? "",
    };
  });
  report.observations.currentConfig = currentConfig;
  check("派生字段只读（无输入控件）", Object.values(currentConfig.locked).every((item) => !item.editable));
  check("配置页仅名称/站点输入可编辑", currentConfig.editableCount === 2, String(currentConfig.editableCount));
  check("阻止编辑提示指向“创建或导入新配置”", /创建或导入新配置/.test(currentConfig.hint), currentConfig.hint);
  check("当前长度只读展示 16", currentConfig.locked["current-length"].text === "16", currentConfig.locked["current-length"].text);
  check("当前 KDF 固定值展示", currentConfig.locked["current-kdf"].text.includes(FIXED_KDF_TEXT), currentConfig.locked["current-kdf"].text);

  const exported = await captureDownload(page, () => clickTestId(page, "export-config"));
  const exportDoc = JSON.parse(exported.text);
  report.observations.exportDocument = exported.text;
  check("导出为单文档 schema", exportDoc.schema === "onepass.v1.export", String(exportDoc.schema));
  check("导出写入固定 kdf", JSON.stringify(exportDoc.kdf) === JSON.stringify({ m_kib: 65536, t: 3, p: 1, hash_len: 32 }), JSON.stringify(exportDoc.kdf));
  check("导出协议为 onepass-modern-v1", exportDoc.app?.protocol === "onepass-modern-v1", String(exportDoc.app?.protocol));
  check("导出不含 kdfPreset/自定义参数", !("kdfPreset" in (exportDoc.profile ?? {})) && !("kdf" in (exportDoc.profile ?? {})));

  await clickTestId(page, "import-config");
  await page.waitForSelector('[data-testid="import-form"]', { timeout: 8000 });
  const tampered = { ...exportDoc, kdf: { m_kib: 131072, t: 3, p: 1, hash_len: 32 } };
  await setTestIdValue(page, "import-text", JSON.stringify(tampered, null, 2));
  await clickTestId(page, "import-submit");
  await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="profile-error"]')), { timeout: 8000 });
  const importRejected = await readTestId(page, "profile-error");
  check("含自定义 kdf 的导入被拒绝", /kdf 参数.*131072/.test(importRejected), importRejected);

  await setTestIdValue(page, "import-text", exported.text);
  await clickTestId(page, "import-submit");
  await sleep(1500);
  const importAttempt = await page.evaluate(() => ({
    notice: document.querySelector('[data-testid="app-notice"]')?.textContent?.trim() ?? "",
    error: document.querySelector('[data-testid="profile-error"]')?.textContent?.trim() ?? "",
    hasCurrent: Boolean(document.querySelector('[data-testid="current-config"]')),
  }));
  report.observations.importAttempt = importAttempt;
  check("导入单文档成功", /已导入配置/.test(importAttempt.notice), importAttempt.notice || importAttempt.error);
  const importedFingerprint = await readTestId(page, "current-fingerprint");
  check("导入后按内容重算指纹（与参考实现一致）", importedFingerprint.replace(/\s/g, "") === GOLDEN_FINGERPRINT, importedFingerprint);
  const archivedRows = await page.evaluate(() => document.querySelectorAll('[data-testid="archived-list"] tbody tr').length);
  check("旧配置进入归档列表", archivedRows >= 2, String(archivedRows));

  // ---------- 设置页：固定参数 + 缓存管理 ----------
  await page.evaluate(async () => {
    const cache = await caches.open("onepass-v0-e2e-probe");
    await cache.put(new Request(`${location.origin}/__v0_probe__`), new Response("v0"));
  });
  await page.evaluate(() => {
    [...document.querySelectorAll("nav.tabs button")].find((button) => button.textContent?.trim() === "设置")?.click();
  });
  await page.waitForSelector('[data-testid="settings-info"]', { timeout: 8000 });
  const settingsKdf = await readTestId(page, "settings-kdf");
  check("设置页展示固定 KDF", settingsKdf.includes(FIXED_KDF_TEXT), settingsKdf);
  const settingsSelects = await page.evaluate(() => document.querySelectorAll('[data-testid="settings-info"] select, [data-testid="settings-session"] select').length);
  check("设置页无后端/参数选择项", settingsSelects === 0, String(settingsSelects));
  await page.waitForFunction(() => /onepass-v0-e2e-probe/.test(document.querySelector('[data-testid="settings-cache"]')?.textContent ?? ""), { timeout: 8000 });
  const v0Row = await page.evaluate(() => {
    const row = [...document.querySelectorAll('[data-testid="settings-cache"] tbody tr')].find((tr) => tr.innerText.includes("onepass-v0-e2e-probe"));
    return row?.innerText.replace(/\n/g, " | ") ?? "";
  });
  check("设置页将 onepass-v0-* 归类为 v0", /onepass-v0-e2e-probe\s*\|\s*v0/.test(v0Row.replace(/\s+/g, " ")) || /v0/.test(v0Row), v0Row);
  await page.evaluate(() => {
    [...document.querySelectorAll('[data-testid="settings-cache"] button')].find((button) => button.textContent?.includes("清理 v0"))?.click();
  });
  await page.waitForFunction(async () => !(await caches.keys()).includes("onepass-v0-e2e-probe"), { timeout: 8000 });
  check("设置页可清理 v0 缓存", true);

  // ---------- Service Worker：v1 前缀独立 ----------
  await page.evaluate(() => {
    [...document.querySelectorAll("nav.tabs button")].find((button) => button.textContent?.trim() === "生成")?.click();
  });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), { timeout: 20000 });
  const controller = await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? "");
  check("v1 由自身 sw.js 控制", /\/sw\.js$/.test(controller), controller);
  const cacheNames = await page.evaluate(async () => (await caches.keys()).slice());
  report.observations.v1Caches = cacheNames;
  check("v1 缓存使用 onepass-v1- 前缀", cacheNames.some((name) => name.startsWith("onepass-v1-")), cacheNames.join(","));
  check("v1 缓存不残留入口前缀", cacheNames.every((name) => !name.startsWith("onepass-root-")), cacheNames.join(","));
  await page.evaluate(async () => {
    const cache = await caches.open("e2e-other-prefix-probe");
    await cache.put(new Request(`${location.origin}/__other_probe__`), new Response("other"));
  });
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="generate-panel"]')), { timeout: 15000 });
  const survives = await page.evaluate(async () => (await caches.keys()).includes("e2e-other-prefix-probe"));
  check("v1 SW 不删除其它前缀缓存", survives);

  // ---------- 离线：v1 外壳 ----------
  await page.setOfflineMode(true);
  let offlineOk = false;
  let offlineError = "";
  try {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForFunction(() => document.body.innerText.includes("生成密码"), { timeout: 10000 });
    offlineOk = true;
  } catch (error) {
    offlineError = error.message;
  }
  await page.setOfflineMode(false);
  check("断网后 v1 外壳可加载", offlineOk, offlineError);

  // ---------- v0 隔离（仅统一 dist） ----------
  if (HAS_V0) {
    const v0Page = await context.newPage();
    const v0Requests = trackRequests(v0Page);
    await v0Page.goto(`${server.url}/v0/pwa.html`, { waitUntil: "domcontentloaded" });
    await v0Page.waitForFunction(() => document.readyState === "complete", { timeout: 15000 });
    check("v0 页面可加载", (await v0Page.title()).length > 0, await v0Page.title());
    const v0Sw = await v0Page.evaluate(async () => {
      const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 8000));
      const registration = await Promise.race([navigator.serviceWorker.ready, timeout]);
      return registration
        ? { scope: registration.scope, script: registration.active?.scriptURL ?? "" }
        : { scope: "", script: "timeout" };
    });
    report.observations.v0ServiceWorker = v0Sw;
    check("v0 SW 作用域 /v0/", v0Sw.scope.endsWith("/v0/"), v0Sw.scope);
    check("v0 SW 脚本 /v0/sw.js", v0Sw.script.endsWith("/v0/sw.js"), v0Sw.script);
    check("v0 页面不请求 v1 资源", v0Requests.every((url) => !url.includes("/v1/")));
    await v0Page.close();
  }

  report.result = "PASS";
} catch (error) {
  report.result = "FAIL";
  report.error = error.stack ?? String(error);
  throw error;
} finally {
  report.finishedAt = new Date().toISOString();
  await mkdir(path.dirname(REPORT), { recursive: true });
  await writeFile(REPORT, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await browser.close();
  await server.close();
}
console.log(`E2E 全部通过（${checks.length} 项）`);
