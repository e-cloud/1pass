/**
 * V1 PWA 跨端辅助：通过真实生产 UI（dist/v1）导入配置、生成密码、导入/导出全局配置。
 *
 * 仅用于与扩展做真实 UI 对比，不用 Node 参考实现冒充 PWA 结果。
 * 启动方式：scripts/serve-dist.mjs 的 startServer 提供 dist/v1；puppeteer-core 有头/无头均可。
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "../../lib/browser.mjs";
import { resolveBrowserExecutable } from "../../lib/extension-browser.mjs";
import { startServer } from "../../serve-dist.mjs";
import {
  captureDownload,
  clickTestId,
  exists,
  getInputValue,
  maybeText,
  setInputValue,
  sleep,
  text,
  waitForFunction,
  waitForTestId,
  waitForTestIdGone,
  waitForText,
  waitFor,
} from "../../lib/extension-browser.mjs";

export const PWA_REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** PWA 生产构建入口：仓库根 dist/v1/index.html。 */
export function pwaDistPath(repoRoot) {
  return path.join(repoRoot, "dist", "v1");
}

/** 启动前检查 dist/v1 是否存在，缺失时给出可直接执行的指令。 */
export function assertPwaBuild(repoRoot) {
  const indexPath = path.join(pwaDistPath(repoRoot), "index.html");
  if (!existsSync(indexPath)) {
    throw new Error(
      `未找到 PWA 生产构建：${indexPath}。\n` +
        "请先在仓库根目录运行 `npm run build`（生成 dist/v1），再运行扩展 E2E 测试；" +
        "测试脚本不会自动改仓库构建产物。",
    );
  }
  return indexPath;
}

async function clearGenerated(page) {
  if (await exists(page, "clear-result", { visible: false })) {
    await clickTestId(page, "clear-result", { viaDom: true });
    await waitForTestIdGone(page, "generated-password", { timeout: 5000 }).catch(() => {});
  }
}

async function waitGeneratedPassword(page, label) {
  try {
    await waitForFunction(
      page,
      () => {
        const el = document.querySelector('[data-testid="generated-password"]');
        return Boolean(el) && el.getClientRects().length > 0 && (el.textContent ?? "").trim().length > 0;
      },
      { timeout: 60000, description: `PWA ${label} 生成结果` },
    );
  } catch (error) {
    const err =
      (await maybeText(page, "exception-error").catch(() => null)) ||
      (await maybeText(page, "generate-error").catch(() => null));
    throw new Error(`PWA ${label} 未生成结果${err ? `：${err}` : ""}（${error.message}）`);
  }
}

/** 读取并揭示当前结果密码，读取后重新遮蔽，避免明文长期留在 DOM。 */
async function readGeneratedPassword(page) {
  const initial = await text(page, "generated-password");
  let visible = initial;
  if (initial.includes("•")) {
    await clickTestId(page, "toggle-visibility", { viaDom: true });
    await waitForFunction(
      page,
      () => {
        const el = document.querySelector('[data-testid="generated-password"]');
        return Boolean(el) && !(el.textContent ?? "").includes("•");
      },
      { timeout: 5000, description: "PWA 显示密码" },
    );
    visible = await text(page, "generated-password");
  }
  if (visible.length === 0) throw new Error("PWA generated-password 为空");
  if (await exists(page, "toggle-visibility", { visible: false })) {
    const stillVisible = await text(page, "generated-password");
    if (!stillVisible.includes("•")) {
      await clickTestId(page, "toggle-visibility", { viaDom: true });
      await waitForFunction(
        page,
        () => {
          const el = document.querySelector('[data-testid="generated-password"]');
          return Boolean(el) && (el.textContent ?? "").includes("•");
        },
        { timeout: 5000, description: "PWA 重新遮蔽密码" },
      ).catch(() => {});
    }
  }
  return visible;
}

async function ensureManualMode(page) {
  if (!(await exists(page, "site-id-manual", { visible: true }))) {
    await clickTestId(page, "site-edit-toggle", { viaDom: true });
    await waitForTestId(page, "site-id-manual", { timeout: 10000 });
  }
}

async function ensurePolicyEditorOpen(page) {
  if (!(await exists(page, "policy-editor"))) {
    await clickTestId(page, "policy-toggle", { viaDom: true });
    await waitForTestId(page, "policy-editor", { timeout: 10000, visible: false });
  }
}

async function applyRule(page, rule) {
  await ensurePolicyEditorOpen(page);
  await clickTestId(page, `preset-${rule.preset}`, { viaDom: true });
  await sleep(40);
  await setInputValue(page, "policy-length", String(rule.length));
  for (const key of rule.allowedClicks) {
    await clickTestId(page, `class-${key}-allowed`, { viaDom: true });
  }
  await sleep(40);
}

async function startSession({ repoRoot, headless = true, baseUrl = null, distRoot = null, browser = "chrome" } = {}) {
  let server = null;
  let targetUrl = "";
  if (baseUrl) {
    targetUrl = new URL("v1/", baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`).toString();
  } else {
    assertPwaBuild(repoRoot);
    const root = distRoot ? path.resolve(repoRoot, distRoot) : path.join(repoRoot, "dist");
    const indexPath = path.join(root, "v1", "index.html");
    if (!existsSync(indexPath)) {
      throw new Error(
        `未找到 PWA 生产构建：${indexPath}。\n` +
          "请先在仓库根目录运行 `npm run build`（生成 dist/v1），或通过 distRoot 指定已构建的站点根目录。",
      );
    }
    server = await startServer({ root, port: 0 });
    targetUrl = `${server.url}/v1/`;
  }
  let launched = null;
  let page = null;
  const consoleErrors = [];
  try {
    if (!["chrome", "edge"].includes(browser)) throw new Error(`不支持的 PWA 浏览器：${browser}`);
    const executablePath = resolveBrowserExecutable(browser);
    launched = await launchBrowser({ executablePath, headless });
    page = await launched.browser.newPage();
    page.on("pageerror", (error) => consoleErrors.push(String(error?.stack ?? error)));
    await page.goto(targetUrl, { waitUntil: "networkidle0", timeout: 60000 });
    await page.waitForSelector('[data-testid="generate-panel"], [data-testid="settings-panel"]', {
      timeout: 30000,
    });
  } catch (error) {
    await page?.close().catch(() => {});
    await launched?.browser.close().catch(() => {});
    await server?.close().catch(() => {});
    throw new Error(`启动 PWA 失败：${error.message}`);
  }

  async function ensureGenerateView() {
    if (await exists(page, "generate-panel")) return;
    if (await exists(page, "back-button", { visible: true })) {
      await clickTestId(page, "back-button", { viaDom: true });
      await waitForTestId(page, "generate-panel", { timeout: 15000 });
      return;
    }
    await waitForTestId(page, "generate-panel", { timeout: 15000 });
  }

  async function ensureSettingsView() {
    if (await exists(page, "settings-panel")) return;
    await clickTestId(page, "settings-button", { viaDom: true });
    await waitForTestId(page, "settings-panel", { timeout: 15000 });
  }

  async function fingerprint() {
    await ensureSettingsView();
    return text(page, "profile-fingerprint");
  }

  /**
   * 通过设置页真实 UI 导入全局配置文本。
   * 注意：PwaSession 设计为每个新启动会话只导入一次，避免旧提示文案干扰等待。
   */
  async function importGlobalText(globalText, { expectedFingerprint = null } = {}) {
    await ensureSettingsView();
    const beforeResult = await maybeText(page, "global-import-result").catch(() => null);
    const beforeError = await maybeText(page, "global-import-error").catch(() => null);
    await setInputValue(page, "global-import-text", globalText);
    await clickTestId(page, "global-import-button", { viaDom: true });
    try {
      await waitForFunction(
        page,
        ({ previousResult, previousError, want }) => {
          const errorEl = document.querySelector('[data-testid="global-import-error"]');
          const resultEl = document.querySelector('[data-testid="global-import-result"]');
          const errorText = (errorEl?.textContent ?? "").trim();
          const resultText = (resultEl?.textContent ?? "").trim();
          if (errorText && errorText !== previousError) return { kind: "error", message: errorText };
          const fpEl = document.querySelector('[data-testid="profile-fingerprint"]');
          const fp = (fpEl?.textContent ?? "").trim();
          if (resultEl && (resultText !== (previousResult ?? "") || (want && fp === want))) {
            return { kind: "ok", message: resultText };
          }
          return false;
        },
        { timeout: 20000, description: "PWA 导入全局配置结果" },
        { previousResult: beforeResult, previousError: beforeError, want: expectedFingerprint },
      ).then(async (handle) => {
        const outcome = await handle.jsonValue();
        if (outcome.kind === "error") throw new Error(`PWA 导入全局配置失败：${outcome.message}`);
        return outcome;
      });
    } catch (error) {
      const errText = await maybeText(page, "global-import-error").catch(() => null);
      throw new Error(`PWA 导入全局配置失败${errText ? `：${errText}` : ""}（${error.message}）`);
    }
    if (expectedFingerprint) {
      await waitForText(page, "profile-fingerprint", expectedFingerprint, { timeout: 15000 });
    }
    return text(page, "profile-fingerprint");
  }

  async function exportGlobal() {
    await ensureSettingsView();
    const downloaded = await captureDownload(page, () => clickTestId(page, "export-global", { viaDom: true }));
    let parsed = null;
    try {
      parsed = JSON.parse(downloaded.text);
    } catch {
      // 由调用方校验。
    }
    return { ...downloaded, parsed };
  }

  async function generateManual({ site, master, rule = null }) {
    await ensureGenerateView();
    if (await exists(page, "no-profile", { visible: false })) {
      throw new Error("PWA 当前没有全局配置，无法执行手动生成");
    }
    await ensureManualMode(page);
    await setInputValue(page, "site-id-manual", site);
    if (rule) await applyRule(page, rule);
    await clearGenerated(page);
    await setInputValue(page, "master-input", master);
    await clickTestId(page, "generate-button", { viaDom: true });
    await waitGeneratedPassword(page, `手动站点 ${JSON.stringify(site)}`);
    return readGeneratedPassword(page);
  }

  async function ensureAccountEditorOpen() {
    if (!(await exists(page, "account-input"))) {
      await clickTestId(page, "account-toggle", { viaDom: true });
      await waitForTestId(page, "account-input", { timeout: 10000, visible: false });
    }
  }

  /** 在当前普通表单中设置账号与轮换编号（与 auto/manual 站点模式解耦）。 */
  async function setAccountRevision({ account = null, revision = null } = {}) {
    if (account === null && revision === null) return;
    await ensureGenerateView();
    await ensureAccountEditorOpen();
    if (account !== null) await setInputValue(page, "account-input", String(account));
    if (revision !== null) await setInputValue(page, "revision-input", String(revision));
  }

  /** 创建新的随机 Salt 全局配置（PWA 页面真实按钮）。 */
  async function createProfile() {
    await ensureGenerateView();
    if (!(await exists(page, "no-profile", { visible: false }))) {
      throw new Error("PWA 已存在全局配置，不能再用 create-profile 覆盖");
    }
    await clickTestId(page, "create-profile", { viaDom: true });
    await waitForTestIdGone(page, "no-profile", { timeout: 15000 });
    await waitForTestId(page, "site-input", { timeout: 15000, visible: false });
  }

  /** 退出例外模式（若当前不在例外模式则为空操作）。 */
  async function exitException() {
    await ensureGenerateView();
    if (await exists(page, "exception-exit", { visible: true })) {
      await clickTestId(page, "exception-exit", { viaDom: true });
      await waitForTestId(page, "exception-json", { timeout: 10000, visible: false }).catch(() => {});
    }
  }

  /** 普通表单配置参数并从 UI 导出完整参数文件（不进入例外模式）。 */
  async function exportExceptionForForm({ site, account = null, revision = null, rule = null }) {
    await ensureGenerateView();
    await exitException();
    await ensureManualMode(page);
    await setInputValue(page, "site-id-manual", site);
    if (account !== null || revision !== null) await setAccountRevision({ account, revision });
    if (rule) await applyRule(page, rule);
    const downloaded = await captureDownload(page, () =>
      clickTestId(page, "export-exception", { viaDom: true }),
    );
    let parsed = null;
    try {
      parsed = JSON.parse(downloaded.text);
    } catch {
      // 由调用方校验。
    }
    return { ...downloaded, parsed };
  }

  /** 读取站点根目录 build-meta.json（本地 dist 或线上 Pages）。 */
  async function buildMeta() {
    return page.evaluate(async () => {
      const url = new URL("../build-meta.json", location.href).toString();
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error(`build-meta HTTP ${response.status}`);
      return response.json();
    });
  }

  async function generateException({ exceptionText, master }) {
    await ensureGenerateView();
    if (!(await exists(page, "exception-json", { visible: true }))) {
      if (await exists(page, "open-exception", { visible: true })) {
        await clickTestId(page, "open-exception", { viaDom: true });
      } else if (await exists(page, "exception", { visible: true })) {
        await clickTestId(page, "exception", { viaDom: true });
      } else {
        throw new Error("PWA 找不到例外参数面板入口（open-exception / exception）");
      }
      await waitForTestId(page, "exception-json", { timeout: 10000 });
    }
    await clearGenerated(page);
    await setInputValue(page, "exception-json", exceptionText);
    await setInputValue(page, "master-input", master);
    await clickTestId(page, "exception-generate", { viaDom: true });
    await waitGeneratedPassword(page, "例外参数");
    const password = await readGeneratedPassword(page);
    if (await exists(page, "exception-exit", { visible: true })) {
      await clickTestId(page, "exception-exit", { viaDom: true });
    }
    return password;
  }

  async function close() {
    await page?.close().catch(() => {});
    await launched?.browser.close().catch(() => {});
    await server?.close().catch(() => {});
  }

  return {
    page,
    server,
    targetUrl,
    browser: launched.browser,
    executablePath: launched.executablePath,
    browserVersion: launched.version,
    consoleErrors,
    ensureGenerateView,
    ensureSettingsView,
    fingerprint,
    importGlobalText,
    exportGlobal,
    generateManual,
    generateException,
    setAccountRevision,
    createProfile,
    exitException,
    exportExceptionForForm,
    buildMeta,
    getExceptionTextareaValue: () => getInputValue(page, "exception-json").catch(() => null),
    close,
  };
}

/**
 * 启动 PWA 会话（顺序执行，绝不与扩展浏览器并行）。
 * @param {{repoRoot: string, headless?: boolean}} options
 */
export async function startPwaSession({ repoRoot, headless = true, baseUrl = null, distRoot = null, browser = "chrome" } = {}) {
  if (!repoRoot) throw new Error("startPwaSession 需要 repoRoot 参数");
  const session = await startSession({ repoRoot, headless, baseUrl, distRoot, browser });
  return session;
}
