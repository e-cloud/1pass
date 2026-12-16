#!/usr/bin/env node
/**
 * OnePass PWA 与浏览器扩展最终交叉验证（本地生产 PWA / 扩展 ZIP 解压目录 / 线上 PWA）。
 *
 * 目的：用两端真实 UI 验证密码生成一致性、配置与完整参数互操作、双 Salt 方案 B、
 * 线上与本地版本差异，并输出可追溯的 JSON 证据。禁止写入真实秘密或修改生产部署。
 *
 * 用法：
 *   node scripts/extension/cross-validation.mjs --browser=both --extension-dist=reports/extension/unpacked-final/cross
 *   可选参数：--only=matrix,config,schemeB,online,domain --skip-online --online-url=... --out=...
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startPwaSession } from "./e2e/pwa.mjs";
import {
  APP_VERSION,
  GOLDEN_FINGERPRINT,
  GOLDEN_MASTER,
  GOLDEN_PASSWORD,
  GOLDEN_SALT_B64,
  OTHER_SALT_B64,
  buildExceptionBDoc,
  buildGlobalA,
  goldenDefaults,
} from "./e2e/fixtures.mjs";
import { buildExceptionDocument } from "../../v1/src/lib/exception.mjs";
import {
  captureDownload,
  closePopupTarget,
  clickTestId,
  exists,
  getTabTargets,
  getExtensionStorage,
  getInputValue,
  listPopupTargets,
  maybeText,
  openExtensionPage,
  setInputValue,
  sleep,
  text,
  triggerActionOnTab,
  uploadFileToTestId,
  waitFor,
  waitForFunction,
  waitForNewPopupPage,
  waitForTestId,
  waitForTestIdGone,
  launchExtensionBrowser,
} from "../lib/extension-browser.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const EXT_STORE_KEY = "onepass.extension.store";
const DEFAULT_ONLINE_URL = "https://e-cloud.github.io/1pass/";

function parseArgs(argv) {
  const args = {
    browser: "chrome",
    extensionDist: "extension/dist",
    extensionDistFromZip: null,
    onlineUrl: DEFAULT_ONLINE_URL,
    pwaTarget: "local",
    out: "reports/extension/cross-validation.json",
    only: ["matrix", "config", "schemeB", "online", "domain"],
    skipOnline: false,
  };
  for (const raw of argv.slice(2)) {
    if (!raw.startsWith("--")) continue;
    const [key, ...rest] = raw.slice(2).split("=");
    const value = rest.length > 0 ? rest.join("=") : true;
    if (key === "browser") args.browser = String(value);
    else if (key === "extension-dist") args.extensionDist = String(value);
    else if (key === "online-url") args.onlineUrl = String(value);
    else if (key === "pwa-target") args.pwaTarget = String(value);
    else if (key === "out") args.out = String(value);
    else if (key === "only") args.only = String(value).split(",").map((item) => item.trim()).filter(Boolean);
    else if (key === "skip-online") args.skipOnline = true;
    else throw new Error(`未知参数：--${key}`);
  }
  if (!["chrome", "edge", "both"].includes(args.browser)) {
    throw new Error("--browser 只能是 chrome、edge 或 both");
  }
  if (!["local", "online"].includes(args.pwaTarget)) {
    throw new Error("--pwa-target 只能是 local 或 online");
  }
  return args;
}

let PWA_BASE_URL = null;

function startTargetPwa(browser = "chrome") {
  return startPwaSession({
    repoRoot: REPO_ROOT,
    headless: true,
    browser,
    ...(PWA_BASE_URL ? { baseUrl: PWA_BASE_URL } : {}),
  });
}

function ensureDir(directory) {
  mkdirSync(directory, { recursive: true });
  return directory;
}

function jsonText(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function semanticGlobal(doc) {
  return {
    schema: doc?.schema ?? null,
    appProtocol: doc?.app?.protocol ?? null,
    appDomainRule: doc?.app?.domainRule ?? null,
    profileProtocol: doc?.profile?.protocol ?? null,
    profileDomainRule: doc?.profile?.domainRule ?? null,
    saltB64: doc?.profile?.saltB64 ?? null,
    defaults: {
      length: doc?.profile?.defaults?.length ?? null,
      charset: doc?.profile?.defaults?.charset ?? null,
      requiredMask: doc?.profile?.defaults?.requiredMask ?? null,
    },
    fingerprint: doc?.profile?.fingerprint ?? null,
    kdf: {
      m_kib: doc?.kdf?.m_kib ?? null,
      t: doc?.kdf?.t ?? null,
      p: doc?.kdf?.p ?? null,
      hash_len: doc?.kdf?.hash_len ?? null,
    },
  };
}

function sameSemantic(a, b) {
  return JSON.stringify(semanticGlobal(a)) === JSON.stringify(semanticGlobal(b));
}

function makeExceptionDoc(input) {
  return buildExceptionDocument(
    {
      saltB64: input.profileSaltB64 ?? input.saltB64,
      siteId: input.siteId,
      accountId: input.accountId,
      revision: input.revision,
      length: input.length,
      charset: input.charset,
      requiredMask: input.requiredMask,
    },
    APP_VERSION,
  );
}

function makeRunner(results) {
  async function runCase(id, name, fn, meta = {}) {
    const started = Date.now();
    try {
      const outcome = (await fn()) ?? {};
      const entry = {
        id,
        name,
        status: outcome.status ?? "PASS",
        browser: meta.browser ?? null,
        durationMs: Date.now() - started,
        evidence: outcome.evidence ?? outcome ?? null,
        reason: outcome.reason ?? null,
        error: null,
      };
      results.cases.push(entry);
      console.log(`[PASS] ${id} ${name}${entry.browser ? ` (${entry.browser})` : ""}`);
      return entry;
    } catch (error) {
      const entry = {
        id,
        name,
        status: "FAIL",
        browser: meta.browser ?? null,
        durationMs: Date.now() - started,
        evidence: null,
        reason: null,
        error: { message: error?.message ?? String(error), stack: error?.stack ?? null },
      };
      results.cases.push(entry);
      console.log(`[FAIL] ${id} ${name}${entry.browser ? ` (${entry.browser})` : ""}：${error?.message ?? error}`);
      return entry;
    }
  }
  return { runCase };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

/* ------------------------------ PWA 页面辅助 ------------------------------ */

async function waitPwaOutcome(page, label) {
  try {
    await waitForFunction(
      page,
      () => {
        const pwd = document.querySelector('[data-testid="generated-password"]');
        if (pwd && pwd.getClientRects().length > 0 && (pwd.textContent ?? "").trim().length > 0) return true;
        for (const id of ["exception-error", "generate-error"]) {
          const el = document.querySelector(`[data-testid="${id}"]`);
          if (el && el.getClientRects().length > 0 && (el.textContent ?? "").trim().length > 0) return true;
        }
        return false;
      },
      { timeout: 60000, description: `PWA ${label} 生成结果` },
    );
  } catch (error) {
    const errText =
      (await maybeText(page, "exception-error").catch(() => null)) ||
      (await maybeText(page, "generate-error").catch(() => null));
    throw new Error(`PWA ${label} 未生成结果${errText ? `：${errText}` : `：${error.message}`}`);
  }
  if (!(await exists(page, "generated-password", { visible: true }))) {
    const errText =
      (await maybeText(page, "exception-error").catch(() => null)) ||
      (await maybeText(page, "generate-error").catch(() => null));
    throw new Error(`PWA ${label} 失败：${errText ?? "未出现 generated-password"}`);
  }
}

async function readPwaPassword(page) {
  let current = await text(page, "generated-password");
  if (current.includes("•")) {
    await clickTestId(page, "toggle-visibility", { viaDom: true });
    await waitForFunction(
      page,
      () => {
        const el = document.querySelector('[data-testid="generated-password"]');
        return !!el && !(el.textContent ?? "").includes("•");
      },
      { timeout: 5000, description: "PWA 显示密码" },
    );
    current = await text(page, "generated-password");
  }
  if (await exists(page, "toggle-visibility", { visible: true })) {
    if (!(await text(page, "generated-password")).includes("•")) {
      await clickTestId(page, "toggle-visibility", { viaDom: true }).catch(() => {});
    }
  }
  return current;
}

async function pwaGenerateNormal(session, { site, master, account = "", revision = 0, rule = null }) {
  const page = session.page;
  await session.ensureGenerateView();
  await session.setAccountRevision({ account, revision });
  return session.generateManual({
    site,
    master,
    rule: rule ?? { preset: "common72", length: 16, allowedClicks: [] },
  });
}

async function pwaEnsureExceptionPanel(session) {
  const page = session.page;
  await session.ensureGenerateView();
  if (await exists(page, "exception-json", { visible: false })) return;
  if (await exists(page, "open-exception", { visible: true })) {
    await clickTestId(page, "open-exception", { viaDom: true });
  } else if (await exists(page, "exception", { visible: true })) {
    await clickTestId(page, "exception", { viaDom: true });
  } else {
    throw new Error("PWA 无法打开例外参数面板");
  }
  await waitForTestId(page, "exception-json", { timeout: 10000, visible: false });
}

async function pwaImportExceptionGenerate(session, doc, master, { exit = true } = {}) {
  const page = session.page;
  await pwaEnsureExceptionPanel(session);
  if (await exists(page, "clear-result", { visible: true })) {
    await clickTestId(page, "clear-result", { viaDom: true }).catch(() => {});
  }
  await setInputValue(page, "exception-json", typeof doc === "string" ? doc : JSON.stringify(doc));
  await setInputValue(page, "master-input", master);
  await clickTestId(page, "exception-generate", { viaDom: true });
  await waitPwaOutcome(page, "例外参数");
  const password = await readPwaPassword(page);
  if (exit && (await exists(page, "exception-exit", { visible: true }))) {
    await clickTestId(page, "exception-exit", { viaDom: true });
    await waitForTestIdGone(page, "exception-json", { timeout: 10000 }).catch(() => {});
  }
  return password;
}

async function pwaExpectExceptionError(session, docText) {
  const page = session.page;
  await pwaEnsureExceptionPanel(session);
  const before = (await maybeText(page, "exception-error").catch(() => null)) ?? "";
  await setInputValue(page, "exception-json", docText);
  await clickTestId(page, "exception-generate", { viaDom: true });
  await waitForFunction(
    page,
    (previous) => {
      const el = document.querySelector('[data-testid="exception-error"]');
      return !!el && el.getClientRects().length > 0 && (el.textContent ?? "").trim().length > 0 && (el.textContent ?? "").trim() !== previous;
    },
    { timeout: 15000, description: "PWA 拒绝非法例外参数" },
    before,
  );
  assert(!(await exists(page, "generated-password", { visible: true })), "非法例外参数仍显示密码结果");
  return (await maybeText(page, "exception-error")) ?? "";
}

async function pwaStore(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("onepass.v1.store") ?? "null"));
}

/* ------------------------------ 扩展页面辅助 ------------------------------ */

async function extOpenOptions(session) {
  const page = await openExtensionPage(session.browser, session.extensionId, "options.html");
  try {
    await waitForTestId(page, "options-page", { timeout: 20000 });
    await waitForFunction(
      page,
      () => {
        const loading = document.querySelector('[data-testid="options-loading"]');
        return !loading || loading.getClientRects().length === 0;
      },
      { timeout: 20000, description: "扩展 Options 加载完成" },
    );
    return page;
  } catch (error) {
    await page.close().catch(() => {});
    throw error;
  }
}

async function extOpenGenerator(session) {
  const page = await openExtensionPage(session.browser, session.extensionId, "generator.html");
  try {
    await waitForTestId(page, "generator-page", { timeout: 20000 });
    await waitForFunction(
      page,
      () => {
        const loading = document.querySelector('[data-testid="ext-loading"]');
        return !loading || loading.getClientRects().length === 0;
      },
      { timeout: 20000, description: "扩展生成页加载完成" },
    );
    return page;
  } catch (error) {
    await page.close().catch(() => {});
    throw error;
  }
}

async function extWaitOutcome(page, label, { timeout = 60000, prevError = "" } = {}) {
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
      { timeout, description: `扩展 ${label} 结果` },
      prevError,
    );
  } catch (error) {
    const errText = await maybeText(page, "ext-error").catch(() => null);
    throw new Error(`扩展 ${label} 未生成结果${errText ? `：${errText}` : `：${error.message}`}`);
  }
  if (!(await exists(page, "generated-password", { visible: true }))) {
    const errText = await maybeText(page, "ext-error").catch(() => null);
    throw new Error(`扩展 ${label} 失败：${errText ?? "未出现 generated-password"}`);
  }
}

async function readExtPassword(page) {
  let current = await text(page, "generated-password");
  if (current.includes("•")) {
    await clickTestId(page, "toggle-visibility", { viaDom: true });
    await waitForFunction(
      page,
      () => {
        const el = document.querySelector('[data-testid="generated-password"]');
        return !!el && !(el.textContent ?? "").includes("•");
      },
      { timeout: 5000, description: "扩展显示密码" },
    );
    current = await text(page, "generated-password");
  }
  return current;
}

async function extGenerateNormal(page, { site, master, account = "", revision = 0, length = null }) {
  if (await exists(page, "exception-exit", { visible: true })) {
    await clickTestId(page, "exception-exit", { viaDom: true });
    await waitForTestIdGone(page, "exception-badge", { timeout: 10000 }).catch(() => {});
  }
  if (await exists(page, "clear-result", { visible: true })) {
    await clickTestId(page, "clear-result", { viaDom: true }).catch(() => {});
    await sleep(30);
  }
  await setInputValue(page, "site-input", site);
  if (!(await exists(page, "account-input", { visible: false }))) {
    await clickTestId(page, "account-toggle", { viaDom: true });
    await waitForTestId(page, "account-input", { timeout: 10000, visible: false });
  }
  await setInputValue(page, "account-input", String(account));
  await setInputValue(page, "revision-input", String(revision));
  if (length !== null) {
    if (!(await exists(page, "policy-editor", { visible: false }))) {
      await clickTestId(page, "policy-toggle", { viaDom: true });
      await waitForTestId(page, "policy-editor", { timeout: 10000, visible: false });
    }
    await clickTestId(page, "preset-common72", { viaDom: true });
    await setInputValue(page, "policy-length", String(length));
  } else if (await exists(page, "policy-reset-defaults", { visible: false })) {
    await clickTestId(page, "policy-reset-defaults", { viaDom: true });
  }
  const prevError = (await maybeText(page, "ext-error").catch(() => null)) ?? "";
  await setInputValue(page, "master-input", master);
  await clickTestId(page, "generate-button", { viaDom: true });
  await extWaitOutcome(page, "普通表单", { prevError });
  return readExtPassword(page);
}

async function extImportExceptionGenerate(page, doc, master, { keepActive = false } = {}) {
  const fixture = path.join(REPO_ROOT, "reports", "extension", "tmp", `cross-ex-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  ensureDir(path.dirname(fixture));
  writeFileSync(fixture, typeof doc === "string" ? doc : jsonText(doc), "utf8");
  try {
    const prevError = (await maybeText(page, "ext-error").catch(() => null)) ?? "";
    await uploadFileToTestId(page, "exception-import-file", fixture);
    try {
      await waitForFunction(
        page,
        (previous) => {
          const badge = document.querySelector('[data-testid="exception-badge"]');
          if (badge && badge.getClientRects().length > 0) return true;
          const err = document.querySelector('[data-testid="ext-error"]');
          return !!err && err.getClientRects().length > 0 && (err.textContent ?? "").trim().length > 0 && (err.textContent ?? "").trim() !== previous;
        },
        { timeout: 15000, description: "扩展导入例外参数" },
        prevError,
      );
    } catch (error) {
      throw new Error(`扩展导入例外参数失败：${(await maybeText(page, "ext-error").catch(() => null)) ?? error.message}`);
    }
    if (!(await exists(page, "exception-badge", { visible: true }))) {
      throw new Error(`扩展未进入例外模式：${(await maybeText(page, "ext-error").catch(() => null)) ?? "无错误文本"}`);
    }
    if (await exists(page, "clear-result", { visible: true })) {
      await clickTestId(page, "clear-result", { viaDom: true }).catch(() => {});
      await sleep(30);
    }
    const prevErrorAfter = (await maybeText(page, "ext-error").catch(() => null)) ?? "";
    await setInputValue(page, "master-input", master);
    await clickTestId(page, "generate-button", { viaDom: true });
    await extWaitOutcome(page, "例外参数", { prevError: prevErrorAfter });
    const password = await readExtPassword(page);
    if (!keepActive && (await exists(page, "exception-exit", { visible: true }))) {
      await clickTestId(page, "exception-exit", { viaDom: true });
      await waitForTestIdGone(page, "exception-badge", { timeout: 10000 }).catch(() => {});
    }
    return password;
  } finally {
    try {
      // 只清理测试临时文件，不触碰任何仓库既有文件。
      rmSync(fixture, { force: true });
    } catch {
      // 忽略清理失败；临时文件位于 reports。
    }
  }
}

async function extStore(page) {
  const storage = await getExtensionStorage(page);
  return { storage, store: storage[EXT_STORE_KEY] ?? null };
}

async function extWaitStore(page, predicate, { timeout = 20000, description = "扩展存储满足条件" } = {}) {
  return waitFor(
    async () => {
      const { store } = await extStore(page);
      return store && predicate(store) ? store : null;
    },
    { timeout, interval: 150, description },
  );
}

async function extImportGlobal(optionsPage, doc, { expectedFingerprint = null } = {}) {
  const fixture = path.join(REPO_ROOT, "reports", "extension", "tmp", `cross-global-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  ensureDir(path.dirname(fixture));
  writeFileSync(fixture, typeof doc === "string" ? doc : jsonText(doc), "utf8");
  await uploadFileToTestId(optionsPage, "import-global-file", fixture);
  await extWaitStore(
    optionsPage,
    (store) =>
      store.profile &&
      (expectedFingerprint
        ? store.profile.fingerprint === expectedFingerprint
        : typeof doc === "object"
          ? store.profile.saltB64 === doc.profile.saltB64
          : true),
    { timeout: 30000, description: "扩展导入全局配置" },
  );
  return optionsPage;
}

async function extExportGlobal(optionsPage) {
  const downloaded = await captureDownload(optionsPage, () => clickTestId(optionsPage, "export-global", { viaDom: true }));
  let parsed = null;
  try {
    parsed = JSON.parse(downloaded.text);
  } catch {
    // 由调用方校验。
  }
  return { ...downloaded, parsed };
}

async function extCreateProfile(optionsPage) {
  if (await exists(optionsPage, "no-profile-panel", { visible: false })) {
    await clickTestId(optionsPage, "create-profile", { viaDom: true });
    return extWaitStore(optionsPage, (store) => !!store.profile, { timeout: 20000, description: "扩展创建随机全局配置" });
  }
  throw new Error("扩展 Options 当前已有全局配置，不能再用 create-profile 覆盖");
}

async function readLocalBuildMeta() {
  const file = path.join(REPO_ROOT, "dist", "build-meta.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

/* ------------------------------ 域名 / 自动站点辅助 ------------------------------ */

function startHostServer(host) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>OnePass 域名测试</title></head><body><h1>OnePass 域名测试 ${req.url}</h1></body></html>`);
    });
    server.once("error", reject);
    server.listen(0, host, () => {
      const { port } = server.address();
      resolve({
        host,
        port,
        url: `http://${host.includes(":") ? `[${host}]` : host}:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function pwaEnsureAutoMode(session) {
  const page = session.page;
  await session.ensureGenerateView();
  if (await exists(page, "site-id-manual", { visible: true })) {
    if (!(await exists(page, "site-mode-auto", { visible: true }))) {
      await clickTestId(page, "site-edit-toggle", { viaDom: true });
      await sleep(50);
    }
    await clickTestId(page, "site-mode-auto", { viaDom: true });
  } else if (await exists(page, "site-mode-auto", { visible: true })) {
    await clickTestId(page, "site-mode-auto", { viaDom: true });
  }
  await waitForTestId(page, "site-input", { timeout: 10000, visible: true });
}

async function pwaAutoSite(session, url) {
  const page = session.page;
  await pwaEnsureAutoMode(session);
  await setInputValue(page, "site-input", url);
  await sleep(80);
  const siteId = await page.evaluate(() => {
    const el =
      document.querySelector('[data-testid="site-id-display"] .mono') ??
      document.querySelector('[data-testid="site-id-display"]');
    const value = (el?.textContent ?? "").trim();
    return value === "—" ? "" : value;
  });
  return {
    siteId,
    needsConfirmation: await exists(page, "site-confirm-note", { visible: true }),
  };
}

async function pwaAutoGenerate(session, { url, master }) {
  const page = session.page;
  const state = await pwaAutoSite(session, url);
  if (!state.siteId) throw new Error(`PWA 无法自动识别 ${url}`);
  if (state.needsConfirmation) {
    await clickTestId(page, "site-confirm", { viaDom: true });
    await sleep(50);
  }
  if (await exists(page, "clear-result", { visible: true })) {
    await clickTestId(page, "clear-result", { viaDom: true }).catch(() => {});
    await sleep(30);
  }
  const prevError = (await maybeText(page, "generate-error").catch(() => null)) ?? "";
  await setInputValue(page, "master-input", master);
  await clickTestId(page, "generate-button", { viaDom: true });
  await waitPwaOutcome(page, `自动站点 ${url}`);
  const password = await readPwaPassword(page);
  return { password, ...state, prevError };
}

async function openActionPopupOnUrl(session, url) {
  const { browser, extensionId, cdp } = session;
  const internal = /^(chrome|edge|about):/i.test(url);
  const tabPage = await browser.newPage();
  let popupPage = null;
  try {
    await tabPage.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await tabPage.bringToFront();
    const tabTarget = await waitFor(
      async () => {
        const tabs = await getTabTargets(cdp, { includeInternal: internal });
        return (
          tabs.find((info) => tabUrlMatches(info.url, url, { internal })) ?? null
        );
      },
      { timeout: 15000, description: `标签目标 ${url}` },
    );
    for (const existing of listPopupTargets(browser, extensionId)) await closePopupTarget(existing);
    await sleep(150);
    const beforeTargets = browser.targets();
    await triggerActionOnTab(browser, extensionId, tabTarget.targetId);
    const opened = await waitForNewPopupPage(browser, extensionId, { beforeTargets, timeout: 15000 });
    popupPage = opened.page;
    await waitForFunction(
      popupPage,
      () => {
        const el = document.querySelector('[data-testid="popup-page"]');
        return !!el && el.getClientRects().length > 0;
      },
      { timeout: 20000, description: "扩展 popup 加载" },
    );
    return {
      tabPage,
      popupPage,
      cleanup: async () => {
        await popupPage?.close?.().catch(() => {});
        await closePopupTarget(opened.target).catch(() => {});
        await tabPage.close().catch(() => {});
      },
    };
  } catch (error) {
    await popupPage?.close?.().catch(() => {});
    await tabPage.close().catch(() => {});
    throw error;
  }
}

async function extPopupSite(page) {
  await waitForFunction(
    page,
    () => {
      const site = document.querySelector('[data-testid="site-id-display"]');
      const siteText = (site?.textContent ?? "").trim();
      if (site && site.getClientRects().length > 0 && siteText && siteText !== "—") return true;
      return (
        !!document.querySelector('[data-testid="manual-site-input"]') ||
        !!document.querySelector('[data-testid="site-host"]') ||
        !!document.querySelector('[data-testid="site-description"]')
      );
    },
    { timeout: 15000, description: "扩展 popup 自动站点状态" },
  );
  const rawSite = (await text(page, "site-id-display"))?.trim() ?? "";
  return {
    siteId: rawSite === "—" ? "" : rawSite,
    host: (await maybeText(page, "site-host").catch(() => null)) ?? "",
    needsConfirmation: await exists(page, "site-confirm-note", { visible: true }),
    manualMode: await exists(page, "manual-site-input", { visible: true }),
    description: (await maybeText(page, "site-description").catch(() => null)) ?? "",
  };
}

async function extPopupGenerate(page, master) {
  if (await exists(page, "site-confirm", { visible: true })) {
    await clickTestId(page, "site-confirm", { viaDom: true });
    await sleep(50);
  }
  if (await exists(page, "clear-result", { visible: true })) {
    await clickTestId(page, "clear-result", { viaDom: true }).catch(() => {});
    await sleep(30);
  }
  const prevError = (await maybeText(page, "ext-error").catch(() => null)) ?? "";
  await setInputValue(page, "master-input", master);
  await clickTestId(page, "generate-button", { viaDom: true });
  await extWaitOutcome(page, "popup 自动站点", { prevError });
  return readExtPassword(page);
}

function tabUrlMatches(targetUrl, wantedUrl, { internal = false } = {}) {
  if (internal) return String(targetUrl).startsWith(wantedUrl);
  try {
    const a = new URL(targetUrl);
    const b = new URL(wantedUrl);
    return a.origin === b.origin && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return targetUrl === wantedUrl;
  }
}

/* ------------------------------ 主流程 ------------------------------ */

async function main() {
  const args = parseArgs(process.argv);
  PWA_BASE_URL = args.pwaTarget === "online" ? args.onlineUrl : null;
  const outPath = path.resolve(REPO_ROOT, args.out);
  const outDir = path.dirname(outPath);
  ensureDir(outDir);
  ensureDir(path.join(outDir, "tmp"));
  const extensionDist = path.resolve(REPO_ROOT, args.extensionDist);
  if (!existsSync(path.join(extensionDist, "manifest.json"))) {
    throw new Error(`扩展 dist 不存在或缺少 manifest.json：${extensionDist}`);
  }

  const results = {
    schemaVersion: 1,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    extensionDist,
    onlineUrl: args.onlineUrl,
    pwaTarget: args.pwaTarget,
    pwaBaseUrl: PWA_BASE_URL,
    localBuildMeta: readLocalBuildMeta(),
    browsers: [],
    sections: {},
    cases: [],
    environment: {},
  };
  const { runCase } = makeRunner(results);

  const globalA = await buildGlobalA();
  const globalAText = jsonText(globalA);
  const exceptionB = buildExceptionBDoc();
  const goldenDefaultsValue = goldenDefaults();

  const s5 = JSON.parse(
    readFileSync(path.join(REPO_ROOT, "validation", "stage1", "reference", "vectors", "s5_ui_vectors.json"), "utf8"),
  ).cases;
  const s5ById = new Map(s5.map((item) => [item.id, item]));

  const browsers = args.browser === "both" ? ["chrome", "edge"] : [args.browser];
  results.browsers = browsers;

  const matrixCases = [
    {
      id: "GV-001",
      name: "冻结黄金向量 GV-001（全局配置 A + 普通表单）",
      kind: "form",
      profileDoc: globalA,
      site: "example.com",
      master: GOLDEN_MASTER,
      expected: GOLDEN_PASSWORD,
    },
    ...s5.map((item) => ({
      id: item.id,
      name: `S5 独立参考向量 ${item.id}（例外参数文件）`,
      kind: "exception",
      input: item.input,
      expected: item.password,
    })),
    {
      id: "FORM-REV7-UNICODE",
      name: "普通表单账号/轮换/Unicode 主密码（S5-REV-7 独立参考值）",
      kind: "form",
      profileDoc: globalA,
      site: "example.com",
      master: s5ById.get("S5-REV-7-UNICODE").input.masterPassword,
      account: "用户@例子",
      revision: 7,
      expected: s5ById.get("S5-REV-7-UNICODE").password,
    },
    {
      id: "FORM-MASTER-WS",
      name: "普通表单主密码首尾空白保留（与无空白版本输出不同）",
      kind: "form_master_pair",
      profileDoc: globalA,
      site: "example.com",
      master: "  测试主密码-🔐  ",
      pairedMaster: "测试主密码-🔐",
    },
    {
      id: "FORM-MASTER-COMBINING",
      name: "普通表单主密码组合字符按协议 NFC 归一（NFC/NFD 等价）",
      kind: "form_master_pair",
      profileDoc: globalA,
      site: "example.com",
      master: "e\u0301xample-密码-🔐",
      pairedMaster: "\u00e9xample-密码-🔐",
      sameDueToNfc: true,
    },
    {
      id: "EX-LEN1",
      name: "例外参数边界：长度 1、mask=0",
      kind: "exception",
      input: {
        masterPassword: "test-only-master-🔒",
        profileSaltB64: GOLDEN_SALT_B64,
        siteId: "example.com",
        accountId: "",
        revision: 0,
        length: 1,
        charset: goldenDefaultsValue.charset,
        requiredMask: 0,
      },
    },
    {
      id: "EX-LEN128",
      name: "例外参数边界：长度 128、common72、mask=15",
      kind: "exception",
      input: {
        masterPassword: "test-only-master-🔒",
        profileSaltB64: GOLDEN_SALT_B64,
        siteId: "example.com",
        accountId: "",
        revision: 0,
        length: 128,
        charset: goldenDefaultsValue.charset,
        requiredMask: 15,
      },
    },
    {
      id: "EX-SITE-SPACES",
      name: "例外参数文件 Site ID 首尾空白原样保留",
      kind: "exception",
      input: {
        masterPassword: "test-only-master-🔒",
        profileSaltB64: GOLDEN_SALT_B64,
        siteId: "  exa mple.com  ",
        accountId: "",
        revision: 0,
        length: 16,
        charset: goldenDefaultsValue.charset,
        requiredMask: 15,
      },
    },
    {
      id: "EX-SITE-TRIMMED",
      name: "例外参数文件 Site ID 对照（无空白版本）",
      kind: "exception",
      input: {
        masterPassword: "test-only-master-🔒",
        profileSaltB64: GOLDEN_SALT_B64,
        siteId: "exa mple.com",
        accountId: "",
        revision: 0,
        length: 16,
        charset: goldenDefaultsValue.charset,
        requiredMask: 15,
      },
    },
    {
      id: "FORM-MANUAL-SITE",
      name: "普通手动 Site ID 与例外参数 Site ID 语义差异",
      kind: "form_manual_site",
      profileDoc: globalA,
      site: "  exa mple.com  ",
      master: GOLDEN_MASTER,
    },
  ];

  async function runMatrixForBrowser(browser) {
    const pwaResults = new Map();
    const extResults = new Map();
    const extMeta = {};
    results.sections.matrix = results.sections.matrix ?? {};
    // PWA 本地生产构建：逐用例生成。
    let pwa = null;
    try {
      pwa = await startTargetPwa(browser);
      results.environment.pwa = results.environment.pwa ?? {};
      results.environment.pwa[browser] = {
        browserName: browser,
        browserVersion: pwa.browserVersion,
        executablePath: pwa.executablePath,
        targetUrl: pwa.targetUrl,
        buildMeta: await pwa.buildMeta().catch(() => null),
      };
      await pwa.importGlobalText(globalAText, { expectedFingerprint: GOLDEN_FINGERPRINT });
      for (const item of matrixCases) {
        if (item.kind === "form" || item.kind === "form_master_pair" || item.kind === "form_manual_site") {
          const rule = { preset: "common72", length: 16, allowedClicks: [] };
          if (item.kind === "form_master_pair") {
            const first = await pwaGenerateNormal(pwa, { site: item.site, master: item.master, rule });
            const second = await pwaGenerateNormal(pwa, { site: item.site, master: item.pairedMaster, rule });
            pwaResults.set(item.id, { first, second });
          } else if (item.kind === "form_manual_site") {
            const pw = await pwaGenerateNormal(pwa, { site: item.site, master: item.master, rule });
            // 记录 PWA 普通表单导出时已 trim 的 Site ID。
            const exported = await pwa.exportExceptionForForm({ site: item.site, rule });
            pwaResults.set(item.id, { password: pw, exportedSiteId: exported.parsed?.siteId ?? null });
          } else {
            const pw = await pwaGenerateNormal(pwa, {
              site: item.site,
              master: item.master,
              account: item.account ?? "",
              revision: item.revision ?? 0,
              rule,
            });
            pwaResults.set(item.id, pw);
          }
        } else if (item.kind === "exception") {
          const doc = makeExceptionDoc(item.input);
          const pw = await pwaImportExceptionGenerate(pwa, doc, item.input.masterPassword);
          pwaResults.set(item.id, pw);
        }
      }
    } catch (error) {
      throw new Error(`PWA 本地矩阵失败：${error.message}`);
    } finally {
      await pwa?.close().catch(() => {});
    }

    // 扩展：从正式解压 dist 加载，导入全局配置 A，逐用例生成。
    let session = null;
    let optionsPage = null;
    let generatorPage = null;
    try {
      session = await launchExtensionBrowser({ browser, dist: extensionDist, headless: false });
      extMeta.browserName = session.browserName;
      extMeta.browserVersion = session.browserVersion;
      extMeta.executablePath = session.executablePath;
      extMeta.extensionId = session.extensionId;
      optionsPage = await extOpenOptions(session);
      await extImportGlobal(optionsPage, globalA, { expectedFingerprint: GOLDEN_FINGERPRINT });
      generatorPage = await extOpenGenerator(session);
      let currentProfile = (await extStore(optionsPage)).store.profile;
      assertEqual(currentProfile.fingerprint, GOLDEN_FINGERPRINT, "扩展导入全局配置 A 指纹");
      for (const item of matrixCases) {
        if (item.kind === "form" || item.kind === "form_master_pair" || item.kind === "form_manual_site") {
          if (item.kind === "form_master_pair") {
            const first = await extGenerateNormal(generatorPage, { site: item.site, master: item.master });
            const second = await extGenerateNormal(generatorPage, { site: item.site, master: item.pairedMaster });
            extResults.set(item.id, { first, second });
          } else if (item.kind === "form_manual_site") {
            const pw = await extGenerateNormal(generatorPage, { site: item.site, master: item.master });
            extResults.set(item.id, { password: pw });
          } else {
            const pw = await extGenerateNormal(generatorPage, {
              site: item.site,
              master: item.master,
              account: item.account ?? "",
              revision: item.revision ?? 0,
            });
            extResults.set(item.id, pw);
          }
        } else if (item.kind === "exception") {
          const doc = makeExceptionDoc(item.input);
          const pw = await extImportExceptionGenerate(generatorPage, doc, item.input.masterPassword);
          extResults.set(item.id, pw);
        }
      }
    } catch (error) {
      throw new Error(`扩展矩阵失败：${error.message}`);
    } finally {
      await generatorPage?.close().catch(() => {});
      await optionsPage?.close().catch(() => {});
      await session?.close().catch(() => {});
    }

    results.environment[`extension-${browser}`] = extMeta;
    results.sections.matrix[browser] = {
      pwa: Object.fromEntries(pwaResults),
      extension: Object.fromEntries(extResults),
    };

    for (const item of matrixCases) {
      await runCase(
        `MATRIX-${item.id}`,
        item.name,
        async () => {
          const p = pwaResults.get(item.id);
          const e = extResults.get(item.id);
          const evidence = { pwa: p, extension: e, expected: item.expected ?? null };
          if (item.kind === "form_master_pair") {
            assert(p && e, "缺少 PWA 或扩展成对结果");
            assertEqual(p.first, e.first, `${item.id} 第一组 PWA/扩展密码`);
            assertEqual(p.second, e.second, `${item.id} 第二组 PWA/扩展密码`);
            if (item.sameDueToNfc) {
              assert(p.first === p.second, `${item.id} 主密码组合字符未按冻结协议 NFC 归一`);
            } else {
              assert(p.first !== p.second, `${item.id} 主密码首尾空白被错误 trim`);
            }
            return {
              evidence: {
                ...evidence,
                differsFromPairedVariant: !item.sameDueToNfc,
                sameDueToNfc: !!item.sameDueToNfc,
              },
            };
          }
          if (item.kind === "form_manual_site") {
            assert(p && e, "缺少 PWA 或扩展结果");
            assertEqual(p.password, e.password, "手动 Site ID 普通表单 PWA/扩展密码");
            assertEqual(p.exportedSiteId, "exa mple.com", "PWA 普通表单导出 Site ID 应 trim");
            // 例外参数原样保留 Site ID，应与手动 trim 后输出不同。
            const pEx = await runCase(
              `PAIR-${item.id}-EXCEPTION`,
              "手动 Site ID trim 与例外参数保留空白对照",
              async () => {
                const doc = makeExceptionDoc({
                  masterPassword: item.master,
                  profileSaltB64: GOLDEN_SALT_B64,
                  siteId: "  exa mple.com  ",
                  accountId: "",
                  revision: 0,
                  length: 16,
                  charset: goldenDefaultsValue.charset,
                  requiredMask: 15,
                });
                const local = await startTargetPwa(browser);
                let pwaEx;
                try {
                  pwaEx = await pwaImportExceptionGenerate(local, doc, item.master);
                } finally {
                  await local.close().catch(() => {});
                }
                // 扩展侧由后续在线/方案 B 测试重复校验；此处对比 PWA 例外结果与手动 trim 结果。
                assert(pwaEx !== p.password, "例外参数 Site ID 空白被错误 trim（输出与手动 trim 相同）");
                return { evidence: { pwaException: pwaEx, pwaManualTrimmed: p.password } };
              },
            );
            return { evidence: { ...evidence, exceptionCompare: pEx.status } };
          }
          assertEqual(p, e, `${item.id} PWA/扩展密码`);
          if (item.expected) assertEqual(p, item.expected, `${item.id} 与冻结/独立参考值`);
          return { evidence };
        },
        { browser },
      );
    }
  }

  for (const browser of browsers) {
    if (args.only.includes("matrix") || args.only.includes("all")) {
      await runCase(`MATRIX-SESSION-${browser}`, `PWA/扩展矩阵会话（${browser}）`, async () => {
        await runMatrixForBrowser(browser);
        return { evidence: { browser, matrixCaseCount: matrixCases.length } };
      }, { browser });
    }
  }

  // 线上 PWA 验证（使用真实线上站点；只记录真实元数据，不修改线上部署）。
  if (args.only.includes("online") || args.only.includes("all")) {
    if (args.skipOnline) {
      await runCase("ONLINE-SKIPPED", "线上 PWA 验证已跳过", async () => ({ status: "NOT TESTED", reason: "--skip-online" }));
    } else {
      await runCase("ONLINE-VALIDATION", "线上 PWA 版本、黄金向量与配置导入", async () => {
        const online = await startPwaSession({
          repoRoot: REPO_ROOT,
          headless: true,
          baseUrl: args.onlineUrl,
        });
        try {
          const meta = await online.buildMeta();
          results.environment.onlinePwa = {
            targetUrl: online.targetUrl,
            browserVersion: online.browserVersion,
            buildMeta: meta,
          };
          assert(meta?.version, "线上 build-meta.json 缺少 version");
          const expectedVersion = results.localBuildMeta?.version ?? APP_VERSION;
          assertEqual(meta.version, expectedVersion, "线上/本地版本");
          // 无活动配置：直接用完整参数文件（GV-001）独立生成。
          const goldenDoc = makeExceptionDoc({
            masterPassword: GOLDEN_MASTER,
            profileSaltB64: GOLDEN_SALT_B64,
            siteId: "example.com",
            accountId: "",
            revision: 0,
            length: 16,
            charset: goldenDefaultsValue.charset,
            requiredMask: 15,
          });
          const noProfileBefore = await online.page.evaluate(() => {
            const el = document.querySelector('[data-testid="no-profile"]');
            return !!el && el.getClientRects().length > 0;
          });
          assert(noProfileBefore, "线上 PWA 新会话应无全局配置");
          const exPw = await pwaImportExceptionGenerate(online, goldenDoc, GOLDEN_MASTER);
          assertEqual(exPw, GOLDEN_PASSWORD, "线上 PWA 无配置例外参数复现 GV-001");
          await waitForTestId(online.page, "no-profile", { timeout: 10000, visible: false });
          // 导入全局配置并生成 GV-001。
          await online.importGlobalText(globalAText, { expectedFingerprint: GOLDEN_FINGERPRINT });
          const gp = await pwaGenerateNormal(online, {
            site: "example.com",
            master: GOLDEN_MASTER,
            rule: { preset: "common72", length: 16, allowedClicks: [] },
          });
          assertEqual(gp, GOLDEN_PASSWORD, "线上 PWA 全局配置 A 复现 GV-001");
          const exported = await online.exportGlobal();
          const semanticOk = sameSemantic(exported.parsed, globalA);
          assert(semanticOk, "线上 PWA 导出配置与导入配置语义不一致");
          return {
            evidence: {
              targetUrl: online.targetUrl,
              version: meta.version,
              buildId: meta.buildId ?? meta.v1BuildId ?? null,
              source: meta.source ?? null,
              buildMeta: meta,
              noProfileExceptionGv001: exPw,
              globalConfigGv001: gp,
              exportedSemanticMatches: true,
            },
          };
        } finally {
          await online.close().catch(() => {});
        }
      });
    }
  }

  let activeBrowser = "chrome";
  const runBrowserCase = (id, name, fn) => runCase(`${id}-${activeBrowser}`, name, fn, { browser: activeBrowser });

  // 全局配置双向互操作与完整参数双向互操作。
  if (args.only.includes("config") || args.only.includes("all")) {
    for (const browser of browsers) {
      activeBrowser = browser;
    await runBrowserCase("CONFIG-ROUNDTRIP-PWA-TO-EXT", "PWA 创建配置 → 扩展导入 → PWA 往返（两轮）", async () => {
      // 第一轮：PWA 创建随机 Salt 全局配置 → 扩展导入 → 扩展导出 → PWA 导入。
      const pwa1 = await startTargetPwa(browser);
      let pwaCreate;
      let pwaGlobal1;
      try {
        await pwa1.createProfile();
        const rule = { preset: "common72", length: 16, allowedClicks: [] };
        pwaCreate = await pwaGenerateNormal(pwa1, { site: "example.com", master: GOLDEN_MASTER, rule });
        pwaGlobal1 = (await pwa1.exportGlobal()).parsed;
      } finally {
        await pwa1.close().catch(() => {});
      }
      assert(pwaGlobal1?.profile?.saltB64, "PWA 创建配置后导出失败");
      const fp1 = pwaGlobal1.profile.fingerprint;

      const ext1 = await launchExtensionBrowser({ browser, dist: extensionDist, headless: false });
      let ext1Options;
      let extGlobal2;
      let ext1Pw;
      try {
        ext1Options = await extOpenOptions(ext1);
        await extImportGlobal(ext1Options, pwaGlobal1, { expectedFingerprint: fp1 });
        const extGen = await extOpenGenerator(ext1);
        try {
          ext1Pw = await extGenerateNormal(extGen, { site: "example.com", master: GOLDEN_MASTER });
        } finally {
          await extGen.close().catch(() => {});
        }
        extGlobal2 = (await extExportGlobal(ext1Options)).parsed;
      } finally {
        await ext1Options?.close().catch(() => {});
        await ext1.close().catch(() => {});
      }
      assertEqual(ext1Pw, pwaCreate, "扩展导入 PWA 配置后 GV-001 密码");
      assert(sameSemantic(extGlobal2, pwaGlobal1), "扩展导出配置与 PWA 配置语义不一致");

      const pwa2 = await startTargetPwa(browser);
      let pwa2Pw;
      let pwaGlobal3;
      try {
        await pwa2.importGlobalText(jsonText(extGlobal2), { expectedFingerprint: fp1 });
        pwa2Pw = await pwaGenerateNormal(pwa2, {
          site: "example.com",
          master: GOLDEN_MASTER,
          rule: { preset: "common72", length: 16, allowedClicks: [] },
        });
        pwaGlobal3 = (await pwa2.exportGlobal()).parsed;
      } finally {
        await pwa2.close().catch(() => {});
      }
      assertEqual(pwa2Pw, pwaCreate, "PWA 从扩展往返导入后密码");
      assert(sameSemantic(pwaGlobal3, pwaGlobal1), "PWA 第二轮导出配置语义不一致");

      const ext2 = await launchExtensionBrowser({ browser, dist: extensionDist, headless: false });
      let ext2Options;
      let ext2Pw;
      try {
        ext2Options = await extOpenOptions(ext2);
        await extImportGlobal(ext2Options, pwaGlobal3, { expectedFingerprint: fp1 });
        const extGen = await extOpenGenerator(ext2);
        try {
          ext2Pw = await extGenerateNormal(extGen, { site: "example.com", master: GOLDEN_MASTER });
        } finally {
          await extGen.close().catch(() => {});
        }
      } finally {
        await ext2Options?.close().catch(() => {});
        await ext2.close().catch(() => {});
      }
      assertEqual(ext2Pw, pwaCreate, "扩展第二轮导入后密码");
      return {
        evidence: {
          pwaCreateFingerprint: fp1,
          firstPassword: pwaCreate,
          extRoundtripPassword: ext1Pw,
          pwaRoundtripPassword: pwa2Pw,
          extSecondRoundtripPassword: ext2Pw,
          semanticStable: true,
        },
      };
    });

    await runBrowserCase("CONFIG-ROUNDTRIP-EXT-TO-PWA", "扩展创建配置 → PWA 导入 → 扩展往返（两轮）", async () => {
      const ext1 = await launchExtensionBrowser({ browser, dist: extensionDist, headless: false });
      let ext1Options;
      let extCreate;
      let extGlobal1;
      try {
        ext1Options = await extOpenOptions(ext1);
        const store = await extCreateProfile(ext1Options);
        extCreate = store.profile;
        extGlobal1 = (await extExportGlobal(ext1Options)).parsed;
        const gen = await extOpenGenerator(ext1);
        try {
          extCreate.password = await extGenerateNormal(gen, { site: "example.com", master: GOLDEN_MASTER });
        } finally {
          await gen.close().catch(() => {});
        }
      } finally {
        await ext1Options?.close().catch(() => {});
        await ext1.close().catch(() => {});
      }
      assert(extGlobal1?.profile?.saltB64, "扩展创建配置后导出失败");
      const fp = extGlobal1.profile.fingerprint;

      const pwa1 = await startTargetPwa(browser);
      let pwa1Pw;
      let pwaGlobal2;
      try {
        await pwa1.importGlobalText(jsonText(extGlobal1), { expectedFingerprint: fp });
        pwa1Pw = await pwaGenerateNormal(pwa1, {
          site: "example.com",
          master: GOLDEN_MASTER,
          rule: { preset: "common72", length: 16, allowedClicks: [] },
        });
        pwaGlobal2 = (await pwa1.exportGlobal()).parsed;
      } finally {
        await pwa1.close().catch(() => {});
      }
      assertEqual(pwa1Pw, extCreate.password, "PWA 导入扩展配置后密码");
      assert(sameSemantic(pwaGlobal2, extGlobal1), "PWA 导出配置与扩展配置语义不一致");

      const ext2 = await launchExtensionBrowser({ browser, dist: extensionDist, headless: false });
      let ext2Options;
      let ext2Pw;
      let extGlobal3;
      try {
        ext2Options = await extOpenOptions(ext2);
        await extImportGlobal(ext2Options, pwaGlobal2, { expectedFingerprint: fp });
        extGlobal3 = (await extExportGlobal(ext2Options)).parsed;
        const gen = await extOpenGenerator(ext2);
        try {
          ext2Pw = await extGenerateNormal(gen, { site: "example.com", master: GOLDEN_MASTER });
        } finally {
          await gen.close().catch(() => {});
        }
      } finally {
        await ext2Options?.close().catch(() => {});
        await ext2.close().catch(() => {});
      }
      assertEqual(ext2Pw, extCreate.password, "扩展第二轮导入后密码");
      assert(sameSemantic(extGlobal3, extGlobal1), "扩展第二轮导出配置语义不一致");

      const pwa2 = await startTargetPwa(browser);
      let pwa2Pw;
      try {
        await pwa2.importGlobalText(jsonText(extGlobal3), { expectedFingerprint: fp });
        pwa2Pw = await pwaGenerateNormal(pwa2, {
          site: "example.com",
          master: GOLDEN_MASTER,
          rule: { preset: "common72", length: 16, allowedClicks: [] },
        });
      } finally {
        await pwa2.close().catch(() => {});
      }
      assertEqual(pwa2Pw, extCreate.password, "PWA 第二轮导入后密码");
      return {
        evidence: {
          extensionCreateFingerprint: fp,
          createdPassword: extCreate.password,
          pwaRoundtripPassword: pwa1Pw,
          extRoundtripPassword: ext2Pw,
          pwaSecondRoundtripPassword: pwa2Pw,
          semanticStable: true,
        },
      };
    });

    await runBrowserCase("CONFIG-INVALID-REJECT", "非法全局配置被两端拒绝且不覆盖现有配置", async () => {
      const invalidText = "{ this is not valid json";
      const pwa = await startTargetPwa(browser);
      let pwaError = "";
      try {
        await pwa.importGlobalText(globalAText, { expectedFingerprint: GOLDEN_FINGERPRINT });
        try {
          await pwa.importGlobalText(invalidText);
        } catch (error) {
          pwaError = error.message;
        }
        assert(/导入全局配置失败|JSON|schema|格式|解析/.test(pwaError), `PWA 非法导入错误文案不可识别：${pwaError}`);
        const fpAfter = await pwa.fingerprint();
        assertEqual(fpAfter.replace(/\s/g, ""), GOLDEN_FINGERPRINT.replace(/\s/g, ""), "PWA 非法导入后指纹被改动");
        const store = await pwaStore(pwa.page);
        assert(store?.profile?.saltB64 === GOLDEN_SALT_B64, "PWA 非法导入后 Salt 被改动");
      } finally {
        await pwa.close().catch(() => {});
      }

      const ext = await launchExtensionBrowser({ browser, dist: extensionDist, headless: false });
      let options;
      let extError = "";
      try {
        options = await extOpenOptions(ext);
        await extImportGlobal(options, globalA, { expectedFingerprint: GOLDEN_FINGERPRINT });
        const before = JSON.stringify((await extStore(options)).store);
        const fixture = path.join(outDir, "tmp", "invalid-global.json");
        writeFileSync(fixture, invalidText, "utf8");
        await uploadFileToTestId(options, "import-global-file", fixture);
        await waitForFunction(
          options,
          () => {
            const el = document.querySelector('[data-testid="ext-error"]');
            return !!el && el.getClientRects().length > 0 && (el.textContent ?? "").trim().length > 0;
          },
          { timeout: 15000, description: "扩展显示非法全局配置错误" },
        );
        extError = (await maybeText(options, "ext-error")) ?? "";
        const after = JSON.stringify((await extStore(options)).store);
        assertEqual(after, before, "扩展非法导入后存储被改动");
        assertEqual((await extStore(options)).store.profile.fingerprint, GOLDEN_FINGERPRINT, "扩展非法导入后指纹");
      } finally {
        await options?.close().catch(() => {});
        await ext.close().catch(() => {});
      }
      return { evidence: { pwaError, extensionError: extError, pwaStoreUnchanged: true, extensionStoreUnchanged: true } };
    });

    await runBrowserCase("EXCEPTION-ROUNDTRIP-BIDIRECTIONAL", "完整生成参数 PWA↔扩展双向导入导出（含特殊 Site ID）", async () => {
      // PWA 普通表单生成并导出当前参数；扩展导入并复现；扩展再导出，PWA 例外模式导入复现。
      const pwa1 = await startTargetPwa(browser);
      let pwaFormPw;
      let pwaExported;
      try {
        await pwa1.importGlobalText(globalAText, { expectedFingerprint: GOLDEN_FINGERPRINT });
        const rule = { preset: "common72", length: 20, allowedClicks: [] };
        await pwa1.setAccountRevision({ account: "acct-7", revision: 7 });
        pwaFormPw = await pwa1.generateManual({ site: "  exa mple.com  ", master: GOLDEN_MASTER, rule });
        pwaExported = await pwa1.exportExceptionForForm({
          site: "  exa mple.com  ",
          account: "acct-7",
          revision: 7,
          rule,
        });
      } finally {
        await pwa1.close().catch(() => {});
      }
      assert(pwaExported?.parsed?.siteId === "exa mple.com", `PWA 普通表单导出 Site ID 未 trim：${pwaExported?.parsed?.siteId}`);
      const pwaDoc = pwaExported.parsed;

      const ext = await launchExtensionBrowser({ browser, dist: extensionDist, headless: false });
      let extOptions;
      let extPw;
      let extExportedDoc;
      let extStoreBefore;
      let extStoreAfter;
      try {
        extOptions = await extOpenOptions(ext);
        extStoreBefore = JSON.stringify((await extStore(extOptions)).store);
        await extImportGlobal(extOptions, globalA, { expectedFingerprint: GOLDEN_FINGERPRINT });
        extStoreBefore = JSON.stringify((await extStore(extOptions)).store);
        const gen = await extOpenGenerator(ext);
        try {
          extPw = await extImportExceptionGenerate(gen, pwaDoc, GOLDEN_MASTER, { keepActive: true });
          assert(await exists(gen, "exception-badge", { visible: true }), "扩展导入完整参数后未处于例外模式");
          const downloaded = await captureDownload(gen, () => clickTestId(gen, "exception-export", { viaDom: true }));
          extExportedDoc = JSON.parse(downloaded.text);
          await clickTestId(gen, "exception-exit", { viaDom: true });
          await waitForTestIdGone(gen, "exception-badge", { timeout: 10000 }).catch(() => {});
        } finally {
          await gen.close().catch(() => {});
        }
        extStoreAfter = JSON.stringify((await extStore(extOptions)).store);
      } finally {
        await extOptions?.close().catch(() => {});
        await ext.close().catch(() => {});
      }
      assertEqual(extPw, pwaFormPw, "扩展导入 PWA 完整参数生成的密码");
      assertEqual(extExportedDoc?.siteId, "exa mple.com", "扩展导出完整参数 Site ID");
      assertEqual(extStoreAfter, extStoreBefore, "导入完整参数意外修改扩展全局配置");
      assert(!JSON.stringify(extExportedDoc).includes("masterPassword"), "导出完整参数包含主密码");

      const pwa2 = await startTargetPwa(browser);
      let pwa2Pw;
      let pwa2Store;
      try {
        await pwa2.importGlobalText(globalAText, { expectedFingerprint: GOLDEN_FINGERPRINT });
        const storeBefore = JSON.stringify(await pwaStore(pwa2.page));
        pwa2Pw = await pwaImportExceptionGenerate(pwa2, extExportedDoc, GOLDEN_MASTER);
        pwa2Store = JSON.stringify(await pwaStore(pwa2.page));
        assertEqual(pwa2Store, storeBefore, "PWA 导入完整参数意外修改全局存储");
      } finally {
        await pwa2.close().catch(() => {});
      }
      assertEqual(pwa2Pw, pwaFormPw, "PWA 导入扩展导出的完整参数复现密码");

      // 例外参数中的首尾空白保持原样：独立于手动 trim 语义。
      const spacesDoc = makeExceptionDoc({
        masterPassword: GOLDEN_MASTER,
        profileSaltB64: GOLDEN_SALT_B64,
        siteId: "  exa mple.com  ",
        accountId: "",
        revision: 0,
        length: 16,
        charset: goldenDefaultsValue.charset,
        requiredMask: 15,
      });
      const trimmedDoc = makeExceptionDoc({
        masterPassword: GOLDEN_MASTER,
        profileSaltB64: GOLDEN_SALT_B64,
        siteId: "exa mple.com",
        accountId: "",
        revision: 0,
        length: 16,
        charset: goldenDefaultsValue.charset,
        requiredMask: 15,
      });
      const pwa3 = await startTargetPwa(browser);
      let exPw;
      let trimPw;
      try {
        await pwa3.importGlobalText(globalAText, { expectedFingerprint: GOLDEN_FINGERPRINT });
        exPw = await pwaImportExceptionGenerate(pwa3, spacesDoc, GOLDEN_MASTER);
        const before = JSON.stringify(await pwaStore(pwa3.page));
        trimPw = await pwaImportExceptionGenerate(pwa3, trimmedDoc, GOLDEN_MASTER);
        assert(exPw !== trimPw, "完整参数 Site ID 首尾空白被错误 trim");
        assertEqual(JSON.stringify(await pwaStore(pwa3.page)), before, "完整参数导入后 PWA 全局存储被改动");
      } finally {
        await pwa3.close().catch(() => {});
      }
      return {
        evidence: {
          pwaFormPassword: pwaFormPw,
          extensionImportedPassword: extPw,
          pwaImportedExtensionPassword: pwa2Pw,
          exportedSiteId: extExportedDoc?.siteId,
          whitespacePreserved: true,
          activeGlobalUnchanged: true,
        },
      };
    });
    }
  }

  // 双 Salt 方案 B 与持久化边界。
  if (args.only.includes("schemeB") || args.only.includes("all")) {
    for (const browser of browsers) {
      activeBrowser = browser;
    await runBrowserCase("SCHEME-B-PWA-AND-EXT", "双 Salt 方案 B：A 保持、B 临时不落盘", async () => {
      const bSite = "  exa mple.com  ";
      const pwa = await startTargetPwa(browser);
      let pwaA1;
      let pwaB;
      let pwaA2;
      let pwaStoreAfterB;
      try {
        await pwa.importGlobalText(globalAText, { expectedFingerprint: GOLDEN_FINGERPRINT });
        const rule = { preset: "common72", length: 16, allowedClicks: [] };
        pwaA1 = await pwaGenerateNormal(pwa, { site: "example.com", master: GOLDEN_MASTER, rule });
        assertEqual(pwaA1, GOLDEN_PASSWORD, "PWA 方案 B 前 A 密码");
        await pwaImportExceptionGenerate(pwa, exceptionB, GOLDEN_MASTER);
        // 读取 B 结果需要进入例外再生成一次并保持模式。
        await pwaEnsureExceptionPanel(pwa);
        await setInputValue(pwa.page, "exception-json", jsonText(exceptionB));
        await setInputValue(pwa.page, "master-input", GOLDEN_MASTER);
        await clickTestId(pwa.page, "exception-generate", { viaDom: true });
        await waitPwaOutcome(pwa.page, "方案 B");
        pwaB = await readPwaPassword(pwa.page);
        pwaStoreAfterB = JSON.stringify(await pwaStore(pwa.page));
        assert(!pwaStoreAfterB.includes(OTHER_SALT_B64), "PWA 将例外参数 Salt B 持久化");
        assert(!pwaStoreAfterB.includes(bSite), "PWA 将例外参数 Site ID 持久化");
        assert(await exists(pwa.page, "exception-badge", { visible: true }), "PWA 应处于 B 例外模式");
        await clickTestId(pwa.page, "exception-exit", { viaDom: true });
        await waitForTestIdGone(pwa.page, "exception-badge", { timeout: 10000 }).catch(() => {});
        pwaA2 = await pwaGenerateNormal(pwa, { site: "example.com", master: GOLDEN_MASTER, rule });
        assertEqual(pwaA2, pwaA1, "PWA 退出 B 后 A 密码改变");
        const fpAfter = (await pwa.fingerprint()).replace(/\s/g, "");
        assert(fpAfter.includes(GOLDEN_FINGERPRINT), "PWA 退出 B 后配置指纹改变");
      } finally {
        await pwa.close().catch(() => {});
      }

      const ext = await launchExtensionBrowser({ browser, dist: extensionDist, headless: false });
      let options;
      let gen;
      let extA1;
      let extB;
      let extA2;
      let extReopenA;
      let extStorageAfterB;
      try {
        options = await extOpenOptions(ext);
        await extImportGlobal(options, globalA, { expectedFingerprint: GOLDEN_FINGERPRINT });
        gen = await extOpenGenerator(ext);
        extA1 = await extGenerateNormal(gen, { site: "example.com", master: GOLDEN_MASTER });
        assertEqual(extA1, GOLDEN_PASSWORD, "扩展方案 B 前 A 密码");
        extB = await extImportExceptionGenerate(gen, exceptionB, GOLDEN_MASTER);
        extStorageAfterB = JSON.stringify((await extStore(options)).storage);
        assert(!extStorageAfterB.includes(OTHER_SALT_B64), "扩展将例外参数 Salt B 持久化");
        assert(!extStorageAfterB.includes(bSite), "扩展将例外参数 Site ID 持久化");
        extA2 = await extGenerateNormal(gen, { site: "example.com", master: GOLDEN_MASTER });
        assertEqual(extA2, extA1, "扩展退出 B 后 A 密码改变");
        await gen.close().catch(() => {});
        gen = await extOpenGenerator(ext);
        assert(!(await exists(gen, "exception-badge", { visible: true })), "扩展重新打开后仍保留例外模式");
        assertEqual(await extGenerateNormal(gen, { site: "example.com", master: GOLDEN_MASTER }), extA1, "扩展重开后 A 密码");
        extReopenA = extA1;
      } finally {
        await gen?.close().catch(() => {});
        await options?.close().catch(() => {});
        await ext.close().catch(() => {});
      }
      assertEqual(pwaB, extB, "PWA/扩展方案 B 密码");
      assert(pwaB !== pwaA1, "方案 B 密码意外等于 A");
      return {
        evidence: {
          saltA: GOLDEN_SALT_B64,
          saltB: OTHER_SALT_B64,
          pwaA1,
          pwaB,
          pwaA2,
          extA1,
          extB,
          extA2,
          extReopenA,
          saltBNotPersisted: true,
          siteBThemed: bSite,
        },
      };
    });

    await runBrowserCase("SCHEME-B-NO-ACTIVE-PROFILE", "无活动全局配置时，完整参数 B 独立生成且不落盘", async () => {
      const pwa = await startTargetPwa(browser);
      let pwaB;
      let pwaStoreText;
      try {
        assert(await exists(pwa.page, "no-profile", { visible: false }), "PWA 新会话存在全局配置");
        await pwaEnsureExceptionPanel(pwa);
        await setInputValue(pwa.page, "exception-json", jsonText(exceptionB));
        await setInputValue(pwa.page, "master-input", GOLDEN_MASTER);
        await clickTestId(pwa.page, "exception-generate", { viaDom: true });
        await waitPwaOutcome(pwa.page, "无活动配置 B");
        pwaB = await readPwaPassword(pwa.page);
        pwaStoreText = JSON.stringify(await pwaStore(pwa.page));
        assertEqual(pwaStoreText, "null", "PWA 无配置例外生成后出现持久化全局配置");
        await clickTestId(pwa.page, "exception-exit", { viaDom: true });
        await waitForTestIdGone(pwa.page, "exception-json", { timeout: 10000 }).catch(() => {});
        assert(await exists(pwa.page, "no-profile", { visible: false }), "PWA 退出例外后未回到无配置状态");
      } finally {
        await pwa.close().catch(() => {});
      }

      const ext = await launchExtensionBrowser({ browser, dist: extensionDist, headless: false });
      let options;
      let gen;
      let extB;
      let storeText;
      try {
        options = await extOpenOptions(ext);
        const initial = await extStore(options);
        assertEqual(initial.store?.profile ?? null, null, "扩展新会话存在全局配置");
        gen = await extOpenGenerator(ext);
        extB = await extImportExceptionGenerate(gen, exceptionB, GOLDEN_MASTER);
        storeText = JSON.stringify((await extStore(options)).storage);
        assert(!storeText.includes(OTHER_SALT_B64), "扩展无配置例外生成后持久化 Salt B");
        await gen.close().catch(() => {});
        gen = await extOpenGenerator(ext);
        assert(!(await exists(gen, "exception-badge", { visible: true })), "扩展无配置例外模式被保留");
        assert(await exists(gen, "no-profile", { visible: false }), "扩展无配置例外退出后未显示无配置");
      } finally {
        await gen?.close().catch(() => {});
        await options?.close().catch(() => {});
        await ext.close().catch(() => {});
      }
      assertEqual(pwaB, extB, "无活动配置时 PWA/扩展例外 B 密码");
      assert(extB !== GOLDEN_PASSWORD, "无配置例外 B 密码意外等于 GV-001");
      return { evidence: { pwaB, extB, pwaNoStore: true, extensionNoProfile: true } };
    });
    }
  }

  // 域名 / 自动站点 Site ID 与最终密码交叉验证。
  if (args.only.includes("domain") || args.only.includes("all")) {
    const hostServer = await startHostServer("127.0.0.1");
    try {
      const ingressPort = hostServer.port;
      const normalCases = [
        {
          id: "DOMAIN-BASIC-URL",
          url: `http://example.com:${ingressPort}/path/page?q=1#frag`,
          expectedSiteId: "example.com",
          expectedConfirm: false,
          expectedPassword: GOLDEN_PASSWORD,
        },
        {
          id: "DOMAIN-SUBDOMAIN",
          url: `http://login.example.com:${ingressPort}/a`,
          expectedSiteId: "example.com",
          expectedConfirm: false,
          expectedPassword: GOLDEN_PASSWORD,
        },
        {
          id: "DOMAIN-MULTI-SUFFIX",
          url: `http://a.b.example.co.uk:${ingressPort}/`,
          expectedSiteId: "example.co.uk",
          expectedConfirm: false,
        },
        {
          id: "DOMAIN-PRIVATE-SUFFIX",
          url: `http://alice.github.io:${ingressPort}/x`,
          expectedSiteId: "alice.github.io",
          expectedConfirm: false,
        },
        {
          id: "DOMAIN-IDN-UNICODE",
          url: `http://bücher.de:${ingressPort}/u`,
          expectedSiteId: "xn--bcher-kva.de",
          expectedConfirm: false,
        },
        {
          id: "DOMAIN-IDN-PUNYCODE",
          url: `http://xn--bcher-kva.de:${ingressPort}/u`,
          expectedSiteId: "xn--bcher-kva.de",
          expectedConfirm: false,
          samePasswordAs: "DOMAIN-IDN-UNICODE",
        },
        {
          id: "DOMAIN-LOCALHOST",
          url: `http://localhost:${ingressPort}/a`,
          expectedSiteId: "localhost",
          expectedConfirm: false,
        },
        {
          id: "DOMAIN-IPV4",
          url: `http://127.0.0.1:${ingressPort}/ip`,
          expectedSiteId: "127.0.0.1",
          expectedConfirm: true,
        },
        {
          id: "DOMAIN-IPV6-MAPPED",
          url: `http://[::ffff:127.0.0.1]:${ingressPort}/ip`,
          expectedSiteId: "[::ffff:7f00:1]",
          expectedConfirm: true,
        },
        {
          id: "DOMAIN-UPPERCASE",
          url: `http://EXAMPLE.COM:${ingressPort}/A?B`,
          expectedSiteId: "example.com",
          expectedConfirm: false,
          expectedPassword: GOLDEN_PASSWORD,
        },
        {
          id: "DOMAIN-PUBLIC-SUFFIX-ITSELF",
          url: `http://co.uk:${ingressPort}/`,
          expectedSiteId: "co.uk",
          expectedConfirm: true,
        },
        {
          id: "DOMAIN-UNKNOWN-SUFFIX",
          url: `http://internalhost.invalid:${ingressPort}/`,
          expectedSiteId: "internalhost.invalid",
          expectedConfirm: true,
        },
      ];
      for (const browser of browsers) {
        await runCase(
          `${browser}:DOMAIN-SITE-ID-AND-PASSWORD`,
          "自动站点 Site ID 与最终密码一致性（PWA 自动规则 ↔ 扩展 activeTab popup）",
          async () => {
            const pwa = await startTargetPwa(browser);
            const pwaRows = new Map();
            try {
              await pwa.importGlobalText(globalAText, { expectedFingerprint: GOLDEN_FINGERPRINT });
              for (const item of normalCases) {
                const state = await pwaAutoSite(pwa, item.url);
                assertEqual(state.siteId, item.expectedSiteId, `PWA 自动站点 ${item.url}`);
                assertEqual(
                  state.needsConfirmation,
                  item.expectedConfirm,
                  `PWA 站点确认提示 ${item.url}`,
                );
                const generated = await pwaAutoGenerate(pwa, { url: item.url, master: GOLDEN_MASTER });
                if (item.expectedPassword) {
                  assertEqual(generated.password, item.expectedPassword, `PWA ${item.id} 独立已知密码`);
                }
                if (item.samePasswordAs) {
                  assertEqual(
                    generated.password,
                    pwaRows.get(item.samePasswordAs)?.password,
                    `PWA ${item.id} 与 ${item.samePasswordAs} 密码`,
                  );
                }
                pwaRows.set(item.id, {
                  siteId: state.siteId,
                  needsConfirmation: state.needsConfirmation,
                  password: generated.password,
                });
              }
              // 受限协议不能自动识别站点：PWA 输入 chrome://version 应无自动 Site ID。
              const pwaRestricted = await pwaAutoSite(pwa, "chrome://version");
              assertEqual(pwaRestricted.siteId, "", "PWA 对 chrome://version 错误给出自动 Site ID");
              pwaRows.set("RESTRICTED", pwaRestricted);
            } finally {
              await pwa.close().catch(() => {});
            }

            const ext = await launchExtensionBrowser({
              browser,
              dist: extensionDist,
              headless: false,
              extraArgs: ["--no-proxy-server", "--host-resolver-rules=MAP * 127.0.0.1"],
            });
            const extRows = new Map();
            let options;
            let restrictedMethod = "triggerAction";
            let restricted = null;
            try {
              options = await extOpenOptions(ext);
              await extImportGlobal(options, globalA, { expectedFingerprint: GOLDEN_FINGERPRINT });
              await options.close().catch(() => {});
              options = null;
              for (const item of normalCases) {
                const opened = await openActionPopupOnUrl(ext, item.url);
                try {
                  const state = await extPopupSite(opened.popupPage);
                  assertEqual(state.siteId, item.expectedSiteId, `扩展 popup 自动站点 ${item.url}`);
                  assertEqual(
                    state.needsConfirmation,
                    item.expectedConfirm,
                    `扩展 popup 站点确认提示 ${item.url}`,
                  );
                  const password = await extPopupGenerate(opened.popupPage, GOLDEN_MASTER);
                  const pwaRow = pwaRows.get(item.id);
                  assertEqual(password, pwaRow.password, `${item.id} PWA/扩展自动站点密码`);
                  if (item.expectedPassword) {
                    assertEqual(password, item.expectedPassword, `${item.id} 独立已知密码`);
                  }
                  if (item.samePasswordAs) {
                    assertEqual(password, extRows.get(item.samePasswordAs)?.password, `${item.id} 与 ${item.samePasswordAs} 扩展密码`);
                  }
                  extRows.set(item.id, {
                    siteId: state.siteId,
                    needsConfirmation: state.needsConfirmation,
                    password,
                  });
                } finally {
                  await opened.cleanup();
                }
              }

              // 浏览器内部页 / 无法读取 URL 的 popup 降级：优先真实 action popup。
              try {
                const opened = await openActionPopupOnUrl(ext, "chrome://version");
                try {
                  restricted = await extPopupSite(opened.popupPage);
                } finally {
                  await opened.cleanup();
                }
              } catch (error) {
                restrictedMethod = `popup-page-fallback（chrome://version triggerAction 失败：${error.message}）`;
                const popup = await openExtensionPage(ext.browser, ext.extensionId, "popup.html");
                try {
                  await waitForTestId(popup, "popup-page", { timeout: 20000 });
                  restricted = await extPopupSite(popup);
                } finally {
                  await popup.close().catch(() => {});
                }
              }
              assert(restricted.manualMode, "扩展在受限页面未降级为手动输入模式");
              assert(!restricted.siteId, "扩展在受限页面错误给出自动 Site ID");
              assert(
                restricted.description.includes("无法") || restricted.description.includes("不支持") || restricted.description.includes("手动"),
                `扩展受限页面未给出说明：${restricted.description}`,
              );
            } finally {
              await options?.close().catch(() => {});
              await ext.close().catch(() => {});
            }
            return {
              evidence: {
                cases: normalCases.map((item) => ({
                  id: item.id,
                  url: item.url,
                  pwa: pwaRows.get(item.id),
                  extension: extRows.get(item.id),
                })),
                restricted: {
                  pwaSiteId: pwaRows.get("RESTRICTED")?.siteId,
                  extension: restricted,
                  extensionMethod: restrictedMethod,
                },
                ipv6AddressNote:
                  "本环境 ::1 回环连接被拒绝（Node fetch EACCES / Chrome ERR_CONNECTION_REFUSED），使用 IPv4 映射 IPv6 地址 [::ffff:127.0.0.1]（WHATWG 规范化后为 [::ffff:7f00:1]）验证 IPv6 字面量与确认语义。",
              },
            };
          },
          { browser },
        );
      }
    } finally {
      await hostServer.close().catch(() => {});
    }
  }

  results.finishedAt = new Date().toISOString();
  results.summary = {
    total: results.cases.length,
    pass: results.cases.filter((item) => item.status === "PASS").length,
    fail: results.cases.filter((item) => item.status === "FAIL").length,
    notTested: results.cases.filter((item) => item.status === "NOT TESTED").length,
  };
  writeFileSync(outPath, jsonText(results), "utf8");
  console.log(`[cross] 结果：${outPath}；PASS=${results.summary.pass} FAIL=${results.summary.fail} NOT TESTED=${results.summary.notTested}`);
  if (results.summary.fail > 0) process.exitCode = 1;
}

export {
  extOpenOptions,
  extOpenGenerator,
  extWaitOutcome,
  extGenerateNormal,
  extImportExceptionGenerate,
  extStore,
  extImportGlobal,
  readExtPassword,
  openActionPopupOnUrl,
  extPopupSite,
  extPopupGenerate,
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[cross] 致命错误：${error?.stack ?? error}`);
    process.exitCode = 1;
  });
}
