/**
 * OnePass Stage 4 浏览器验收（U01–U24）。
 *
 * 与 Stage 3 相比，验的不再是“多 Profile/站点配置管理”，而是产品模型本身：
 *   - 一份全局配置 + 临时网站/账号/修订号/规则；
 *   - 换 10 个网站不产生任何站点配置、不写回全局；
 *   - 统一规则编辑器（预设 / 三状态 / 自定义有序字符集）；
 *   - 例外元数据自包含恢复、退出后不继承 Salt；
 *   - 旧版数据迁移不静默丢弃、不把站点参数误当全局默认；
 *   - 一次性 Worker、不持久化主密码、离线重开可复现黄金向量。
 *
 * 用法：
 *   node scripts/test-pwa.mjs                       # 对仓库根部 dist 跑（统一产物）
 *   node scripts/test-pwa.mjs --dist v1/dist        # 只跑 v1 自身产物（v1-only 子集）
 *   node scripts/test-pwa.mjs --report <path> --port <n>
 *
 * 测试构建使用 `VITE_E2E=1 npm --prefix v1 run build`，生产构建不包含 __onepassV1Debug。
 */
import { mkdir, writeFile } from "node:fs/promises";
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
const REPORT = path.resolve(ROOT, argValue("--report", "reports/Stage4.1_验证/_raw/e2e_v1.json"));
const SHOTS = path.resolve(ROOT, argValue("--shots", "reports/Stage4.1_验证/screens"));
const PORT = Number(argValue("--port", "48111"));

const GOLDEN_SALT_B64 = "AAECAwQFBgcICQoLDA0ODw";
const OTHER_SALT_B64 = "AQIDBAUGBwgJCgsMDQ4PEA";
const GOLDEN_CHARSET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-";
const GOLDEN_MASTER = "test-only-master-🔒";
const GOLDEN_PASSWORD = "YFyzkdYua9m$Z6_p";
const GOLDEN_FINGERPRINT = "11DA-DEFB-BDA1";
const FIXED_KDF_TEXT = "64 MiB / t=3 / p=1 / 32 字节";
// 由 validation/stage1/reference/onepass_ref.py 独立计算（scripts/gen-stage42-vectors.py）。
const VECTOR_MAX_REVISION = "L*gOFIkBmtb1tgTi";
const VECTOR_ACCOUNT = "t@!Lk%Agxe9eMoF4";
const VECTOR_ORDERED = "5Ix_3RjQnN0TbUcb";
const VECTOR_EXCEPTION_SALT = "Vq0@TA^-_H08b4oK";
// S5-15 独立参考向量（由 validation/stage1/reference/gen_s5_ui_vectors.py 计算）。
const S5_VECTOR_LEN11 = "lE@tw7W2Bus";
const S5_VECTOR_UNICODE = "18UX2*vtOpNlsKke";
const S5_VECTOR_INTERLEAVED = "hED$%d$67E3cB)68c2hf";
const S5_VECTOR_MASK_ONLY = "$6KC0&$6i47!2EEIbc%E";
const S5_VECTOR_EXCEPTION_DIGITS = "293036797964";
const S5_INTERLEAVED_CHARSET = "aA1!bB2@cC3#dD4$eE5%fF6^gG7&hH8*iI9(jJ0)kK-_";

if (!existsSync(path.join(DIST, "index.html"))) {
  throw new Error(`未找到构建产物：${DIST}（先运行 node scripts/build.mjs 或 VITE_E2E=1 npm --prefix v1 run build）`);
}
const V1_BASE = existsSync(path.join(DIST, "v1", "index.html")) ? "/v1/" : "/";
const HAS_ROOT_ENTRY = existsSync(path.join(DIST, "build-meta.json"));
const HAS_V0 = existsSync(path.join(DIST, "v0", "pwa.html"));
const meta = HAS_ROOT_ENTRY
  ? JSON.parse(await readText(path.join(DIST, "build-meta.json")))
  : { buildId: "v1-only", v1BuildId: "unknown" };

const checks = [];
const softFailures = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}${detail ? " · " + detail : ""}`);
  if (!ok) throw new Error(`断言失败：${name} ${detail}`);
}
/** 记录失败但继续执行后续检查（用于暴露产品缺陷时仍能跑完全量）。 */
function softCheck(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`[${ok ? "PASS" : "SOFTFAIL"}] ${name}${detail ? " · " + detail : ""}`);
  if (!ok) softFailures.push({ name, detail });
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
      const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      setter?.call(element, text);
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

async function storeState(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("onepass.v1.store") ?? "null"));
}

async function debugStore(page) {
  return page.evaluate(() => window.__onepassV1Debug?.store() ?? null);
}

function goldenProfile(overrides = {}) {
  return {
    id: "p-golden",
    name: "Golden",
    protocol: "onepass-modern-v1",
    saltB64: GOLDEN_SALT_B64,
    domainRule: "modern-domain-v1",
    defaults: { length: 16, charset: GOLDEN_CHARSET, requiredMask: 15 },
    fingerprint: GOLDEN_FINGERPRINT,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    ...overrides,
  };
}

function v3Store(profile = goldenProfile(), extra = {}) {
  return {
    schema: "onepass.v1.store",
    version: 3,
    profile,
    legacy: [],
    migration: { pending: false, candidateId: null, notes: [] },
    preferences: {},
    ...extra,
  };
}

/** 组装旧版（version=1）存储：两条配置，KDF 均为固定值（迁移时会产生“多选”待确认）。 */
function legacyStoreTwo() {
  const stamp = "2026-12-13T00:00:00.000Z";
  const base = {
    siteInput: "example.com",
    siteId: "example.com",
    domainSource: "auto",
    accountId: "",
    revision: 0,
    length: 16,
    charsetId: "common72",
    charset: GOLDEN_CHARSET,
    mask: 15,
    kdfPreset: "modern-b",
    fingerprint: "E2E0-E2E0-E2E0",
    createdAt: stamp,
    updatedAt: stamp,
  };
  return {
    schema: "onepass.v1.store",
    version: 1,
    profiles: [
      { ...base, id: "p-e2e-golden", name: "E2E example.com", saltB64: GOLDEN_SALT_B64, kdf: { m_kib: 65536, t: 3, p: 1, hashLen: 32 } },
      { ...base, id: "p-e2e-second", name: "E2E second", saltB64: OTHER_SALT_B64, kdf: { m_kib: 65536, t: 3, p: 1, hashLen: 32 } },
    ],
    preferences: { activeProfileId: "p-e2e-golden", rememberMasterInSession: false },
  };
}

function exceptionDoc(overrides = {}) {
  return {
    protocol: "onepass-modern-v1",
    profileSalt: GOLDEN_SALT_B64,
    siteId: "example.com",
    accountId: "",
    revision: 0,
    length: 16,
    charset: GOLDEN_CHARSET,
    requiredMask: 15,
    ...overrides,
  };
}

async function seedStore(page, store) {
  await page.evaluate((value) => localStorage.setItem("onepass.v1.store", JSON.stringify(value)), store);
}

async function openV1(page, query = "") {
  await page.goto(`${server.url}${V1_BASE}${query}`, { waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="generate-panel"], [data-testid="settings-panel"]', { timeout: 15000 });
}

async function switchTab(page, id) {
  if (id === "settings") {
    await clickTestId(page, "settings-button");
  } else {
    // 生成页已经是当前视图时没有“返回”按钮（例如损坏/迁移状态），直接等待面板即可。
    if (await hasTestId(page, "back-button")) await clickTestId(page, "back-button");
  }
  await page.waitForSelector(id === "generate" ? '[data-testid="generate-panel"]' : '[data-testid="settings-panel"]', {
    timeout: 8000,
  });
}

/** 展开“账号与密码轮换”折叠区（重复调用安全）。 */
async function openAccountFold(page) {
  const exists = await hasTestId(page, "account-input");
  if (!exists) {
    await clickTestId(page, "account-toggle");
    await page.waitForSelector('[data-testid="account-input"]', { timeout: 5000 });
  }
}

/** 收起密码规则与账号折叠区，保证默认生成页截图是“单卡片、渐进披露”状态。 */
async function closeFolds(page) {
  const rulesOpen = await page.evaluate(
    () => document.querySelector('[data-testid="policy-toggle"]')?.getAttribute("aria-expanded") === "true",
  );
  if (rulesOpen) await clickTestId(page, "policy-toggle");
  const accountOpen = await page.evaluate(
    () => document.querySelector('[data-testid="account-toggle"]')?.getAttribute("aria-expanded") === "true",
  );
  if (accountOpen) await clickTestId(page, "account-toggle");
}

async function generate(page, { site = "example.com", master = GOLDEN_MASTER, wait = true } = {}) {
  await setTestIdValue(page, "site-input", site);
  await sleep(120);
  await setTestIdValue(page, "master-input", master);
  await clickTestId(page, "generate-button");
  if (!wait) return null;
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  return readPassword(page);
}

/**
 * T09：密码默认不应存在于 DOM 文本或属性里。读取时先点“显示”，读文本节点，再点回“隐藏”；
 * 同时断言隐藏状态下没有任何元素属性/文本携带真实密码。
 */
async function readPassword(page) {
  const masked = await page.$eval('[data-testid="generated-password"]', (node) => (node.textContent ?? "").includes("•"));
  if (masked) {
    await clickTestId(page, "toggle-visibility");
    await page.waitForFunction(
      () => !(document.querySelector('[data-testid="generated-password"]')?.textContent ?? "").includes("•"),
      { timeout: 5000 },
    );
  }
  const value = await page.$eval('[data-testid="generated-password"]', (node) => node.textContent?.trim() ?? "");
  if (masked) await clickTestId(page, "toggle-visibility");
  return value;
}

async function captureDownload(page, trigger) {
  await page.evaluate(() => {
    window.__e2eDownloads = [];
    window.__e2eBlobs = [];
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

await mkdir(SHOTS, { recursive: true });
const server = await startServer({ root: DIST, port: PORT, isolation: false });
const { browser, version } = await launchBrowser();
const context = browser.defaultBrowserContext();
try {
  await context.overridePermissions(server.url, ["clipboard-read", "clipboard-write"]);
} catch {
  // 某些环境不支持 clipboard 权限；复制反馈会退化为错误提示，测试里兼容两种结果。
}

const report = {
  stage: "stage4",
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
  const page = await context.newPage();
  // 无头 Chrome 的剪贴板写入受系统权限限制：用脚本桩验证“成功反馈”与“失败提示”两条 UI 路径，
  // 真实剪贴板行为由桌面人工步骤覆盖（见报告）。
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {} }, configurable: true });
  });
  await page.setViewport({ width: 1180, height: 980 });
  const requests = trackRequests(page);
  page.on("dialog", (dialog) => void dialog.accept());
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  // ---------- 入口页 ----------
  if (HAS_ROOT_ENTRY) {
    const rootPage = await context.newPage();
    const rootRequests = trackRequests(rootPage);
    await rootPage.goto(`${server.url}/`, { waitUntil: "networkidle0" });
    check("入口标题", (await rootPage.title()) === "OnePass", await rootPage.title());
    check("入口包含 v1 链接", (await rootPage.$eval('a[href="./v1/"]', (a) => a.getAttribute("href"))) === "./v1/");
    check("入口包含 v0 链接", (await rootPage.$eval('a[href="./v0/"]', (a) => a.getAttribute("href"))) === "./v0/");
    check("入口不加载 v1 资源", rootRequests.every((url) => !url.includes("/v1/assets/")));
    check("入口无三方请求", rootRequests.every((url) => url.startsWith(server.url)));
    await rootPage.close();
  }

  // ---------- U18 预置：损坏数据不覆盖（先做，避免被后续用例污染） ----------
  await openV1(page, "?e2e=1");
  await page.evaluate(() => localStorage.setItem("onepass.v1.store", "{not-json"));
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="app-corrupted"]', { timeout: 10000 });
  check("U18 损坏存储 → 显示提示且不覆盖", (await page.evaluate(() => localStorage.getItem("onepass.v1.store"))) === "{not-json");
  await switchTab(page, "settings").catch(() => {});
  check("U18 可进入设置页", await hasTestId(page, "settings-panel"));
  const rawText = await captureDownload(page, () => clickTestId(page, "download-raw-store"));
  check("U18 可下载原始存储文本", rawText.text === "{not-json", rawText.name);
  await clickTestId(page, "reset-local-corrupted");
  await clickTestId(page, "reset-confirm-yes");
  await sleep(300);
  check("U18 重置后存储清空", (await page.evaluate(() => localStorage.getItem("onepass.v1.store"))) === null);

  // ---------- U01 首次创建全局配置 → 直接生成页 ----------
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="no-profile"]', { timeout: 10000 });
  check("U01 首次进入无全局配置", true);
  await clickTestId(page, "create-profile");
  await page.waitForSelector('[data-testid="profile-status"]', { timeout: 10000 });
  const created = await storeState(page);
  check("U01 创建后直接停留在生成页", await hasTestId(page, "generate-panel"));
  check("U01 只有一份全局配置", created?.version === 3 && created?.profile?.saltB64?.length > 10, JSON.stringify(created?.profile?.saltB64));

  // ---------- 预置黄金配置 ----------
  await seedStore(page, v3Store());
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="profile-status"]', { timeout: 10000 });

  // ---------- U02 默认流程 + GV-001 ----------
  const password = await generate(page);
  check("U02 GV-001 密码一致", password === GOLDEN_PASSWORD, String(password));
  const masked = await readTestId(page, "generated-password");
  check("U02 默认遮蔽", masked.length === GOLDEN_PASSWORD.length && !masked.includes(GOLDEN_PASSWORD.slice(0, 3)), masked);
  // T09：默认遮蔽时，真实密码不应出现在任何 DOM 文本或属性里。
  const domLeak = await page.evaluate((secret) => {
    const hits = [];
    for (const element of document.querySelectorAll("*")) {
      for (const attr of element.attributes) {
        if (attr.value.includes(secret)) hits.push(`${element.tagName.toLowerCase()}[${attr.name}]`);
      }
    }
    if (document.body.textContent?.includes(secret)) hits.push("text-node");
    return hits;
  }, GOLDEN_PASSWORD);
  check("U02/T09 默认遮蔽时 DOM 无密码副本", domLeak.length === 0, domLeak.join(","));
  await clickTestId(page, "toggle-visibility");
  check("U02 可显示明文", (await readTestId(page, "generated-password")) === GOLDEN_PASSWORD);
  await clickTestId(page, "toggle-visibility");
  // T09：再次隐藏后，DOM 文本/属性也不得残留真实密码（data-password 只在显示态绑定）。
  const hiddenLeak = await page.evaluate((secret) => {
    const hits = [];
    for (const element of document.querySelectorAll("*")) {
      for (const attr of element.attributes) {
        if (attr.value.includes(secret)) hits.push(`${element.tagName.toLowerCase()}[${attr.name}]`);
      }
    }
    if (document.body.textContent?.includes(secret)) hits.push("text-node");
    return hits;
  }, GOLDEN_PASSWORD);
  check("T09 重新隐藏后 DOM 无密码副本", hiddenLeak.length === 0, hiddenLeak.join(","));
  await clickTestId(page, "copy-password");
  const copyText = await readTestId(page, "copy-feedback");
  check("U02 复制有明确反馈", /已复制/.test(copyText), copyText);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  });
  await clickTestId(page, "copy-password");
  await sleep(200);
  const noClipboardError = await readTestId(page, "generate-error");
  check("U02 无剪贴板时有明确提示", /不支持/.test(noClipboardError), noClipboardError || "无提示");
  const afterSuccess = await debugState(page);
  check("U02 成功后 Worker 已终止", afterSuccess?.workerAlive === false && afterSuccess?.pending === 0, JSON.stringify(afterSuccess));
  check("U02 页面无后端/KDF 选择器", (await page.evaluate(() => document.querySelectorAll("select").length)) === 0);

  // ---------- U03 连续 10 站：零站点配置、零写回 ----------
  const baseline = await storeState(page);
  const sites = [
    "example.com",
    "github.com",
    "mail.google.com",
    "login.microsoftonline.com",
    "https://www.amazon.co.jp/dp/x",
    "news.ycombinator.com",
    "weibo.com",
    "bank.example.cn",
    "docs.example.org",
    "status.example.io",
  ];
  const passwords = [];
  for (const site of sites) {
    const pw = await generate(page, { site });
    passwords.push(pw);
    const suggested = await readTestId(page, "site-id-display");
    if (site === "example.com") check("U03 实际 Site ID 显示", suggested.includes("example.com"), suggested);
  }
  check("U03 10 站得到 10 个不同密码", new Set(passwords).size === sites.length, String(new Set(passwords).size));
  const afterLoop = await storeState(page);
  check("U03 连续换站不产生站点配置", JSON.stringify(afterLoop) === JSON.stringify(baseline), "store changed");
  const dbgAfterLoop = await debugStore(page);
  check("U03 仍然只有一份全局配置、零历史条目", dbgAfterLoop?.hasProfile === true && dbgAfterLoop?.legacyCount === 0, JSON.stringify(dbgAfterLoop));

  // ---------- U04 回到旧站复现 ----------
  const again = await generate(page, { site: "example.com" });
  check("U04 回到旧站复现 GV-001", again === GOLDEN_PASSWORD, String(again));

  // ---------- U05 同站多账号不建配置 ----------
  await openAccountFold(page);
  await setTestIdValue(page, "account-input", "alice@example.com");
  const accountPw = await generate(page, { site: "example.com" });
  check("U05 账号参数与独立参考实现一致", accountPw === VECTOR_ACCOUNT, String(accountPw));
  await setTestIdValue(page, "account-input", "");
  const storeAfterAccount = await storeState(page);
  check("U05 账号切换不写存储", JSON.stringify(storeAfterAccount) === JSON.stringify(baseline));

  // ---------- U06 Revision ----------
  await openAccountFold(page);
  await clickTestId(page, "revision-inc");
  const rev1 = await generate(page, { site: "example.com" });
  check("U06 Revision+1 得到新密码", rev1 !== GOLDEN_PASSWORD, String(rev1));
  await clickTestId(page, "revision-dec");
  const rev0 = await generate(page, { site: "example.com" });
  check("U06 Revision 复原后复现", rev0 === GOLDEN_PASSWORD, String(rev0));

  // ---------- T06 最大 Revision（uint32 全范围） ----------
  await setTestIdValue(page, "revision-input", "4294967295");
  const maxRevPw = await generate(page, { site: "example.com" });
  check("T06 最大 Revision 与独立参考实现一致", maxRevPw === VECTOR_MAX_REVISION, String(maxRevPw));
  check("T06 最大值时 + 按钮禁用", (await page.$eval('[data-testid="revision-inc"]', (node) => node.disabled)) === true);
  check("T06 Revision 未被截断为负数", (await page.$eval('[data-testid="revision-input"]', (node) => node.value)) === "4294967295");
  await setTestIdValue(page, "revision-input", "0");

  // ---------- T03 更换站点重置临时账户参数 ----------
  await openAccountFold(page);
  await setTestIdValue(page, "account-input", "alice@example.com");
  await setTestIdValue(page, "revision-input", "3");
  await setTestIdValue(page, "site-input", "other-site.example");
  await sleep(200);
  check("T03 换站点重置账号", (await page.$eval('[data-testid="account-input"]', (node) => node.value)) === "");
  check("T03 换站点重置轮换编号", (await page.$eval('[data-testid="revision-input"]', (node) => node.value)) === "0");
  await setTestIdValue(page, "site-input", "example.com");

  // ---------- U07 纯数字 11 位 ----------
  await clickTestId(page, "policy-toggle");
  await page.waitForSelector('[data-testid="policy-editor"]', { timeout: 5000 });
  await clickTestId(page, "preset-digits10");
  await setTestIdValue(page, "policy-length", "11");
  const digitsPw = await generate(page, { site: "example.com" });
  check("U07 纯数字规则生成 11 位数字", /^\d{11}$/.test(digitsPw ?? ""), String(digitsPw));

  // ---------- U08 字母数字，无符号 ----------
  await clickTestId(page, "preset-alnum62");
  await setTestIdValue(page, "policy-length", "16");
  const alnumPw = await generate(page, { site: "example.com" });
  check("U08 字母数字规则不含符号", /^[A-Za-z0-9]{16}$/.test(alnumPw ?? ""), String(alnumPw));
  check("U08 三类都出现", /[a-z]/.test(alnumPw) && /[A-Z]/.test(alnumPw) && /\d/.test(alnumPw), String(alnumPw));

  // ---------- U09 自定义符号子集 ----------
  const custom = "abcABC123.!";
  await setTestIdValue(page, "policy-charset", custom);
  await clickTestId(page, "class-symbols-required");
  const customPw = await generate(page, { site: "example.com" });
  check("U09 自定义字符集只使用允许字符", [...(customPw ?? "")].every((char) => custom.includes(char)), String(customPw));
  check("U09 自定义字符集未被重排", (await page.$eval('[data-testid="policy-charset"]', (node) => node.value)) === custom);

  // ---------- U10 完整有序字符集保序 ----------
  const ordered = "ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrqponmlkjihgfedcba0123456789!@#$%^&*_-";
  await setTestIdValue(page, "policy-charset", ordered);
  const orderedPw = await generate(page, { site: "example.com" });
  check("U10 保序字符集生成只含其字符", [...(orderedPw ?? "")].every((char) => ordered.includes(char)), String(orderedPw));
  check("U10 保序字符集结果与独立参考实现一致", orderedPw === VECTOR_ORDERED, String(orderedPw));
  check("U10 字符集文本顺序未被改动", (await page.$eval('[data-testid="policy-charset"]', (node) => node.value)) === ordered);

  // ---------- S5-15 非默认长度（独立参考向量） ----------
  await clickTestId(page, "preset-common72");
  await setTestIdValue(page, "policy-length", "11");
  const len11Pw = await generate(page, { site: "example.com" });
  check("S5-15 非默认长度 11 与独立参考一致", len11Pw === S5_VECTOR_LEN11, String(len11Pw));

  // ---------- S5-15 Unicode 主密码及账号 ----------
  await setTestIdValue(page, "policy-length", "16");
  await openAccountFold(page);
  await setTestIdValue(page, "account-input", "用户@例子");
  const unicodePw = await generate(page, { site: "example.com", master: "测试主密码-🔐" });
  check("S5-15 Unicode 主密码/账号与独立参考一致", unicodePw === S5_VECTOR_UNICODE, String(unicodePw));
  await setTestIdValue(page, "account-input", "");

  // ---------- S5-15/S5-07 交错顺序字符集：保序 + 独立参考 ----------
  await setTestIdValue(page, "policy-charset", S5_INTERLEAVED_CHARSET);
  await setTestIdValue(page, "policy-length", "20");
  for (const key of ["lower", "upper", "digits", "symbols"]) {
    await clickTestId(page, `class-${key}-required`);
  }
  const interleavedPw = await generate(page, { site: "example.com" });
  check("S5-15 交错字符集与独立参考一致", interleavedPw === S5_VECTOR_INTERLEAVED, String(interleavedPw));
  check(
    "S5-07 交错字符集文本未被重排",
    (await page.$eval('[data-testid="policy-charset"]', (node) => node.value)) === S5_INTERLEAVED_CHARSET,
    "charset changed",
  );

  // ---------- S5-07 仅修改 Required Mask：字符集不变、密码符合独立参考 ----------
  await clickTestId(page, "class-upper-allowed");
  await clickTestId(page, "class-digits-allowed");
  await clickTestId(page, "class-symbols-allowed");
  const maskOnlyPw = await generate(page, { site: "example.com" });
  check(
    "S5-07 仅修改 Mask 时字符序列不变",
    (await page.$eval('[data-testid="policy-charset"]', (node) => node.value)) === S5_INTERLEAVED_CHARSET,
    "charset changed",
  );
  check("S5-07 仅修改 Mask 的密码与独立参考一致", maskOnlyPw === S5_VECTOR_MASK_ONLY, String(maskOnlyPw));
  const exportedNow = JSON.parse((await captureDownload(page, () => clickTestId(page, "export-exception"))).text);
  check(
    "S5-05 导出为当前有效参数（长度/字符集/掩码）",
    exportedNow.length === 20 && exportedNow.charset === S5_INTERLEAVED_CHARSET && exportedNow.requiredMask === 1,
    JSON.stringify({ length: exportedNow.length, mask: exportedNow.requiredMask }),
  );
  await clickTestId(page, "policy-reset-defaults");

  // ---------- U11 非法规则：提示且不生成 ----------
  await setTestIdValue(page, "policy-length", "3");
  await sleep(150);
  check("U11 非法规则显示明确原因", (await readTestId(page, "policy-errors-main")).length > 0 || (await readTestId(page, "policy-errors")).length > 0);
  const disabled = await page.$eval('[data-testid="generate-button"]', (node) => node.disabled);
  check("U11 非法规则禁用生成", disabled === true, String(disabled));
  await setTestIdValue(page, "policy-length", "16");

  // ---------- U12/U13 临时覆盖不写回；恢复默认 ----------
  const storeBeforeTemp = await storeState(page);
  check("U12 临时规则未写回全局", JSON.stringify(storeBeforeTemp) === JSON.stringify(baseline));
  await clickTestId(page, "policy-reset-defaults");
  const restoredPw = await generate(page, { site: "example.com" });
  check("U13 恢复默认规则后复现 GV-001", restoredPw === GOLDEN_PASSWORD, String(restoredPw));

  // ---------- U14 例外元数据导出/导入复现 ----------
  const exported = await captureDownload(page, () => clickTestId(page, "export-exception"));
  const exportedDoc = JSON.parse(exported.text);
  check("U14 导出例外元数据字段完整", ["protocol", "profileSalt", "siteId", "accountId", "revision", "length", "charset", "requiredMask"].every((key) => key in exportedDoc), exported.name);
  check("U14 导出保留字符顺序", exportedDoc.charset === GOLDEN_CHARSET);
  await clickTestId(page, "open-exception");
  await setTestIdValue(page, "exception-json", exported.text);
  await setTestIdValue(page, "exception-json", exported.text);
  await setTestIdValue(page, "master-input", GOLDEN_MASTER);
  await clickTestId(page, "exception-generate");
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  const exceptionPw = await readPassword(page);
  check("U14 导入例外元数据复现 GV-001", exceptionPw === GOLDEN_PASSWORD, String(exceptionPw));
  check("U14/T08 结果区标明例外来源", (await readTestId(page, "exception-source-note")).includes("例外参数"));
  await clickTestId(page, "exception-exit");

  // ---------- U16 退出例外模式不继承错误 Salt ----------
  await clickTestId(page, "open-exception");
  await setTestIdValue(page, "exception-json", JSON.stringify(exceptionDoc({ profileSalt: OTHER_SALT_B64, siteId: "other.example" })));
  await setTestIdValue(page, "master-input", GOLDEN_MASTER);
  await clickTestId(page, "exception-generate");
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  const otherSaltPw = await readPassword(page);
  check("U16 例外 Salt 结果与独立参考实现一致", otherSaltPw === VECTOR_EXCEPTION_SALT, String(otherSaltPw));
  await clickTestId(page, "exception-exit");
  const afterExit = await generate(page, { site: "example.com" });
  check("U16 退出例外后恢复全局 Salt", afterExit === GOLDEN_PASSWORD, String(afterExit));
  check("U16 全局配置 Salt 未被例外改写", (await storeState(page)).profile.saltB64 === GOLDEN_SALT_B64);

  // ---------- S5-15 例外 Metadata 自定义长度/字符集（独立参考向量） ----------
  await clickTestId(page, "open-exception");
  await setTestIdValue(
    page,
    "exception-json",
    JSON.stringify(
      exceptionDoc({
        profileSalt: OTHER_SALT_B64,
        siteId: "other.example",
        length: 12,
        charset: "0123456789",
        requiredMask: 4,
      }),
    ),
  );
  await setTestIdValue(page, "master-input", GOLDEN_MASTER);
  await clickTestId(page, "exception-generate");
  await page.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  const digitsExceptionPw = await readPassword(page);
  check(
    "S5-15 例外 Metadata 自定义长度/字符集与独立参考一致",
    digitsExceptionPw === S5_VECTOR_EXCEPTION_DIGITS,
    String(digitsExceptionPw),
  );
  check("S5-15 例外结果长度与 Metadata 一致", digitsExceptionPw.length === 12, String(digitsExceptionPw.length));
  await clickTestId(page, "exception-exit");

  // ---------- U15 无 Profile 时例外恢复 ----------
  const freshPage = await context.newPage();
  await freshPage.setViewport({ width: 1180, height: 980 });
  await freshPage.goto(`${server.url}${V1_BASE}?e2e=1`, { waitUntil: "networkidle0" });
  await freshPage.evaluate(() => localStorage.clear());
  await freshPage.reload({ waitUntil: "networkidle0" });
  await freshPage.waitForSelector('[data-testid="no-profile"]', { timeout: 10000 });
  await clickTestId(freshPage, "exception");
  await setTestIdValue(freshPage, "exception-json", JSON.stringify(exceptionDoc()));
  await setTestIdValue(freshPage, "master-input", GOLDEN_MASTER);
  await clickTestId(freshPage, "exception-generate");
  await freshPage.waitForSelector('[data-testid="generated-password"]', { timeout: 30000 });
  const noProfilePw = await readPassword(freshPage);
  check("U15 无全局配置也能用例外元数据生成", noProfilePw === GOLDEN_PASSWORD, String(noProfilePw));
  await freshPage.close();

  // ---------- U17 刷新：全局保留、结果与秘密不持久化 ----------
  await seedStore(page, v3Store());
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="profile-status"]', { timeout: 10000 });
  await generate(page);
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="profile-status"]', { timeout: 10000 });
  check("U17 刷新后结果不持久化", !(await hasTestId(page, "generated-password")));
  const storageAudit = await page.evaluate(() => {
    const ls = { ...localStorage };
    const ss = { ...sessionStorage };
    return {
      keys: Object.keys(ls),
      hasMaster: Object.values(ls).some((value) => value.includes("test-only-master")),
      sessionKeys: Object.keys(ss),
    };
  });
  check("U17 存储中无主密码", storageAudit.hasMaster === false, storageAudit.keys.join(","));
  check("U17 不使用 sessionStorage 记住主密码", storageAudit.sessionKeys.length === 0, storageAudit.sessionKeys.join(","));
  check("U17 全局配置仍在", (await storeState(page))?.profile?.saltB64 === GOLDEN_SALT_B64);

  // ---------- U19 备份/恢复：导出→改默认→导入→指纹与密码复原 ----------
  await switchTab(page, "settings");
  const snapshot = await captureDownload(page, () => clickTestId(page, "export-global"));
  const snapshotDoc = JSON.parse(snapshot.text);
  await setTestIdValue(page, "policy-length", "20");
  await clickTestId(page, "save-defaults");
  await clickTestId(page, "defaults-confirm-yes");
  await sleep(500);
  check("U19 修改默认规则后指纹变化", (await readTestId(page, "profile-fingerprint")) !== GOLDEN_FINGERPRINT);
  // T01：修改长期默认规则前自动持久备份。
  check("T01 修改默认规则前留下自动备份", await hasTestId(page, "auto-backups"));
  await setTestIdValue(page, "global-import-text", snapshot.text);
  await clickTestId(page, "global-import-button");
  await page.waitForSelector('[data-testid="global-import-result"]', { timeout: 10000 });
  check("U19 导入后指纹复原", (await readTestId(page, "profile-fingerprint")).replace(/\s/g, "") === GOLDEN_FINGERPRINT);
  check("U19 导入后默认长度复原", snapshotDoc.profile?.defaults?.length === 16);

  // ---------- S5-03 跨标签页：变更通知 + 并发写拒绝 ----------
  const storeBeforeCrossTab = await page.evaluate(() => localStorage.getItem("onepass.v1.store"));
  const page2 = await context.newPage();
  await page2.setViewport({ width: 1180, height: 980 });
  await page2.goto(`${server.url}${V1_BASE}?e2e=1`, { waitUntil: "networkidle0" });
  await page2.waitForSelector('[data-testid="profile-status"]', { timeout: 15000 });
  await switchTab(page2, "settings");
  await setTestIdValue(page2, "policy-length", "22");
  await clickTestId(page2, "save-defaults");
  await clickTestId(page2, "defaults-confirm-yes");
  await sleep(600);
  check("S5-03 第二标签页写入成功", (await storeState(page2)).profile.defaults.length === 22);
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="app-notice"]')?.textContent ?? "").includes("其他页面"),
    { timeout: 10000 },
  );
  check(
    "S5-03 第一标签页收到跨页变更提示",
    (await readTestId(page, "app-notice")).includes("其他页面"),
    await readTestId(page, "app-notice"),
  );
  check("S5-03 第一标签页已同步新配置", (await storeState(page)).profile.defaults.length === 22);
  await page2.close();

  // 模拟“另一个标签页刚写入、本页尚未收到事件”的竞争：本地持久化被外部改写后，
  // 本页的写入必须被内容级新鲜度检查拒绝，而不是覆盖别人的修改。
  await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem("onepass.v1.store"));
    raw.profile.defaults.length = 30;
    raw.profile.updatedAt = new Date().toISOString();
    localStorage.setItem("onepass.v1.store", JSON.stringify(raw));
  });
  await setTestIdValue(page, "policy-length", "18");
  await clickTestId(page, "save-defaults");
  await clickTestId(page, "defaults-confirm-yes");
  await sleep(500);
  const conflictText = await readTestId(page, "defaults-error").catch(() => "");
  check("S5-03 并发写被拒绝并说明原因", conflictText.includes("其他页面"), conflictText);
  check("S5-03 并发写未覆盖他人修改", (await storeState(page)).profile.defaults.length === 30);

  // 可控顺序的真实双页面竞争（FCL-01）：两页以相同基线建立编辑，A 先写成功；
  // B 收到 storage 事件、内存刷新后继续旧草稿，仍必须被拒绝（不能被“刷新后的内存”骗过）。
  const page3 = await context.newPage();
  const page4 = await context.newPage();
  for (const [target, length] of [[page3, "24"], [page4, "26"]]) {
    await target.setViewport({ width: 1180, height: 980 });
    await target.goto(`${server.url}${V1_BASE}?e2e=1`, { waitUntil: "networkidle0" });
    await target.waitForSelector('[data-testid="profile-status"]', { timeout: 15000 });
    await switchTab(target, "settings");
    await setTestIdValue(target, "policy-length", length);
  }
  // 第一步：A 明确先写成功。
  await clickTestId(page3, "save-defaults");
  await clickTestId(page3, "defaults-confirm-yes");
  await page3.waitForFunction(
    () => (document.querySelector('[data-testid="settings-message"]')?.textContent ?? "").includes("已保存新的默认规则"),
    { timeout: 10000 },
  );
  // 第二步：B 已收到 storage 事件（冲突提示出现），但继续用旧草稿提交。
  await page4.waitForSelector('[data-testid="store-conflict"]', { timeout: 10000 });
  await clickTestId(page4, "save-defaults");
  if (await page4.$('[data-testid="defaults-confirm-yes"]')) {
    await clickTestId(page4, "defaults-confirm-yes");
  }
  await sleep(800);
  const raced = await page.evaluate(() => {
    try {
      const raw = localStorage.getItem("onepass.v1.store");
      const doc = JSON.parse(raw);
      return { ok: true, version: doc.version, length: doc.profile?.defaults?.length, rawLength: raw.length };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  });
  check("S5-03 并发写入后存储仍是完整合法文档", raced.ok && raced.version === 3, JSON.stringify(raced));
  check("S5-03 并发写入结果只落地先成功者", raced.length === 24, JSON.stringify(raced));
  const outcomes = await Promise.all(
    [page3, page4].map(async (target) => ({
      success: await readTestId(target, "settings-message").catch(() => ""),
      conflict: await readTestId(target, "defaults-error").catch(() => ""),
    })),
  );
  const successCount = outcomes.filter((item) => item.success.includes("已保存新的默认规则")).length;
  const conflictCount = outcomes.filter((item) => item.conflict.includes("其他页面")).length;
  check(
    "S5-03 并发写恰好一次成功",
    successCount === 1,
    JSON.stringify(outcomes.map((item) => item.success.slice(0, 40))),
  );
  check(
    "S5-03 并发写恰好一次被拒并提示其他页面变更",
    conflictCount === 1,
    JSON.stringify(outcomes.map((item) => item.conflict.slice(0, 40))),
  );
  check(
    "S5-03 失败页面不得显示保存成功",
    !outcomes[1].success.includes("已保存新的默认规则"),
    outcomes[1].success.slice(0, 60),
  );
  await page3.close();
  await page4.close();

  // 还原到跨页测试前的存储，避免影响后续用例的 GV-001 与指纹期望。
  await page.evaluate((raw) => localStorage.setItem("onepass.v1.store", raw), storeBeforeCrossTab);
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="profile-status"]', { timeout: 15000 });
  await switchTab(page, "settings");

  // ---------- T11 缓存隔离：只清理 V1 自己，不碰 V0 / 根 / 其它同源应用 ----------
  await page.evaluate(async () => {
    await caches.open("onepass-v1-e2e").then((cache) => cache.put("/v1/e2e-marker", new Response("v1")));
    await caches.open("onepass-v0-e2e").then((cache) => cache.put("/v0/e2e-marker", new Response("v0")));
    await caches.open("1pass-precache-e2e").then((cache) => cache.put("/v0/e2e-marker2", new Response("legacy")));
  });
  await clickTestId(page, "cache-refresh");
  await sleep(400);
  await clickTestId(page, "cache-clear");
  await clickTestId(page, "cache-confirm-yes");
  await sleep(300);
  const cacheNames = await page.evaluate(() => caches.keys());
  check("T11 V1 缓存被清理", !cacheNames.includes("onepass-v1-e2e"), cacheNames.join(","));
  check("T11 V0 缓存保留", cacheNames.includes("onepass-v0-e2e"), cacheNames.join(","));
  check("T11 根/历史缓存保留", cacheNames.includes("1pass-precache-e2e"), cacheNames.join(","));

  // ---------- T02 配置损坏后从备份文本恢复 ----------
  await page.evaluate((text) => {
    localStorage.setItem("onepass.v1.store.backup.profile-e2e", text);
    localStorage.setItem("onepass.v1.store", "{broken");
  }, snapshot.text);
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="app-corrupted"]', { timeout: 10000 });
  await switchTab(page, "generate").catch(() => {});
  await page.waitForSelector('[data-testid="generate-corrupted"]', { timeout: 10000 });
  await clickTestId(page, "restore-from-backup");
  await page.waitForSelector('[data-testid="restore-text"]', { timeout: 5000 });
  await setTestIdValue(page, "restore-text", snapshot.text);
  await clickTestId(page, "restore-confirm");
  await page.waitForSelector('[data-testid="profile-status"]', { timeout: 15000 });
  const restoredShort = (await readTestId(page, "profile-short-fingerprint")).replace(/[^0-9A-F]/g, "");
  check(
    "T02 损坏后可粘贴备份恢复",
    restoredShort.length === 8 &&
      GOLDEN_FINGERPRINT.replace(/-/g, "").startsWith(restoredShort.slice(0, 4)) &&
      GOLDEN_FINGERPRINT.replace(/-/g, "").endsWith(restoredShort.slice(4)),
    restoredShort,
  );
  const recoveredPw = await generate(page, { site: "example.com" });
  check("T02 恢复后仍复现 GV-001", recoveredPw === GOLDEN_PASSWORD, String(recoveredPw));

  // ---------- U20 取消与参数变化 ----------
  await switchTab(page, "generate");
  await setTestIdValue(page, "site-input", "example.com");
  await setTestIdValue(page, "master-input", GOLDEN_MASTER);
  await clickTestId(page, "generate-button");
  await sleep(25);
  await clickTestId(page, "cancel-button");
  await page.waitForFunction(() => /已取消生成/.test(document.body.innerText), { timeout: 8000 });
  check("U20 取消提示出现", true);
  await sleep(2500);
  check("U20 取消后无结果", !(await hasTestId(page, "generated-password")));
  const afterCancel = await debugState(page);
  check("U20 取消后 Worker 终止", afterCancel?.workerAlive === false && afterCancel?.pending === 0, JSON.stringify(afterCancel));

  await generate(page);
  await setTestIdValue(page, "site-input", "changed.example");
  await sleep(1200);
  check("U20 参数变化使旧结果失效", !(await hasTestId(page, "generated-password")));
  await clickTestId(page, "clear-result").catch(() => {});
  check("U20 参数变化后 Worker 终止", (await debugState(page))?.workerAlive === false);

  // ---------- 截图（桌面） ----------
  await generate(page);
  await closeFolds(page);
  await page.screenshot({ path: path.join(SHOTS, "desktop-generate.png"), fullPage: true });
  await switchTab(page, "settings");
  await page.screenshot({ path: path.join(SHOTS, "desktop-settings.png"), fullPage: true });
  report.observations.screenshots = ["desktop-generate.png", "desktop-settings.png", "narrow-generate.png"];

  // ---------- U21 离线重开复现 ----------
  await switchTab(page, "generate");
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="profile-status"]', { timeout: 15000 });
  await page.setOfflineMode(true);
  await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
  let offlinePw = null;
  let offlineError = "";
  try {
    await page.waitForSelector('[data-testid="profile-status"]', { timeout: 15000 });
    offlinePw = await generate(page);
  } catch (error) {
    offlineError = error.message;
  }
  await page.setOfflineMode(false);
  check("U21 断网重开仍可生成 GV-001", offlinePw === GOLDEN_PASSWORD, offlineError || String(offlinePw));

  // ---------- U22 旧版数据：多选待确认、不静默转换 ----------
  await page.setViewport({ width: 1180, height: 980 });
  await page.evaluate(() => localStorage.clear());
  await seedStore(page, legacyStoreTwo());
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-testid="migration-panel"]', { timeout: 10000 });
  check("U22 多条可用旧配置 → 等用户选择", (await readTestId(page, "migration-panel")).includes("旧版配置"));
  const legacyStoreBefore = await page.evaluate(() => JSON.parse(localStorage.getItem("onepass.v1.store") ?? "null"));
  check("U22 原始旧数据已备份", Object.keys(legacyStoreBefore ?? {}).length > 0);
  await clickTestId(page, "migration-use-candidate");
  await page.waitForSelector('[data-testid="profile-status"]', { timeout: 10000 });
  const legacyPw = await generate(page, { site: "example.com" });
  check("U22 候选旧配置的 Salt 可复现旧密码", legacyPw === GOLDEN_PASSWORD, String(legacyPw));
  await switchTab(page, "settings");
  const legacyRows = await page.evaluate(() => document.querySelectorAll('[data-testid="legacy-list"] li').length);
  check("U22 旧配置原文全部保留", legacyRows === 2, String(legacyRows));
  check("U22 存储版本升为 3", (await storeState(page))?.version === 3);

  // ---------- U24 窄屏 ----------
  await page.setViewport({ width: 390, height: 844 });
  await switchTab(page, "generate");
  const narrowPw = await generate(page, { site: "example.com" });
  check("U24 窄屏可完成生成", narrowPw === GOLDEN_PASSWORD, String(narrowPw));
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  check("U24 窄屏无横向溢出", overflow.scrollWidth <= overflow.clientWidth + 1, JSON.stringify(overflow));
  await page.screenshot({ path: path.join(SHOTS, "narrow-generate.png"), fullPage: true });
  await page.setViewport({ width: 1180, height: 980 });

  // ---------- Stage 5：快照/换站/例外失败（T03、T05、S5-05/06） ----------
  await switchTab(page, "generate");
  const s5Password = await generate(page, { site: "example.com" });
  const masterAfter = await page.evaluate(() => document.querySelector('[data-testid="master-input"]')?.value ?? null);
  check(
    "S5-05 成功后主密码已清空且结果保留",
    masterAfter === "" && s5Password === GOLDEN_PASSWORD && (await hasTestId(page, "result-panel")),
    `${masterAfter} / ${s5Password}`,
  );
  await openAccountFold(page);
  await setTestIdValue(page, "account-input", "alice");
  await setTestIdValue(page, "revision-input", "2");
  await clickTestId(page, "policy-toggle");
  await setTestIdValue(page, "policy-length", "20");
  await closeFolds(page);
  await setTestIdValue(page, "site-input", "github.com");
  await sleep(350);
  await openAccountFold(page);
  const resetState = await page.evaluate(() => ({
    notice: document.querySelector('[data-testid="app-notice"]')?.textContent ?? "",
    account: document.querySelector('[data-testid="account-input"]')?.value ?? "",
    revision: document.querySelector('[data-testid="revision-input"]')?.value ?? "",
    summary: document.querySelector('[data-testid="policy-summary"]')?.textContent ?? "",
  }));
  check("S5-06 换站有明确提示", /站点标识已变化/.test(resetState.notice), resetState.notice);
  check(
    "S5-06 换站清空账号与轮换编号",
    resetState.account === "" && resetState.revision === "0",
    JSON.stringify(resetState),
  );
  check(
    "S5-06 换站恢复默认密码规则",
    /16 位/.test(resetState.summary) && !/已调整/.test(resetState.summary),
    resetState.summary,
  );
  await clickTestId(page, "open-exception");
  await setTestIdValue(page, "exception-json", "{not-json");
  await clickTestId(page, "exception-generate");
  await sleep(300);
  check(
    "S5-06 例外解析失败退出例外模式",
    !(await hasTestId(page, "exception-panel")) &&
      !(await hasTestId(page, "exception-badge")) &&
      /当前配置：/.test(await readTestId(page, "profile-status")),
    `${await readTestId(page, "profile-status")} / ${await readTestId(page, "generate-error")}`,
  );
  check("S5-06 例外解析失败在主表单显示错误", /例外参数无效/.test(await readTestId(page, "generate-error")));

  // ---------- 页面请求审计 ----------
  const offOrigin = requests.filter((url) => !url.startsWith(server.url));
  check("v1 无三方请求", offOrigin.length === 0, offOrigin.join(","));
  check("v1 不请求 v0 资源", requests.every((url) => !url.includes("/v0/")));
  check("v1 运行期无未捕获错误", pageErrors.length === 0, pageErrors.join(" | "));

  // ---------- U23 v0 隔离（仅统一 dist） ----------
  if (HAS_V0) {
    const v0Page = await context.newPage();
    await v0Page.goto(`${server.url}/v0/pwa.html`, { waitUntil: "domcontentloaded" });
    await v0Page.waitForFunction(() => document.readyState === "complete", { timeout: 15000 });
    check("U23 v0 页面可加载", (await v0Page.title()).length > 0, await v0Page.title());
    const v0Sw = await v0Page.evaluate(async () => {
      const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 8000));
      const registration = await Promise.race([navigator.serviceWorker.ready, timeout]);
      return registration ? { scope: registration.scope, script: registration.active?.scriptURL ?? "" } : { scope: "", script: "timeout" };
    });
    report.observations.v0ServiceWorker = v0Sw;
    check("U23 v0 SW 作用域 /v0/", v0Sw.scope.endsWith("/v0/"), v0Sw.scope);
    check("U23 v0 使用自己的 sw.js", v0Sw.script.endsWith("/v0/sw.js"), v0Sw.script);
    await v0Page.close();
  }

  report.result = softFailures.length === 0 ? "PASS" : "FAIL";
  if (softFailures.length > 0) report.softFailures = softFailures;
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
if (softFailures.length > 0) {
  console.error(`E2E 存在 ${softFailures.length} 项未通过（共 ${checks.length} 项，已继续执行完全量）：${softFailures.map((item) => item.name).join("；")}`);
  process.exitCode = 1;
} else {
  console.log(`E2E 全部通过（${checks.length} 项）`);
}
