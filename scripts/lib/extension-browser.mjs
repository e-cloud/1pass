/**
 * OnePass Chrome/Edge MV3 扩展自动化测试公共库。
 *
 * 设计要点（沿用阶段 0 实测结论）：
 * - 品牌版 Chrome 159 忽略 --load-extension，两端统一使用 pipe: true + CDP
 *   `Extensions.loadUnpacked` 加载扩展；绝不传 --load-extension /
 *   --disable-extensions-except，否则 Chrome 可能返回 net::ERR_BLOCKED_BY_CLIENT。
 * - 扩展没有 background，不能通过 service worker target 找扩展；
 *   扩展 ID 一律取自 loadUnpacked 返回值，并用 Extensions.getExtensions 核对。
 * - activeTab 只能通过 CDP `Extensions.triggerAction` 模拟工具栏触发；
 *   `chrome.action.openPopup()` 不会授予 activeTab。
 * - 物理工具栏点击、物理快捷键、原生文件对话框、真实下载 UI 属于人工验收。
 *
 * 本文件只依赖 Node 内置模块与根 node_modules 中的 puppeteer-core。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

/** 页面附加元数据的符号键，避免污染页面对象。 */
const PAGE_META = Symbol("onepass.extension.pageMeta");
const EXTENSION_BROWSER_NAMES = new Set(["chrome", "edge"]);

const BROWSER_CANDIDATES = {
  chrome: [
    process.env.CHROME_PATH,
    // Windows
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    // Linux
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    // macOS
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean),
  edge: [
    process.env.EDGE_PATH,
    // Windows
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    // Linux
    "/usr/bin/microsoft-edge",
    "/usr/bin/microsoft-edge-stable",
    "/opt/microsoft/msedge/msedge",
    // macOS
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ].filter(Boolean),
};

export const BROWSER_LABELS = { chrome: "Chrome", edge: "Edge" };

/** 简单的 Promise 超时包装。 */
export function withTimeout(promise, timeoutMs, message) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${message}（超时 ${timeoutMs}ms）`)), timeoutMs);
    }),
  ]);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 查找本机 Chrome/Edge 可执行文件；返回每个浏览器的路径与可读版本。
 * 环境变量 CHROME_PATH / EDGE_PATH 可覆盖候选路径。
 */
export function findBrowserExecutables() {
  const result = {};
  for (const name of EXTENSION_BROWSER_NAMES) {
    const overrideVar = name === "chrome" ? "CHROME_PATH" : "EDGE_PATH";
    const override = name === "chrome" ? process.env.CHROME_PATH : process.env.EDGE_PATH;
    let chosen = null;
    for (const candidate of BROWSER_CANDIDATES[name]) {
      if (existsSync(candidate)) {
        chosen = candidate;
        break;
      }
    }
    const overrideMissing = Boolean(override) && !existsSync(override);
    result[name] = {
      path: chosen,
      version: chosen ? readExecutableVersion(chosen) : null,
      checked: [...BROWSER_CANDIDATES[name]],
      overrideVar,
      overrideMissing,
    };
    if (overrideMissing) result[name].error = `${overrideVar}=${override} 指向的文件不存在`;
  }
  return result;
}

/** 取指定浏览器的可执行文件；不存在时给出明确错误与设置环境变量的提示。 */
export function resolveBrowserExecutable(browserName) {
  if (!EXTENSION_BROWSER_NAMES.has(browserName)) {
    throw new Error(`不支持的浏览器：${browserName}（仅支持 chrome / edge）`);
  }
  const all = findBrowserExecutables();
  const entry = all[browserName];
  if (!entry.path) {
    const envVar = entry.overrideVar;
    const candidates = entry.checked.map((item) => `  - ${item}`).join("\n");
    throw new Error(
      `未找到 ${BROWSER_LABELS[browserName]} 可执行文件${entry.error ? `（${entry.error}）` : ""}。` +
        `请设置环境变量 ${envVar} 指向浏览器可执行文件，或安装到以下候选位置：\n${candidates}`,
    );
  }
  return entry.path;
}

/**
 * 读取可执行文件的产品版本（Windows 读 VersionInfo；其他平台返回 null）。
 * 不启动浏览器，避免为读版本多开一个进程。
 */
export function readExecutableVersion(executablePath) {
  if (process.platform !== "win32") return null;
  const script =
    "$v=(Get-Item -LiteralPath $env:ONEPASS_BROWSER_EXE).VersionInfo; " +
    "if ($v.ProductVersion) { $v.ProductVersion } elseif ($v.FileVersion) { $v.FileVersion }";
  const commands = [
    ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]],
    ["pwsh", ["-NoProfile", "-NonInteractive", "-Command", script]],
  ];
  for (const [command, args] of commands) {
    try {
      const output = execFileSync(command, args, {
        encoding: "utf8",
        timeout: 8000,
        windowsHide: true,
        env: { ...process.env, ONEPASS_BROWSER_EXE: executablePath },
      }).trim();
      if (output) return output;
    } catch {
      // 换下一个 PowerShell；版本读取失败不阻断主流程。
    }
  }
  return null;
}

/** 生成扩展页面 URL；pagePath 形如 popup.html / options.html?a=1。 */
export function extensionPageUrl(extensionId, pagePath) {
  const clean = String(pagePath ?? "").replace(/^\/+/, "");
  return `chrome-extension://${extensionId}/${clean}`;
}

function ensureAbsoluteDist(distPath) {
  if (!distPath) throw new Error("缺少扩展目录参数 dist");
  const absolute = path.resolve(distPath);
  if (!existsSync(absolute)) throw new Error(`扩展目录不存在：${absolute}`);
  const manifestPath = path.join(absolute, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`扩展目录缺少 manifest.json：${absolute}`);
  }
  return absolute;
}

/** 递归删除测试临时 user-data-dir（带重试）；失败保留目录并返回错误。 */
function removeUserDataDir(dir) {
  let lastError = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
      if (!existsSync(dir)) return { removed: true, error: null };
    } catch (error) {
      lastError = error;
    }
    // 浏览器退出后文件句柄可能延迟释放。
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200 + attempt * 100);
  }
  return { removed: false, error: lastError ? String(lastError.message ?? lastError) : "目录仍存在" };
}

/**
 * 启动有头 Chrome/Edge，通过 CDP 加载未打包扩展。
 *
 * @param {object} options
 * @param {"chrome"|"edge"} [options.browser="chrome"]
 * @param {string} options.dist 扩展构建目录（建议绝对路径）
 * @param {boolean} [options.headless=false] 仅支持 false；扩展流程必须 headful
 * @param {string[]} [options.extraArgs] 追加参数（禁止 load-extension 类参数）
 * @param {string} [options.executablePath] 可覆盖浏览器可执行文件
 * @param {string} [options.userDataDir] 可覆盖临时用户目录（调用方负责清理）
 * @param {number} [options.timeoutMs=30000]
 */
export async function launchExtensionBrowser({
  browser: browserName = "chrome",
  dist,
  headless = false,
  extraArgs = [],
  executablePath: executableOverride,
  userDataDir: userDataDirOverride,
  timeoutMs = 30000,
} = {}) {
  if (!EXTENSION_BROWSER_NAMES.has(browserName)) {
    throw new Error(`不支持的浏览器：${browserName}（仅支持 chrome / edge）`);
  }
  if (headless !== false) {
    throw new Error("扩展验证必须使用有头模式（headless 不支持稳定的扩展加载/activeTab 验证）");
  }
  const distDir = ensureAbsoluteDist(dist);
  const args = [...extraArgs];
  const forbidden = args.filter((arg) =>
    /^--(load-extension|disable-extensions-except|headless)(=|$)/i.test(String(arg)),
  );
  if (forbidden.length > 0) {
    throw new Error(
      `启动参数包含扩展测试禁止的选项：${forbidden.join(" ")}；` +
        "扩展应通过 CDP Extensions.loadUnpacked 加载，且必须保持有头模式。",
    );
  }

  const executablePath = executableOverride
    ? path.resolve(executableOverride)
    : resolveBrowserExecutable(browserName);
  if (!existsSync(executablePath)) {
    throw new Error(`${BROWSER_LABELS[browserName]} 可执行文件不存在：${executablePath}`);
  }

  const label = BROWSER_LABELS[browserName];
  let userDataDir = null;
  let userDataDirOwned = false;
  if (userDataDirOverride) {
    userDataDir = path.resolve(userDataDirOverride);
  } else {
    userDataDir = mkdtempSync(path.join(os.tmpdir(), `onepass-extension-${browserName}-`));
    userDataDirOwned = true;
  }

  let browser = null;
  try {
    browser = await puppeteer.launch({
      executablePath,
      headless: false,
      // true 仅用于阻止 puppeteer 自动追加 --disable-extensions；不会传 --load-extension。
      enableExtensions: true,
      pipe: true,
      userDataDir,
      defaultViewport: null,
      args: [
        "--no-first-run",
        "--no-default-browser-check",
        "--lang=zh-CN",
        "--window-size=1280,900",
        ...args,
      ],
      timeout: timeoutMs,
      protocolTimeout: 180000,
    });
  } catch (error) {
    if (userDataDirOwned) removeUserDataDir(userDataDir);
    throw new Error(
      `启动 ${label} 失败：${error.message}\n浏览器：${executablePath}\n扩展目录：${distDir}`,
    );
  }

  let cdp = null;
  try {
    cdp = await browser.target().createCDPSession();
    const versionInfo = await cdp
      .send("Browser.getVersion")
      .catch(() => ({ product: null, userAgent: null }));
    const loaded = await withTimeout(
      cdp.send("Extensions.loadUnpacked", { path: distDir }),
      timeoutMs,
      `CDP Extensions.loadUnpacked 加载扩展`,
    );
    const extensionId = typeof loaded?.id === "string" ? loaded.id : null;
    if (!extensionId) {
      throw new Error(`Extensions.loadUnpacked 未返回扩展 ID：${JSON.stringify(loaded)}`);
    }
    // 用 Extensions.getExtensions 交叉核对，防止加载了别的目录或未真正加载。
    let extensions = [];
    try {
      const listed = await cdp.send("Extensions.getExtensions");
      extensions = Array.isArray(listed?.extensions) ? listed.extensions : [];
    } catch (error) {
      throw new Error(`Extensions.getExtensions 核对失败：${error.message}`);
    }
    const matched = extensions.find((item) => item?.id === extensionId);
    if (!matched) {
      const ids = extensions.map((item) => item?.id).join(", ") || "（空）";
      throw new Error(
        `扩展 ${extensionId} 已由 loadUnpacked 返回，但 Extensions.getExtensions 中不存在（已加载：${ids}）`,
      );
    }

    const browserVersion = await browser.version();
    const executableVersion = readExecutableVersion(executablePath);
    let closed = false;
    let cleanupResult = null;

    async function close() {
      if (closed) return cleanupResult ?? { userDataDir, removed: false, error: "已关闭" };
      closed = true;
      try {
        await cdp?.detach().catch(() => {});
      } catch {
        // 忽略会话已断开。
      }
      try {
        await withTimeout(browser.close(), 15000, `${label} browser.close()`);
      } catch {
        // 进程可能已退出；兜底强制终止，避免遗留 zombie。
        try {
          browser.process()?.kill();
        } catch {
          // 忽略。
        }
      }
      if (userDataDirOwned) {
        cleanupResult = removeUserDataDir(userDataDir);
        if (!cleanupResult.removed) {
          cleanupResult = {
            ...cleanupResult,
            userDataDir,
            note: `临时用户目录清理失败，已保留：${userDataDir}`,
          };
        }
      } else {
        cleanupResult = { userDataDir, removed: false, error: null, note: "调用方提供的用户目录，未自动删除" };
      }
      return cleanupResult;
    }

    return {
      browser,
      browserName,
      browserLabel: label,
      extensionId,
      executablePath,
      executableVersion,
      browserVersion,
      userAgent: versionInfo?.userAgent ?? null,
      product: versionInfo?.product ?? null,
      dist: distDir,
      userDataDir,
      cdp,
      extensions,
      extensionInfo: matched,
      close,
      get cleanup() {
        return cleanupResult;
      },
    };
  } catch (error) {
    try {
      await cdp?.detach().catch(() => {});
    } catch {
      // 忽略。
    }
    try {
      await browser?.close();
    } catch {
      try {
        browser?.process()?.kill();
      } catch {
        // 忽略。
      }
    }
    if (userDataDirOwned) removeUserDataDir(userDataDir);
    throw new Error(
      `${label} 加载扩展失败：${error.message}\n浏览器：${executablePath}\n扩展目录：${distDir}\n` +
        `浏览器版本：${browserVersionSafe(browser)}`,
    );
  }
}

function browserVersionSafe(browser) {
  return browser ? "已启动（退出前未完成版本读取时可能为空）" : "未启动";
}

/** 给页面挂上请求/控制台/页面错误跟踪；返回 meta 对象。 */
export function attachPageTracking(page, info = {}) {
  if (page[PAGE_META]) return page[PAGE_META];
  const meta = {
    ...info,
    requests: [],
    remoteRequests: [],
    failedRequests: [],
    consoleMessages: [],
    pageErrors: [],
    createdAt: new Date().toISOString(),
  };
  page.on("request", (request) => {
    const url = request.url();
    meta.requests.push(url);
    if (/^https?:\/\//i.test(url)) meta.remoteRequests.push(url);
  });
  page.on("requestfailed", (request) => {
    meta.failedRequests.push({ url: request.url(), error: request.failure()?.errorText ?? null });
  });
  page.on("console", (message) => {
    meta.consoleMessages.push({ type: message.type(), text: message.text() });
  });
  page.on("pageerror", (error) => {
    meta.pageErrors.push(String(error?.stack ?? error));
  });
  Object.defineProperty(page, PAGE_META, { value: meta, enumerable: false, configurable: true });
  return meta;
}

export function getPageMeta(page) {
  return page?.[PAGE_META] ?? null;
}

/**
 * 打开 chrome-extension:// 页面（直接标签页，不是 action popup）。
 * 页面会被挂上请求/控制台跟踪，可从 getPageMeta(page) 读取。
 *
 * @param {import("puppeteer-core").Browser} browser
 * @param {string} extensionId
 * @param {string} pagePath 例如 popup.html / options.html / generator.html
 * @param {{beforeNavigate?: (page:any)=>Promise<void>|void, waitUntil?: string, timeout?: number, bringToFront?: boolean}} [options]
 */
export async function openExtensionPage(browser, extensionId, pagePath, options = {}) {
  const { beforeNavigate, waitUntil = "domcontentloaded", timeout = 30000, bringToFront = false } = options;
  const url = extensionPageUrl(extensionId, pagePath);
  const page = await browser.newPage();
  attachPageTracking(page, { extensionId, pagePath, url });
  if (beforeNavigate) {
    try {
      await beforeNavigate(page);
    } catch (error) {
      await page.close().catch(() => {});
      throw new Error(`扩展页 beforeNavigate 钩子失败（${url}）：${error.message}`);
    }
  }
  try {
    await page.goto(url, { waitUntil, timeout });
  } catch (error) {
    await page.close().catch(() => {});
    throw new Error(`打开扩展页失败：${url}：${error.message}`);
  }
  if (bringToFront) await page.bringToFront().catch(() => {});
  return page;
}

/** 取标签页目标（过滤浏览器内部页/扩展页等）；默认只保留 http(s)/file 等真实页面。 */
export async function getTabTargets(cdp, { includeInternal = false } = {}) {
  const { targetInfos } = await cdp.send("Target.getTargets", {
    filter: [{ type: "tab" }, { exclude: true }],
  });
  const tabs = (targetInfos ?? []).filter((info) => info.type === "tab");
  if (includeInternal) return tabs;
  return tabs.filter((info) => {
    const url = info.url ?? "";
    return !/^(chrome|chrome-untrusted|devtools|edge|about|view-source|chrome-extension|extension):/i.test(url);
  });
}

/** 轮询等待某个 URL 的 tab 目标出现。 */
export async function waitForTabTarget(cdp, predicate, { timeout = 15000, description = "页面标签目标" } = {}) {
  const check = typeof predicate === "function" ? predicate : (info) => info.url === predicate;
  return waitFor(
    async () => {
      const tabs = await getTabTargets(cdp);
      return tabs.find((info) => check(info)) ?? null;
    },
    { timeout, description },
  );
}

/**
 * 通过 CDP Extensions.triggerAction 模拟工具栏 action（授予 activeTab、真实用户手势语义）。
 * @param {import("puppeteer-core").Browser} browser
 * @param {string} extensionId
 * @param {string} tabTargetId 来自 Target.getTargets 的 tab targetId（不是页面 target id）
 */
export async function triggerActionOnTab(browser, extensionId, tabTargetId, { timeout = 15000 } = {}) {
  const session = await browser.target().createCDPSession();
  try {
    await withTimeout(
      session.send("Extensions.triggerAction", { id: extensionId, targetId: tabTargetId }),
      timeout,
      "CDP Extensions.triggerAction",
    );
    return { ok: true, extensionId, tabTargetId };
  } finally {
    await session.detach().catch(() => {});
  }
}

/** 列出指向 popup.html 的 page 目标。 */
export function listPopupTargets(browser, extensionId) {
  const base = extensionPageUrl(extensionId, "popup.html");
  return browser.targets().filter((target) => {
    if (target.type() !== "page") return false;
    const url = target.url();
    return url === base || url.startsWith(`${base}?`) || url.startsWith(`${base}#`);
  });
}

/**
 * 查找已打开的 popup 目标；excludeTargets 用于排除既有页面（例如直接打开的 popup 标签页）。
 */
export function findPopupTarget(browser, extensionId, { excludeTargets = [] } = {}) {
  const excluded = new Set(excludeTargets);
  return listPopupTargets(browser, extensionId).find((target) => !excluded.has(target)) ?? null;
}

/** 轮询等待 popup 目标出现。 */
export async function waitForPopupTarget(
  browser,
  extensionId,
  { timeout = 15000, excludeTargets = [] } = {},
) {
  return waitFor(
    () => findPopupTarget(browser, extensionId, { excludeTargets }),
    { timeout, description: `扩展 ${extensionId} 的 popup.html 目标` },
  );
}

/** 序列化页面函数参数：适合 popup 测试里使用的原始值/普通对象。 */
function serializeEvaluateArgs(args) {
  return JSON.stringify(args ?? []);
}

/**
 * 为 action popup 目标创建 CDP 适配页。
 *
 * 品牌版 Chrome/Edge 的 action popup 是独立 page target，Puppeteer 的 target.page()
 * 在部分版本返回 null。这里直接用目标级 CDP 会话实现测试辅助层用到的页面子集，
 * 避免为了自动化而给正式扩展添加 background / 调试入口。
 */
async function createCdpTargetPage(target, extensionId = null, browser = null) {
  const targetBrowser = browser ?? (typeof target.browser === "function" ? target.browser() : null);
  let session = null;
  let closed = false;
  const ensureSession = async () => {
    if (!session) session = await target.createCDPSession();
    return session;
  };
  const evaluate = async (fn, ...args) => {
    const client = await ensureSession();
    const expression = `(async () => {
      const __args = ${serializeEvaluateArgs(args)};
      const __fn = (${fn.toString()});
      return await __fn(...__args);
    })()`;
    const response = await client.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: false,
    });
    if (response.exceptionDetails) {
      const detail =
        response.exceptionDetails.exception?.description ??
        response.exceptionDetails.text ??
        "页面求值异常";
      throw new Error(detail);
    }
    return response.result?.value;
  };
  const waitForFunction = async (fn, options = {}, ...args) => {
    const timeout = options?.timeout ?? 15000;
    const polling = typeof options?.polling === "number" ? options.polling : 100;
    const startedAt = Date.now();
    let lastError = null;
    while (Date.now() - startedAt < timeout) {
      try {
        const value = await evaluate(fn, ...args);
        if (value) return value;
        lastError = null;
      } catch (error) {
        lastError = error;
      }
      await sleep(polling);
    }
    throw new Error(
      lastError
        ? `等待页面条件超时（${timeout}ms）：${lastError.message}`
        : `等待页面条件超时（${timeout}ms）`,
    );
  };
  const waitForSelector = async (selector, options = {}) => {
    const timeout = options?.timeout ?? 15000;
    const needVisible = options?.visible === true;
    const needHidden = options?.hidden === true;
    await waitFor(
      async () => {
        const state = await evaluate(
          (sel, visible, hidden) => {
            const el = document.querySelector(sel);
            if (!el) return hidden ? true : false;
            const shown = el.getClientRects().length > 0;
            if (hidden) return !shown;
            return visible ? shown : true;
          },
          selector,
          needVisible,
          needHidden,
        );
        return state ? true : null;
      },
      {
        timeout,
        interval: 100,
        description: `selector ${selector}`,
      },
    );
    return true;
  };
  const $eval = async (selector, fn, ...args) => {
    const client = await ensureSession();
    const expression = `(async () => {
      const __el = document.querySelector(${JSON.stringify(selector)});
      if (!__el) throw new Error(${JSON.stringify(`未找到元素 ${selector}`)});
      const __args = ${serializeEvaluateArgs(args)};
      const __fn = (${fn.toString()});
      return await __fn(__el, ...__args);
    })()`;
    const response = await client.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: false,
    });
    if (response.exceptionDetails) {
      const detail =
        response.exceptionDetails.exception?.description ??
        response.exceptionDetails.text ??
        "页面求值异常";
      throw new Error(detail);
    }
    return response.result?.value;
  };
  const click = async (selector) => {
    await waitForSelector(selector, { timeout: 15000 });
    const rect = await evaluate(
      (sel) => {
        const el = document.querySelector(sel);
        if (!el) throw new Error(`未找到元素 ${sel}`);
        el.scrollIntoView({ block: "center", inline: "center" });
        const r = el.getBoundingClientRect();
        return {
          x: r.left + r.width / 2,
          y: r.top + r.height / 2,
          width: r.width,
          height: r.height,
        };
      },
      selector,
    );
    if (rect.width > 0 && rect.height > 0) {
      const client = await ensureSession();
      try {
        await client.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: rect.x,
          y: rect.y,
        });
        await client.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: rect.x,
          y: rect.y,
          button: "left",
          clickCount: 1,
        });
        await client.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: rect.x,
          y: rect.y,
          button: "left",
          clickCount: 1,
        });
        return;
      } catch {
        // 某些 popup 目标不接受 Input 域；退回 DOM click（不用于剪贴板用户手势断言）。
      }
    }
    await $eval(selector, (el) => {
      el.click();
    });
  };
  const focus = async (selector) => {
    await waitForSelector(selector, { timeout: 15000 });
    await $eval(selector, (el) => el.focus());
  };
  const close = async () => {
    if (closed) return;
    closed = true;
    const client = session;
    try {
      if (client) await client.send("Page.close");
    } catch {
      // 忽略关闭失败。
    }
    if (client) await client.detach().catch(() => {});
    session = null;
  };
  const adapter = {
    __isCdpPopupAdapter: true,
    target,
    on: () => adapter,
    off: () => adapter,
    evaluate,
    waitForFunction,
    waitForSelector,
    $eval,
    click,
    focus,
    close,
    isClosed: () => closed || (targetBrowser ? !targetBrowser.targets().includes(target) : false),
    url: () => target.url(),
    async title() {
      return evaluate(() => document.title);
    },
  };
  if (extensionId) attachPageTracking(adapter, { extensionId, pagePath: "popup.html", url: target.url() });
  return adapter;
}

/** 取 popup 目标对应的 Puppeteer Page（自动补挂页面跟踪）。 */
export async function getPopupPage(target, extensionId = null, browser = null) {
  let page = null;
  try {
    page = await target.page();
  } catch (error) {
    page = null;
  }
  if (!page) {
    return createCdpTargetPage(target, extensionId, browser);
  }
  if (extensionId) attachPageTracking(page, { extensionId, pagePath: "popup.html", url: page.url() });
  return page;
}

/**
 * 触发 action 后等待新的 popup 页面并返回 {target, page}。
 * beforeTargets 应包含触发前 browser.targets() 的快照，避免把直接打开的 popup 标签页误认成 action popup。
 */
export async function waitForNewPopupPage(
  browser,
  extensionId,
  { beforeTargets = [], timeout = 15000 } = {},
) {
  const target = await waitForPopupTarget(browser, extensionId, { timeout, excludeTargets: beforeTargets });
  const page = await getPopupPage(target, extensionId, browser);
  return { target, page };
}

/** 关闭目标（优先 page.close，失败用 CDP Page.close）。 */
export async function closePopupTarget(target) {
  let page = null;
  try {
    page = await target.page();
  } catch {
    page = null;
  }
  if (page) {
    await page.close().catch(() => {});
    return;
  }
  const session = await target.createCDPSession().catch(() => null);
  if (!session) return;
  try {
    await session.send("Page.close").catch(() => {});
  } finally {
    await session.detach().catch(() => {});
  }
}

/** 读取扩展页当前活动标签页 URL（需 activeTab 授权才能拿到）。 */
export async function getActiveTabUrlFromExtensionPage(page) {
  return page.evaluate(async () => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs[0]?.url ?? null;
  });
}

/**
 * 辅助函数：返回当前最后一个 http(s) 页面标签目标的 URL。
 * 说明：CDP 不直接暴露“哪个 tab 处于激活状态”，需要绝对判定时请在扩展页使用
 * getActiveTabUrlFromExtensionPage()，或与测试自己打开的 tab URL 对比。
 */
export async function getActivePageTargetUrl(cdp) {
  const tabs = await getTabTargets(cdp);
  return tabs.at(-1)?.url ?? null;
}

/* ------------------------------ CDP 网络/请求 ------------------------------ */

/** 给页面开启 CDP Network 域（供离线/阻断/请求追踪等用例使用）。 */
export async function enablePageNetwork(page) {
  const session = await page.createCDPSession();
  await session.send("Network.enable");
  return session;
}

/** 统计页面 meta 中所有远程 http(s) 请求。 */
export function remoteRequestsOf(page) {
  return getPageMeta(page)?.remoteRequests ?? [];
}

/* ------------------------------ 等待与 UI 辅助 ------------------------------ */

/** Node 侧轮询等待 predicate 返回真值。 */
export async function waitFor(predicate, { timeout = 15000, interval = 100, description = "条件" } = {}) {
  const startedAt = Date.now();
  let lastError = null;
  for (;;) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() - startedAt >= timeout) {
      throw new Error(
        `等待${description}超时（${timeout}ms）${lastError ? `：${lastError.message}` : ""}`,
      );
    }
    await sleep(interval);
  }
}

function testIdSelector(id) {
  if (typeof id !== "string" || id.length === 0) throw new Error(`testid 必须是非空字符串：${String(id)}`);
  return `[data-testid="${id}"]`;
}

/** 页面内等待条件；失败时带上中文说明。 */
export async function waitForFunction(page, fn, options = {}, ...args) {
  const { timeout = 15000, polling = 100, description = "页面条件" } = options;
  try {
    return await page.waitForFunction(fn, { timeout, polling }, ...args);
  } catch (error) {
    throw new Error(`等待${description}超时（${timeout}ms）：${error.message}`);
  }
}

/** 等待 testid 出现（默认要求可见）。 */
export async function waitForTestId(page, id, { timeout = 15000, visible = true } = {}) {
  const selector = testIdSelector(id);
  try {
    if (visible) {
      await page.waitForSelector(selector, { timeout, visible: true });
    } else {
      await page.waitForSelector(selector, { timeout });
    }
  } catch (error) {
    throw new Error(`等待 testid "${id}"${visible ? "可见" : "存在"}超时（${timeout}ms）：${error.message}`);
  }
}

/** 等待 testid 消失（不存在或不可见）。 */
export async function waitForTestIdGone(page, id, { timeout = 15000 } = {}) {
  const selector = testIdSelector(id);
  await waitForFunction(
    page,
    (sel) => {
      const el = document.querySelector(sel);
      if (!el) return true;
      return el.getClientRects().length === 0;
    },
    { timeout, description: `testid "${id}" 消失` },
    selector,
  );
}

/** 判断 testid 是否存在；visible=true 时要求可见。 */
export async function exists(page, id, { visible = false } = {}) {
  const selector = testIdSelector(id);
  return page.evaluate(
    ({ sel, needVisible }) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      if (!needVisible) return true;
      return el.getClientRects().length > 0;
    },
    { sel: selector, needVisible: visible },
  );
}

/** 读取 testid 的 textContent（trim）；不存在时抛错。 */
export async function text(page, id) {
  const selector = testIdSelector(id);
  const value = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    return el ? el.textContent : null;
  }, selector);
  if (value === null) throw new Error(`未找到 testid "${id}"`);
  return value.trim();
}

/** 读取 testid 文本；不存在时返回 null。 */
export async function maybeText(page, id) {
  const selector = testIdSelector(id);
  const value = await page.evaluate((sel) => document.querySelector(sel)?.textContent ?? null, selector);
  return value === null ? null : value.trim();
}

/** 等待 testid 文本满足包含或完全相等。 */
export async function waitForText(page, id, expected, { timeout = 15000, exact = false } = {}) {
  const selector = testIdSelector(id);
  await waitForFunction(
    page,
    ({ sel, want, isExact }) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      const actual = (el.textContent ?? "").trim();
      return isExact ? actual === want : actual.includes(want);
    },
    { timeout, description: `testid "${id}" 文本${exact ? "等于" : "包含"} ${JSON.stringify(expected)}` },
    { sel: selector, want: expected, isExact: exact },
  );
}

/**
 * 点击 testid。默认使用真实鼠标点击（可用于触发剪贴板用户手势）；viaDom=true 时用 DOM click。
 */
export async function clickTestId(page, id, { timeout = 15000, viaDom = false } = {}) {
  const selector = testIdSelector(id);
  if (viaDom) {
    await waitForSelectorExists(page, selector, timeout, id);
    const clicked = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      el.click();
      return true;
    }, selector);
    if (!clicked) throw new Error(`点击失败：未找到 testid "${id}"`);
    return;
  }
  try {
    await page.waitForSelector(selector, { timeout, visible: true });
    await page.click(selector);
  } catch (error) {
    throw new Error(`点击 testid "${id}" 失败：${error.message}`);
  }
}

async function waitForSelectorExists(page, selector, timeout, id) {
  try {
    await page.waitForSelector(selector, { timeout });
  } catch (error) {
    throw new Error(`等待 testid "${id}" 存在超时（${timeout}ms）：${error.message}`);
  }
}

/**
 * 给输入框/文本域赋值并触发 input/change 事件，确保 Vue v-model 更新。
 * 使用原生 value setter，避免页面中挂载的 setter 拦截与输入法/Unicode 干扰。
 */
export async function setInputValue(page, idOrSelector, value, { selector = false, timeout = 15000 } = {}) {
  const css = selector ? String(idOrSelector) : testIdSelector(idOrSelector);
  try {
    await page.waitForSelector(css, { timeout });
  } catch (error) {
    throw new Error(`等待输入控件 ${css} 存在超时（${timeout}ms）：${error.message}`);
  }
  const stringValue = value === null || value === undefined ? "" : String(value);
  const actual = await page.$eval(
    css,
    (el, nextValue) => {
      if (
        !(el instanceof HTMLInputElement) &&
        !(el instanceof HTMLTextAreaElement) &&
        !(el instanceof HTMLSelectElement)
      ) {
        throw new Error(`目标不是输入控件：${el.tagName}`);
      }
      let setter = null;
      if (el instanceof HTMLTextAreaElement) {
        setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      } else if (el instanceof HTMLInputElement) {
        setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      } else {
        setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
      }
      if (setter) setter.call(el, nextValue);
      else el.value = nextValue;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return el.value;
    },
    stringValue,
  );
  return actual;
}

/** 读取输入控件当前值。 */
export async function getInputValue(page, id, { selector = false } = {}) {
  const css = selector ? String(id) : testIdSelector(id);
  const value = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    return "value" in el ? el.value : null;
  }, css);
  if (value === null) throw new Error(`未找到输入控件 "testid ${id}"`);
  return value;
}

/** 聚焦 testid 控件（真实焦点，供 Enter/Tab/初始焦点断言使用）。 */
export async function focusTestId(page, id, { timeout = 15000 } = {}) {
  const selector = testIdSelector(id);
  try {
    await page.waitForSelector(selector, { timeout });
    await page.focus(selector);
    await page.evaluate((sel) => document.querySelector(sel)?.focus(), selector);
  } catch (error) {
    throw new Error(`聚焦 testid "${id}" 失败：${error.message}`);
  }
}

/** 取当前获得焦点的元素信息（供可访问性/初始焦点断言）。 */
export async function getActiveElementInfo(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return null;
    return {
      tag: el.tagName,
      testid: el.getAttribute("data-testid"),
      id: el.id,
      name: el.getAttribute("name"),
      ariaLabel: el.getAttribute("aria-label"),
    };
  });
}

/** 复制/下载需要的 Blob 捕获：patch URL.createObjectURL 与 HTMLAnchorElement.prototype.click。 */
export async function captureDownload(page, trigger, { timeout = 15000 } = {}) {
  await page.evaluate(() => {
    const state = (window.__onepassE2E ??= {});
    if (!state.origCreateObjectURL) state.origCreateObjectURL = URL.createObjectURL.bind(URL);
    if (!state.origAnchorClick) state.origAnchorClick = HTMLAnchorElement.prototype.click;
    state.blobs = new Map();
    state.downloads = [];
    URL.createObjectURL = (object) => {
      const url = state.origCreateObjectURL(object);
      state.blobs.set(url, object);
      return url;
    };
    HTMLAnchorElement.prototype.click = function patchedAnchorClick() {
      if (typeof this.href === "string" && this.href.startsWith("blob:")) {
        const entry = { name: this.download || "", href: this.href, text: null, error: null };
        state.downloads.push(entry);
        const blob = state.blobs.get(this.href);
        if (blob && typeof blob.text === "function") {
          blob.text().then(
            (content) => {
              entry.text = content;
            },
            (error) => {
              entry.error = String(error?.message ?? error);
            },
          );
        } else {
          entry.error = "未捕获到 Blob 对象";
        }
        return undefined;
      }
      return state.origAnchorClick.apply(this, arguments);
    };
  });
  await trigger();
  await waitForFunction(
    page,
    () => {
      const state = window.__onepassE2E;
      return Boolean(state) && state.downloads.length > 0 && state.downloads.every((item) => item.text !== null || item.error !== null);
    },
    { timeout, description: "下载（Blob）内容捕获" },
  );
  const downloads = await page.evaluate(() =>
    window.__onepassE2E.downloads.map((item) => ({
      name: item.name,
      href: item.href,
      text: item.text,
      error: item.error,
    })),
  );
  const last = downloads.at(-1);
  if (last.error) throw new Error(`下载内容捕获失败：${last.error}`);
  return { name: last.name, text: last.text, downloads };
}

/** 上传文件到指定 testid 的 input[type=file]（程序化，不等同系统原生文件选择框）。 */
export async function uploadFileToTestId(page, id, filePath, { timeout = 15000 } = {}) {
  const selector = testIdSelector(id);
  let input;
  try {
    input = await page.waitForSelector(selector, { timeout });
  } catch (error) {
    throw new Error(`等待文件输入 testid "${id}" 超时（${timeout}ms）：${error.message}`);
  }
  if (!input) throw new Error(`未找到文件输入 testid "${id}"`);
  const type = await input.evaluate((el) => el.getAttribute("type"));
  if (type !== "file") {
    await input.dispose().catch(() => {});
    throw new Error(`testid "${id}" 不是 input[type=file]（实际 type=${type}）`);
  }
  await input.uploadFile(path.resolve(filePath));
  await input.dispose().catch(() => {});
}

/* ------------------------------ 扩展存储 ------------------------------ */

/** 读取 chrome.storage.local 全部内容（仅扩展页可用）。 */
export async function getExtensionStorage(page) {
  return page.evaluate(async () => {
    if (typeof chrome === "undefined" || !chrome.storage?.local) {
      throw new Error("当前页面不是扩展页，无法访问 chrome.storage.local");
    }
    return chrome.storage.local.get(null);
  });
}

/** 写入 chrome.storage.local（可传单个对象或 {key:value,...}）。 */
export async function setExtensionStorage(page, items) {
  return page.evaluate(async (nextItems) => {
    await chrome.storage.local.set(nextItems);
  }, items);
}

/** 删除 chrome.storage.local 指定键。 */
export async function removeExtensionStorageKeys(page, keys) {
  return page.evaluate(async (keyList) => {
    await chrome.storage.local.remove(keyList);
  }, keys);
}

/** 清空 chrome.storage.local（仅测试临时 profile 使用）。 */
export async function clearExtensionStorage(page) {
  return page.evaluate(async () => {
    await chrome.storage.local.clear();
  });
}

/** 读取扩展页的 chrome.storage.local、localStorage、sessionStorage 快照（用于秘密持久化断言）。 */
export async function readBrowserStorages(page) {
  return page.evaluate(async () => {
    const result = {
      url: location.href,
      historyLength: history.length,
      chromeLocal: null,
      localStorage: { ...localStorage },
      sessionStorage: { ...sessionStorage },
    };
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      result.chromeLocal = await chrome.storage.local.get(null);
    }
    return result;
  });
}

/* ------------------------------ 系统剪贴板 ------------------------------ */

function runPowerShell(script, { env = {}, timeout = 10000 } = {}) {
  const commands = [
    ["pwsh", ["-NoProfile", "-NonInteractive", "-Command", script]],
    ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]],
  ];
  let lastError = null;
  for (const [command, args] of commands) {
    try {
      return {
        ok: true,
        output: execFileSync(command, args, {
          encoding: "utf8",
          timeout,
          windowsHide: true,
          env: { ...process.env, ...env },
        }),
        command,
      };
    } catch (error) {
      lastError = error;
    }
  }
  return { ok: false, error: lastError ? String(lastError.message ?? lastError) : "未知错误" };
}

/**
 * 读取 Windows 系统剪贴板文本（base64 传输避免 PowerShell 编码破坏 Unicode）。
 * 返回 {ok, text, error?}。非 Windows 平台不支持。
 */
export function getSystemClipboard() {
  if (process.platform !== "win32") {
    return { ok: false, text: null, error: "仅 Windows 支持通过 PowerShell 读取系统剪贴板" };
  }
  const script =
    "$ErrorActionPreference='Stop'; " +
    "$text = Get-Clipboard -Raw; " +
    "if ($null -eq $text) { $text = '' }; " +
    "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text))";
  const result = runPowerShell(script);
  if (!result.ok) return { ok: false, text: null, error: result.error };
  try {
    const encoded = result.output.replace(/\s+/g, "");
    return {
      ok: true,
      text: Buffer.from(encoded, "base64").toString("utf8"),
      command: result.command,
    };
  } catch (error) {
    return { ok: false, text: null, error: `解析剪贴板内容失败：${error.message}` };
  }
}

/** 写入 Windows 系统剪贴板文本（通过环境变量传 base64，避免命令行引号/Unicode 问题）。 */
export function setSystemClipboard(text) {
  if (process.platform !== "win32") {
    return { ok: false, error: "仅 Windows 支持通过 PowerShell 写入系统剪贴板" };
  }
  const encoded = Buffer.from(String(text), "utf8").toString("base64");
  const script =
    "$ErrorActionPreference='Stop'; " +
    "$text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:ONEPASS_CLIPBOARD_B64)); " +
    "Set-Clipboard -Value $text";
  const result = runPowerShell(script, { env: { ONEPASS_CLIPBOARD_B64: encoded } });
  return result.ok
    ? { ok: true, command: result.command }
    : { ok: false, error: result.error };
}

/** 保存当前系统剪贴板文本；读取失败时返回 {ok:false}，调用方决定是否继续。 */
export function saveSystemClipboard() {
  return getSystemClipboard();
}

/** 恢复之前保存的剪贴板文本（仅当原读取成功时）。 */
export function restoreSystemClipboard(saved) {
  if (!saved?.ok) return { ok: false, error: "原始剪贴板未能读取，跳过恢复" };
  return setSystemClipboard(saved.text ?? "");
}
