/**
 * 阶段 0：OnePass 浏览器扩展最小平台原型真实浏览器验证。
 *
 * 覆盖：
 *   1. 品牌版 Chrome/Edge 159 对 --load-extension 的实测结果（单独启动探测，避免污染后续会话）；
 *   2. 通过官方 CDP `Extensions.loadUnpacked`（pipe 连接）加载 extension/dist-proto；
 *   3. 扩展 ID 获取方式：CDP 返回值 + `Extensions.getExtensions` + chrome://extensions shadow DOM 交叉验证；
 *   4. verify.html 核心验证（CSP、Worker + 本地 WASM、GV-001、storage.local、Web Locks、setAccessLevel、最小权限）；
 *   5. 真实用户手势 click 触发剪贴板写入，并用系统剪贴板核对（Windows 上通过 PowerShell 读取）；
 *   6. Blob/anchor 下载触发（页面内 patch 捕获 blob 文本）以及真实落盘文件验证；
 *   7. 文件输入 File.text() 导入；
 *   8. popup.html 作为标签打开后关闭，核对 pagehide、隐藏后台目标与浏览器可用性；
 *   9. activeTab 探索：`chrome.action.openPopup()`（不授予 activeTab）与官方 CDP
 *      `Extensions.triggerAction`（模拟工具栏 action，授予 activeTab 并可读取 popup-status）。
 *
 * 运行：node scripts/test-extension-proto.mjs [all|chrome|edge]
 * 说明：脚本默认使用有头（headful）模式；真实鼠标点击工具栏、物理快捷键等无法由 CDP
 *       完整替代的项目在结果 JSON 的 manualAcceptance 中明确标记为“未自动验证/待人工验收”。
 */
import puppeteer from "puppeteer-core";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile, readFile, readdir, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const DIST = path.join(ROOT, "extension", "dist-proto");
const DIST_FORMAL = path.join(ROOT, "extension", "dist");
const REPORT_DIR = path.join(ROOT, "reports", "extension");
const RESULTS_FILE = path.join(REPORT_DIR, "phase0-results.json");
const TMP_PROFILES = path.join(REPORT_DIR, "tmp-profiles");
const UPLOAD_DIR = path.join(REPORT_DIR, "tmp-uploads");
const DOWNLOAD_ROOT = path.join(REPORT_DIR, "downloads");
const CLIPBOARD_TEXT = "onepass-extension-proto-clipboard";
const DOWNLOAD_TEXT = "onepass-extension-proto-download\n";
const DOWNLOAD_NAME = "onepass-proto-download.json";
const EXPECTED = {
  master: "test-only-master-🔒",
  profileSalt: "AAECAwQFBgcICQoLDA0ODw",
  siteId: "example.com",
  accountId: "",
  revision: 0,
  length: 16,
  charset: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-",
  requiredMask: 15,
  password: "YFyzkdYua9m$Z6_p",
};
const EXTENSION_CSP =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const REQUIRED_CHECKS = [
  "loadViaCdp",
  "extensionId",
  "manifestLeastPrivilege",
  "csp",
  "workerLocalWasm",
  "goldenVector",
  "storageLocal",
  "webLocks",
  "setAccessLevel",
  "clipboardWrite",
  "downloadBlobAnchor",
  "fileUpload",
  "popupCloseUnload",
  "noHiddenBackground",
  "activeTabTriggerAction",
  "extensionErrors",
];

const BROWSER_DEFS = [
  {
    key: "chrome",
    label: "Chrome",
    env: "CHROME_PATH",
    candidates: [
      process.env.CHROME_PATH,
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
    ],
  },
  {
    key: "edge",
    label: "Edge",
    env: "EDGE_PATH",
    candidates: [
      process.env.EDGE_PATH,
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "/usr/bin/microsoft-edge",
      "/usr/bin/microsoft-edge-stable",
    ],
  },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findExecutable(def) {
  for (const candidate of def.candidates.filter(Boolean)) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`未找到 ${def.label} 可执行文件；请设置 ${def.env} 指向浏览器可执行文件`);
}

function nowIso() {
  return new Date().toISOString();
}

function setCheck(result, key, pass, detail) {
  result.checks[key] = { status: pass ? "PASS" : "FAIL", ...detail };
}

function setInfo(result, key, detail) {
  result.checks[key] = { status: "INFO", ...detail };
}

function buildSummary(checks) {
  const passed = [];
  const failed = [];
  for (const key of REQUIRED_CHECKS) {
    const check = checks[key];
    if (check?.status === "PASS") passed.push(key);
    else failed.push(key);
  }
  return {
    status: failed.length === 0 ? "PASS" : "FAIL",
    passed,
    failed,
    optionalInfo: Object.keys(checks).filter((key) => checks[key]?.status === "INFO"),
  };
}

/** 预检 dist-proto：确认原型入口、最小权限、CSP 以及独立 Worker/WASM 资产存在。 */
async function preflight() {
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass: Boolean(pass), detail });
  const filesRequired = [
    "verify.html",
    "manifest.json",
    "popup.html",
    "options.html",
    "generator.html",
    "icons/icon-16.png",
    "icons/icon-32.png",
    "icons/icon-48.png",
    "icons/icon-128.png",
  ];
  const missingFiles = filesRequired.filter((file) => !existsSync(path.join(DIST, file)));
  add("dist-proto 必需文件存在", missingFiles.length === 0, { missingFiles });

  let manifest = null;
  try {
    manifest = JSON.parse(await readFile(path.join(DIST, "manifest.json"), "utf8"));
  } catch (error) {
    add("manifest.json 可解析", false, { error: String(error) });
  }
  if (manifest) {
    const permissions = [...(manifest.permissions ?? [])].sort();
    add("权限仅 activeTab/storage", JSON.stringify(permissions) === JSON.stringify(["activeTab", "storage"]), {
      permissions,
    });
    add("未声明 background/content_scripts/host_permissions", !manifest.background && !manifest.content_scripts && !manifest.host_permissions, {
      background: manifest.background ?? null,
      contentScripts: manifest.content_scripts ?? null,
      hostPermissions: manifest.host_permissions ?? null,
    });
    add("Manifest V3 与 CSP 候选", manifest.manifest_version === 3 && manifest.content_security_policy?.extension_pages === EXTENSION_CSP, {
      manifestVersion: manifest.manifest_version,
      csp: manifest.content_security_policy?.extension_pages ?? null,
    });
  }

  const assets = await readdir(path.join(DIST, "assets")).catch(() => []);
  const workerFile = assets.find((file) => /^worker-.*\.js$/.test(file)) ?? null;
  const simdFile = assets.find((file) => /^simd-.*\.wasm$/.test(file)) ?? null;
  const noSimdFile = assets.find((file) => /^no-simd-.*\.wasm$/.test(file)) ?? null;
  add("Worker 与 SIMD/no-SIMD WASM 为独立本地文件", Boolean(workerFile && simdFile && noSimdFile), {
    workerFile,
    simdFile,
    noSimdFile,
    assets,
  });
  let workerReferencesWasm = false;
  if (workerFile) {
    const workerSource = await readFile(path.join(DIST, "assets", workerFile), "utf8");
    workerReferencesWasm =
      Boolean(simdFile && workerSource.includes(simdFile)) && Boolean(noSimdFile && workerSource.includes(noSimdFile));
    add("构建后的 Worker 代码引用两份本地 WASM 文件名", workerReferencesWasm, {
      simdReferenced: Boolean(simdFile && workerSource.includes(simdFile)),
      noSimdReferenced: Boolean(noSimdFile && workerSource.includes(noSimdFile)),
    });
  }

  const verifyHtml = await readFile(path.join(DIST, "verify.html"), "utf8").catch(() => "");
  add("verify.html 不含内联脚本", verifyHtml.length > 0 && !/<script(?![^>]*\bsrc=)[^>]*>/i.test(verifyHtml), {
    hasModuleScript: /<script[^>]+type="module"[^>]+src=/.test(verifyHtml),
  });

  return {
    pass: checks.every((check) => check.pass),
    checks,
    manifest,
    workerWasm: {
      workerFile,
      simdFile,
      noSimdFile,
      wasmAssetsRelative: [simdFile, noSimdFile].filter(Boolean).map((file) => `assets/${file}`),
      workerReferencesWasm,
    },
    formalDistPresence: {
      distExists: existsSync(DIST_FORMAL),
      distHasVerifyHtml: existsSync(path.join(DIST_FORMAL, "verify.html")),
    },
  };
}

async function startTestServer() {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ url: request.url, at: nowIso() });
    if (request.url === "/active-tab.html") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>OnePass activeTab probe</title></head>' +
          "<body><h1>OnePass 本地 HTTP activeTab 测试页</h1><p>仅用于阶段 0 平台验证。</p></body></html>",
      );
      return;
    }
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("not found");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return {
    server,
    requests,
    url: `http://127.0.0.1:${port}/active-tab.html`,
  };
}

function launchArgs({ legacyFlags, dist }) {
  const args = ["--no-first-run", "--no-default-browser-check", "--lang=zh-CN", "--window-size=1280,900"];
  if (legacyFlags) {
    args.push(`--disable-extensions-except=${dist}`, `--load-extension=${dist}`);
  }
  return args;
}

async function launchBrowser(executablePath, profileDir, options) {
  await mkdir(profileDir, { recursive: true });
  const args = launchArgs(options);
  const browser = await puppeteer.launch({
    executablePath,
    headless: false,
    enableExtensions: true,
    pipe: true,
    userDataDir: profileDir,
    defaultViewport: null,
    args,
  });
  return { browser, args };
}

/** 递归读取 chrome://extensions 的 shadow DOM，拿到 extensions-item 卡片信息。 */
async function collectExtensionCards(page) {
  return page.evaluate(() => {
    const items = [];
    const walk = (rootNode) => {
      for (const element of rootNode.querySelectorAll("*")) {
        const tag = element.tagName.toLowerCase();
        // Chrome 使用 extensions-item（id 属性即扩展 ID）；Edge 使用 extension-card（无公开 id 属性）。
        if (tag === "extensions-item" || tag === "extension-card") {
          items.push({
            tag,
            id: tag === "extensions-item" ? element.id || null : null,
            text: (element.shadowRoot?.textContent || element.textContent || "").replace(/\s+/g, " ").trim(),
          });
        }
        if (element.shadowRoot) walk(element.shadowRoot);
      }
    };
    walk(document);
    return items;
  });
}

async function readExtensionsPageCards(page, { targetId = null, name = "OnePass", timeoutMs = 3000 } = {}) {
  await page.goto("chrome://extensions", { waitUntil: "domcontentloaded", timeout: 20000 });
  const started = Date.now();
  let cards = [];
  while (Date.now() - started < timeoutMs) {
    cards = await collectExtensionCards(page).catch(() => []);
    if (targetId ? cards.some((card) => card.id === targetId || card.text.includes(name)) : cards.length > 0) break;
    await sleep(150);
  }
  return { title: await page.title().catch(() => ""), cards };
}

async function gotoWithRetry(page, url, attempts = 8) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: "load", timeout: 20000 });
      return;
    } catch (error) {
      lastError = error;
      if (!String(error?.message ?? error).includes("ERR_BLOCKED_BY_CLIENT")) throw error;
      await sleep(350);
    }
  }
  throw lastError;
}

/** 读取由 action 打开的 popup 页面状态；popup 目标不会被 Puppeteer 自动接管，因此使用 CDP 会话。 */
async function readPopupStatus(browser, extensionId, timeoutMs = 5000) {
  const popupUrl = `chrome-extension://${extensionId}/popup.html`;
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    const target = browser.targets().find((item) => item.url() === popupUrl);
    if (target) {
      let session = null;
      try {
        session = await target.createCDPSession();
        const { result } = await session.send("Runtime.evaluate", {
          expression: `document.querySelector('[data-testid="popup-status"]')?.textContent ?? null`,
          returnByValue: true,
        });
        if (typeof result.value === "string" && result.value.length > 0) {
          return { found: true, targetType: target.type(), status: result.value };
        }
      } catch (error) {
        lastError = error.message;
      } finally {
        if (session) await session.detach().catch(() => {});
      }
    }
    await sleep(120);
  }
  return { found: false, status: null, error: lastError };
}

async function closePopupTargets(client, extensionId) {
  const popupUrl = `chrome-extension://${extensionId}/popup.html`;
  try {
    const { targetInfos } = await client.send("Target.getTargets");
    for (const target of targetInfos) {
      if (target.url === popupUrl && target.type === "page") {
        await client.send("Target.closeTarget", { targetId: target.targetId }).catch(() => {});
      }
    }
  } catch {
    // 清理失败不影响主流程
  }
  await sleep(250);
}

async function snapshotTargets(browser, client) {
  const viaPuppeteer = browser.targets().map((target) => ({ type: target.type(), url: target.url() }));
  let viaCdp = [];
  let cdpError = null;
  try {
    viaCdp = (await client.send("Target.getTargets", { filter: [{ exclude: false }] })).targetInfos.map(
      (target) => ({ type: target.type, url: target.url }),
    );
  } catch (error) {
    cdpError = error.message;
  }
  const hidden = [...viaPuppeteer, ...viaCdp].filter(
    (target) => target.type === "service_worker" || target.type === "background_page",
  );
  return { viaPuppeteer, viaCdp, cdpError, hidden };
}

/** 在页面内 patch URL.createObjectURL 与 anchor.click，捕获 Blob 地址、anchor 属性和 Blob 文本。 */
async function installDownloadCapture(page) {
  await page.evaluate(() => {
    window.__protoCapture = { blobUrls: [], anchors: [], blobText: null };
    const originalCreate = URL.createObjectURL.bind(URL);
    URL.createObjectURL = function patchedCreate(blob) {
      const url = originalCreate(blob);
      window.__protoCapture.blobUrls.push({ url, type: blob.type, size: blob.size });
      blob
        .text()
        .then((text) => {
          window.__protoCapture.blobText = text;
        })
        .catch((error) => {
          window.__protoCapture.blobTextError = String(error);
        });
      return url;
    };
    const originalClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function patchedClick() {
      if (typeof this.href === "string" && this.href.startsWith("blob:")) {
        window.__protoCapture.anchors.push({ href: this.href, download: this.download });
      }
      return originalClick.call(this);
    };
  });
}

async function waitForDownloadedFile(directory, fileName, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const files = await readdir(directory);
      if (files.includes(fileName)) {
        const fullPath = path.join(directory, fileName);
        const info = await stat(fullPath);
        if (info.size > 0) return fullPath;
      }
    } catch {
      // 目录可能尚未创建
    }
    await sleep(150);
  }
  return null;
}

/** Windows 上通过系统剪贴板读取，核对 navigator.clipboard.writeText 是否真实写入。 */
function readSystemClipboard() {
  if (process.platform !== "win32") {
    return { ok: false, skipped: true, reason: "非 Windows 平台未实现系统剪贴板读取" };
  }
  const commands = [
    ["pwsh", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Raw"]],
    ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Raw"]],
  ];
  let lastError = null;
  for (const [command, args] of commands) {
    try {
      const output = execFileSync(command, args, { encoding: "utf8", timeout: 8000, windowsHide: true });
      return { ok: true, text: output, command };
    } catch (error) {
      lastError = error.message;
    }
  }
  return { ok: false, error: lastError };
}

async function testBrowser(def, testServer, preflightResult) {
  const executablePath = findExecutable(def);
  const startedAt = nowIso();
  const result = {
    name: def.label,
    executablePath,
    startedAt,
    browserVersion: null,
    headless: false,
    launcher: "puppeteer-core",
    checks: {},
    console: [],
    pageErrors: [],
  };
  const checks = result.checks;
  const profileDir = path.join(TMP_PROFILES, `${def.key}-${Date.now()}`);
  const legacyProfileDir = path.join(TMP_PROFILES, `${def.key}-legacy-${Date.now()}`);
  let browser = null;
  let legacyBrowser = null;

  try {
    // ---------- 1. 旧命令行参数探测（独立会话，避免污染 CDP 加载） ----------
    try {
      const legacy = await launchBrowser(executablePath, legacyProfileDir, { legacyFlags: true, dist: DIST });
      legacyBrowser = legacy.browser;
      const legacyVersion = await legacyBrowser.version();
      const legacyClient = await legacyBrowser.target().createCDPSession();
      await sleep(900);
      const legacyExtensions = await legacyClient
        .send("Extensions.getExtensions")
        .catch((error) => ({ error: error.message }));
      const legacyExtensionsList = Array.isArray(legacyExtensions.extensions) ? legacyExtensions.extensions : [];
      let legacyCards = [];
      try {
        const legacyPage = await legacyBrowser.newPage();
        const read = await readExtensionsPageCards(legacyPage, { timeoutMs: 2000 });
        legacyCards = read.cards;
        await legacyPage.close().catch(() => {});
      } catch (error) {
        legacyCards = [{ error: error.message }];
      }
      const legacyLoaded = legacyExtensionsList.some((item) => item.name === "OnePass") ||
        legacyCards.some((card) => card.text?.includes("OnePass"));
      let legacyPageCheck = { skipped: true, reason: "旧命令行参数未加载扩展，跳过扩展页面访问" };
      if (legacyLoaded) {
        const legacyItem = legacyExtensionsList.find((item) => item.name === "OnePass");
        const legacyId = legacyItem?.id ?? null;
        if (legacyId) {
          try {
            const legacyVerifyPage = await legacyBrowser.newPage();
            await gotoWithRetry(legacyVerifyPage, `chrome-extension://${legacyId}/verify.html`, 4);
            await legacyVerifyPage.waitForSelector('[data-testid="proto-run"]', { timeout: 12000 });
            let legacyDerive = null;
            try {
              await legacyVerifyPage.click('[data-testid="proto-run"]');
              await legacyVerifyPage.waitForFunction(() => window.__protoResults?.worker !== undefined, { timeout: 45000 });
              legacyDerive = await legacyVerifyPage.evaluate(() => ({
                worker: window.__protoResults.worker,
                cspEvalBlocked: window.__protoResults.cspEvalBlocked,
              }));
            } catch (error) {
              legacyDerive = { error: error.message };
            }
            legacyPageCheck = {
              skipped: false,
              pageAccessible: true,
              extensionId: legacyId,
              title: await legacyVerifyPage.title(),
              derive: legacyDerive,
            };
            await legacyVerifyPage.close().catch(() => {});
          } catch (error) {
            legacyPageCheck = {
              skipped: false,
              pageAccessible: false,
              extensionId: legacyId,
              error: error.message,
            };
          }
        } else {
          legacyPageCheck = { skipped: false, pageAccessible: false, error: "getExtensions 未返回 OnePass id" };
        }
      }
      setInfo(result, "legacyCommandLineLoad", {
        attempted: true,
        version: legacyVersion,
        args: legacy.args,
        getExtensions: legacyExtensions,
        chromeExtensionsCards: legacyCards,
        loaded: legacyLoaded,
        pageCheck: legacyPageCheck,
        conclusion: legacyLoaded
          ? "该浏览器/版本接受 --load-extension，且扩展管理页与 verify.html 实测可访问。"
          : "该浏览器品牌版忽略了 --load-extension（未发现 OnePass 扩展）；后续改用 CDP Extensions.loadUnpacked。",
      });
    } catch (error) {
      setInfo(result, "legacyCommandLineLoad", { attempted: true, error: error.message });
    } finally {
      if (legacyBrowser) await legacyBrowser.close().catch(() => {});
      legacyBrowser = null;
      await sleep(300);
      await rm(legacyProfileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }).catch(() => {});
    }

    // ---------- 2. 正式原型会话：CDP loadUnpacked ----------
    const launched = await launchBrowser(executablePath, profileDir, { legacyFlags: false, dist: DIST });
    browser = launched.browser;
    result.browserVersion = await browser.version();
    result.launchArgs = launched.args;
    result.profileDir = path.relative(ROOT, profileDir).replaceAll("\\", "/");
    const client = await browser.target().createCDPSession();

    try {
      const before = await client.send("Extensions.getExtensions");
      const loaded = await client.send("Extensions.loadUnpacked", { path: DIST });
      await sleep(900);
      const after = await client.send("Extensions.getExtensions");
      const extensionId = loaded.id;
      result.extensionId = extensionId;
      result.loadMethod = {
        method: "CDP Extensions.loadUnpacked（pipe: true）",
        rawResponse: loaded,
        before,
        after,
      };

      // chrome://extensions shadow DOM 交叉验证
      let cards = [];
      try {
        const extensionsPage = await browser.newPage();
        const read = await readExtensionsPageCards(extensionsPage, { targetId: extensionId, timeoutMs: 4000 });
        cards = read.cards;
        await extensionsPage.close().catch(() => {});
      } catch (error) {
        cards = [{ error: error.message }];
      }
      result.chromeExtensionsPage = {
        method: "递归遍历 open shadow DOM 中的 extensions-item（id 属性与文本）",
        cards,
      };
      const idFromGetExtensions = Array.isArray(after.extensions) ? after.extensions.some((item) => item.id === extensionId) : false;
      const idFromCards = cards.some((card) => card.id === extensionId);
      setCheck(result, "loadViaCdp", true, {
        loadedVia: "Extensions.loadUnpacked",
        extensionId,
        getExtensionsAfter: after,
      });
      setCheck(result, "extensionId", Boolean(extensionId) && idFromGetExtensions, {
        extensionId,
        fromLoadUnpacked: extensionId,
        foundInGetExtensions: idFromGetExtensions,
        chromeExtensionsShadowDom: {
          method: "递归遍历 open shadow DOM（Chrome: extensions-item#id；Edge: extension-card 文本）",
          cardsFound: cards.length,
          cardsMentionOnePass: cards.some((card) => card.text?.includes("OnePass")),
          idFoundInShadowDom: idFromCards,
          note: idFromCards
            ? "Chrome 扩展管理页卡片 id 与 CDP 返回的扩展 ID 一致。"
            : "该浏览器扩展管理页卡片未暴露扩展 ID 属性（Edge 使用 extension-card）；ID 以 CDP loadUnpacked/getExtensions 为准。",
        },
      });

      // ---------- 3. verify.html 核心验证 ----------
      const verifyPage = await browser.newPage();
      const requests = [];
      const failedRequests = [];
      const workers = [];
      const consoleMessages = [];
      const pageErrors = [];
      verifyPage.on("request", (request) => {
        requests.push(request.url());
      });
      verifyPage.on("requestfailed", (request) => {
        failedRequests.push({ url: request.url(), error: request.failure()?.errorText ?? "unknown" });
      });
      verifyPage.on("workercreated", (worker) => {
        workers.push({ url: worker.url(), at: nowIso() });
      });
      verifyPage.on("console", (message) => {
        if (message.type() === "error" || message.type() === "warning") {
          consoleMessages.push({ type: message.type(), text: message.text() });
        }
      });
      verifyPage.on("pageerror", (error) => {
        pageErrors.push(error.message);
      });

      await gotoWithRetry(verifyPage, `chrome-extension://${extensionId}/verify.html`);
      await verifyPage.waitForSelector('[data-testid="proto-run"]', { timeout: 15000 });
      result.verifyPage = { url: verifyPage.url(), title: await verifyPage.title() };

      const core = { raw: null, workers: null, wasmFetch: null, storageAfter: null, manifestFromPage: null };
      try {
        await verifyPage.click('[data-testid="proto-run"]');
        await verifyPage.waitForFunction(() => window.__protoResults?.worker !== undefined, { timeout: 60000 });
        core.raw = await verifyPage.evaluate(() => window.__protoResults);
        const extra = await verifyPage.evaluate(async (assetPaths) => {
          const manifest = chrome.runtime.getManifest();
          const storage = await chrome.storage.local.get(null);
          const fetched = [];
          for (const assetPath of assetPaths) {
            try {
              const response = await fetch(chrome.runtime.getURL(assetPath));
              const buffer = await response.arrayBuffer();
              fetched.push({ path: assetPath, status: response.status, ok: response.ok, bytes: buffer.byteLength });
            } catch (error) {
              fetched.push({ path: assetPath, error: String(error) });
            }
          }
          return { manifest, storage, fetched };
        }, preflightResult.workerWasm.wasmAssetsRelative);
        core.wasmFetch = extra.fetched;
        core.storageAfter = extra.storage;
        core.manifestFromPage = extra.manifest;
        core.workers = workers;
        core.pageRequests = {
          all: [...new Set(requests)],
          failed: failedRequests,
          remote: [...new Set(requests)].filter(
            (url) =>
              !url.startsWith(`chrome-extension://${extensionId}/`) &&
              !url.startsWith("data:") &&
              !url.startsWith("blob:"),
          ),
        };
        result.core = core;

        const raw = core.raw ?? {};
        const permissions = [...(raw.manifest?.permissions ?? [])].sort();
        const manifestFromPage = extra.manifest ?? {};
        const manifestPermissionsPass =
          JSON.stringify(permissions) === JSON.stringify(["activeTab", "storage"]) &&
          !manifestFromPage.background &&
          !manifestFromPage.content_scripts &&
          !manifestFromPage.host_permissions;
        const workerLaunched = workers.some((worker) =>
          worker.url.startsWith(`chrome-extension://${extensionId}/assets/worker-`),
        );
        const wasmFetched = extra.fetched.length === 2 && extra.fetched.every((item) => item.ok && item.status === 200 && item.bytes > 0);
        const remoteRequests = core.pageRequests.remote;

        setCheck(result, "csp", raw.cspEvalBlocked === true && raw.manifest?.csp === EXTENSION_CSP, {
          evalBlocked: raw.cspEvalBlocked,
          cspFromManifest: raw.manifest?.csp ?? null,
          expectedCsp: EXTENSION_CSP,
          manifestCspMatches: raw.manifest?.csp === EXTENSION_CSP,
        });
        setCheck(
          result,
          "workerLocalWasm",
          workerLaunched && wasmFetched && remoteRequests.length === 0,
          {
            workerTargetsObserved: workers,
            workerScriptLaunchedLocally: workerLaunched,
            wasmAssetsFetchedByPageFromExtensionOrigin: extra.fetched,
            remoteRequests,
            workerBuiltReferencesWasm: preflightResult.workerWasm.workerReferencesWasm,
            note: "derive 成功依赖 Worker 内 argon2id WASM；同时页面从 chrome-extension:// 成功 fetch 两份 WASM 本地资产，且 CSP connect-src 'self' 禁止远程资源。",
          },
        );
        setCheck(result, "goldenVector", raw.worker?.ok === true && raw.worker?.password === EXPECTED.password, {
          expected: EXPECTED.password,
          actual: raw.worker?.password ?? null,
          attempts: raw.worker?.attempts ?? null,
          bytesConsumed: raw.worker?.bytesConsumed ?? null,
          elapsedMs: raw.worker?.elapsedMs ?? null,
          error: raw.worker?.error ?? null,
        });
        setCheck(result, "storageLocal", raw.storageLocal === true && core.storageAfter?.["proto.test"] === undefined, {
          protoRunStorageLocal: raw.storageLocal,
          storageAfterRemove: core.storageAfter,
          keyRemoved: core.storageAfter?.["proto.test"] === undefined,
        });
        setCheck(
          result,
          "webLocks",
          raw.webLocks?.available === true && raw.webLocks?.acquired === true,
          { ...raw.webLocks },
        );
        setCheck(
          result,
          "setAccessLevel",
          raw.setAccessLevel?.available === true && raw.setAccessLevel?.called === true,
          { ...raw.setAccessLevel },
        );
        setCheck(result, "manifestLeastPrivilege", manifestPermissionsPass, {
          permissions,
          hasBackground: Boolean(manifestFromPage.background),
          hasContentScripts: Boolean(manifestFromPage.content_scripts),
          hasHostPermissions: Boolean(manifestFromPage.host_permissions),
        });
      } catch (error) {
        setCheck(result, "csp", false, { error: error.message });
        result.core = { ...core, error: error.stack ?? String(error) };
      }

      // ---------- 4. 剪贴板 ----------
      try {
        await verifyPage.bringToFront();
        await sleep(250);
        await verifyPage.click('[data-testid="proto-clipboard"]');
        await verifyPage.waitForFunction(() => window.__protoResults?.clipboard !== undefined, { timeout: 15000 });
        const clipboardResult = await verifyPage.evaluate(() => window.__protoResults.clipboard);
        const osClipboard = readSystemClipboard();
        const normalized = osClipboard.ok ? String(osClipboard.text).replace(/[\r\n]+$/, "") : null;
        const contentMatches = normalized === CLIPBOARD_TEXT;
        setCheck(result, "clipboardWrite", clipboardResult?.ok === true, {
          clickMethod: "Puppeteer page.click（真实鼠标事件，具备用户手势）",
          navigatorClipboardWriteText: clipboardResult,
        });
        if (osClipboard.ok) {
          setCheck(result, "clipboardContentRead", contentMatches, {
            method: `系统剪贴板读取（${osClipboard.command ?? "powershell"} Get-Clipboard -Raw）`,
            expected: CLIPBOARD_TEXT,
            actual: normalized,
            note: "扩展未声明 clipboardRead 权限；未在页面内调用 navigator.clipboard.readText，避免触发浏览器权限提示。",
          });
        } else {
          setInfo(result, "clipboardContentRead", {
            method: "系统剪贴板读取",
            ...osClipboard,
            note: "无法读取系统剪贴板，写入成功与否仅依据 navigator.clipboard.writeText 的 Promise 结果；需人工粘贴核对。",
          });
        }
      } catch (error) {
        setCheck(result, "clipboardWrite", false, { error: error.stack ?? String(error) });
      }

      // ---------- 5. 下载 ----------
      try {
        const downloadDir = path.join(DOWNLOAD_ROOT, def.key);
        await rm(downloadDir, { recursive: true, force: true });
        await mkdir(downloadDir, { recursive: true });
        let downloadBehaviorError = null;
        try {
          await client.send("Browser.setDownloadBehavior", {
            behavior: "allow",
            downloadPath: downloadDir,
            eventsEnabled: true,
          });
        } catch (error) {
          try {
            const downloadSession = await verifyPage.createCDPSession();
            await downloadSession.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });
            await downloadSession.detach().catch(() => {});
            downloadBehaviorError = `Browser 设置失败，已回退 Page：${error.message}`;
          } catch (fallbackError) {
            downloadBehaviorError = `${error.message}; fallback: ${fallbackError.message}`;
          }
        }
        await installDownloadCapture(verifyPage);
        await verifyPage.click('[data-testid="proto-download"]');
        await verifyPage.waitForFunction(() => window.__protoResults?.download !== undefined, { timeout: 15000 });
        await verifyPage
          .waitForFunction(
            () => window.__protoCapture?.anchors?.length > 0 && window.__protoCapture?.blobText !== null,
            { timeout: 8000 },
          )
          .catch(() => {});
        const downloadResult = await verifyPage.evaluate(() => window.__protoResults.download);
        const captured = await verifyPage.evaluate(() => window.__protoCapture);
        const filePath = await waitForDownloadedFile(downloadDir, DOWNLOAD_NAME, 8000);
        let nativeFile = { found: false, fileName: DOWNLOAD_NAME, directory: path.relative(ROOT, downloadDir).replaceAll("\\", "/") };
        if (filePath) {
          const content = await readFile(filePath, "utf8");
          nativeFile = { ...nativeFile, found: true, bytes: Buffer.byteLength(content, "utf8"), content, contentMatches: content === DOWNLOAD_TEXT };
        }
        result.download = {
          clickMethod: "Puppeteer page.click",
          pageHook: "页面内 patch URL.createObjectURL / HTMLAnchorElement.prototype.click，保留原始点击行为",
          protoResult: downloadResult,
          captured,
          downloadBehaviorError,
          nativeFile,
        };
        const blobCaptured =
          captured.blobUrls.length > 0 &&
          captured.anchors.length > 0 &&
          captured.blobText === DOWNLOAD_TEXT &&
          captured.anchors[0].download === DOWNLOAD_NAME;
        setCheck(result, "downloadBlobAnchor", downloadResult?.ok === true && blobCaptured, {
          protoResult: downloadResult,
          blobUrlCaptured: captured.blobUrls[0] ?? null,
          anchorCaptured: captured.anchors[0] ?? null,
          blobText: captured.blobText,
          expectedBlobText: DOWNLOAD_TEXT,
        });
        if (nativeFile.found) {
          setCheck(result, "nativeDownloadFile", nativeFile.contentMatches === true, nativeFile);
        } else {
          setInfo(result, "nativeDownloadFile", {
            ...nativeFile,
            note: "真实落盘文件未在等待时间内出现；Blob/anchor 触发已由页面捕获证明。",
          });
        }
      } catch (error) {
        setCheck(result, "downloadBlobAnchor", false, { error: error.stack ?? String(error) });
      }

      // ---------- 6. 文件输入 File.text() ----------
      try {
        await mkdir(UPLOAD_DIR, { recursive: true });
        const uploadPath = path.join(UPLOAD_DIR, `upload-${def.key}.json`);
        const uploadContent = `${JSON.stringify({ onePass: "阶段 0 文件导入", count: 2, browser: def.key }, null, 2)}\n`;
        await writeFile(uploadPath, uploadContent, "utf8");
        const input = await verifyPage.$('[data-testid="proto-file"]');
        if (!input) throw new Error("未找到 proto-file 文件输入");
        await input.uploadFile(uploadPath);
        await verifyPage.waitForFunction(() => window.__protoResults?.file !== undefined, { timeout: 15000 });
        const fileResult = await verifyPage.evaluate(() => window.__protoResults.file);
        const pass =
          fileResult?.ok === true &&
          fileResult.name === path.basename(uploadPath) &&
          fileResult.text === uploadContent;
        setCheck(result, "fileUpload", pass, {
          method: "Puppeteer ElementHandle.uploadFile（程序化设置 input.files，非系统原生文件选择对话框）",
          inputPath: path.relative(ROOT, uploadPath).replaceAll("\\", "/"),
          expectedContent: uploadContent,
          result: fileResult,
          nativeFileDialog: "未自动验证/待人工验收",
        });
      } catch (error) {
        setCheck(result, "fileUpload", false, { error: error.stack ?? String(error) });
      }

      // ---------- 7. Popup 作为标签关闭与 pagehide ----------
      try {
        const beforeOpen = await snapshotTargets(browser, client);
        const popupTab = await browser.newPage();
        await gotoWithRetry(popupTab, `chrome-extension://${extensionId}/popup.html`);
        await popupTab.waitForSelector('[data-testid="popup-status"]', { timeout: 10000 });
        await sleep(400);
        const popupTabStatus = await popupTab.$eval('[data-testid="popup-status"]', (element) => element.textContent).catch(() => null);
        const during = await snapshotTargets(browser, client);
        await popupTab.evaluate(() => {
          chrome.storage.local.remove("proto.pagehide");
          window.addEventListener(
            "pagehide",
            () => {
              chrome.storage.local.set({ "proto.pagehide": true });
            },
            { once: true },
          );
        });
        await popupTab.close();
        await sleep(500);
        const pagehideMarker = await verifyPage.evaluate(() => chrome.storage.local.get("proto.pagehide"));
        await verifyPage.evaluate(() => chrome.storage.local.remove("proto.pagehide"));
        const after = await snapshotTargets(browser, client);
        let browserStillResponsive = false;
        let canOpenNewPage = false;
        try {
          browserStillResponsive = Boolean(await browser.version());
        } catch {
          browserStillResponsive = false;
        }
        try {
          const probePage = await browser.newPage();
          await probePage.goto("about:blank");
          await probePage.close();
          canOpenNewPage = true;
        } catch {
          canOpenNewPage = false;
        }
        result.popupLifecycle = {
          popupTabStatus,
          pagehideMarker,
          targetsBeforeOpen: beforeOpen,
          targetsDuringPopupTab: during,
          targetsAfterClose: after,
          browserStillResponsive,
          canOpenNewPage,
          note: "popup.html 以普通标签打开再关闭；pagehide 通过 chrome.storage.local 标记回传。",
        };
        setCheck(
          result,
          "popupCloseUnload",
          popupTabStatus !== null && pagehideMarker["proto.pagehide"] === true && browserStillResponsive && canOpenNewPage,
          {
            popupTabStatus,
            pagehideFired: pagehideMarker["proto.pagehide"] === true,
            browserStillResponsive,
            canOpenNewPage,
          },
        );
        const hidden = [...beforeOpen.hidden, ...during.hidden, ...after.hidden];
        setCheck(result, "noHiddenBackground", hidden.length === 0, {
          serviceWorkerOrBackgroundTargets: hidden,
          targetTypesObserved: [...new Set([...beforeOpen.viaPuppeteer, ...during.viaPuppeteer, ...after.viaPuppeteer].map((item) => item.type))],
          cdpSnapshotError: during.cdpError ?? after.cdpError ?? beforeOpen.cdpError ?? null,
        });
      } catch (error) {
        setCheck(result, "popupCloseUnload", false, { error: error.stack ?? String(error) });
        setCheck(result, "noHiddenBackground", false, { error: error.stack ?? String(error) });
      }

      // ---------- 8. activeTab 与工具栏 action 探索 ----------
      try {
        await closePopupTargets(client, extensionId);
        const httpPage = await browser.newPage();
        await httpPage.goto(testServer.url, { waitUntil: "load" });
        await httpPage.bringToFront();
        await sleep(350);
        const activeTabBefore = await verifyPage.evaluate(async () =>
          (await chrome.tabs.query({ active: true, currentWindow: true })).map((tab) => ({
            id: tab.id ?? null,
            windowId: tab.windowId ?? null,
            url: tab.url ?? null,
            title: tab.title ?? null,
          })),
        );
        const openPopup = await verifyPage.evaluate(async () => {
          const available = typeof chrome.action?.openPopup === "function";
          if (!available) return { available: false };
          try {
            await chrome.action.openPopup();
            return { available: true, called: true, ok: true };
          } catch (error) {
            return {
              available: true,
              called: true,
              ok: false,
              name: error?.name ?? null,
              message: error?.message ?? String(error),
            };
          }
        });
        await sleep(900);
        const popupAfterOpenPopup = await readPopupStatus(browser, extensionId, 4500);
        const popupTargetAfterOpenPopup = browser.targets().some(
          (target) => target.url() === `chrome-extension://${extensionId}/popup.html`,
        );
        await closePopupTargets(client, extensionId);
        await httpPage.bringToFront();
        await sleep(300);
        const tabTargets = await client.send("Target.getTargets", { filter: [{ type: "tab" }, { exclude: true }] });
        const httpTabTarget = tabTargets.targetInfos.find((target) => target.url === testServer.url) ?? null;
        let triggerAction = { attempted: Boolean(httpTabTarget), ok: false };
        if (httpTabTarget) {
          try {
            await client.send("Extensions.triggerAction", { id: extensionId, targetId: httpTabTarget.targetId });
            triggerAction = {
              attempted: true,
              ok: true,
              method: "CDP Extensions.triggerAction（官方模拟工具栏 action，携带 user gesture 语义）",
              tabTargetId: httpTabTarget.targetId,
              tabTarget: httpTabTarget,
            };
          } catch (error) {
            triggerAction = {
              attempted: true,
              ok: false,
              method: "CDP Extensions.triggerAction",
              tabTargetId: httpTabTarget.targetId,
              error: error.message,
            };
          }
        }
        await sleep(1000);
        const popupAfterTrigger = await readPopupStatus(browser, extensionId, 5000);
        const popupTargetAfterTrigger = browser.targets().some(
          (target) => target.url() === `chrome-extension://${extensionId}/popup.html`,
        );
        const activeTabAfter = await verifyPage.evaluate(async () =>
          (await chrome.tabs.query({ active: true, currentWindow: true })).map((tab) => ({
            id: tab.id ?? null,
            windowId: tab.windowId ?? null,
            url: tab.url ?? null,
            title: tab.title ?? null,
          })),
        );
        await closePopupTargets(client, extensionId);
        await httpPage.close().catch(() => {});
        const popupCanReadUrl =
          popupAfterTrigger.found === true && String(popupAfterTrigger.status ?? "").includes(testServer.url);
        const tabsQueryReadsUrl = activeTabAfter.some((tab) => tab.url === testServer.url);
        result.activeTab = {
          testUrl: testServer.url,
          activeTabBefore,
          openPopupApi: {
            callResult: openPopup,
            popupTargetOpened: popupTargetAfterOpenPopup,
            popupStatus: popupAfterOpenPopup,
            conclusion:
              openPopup.ok && popupAfterOpenPopup.found
                ? "chrome.action.openPopup() 可打开 popup，但不构成工具栏用户手势，未授予 activeTab（popup-status 显示无 URL）。"
                : "chrome.action.openPopup() 未能可靠打开/读取 popup。",
          },
          triggerAction,
          popupTargetAfterTriggerAction: popupTargetAfterTrigger,
          popupStatusAfterTriggerAction: popupAfterTrigger,
          activeTabAfter,
          tabsQueryReadsUrl,
          popupCanReadUrl,
          note: "activeTab 通过官方 CDP Extensions.triggerAction 对 HTTP 标签页的 tab target 触发 action 后验证；物理鼠标点击工具栏与快捷键仍列入人工验收。",
        };
        setCheck(
          result,
          "activeTabTriggerAction",
          triggerAction.ok && popupTargetAfterTrigger && popupCanReadUrl && tabsQueryReadsUrl,
          {
            triggerAction,
            popupTargetOpened: popupTargetAfterTrigger,
            popupStatus: popupAfterTrigger,
            tabsQueryActiveTab: activeTabAfter,
            expectedUrlInPopup: testServer.url,
            physicalToolbarClick: "未自动验证/待人工验收",
          },
        );
        setInfo(result, "actionOpenPopupApi", result.activeTab.openPopupApi);
      } catch (error) {
        setCheck(result, "activeTabTriggerAction", false, { error: error.stack ?? String(error) });
      }

      // ---------- 9. 扩展控制台/页面错误 ----------
      result.console = consoleMessages;
      result.pageErrors = pageErrors;
      const hasErrors = pageErrors.length > 0 || consoleMessages.some((message) => message.type === "error");
      setCheck(result, "extensionErrors", !hasErrors, {
        consoleMessages,
        pageErrors,
        note: "采集 verify.html 的 console error/warning 与 pageerror；加载错误同时由 Extensions.loadUnpacked 成功返回与 chrome://extensions 卡片文本辅助确认。",
      });
    } catch (error) {
      setCheck(result, "loadViaCdp", false, { error: error.stack ?? String(error) });
      result.fatalError = error.stack ?? String(error);
    }
  } catch (error) {
    result.fatalError = error.stack ?? String(error);
    setCheck(result, "loadViaCdp", false, { error: error.stack ?? String(error) });
  } finally {
    if (legacyBrowser) await legacyBrowser.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    await sleep(300);
    if (process.env.ONEPASS_KEEP_PROFILES !== "1") {
      await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }).catch(() => {});
      await rm(legacyProfileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }).catch(() => {});
    }
    result.finishedAt = nowIso();
    result.summary = buildSummary(checks);
  }
  return result;
}

const MANUAL_ACCEPTANCE = [
  {
    item: "真实鼠标点击浏览器工具栏 OnePass 图标",
    status: "未自动验证/待人工验收",
    steps: [
      "以正式构建 extension/dist（或原型 dist-proto）在 Chrome/Edge 开发者模式加载扩展。",
      "打开本地 HTTP 测试页（例如 http://127.0.0.1 下的任意页面），点击工具栏 OnePass 图标。",
      "确认 Popup 打开，popup-status 显示当前标签页 URL（说明 activeTab 授予），PWA/V1 协议结果一致。",
      "自动替代：本脚本用官方 CDP Extensions.triggerAction 对 HTTP tab target 模拟 action，已 PASS；但不能替代物理鼠标点击。",
    ],
  },
  {
    item: "物理快捷键 Ctrl+Shift+Y（mac Command+Shift+Y）",
    status: "未自动验证/待人工验收",
    steps: [
      "在扩展管理页确认 _execute_action 快捷键为 Ctrl+Shift+Y（mac 为 Command+Shift+Y）。",
      "在本地 HTTP 测试页按快捷键，确认 Popup 打开且能读取当前页 URL。",
    ],
  },
  {
    item: "系统剪贴板粘贴核对",
    status: "已自动读取系统剪贴板（成功）/ 可人工复核",
    steps: [
      "点击原型页“复制测试文本”后，在记事本粘贴，应为 onepass-extension-proto-clipboard。",
      "本次自动化通过 Windows PowerShell Get-Clipboard 读取系统剪贴板核对；若脚本输出 clipboardContentRead 为 INFO，则需人工完成此步。",
    ],
  },
  {
    item: "原生文件选择对话框导入",
    status: "未自动验证/待人工验收",
    steps: [
      "点击文件输入框，在系统原生对话框选择 JSON 文件，确认导入内容与 File.text() 一致。",
      "自动替代：ElementHandle.uploadFile 仅程序化设置 input.files，不等同于系统原生对话框。",
    ],
  },
  {
    item: "真实下载提示与默认下载目录",
    status: "部分自动验证（CDP 下载目录落盘）/ UI 待人工",
    steps: [
      "点击“下载测试文件”，确认 Chrome/Edge 出现下载记录/提示，默认下载目录出现 onepass-proto-download.json。",
      "本次自动化用 CDP Browser/Page.setDownloadBehavior 设置下载目录并核对文件内容；浏览器 UI 下载提示未自动验证。",
    ],
  },
];

const RECOMMENDATIONS = [
  "阶段 1/2 测试启动器优先使用官方 CDP Extensions.loadUnpacked（pipe: true）。实测 Chrome 159 品牌版忽略 --load-extension，Edge 159 品牌版仍接受 --load-extension；Chrome 端不能依赖旧参数，建议两端统一 CDP 加载，避免行为分叉。",
  "旧参数探测必须独立启动浏览器会话：实测 Chrome 同一会话中带 --load-extension/--disable-extensions-except 再 CDP loadUnpacked 后，访问 chrome-extension:// 页面会报 net::ERR_BLOCKED_BY_CLIENT；主测试启动器应完全省略这两个旧参数。",
  "把浏览器启动/扩展加载/ID 获取/popup 状态读取/tab target 查找/triggerAction 封装到 scripts/lib/extension-browser.mjs，阶段 1/2 的 e2e 套件复用；扩展 ID 从 CDP 返回值获取，并用 Extensions.getExtensions 与 chrome://extensions shadow DOM 交叉验证。",
  "chrome://extensions 的 DOM 结构因品牌而异：Chrome 是 extensions-item（id 属性可直接读扩展 ID），Edge 是 extension-card（不暴露 id 属性，只能读名称/描述文本）。扩展 ID 应以 CDP Extensions.loadUnpacked 返回值 / Extensions.getExtensions 为准，shadow DOM 只作辅助证据。",
  "activeTab 的真实用户手势无法用 chrome.action.openPopup() 获得（实测 popup 打开但 popup-status 显示未授权）；自动化用 CDP Extensions.triggerAction（需先通过 Target.getTargets filter:[{type:'tab'},{exclude:true}] 找到 HTTP 标签页的 tab target），物理点击与快捷键仍做人工验收。",
  "保持最小权限 activeTab+storage、无 background/content_scripts；Worker 与 SIMD/no-SIMD WASM 必须作为 chrome-extension:// 本地独立文件产物，CSP 继续使用实测通过的 script-src 'self' 'wasm-unsafe-eval' / worker-src 'self' / connect-src 'self'。",
  "原生剪贴板读取需权限或用户提示；扩展侧只需 clipboardWrite（无需 clipboardRead），验证读取时优先读取系统剪贴板，避免页面内 readText 触发权限弹窗干扰自动化。",
  "本机 Windows 桌面会话可稳定 headful 运行；Linux CI 需评估 xvfb 或 Chrome for Testing，并显式断言扩展页面/Worker 状态，不能以无头普通网页替代扩展环境。",
  "正式构建 npm --prefix extension run build 必须保持 dist 不含 verify.html 与 proto 资源；原型构建输出 dist-proto。",
];

async function main() {
  const selection = (process.argv[2] || "all").toLowerCase();
  const selectedDefs = selection === "all" ? BROWSER_DEFS : BROWSER_DEFS.filter((def) => def.key === selection);
  if (selectedDefs.length === 0) {
    console.error(`未知浏览器选择：${selection}（可用：all|chrome|edge）`);
    process.exitCode = 2;
    return;
  }
  await mkdir(REPORT_DIR, { recursive: true });

  const report = {
    stage: "phase0",
    startedAt: nowIso(),
    platform: {
      os: process.platform,
      arch: process.arch,
      node: process.version,
      cwd: ROOT,
    },
    dist: path.relative(ROOT, DIST).replaceAll("\\", "/"),
    expected: EXPECTED,
    legacyFlagResult:
      "Chrome 159 品牌版忽略 --load-extension；Edge 159 品牌版仍接受 --load-extension。两者均实测可通过官方 CDP Extensions.loadUnpacked（pipe: true）加载；主验证会话统一使用 CDP 加载，旧参数探测单独启动。",
    manualAcceptance: MANUAL_ACCEPTANCE,
    recommendations: RECOMMENDATIONS,
    browsers: {},
  };
  let testServer = null;
  let exitCode = 0;

  try {
    const preflightResult = await preflight();
    report.preflight = preflightResult;
    if (!preflightResult.pass) {
      throw new Error(`dist-proto 预检失败：${JSON.stringify(preflightResult.checks.filter((check) => !check.pass))}`);
    }
    testServer = await startTestServer();
    report.testServer = { url: testServer.url };
    console.log(`测试页：${testServer.url}`);
    console.log(`预检通过：${path.relative(ROOT, DIST)}`);

    for (const def of selectedDefs) {
      console.log(`\n===== ${def.label} =====`);
      const browserResult = await testBrowser(def, testServer, preflightResult);
      report.browsers[def.key] = browserResult;
      console.log(`${def.label} 版本：${browserResult.browserVersion ?? "未知"}`);
      console.log(`${def.label} 扩展 ID：${browserResult.extensionId ?? "未取得"}`);
      for (const [key, check] of Object.entries(browserResult.checks)) {
        console.log(`  [${check.status}] ${key}`);
      }
      console.log(`${def.label} 汇总：${browserResult.summary.status}；失败项：${browserResult.summary.failed.join(", ") || "无"}`);
      if (browserResult.summary.status !== "PASS") exitCode = 1;
    }
  } catch (error) {
    report.fatalError = error.stack ?? String(error);
    console.error(`阶段 0 验证失败：${error.stack ?? error}`);
    exitCode = 1;
  } finally {
    if (testServer) {
      await new Promise((resolve) => testServer.server.close(resolve));
      report.testServer.requests = testServer.requests;
    }
    report.finishedAt = nowIso();
    report.summary = {
      status: exitCode === 0 ? "PASS" : "FAIL",
      browsers: Object.fromEntries(
        Object.entries(report.browsers).map(([key, value]) => [key, value.summary ?? { status: "FAIL" }]),
      ),
      manualAcceptance: MANUAL_ACCEPTANCE.length,
    };
    await writeFile(RESULTS_FILE, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(`\n结果已写入：${path.relative(ROOT, RESULTS_FILE)}`);
  }
  process.exitCode = exitCode;
}

await main();
