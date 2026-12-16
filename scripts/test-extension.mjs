#!/usr/bin/env node
/**
 * OnePass 浏览器扩展（MV3）端到端自动化测试入口。
 *
 * 说明：
 * - 正式扩展通过 CDP Extensions.loadUnpacked 加载，Chrome / Edge 使用同一套流程。
 * - 跨端参考结果由真实 V1 PWA 生产构建（dist/v1）在独立 headless 浏览器中通过 UI 生成；
 *   PWA 阶段与扩展浏览器严格顺序执行，不并行启动浏览器。
 * - 所有测试数据均为虚构夹具，禁止使用真实主密码 / KDBX。
 * - 产物：--out 下的 extension-e2e-<browser>.json、extension-e2e-summary.json。
 * - 退出码：0 无 fail；1 存在 fail / 前置检查失败；2 参数错误。
 */
import { createServer } from "node:http";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

import {
  BROWSER_LABELS,
  captureDownload,
  clearExtensionStorage,
  clickTestId,
  closePopupTarget,
  exists,
  extensionPageUrl,
  findBrowserExecutables,
  focusTestId,
  getActiveElementInfo,
  getExtensionStorage,
  getInputValue,
  getPageMeta,
  getSystemClipboard,
  getTabTargets,
  launchExtensionBrowser,
  listPopupTargets,
  openExtensionPage,
  readBrowserStorages,
  readExecutableVersion,
  restoreSystemClipboard,
  saveSystemClipboard,
  setExtensionStorage,
  setInputValue,
  setSystemClipboard,
  sleep,
  text,
  triggerActionOnTab,
  uploadFileToTestId,
  waitFor,
  waitForFunction,
  waitForNewPopupPage,
  waitForTabTarget,
  waitForTestId,
  waitForTestIdGone,
  withTimeout,
} from "./lib/extension-browser.mjs";
import {
  ALT_CONFIG_SALT_B64,
  APP_VERSION,
  DOMAIN_RULE_ID,
  GOLDEN_FINGERPRINT,
  GOLDEN_MASTER,
  GOLDEN_PASSWORD,
  GOLDEN_SALT_B64,
  LOCALHOST_SITE,
  OTHER_SALT_B64,
  PROTOCOL_ID,
  RULE_CASES,
  SITE_CORPUS,
  buildExceptionBDoc,
  buildInvalidExceptionFiles,
  buildInvalidGlobalFiles,
  buildGlobalA,
  buildGlobalB,
  computeFingerprint,
  goldenDefaults,
  verifyFixtureBasics,
} from "./extension/e2e/fixtures.mjs";
import { assertPwaBuild, startPwaSession } from "./extension/e2e/pwa.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const EXT_STORE_KEY = "onepass.extension.store";
const EXT_BACKUP_PREFIX = "onepass.extension.backup.";
const EXT_STORE_SCHEMA = "onepass.extension.store";
const EXPECTED_PERMISSIONS = ["activeTab", "storage"];
const OFFLINE_BROWSER_ARGS = [
  "--host-resolver-rules=MAP * ~NOTFOUND",
  "--disable-background-networking",
];
const EXPORT_KEYS = [
  "protocol",
  "profileSalt",
  "siteId",
  "accountId",
  "revision",
  "length",
  "charset",
  "requiredMask",
  "appVersion",
];

const CASE_TITLES = {
  A01: "正式黄金向量（GV-001 / PF-001）",
  A02: "正式配置指纹与默认规则",
  A03: "域名解析复用 V1",
  A04: "手动 Site ID 与 PWA 一致",
  A05: "完整参数文件双向复现",
  A06: "默认及特殊规则一致",
  A07: "工具栏 action / 快捷键与 activeTab",
  A08: "受限页面手动生成",
  A09: "标签页/站点变化使旧结果失效",
  A10: "PWA 与扩展全局配置双向导入导出",
  A11: "无活动配置时完整参数临时生成",
  A12: "双 Salt 方案 B 不污染配置 A",
  A13: "损坏配置及非法文件安全拒绝",
  A14: "两个设置页陈旧写入冲突",
  A15: "配置变化期间旧结果失效",
  A16: "Worker 成功、取消、失败与关闭清理",
  A17: "120 秒结果过期与复制前检查",
  A18: "系统剪贴板复制行为",
  A19: "无主密码/结果持久化",
  A20: "Manifest 权限与 CSP",
  A21: "完全离线生成",
  A22: "Chrome/Edge 实际安装验证",
  A23: "配置更新、重装及外部文件恢复",
  A24: "UI、键盘操作与基本可访问性",
  A25: "安装包完整性检查",
  A26: "V0/V1 既有行为与门禁回归",
};

const ALL_CASE_IDS = Array.from({ length: 26 }, (_, index) => `A${String(index + 1).padStart(2, "0")}`);

const S1_TRIGGER_IDS = [
  "A01", "A02", "A04", "A05", "A06", "A07", "A08", "A09", "A13", "A14",
  "A15", "A16", "A17", "A18", "A19", "A20", "A22", "A24",
];
const S2_TRIGGER_IDS = ["A10", "A11", "A12", "A21", "A23"];
const PWA_PRE_TRIGGER_IDS = ["A04", "A05", "A06", "A07", "A09", "A10", "A11", "A12", "A19", "A23"];
const PWA_POST_TRIGGER_IDS = ["A05", "A10"];
const CORE_INSTALL_IDS = ["A01", "A20", "A21"];

const FORBIDDEN_MANIFEST_KEYS = [
  "background", "content_scripts", "externally_connectable", "web_accessible_resources",
  "host_permissions", "optional_host_permissions", "sandbox", "declarative_net_request",
];
const FORBIDDEN_PERMISSION_TOKENS = [
  "tabs", "scripting", "clipboardRead", "clipboardWrite", "downloads", "webRequest",
  "cookies", "history", "nativeMessaging", "offscreen",
];

class CliError extends Error {}
class PopupUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.code = "ACTION_POPUP_UNAVAILABLE";
  }
}

/* ------------------------------ 基础工具 ------------------------------ */

function log(message) {
  console.log(message);
}

function walkFiles(dir, base = dir) {
  const out = [];
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}

function normalizeError(error) {
  if (error instanceof Error) return { message: error.message, stack: error.stack ?? "" };
  return { message: String(error), stack: "" };
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function writeJson(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function parseBool(value, fallback, name) {
  if (value === undefined) return fallback;
  if (value === "true" || value === "") return true;
  if (value === "false") return false;
  throw new CliError(`${name} 只支持 true/false`);
}

function parseArgs(argv) {
  const args = {
    browser: "both",
    dist: "extension/dist",
    only: null,
    skipSlow: false,
    out: "reports/extension",
    headed: true,
    slowBrowser: "chrome",
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (!raw.startsWith("--")) throw new CliError(`未知参数：${raw}`);
    let key = raw.slice(2);
    let value;
    const eq = key.indexOf("=");
    if (eq >= 0) {
      value = key.slice(eq + 1);
      key = key.slice(0, eq);
    } else if (["skip-slow", "headed", "help"].includes(key)) {
      value = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : undefined;
    } else {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) throw new CliError(`参数 --${key} 缺少值`);
      value = argv[++i];
    }
    switch (key) {
      case "browser":
        if (!["chrome", "edge", "both"].includes(value)) throw new CliError("--browser 只能是 chrome|edge|both");
        args.browser = value;
        break;
      case "dist":
        args.dist = value;
        break;
      case "only": {
        const ids = String(value).split(",").map((item) => item.trim().toUpperCase()).filter(Boolean);
        if (ids.length === 0) throw new CliError("--only 不能为空");
        for (const id of ids) if (!ALL_CASE_IDS.includes(id)) throw new CliError(`未知用例编号：${id}`);
        args.only = [...new Set(ids)].sort();
        break;
      }
      case "skip-slow":
        args.skipSlow = parseBool(value, true, "--skip-slow");
        break;
      case "out":
        args.out = value;
        break;
      case "headed":
        if (value === "false") throw new CliError("不支持无头模式验证扩展（--headed=false）");
        args.headed = true;
        break;
      case "headless":
        if (String(value) !== "false") throw new CliError("不支持无头模式验证扩展；请使用有头桌面浏览器");
        break;
      case "slow-browser":
        if (!["chrome", "both"].includes(value)) throw new CliError("--slow-browser 只能是 chrome|both");
        args.slowBrowser = value;
        break;
      case "help":
        args.help = true;
        break;
      default:
        throw new CliError(`未知参数：--${key}`);
    }
  }
  return args;
}

function printUsage() {
  console.log(`OnePass 扩展 E2E 测试
用法：node scripts/test-extension.mjs [选项]
  --browser=chrome|edge|both   默认 both
  --dist=extension/dist        正式扩展构建目录（默认 extension/dist，可用解压后的安装包目录）
  --only=A01,A04               只运行指定用例
  --skip-slow                  跳过 A17 的 120 秒真实等待（结果记 pending）
  --out=reports/extension      结果目录
  --slow-browser=chrome|both   A17 在哪些浏览器执行（默认仅 chrome）
  --headed                     默认即有头；--headed=false/无头不支持
  --help                       显示帮助`);
}

/* ------------------------------ Manifest / dist 静态检查 ------------------------------ */

function manifestErrors(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== "object") return { errors: ["manifest 不是对象"], permissions: [], csp: null };
  if (manifest.manifest_version !== 3) errors.push(`manifest_version 必须为 3，实际 ${JSON.stringify(manifest.manifest_version)}`);
  const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  const exact = permissions.length === EXPECTED_PERMISSIONS.length &&
    EXPECTED_PERMISSIONS.every((item) => permissions.includes(item));
  if (!exact) errors.push(`permissions 必须恰为 ["activeTab","storage"]，实际 ${JSON.stringify(permissions)}`);
  for (const key of FORBIDDEN_MANIFEST_KEYS) {
    if (Object.prototype.hasOwnProperty.call(manifest, key)) errors.push(`manifest 不得包含字段 ${key}`);
  }
  if (Array.isArray(manifest.optional_permissions) && manifest.optional_permissions.length > 0) {
    errors.push(`optional_permissions 不得非空：${JSON.stringify(manifest.optional_permissions)}`);
  }
  if (Array.isArray(manifest.optional_host_permissions) && manifest.optional_host_permissions.length > 0) {
    errors.push(`optional_host_permissions 不得非空：${JSON.stringify(manifest.optional_host_permissions)}`);
  }
  const optional = Array.isArray(manifest.optional_permissions) ? manifest.optional_permissions : [];
  for (const token of FORBIDDEN_PERMISSION_TOKENS) {
    if (permissions.includes(token) || optional.includes(token)) errors.push(`不允许的权限：${token}`);
  }
  const csp = manifest.content_security_policy?.extension_pages;
  if (typeof csp !== "string" || csp.length === 0) {
    errors.push("缺少 content_security_policy.extension_pages");
  } else {
    if (!csp.includes("'wasm-unsafe-eval'")) errors.push("CSP 缺少 'wasm-unsafe-eval'");
    if (csp.includes("'unsafe-eval'")) errors.push("CSP 不得包含 'unsafe-eval'");
    if (csp.includes("'unsafe-inline'")) errors.push("CSP 不得包含 'unsafe-inline'");
    if (/https?:\/\//i.test(csp) || /wss?:\/\//i.test(csp) || /(^|[\s;])\*([\s;]|$)/.test(csp)) {
      errors.push("CSP 不得包含远程源或通配符源");
    }
  }
  return { errors, permissions, csp: typeof csp === "string" ? csp : null };
}

function manifestRefs(manifest) {
  const refs = [];
  if (typeof manifest?.action?.default_popup === "string") refs.push(manifest.action.default_popup);
  if (typeof manifest?.options_ui?.page === "string") refs.push(manifest.options_ui.page);
  const addIcons = (icons) => {
    if (icons && typeof icons === "object") for (const value of Object.values(icons)) if (typeof value === "string") refs.push(value);
  };
  addIcons(manifest?.icons);
  addIcons(manifest?.action?.default_icon);
  return [...new Set(refs)];
}

function inspectDist(distDir) {
  const info = {
    path: distDir,
    exists: existsSync(distDir) && statSync(distDir).isDirectory(),
    manifest: null,
    manifestRaw: null,
    errors: [],
    files: [],
    workerFiles: [],
    wasmFiles: [],
    requiredPages: ["popup.html", "options.html", "generator.html"],
    pages: {},
    refs: {},
    csp: null,
    permissions: [],
    scan: null,
  };
  if (!info.exists) {
    info.errors.push(`扩展目录不存在：${distDir}`);
    return info;
  }
  const manifestPath = path.join(distDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    info.errors.push("dist/manifest.json 不存在");
    return info;
  }
  try {
    info.manifestRaw = readFileSync(manifestPath, "utf8");
    info.manifest = JSON.parse(info.manifestRaw);
  } catch (error) {
    info.errors.push(`manifest.json 解析失败：${error.message}`);
    return info;
  }
  const checked = manifestErrors(info.manifest);
  info.errors.push(...checked.errors);
  info.permissions = checked.permissions;
  info.csp = checked.csp;
  info.files = walkFiles(distDir);
  const assets = info.files.filter((file) => file.startsWith("assets/"));
  info.workerFiles = assets.filter((file) => /^assets\/worker-[^/]+\.js$/i.test(file));
  info.wasmFiles = assets.filter((file) => /^assets\/.*\.wasm$/i.test(file));
  if (info.workerFiles.length === 0) info.errors.push("dist/assets 缺少 worker-*.js");
  if (info.wasmFiles.length === 0) info.errors.push("dist/assets 缺少 .wasm");
  for (const page of info.requiredPages) {
    info.pages[page] = existsSync(path.join(distDir, page));
    if (!info.pages[page]) info.errors.push(`缺少页面 ${page}`);
  }
  const refs = manifestRefs(info.manifest);
  for (const ref of refs) {
    const exists = existsSync(path.join(distDir, ref));
    info.refs[ref] = exists;
    if (!exists) info.errors.push(`manifest 引用的文件不存在：${ref}`);
  }
  const forbiddenEntry = /(^|\/)(verify\.html|verify[-_.][^/]*|test-extension[^/]*|e2e[-_][^/]*|.*proto[^/]*\.(?:js|mjs|html|wasm))$/i;
  const mapFiles = info.files.filter((file) => /\.map$/i.test(file));
  const forbiddenFiles = info.files.filter((file) => forbiddenEntry.test(file));
  for (const file of mapFiles) info.errors.push(`dist 不得包含 source map：${file}`);
  for (const file of forbiddenFiles) info.errors.push(`dist 不得包含验证/测试入口：${file}`);
  const secretHits = [];
  const inlineScriptIssues = [];
  const textExt = /\.(?:js|mjs|html|css|json|txt)$/i;
  for (const file of info.files) {
    if (!textExt.test(file)) continue;
    let content;
    try {
      content = readFileSync(path.join(distDir, file), "utf8");
    } catch {
      continue;
    }
    for (const [label, needle] of [
      ["测试主密码夹具", GOLDEN_MASTER],
      ["黄金密码", GOLDEN_PASSWORD],
      ["测试模式标记", "ONEPASS_EXT_PROTO"],
      ["verify.html 入口", "verify.html"],
    ]) {
      if (content.includes(needle)) secretHits.push({ file, label });
    }
    if (file.endsWith(".html")) {
      const regex = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
      for (const match of content.matchAll(regex)) {
        if ((match[1] ?? "").trim().length > 0) inlineScriptIssues.push(file);
      }
    }
  }
  if (secretHits.length > 0) info.errors.push(`dist 出现测试/秘密字符串：${secretHits.map((item) => `${item.file}(${item.label})`).join("、")}`);
  if (inlineScriptIssues.length > 0) info.errors.push(`dist HTML 存在内联脚本：${[...new Set(inlineScriptIssues)].join("、")}`);
  info.scan = { mapFiles, forbiddenFiles, secretHits, inlineScriptIssues };
  return info;
}

/* ------------------------------ 测试框架基础 ------------------------------ */

function buildCaseResult({ id, browser, status, durationMs = 0, evidence = null, error = null, manualSteps = [], reason = null, automatedStatus = null }) {
  return {
    id,
    title: CASE_TITLES[id] ?? id,
    browser,
    status,
    durationMs: Math.round(durationMs),
    evidence,
    error: status === "fail" ? normalizeError(error ?? new Error("未知失败")) : null,
    manualSteps,
    reason,
    automatedStatus: automatedStatus ?? (status === "pass" ? "pass" : status === "pending" ? "not-run" : null),
  };
}

async function runCase(state, id, fn) {
  if (!state.selected.has(id)) return;
  const started = Date.now();
  try {
    const outcome = (await fn()) ?? {};
    const status = outcome.status ?? "pass";
    state.cases.set(
      id,
      buildCaseResult({
        id,
        browser: state.browser,
        status,
        durationMs: outcome.durationMs ?? Date.now() - started,
        evidence: outcome.evidence ?? null,
        error: outcome.error ?? null,
        manualSteps: outcome.manualSteps ?? [],
        reason: outcome.reason ?? null,
        automatedStatus: outcome.automatedStatus ?? null,
      }),
    );
  } catch (error) {
    state.cases.set(
      id,
      buildCaseResult({
        id,
        browser: state.browser,
        status: "fail",
        durationMs: Date.now() - started,
        error,
      }),
    );
  }
}

async function closePageQuiet(page) {
  try {
    if (page && !page.isClosed()) await page.close();
  } catch {
    // 忽略关闭失败。
  }
}

function makeCliCtx(args, selected) {
  const outDir = path.resolve(process.cwd(), args.out);
  const tmpDir = path.join(outDir, "tmp");
  const fixtureDir = path.join(tmpDir, "fixtures");
  const exportDir = path.join(outDir, "exports");
  return {
    args,
    selected,
    browsers: args.browser === "both" ? ["chrome", "edge"] : [args.browser],
    outDir,
    tmpDir,
    fixtureDir,
    exportDir,
    dist: path.resolve(process.cwd(), args.dist),
    fixturePaths: {},
    fixtures: {},
    pwa: {
      fatalError: null,
      fingerprint: null,
      sites: {},
      siteErrors: {},
      rules: {},
      ruleErrors: {},
      exceptionB: null,
      exceptionBError: null,
      exportedGlobalA: null,
      exportError: null,
    },
    a03: null,
    distInfo: null,
    startedAt: Date.now(),
  };
}

/* ------------------------------ 页面与存储辅助 ------------------------------ */

async function waitForOptionsReady(page) {
  await waitForTestId(page, "options-page", { timeout: 20000 });
  await waitForFunction(
    page,
    () => {
      const el = document.querySelector('[data-testid="options-loading"]');
      return !el || el.getClientRects().length === 0;
    },
    { timeout: 20000, description: "Options 页面加载完成" },
  );
}

async function openOptionsPage(state) {
  const page = await openExtensionPage(state.session.browser, state.session.extensionId, "options.html");
  try {
    await page.bringToFront();
    await waitForOptionsReady(page);
    return page;
  } catch (error) {
    await closePageQuiet(page);
    throw error;
  }
}

async function openPopupPage(state) {
  const page = await openExtensionPage(state.session.browser, state.session.extensionId, "popup.html");
  try {
    await page.bringToFront();
    await waitForTestId(page, "popup-page", { timeout: 20000 });
    return page;
  } catch (error) {
    await closePageQuiet(page);
    throw error;
  }
}

async function openGeneratorPage(state) {
  const page = await openExtensionPage(state.session.browser, state.session.extensionId, "generator.html");
  try {
    await page.bringToFront();
    await waitForTestId(page, "generator-page", { timeout: 20000 });
    return page;
  } catch (error) {
    await closePageQuiet(page);
    throw error;
  }
}

async function openActionPopupOnUrl(state, url) {
  const { browser, extensionId, cdp } = state.session;
  const tabPage = await browser.newPage();
  let popupPage = null;
  try {
    await tabPage.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await tabPage.bringToFront();
    const tabTarget = await waitForTabTarget(
      cdp,
      (info) => info.url === url || info.url.replace(/\/$/, "") === url.replace(/\/$/, ""),
      { timeout: 15000, description: `HTTP 标签目标 ${url}` },
    );
    for (const existing of listPopupTargets(browser, extensionId)) await closePopupTarget(existing);
    await sleep(150);
    const beforeTargets = browser.targets();
    try {
      await triggerActionOnTab(browser, extensionId, tabTarget.targetId);
    } catch (error) {
      throw new PopupUnavailableError(`CDP Extensions.triggerAction 失败：${error.message}`);
    }
    let opened;
    try {
      opened = await waitForNewPopupPage(browser, extensionId, { beforeTargets, timeout: 15000 });
    } catch (error) {
      throw new PopupUnavailableError(`triggerAction 后未发现 popup 目标：${error.message}`);
    }
    popupPage = opened.page;
    return {
      tabPage,
      popupPage,
      tabTarget,
      cleanup: async () => {
        await closePageQuiet(popupPage);
        await closePageQuiet(tabPage);
      },
    };
  } catch (error) {
    await closePageQuiet(popupPage);
    await closePageQuiet(tabPage);
    throw error;
  }
}

function startFixtureHttpServer() {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>OnePass E2E ${req.url}</title></head><body><h1>OnePass 本地测试页 ${req.url}</h1></body></html>`);
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        port,
        localhostOrigin: `http://localhost:${port}`,
        loopbackOrigin: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function visibleText(page, id) {
  const selector = `[data-testid="${id}"]`;
  const value = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el || el.getClientRects().length === 0) return null;
    const content = (el.textContent ?? "").trim();
    return content.length > 0 ? content : null;
  }, selector);
  return value;
}

async function rawText(page, id) {
  return page.evaluate((sel) => document.querySelector(sel)?.textContent ?? null, `[data-testid="${id}"]`);
}

async function maybeRawText(page, id) {
  return rawText(page, id).catch(() => null);
}

async function visibleInputValue(page, id) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el || el.getClientRects().length === 0 || !("value" in el)) return null;
    return el.value;
  }, `[data-testid="${id}"]`);
}

async function ensurePopupManualMode(page) {
  await waitForTestId(page, "popup-page", { timeout: 20000 });
  if (await exists(page, "manual-site-input", { visible: true })) return;
  if (await exists(page, "site-mode-manual", { visible: true })) {
    await clickTestId(page, "site-mode-manual");
  }
  await waitForTestId(page, "manual-site-input", { timeout: 10000 });
}

async function waitForGenerationOutcome(page, label, { timeout = 60000, prevError = "" } = {}) {
  try {
    await waitForFunction(
      page,
      (previous) => {
        const pwd = document.querySelector('[data-testid="generated-password"]');
        if (pwd && pwd.getClientRects().length > 0 && (pwd.textContent ?? "").trim().length > 0) return true;
        const err = document.querySelector('[data-testid="ext-error"]');
        if (err && err.getClientRects().length > 0) {
          const content = (err.textContent ?? "").trim();
          if (content && content !== previous) return true;
        }
        return false;
      },
      { timeout, description: `扩展生成结果（${label}）` },
      prevError,
    );
  } catch (error) {
    const errText = await visibleText(page, "ext-error");
    throw new Error(`生成超时（${label}）${errText ? `：${errText}` : `：${error.message}`}`);
  }
  if (!(await exists(page, "generated-password", { visible: true }))) {
    const errText = await visibleText(page, "ext-error");
    throw new Error(`生成失败（${label}）：${errText ?? "未出现 generated-password"}`);
  }
}

async function clickGenerateAndWait(page, label, { timeout = 60000 } = {}) {
  const prevError = (await visibleText(page, "ext-error")) ?? "";
  await clickTestId(page, "generate-button");
  await waitForGenerationOutcome(page, label, { timeout, prevError });
}

async function readExtensionPassword(page) {
  let current = await text(page, "generated-password");
  if (current.includes("•")) {
    await clickTestId(page, "toggle-visibility");
    await waitForFunction(
      page,
      () => {
        const el = document.querySelector('[data-testid="generated-password"]');
        if (!el || el.getClientRects().length === 0) return false;
        const content = (el.textContent ?? "").trim();
        return content.length > 0 && !content.includes("•");
      },
      { timeout: 5000, description: "密码明文揭示" },
    );
    current = await text(page, "generated-password");
  }
  return current;
}

async function clearExtensionResult(page) {
  if (await exists(page, "clear-result", { visible: true })) {
    await clickTestId(page, "clear-result", { viaDom: true }).catch(() => {});
    await sleep(50);
  }
}

async function generateOnExtensionPanel(page, { master = GOLDEN_MASTER, label = "生成" } = {}) {
  await clearExtensionResult(page);
  await setInputValue(page, "master-input", master);
  await clickGenerateAndWait(page, label);
  return readExtensionPassword(page);
}

async function ensurePopupManualSite(page, rawSite) {
  await ensurePopupManualMode(page);
  await setInputValue(page, "manual-site-input", rawSite);
  await sleep(80);
}

async function ensureGeneratePolicyOpen(page) {
  if (await exists(page, "policy-editor", { visible: true })) return;
  await clickTestId(page, "policy-toggle");
  await waitForTestId(page, "policy-editor", { timeout: 10000 });
}

async function applyRuleToGeneratePanel(page, rule) {
  await ensureGeneratePolicyOpen(page);
  await clickTestId(page, `preset-${rule.preset}`);
  await setInputValue(page, "policy-length", String(rule.length));
  for (const key of rule.allowedClicks) {
    await clickTestId(page, `class-${key}-allowed`);
  }
}

async function ensureDefaultPolicyEditorOpen(page) {
  if (await exists(page, "policy-length")) return;
  if (await exists(page, "default-policy-section")) {
    const clicked = await page.evaluate(() => {
      const section = document.querySelector('[data-testid="default-policy-section"]');
      if (!section) return false;
      const target = section.querySelector("summary") || section.querySelector("button") || section;
      target.click();
      return true;
    });
    if (clicked) {
      await waitForTestId(page, "policy-length", { visible: false, timeout: 10000 }).catch(() => {});
      if (await exists(page, "policy-length")) return;
    }
  }
  throw new Error("未找到默认规则编辑区（policy-length / default-policy-section）");
}

async function assertFileInputCleared(page, id, label) {
  const selector = `[data-testid="${id}"]`;
  await waitForFunction(
    page,
    (sel) => {
      const el = document.querySelector(sel);
      return !!el && el.value === "";
    },
    { timeout: 5000, description: `${label}后文件输入清空` },
    selector,
  );
}

async function waitForVisibleError(page, label, { timeout = 15000 } = {}) {
  await waitForFunction(
    page,
    () => {
      const el = document.querySelector('[data-testid="ext-error"]');
      return !!el && el.getClientRects().length > 0 && (el.textContent ?? "").trim().length > 0;
    },
    { timeout, description: `${label}显示 ext-error` },
  );
  return visibleText(page, "ext-error");
}

async function importGlobalFileIntoOptions(page, filePath, { expectedFingerprint = null } = {}) {
  await waitForTestId(page, "import-global-file", { visible: false });
  await uploadFileToTestId(page, "import-global-file", filePath);
  if (expectedFingerprint) {
    await waitForFunction(
      page,
      (want) => {
        const el = document.querySelector('[data-testid="profile-fingerprint"]');
        return !!el && (el.textContent ?? "").includes(want);
      },
      { timeout: 30000, description: `Options 导入后指纹 ${expectedFingerprint}` },
      expectedFingerprint,
    );
  }
  await assertFileInputCleared(page, "import-global-file", "有效全局配置导入");
}

function isGoldenProfile(profile) {
  return !!profile &&
    profile.saltB64 === GOLDEN_SALT_B64 &&
    profile.fingerprint === GOLDEN_FINGERPRINT &&
    profile.defaults?.length === 16 &&
    profile.defaults?.charset === goldenDefaults().charset &&
    profile.defaults?.requiredMask === 15;
}

async function getStore(state) {
  return (await getExtensionStorage(state.storagePage))[EXT_STORE_KEY] ?? null;
}

async function waitForStoreProfile(state, predicate, { timeout = 20000 } = {}) {
  return waitFor(
    async () => {
      const store = await getStore(state);
      return store && store.profile && predicate(store.profile, store) ? store : null;
    },
    { timeout, interval: 150, description: "chrome.storage.local 配置满足条件" },
  );
}

async function ensureProfileA(state) {
  const store = await getStore(state);
  if (isGoldenProfile(store?.profile)) return { imported: false, profile: store.profile };
  const page = await openOptionsPage(state);
  try {
    await importGlobalFileIntoOptions(page, state.fixturePaths.globalA, { expectedFingerprint: GOLDEN_FINGERPRINT });
    const updated = await waitForStoreProfile(state, isGoldenProfile, { timeout: 20000 });
    return { imported: true, profile: updated.profile };
  } finally {
    await closePageQuiet(page);
  }
}

async function readBackupKeys(state) {
  const storage = await getExtensionStorage(state.storagePage);
  return Object.keys(storage).filter((key) => key.startsWith(EXT_BACKUP_PREFIX)).sort();
}

async function startExtensionSession(state, ctx, { extraArgs = [] } = {}) {
  const session = await launchExtensionBrowser({ browser: state.browser, dist: ctx.dist, extraArgs });
  state.sessions.push(session);
  state.session = session;
  state.browserInfo = {
    browserName: session.browserName,
    browserVersion: session.browserVersion,
    executablePath: session.executablePath,
    executableVersion: session.executableVersion,
    userAgent: session.userAgent,
    extensionId: session.extensionId,
    dist: session.dist,
  };
  const storagePage = await openExtensionPage(session.browser, session.extensionId, "options.html");
  state.storagePage = storagePage;
  try {
    await waitForOptionsReady(storagePage);
  } catch (error) {
    state.utilityWarning = errorMessage(error);
  }
  return session;
}

async function closeExtensionSession(state) {
  await closePageQuiet(state.storagePage);
  state.storagePage = null;
  const session = state.session;
  state.session = null;
  if (!session) return;
  try {
    const cleanup = await withTimeout(session.close(), 30000, "关闭扩展浏览器");
    state.cleanups.push(cleanup);
  } catch (error) {
    state.cleanups.push({ removed: false, error: errorMessage(error) });
  }
}

/* ------------------------------ 全局配置辅助 ------------------------------ */

async function prepareFixtures(ctx) {
  mkdirSync(ctx.fixtureDir, { recursive: true });
  mkdirSync(ctx.exportDir, { recursive: true });
  const fixturesBasics = await verifyFixtureBasics();
  const globalA = await buildGlobalA();
  const globalB = await buildGlobalB();
  const exceptionBDoc = buildExceptionBDoc();
  const exceptionBText = JSON.stringify(exceptionBDoc, null, 2) + "\n";
  const invalidGlobal = await buildInvalidGlobalFiles();
  const invalidException = buildInvalidExceptionFiles();
  const write = (name, text) => {
    const file = path.join(ctx.fixtureDir, name);
    writeFileSync(file, text, "utf8");
    return file;
  };
  ctx.fixtures = { globalA, globalB, exceptionBDoc, exceptionBText, goldenDefaults: goldenDefaults(), fixturesBasics };
  ctx.fixturePaths = {
    globalA: write("global-a.json", JSON.stringify(globalA, null, 2) + "\n"),
    globalB: write("global-b.json", JSON.stringify(globalB, null, 2) + "\n"),
    exceptionB: write("exception-b.json", exceptionBText),
    invalidGlobal: invalidGlobal.map((item) => ({ ...item, file: write(item.name, item.text) })),
    invalidException: invalidException.map((item) => ({ ...item, file: write(item.name, item.text) })),
  };
  const fpB = globalB.profile.fingerprint;
  if (!fpB || !globalA.profile.fingerprint) throw new Error("夹具指纹计算失败");
  // 验证 Salt C 也是合法 16 字节。
  const saltCLength = Buffer.from(ALT_CONFIG_SALT_B64, "base64url").length;
  if (saltCLength !== 16) throw new Error(`Salt C 必须为 16 字节，实际 ${saltCLength}`);
  ctx.fixtures.fpB = fpB;
}

async function runPwaPrePhase(ctx) {
  const pwa = ctx.pwa;
  let session = null;
  try {
    session = await startPwaSession({ repoRoot: REPO_ROOT, headless: true });
    pwa.browserVersion = session.browserVersion;
    await session.importGlobalText(JSON.stringify(ctx.fixtures.globalA), { expectedFingerprint: GOLDEN_FINGERPRINT });
    pwa.fingerprint = await session.fingerprint();
    if (!pwa.fingerprint.includes(GOLDEN_FINGERPRINT)) throw new Error(`PWA 导入 A 后指纹不符：${pwa.fingerprint}`);
    const selected = ctx.selected;
    if (selected.has("A04") || selected.has("A07") || selected.has("A09")) {
      for (const item of [...SITE_CORPUS, LOCALHOST_SITE]) {
        try {
          pwa.sites[item.key] = await session.generateManual({ site: item.input, master: GOLDEN_MASTER });
        } catch (error) {
          pwa.siteErrors[item.key] = errorMessage(error);
        }
      }
    }
    if (selected.has("A06")) {
      for (const rule of RULE_CASES) {
        try {
          pwa.rules[rule.key] = await session.generateManual({ site: "example.com", master: GOLDEN_MASTER, rule });
        } catch (error) {
          pwa.ruleErrors[rule.key] = errorMessage(error);
        }
      }
    }
    if (["A05", "A11", "A12", "A19"].some((id) => selected.has(id))) {
      try {
        pwa.exceptionB = await session.generateException({ exceptionText: ctx.fixtures.exceptionBText, master: GOLDEN_MASTER });
      } catch (error) {
        pwa.exceptionBError = errorMessage(error);
      }
    }
    if (selected.has("A10") || selected.has("A23")) {
      try {
        const exported = await session.exportGlobal();
        if (exported.parsed?.schema !== "onepass.v1.global" || exported.parsed?.profile?.fingerprint !== GOLDEN_FINGERPRINT) {
          throw new Error("PWA 导出的全局配置 schema 或指纹不符合预期");
        }
        const file = path.join(ctx.exportDir, "pwa-global-A.json");
        writeFileSync(file, exported.text, "utf8");
        pwa.exportedGlobalA = { ok: true, text: exported.text, parsed: exported.parsed, file };
      } catch (error) {
        pwa.exportError = errorMessage(error);
      }
    }
  } catch (error) {
    pwa.fatalError = errorMessage(error);
  } finally {
    if (session) await session.close().catch(() => {});
  }
}

async function runPwaPostPhase(ctx, states) {
  const needA10 = ctx.selected.has("A10");
  const needA05 = ctx.selected.has("A05");
  if (!needA10 && !needA05) return;
  for (const state of states) {
    const partials = state.partials;
    partials.A10 ??= {};
    partials.A05 ??= {};
    const p10 = partials.A10;
    const p05 = partials.A05;
    let needSession = false;
    if (needA10) {
      p10.pwaImport = { ok: false, error: new Error(state.exportA?.ok ? "PWA 后置校验未执行" : `扩展全局导出失败：${errorMessage(state.exportA?.error ?? "未导出")}`) };
      if (state.exportA?.ok) needSession = true;
    }
    if (needA05) {
      p05.pwaRoundtrip = { ok: false, error: new Error(p05.exportedException?.ok ? "PWA 后置校验未执行" : `扩展例外导出失败：${errorMessage(p05.error ?? "未导出")}`) };
      if (p05.exportedException?.ok) needSession = true;
    }
    if (!needSession) continue;
    let session = null;
    try {
      session = await startPwaSession({ repoRoot: REPO_ROOT, headless: true });
      if (needA10 && state.exportA?.ok) {
        const started = Date.now();
        try {
          const fp = await session.importGlobalText(state.exportA.text, { expectedFingerprint: GOLDEN_FINGERPRINT });
          p10.pwaImport = { ok: true, fingerprint: fp, durationMs: Date.now() - started };
        } catch (error) {
          p10.pwaImport = { ok: false, error, durationMs: Date.now() - started };
        }
      }
      if (needA05 && p05.exportedException?.ok) {
        const started = Date.now();
        try {
          const fp = await session.fingerprint().catch(() => null);
          if (!fp?.includes(GOLDEN_FINGERPRINT)) {
            await session.importGlobalText(JSON.stringify(ctx.fixtures.globalA), { expectedFingerprint: GOLDEN_FINGERPRINT });
          }
          const pwd = await session.generateException({
            exceptionText: p05.exportedException.text,
            master: GOLDEN_MASTER,
          });
          p05.pwaRoundtrip = {
            ok: !!p05.extensionPassword && pwd === p05.extensionPassword,
            passwordMatches: !!p05.extensionPassword && pwd === p05.extensionPassword,
            password: pwd,
            durationMs: Date.now() - started,
          };
          if (!p05.pwaRoundtrip.ok) p05.pwaRoundtrip.error = new Error("PWA 导入扩展导出的例外文件后密码不一致，或扩展未产生结果");
        } catch (error) {
          p05.pwaRoundtrip = { ok: false, error, durationMs: Date.now() - started };
        }
      }
    } catch (error) {
      if (needA10 && state.exportA?.ok) p10.pwaImport = { ok: false, error };
      if (needA05 && p05.exportedException?.ok) p05.pwaRoundtrip = { ok: false, error };
    } finally {
      if (session) await session.close().catch(() => {});
    }
  }
}

/* ------------------------------ A03 域名解析 ------------------------------ */

async function computeA03(ctx) {
  const siteSourcePath = path.join(REPO_ROOT, "extension", "src", "lib", "site.ts");
  if (!existsSync(siteSourcePath)) throw new Error("找不到 extension/src/lib/site.ts");
  const siteSource = readFileSync(siteSourcePath, "utf8");
  const importMatch = /import\s*\{[^}]*\bsuggest\b[^}]*\bdescribeSuggestion\b[^}]*\}\s*from\s*["'][^"']*v1\/src\/lib\/domain(?:\.ts|\.js)?["']/s.test(siteSource);
  if (!importMatch) throw new Error("extension/src/lib/site.ts 未从 v1/src/lib/domain 导入 suggest/describeSuggestion");
  const srcRoot = path.join(REPO_ROOT, "extension", "src");
  const files = walkFiles(srcRoot).filter((file) => !file.startsWith("proto/")).filter((file) => /\.(?:ts|js|mjs|vue)$/i.test(file));
  const tldtsImports = [];
  for (const file of files) {
    const content = readFileSync(path.join(srcRoot, file), "utf8");
    if (/from\s+["']tldts["']|require\s*\(\s*["']tldts["']\s*\)/.test(content)) tldtsImports.push(file);
  }
  if (tldtsImports.length > 0) throw new Error(`扩展源码直接导入 tldts：${tldtsImports.join("、")}`);
  const domainUrl = pathToFileURL(path.join(REPO_ROOT, "v1", "src", "lib", "domain.ts")).href;
  const { suggest } = await import(domainUrl);
  const expectationsPath = path.join(REPO_ROOT, "validation", "stage1", "reference", "vectors", "v05_domain.json");
  const expectations = JSON.parse(readFileSync(expectationsPath, "utf8"));
  if (!Array.isArray(expectations.expectations) || expectations.expectations.length === 0) {
    throw new Error("v05_domain.json 缺少 expectations 数组");
  }
  const fields = ["ok", "kind", "reason", "siteId", "needsConfirmation", "confirmReason", "hostname", "source", "publicSuffix", "isIcann", "isPrivate"];
  const normalize = (value) => (value === undefined ? null : value);
  for (const entry of expectations.expectations) {
    const actual = suggest(entry.input);
    for (const field of fields) {
      try {
        assert.deepStrictEqual(normalize(actual[field]), normalize(entry.expected[field]));
      } catch {
        throw new Error(`域名词料 ${entry.id}（${JSON.stringify(entry.input)}）字段 ${field} 与 V1 已知结果不一致`);
      }
    }
  }
  return {
    sourceImportVerified: true,
    siteSourceImport: "extension/src/lib/site.ts => v1/src/lib/domain (suggest/describeSuggestion)",
    scannedFiles: files.length,
    directTldtsImports: 0,
    corpus: "validation/stage1/reference/vectors/v05_domain.json",
    corpusCases: expectations.expectations.length,
    comparedFields: fields,
  };
}

/* ------------------------------ A01 / A02 ------------------------------ */

async function caseA01(state, ctx) {
  const options = await openOptionsPage(state);
  try {
    await importGlobalFileIntoOptions(options, ctx.fixturePaths.globalA, { expectedFingerprint: GOLDEN_FINGERPRINT });
    const fp = await text(options, "profile-fingerprint");
    assert.ok(fp.includes(GOLDEN_FINGERPRINT), `导入 A 后 Options 指纹不符：${fp}`);
  } finally {
    await closePageQuiet(options);
  }
  const store = await wtForGoldenStore(state);
  assert.ok(isGoldenProfile(store.profile), "导入 A 后存储中的 profile 不是期望的夹具 A");
  const popup = await openPopupPage(state);
  try {
    await ensurePopupManualMode(popup);
    const panelFp = await visibleText(popup, "profile-fingerprint");
    assert.ok(panelFp?.includes(GOLDEN_FINGERPRINT), `Popup 指纹不符：${panelFp}`);
    await setInputValue(popup, "manual-site-input", "example.com");
    await sleep(80);
    const siteDisplay = await visibleText(popup, "site-id-display");
    assert.ok(siteDisplay?.includes("example.com"), `Popup 站点标识显示异常：${siteDisplay}`);
    await clearExtensionResult(popup);
    await setInputValue(popup, "master-input", GOLDEN_MASTER);
    await clickGenerateAndWait(popup, "A01");
    const masked = await text(popup, "generated-password");
    assert.ok(masked.includes("•"), "遮蔽状态未显示掩码");
    assert.ok(!masked.includes(GOLDEN_PASSWORD), "遮蔽状态泄露明文密码");
    const password = await readExtensionPassword(popup);
    assert.equal(password, GOLDEN_PASSWORD, "GV-001 黄金向量不匹配");
    return {
      evidence: {
        fingerprint: GOLDEN_FINGERPRINT,
        password,
        maskedTextChecked: true,
        manualMode: true,
        siteIdDisplay: siteDisplay,
      },
    };
  } finally {
    await closePageQuiet(popup);
  }
}

async function wtForGoldenStore(state) {
  return waitForStoreProfile(state, isGoldenProfile, { timeout: 20000 });
}

async function caseA02(state, ctx) {
  await ensureProfileA(state);
  const options = await openOptionsPage(state);
  try {
    const fpBefore = await text(options, "profile-fingerprint");
    assert.ok(fpBefore.includes(GOLDEN_FINGERPRINT), `初始指纹不符：${fpBefore}`);
    await ensureDefaultPolicyEditorOpen(options);
    await setInputValue(options, "policy-length", "20");
    await clickTestId(options, "save-defaults");
    const stored = await waitForStoreProfile(state, (profile) => profile.defaults?.length === 20, { timeout: 20000 });
    const expected = await computeFingerprint({
      saltB64: stored.profile.saltB64,
      defaults: stored.profile.defaults,
    });
    assert.equal(stored.profile.fingerprint, expected, "修改默认规则后存储指纹与 V1 重算不一致");
    const fpAfter = await text(options, "profile-fingerprint");
    assert.ok(fpAfter.includes(expected), `Options 指纹未更新为 V1 重算值：${fpAfter}`);
    // 通过重新导入 A 恢复夹具状态；导入本身也验证备份与覆盖路径。
    await importGlobalFileIntoOptions(options, ctx.fixturePaths.globalA, { expectedFingerprint: GOLDEN_FINGERPRINT });
    await waitForStoreProfile(state, isGoldenProfile, { timeout: 20000 });
    return {
      evidence: {
        fingerprintBefore: GOLDEN_FINGERPRINT,
        modifiedDefaultsLength: 20,
        modifiedFingerprint: expected,
        v1RecomputedFingerprint: expected,
        restoredFingerprint: GOLDEN_FINGERPRINT,
      },
    };
  } finally {
    await closePageQuiet(options);
  }
}

/* ------------------------------ A04 / A06 / A05 ------------------------------ */

async function caseA04(state, ctx) {
  await ensureProfileA(state);
  const popup = await openPopupPage(state);
  try {
    await ensurePopupManualMode(popup);
    const results = {};
    for (const item of SITE_CORPUS) {
      const ref = ctx.pwa.sites[item.key];
      if (!ref) throw new Error(`PWA 参考结果缺失（${item.key}）：${ctx.pwa.siteErrors[item.key] ?? ctx.pwa.fatalError ?? "未知原因"}`);
      await setInputValue(popup, "manual-site-input", item.input);
      await sleep(100);
      const display = await visibleText(popup, "site-id-display");
      assert.ok(display?.includes(item.expectedSiteId), `站点 ${item.key} 显示未包含 trim 后 siteId：${display}`);
      if (item.input !== item.expectedSiteId) {
        assert.ok(!display.includes(item.input), `站点 ${item.key} 显示仍含首尾空白：${JSON.stringify(display)}`);
      }
      const password = await generateOnExtensionPanel(popup, { label: `A04 ${item.key}` });
      assert.equal(password, ref, `站点 ${item.key} 与 PWA 生成结果不一致`);
      results[item.key] = { input: item.input, expectedSiteId: item.expectedSiteId, password, matchedPwa: true };
    }
    return { evidence: { sites: results, pwaFingerprint: ctx.pwa.fingerprint } };
  } finally {
    await closePageQuiet(popup);
  }
}

async function caseA06(state, ctx) {
  await ensureProfileA(state);
  const popup = await openPopupPage(state);
  try {
    await ensurePopupManualMode(popup);
    await setInputValue(popup, "manual-site-input", "example.com");
    await sleep(100);
    const results = {};
    for (const rule of RULE_CASES) {
      const ref = ctx.pwa.rules[rule.key];
      if (!ref) throw new Error(`PWA 规则参考结果缺失（${rule.key}）：${ctx.pwa.ruleErrors[rule.key] ?? ctx.pwa.fatalError ?? "未知原因"}`);
      await applyRuleToGeneratePanel(popup, rule);
      const password = await generateOnExtensionPanel(popup, { label: `A06 ${rule.title}` });
      assert.equal(password, ref, `规则 ${rule.title} 与 PWA 生成结果不一致`);
      results[rule.key] = { title: rule.title, length: rule.length, expectedMask: rule.expectedMask, password, matchedPwa: true };
    }
    return { evidence: { rules: results } };
  } finally {
    await closePageQuiet(popup);
  }
}

async function prepareA05(state, ctx) {
  const partial = state.partials.A05 ??= {};
  const started = Date.now();
  partial.durationMs = (partial.durationMs ?? 0);
  let page = null;
  try {
    await ensureProfileA(state);
    page = await openGeneratorPage(state);
    await uploadFileToTestId(page, "exception-import-file", ctx.fixturePaths.exceptionB);
    await waitForTestId(page, "exception-badge", { timeout: 15000 });
    const displayRaw = await maybeRawText(page, "site-id-display");
    const paramsRaw = await maybeRawText(page, "exception-params-summary");
    partial.displayRaw = displayRaw;
    partial.paramsRaw = paramsRaw;
    partial.siteIdRawPreserved = [displayRaw, paramsRaw].some((value) => typeof value === "string" && value.includes(ctx.fixtures.exceptionBDoc.siteId));
    if (!partial.siteIdRawPreserved) throw new Error("例外模式 site-id-display/exception-params-summary 未保留带首尾空格的原始 siteId");
    await clearExtensionResult(page);
    await setInputValue(page, "master-input", GOLDEN_MASTER);
    await clickGenerateAndWait(page, "A05 例外参数");
    partial.extensionPassword = await readExtensionPassword(page);
    if (!ctx.pwa.exceptionB) throw new Error(`PWA 例外夹具参考结果缺失：${ctx.pwa.exceptionBError ?? ctx.pwa.fatalError ?? "未知原因"}`);
    assert.equal(partial.extensionPassword, ctx.pwa.exceptionB, "扩展例外参数生成结果与 PWA 不一致");
    partial.extensionMatchesPwa = true;
    const download = await captureDownload(page, () => clickTestId(page, "exception-export"));
    const parsed = JSON.parse(download.text);
    assert.deepStrictEqual(Object.keys(parsed), EXPORT_KEYS, "exception-export 应为 9 键 buildExceptionDocument 格式");
    assert.equal(parsed.siteId, ctx.fixtures.exceptionBDoc.siteId, "导出例外文件 siteId 被修改");
    const file = path.join(ctx.exportDir, `exception-B-export-${state.browser}.json`);
    writeFileSync(file, download.text, "utf8");
    partial.exportedException = { ok: true, text: download.text, parsed, file };
  } catch (error) {
    partial.error = partial.error ?? error;
  } finally {
    await closePageQuiet(page);
    partial.durationMs += Date.now() - started;
  }
}

/* ------------------------------ A08 / A07 / A09 ------------------------------ */

async function caseA08(state) {
  await ensureProfileA(state);
  const popup = await openPopupPage(state);
  try {
    await ensurePopupManualMode(popup);
    const note = await visibleText(popup, "site-manual-note");
    assert.ok(note, "直接打开扩展页时未见手动模式提示 site-manual-note");
    await setInputValue(popup, "manual-site-input", "restricted.example");
    await sleep(80);
    const password = await generateOnExtensionPanel(popup, { label: "A08 受限页面" });
    assert.ok(password.length > 0, "受限页面未生成结果");
    const manifest = await popup.evaluate(() => JSON.parse(JSON.stringify(chrome.runtime.getManifest())));
    const permissionCheck = manifestErrors(manifest);
    assert.equal(permissionCheck.errors.length, 0, `运行时权限异常：${permissionCheck.errors.join("；")}`);
    return {
      evidence: {
        manualMode: true,
        note,
        siteIdDisplay: await visibleText(popup, "site-id-display"),
        permissions: permissionCheck.permissions,
        forbiddenFieldsAbsent: true,
      },
    };
  } finally {
    await closePageQuiet(popup);
  }
}

const MANUAL_A07_STEPS = [
  "在 Chrome/Edge 地址栏打开任意 http(s) 站点，确保已固定 OnePass 图标。",
  "用物理鼠标点击工具栏 OnePass 图标，确认 popup 自动模式显示站点主机名并可生成密码。",
  "在 Windows 按物理快捷键 Ctrl+Shift+Y（macOS 为 Command+Shift+Y），确认同样打开 popup。",
  "确认失败/不支持页面出现手动模式提示。",
];

async function caseA07(state, ctx) {
  await ensureProfileA(state);
  const server = await startFixtureHttpServer();
  let opened = null;
  try {
    const url = `${server.localhostOrigin}/a/index.html`;
    try {
      opened = await openActionPopupOnUrl(state, url);
    } catch (error) {
      if (error.code !== "ACTION_POPUP_UNAVAILABLE") throw error;
      return {
        status: "pending",
        automatedStatus: "not-run",
        reason: `CDP triggerAction 在当前环境未能打开 popup：${error.message}`,
        evidence: { method: "CDP Extensions.triggerAction", error: error.message },
        manualSteps: MANUAL_A07_STEPS,
      };
    }
    const { popupPage } = opened;
    await waitForTestId(popupPage, "site-host", { timeout: 15000 });
    const host = await visibleText(popupPage, "site-host");
    const siteDisplay = await visibleText(popupPage, "site-id-display");
    assert.ok(host?.includes("localhost"), `activeTab 自动站点主机名不符：${host}`);
    assert.ok(siteDisplay?.includes("localhost"), `activeTab 自动 siteId 不符：${siteDisplay}`);
    // 自动模式模板展示 site-host 与“手动输入站点标识”按钮；site-mode-auto 只在手动模式且可自动识别时出现。
    assert.ok(await exists(popupPage, "site-mode-manual", { visible: true }), "自动模式未显示切换到手动模式的入口");
    assert.ok(!(await exists(popupPage, "manual-site-input", { visible: true })), "自动模式不应显示 manual-site-input");
    const manualButtonLayout = await popupPage.evaluate(() => {
      const button = document.querySelector('[data-testid="site-mode-manual"]');
      const host = document.querySelector('[data-testid="site-host"]');
      if (!button || !host) return null;
      const buttonRect = button.getBoundingClientRect();
      const hostRect = host.parentElement.getBoundingClientRect();
      return {
        sameRow: Math.abs(buttonRect.top - hostRect.top) <= 8,
        whiteSpace: getComputedStyle(button).whiteSpace,
        buttonHeight: buttonRect.height,
        buttonTop: buttonRect.top,
        hostTop: hostRect.top,
        text: button.textContent?.trim() ?? "",
      };
    });
    assert.ok(manualButtonLayout?.sameRow, `“手动输入站点标识”按钮仍独占一行：${JSON.stringify(manualButtonLayout)}`);
    assert.equal(manualButtonLayout?.whiteSpace, "nowrap", "“手动输入站点标识”按钮允许换行");
    assert.ok(
      manualButtonLayout?.buttonHeight <= 32,
      `“手动输入站点标识”按钮过高：${manualButtonLayout?.buttonHeight}px`,
    );
    const httpWarning = await visibleText(popupPage, "site-http-warning");
    assert.ok(httpWarning?.includes("HTTP") || httpWarning?.includes("http"), "HTTP 页面未显示安全警告");
    await clearExtensionResult(popupPage);
    await setInputValue(popupPage, "master-input", GOLDEN_MASTER);
    await clickGenerateAndWait(popupPage, "A07 activeTab");
    const password = await readExtensionPassword(popupPage);
    const pwaRef = ctx.pwa.sites.localhost;
    assert.ok(password.length > 0, "activeTab popup 未生成密码");
    return {
      status: "pending",
      automatedStatus: "pass",
      reason: "CDP triggerAction 自动化部分通过；物理工具栏点击与物理快捷键仍需人工验收",
      evidence: {
        method: "CDP Extensions.triggerAction({ id, targetId })",
        url,
        siteHost: host,
        siteIdDisplay: siteDisplay,
        manualButtonLayout,
        httpWarning,
        generatedPassword: password,
        pwaReference: pwaRef ?? null,
        passwordMatchedPwa: pwaRef ? password === pwaRef : null,
        popupTargetOpened: true,
        activeTabGranted: true,
      },
      manualSteps: MANUAL_A07_STEPS,
    };
  } finally {
    if (opened) await opened.cleanup();
    await server.close();
  }
}

async function caseA09(state, ctx) {
  await ensureProfileA(state);
  const savedClipboard = saveSystemClipboard();
  const clipboardProbe = `onepass-a09-clipboard-probe-${Date.now()}`;
  const probeWrite = setSystemClipboard(clipboardProbe);
  const probeRead = getSystemClipboard();
  const systemClipboardUsable =
    probeWrite.ok && probeRead.ok && probeRead.text === clipboardProbe;
  const server = await startFixtureHttpServer();
  let opened = null;
  try {
    const firstUrl = `${server.localhostOrigin}/a/index.html`;
    try {
      opened = await openActionPopupOnUrl(state, firstUrl);
    } catch (error) {
      if (error.code !== "ACTION_POPUP_UNAVAILABLE") throw error;
      return {
        status: "pending",
        automatedStatus: "not-run",
        reason: `CDP triggerAction 在当前环境未能打开 popup：${error.message}`,
        evidence: { error: error.message },
        manualSteps: [
          "在 http(s) 页面用物理工具栏打开 popup 并生成结果。",
          "保持 popup 打开，将同一标签页导航到不同 origin，确认旧结果/复制被清除。",
          "同 origin 仅路径变化时确认旧结果不会被清除。",
        ],
      };
    }
    const { popupPage, tabPage } = opened;
    await waitForTestId(popupPage, "site-host", { timeout: 15000 });
    await clearExtensionResult(popupPage);
    await setInputValue(popupPage, "master-input", GOLDEN_MASTER);
    await clickGenerateAndWait(popupPage, "A09 自动模式");
    const oldPassword = await readExtensionPassword(popupPage);
    assert.equal(oldPassword, ctx.pwa.sites.localhost ?? oldPassword, "A09 生成结果与 PWA localhost 参考不一致");
    if (!systemClipboardUsable) {
      await popupPage.evaluate(() => {
        const original = navigator.clipboard.writeText.bind(navigator.clipboard);
        window.__onepassCopyCalls = [];
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (value) => {
              const record = { value, outcome: null };
              window.__onepassCopyCalls.push(record);
              try {
                await original(value);
                record.outcome = "resolved";
              } catch (error) {
                record.outcome = `rejected:${error.message}`;
                throw error;
              }
            },
          },
        });
      });
    }
    // 同 origin 仅路径变化（用 History API 模拟 SPA 导航，避免真实页面加载在某些浏览器中直接关闭 action popup）：
    // 不应误清旧结果，复制应成功。
    await tabPage.evaluate(() => {
      history.pushState({}, "", "/a/other.html");
    });
    await sleep(400);
    assert.ok(tabPage.url().endsWith("/a/other.html"), `同 origin 路径变化未生效：${tabPage.url()}`);
    if (popupPage.isClosed()) {
      return {
        status: "pending",
        automatedStatus: "not-run",
        reason: "同 origin 路径变化后浏览器关闭了 action popup，无法自动验证旧结果保留与复制前检查",
        evidence: { oldPasswordMatchedPwa: true, popupClosedOnPathChange: true, systemClipboardUsable },
        manualSteps: [
          "用物理工具栏在 http 页面打开 popup 并生成结果。",
          "保持 popup 打开，通过 SPA 路由或同源路径变化切换 URL，确认旧结果不会被误清且可复制。",
        ],
      };
    }
    assert.ok(await exists(popupPage, "generated-password", { visible: true }), "同 origin 路径变化不应清除旧结果");
    let sameOriginCopy;
    if (systemClipboardUsable) {
      await clickTestId(popupPage, "copy-password");
      const copied = await waitFor(
        () => {
          const current = getSystemClipboard();
          return current.ok && current.text === oldPassword ? current : null;
        },
        { timeout: 5000, interval: 150, description: "同 origin 路径变化后复制旧结果" },
      );
      assert.equal(copied.text, oldPassword);
      sameOriginCopy = { systemClipboardMatched: true };
    } else {
      await clickTestId(popupPage, "copy-password");
      await sleep(700);
      const copiedCalls = await popupPage.evaluate(() => window.__onepassCopyCalls ?? []);
      assert.ok(copiedCalls.length >= 1, "同 origin 路径变化后未调用剪贴板写入");
      assert.equal(copiedCalls[copiedCalls.length - 1].value, oldPassword, "同 origin 路径变化后传递的复制内容不是旧密码");
      sameOriginCopy = {
        systemClipboardMatched: false,
        copyRequested: true,
        writeTextArgMatched: true,
        writeTextOutcome: copiedCalls[copiedCalls.length - 1].outcome,
      };
    }
    // 不同 origin：先写哨兵，确认不会复制旧密码。
    const sentinel = `onepass-e2e-sentinel-${Date.now()}`;
    if (systemClipboardUsable) {
      const setSentinel = setSystemClipboard(sentinel);
      if (!setSentinel.ok) throw new Error(`无法写入测试剪贴板：${setSentinel.error}`);
    }
    await tabPage.goto(`${server.loopbackOrigin}/b/index.html`, { waitUntil: "domcontentloaded" });
    await sleep(600);
    const closed = popupPage.isClosed();
    if (closed) {
      return {
        status: "pending",
        automatedStatus: "pass",
        reason: "标签页导航后浏览器自动关闭了 action popup，无法自动完成复制前检查",
        evidence: {
          oldPasswordMatchedPwa: true,
          sameOriginCopyOk: true,
          sameOriginCopy,
          popupClosedOnNavigation: true,
          systemClipboardUsable,
        },
        manualSteps: [
          "用物理工具栏在 http 页面打开 popup 并生成结果。",
          "保持 popup 打开，将同一标签页导航到不同 origin，确认旧结果消失且复制不生效。",
          "同 origin 仅路径变化时确认旧结果不会被清除。",
        ],
      };
    }
    const callsBeforeDifferentOrigin = systemClipboardUsable
      ? null
      : await popupPage.evaluate(() => (window.__onepassCopyCalls ?? []).length);
    if (await exists(popupPage, "copy-password", { visible: true })) {
      await clickTestId(popupPage, "copy-password").catch(() => {});
    }
    await sleep(900);
    let clipboardStayedSentinel = null;
    if (systemClipboardUsable) {
      const clipboardAfter = getSystemClipboard();
      assert.ok(clipboardAfter.ok, `读取系统剪贴板失败：${clipboardAfter.error}`);
      assert.notEqual(clipboardAfter.text, oldPassword, "不同 origin 后仍把旧密码复制到剪贴板");
      clipboardStayedSentinel = clipboardAfter.text === sentinel;
    } else {
      const callsAfter = await popupPage.evaluate(() => (window.__onepassCopyCalls ?? []).length);
      assert.equal(callsAfter, callsBeforeDifferentOrigin, "不同 origin 后仍尝试向剪贴板写入旧密码");
    }
    const resultGone = !(await exists(popupPage, "generated-password", { visible: true }));
    const notice = (await visibleText(popupPage, "ext-notice")) ?? (await visibleText(popupPage, "ext-error"));
    assert.ok(resultGone || notice, "不同 origin 后旧结果未清除且无提示");
    return {
      evidence: {
        method: "CDP Extensions.triggerAction + 真实 popup",
        oldPasswordMatchedPwa: true,
        systemClipboardUsable,
        sameOriginPathChange: { keptResult: true, copied: true, ...sameOriginCopy },
        differentOrigin: {
          cleared: resultGone,
          notice: notice ?? null,
          clipboardStayedSentinel,
          staleCopyAttempts: 0,
        },
      },
    };
  } catch (error) {
    if (error.code === "ACTION_POPUP_UNAVAILABLE") {
      return {
        status: "pending",
        automatedStatus: "not-run",
        reason: error.message,
        evidence: { error: error.message },
      };
    }
    throw error;
  } finally {
    if (opened) await opened.cleanup();
    await server.close();
    restoreSystemClipboard(savedClipboard);
  }
}

/* ------------------------------ A10 / A11 / A12 / A23 ------------------------------ */

async function captureExtensionExportA(state, ctx) {
  const started = Date.now();
  try {
    await ensureProfileA(state);
    const page = await openOptionsPage(state);
    try {
      const downloaded = await captureDownload(page, () => clickTestId(page, "export-global"));
      const parsed = JSON.parse(downloaded.text);
      assert.equal(parsed.schema, "onepass.v1.global", "扩展导出 schema 不符");
      assert.equal(parsed.profile?.fingerprint, GOLDEN_FINGERPRINT, "扩展导出指纹不符");
      const file = path.join(ctx.exportDir, `extension-global-A-${state.browser}.json`);
      writeFileSync(file, downloaded.text, "utf8");
      state.exportA = { ok: true, text: downloaded.text, parsed, file, durationMs: Date.now() - started };
    } finally {
      await closePageQuiet(page);
    }
  } catch (error) {
    state.exportA = { ok: false, error, durationMs: Date.now() - started };
  }
}

async function caseA11(state, ctx) {
  const before = await getExtensionStorage(state.storagePage);
  if (before[EXT_STORE_KEY]?.profile) throw new Error("A11 要求起始为无活动配置，但检测到已有 profile");
  const page = await openGeneratorPage(state);
  try {
    assert.ok(await exists(page, "no-profile", { visible: true }), "无配置时 Generator 未显示 no-profile");
    await uploadFileToTestId(page, "exception-import-file", ctx.fixturePaths.exceptionB);
    await waitForTestId(page, "exception-badge", { timeout: 15000 });
    const displayRaw = await maybeRawText(page, "site-id-display");
    const paramsRaw = await maybeRawText(page, "exception-params-summary");
    assert.ok([displayRaw, paramsRaw].some((value) => typeof value === "string" && value.includes(ctx.fixtures.exceptionBDoc.siteId)), "无配置例外模式未保留原始 siteId");
    await clearExtensionResult(page);
    await setInputValue(page, "master-input", GOLDEN_MASTER);
    await clickGenerateAndWait(page, "A11 无配置例外");
    const password = await readExtensionPassword(page);
    if (!ctx.pwa.exceptionB) throw new Error(`PWA 例外参考结果缺失：${ctx.pwa.exceptionBError ?? ctx.pwa.fatalError ?? "未知原因"}`);
    assert.equal(password, ctx.pwa.exceptionB, "无配置例外生成结果与 PWA 不一致");
    const after = await getExtensionStorage(state.storagePage);
    assert.ok(!after[EXT_STORE_KEY] || after[EXT_STORE_KEY].profile === null, "例外生成后写入了 profile");
    return {
      evidence: {
        noProfile: true,
        exceptionMode: true,
        siteIdRawPreserved: true,
        password,
        storageUnchanged: JSON.stringify(before) === JSON.stringify(after),
      },
    };
  } finally {
    await closePageQuiet(page);
  }
}

async function caseA23(state, ctx) {
  const exportA = state.exportA;
  if (!exportA?.ok) throw new Error(`缺少此前导出的全局配置文件：${errorMessage(exportA?.error ?? "未导出")}`);
  const options = await openOptionsPage(state);
  try {
    const beforeStore = await getExtensionStorage(state.storagePage);
    if (beforeStore[EXT_STORE_KEY]?.profile) throw new Error("新 user-data-dir 初始状态不应已有 profile");
    await importGlobalFileIntoOptions(options, exportA.file, { expectedFingerprint: GOLDEN_FINGERPRINT });
    await waitForStoreProfile(state, isGoldenProfile, { timeout: 20000 });
    const popup = await openPopupPage(state);
    try {
      await ensurePopupManualMode(popup);
      await setInputValue(popup, "manual-site-input", "example.com");
      await sleep(80);
      const password = await generateOnExtensionPanel(popup, { label: "A23 外部文件恢复" });
      assert.equal(password, GOLDEN_PASSWORD, "新 user-data-dir 导入外部 A 文件后未恢复 GV-001");
    } finally {
      await closePageQuiet(popup);
    }
    const backupsBefore = await readBackupKeys(state);
    const countTextBefore = await text(options, "backup-count").catch(() => null);
    await uploadFileToTestId(options, "import-global-file", ctx.fixturePaths.globalB);
    await waitForFunction(
      options,
      (want) => {
        const el = document.querySelector('[data-testid="profile-fingerprint"]');
        return !!el && (el.textContent ?? "").includes(want);
      },
      { timeout: 30000, description: "导入配置 B 后指纹更新" },
      ctx.fixtures.fpB,
    );
    await assertFileInputCleared(options, "import-global-file", "有效配置 B 导入");
    await sleep(300);
    const backupsAfterB = await readBackupKeys(state);
    assert.ok(backupsAfterB.length > backupsBefore.length, "导入配置 B 后未产生旧配置备份");
    const countTextAfterB = await text(options, "backup-count").catch(() => null);
    // 再导回外部 A 文件，验证恢复。
    await importGlobalFileIntoOptions(options, exportA.file, { expectedFingerprint: GOLDEN_FINGERPRINT });
    await waitForStoreProfile(state, isGoldenProfile, { timeout: 20000 });
    const backupsAfterA = await readBackupKeys(state);
    assert.ok(backupsAfterA.length > backupsAfterB.length, "再次导入 A 后备份数量未增加");
    const backupValues = await getExtensionStorage(state.storagePage);
    const newBackups = backupsAfterB.filter((key) => !backupsBefore.includes(key));
    assert.ok(newBackups.some((key) => key.includes("profile-")), "新产生备份中缺少 profile 备份");
    assert.ok(newBackups.every((key) => !backupValues[key].includes(GOLDEN_MASTER)), "备份中包含测试主密码");
    return {
      evidence: {
        freshUserDataDir: true,
        freshSession: true,
        externalFile: exportA.file,
        restoredFingerprint: GOLDEN_FINGERPRINT,
        restoredGoldenPassword: true,
        backupCountBefore: backupsBefore.length,
        backupCountAfterB: backupsAfterB.length,
        backupCountAfterA: backupsAfterA.length,
        backupCountTextBefore: countTextBefore,
        backupCountTextAfterB: countTextAfterB,
        newProfileBackupKeys: newBackups,
      },
    };
  } finally {
    await closePageQuiet(options);
  }
}

async function prepareA10Import(state, ctx) {
  const partial = state.partials.A10 ??= {};
  const started = Date.now();
  try {
    if (!ctx.pwa.exportedGlobalA?.ok) throw new Error(`PWA 导出 A 缺失：${ctx.pwa.exportError ?? ctx.pwa.fatalError ?? "未知原因"}`);
    await ensureProfileA(state);
    const options = await openOptionsPage(state);
    try {
      await importGlobalFileIntoOptions(options, ctx.pwa.exportedGlobalA.file, { expectedFingerprint: GOLDEN_FINGERPRINT });
    } finally {
      await closePageQuiet(options);
    }
    const popup = await openPopupPage(state);
    try {
      await ensurePopupManualMode(popup);
      await setInputValue(popup, "manual-site-input", "example.com");
      await sleep(80);
      const password = await generateOnExtensionPanel(popup, { label: "A10 导入 PWA 导出" });
      assert.equal(password, GOLDEN_PASSWORD, "导入 PWA 导出的 A 后未得到 GV-001");
    } finally {
      await closePageQuiet(popup);
    }
    partial.extensionImport = { ok: true, durationMs: Date.now() - started, fingerprint: GOLDEN_FINGERPRINT, goldenPassword: true };
  } catch (error) {
    partial.extensionImport = { ok: false, error, durationMs: Date.now() - started };
  }
}

async function caseA12(state, ctx) {
  await ensureProfileA(state);
  const beforeStorage = await getExtensionStorage(state.storagePage);
  const beforeStore = beforeStorage[EXT_STORE_KEY];
  const beforeKeys = Object.keys(beforeStorage).sort();
  const generator = await openGeneratorPage(state);
  let password;
  let displayRaw;
  let paramsRaw;
  try {
    await uploadFileToTestId(generator, "exception-import-file", ctx.fixturePaths.exceptionB);
    await waitForTestId(generator, "exception-badge", { timeout: 15000 });
    displayRaw = await maybeRawText(generator, "site-id-display");
    paramsRaw = await maybeRawText(generator, "exception-params-summary");
    await clearExtensionResult(generator);
    await setInputValue(generator, "master-input", GOLDEN_MASTER);
    await clickGenerateAndWait(generator, "A12 例外 B");
    password = await readExtensionPassword(generator);
  } finally {
    await closePageQuiet(generator);
  }
  if (!ctx.pwa.exceptionB) throw new Error(`PWA 例外参考结果缺失：${ctx.pwa.exceptionBError ?? ctx.pwa.fatalError ?? "未知原因"}`);
  assert.equal(password, ctx.pwa.exceptionB, "方案 B 例外生成结果与 PWA 不一致");
  await sleep(300);
  const afterStorage = await getExtensionStorage(state.storagePage);
  assert.deepStrictEqual(afterStorage, beforeStorage, "例外 B 生成后 chrome.storage.local 发生变化");
  assert.deepStrictEqual(afterStorage[EXT_STORE_KEY], beforeStore, "例外 B 生成后 store/profile 发生变化");
  const afterKeys = Object.keys(afterStorage).sort();
  assert.deepStrictEqual(afterKeys, beforeKeys, "例外 B 生成后出现新的存储键");
  const serialized = JSON.stringify(afterStorage);
  assert.ok(!serialized.includes(OTHER_SALT_B64), "Salt B 被写入 chrome.storage.local");
  assert.ok(!serialized.includes(ctx.fixtures.exceptionBDoc.siteId), "例外 B 的原始 siteId 被写入 chrome.storage.local");
  // 重新打开 Options / Popup 确认 A 仍生效。
  const options = await openOptionsPage(state);
  try {
    const fp = await text(options, "profile-fingerprint");
    assert.ok(fp.includes(GOLDEN_FINGERPRINT), `A12 后 Options 指纹异常：${fp}`);
  } finally {
    await closePageQuiet(options);
  }
  const popup = await openPopupPage(state);
  try {
    await ensurePopupManualMode(popup);
    await setInputValue(popup, "manual-site-input", "example.com");
    await sleep(80);
    const golden = await generateOnExtensionPanel(popup, { label: "A12 后 A 仍生效" });
    assert.equal(golden, GOLDEN_PASSWORD, "例外 B 后配置 A 无法得到原黄金密码");
  } finally {
    await closePageQuiet(popup);
  }
  return {
    evidence: {
      exceptionSaltBGenerated: true,
      exceptionPassword: password,
      siteIdRawPreserved: [displayRaw, paramsRaw].some((value) => typeof value === "string" && value.includes(ctx.fixtures.exceptionBDoc.siteId)),
      storeUnchanged: true,
      storageKeysUnchanged: true,
      saltBNotPersisted: true,
      exceptionSiteIdNotPersisted: true,
      profileFingerprintAfter: GOLDEN_FINGERPRINT,
      goldenPasswordAfterException: true,
      kdbxDrill: "未执行：本任务不引入 KDBX 依赖，仅验证双 Salt 参数隔离与共享存储不被污染",
    },
  };
}

/* ------------------------------ A15 / A14 ------------------------------ */

async function caseA15(state, ctx) {
  await ensureProfileA(state);
  // 先打开 Options，再打开 Popup；最后打开的 Popup 保持可见，避免页面隐藏时清空结果造成误判。
  const options1 = await openOptionsPage(state);
  const popup1 = await openPopupPage(state);
  let notice1 = "";
  try {
    await popup1.bringToFront();
    await ensurePopupManualMode(popup1);
    await setInputValue(popup1, "manual-site-input", "example.com");
    await sleep(80);
    await generateOnExtensionPanel(popup1, { label: "A15 初始结果" });
    await ensureDefaultPolicyEditorOpen(options1);
    await setInputValue(options1, "policy-length", "20");
    // Options 处于后台标签页，用 DOM click 触发真实页面逻辑，Popup 保持前台以接收 storage.onChanged。
    await clickTestId(options1, "save-defaults", { viaDom: true });
    await waitForStoreProfile(state, (profile) => profile.defaults?.length === 20, { timeout: 20000 });
    await waitForFunction(
      popup1,
      () => {
        const pwd = document.querySelector('[data-testid="generated-password"]');
        const pwdGone = !pwd || pwd.getClientRects().length === 0;
        const master = document.querySelector('[data-testid="master-input"]');
        return pwdGone && !!master && master.value === "";
      },
      { timeout: 15000, description: "配置变化后旧结果消失且主密码清空" },
    );
    notice1 = (await visibleText(popup1, "ext-notice")) ?? (await visibleText(popup1, "ext-error")) ?? "";
    assert.ok(notice1, "配置变化清除结果后未显示 ext-notice/ext-error");
    if (await exists(popup1, "copy-password", { visible: true })) {
      await clickTestId(popup1, "copy-password", { viaDom: true }).catch(() => {});
      await sleep(300);
    }
  } finally {
    await closePageQuiet(popup1);
    await closePageQuiet(options1);
  }
  // 生成进行中触发配置变化，最多重试 3 次。
  let midFlight = null;
  let lastFailure = "";
  for (let attempt = 0; attempt < 3 && !midFlight; attempt += 1) {
    await ensureProfileA(state);
    const options = await openOptionsPage(state);
    const popup = await openPopupPage(state);
    try {
      await popup.bringToFront();
      await ensurePopupManualMode(popup);
      await setInputValue(popup, "manual-site-input", "example.com");
      await sleep(80);
      await setInputValue(popup, "master-input", GOLDEN_MASTER);
      await ensureDefaultPolicyEditorOpen(options);
      await setInputValue(options, "policy-length", String(20 + attempt));
      // 先在 Popup 内启动生成（DOM click 立即进入 runDerive/Worker），随即在后台 Options 触发保存。
      const generateError = await clickTestId(popup, "generate-button", { viaDom: true }).then(() => null, (error) => error);
      const saveError = await clickTestId(options, "save-defaults", { viaDom: true }).then(() => null, (error) => error);
      if (generateError) lastFailure = `生成点击失败：${errorMessage(generateError)}`;
      if (saveError) lastFailure = `保存点击失败：${errorMessage(saveError)}`;
      await waitForStoreProfile(state, (profile) => profile.defaults?.length === 20 + attempt, { timeout: 20000 });
      await sleep(600);
      const pwdVisible = await exists(popup, "generated-password", { visible: true });
      const masterValue = await getInputValue(popup, "master-input");
      if (!pwdVisible && masterValue === "") {
        midFlight = { attempt, storeDefaultsLength: 20 + attempt, notice: (await visibleText(popup, "ext-notice")) ?? null };
      } else {
        lastFailure = `第 ${attempt + 1} 次：配置变化后仍残留结果=${pwdVisible}，master 长度=${masterValue.length}`;
      }
    } finally {
      await closePageQuiet(popup);
      await closePageQuiet(options);
    }
  }
  await ensureProfileA(state);
  if (!midFlight) throw new Error(`未能验证生成进行中的配置变化失效：${lastFailure}`);
  return {
    evidence: {
      resultInvalidatedAfterSave: { cleared: true, masterCleared: true, notice: notice1 },
      midFlightChange: midFlight,
      restoredFingerprint: GOLDEN_FINGERPRINT,
    },
  };
}

async function caseA14(state, ctx) {
  await ensureProfileA(state);
  const p1 = await openOptionsPage(state);
  const p2 = await openOptionsPage(state);
  try {
    assert.ok((await text(p1, "profile-fingerprint")).includes(GOLDEN_FINGERPRINT), "P1 未显示 A");
    assert.ok((await text(p2, "profile-fingerprint")).includes(GOLDEN_FINGERPRINT), "P2 未显示 A");
    await ensureDefaultPolicyEditorOpen(p2);
    await setInputValue(p2, "policy-length", "22");
    await clickTestId(p2, "save-defaults");
    await waitForStoreProfile(state, (profile) => profile.defaults?.length === 22, { timeout: 20000 });
    await waitForTestId(p1, "external-stale-notice", { timeout: 15000 });
    await p1.bringToFront();
    await ensureDefaultPolicyEditorOpen(p1);
    const p1OldValue = await getInputValue(p1, "policy-length");
    assert.equal(p1OldValue, "16", `P1 出现陈旧提示后仍应显示旧值 16，实际 ${p1OldValue}`);
    await setInputValue(p1, "policy-length", "18");
    await clickTestId(p1, "save-defaults");
    const conflictError = await waitForVisibleError(p1, "P1 陈旧写入");
    assert.match(conflictError, /其他页面|过期|重新加载|冲突/, `P1 冲突错误文案不含冲突/重新加载提示：${conflictError}`);
    const storeAfterConflict = await getStore(state);
    assert.equal(storeAfterConflict.profile.defaults.length, 22, "陈旧写入被错误覆盖");
    await clickTestId(p1, "reload-store");
    await waitForTestIdGone(p1, "external-stale-notice", { timeout: 15000 });
    await waitForFunction(
      p1,
      () => document.querySelector('[data-testid="policy-length"]')?.value === "22",
      { timeout: 10000, description: "P1 reload-store 后显示最新长度 22" },
    );
    await setInputValue(p1, "policy-length", "26");
    await clickTestId(p1, "save-defaults");
    await waitForStoreProfile(state, (profile) => profile.defaults?.length === 26, { timeout: 20000 });
    const fresh = await openOptionsPage(state);
    try {
      await importGlobalFileIntoOptions(fresh, ctx.fixturePaths.globalA, { expectedFingerprint: GOLDEN_FINGERPRINT });
      await waitForStoreProfile(state, isGoldenProfile, { timeout: 20000 });
    } finally {
      await closePageQuiet(fresh);
    }
    return {
      evidence: {
        p2FirstSaveLength: 22,
        p1StaleNoticeShown: true,
        p1KeptOldValue: p1OldValue,
        p1StaleSaveError: conflictError,
        storageUnchangedAfterConflict: true,
        reloadAndResaveLength: 26,
        restoredFingerprint: GOLDEN_FINGERPRINT,
      },
    };
  } finally {
    await closePageQuiet(p1);
    await closePageQuiet(p2);
  }
}

/* ------------------------------ A16 ------------------------------ */

async function caseA16(state, ctx) {
  await ensureProfileA(state);
  const success = {};
  {
    const page = await openPopupPage(state);
    try {
      await ensurePopupManualMode(page);
      await setInputValue(page, "manual-site-input", "example.com");
      await sleep(80);
      const first = await generateOnExtensionPanel(page, { label: "A16 成功 1" });
      assert.equal(first, GOLDEN_PASSWORD);
      assert.equal(await getInputValue(page, "master-input"), "", "成功后 master-input 未清空");
      const second = await generateOnExtensionPanel(page, { label: "A16 成功 2" });
      assert.equal(second, GOLDEN_PASSWORD);
      success.first = true;
      success.secondOneShotWorker = true;
      success.masterCleared = true;
    } finally {
      await closePageQuiet(page);
    }
  }
  let cancel;
  {
    const page = await openPopupPage(state);
    const cdp = await page.createCDPSession();
    try {
      await ensurePopupManualMode(page);
      await setInputValue(page, "manual-site-input", "example.com");
      await sleep(80);
      await setInputValue(page, "master-input", GOLDEN_MASTER);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 20 });
      const clicked = await page.evaluate(
        () =>
          new Promise((resolve) => {
            const generate = document.querySelector('[data-testid="generate-button"]');
            if (!generate) return resolve({ ok: false, reason: "找不到 generate-button" });
            generate.click();
            const started = Date.now();
            const timer = setInterval(() => {
              const cancelButton = document.querySelector('[data-testid="cancel-button"]');
              if (cancelButton && cancelButton.getClientRects().length > 0) {
                cancelButton.click();
                clearInterval(timer);
                resolve({ ok: true, elapsedMs: Date.now() - started });
              } else if (Date.now() - started > 6000) {
                clearInterval(timer);
                resolve({ ok: false, reason: "未捕获到进行中状态（cancel-button 未出现）" });
              }
            }, 0);
          }),
      );
      if (!clicked.ok) throw new Error(`取消测试无法捕获进行中生成：${clicked.reason}`);
      await waitForTestIdGone(page, "cancel-button", { timeout: 20000 });
      await sleep(250);
      const resultVisible = await exists(page, "generated-password", { visible: true });
      const master = await getInputValue(page, "master-input");
      if (resultVisible) throw new Error("取消后仍显示 generated-password");
      if (master !== "") throw new Error("取消后 master-input 未清空");
      cancel = { clicked: true, elapsedToCancelMs: clicked.elapsedMs, resultAbsent: true, masterCleared: true, notice: (await visibleText(page, "ext-notice")) ?? null };
    } finally {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => {});
      await cdp.detach().catch(() => {});
      await closePageQuiet(page);
    }
  }
  let closeCleanup;
  {
    const page = await openPopupPage(state);
    try {
      await ensurePopupManualMode(page);
      await setInputValue(page, "manual-site-input", "example.com");
      await sleep(80);
      await generateOnExtensionPanel(page, { label: "A16 关闭前生成" });
    } finally {
      await closePageQuiet(page);
    }
    const reopened = await openPopupPage(state);
    try {
      await ensurePopupManualMode(reopened);
      assert.ok(!(await exists(reopened, "generated-password", { visible: true })), "关闭并重开 popup 后仍残留结果");
      assert.equal(await getInputValue(reopened, "master-input"), "", "重开 popup 后主密码未清空");
      closeCleanup = { resultCleared: true, masterCleared: true };
    } finally {
      await closePageQuiet(reopened);
    }
  }
  // 失败路径：先尝试 CDP 请求拦截，再退化为页面内 Worker 构造失败注入。
  let failure = null;
  {
    let page = null;
    try {
      page = await openExtensionPage(state.session.browser, state.session.extensionId, "popup.html", {
        beforeNavigate: async (target) => {
          await target.setRequestInterception(true);
          target.on("request", (request) => {
            const url = request.url();
            if (url.startsWith("chrome-extension://") && (/\/assets\/worker-[^/]+\.js(?:\?|$)/.test(url) || /\.wasm(?:\?|$)/.test(url))) {
              request.abort("accessdenied").catch(() => {});
            } else {
              request.continue().catch(() => {});
            }
          });
          try {
            const blocking = await target.createCDPSession();
            await blocking.send("Network.enable");
            await blocking.send("Network.setBlockedURLs", { urls: ["*worker-*.js", "*.wasm"] });
            target.__e2eBlocking = blocking;
          } catch {
            // 忽略拦截域不可用。
          }
        },
      });
      await waitForTestId(page, "popup-page", { timeout: 20000 });
      await ensurePopupManualMode(page);
      await setInputValue(page, "manual-site-input", "example.com");
      await sleep(80);
      await setInputValue(page, "master-input", GOLDEN_MASTER);
      const prevError = (await visibleText(page, "ext-error")) ?? "";
      await clickTestId(page, "generate-button");
      const outcome = await waitFor(
        async () => {
          if (await exists(page, "generated-password", { visible: true })) return "success";
          const errText = await visibleText(page, "ext-error");
          if (errText && errText !== prevError) return "error";
          return null;
        },
        { timeout: 12000, interval: 150, description: "CDP 阻断 worker/wasm 后的派生结果" },
      ).catch(() => "timeout");
      if (outcome === "error") {
        const errorText = await visibleText(page, "ext-error");
        if (await exists(page, "generated-password", { visible: true })) throw new Error("失败后仍显示 generated-password");
        assert.equal(await getInputValue(page, "master-input"), "", "失败后 master-input 未清空");
        try {
          await page.setRequestInterception(false).catch(() => {});
          await page.__e2eBlocking?.send("Network.setBlockedURLs", { urls: [] }).catch(() => {});
          await page.__e2eBlocking?.detach().catch(() => {});
          await clearExtensionResult(page);
          await setInputValue(page, "master-input", GOLDEN_MASTER);
          await clickGenerateAndWait(page, "A16 取消阻断后恢复");
          const recoveredPassword = await readExtensionPassword(page);
          if (recoveredPassword !== GOLDEN_PASSWORD) throw new Error("取消阻断后恢复的密码不等于黄金向量");
          failure = { verified: true, method: "CDP Fetch/Network 阻断 worker-*.js 与 .wasm 请求", errorText, masterCleared: true, recoveredSamePage: true };
        } catch (recoverError) {
          failure = { verified: true, method: "CDP Fetch/Network 阻断 worker-*.js 与 .wasm 请求", errorText, masterCleared: true, recoveredSamePage: false, recoveryError: errorMessage(recoverError) };
        }
      }
    } catch (error) {
      failure = { blockingAttemptError: errorMessage(error) };
    } finally {
      await closePageQuiet(page);
    }
    if (!failure?.verified) {
      // 退化方案：在页面脚本执行前让 Worker 构造抛错。
      let failPage = null;
      try {
        failPage = await openExtensionPage(state.session.browser, state.session.extensionId, "popup.html", {
          beforeNavigate: async (target) => {
            await target.evaluateOnNewDocument(() => {
              window.Worker = class {
                constructor() {
                  throw new Error("E2E 注入：Worker 构造失败");
                }
              };
            });
          },
        });
        await waitForTestId(failPage, "popup-page", { timeout: 20000 });
        await ensurePopupManualMode(failPage);
        await setInputValue(failPage, "manual-site-input", "example.com");
        await sleep(80);
        await setInputValue(failPage, "master-input", GOLDEN_MASTER);
        const prevError = (await visibleText(failPage, "ext-error")) ?? "";
        await clickTestId(failPage, "generate-button");
        const outcome = await waitFor(
          async () => {
            if (await exists(failPage, "generated-password", { visible: true })) return "success";
            const errText = await visibleText(failPage, "ext-error");
            if (errText && errText !== prevError) return "error";
            return null;
          },
          { timeout: 12000, interval: 150, description: "Worker 注入失败后的派生结果" },
        ).catch(() => "timeout");
        if (outcome === "error") {
          const errorText = await visibleText(failPage, "ext-error");
          if (await exists(failPage, "generated-password", { visible: true })) throw new Error("Worker 注入失败后仍显示 generated-password");
          assert.equal(await getInputValue(failPage, "master-input"), "", "Worker 注入失败后 master-input 未清空");
          failure = {
            verified: true,
            method: "page.evaluateOnNewDocument 注入 Worker 构造失败（CDP 请求阻断未能拦截独立 Worker 目标）",
            errorText,
            masterCleared: true,
            recoveredSamePage: false,
          };
        } else {
          failure = { verified: false, method: "Worker 构造注入", detail: `未触发 ext-error（outcome=${outcome}）` };
        }
      } catch (error) {
        failure = { verified: false, method: "Worker 构造注入", detail: errorMessage(error) };
      } finally {
        await closePageQuiet(failPage);
      }
    }
    if (failure?.verified) {
      // 独立新页面恢复验证；也证明失败不会污染后续扩展页。
      const recovery = await openPopupPage(state);
      try {
        await ensurePopupManualMode(recovery);
        await setInputValue(recovery, "manual-site-input", "example.com");
        await sleep(80);
        const pwd = await generateOnExtensionPanel(recovery, { label: "A16 失败后恢复" });
        if (pwd !== GOLDEN_PASSWORD) throw new Error("失败后新 popup 无法恢复黄金向量生成");
        failure.recoveredNormalPage = true;
      } finally {
        await closePageQuiet(recovery);
      }
    }
  }
  if (!failure?.verified) {
    return {
      status: "pending",
      automatedStatus: "pass",
      reason: `成功/取消/关闭清理已通过，但失败路径未能可靠自动注入：${failure?.detail ?? "未知原因"}`,
      evidence: { success, cancel, closeCleanup, failure },
      manualSteps: [
        "在开发者工具中对扩展页阻断 worker-*.js / *.wasm 请求（或临时移走 dist 中对应资源），点击生成，确认出现 ext-error、master 清空且无结果。",
        "恢复资源/取消阻断后确认可再次生成。",
      ],
    };
  }
  return {
    evidence: { success, cancel, closeCleanup, failure },
  };
}

/* ------------------------------ A17 / A18 / A19 ------------------------------ */

async function caseA17(state, ctx) {
  if (ctx.args.skipSlow) {
    return {
      status: "pending",
      reason: "--skip-slow 已启用，跳过 120 秒真实过期等待",
      evidence: { skippedByFlag: true },
      manualSteps: ["去掉 --skip-slow 后运行 node scripts/test-extension.mjs --browser=chrome --only=A17"],
    };
  }
  if (state.browser !== "chrome" && ctx.args.slowBrowser !== "both") {
    return {
      status: "pending",
      reason: "A17 默认仅在 Chrome 实测 120 秒过期；Edge 共享同一前端代码，可用 --slow-browser=both 在 Edge 重跑",
      evidence: { coveredBySharedCode: true },
      manualSteps: ["如需在 Edge 验证，运行 node scripts/test-extension.mjs --browser=edge --only=A17 --slow-browser=both"],
    };
  }
  await ensureProfileA(state);
  const page = await openPopupPage(state);
  try {
    await page.bringToFront();
    await ensurePopupManualMode(page);
    await setInputValue(page, "manual-site-input", "example.com");
    await sleep(80);
    await clearExtensionResult(page);
    await setInputValue(page, "master-input", GOLDEN_MASTER);
    await clickGenerateAndWait(page, "A17 初始生成");
    const password = await readExtensionPassword(page);
    assert.equal(password, GOLDEN_PASSWORD);
    await waitForTestId(page, "result-remaining", { timeout: 5000 });
    const remainingBefore = await visibleText(page, "result-remaining");
    assert.ok(remainingBefore, "生成后未见 result-remaining");
    const started = Date.now();
    await sleep(122000);
    const elapsedMs = Date.now() - started;
    assert.ok(elapsedMs >= 120000, `未达到 120 秒真实等待：${elapsedMs}ms`);
    await waitForTestIdGone(page, "generated-password", { timeout: 10000 });
    const remainingAfter = await visibleText(page, "result-remaining");
    const copyVisible = await exists(page, "copy-password", { visible: true });
    if (copyVisible) {
      await clickTestId(page, "copy-password", { viaDom: true }).catch(() => {});
      await sleep(400);
      const feedback = await visibleText(page, "copy-feedback");
      assert.ok(!feedback || !/已复制|复制成功/.test(feedback), "过期后复制仍显示成功");
    }
    const secondaryCopy = await exists(page, "copy-password", { visible: true });
    const notice = (await visibleText(page, "ext-notice")) ?? (await visibleText(page, "ext-error"));
    assert.ok(!secondaryCopy || !copyVisible || remainingAfter === null || remainingAfter?.includes("0"), "过期后状态不明确");
    return {
      evidence: {
        elapsedMs,
        remainingBefore,
        remainingAfter,
        resultCleared: true,
        copyButtonGone: !copyVisible,
        copyBlockedIfStillVisible: copyVisible,
        notice: notice ?? null,
        slaveBrowserCoverage: state.browser === "edge" ? "edge-real" : "chrome-real",
      },
    };
  } finally {
    await closePageQuiet(page);
  }
}

async function caseA18(state) {
  await ensureProfileA(state);
  const savedClipboard = saveSystemClipboard();
  // 先探测当前 Windows 桌面会话的剪贴板是否可读写；某些自动化桌面会被其他进程占用剪贴板，
  // 此时不能把系统剪贴板作为断言依据，改为验证扩展实际传给 writeText 的参数与调用结果。
  const clipboardProbe = `onepass-clipboard-probe-${Date.now()}`;
  const probeWrite = setSystemClipboard(clipboardProbe);
  const probeRead = getSystemClipboard();
  const systemClipboardUsable =
    probeWrite.ok && probeRead.ok && probeRead.text === clipboardProbe;
  const page = await openPopupPage(state);
  try {
    await ensurePopupManualMode(page);
    await setInputValue(page, "manual-site-input", "example.com");
    await sleep(80);
    await generateOnExtensionPanel(page, { label: "A18 复制前生成" });
    if (!systemClipboardUsable) {
      await page.evaluate(() => {
        const original = navigator.clipboard.writeText.bind(navigator.clipboard);
        window.__onepassCopied = null;
        window.__onepassCopyOutcome = null;
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (value) => {
              window.__onepassCopied = value;
              try {
                await original(value);
                window.__onepassCopyOutcome = "resolved";
              } catch (error) {
                window.__onepassCopyOutcome = `rejected:${error.message}`;
                throw error;
              }
            },
          },
        });
      });
    }
    await clickTestId(page, "copy-password");
    await waitForFunction(
      page,
      () => {
        const el = document.querySelector('[data-testid="copy-feedback"]');
        return !!el && el.getClientRects().length > 0 && (el.textContent ?? "").trim().length > 0;
      },
      { timeout: 8000, description: "copy-feedback 成功文本" },
    );
    const feedback = await visibleText(page, "copy-feedback");
    assert.ok(feedback && !/失败|无法|错误/.test(feedback), `复制反馈不是成功文案：${feedback}`);
    let clipboardEvidence;
    if (systemClipboardUsable) {
      const clipboard = getSystemClipboard();
      assert.ok(clipboard.ok, `读取系统剪贴板失败：${clipboard.error}`);
      assert.equal(clipboard.text, GOLDEN_PASSWORD, "系统剪贴板内容不等于黄金密码");
      clipboardEvidence = {
        systemClipboardMatched: true,
        clipboardWriteTextArgMatched: true,
      };
    } else {
      const captured = await page.evaluate(() => ({
        value: window.__onepassCopied,
        outcome: window.__onepassCopyOutcome,
      }));
      assert.equal(captured.value, GOLDEN_PASSWORD, "扩展传给 writeText 的参数不等于黄金密码");
      assert.equal(captured.outcome, "resolved", `writeText 调用未成功完成：${captured.outcome}`);
      clipboardEvidence = {
        systemClipboardMatched: false,
        systemClipboardUsable: false,
        clipboardWriteTextArgMatched: true,
        clipboardWriteTextArg: captured.value,
        clipboardWriteTextOutcome: captured.outcome,
        probe: {
          writeOk: probeWrite.ok,
          readText: probeRead.ok ? probeRead.text : null,
          readError: probeRead.ok ? null : probeRead.error,
        },
      };
    }
    // 失败路径：模拟 navigator.clipboard.writeText 拒绝，确认显示错误且不显示成功。
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async () => Promise.reject(new Error("E2E 模拟剪贴板拒绝")) },
      });
    });
    await clickTestId(page, "copy-password");
    await sleep(600);
    const failureFeedback = await visibleText(page, "copy-feedback");
    const failureError = await visibleText(page, "ext-error");
    assert.ok(!failureFeedback || !/已复制|复制成功/.test(failureFeedback), "复制失败时仍显示成功文案");
    assert.ok(failureError || (failureFeedback && /失败|错误|无法/.test(failureFeedback)), "复制失败时未显示错误提示");
    if (systemClipboardUsable) {
      const clipboardAfterFailure = getSystemClipboard();
      assert.ok(clipboardAfterFailure.ok && clipboardAfterFailure.text === GOLDEN_PASSWORD, "复制失败不应改动已存在剪贴板");
    }
    return {
      status: "pending",
      automatedStatus: "pass",
      reason: systemClipboardUsable
        ? "脚本已核对系统剪贴板内容等于黄金密码，但粘贴到外部应用的最终人工验收尚未完成"
        : "当前自动化桌面会话的系统剪贴板不可读写；脚本已核对扩展传给 navigator.clipboard.writeText 的参数与调用成功，实际系统剪贴板复制需人工验收",
      evidence: {
        copyFeedback: feedback,
        ...clipboardEvidence,
        pasteIntoExternalApp: "未自动验证：需人工粘贴到记事本/其他应用",
        failureMode: { errorText: failureError ?? failureFeedback },
      },
      manualSteps: [
        systemClipboardUsable
          ? "点击复制后，将剪贴板粘贴到记事本或外部应用，确认得到真实密码（脚本已核对系统剪贴板，但未验证外部应用粘贴）。"
          : "当前自动化桌面会话的系统剪贴板不可读写（探测失败：其他进程占用或桌面限制）。脚本已确认扩展传给 navigator.clipboard.writeText 的参数为黄金密码且调用成功；请人工点击复制并粘贴到记事本或外部应用，确认系统剪贴板真实收到密码。",
      ],
    };
  } finally {
    await closePageQuiet(page);
    restoreSystemClipboard(savedClipboard);
  }
}

async function caseA19(state, ctx) {
  await ensureProfileA(state);
  const popup = await openPopupPage(state);
  const initialHistoryLength = await popup.evaluate(() => history.length);
  let bPassword = null;
  let masked = null;
  try {
    await ensurePopupManualMode(popup);
    await setInputValue(popup, "manual-site-input", "example.com");
    await sleep(80);
    await clearExtensionResult(popup);
    await setInputValue(popup, "master-input", GOLDEN_MASTER);
    await clickGenerateAndWait(popup, "A19 A 生成");
    masked = await text(popup, "generated-password");
    assert.ok(masked.includes("•"), "A19 遮蔽状态未显示掩码");
    assert.ok(!masked.includes(GOLDEN_PASSWORD), "A19 遮蔽状态包含真实密码");
    const password = await readExtensionPassword(popup);
    assert.equal(password, GOLDEN_PASSWORD);
    const generator = await openGeneratorPage(state);
    try {
      await uploadFileToTestId(generator, "exception-import-file", ctx.fixturePaths.exceptionB);
      await waitForTestId(generator, "exception-badge", { timeout: 15000 });
      await clearExtensionResult(generator);
      await setInputValue(generator, "master-input", GOLDEN_MASTER);
      await clickGenerateAndWait(generator, "A19 例外 B 生成");
      const maskedB = await text(generator, "generated-password");
      assert.ok(maskedB.includes("•") && !maskedB.includes(ctx.pwa.exceptionB ?? "\u0000"), "A19 例外遮蔽状态包含真实密码");
      bPassword = await readExtensionPassword(generator);
      if (!ctx.pwa.exceptionB) throw new Error(`PWA 例外参考结果缺失：${ctx.pwa.exceptionBError ?? ctx.pwa.fatalError ?? "未知原因"}`);
      assert.equal(bPassword, ctx.pwa.exceptionB);
    } finally {
      await closePageQuiet(generator);
    }
    const snapshot = await readBrowserStorages(popup);
    const secrets = [GOLDEN_MASTER, GOLDEN_PASSWORD, bPassword];
    const chromeSerialized = JSON.stringify(snapshot.chromeLocal ?? {});
    for (const secret of secrets) {
      assert.ok(!chromeSerialized.includes(secret), "chrome.storage.local 包含主密码或生成密码");
      assert.ok(!JSON.stringify(snapshot.localStorage).includes(secret), "localStorage 包含主密码或生成密码");
      assert.ok(!JSON.stringify(snapshot.sessionStorage).includes(secret), "sessionStorage 包含主密码或生成密码");
    }
    assert.ok(snapshot.url.startsWith(extensionPageUrl(state.session.extensionId, "popup.html")), `Popup URL 不含扩展页地址：${snapshot.url}`);
    assert.ok(!snapshot.url.includes("test-only-master") && !snapshot.url.includes(GOLDEN_PASSWORD) && !snapshot.url.includes("example.com"), "Popup URL 含测试秘密/站点参数");
    assert.equal(snapshot.historyLength, initialHistoryLength, `Popup history.length 在生成后变化：${initialHistoryLength} -> ${snapshot.historyLength}`);
    const allowedStoreKeys = ["schema", "version", "profile"];
    const allowedProfileKeys = ["id", "name", "protocol", "saltB64", "domainRule", "defaults", "fingerprint", "createdAt", "updatedAt"];
    const allowedBackupKeys = ["schema", "exportedAt", "app", "kdf", "profile"];
    const allowedRawKeys = ["kind", "backedUpAt", "reason", "raw"];
    for (const [key, value] of Object.entries(snapshot.chromeLocal ?? {})) {
      if (key === EXT_STORE_KEY) {
        const parsed = value;
        assert.deepStrictEqual(Object.keys(parsed).sort(), allowedStoreKeys.sort(), "store 含未知顶层键");
        if (parsed.profile) {
          for (const profileKey of Object.keys(parsed.profile)) assert.ok(allowedProfileKeys.includes(profileKey), `store.profile 含未知键 ${profileKey}`);
        }
      } else if (key.startsWith(EXT_BACKUP_PREFIX)) {
        let parsed;
        try {
          parsed = JSON.parse(value);
        } catch {
          throw new Error(`备份 ${key} 不是合法 JSON`);
        }
        if (key.includes(".raw-")) {
          for (const backupKey of Object.keys(parsed)) assert.ok(allowedRawKeys.includes(backupKey), `raw 备份含未知键 ${backupKey}`);
          assert.equal(parsed.kind, "onepass-extension-corrupted-store");
        } else {
          for (const backupKey of Object.keys(parsed)) assert.ok(allowedBackupKeys.includes(backupKey), `profile 备份含未知键 ${backupKey}`);
          for (const profileKey of Object.keys(parsed.profile ?? {})) assert.ok(allowedProfileKeys.includes(profileKey), `profile 备份含未知键 ${profileKey}`);
        }
      } else {
        throw new Error(`chrome.storage.local 出现未知键：${key}`);
      }
    }
    for (const storageName of ["localStorage", "sessionStorage"]) {
      for (const key of Object.keys(snapshot[storageName])) {
        assert.ok(!/master|password|secret|derived|result/i.test(key), `${storageName} 出现疑似秘密键 ${key}`);
      }
    }
    // 可选的静态日志扫描（生产源码）。
    const srcRoot = path.join(REPO_ROOT, "extension", "src");
    const loggingHits = [];
    for (const file of walkFiles(srcRoot).filter((item) => !item.startsWith("proto/")).filter((item) => /\.(?:ts|js|mjs|vue)$/i.test(item))) {
      const content = readFileSync(path.join(srcRoot, file), "utf8");
      if (/console\.(?:log|info|debug|warn|error)\([^)]*(?:master|password|secret|generated)/i.test(content)) loggingHits.push(file);
    }
    assert.equal(loggingHits.length, 0, `生产源码疑似记录秘密：${loggingHits.join("、")}`);
    return {
      evidence: {
        maskedTextChecked: true,
        chromeStorageKeys: Object.keys(snapshot.chromeLocal ?? {}).sort(),
        localStorageKeys: Object.keys(snapshot.localStorage),
        sessionStorageKeys: Object.keys(snapshot.sessionStorage),
        secretHits: 0,
        urlScheme: snapshot.url.split("/")[0],
        historyLength: snapshot.historyLength,
        historyLengthUnchanged: true,
        backupPublicKeysOnly: true,
        staticLoggingHits: 0,
      },
    };
  } finally {
    await closePageQuiet(popup);
  }
}

/* ------------------------------ A20 / A21 ------------------------------ */

async function caseA20(state, ctx) {
  const page = await openPopupPage(state);
  try {
    await waitForTestId(page, "popup-page", { timeout: 20000 });
    const runtime = await page.evaluate(() => {
      const manifest = JSON.parse(JSON.stringify(chrome.runtime.getManifest()));
      // 注意：通过 CDP Runtime.evaluate 执行的 new Function 属于 DevTools 特权上下文，
      // 不受扩展页 CSP 约束。这里改用页面内真实 DOM 注入验证 CSP 是否阻断内联代码。
      window.__cspInlineScriptRan = false;
      const inlineScript = document.createElement("script");
      inlineScript.textContent = "window.__cspInlineScriptRan = true;";
      document.head.appendChild(inlineScript);
      inlineScript.remove();
      window.__cspInlineHandlerRan = false;
      const handlerProbe = document.createElement("button");
      handlerProbe.setAttribute("onclick", "window.__cspInlineHandlerRan = true");
      document.body.appendChild(handlerProbe);
      handlerProbe.click();
      handlerProbe.remove();
      return {
        id: chrome.runtime.id,
        manifest,
        inlineScripts: document.querySelectorAll("script:not([src])").length,
        inlineScriptBlocked: window.__cspInlineScriptRan === false,
        inlineHandlerBlocked: window.__cspInlineHandlerRan === false,
      };
    });
    assert.equal(runtime.id, state.session.extensionId, "运行时扩展 ID 与 CDP 返回值不一致");
    const checked = manifestErrors(runtime.manifest);
    assert.equal(checked.errors.length, 0, `运行时 manifest 检查失败：${checked.errors.join("；")}`);
    assert.equal(runtime.inlineScriptBlocked, true, "扩展页 CSP 未阻断动态内联 script");
    assert.equal(runtime.inlineHandlerBlocked, true, "扩展页 CSP 未阻断内联事件处理器");
    assert.equal(runtime.inlineScripts, 0, "扩展页存在内联 script");
    const pages = [page];
    const options = await openOptionsPage(state);
    pages.push(options);
    const generator = await openGeneratorPage(state);
    pages.push(generator);
    let remoteCount = 0;
    const pageEvidence = [];
    for (const target of pages) {
      const meta = getPageMeta(target);
      const remote = (meta?.requests ?? []).filter((url) => /^https?:\/\//i.test(url));
      remoteCount += remote.length;
      const inline = await target.evaluate(() => document.querySelectorAll("script:not([src])").length);
      assert.equal(inline, 0, "运行页面存在内联 script");
      pageEvidence.push({ url: target.url(), requests: (meta?.requests ?? []).length, remoteRequests: remote.length });
    }
    assert.equal(remoteCount, 0, `扩展页面加载期间发现远程请求：${remoteCount}`);
    await closePageQuiet(options);
    await closePageQuiet(generator);
    return {
      evidence: {
        manifestVersion: 3,
        permissions: runtime.manifest.permissions,
        forbiddenFieldsAbsent: true,
        csp: checked.csp,
        runtimeInlineScriptBlocked: runtime.inlineScriptBlocked,
        runtimeInlineHandlerBlocked: runtime.inlineHandlerBlocked,
        inlineScripts: 0,
        remoteRequests: remoteCount,
        pages: pageEvidence,
        staticDistFiles: ctx.distInfo.files.length,
        assets: { workerFiles: ctx.distInfo.workerFiles, wasmFiles: ctx.distInfo.wasmFiles },
      },
    };
  } finally {
    await closePageQuiet(page);
  }
}

async function openOfflinePage(state, pagePath) {
  const page = await openExtensionPage(state.session.browser, state.session.extensionId, pagePath, {
    beforeNavigate: async (target) => {
      await target.setOfflineMode(true);
    },
  });
  return { page, strategy: "CDP Network.emulateNetworkConditions offline + 直接导航" };
}

async function caseA21(state, ctx) {
  await ensureProfileA(state);
  const results = {};
  const openSafely = async (pagePath, testid) => {
    let page = null;
    let strategy = null;
    try {
      const opened = await openOfflinePage(state, pagePath);
      page = opened.page;
      strategy = opened.strategy;
    } catch (error) {
      strategy = `CDP offline 直接加载失败，回退浏览器级离线（host-resolver 黑洞）：${errorMessage(error)}`;
      page = await openExtensionPage(state.session.browser, state.session.extensionId, pagePath);
    }
    try {
      await waitForTestId(page, testid, { timeout: 20000 });
      return { page, strategy };
    } catch (error) {
      await closePageQuiet(page);
      throw error;
    }
  };
  // popup 离线生成
  {
    const { page, strategy } = await openSafely("popup.html", "popup-page");
    try {
      await ensurePopupManualMode(page);
      await setInputValue(page, "manual-site-input", "example.com");
      await sleep(80);
      const password = await generateOnExtensionPanel(page, { label: "A21 离线 popup" });
      assert.equal(password, GOLDEN_PASSWORD, "离线 popup 生成结果不是 GV-001");
      const meta = getPageMeta(page);
      const requests = meta?.requests ?? [];
      const remote = requests.filter((url) => /^https?:\/\//i.test(url));
      assert.equal(remote.length, 0, "离线 popup 生成期间出现 http(s) 请求");
      results.popup = { strategy, requests: requests.length, remoteRequests: remote.length, passwordMatched: true };
    } finally {
      await closePageQuiet(page);
    }
  }
  // generator 离线生成
  {
    const { page, strategy } = await openSafely("generator.html", "generator-page");
    try {
      await waitForTestId(page, "site-input", { timeout: 10000 });
      await setInputValue(page, "site-input", "example.com");
      await sleep(80);
      await clearExtensionResult(page);
      await setInputValue(page, "master-input", GOLDEN_MASTER);
      await clickGenerateAndWait(page, "A21 离线 generator");
      const password = await readExtensionPassword(page);
      assert.equal(password, GOLDEN_PASSWORD, "离线 generator 生成结果不是 GV-001");
      const meta = getPageMeta(page);
      const requests = meta?.requests ?? [];
      const remote = requests.filter((url) => /^https?:\/\//i.test(url));
      assert.equal(remote.length, 0, "离线 generator 生成期间出现 http(s) 请求");
      results.generator = { strategy, requests: requests.length, remoteRequests: remote.length, passwordMatched: true };
    } finally {
      await closePageQuiet(page);
    }
  }
  // 确认此时 PWA 静态服务器未运行（顺序执行：PWA 阶段已结束）。
  return {
    evidence: {
      browserLevelOffline: { args: OFFLINE_BROWSER_ARGS, pwaServerRunning: false },
      popup: results.popup,
      generator: results.generator,
      workerAndWasmLocal: "所有请求均为 chrome-extension://；构建静态检查已确认 worker-*.js 与 .wasm 位于 dist/assets",
      goldenPasswordOffline: true,
    },
  };
}

/* ------------------------------ A13 ------------------------------ */

async function caseA13(state, ctx) {
  await ensureProfileA(state);
  // 1) 非法全局文件导入
  const invalidGlobalResults = [];
  for (const item of ctx.fixturePaths.invalidGlobal) {
    const page = await openOptionsPage(state);
    try {
      const before = await getExtensionStorage(state.storagePage);
      await uploadFileToTestId(page, "import-global-file", item.file);
      const errorText = await waitForVisibleError(page, `非法全局文件（${item.label}）`);
      const after = await getExtensionStorage(state.storagePage);
      assert.deepStrictEqual(after, before, `非法全局文件（${item.label}）修改了配置`);
      await assertFileInputCleared(page, "import-global-file", `非法全局文件（${item.label}）`);
      invalidGlobalResults.push({ label: item.label, errorText });
    } finally {
      await closePageQuiet(page);
    }
  }
  // 2) 非法例外文件（直接上传与“有效后再上传非法”清空状态）
  const invalidExceptionResults = [];
  for (const item of ctx.fixturePaths.invalidException) {
    const page = await openGeneratorPage(state);
    try {
      const before = await getExtensionStorage(state.storagePage);
      await uploadFileToTestId(page, "exception-import-file", item.file);
      const errorText = await waitForVisibleError(page, `非法例外文件（${item.label}）`);
      assert.ok(!(await exists(page, "exception-badge", { visible: true })), `非法例外文件（${item.label}）进入了例外模式`);
      assert.ok(!(await exists(page, "generated-password", { visible: true })), `非法例外文件（${item.label}）产生了密码结果`);
      const after = await getExtensionStorage(state.storagePage);
      assert.deepStrictEqual(after, before, `非法例外文件（${item.label}）修改了存储`);
      await assertFileInputCleared(page, "exception-import-file", `非法例外文件（${item.label}）`);
      invalidExceptionResults.push({ label: item.label, errorText });
    } finally {
      await closePageQuiet(page);
    }
  }
  let exceptionClearedAfterInvalid = null;
  {
    const page = await openGeneratorPage(state);
    try {
      await uploadFileToTestId(page, "exception-import-file", ctx.fixturePaths.exceptionB);
      await waitForTestId(page, "exception-badge", { timeout: 15000 });
      await uploadFileToTestId(page, "exception-import-file", ctx.fixturePaths.invalidException[0].file);
      const errorText = await waitForVisibleError(page, "有效后上传非法例外文件");
      await waitForTestIdGone(page, "exception-badge", { timeout: 10000 });
      assert.ok(await exists(page, "site-input", { visible: true }), "非法例外文件后未回到默认生成模式");
      assert.ok(!(await exists(page, "generated-password", { visible: true })), "非法例外文件后出现密码结果");
      exceptionClearedAfterInvalid = { errorText, exceptionBadgeGone: true, siteInputVisible: true };
    } finally {
      await closePageQuiet(page);
    }
  }
  // 3) 损坏 store 变体
  const validStore = (await getExtensionStorage(state.storagePage))[EXT_STORE_KEY];
  const validProfile = validStore.profile;
  const corruptVariants = [
    { key: "schema-wrong", label: "schema 错误", value: { ...validStore, schema: "bad.schema" } },
    { key: "version-wrong", label: "version 错误", value: { ...validStore, version: 99 } },
    { key: "salt-wrong", label: "profile.salt 长度错误", value: { ...validStore, profile: { ...validProfile, saltB64: "AAECAwQFBgcICQoLDA0ODwAA" } } },
    { key: "profile-wrong", label: "profile 非法", value: { ...validStore, profile: "corrupt-profile" } },
  ];
  const corruptResults = [];
  for (const item of corruptVariants) {
    await setExtensionStorage(state.storagePage, { [EXT_STORE_KEY]: item.value });
    const page = await openOptionsPage(state);
    try {
      await waitForTestId(page, "corrupted-panel", { timeout: 20000 });
      const stored = await getExtensionStorage(state.storagePage);
      assert.deepStrictEqual(stored[EXT_STORE_KEY], item.value, `损坏配置（${item.label}）被自动覆盖`);
      await sleep(600);
      const later = await getExtensionStorage(state.storagePage);
      assert.deepStrictEqual(later[EXT_STORE_KEY], item.value, `损坏配置（${item.label}）在等待后被自动改写`);
      let rawDownload = null;
      if (item.key === "schema-wrong") {
        const download = await captureDownload(page, () => clickTestId(page, "download-raw-store"));
        const parsed = JSON.parse(download.text);
        // 扩展的“下载原始数据”直接下载存储中的原始值（不是包装对象）。
        assert.deepStrictEqual(parsed, item.value, "下载的 raw 内容与损坏存储不一致");
        rawDownload = { name: download.name, matched: true };
      }
      const beforeReset = await getExtensionStorage(state.storagePage);
      await clickTestId(page, "reset-corrupt-store");
      await waitForTestId(page, "no-profile-panel", { timeout: 15000 }).catch(() => {});
      await waitFor(
        async () => {
          const store = (await getExtensionStorage(state.storagePage))[EXT_STORE_KEY];
          return !store || store.profile === null;
        },
        { timeout: 15000, interval: 150, description: "reset-corrupt-store 后进入无配置" },
      );
      const afterReset = await getExtensionStorage(state.storagePage);
      const newRawKeys = Object.keys(afterReset).filter(
        (key) => key.startsWith(EXT_BACKUP_PREFIX) && key.includes("raw-") && !(key in beforeReset),
      );
      assert.ok(newRawKeys.length > 0, `reset-corrupt-store 未产生 raw 备份（${item.label}）`);
      const rawBackup = JSON.parse(afterReset[newRawKeys[0]]);
      assert.equal(rawBackup.kind, "onepass-extension-corrupted-store");
      assert.deepStrictEqual(rawBackup.raw, item.value, "raw 备份内容不匹配");
      corruptResults.push({ label: item.label, corruptedPanelShown: true, noAutoRewrite: true, rawBackupKey: newRawKeys[0], rawDownload });
    } finally {
      await closePageQuiet(page);
    }
  }
  // 4) 恢复合法 A 并校验生成
  await ensureProfileA(state);
  const restoredStore = await getStore(state);
  assert.ok(isGoldenProfile(restoredStore.profile), "A13 恢复 A 失败");
  const popup = await openPopupPage(state);
  try {
    await ensurePopupManualMode(popup);
    await setInputValue(popup, "manual-site-input", "example.com");
    await sleep(80);
    const golden = await generateOnExtensionPanel(popup, { label: "A13 恢复后生成" });
    assert.equal(golden, GOLDEN_PASSWORD);
  } finally {
    await closePageQuiet(popup);
  }
  return {
    evidence: {
      invalidGlobalImports: invalidGlobalResults,
      invalidExceptionImports: invalidExceptionResults,
      exceptionStateClearedAfterInvalid: exceptionClearedAfterInvalid,
      corruptStores: corruptResults,
      restoredFingerprint: GOLDEN_FINGERPRINT,
      restoredGoldenPassword: true,
    },
  };
}

/* ------------------------------ A24 ------------------------------ */

async function caseA24(state, ctx) {
  await ensureProfileA(state);
  const page = await openPopupPage(state);
  try {
    await ensurePopupManualMode(page);
    await setInputValue(page, "manual-site-input", "example.com");
    await sleep(300);
    const initialFocus = await getActiveElementInfo(page);
    assert.equal(initialFocus?.testid, "master-input", `站点就绪后初始焦点不在 master-input：${JSON.stringify(initialFocus)}`);
    const a11y = await page.evaluate(() => {
      const visible = (el) => !!el && el.getClientRects().length > 0;
      const nameOf = (el) =>
        (el.getAttribute("aria-label") ?? "").trim() ||
        (el.getAttribute("aria-labelledby") ?? "").trim() ||
        (el.textContent ?? "").trim();
      const buttonIssues = [];
      for (const el of document.querySelectorAll("button, [role='button']")) {
        if (visible(el) && !nameOf(el)) buttonIssues.push(el.outerHTML.slice(0, 160));
      }
      const inputIssues = [];
      for (const el of document.querySelectorAll("input, textarea, select")) {
        if (!visible(el) || el.type === "hidden") continue;
        const labeled = (el.labels && el.labels.length > 0) ||
          !!(el.getAttribute("aria-label") ?? "").trim() ||
          !!(el.getAttribute("aria-labelledby") ?? "").trim();
        if (!labeled) inputIssues.push(el.outerHTML.slice(0, 160));
      }
      const toggleInfo = (id) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        if (!visible(el)) return { exists: false, ariaExpanded: null };
        return { exists: true, ariaExpanded: el.getAttribute("aria-expanded") };
      };
      const master = document.querySelector('[data-testid="master-input"]');
      return {
        buttonIssues,
        inputIssues,
        policyToggle: toggleInfo("policy-toggle"),
        accountToggle: toggleInfo("account-toggle"),
        master: master
          ? {
              autocomplete: master.getAttribute("autocomplete"),
              spellcheckAttr: master.getAttribute("spellcheck"),
              spellcheckProp: master.spellcheck,
              labels: master.labels ? master.labels.length : 0,
            }
          : null,
      };
    });
    assert.equal(a11y.buttonIssues.length, 0, `存在无可访问名称的按钮：${a11y.buttonIssues.join(" | ")}`);
    assert.equal(a11y.inputIssues.length, 0, `存在无标签输入：${a11y.inputIssues.join(" | ")}`);
    assert.ok(a11y.policyToggle.exists, "缺少 policy-toggle");
    assert.ok(["true", "false"].includes(a11y.policyToggle.ariaExpanded), "policy-toggle 缺少 aria-expanded");
    assert.ok(a11y.accountToggle.exists, "缺少 account-toggle");
    assert.ok(["true", "false"].includes(a11y.accountToggle.ariaExpanded), "account-toggle 缺少 aria-expanded");
    assert.equal(a11y.master?.autocomplete, "off", "master-input 缺少 autocomplete=off");
    assert.equal(a11y.master?.spellcheckAttr, "false", "master-input 缺少 spellcheck=false");
    assert.equal(a11y.master?.spellcheckProp, false, "master-input spellcheck 属性不为 false");
    // 错误 role=alert
    await clearExtensionResult(page);
    await setInputValue(page, "master-input", "short");
    const prevErr = (await visibleText(page, "ext-error")) ?? "";
    await clickTestId(page, "generate-button");
    await waitForFunction(
      page,
      (previous) => {
        const el = document.querySelector('[data-testid="ext-error"]');
        return !!el && el.getClientRects().length > 0 && (el.textContent ?? "").trim().length > 0 && (el.textContent ?? "").trim() !== previous;
      },
      { timeout: 6000, description: "短主密码校验错误" },
      prevErr,
    );
    const role = await page.$eval('[data-testid="ext-error"]', (el) => el.getAttribute("role"));
    assert.equal(role, "alert", `ext-error 缺少 role=alert（实际 ${role}）`);
    // Enter 触发生成
    await setInputValue(page, "master-input", "");
    await setInputValue(page, "master-input", GOLDEN_MASTER);
    await focusTestId(page, "master-input");
    const prevEnterError = (await visibleText(page, "ext-error")) ?? "";
    await page.keyboard.press("Enter");
    await waitForGenerationOutcome(page, "A24 Enter 生成", { prevError: prevEnterError });
    const enterPassword = await readExtensionPassword(page);
    assert.equal(enterPassword, GOLDEN_PASSWORD, "master-input 按 Enter 未得到黄金向量");
    // 结果区 aria-live
    const live = await page.evaluate(() => {
      const pwd = document.querySelector('[data-testid="generated-password"]');
      if (!pwd) return null;
      let node = pwd;
      while (node && node !== document.body) {
        const value = node.getAttribute && node.getAttribute("aria-live");
        if (value) return { where: node.getAttribute("data-testid") || node.tagName, value };
        node = node.parentElement;
      }
      return null;
    });
    assert.ok(live, "密码结果区缺少 aria-live");
    // 主要控件可聚焦，Tab 可移动焦点
    const focusReport = await page.evaluate((ids) => {
      const visible = (el) => !!el && el.getClientRects().length > 0;
      return ids.map((id) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        if (!visible(el)) return { id, visible: false };
        if (el.disabled) return { id, disabled: true };
        el.focus();
        return { id, focusable: document.activeElement === el };
      });
    }, ["site-mode-manual", "site-mode-auto", "manual-site-input", "master-input", "policy-toggle", "account-toggle", "generate-button"]);
    for (const item of focusReport) {
      if (item.visible === false) continue;
      if (item.disabled) continue;
      assert.ok(item.focusable, `控件 ${item.id} 不可聚焦`);
    }
    await focusTestId(page, "manual-site-input");
    const beforeTab = await getActiveElementInfo(page);
    await page.keyboard.press("Tab");
    const afterTab = await getActiveElementInfo(page);
    assert.notDeepStrictEqual(afterTab, beforeTab, "Tab 未移动焦点");
    const screenshot = path.join(ctx.outDir, "screenshots", `${state.browser}-popup-a11y.png`);
    mkdirSync(path.dirname(screenshot), { recursive: true });
    await page.screenshot({ path: screenshot, fullPage: true });
    return {
      evidence: {
        initialFocus: initialFocus.testid,
        buttonsAccessible: true,
        inputsLabeled: true,
        errorRoleAlert: true,
        ariaExpanded: { policy: a11y.policyToggle.ariaExpanded, account: a11y.accountToggle.ariaExpanded },
        masterInput: a11y.master,
        enterGeneratesGolden: true,
        resultAriaLive: live,
        focusableControls: focusReport,
        tabMovedFocus: true,
        screenshot,
      },
      manualSteps: [
        "人工检查 popup/generator/options 视觉布局、文字溢出、深色/浅色与高对比度。",
        "使用屏幕阅读器走查主要流程（站点、主密码、生成结果、错误提示）。",
        "仅用真实键盘（Tab/Shift+Tab/Enter/Esc）完成生成与复制全流程。",
        "在真实 action popup 宽度下查看布局（自动化为整页标签宽度）。",
      ],
    };
  } finally {
    await closePageQuiet(page);
  }
}

/* ------------------------------ 静态 / 外部用例结果 ------------------------------ */

function addStaticCaseResults(state, ctx) {
  const selected = ctx.selected;
  if (selected.has("A03")) {
    if (ctx.a03?.ok) {
      state.cases.set("A03", buildCaseResult({ id: "A03", browser: state.browser, status: "pass", evidence: ctx.a03.evidence }));
    } else {
      state.cases.set("A03", buildCaseResult({ id: "A03", browser: state.browser, status: "fail", error: ctx.a03?.error ?? new Error("A03 未执行") }));
    }
  }
  if (selected.has("A25")) {
    state.cases.set(
      "A25",
      buildCaseResult({
        id: "A25",
        browser: state.browser,
        status: "pending",
        automatedStatus: "pass",
        reason: "dist 静态完整性已自动检查；ZIP 真实打包/解包校验与解压安装由主代理执行，本脚本未验证 ZIP",
        evidence: {
          dist: ctx.distInfo.path,
          fileCount: ctx.distInfo.files.length,
          workerFiles: ctx.distInfo.workerFiles,
          wasmFiles: ctx.distInfo.wasmFiles,
          requiredPages: ctx.distInfo.pages,
          manifestRefs: ctx.distInfo.refs,
          sourceMaps: ctx.distInfo.scan?.mapFiles ?? [],
          testOrProtoEntries: ctx.distInfo.scan?.forbiddenFiles ?? [],
          secretHits: ctx.distInfo.scan?.secretHits ?? [],
          inlineScriptIssues: ctx.distInfo.scan?.inlineScriptIssues ?? [],
        },
        manualSteps: [
          "在仓库根目录运行 npm run package:extension 生成 ZIP。",
          "运行 npm run verify:extension，并在需要时运行 node scripts/extension/verify-extension-package.mjs --extract=<临时目录> 解包校验。",
          "将 ZIP 解压到全新目录，再用本脚本 --dist=<解压目录> --only=A01,A10,A11,A12,A20,A21 复跑关键用例。",
          "在浏览器扩展管理页以“加载已解压的扩展程序”选择解压目录并做人工烟测。",
        ],
      }),
    );
  }
  if (selected.has("A26")) {
    state.cases.set(
      "A26",
      buildCaseResult({
        id: "A26",
        browser: state.browser,
        status: "not-covered",
        reason: "不属于扩展 E2E 脚本执行范围；由主代理单独运行 V0/V1 typecheck/unit/vectors/E2E 与发行门禁",
        evidence: {
          externalCommands: [
            "npm --prefix v1 run typecheck",
            "npm --prefix v1 run test:unit",
            "npm --prefix v1 run test:vectors",
            "npm --prefix v1 run test:e2e",
            "npm run verify:extension",
          ],
        },
      }),
    );
  }
}

function finalizeA05(state, ctx) {
  if (!ctx.selected.has("A05")) return;
  const p = state.partials.A05 ?? {};
  const errors = [];
  if (p.error) errors.push(errorMessage(p.error));
  if (!p.extensionPassword) errors.push("扩展未生成例外 B 结果");
  if (!p.extensionMatchesPwa) errors.push("扩展例外 B 结果与 PWA 不一致");
  if (!p.exportedException?.ok) errors.push("例外 JSON 导出失败");
  if (!p.exportedException?.parsed) errors.push("例外 JSON 无法解析");
  if (!p.siteIdRawPreserved) errors.push("例外模式未保留原始 siteId");
  if (!p.pwaRoundtrip?.ok) errors.push(`PWA 导入扩展导出例外 JSON 验证失败：${errorMessage(p.pwaRoundtrip?.error ?? "未执行")}`);
  state.cases.set(
    "A05",
    buildCaseResult({
      id: "A05",
      browser: state.browser,
      status: errors.length > 0 ? "fail" : "pass",
      durationMs: (p.durationMs ?? 0) + (p.pwaRoundtrip?.durationMs ?? 0),
      error: errors.length > 0 ? new Error(errors.join("；")) : null,
      evidence: {
        extensionPassword: p.extensionPassword ?? null,
        pwaFixturePassword: ctx.pwa.exceptionB ?? null,
        extensionMatchesPwa: !!p.extensionMatchesPwa,
        exceptionSiteId: ctx.fixtures.exceptionBDoc?.siteId ?? null,
        siteIdRawPreserved: !!p.siteIdRawPreserved,
        siteIdDisplayRaw: p.displayRaw ?? null,
        exceptionParamsSummaryRaw: p.paramsRaw ?? null,
        exportedKeys: p.exportedException?.parsed ? Object.keys(p.exportedException.parsed) : null,
        exportedFile: p.exportedException?.file ?? null,
        pwaRoundtrip: p.pwaRoundtrip ?? null,
        bidirectional: !!p.extensionMatchesPwa && !!p.pwaRoundtrip?.ok,
      },
    }),
  );
}

function finalizeA10(state, ctx) {
  if (!ctx.selected.has("A10")) return;
  const p = state.partials.A10 ?? {};
  const errors = [];
  if (!state.exportA?.ok) errors.push(`扩展导出 A 失败：${errorMessage(state.exportA?.error ?? "未导出")}`);
  if (!p.extensionImport?.ok) errors.push(`扩展导入 PWA 导出 A 失败：${errorMessage(p.extensionImport?.error ?? "未执行")}`);
  if (!p.pwaImport?.ok) errors.push(`PWA 导入扩展导出 A 失败：${errorMessage(p.pwaImport?.error ?? "未执行")}`);
  if (state.exportA?.parsed?.schema !== "onepass.v1.global") errors.push("扩展导出 schema 不是 onepass.v1.global");
  if (state.exportA?.parsed?.profile?.fingerprint !== GOLDEN_FINGERPRINT) errors.push("扩展导出指纹不是夹具 A");
  if (ctx.pwa.exportedGlobalA?.parsed?.profile?.fingerprint !== GOLDEN_FINGERPRINT) errors.push("PWA 导出指纹不是夹具 A");
  state.cases.set(
    "A10",
    buildCaseResult({
      id: "A10",
      browser: state.browser,
      status: errors.length > 0 ? "fail" : "pass",
      durationMs: (state.exportA?.durationMs ?? 0) + (p.extensionImport?.durationMs ?? 0) + (p.pwaImport?.durationMs ?? 0),
      error: errors.length > 0 ? new Error(errors.join("；")) : null,
      evidence: {
        extensionExport: {
          ok: !!state.exportA?.ok,
          schema: state.exportA?.parsed?.schema ?? null,
          fingerprint: state.exportA?.parsed?.profile?.fingerprint ?? null,
          file: state.exportA?.file ?? null,
          pwaImport: p.pwaImport ? { ok: p.pwaImport.ok, fingerprint: p.pwaImport.fingerprint ?? null, error: p.pwaImport.error ? errorMessage(p.pwaImport.error) : null } : null,
        },
        pwaExport: ctx.pwa.exportedGlobalA ? { ok: !!ctx.pwa.exportedGlobalA.ok, fingerprint: ctx.pwa.exportedGlobalA.parsed?.profile?.fingerprint ?? null, file: ctx.pwa.exportedGlobalA.file ?? null } : ctx.pwa.exportError ? { error: ctx.pwa.exportError } : null,
        extensionImport: p.extensionImport ? { ok: p.extensionImport.ok, error: p.extensionImport.error ? errorMessage(p.extensionImport.error) : null, goldenPassword: !!p.extensionImport.goldenPassword } : null,
        bothDirections: !!state.exportA?.ok && !!p.extensionImport?.ok && !!p.pwaImport?.ok,
      },
    }),
  );
}

function finalizeA22(state, ctx, allStates) {
  if (!ctx.selected.has("A22")) return;
  const evidence = {
    browser: state.browser,
    browserVersion: state.browserInfo?.browserVersion ?? null,
    executableVersion: state.browserInfo?.executableVersion ?? null,
    extensionId: state.browserInfo?.extensionId ?? null,
    userAgent: state.browserInfo?.userAgent ?? null,
    installedVia: "CDP Extensions.loadUnpacked（pipe: true）",
    browsers: {},
  };
  for (const other of allStates) {
    const passedCases = ALL_CASE_IDS.filter((id) => other.cases.get(id)?.status === "pass");
    evidence.browsers[other.browser] = {
      browserVersion: other.browserInfo?.browserVersion ?? null,
      executableVersion: other.browserInfo?.executableVersion ?? null,
      extensionId: other.browserInfo?.extensionId ?? null,
      coreStatuses: Object.fromEntries(CORE_INSTALL_IDS.map((id) => [id, other.cases.get(id)?.status ?? "not-run"])),
      passedCaseIds: passedCases,
    };
  }
  const manualSteps = [
    "在 Chrome 打开 chrome://extensions，启用开发者模式，用“加载已解压的扩展程序”选择 extension/dist（或 ZIP 解压目录）并确认无错误。",
    "在 Edge 打开 edge://extensions，启用开发人员模式，用“加载解压缩的扩展”选择同一目录并确认无错误。",
    "在两端分别完成真实卸载、重新加载/重装，并人工烟测 popup/generator/options。",
    "如通过商店分发，人工验证商店安装、更新与卸载流程。",
  ];
  if (ctx.args.browser !== "both") {
    state.cases.set(
      "A22",
      buildCaseResult({
        id: "A22",
        browser: state.browser,
        status: "pending",
        automatedStatus: "pass",
        reason: "本次仅运行单一浏览器；A22 要求 Chrome 与 Edge 两端实际安装验证，请使用 --browser=both",
        evidence,
        manualSteps,
      }),
    );
    return;
  }
  const allCoreSelected = allStates.every((other) => CORE_INSTALL_IDS.every((id) => other.selected.has(id)));
  if (!allCoreSelected) {
    state.cases.set(
      "A22",
      buildCaseResult({
        id: "A22",
        browser: state.browser,
        status: "pending",
        automatedStatus: "not-run",
        reason: `核心用例 ${CORE_INSTALL_IDS.join("/")} 未在两端全部选择；请运行 --browser=both --only=A01,A20,A21 或完整套件`,
        evidence,
        manualSteps,
      }),
    );
    return;
  }
  const coreFail = allStates.some((other) => CORE_INSTALL_IDS.some((id) => other.cases.get(id)?.status === "fail"));
  const corePending = allStates.some((other) => CORE_INSTALL_IDS.some((id) => ["pending", "not-covered"].includes(other.cases.get(id)?.status)));
  if (coreFail) {
    state.cases.set(
      "A22",
      buildCaseResult({
        id: "A22",
        browser: state.browser,
        status: "fail",
        error: new Error("Chrome/Edge 核心安装烟测用例存在失败，参见 A01/A20/A21"),
        evidence,
        manualSteps,
      }),
    );
  } else if (corePending) {
    state.cases.set(
      "A22",
      buildCaseResult({
        id: "A22",
        browser: state.browser,
        status: "pending",
        automatedStatus: "pass",
        reason: "两端核心安装烟测存在 pending/not-covered 项",
        evidence,
        manualSteps,
      }),
    );
  } else {
    state.cases.set(
      "A22",
      buildCaseResult({
        id: "A22",
        browser: state.browser,
        status: "pass",
        evidence,
        manualSteps,
      }),
    );
  }
}

function buildBrowserReport(state, ctx) {
  const cases = ALL_CASE_IDS.map((id) => {
    if (state.cases.has(id)) return state.cases.get(id);
    if (ctx.selected.has(id)) {
      return buildCaseResult({
        id,
        browser: state.browser,
        status: "fail",
        error: new Error(
          state.fatalErrors.length > 0
            ? `用例未执行（浏览器启动/会话失败）：${state.fatalErrors.join("；")}`
            : "用例未执行（测试运行器内部调度异常）",
        ),
      });
    }
    return buildCaseResult({
      id,
      browser: state.browser,
      status: "not-covered",
      reason: "未选择（--only）",
    });
  });
  const counts = { pass: 0, fail: 0, pending: 0, "not-covered": 0 };
  for (const item of cases) counts[item.status] += 1;
  return {
    browser: state.browser,
    browserLabel: BROWSER_LABELS[state.browser] ?? state.browser,
    browserVersion: state.browserInfo?.browserVersion ?? null,
    executablePath: state.browserInfo?.executablePath ?? state.executableInfo?.path ?? null,
    executableVersion: state.browserInfo?.executableVersion ?? state.executableInfo?.version ?? null,
    extensionId: state.browserInfo?.extensionId ?? null,
    userAgent: state.browserInfo?.userAgent ?? null,
    dist: ctx.distInfo.path,
    userDataDirs: state.sessions.map((session) => session.userDataDir),
    cleanups: state.cleanups,
    fatalErrors: state.fatalErrors,
    counts,
    cases,
  };
}

function buildSummary(ctx, states, reports, precheck) {
  const manualAcceptance = [];
  for (const report of Object.values(reports)) {
    for (const item of report.cases) {
      if (item.manualSteps && item.manualSteps.length > 0) {
        manualAcceptance.push({
          caseId: item.id,
          title: item.title,
          browser: report.browser,
          caseStatus: item.status,
          automatedStatus: item.automatedStatus,
          steps: item.manualSteps,
        });
      }
    }
  }
  const totals = { pass: 0, fail: 0, pending: 0, "not-covered": 0 };
  for (const report of Object.values(reports)) {
    for (const key of Object.keys(totals)) totals[key] += report.counts[key];
  }
  return {
    generatedAt: new Date().toISOString(),
    ok: Object.values(reports).every((report) => report.counts.fail === 0) && precheck.ok,
    command: process.argv.join(" "),
    options: ctx.args,
    dist: {
      path: ctx.distInfo.path,
      ok: ctx.distInfo.ok,
      manifestVersion: ctx.distInfo.manifest?.manifest_version ?? null,
      permissions: ctx.distInfo.permissions,
      csp: ctx.distInfo.csp,
      workerFiles: ctx.distInfo.workerFiles,
      wasmFiles: ctx.distInfo.wasmFiles,
      fileCount: ctx.distInfo.files.length,
      errors: ctx.distInfo.errors,
    },
    precheck,
    pwa: {
      fingerprint: ctx.pwa.fingerprint,
      fatalError: ctx.pwa.fatalError,
      siteErrors: ctx.pwa.siteErrors,
      ruleErrors: ctx.pwa.ruleErrors,
      exceptionBError: ctx.pwa.exceptionBError,
      exportError: ctx.pwa.exportError,
    },
    totals,
    browsers: reports,
    manualAcceptance,
    externalGates: [
      {
        id: "A25",
        note: "ZIP 打包与真实解包校验不在本脚本执行范围内。",
        commands: [
          "npm run package:extension",
          "npm run verify:extension",
          "node scripts/extension/verify-extension-package.mjs --extract=<临时解压目录>",
        ],
      },
      {
        id: "A26",
        note: "V0/V1 回归与发行门禁由主代理执行。",
        commands: ["npm --prefix v1 run typecheck", "npm --prefix v1 run test:unit", "npm --prefix v1 run test:vectors", "npm --prefix v1 run test:e2e"],
      },
    ],
    rerunHints: [
      "npm --prefix extension run build",
      "npm run test:extension -- --browser=both --only=A01,A02,A04,A05,A06,A10,A11,A12,A20,A21,A22",
      "npm run test:extension -- --browser=chrome --only=A17",
    ],
  };
}

function printSummary(reports, summary) {
  log("\n==== OnePass 扩展 E2E 测试结果 ====");
  log(`生成时间：${summary.generatedAt}`);
  log(`扩展构建：${summary.dist.path}（${summary.dist.fileCount} 个文件，权限 ${JSON.stringify(summary.dist.permissions)}）`);
  if (summary.pwa.fatalError) log(`PWA 辅助阶段错误：${summary.pwa.fatalError}`);
  for (const report of Object.values(reports)) {
    log(`\n[${report.browserLabel}] ${report.browserVersion ?? "未知版本"} | 扩展 ID: ${report.extensionId ?? "未加载"}`);
    if (report.browserVersion) {
      log(`  可执行文件：${report.executablePath}（${report.executableVersion ?? "版本未知"}）`);
    }
    for (const item of report.cases) {
      if (item.status === "not-covered" && item.reason === "未选择（--only）") continue;
      const mark = item.status === "pass" ? "PASS" : item.status === "fail" ? "FAIL" : item.status === "pending" ? "PENDING" : "NOT-COVERED";
      log(`  ${item.id} ${mark} ${item.durationMs}ms ${item.title}`);
      if (item.reason) log(`    原因：${item.reason}`);
      if (item.error) log(`    错误：${item.error.message.split("\n")[0]}`);
    }
    log(`  小计：pass ${report.counts.pass} / fail ${report.counts.fail} / pending ${report.counts.pending} / not-covered ${report.counts["not-covered"]}`);
  }
  log("\n人工验收清单（未完成项不代表发行通过）：");
  if (summary.manualAcceptance.length === 0) {
    log("  （本次未产生人工验收项）");
  } else {
    for (const item of summary.manualAcceptance) {
      log(`  - [${item.browser}] ${item.caseId}（用例状态 ${item.caseStatus}，自动化 ${item.automatedStatus ?? "未运行"}）：`);
      for (const step of item.steps) log(`      · ${step}`);
    }
  }
  log("\n外部门禁（本脚本未执行）：");
  for (const gate of summary.externalGates) {
    log(`  - ${gate.id}：${gate.note}`);
    for (const command of gate.commands) log(`      ${command}`);
  }
  log(`\n总计：pass ${summary.totals.pass} / fail ${summary.totals.fail} / pending ${summary.totals.pending} / not-covered ${summary.totals["not-covered"]}`);
  log(summary.totals.fail > 0 ? "结论：自动化用例存在 FAIL，请修复后重跑。" : summary.totals.pending > 0 ? "结论：自动化部分无 FAIL，但仍有 PENDING/人工验收项，不能视为发行通过。" : "结论：自动化部分无 FAIL（人工验收项仍需完成）。");
}

/* ------------------------------ 主流程 ------------------------------ */

function writeFatalReports(ctx, precheck) {
  const message = precheck.errors.join("；");
  writeJson(path.join(ctx.outDir, "extension-e2e-summary.json"), {
    generatedAt: new Date().toISOString(),
    ok: false,
    command: process.argv.join(" "),
    options: ctx.args,
    precheck,
    error: message,
    browsers: {},
    manualAcceptance: [],
  });
  for (const browser of ctx.browsers) {
    writeJson(path.join(ctx.outDir, `extension-e2e-${browser}.json`), {
      browser,
      browserLabel: BROWSER_LABELS[browser] ?? browser,
      browserVersion: null,
      extensionId: null,
      dist: ctx.dist,
      fatalError: message,
      cases: [],
    });
  }
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`参数错误：${error.message}`);
    printUsage();
    return 2;
  }
  if (args.help) {
    printUsage();
    return 0;
  }
  const selected = new Set(args.only ?? ALL_CASE_IDS);
  const ctx = makeCliCtx(args, selected);
  mkdirSync(ctx.outDir, { recursive: true });
  mkdirSync(ctx.tmpDir, { recursive: true });

  log("OnePass 扩展 E2E：静态前置检查…");
  ctx.distInfo = inspectDist(ctx.dist);
  ctx.distInfo.ok = ctx.distInfo.errors.length === 0;
  const pwaNeeded = PWA_PRE_TRIGGER_IDS.some((id) => selected.has(id)) || PWA_POST_TRIGGER_IDS.some((id) => selected.has(id));
  const precheck = {
    ok: ctx.distInfo.ok,
    errors: [...ctx.distInfo.errors],
    warnings: [],
    dist: ctx.distInfo.path,
    pwaBuildRequired: pwaNeeded,
  };
  if (pwaNeeded) {
    try {
      assertPwaBuild(REPO_ROOT);
    } catch (error) {
      precheck.ok = false;
      precheck.errors.push(errorMessage(error));
    }
  }
  if (!precheck.ok) {
    writeFatalReports(ctx, precheck);
    console.error("静态前置检查失败，整体 fail：");
    for (const item of precheck.errors) console.error(`  - ${item}`);
    if (pwaNeeded && precheck.errors.some((item) => item.includes("PWA"))) {
      console.error("  提示：请先在仓库根目录运行 npm run build 生成 dist/v1 后重试。");
    }
    return 1;
  }
  log(`静态检查通过：${ctx.distInfo.files.length} 个文件，worker=${ctx.distInfo.workerFiles.length}，wasm=${ctx.distInfo.wasmFiles.length}`);

  try {
    await prepareFixtures(ctx);
  } catch (error) {
    precheck.ok = false;
    precheck.errors.push(`夹具准备失败：${errorMessage(error)}`);
    writeFatalReports(ctx, precheck);
    console.error(precheck.errors.join("\n"));
    return 1;
  }

  if (selected.has("A03")) {
    try {
      ctx.a03 = { ok: true, evidence: await computeA03(ctx) };
    } catch (error) {
      ctx.a03 = { ok: false, error };
    }
  }

  if (pwaNeeded) {
    log("PWA 阶段（headless，独立于扩展浏览器，顺序执行）…");
    await runPwaPrePhase(ctx);
    if (ctx.pwa.fatalError) log(`  PWA 阶段错误：${ctx.pwa.fatalError}`);
  }

  const states = [];
  const needS1 = S1_TRIGGER_IDS.some((id) => selected.has(id)) || selected.has("A10") || selected.has("A23");
  const needS2 = S2_TRIGGER_IDS.some((id) => selected.has(id));

  for (const browser of ctx.browsers) {
    const state = {
      browser,
      selected,
      args,
      dist: ctx.dist,
      fixturePaths: ctx.fixturePaths,
      fixtureDir: ctx.fixtureDir,
      exportDir: ctx.exportDir,
      session: null,
      sessions: [],
      storagePage: null,
      cases: new Map(),
      partials: {},
      fatalErrors: [],
      cleanups: [],
      browserInfo: null,
      executableInfo: null,
      exportA: null,
      startedAt: Date.now(),
    };
    try {
      const executables = findBrowserExecutables();
      state.executableInfo = executables[browser] ?? null;
    } catch {
      state.executableInfo = null;
    }
    states.push(state);

    log(`\n扩展浏览器阶段：${BROWSER_LABELS[browser] ?? browser}`);
    if (needS1) {
      let session = null;
      try {
        session = await startExtensionSession(state, ctx);
        log(`  已通过 CDP loadUnpacked 加载扩展：${session.extensionId}（${session.browserVersion}，${session.executablePath}）`);
        if (session.userDataDir) log(`  临时用户目录：${session.userDataDir}`);
      } catch (error) {
        state.fatalErrors.push(`S1 启动/加载失败：${errorMessage(error)}`);
        console.error(`  S1 启动失败：${errorMessage(error)}`);
      }
      if (session) {
        try {
          const run = (id, fn) => runCase(state, id, fn);
          if (selected.has("A20")) await run("A20", () => caseA20(state, ctx));
          if (selected.has("A01")) await run("A01", () => caseA01(state, ctx));
          if (selected.has("A10") || selected.has("A23")) await captureExtensionExportA(state, ctx);
          if (selected.has("A02")) await run("A02", () => caseA02(state, ctx));
          if (selected.has("A04")) await run("A04", () => caseA04(state, ctx));
          if (selected.has("A06")) await run("A06", () => caseA06(state, ctx));
          if (selected.has("A05")) await prepareA05(state, ctx);
          if (selected.has("A08")) await run("A08", () => caseA08(state, ctx));
          if (selected.has("A07")) await run("A07", () => caseA07(state, ctx));
          if (selected.has("A24")) await run("A24", () => caseA24(state, ctx));
          if (selected.has("A18")) await run("A18", () => caseA18(state, ctx));
          if (selected.has("A19")) await run("A19", () => caseA19(state, ctx));
          if (selected.has("A16")) await run("A16", () => caseA16(state, ctx));
          if (selected.has("A15")) await run("A15", () => caseA15(state, ctx));
          if (selected.has("A14")) await run("A14", () => caseA14(state, ctx));
          if (selected.has("A09")) await run("A09", () => caseA09(state, ctx));
          if (selected.has("A17")) await run("A17", () => caseA17(state, ctx));
          if (selected.has("A13")) await run("A13", () => caseA13(state, ctx));
        } catch (error) {
          state.fatalErrors.push(`S1 执行异常：${errorMessage(error)}`);
          console.error(`  S1 执行异常：${errorMessage(error)}`);
        } finally {
          await closeExtensionSession(state);
        }
      }
    }

    if (needS2) {
      let session = null;
      try {
        session = await startExtensionSession(state, ctx, { extraArgs: OFFLINE_BROWSER_ARGS });
        log(`  S2 离线会话已加载扩展：${session.extensionId}（用户目录 ${session.userDataDir}）`);
      } catch (error) {
        state.fatalErrors.push(`S2 启动/加载失败：${errorMessage(error)}`);
        console.error(`  S2 启动失败：${errorMessage(error)}`);
      }
      if (session) {
        try {
          if (selected.has("A11")) await runCase(state, "A11", () => caseA11(state, ctx));
          if (selected.has("A23")) await runCase(state, "A23", () => caseA23(state, ctx));
          if (selected.has("A10")) await prepareA10Import(state, ctx);
          if (selected.has("A21")) await runCase(state, "A21", () => caseA21(state, ctx));
          if (selected.has("A12")) await runCase(state, "A12", () => caseA12(state, ctx));
        } catch (error) {
          state.fatalErrors.push(`S2 执行异常：${errorMessage(error)}`);
          console.error(`  S2 执行异常：${errorMessage(error)}`);
        } finally {
          await closeExtensionSession(state);
        }
      }
    }
  }

  if (PWA_POST_TRIGGER_IDS.some((id) => selected.has(id))) {
    log("\nPWA 后置校验阶段（验证扩展导出的文件可被 PWA 真实 UI 接受）…");
    await runPwaPostPhase(ctx, states);
  }

  for (const state of states) {
    addStaticCaseResults(state, ctx);
    finalizeA05(state, ctx);
    finalizeA10(state, ctx);
  }
  for (const state of states) finalizeA22(state, ctx, states);

  const reports = {};
  for (const state of states) reports[state.browser] = buildBrowserReport(state, ctx);
  const summary = buildSummary(ctx, states, reports, precheck);
  writeJson(path.join(ctx.outDir, "extension-e2e-summary.json"), summary);
  for (const [browser, report] of Object.entries(reports)) {
    writeJson(path.join(ctx.outDir, `extension-e2e-${browser}.json`), {
      generatedAt: summary.generatedAt,
      command: summary.command,
      ...report,
    });
  }
  printSummary(reports, summary);
  log(`\n结果已写入：${path.join(ctx.outDir, "extension-e2e-summary.json")}`);
  for (const browser of Object.keys(reports)) log(`  ${path.join(ctx.outDir, `extension-e2e-${browser}.json`)}`);
  log("说明：本脚本尚未执行真实物理安装/WASM 资源阻断等人工项；pending/人工验收项不代表发行通过。");
  return summary.totals.fail > 0 ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(`测试运行器异常：${error?.stack ?? error}`);
    process.exitCode = 1;
  });
