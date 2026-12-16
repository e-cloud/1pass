#!/usr/bin/env node
/**
 * OnePass 扩展运行时安全与离线专项验证（补充最终交叉验证任务 m02586）。
 *
 * 覆盖：参数变更/取消/在途失效、生成结果防旧任务覆盖、popup 模式切换与标签页上下文变化、
 * 复制前上下文复核、Web Locks 不可用时的安全降级、扩展与 PWA 离线生成、生产产物静态安全边界。
 *
 * 用法：
 *   node scripts/extension/runtime-safety.mjs --browser=both --extension-dist=extension/dist
 *   可选：--only=params,popup,locks,offline,static --out=reports/extension/runtime-safety.json
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startPwaSession } from "./e2e/pwa.mjs";
import {
  GOLDEN_FINGERPRINT,
  GOLDEN_MASTER,
  GOLDEN_PASSWORD,
  buildGlobalA,
} from "./e2e/fixtures.mjs";
import {
  clickTestId,
  exists,
  getExtensionStorage,
  getInputValue,
  launchExtensionBrowser,
  maybeText,
  openExtensionPage,
  setInputValue,
  sleep,
  text,
  waitForFunction,
  waitForTestId,
  waitForTestIdGone,
} from "../lib/extension-browser.mjs";
import {
  extGenerateNormal,
  extImportGlobal,
  extOpenGenerator,
  extOpenOptions,
  extPopupGenerate,
  extPopupSite,
  extStore,
  extWaitOutcome,
  openActionPopupOnUrl,
  readExtPassword,
} from "./cross-validation.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_OUT = "reports/extension/runtime-safety.json";
const GOLDEN_RULE = { preset: "common72", length: 16, allowedClicks: [] };

function parseArgs(argv) {
  const args = {
    browser: "chrome",
    extensionDist: "extension/dist",
    only: ["params", "popup", "locks", "offline", "lifecycle", "static"],
    out: DEFAULT_OUT,
  };
  for (const raw of argv.slice(2)) {
    if (!raw.startsWith("--")) continue;
    const [key, ...rest] = raw.slice(2).split("=");
    const value = rest.length > 0 ? rest.join("=") : true;
    if (key === "browser") args.browser = String(value);
    else if (key === "extension-dist") args.extensionDist = String(value);
    else if (key === "only") args.only = String(value).split(",").map((s) => s.trim()).filter(Boolean);
    else if (key === "out") args.out = String(value);
    else throw new Error(`未知参数：--${key}`);
  }
  if (!["chrome", "edge", "both"].includes(args.browser)) throw new Error("--browser 只能是 chrome、edge 或 both");
  return args;
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

function readJsonFile(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function createRunner(results) {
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

function startHostServer() {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(
        `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>OnePass 运行时测试</title></head>` +
          `<body><h1>OnePass 运行时测试 ${req.url}</h1></body></html>`,
      );
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        port,
        localhostUrl: `http://localhost:${port}/a/index.html`,
        loopbackUrl: `http://127.0.0.1:${port}/b/index.html`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function launchSession(browser, extensionDist, userDataDir = undefined) {
  return launchExtensionBrowser({
    browser,
    dist: extensionDist,
    extraArgs: ["--no-proxy-server"],
    ...(userDataDir ? { userDataDir } : {}),
  });
}

function profileSignatureOf(store) {
  const p = store?.profile;
  if (!p) return "";
  return JSON.stringify([p.saltB64, p.fingerprint, p.defaults]);
}

async function openOptionsWithGlobalA(session, expectedFingerprint = GOLDEN_FINGERPRINT) {
  const options = await extOpenOptions(session);
  await extImportGlobal(options, await buildGlobalA(), { expectedFingerprint });
  return options;
}

async function ensurePolicyInput(page, testId) {
  if (!(await exists(page, testId, { visible: false }))) {
    if (await exists(page, "policy-toggle", { visible: true })) {
      await clickTestId(page, "policy-toggle", { viaDom: true });
    }
  }
  await waitForTestId(page, testId, { timeout: 10000, visible: false });
}

async function disableWebLocks(page) {
  const state = await page.evaluate(() => {
    try {
      Object.defineProperty(navigator, "locks", { configurable: true, get: () => undefined });
      return { disabled: !navigator.locks, method: "navigator" };
    } catch (error) {
      try {
        Object.defineProperty(Navigator.prototype, "locks", { configurable: true, get: () => undefined });
        return { disabled: !navigator.locks, method: "prototype" };
      } catch (error2) {
        return { disabled: false, error: `${error?.message} / ${error2?.message}` };
      }
    }
  });
  assert(state.disabled, `无法模拟 Web Locks 不可用：${state.error ?? "未知原因"}`);
  return state;
}

async function setOffline(page, offline) {
  const client = await page.createCDPSession();
  await client.send("Network.enable");
  await client.send("Network.emulateNetworkConditions", {
    offline,
    latency: 0,
    downloadThroughput: offline ? 0 : -1,
    uploadThroughput: offline ? 0 : -1,
  });
  return client;
}

/* ------------------------------ 专项用例 ------------------------------ */

async function caseParams(runCase, browser, extensionDist) {
  await runCase(
    `PARAM-INVALIDATION-${browser}`,
    "参数/配置变更、在途失效、取消后立即重生成不产生旧结果",
    async () => {
      const session = await launchSession(browser, extensionDist);
      const evidence = {};
      let generator = null;
      try {
        const options = await openOptionsWithGlobalA(session);
        await options.close();

        generator = await extOpenGenerator(session);
        const base = await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
        assertEqual(base, GOLDEN_PASSWORD, "基准生成与冻结黄金向量不一致");
        evidence.baselineGolden = true;

        // 结果存在时修改 Site ID，应立即清掉旧结果。
        await setInputValue(generator, "site-input", "other.example.com");
        await waitForTestIdGone(generator, "generated-password", { timeout: 8000 });
        evidence.siteChangeClearsResult = true;

        // 账号/轮换编号变化。
        await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
        if (!(await exists(generator, "revision-input", { visible: false }))) {
          await clickTestId(generator, "account-toggle", { viaDom: true });
        }
        await waitForTestId(generator, "revision-input", { timeout: 8000, visible: false });
        await setInputValue(generator, "revision-input", "1");
        await waitForTestIdGone(generator, "generated-password", { timeout: 8000 });
        evidence.revisionChangeClearsResult = true;

        // 主密码输入变化。
        await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
        await setInputValue(generator, "master-input", "another-master-123");
        await waitForTestIdGone(generator, "generated-password", { timeout: 8000 });
        evidence.masterChangeClearsResult = true;

        // 密码策略变化。
        await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
        await ensurePolicyInput(generator, "policy-length");
        await setInputValue(generator, "policy-length", "18");
        await waitForTestIdGone(generator, "generated-password", { timeout: 8000 });
        evidence.policyChangeClearsResult = true;
        await setInputValue(generator, "policy-length", "16");
        await sleep(100);

        // 在途派生期间修改 Site ID：旧计算不得显示。
        await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
        const cdp = await generator.createCDPSession();
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 20 });
        try {
          await setInputValue(generator, "site-input", "example.com");
          await setInputValue(generator, "master-input", GOLDEN_MASTER);
          await clickTestId(generator, "generate-button", { viaDom: true });
          await waitForTestId(generator, "cancel-button", { timeout: 15000, visible: true });
          const started = Date.now();
          await setInputValue(generator, "site-input", "inflight-change.example.com");
          await waitForTestIdGone(generator, "cancel-button", { timeout: 15000 });
          await sleep(1800);
          assert(
            !(await exists(generator, "generated-password", { visible: true })),
            "在途参数变化后仍显示旧结果",
          );
          await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
          // 旧任务已被作废；重新生成新参数应正常返回冻结值。
          const after = await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
          assertEqual(after, GOLDEN_PASSWORD, "在途失效后重新生成结果错误");
          evidence.inflightParamChange = {
            elapsedMs: Date.now() - started,
            oldResultSuppressed: true,
            regeneratedGolden: true,
          };
        } finally {
          await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => {});
          await cdp.detach().catch(() => {});
        }

        // 取消后立即重新生成。
        if (await exists(generator, "clear-result", { visible: true })) {
          await clickTestId(generator, "clear-result", { viaDom: true }).catch(() => {});
          await sleep(50);
        }
        const cdp2 = await generator.createCDPSession();
        await cdp2.send("Emulation.setCPUThrottlingRate", { rate: 20 });
        try {
          await setInputValue(generator, "site-input", "example.com");
          await setInputValue(generator, "master-input", GOLDEN_MASTER);
          await clickTestId(generator, "generate-button", { viaDom: true });
          await waitForTestId(generator, "cancel-button", { timeout: 15000, visible: true });
          await clickTestId(generator, "cancel-button", { viaDom: true });
          const cancelStarted = Date.now();
          await waitForTestId(generator, "master-input", { timeout: 8000, visible: true });
          await setInputValue(generator, "master-input", GOLDEN_MASTER);
          await clickTestId(generator, "generate-button", { viaDom: true });
          await cdp2.send("Emulation.setCPUThrottlingRate", { rate: 1 });
          const preCancelError = (await maybeText(generator, "ext-error").catch(() => null)) ?? "";
          await extWaitOutcome(generator, "取消后重生成", { prevError: preCancelError });
          const afterCancel = await readExtPassword(generator);
          assertEqual(afterCancel, GOLDEN_PASSWORD, "取消后重新生成结果错误");
          evidence.cancelThenRegenerate = {
            elapsedMs: Date.now() - cancelStarted,
            golden: true,
          };
        } finally {
          await cdp2.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => {});
          await cdp2.detach().catch(() => {});
        }

        return { evidence };
      } finally {
        if (generator) await generator.close().catch(() => {});
        await session.close().catch(() => {});
      }
    },
    { browser },
  );
}

async function expectedLocalhostPassword(browser) {
  const pwa = await startPwaSession({ repoRoot: REPO_ROOT, headless: true, browser });
  try {
    await pwa.importGlobalText(JSON.stringify(await buildGlobalA()), {
      expectedFingerprint: GOLDEN_FINGERPRINT,
    });
    await pwa.setAccountRevision({ account: "", revision: 0 });
    const password = await pwa.generateManual({
      site: "localhost",
      master: GOLDEN_MASTER,
      rule: GOLDEN_RULE,
    });
    assert(typeof password === "string" && password.length > 0, "PWA localhost 基准为空");
    return password;
  } finally {
    await pwa.close().catch(() => {});
  }
}

async function casePopup(runCase, browser, extensionDist) {
  await runCase(
    `POPUP-CONTEXT-${browser}`,
    "popup 自动/手动切换、标签页切换与重定向、无法取得 URL 时复制前复核",
    async () => {
      const server = await startHostServer();
      const session = await launchSession(browser, extensionDist);
      const evidence = {};
      try {
        const expectedLocalhost = await expectedLocalhostPassword(browser);
        const options = await openOptionsWithGlobalA(session);
        await options.close();

        // 自动识别 + 结果。
        const opened = await openActionPopupOnUrl(session, server.localhostUrl);
        try {
          const site = await extPopupSite(opened.popupPage);
          assertEqual(site.siteId, "localhost", "popup 自动 Site ID");
          assertEqual(site.manualMode, false, "popup 初始应处于自动模式");
          const autoPwd = await extPopupGenerate(opened.popupPage, GOLDEN_MASTER);
          assertEqual(autoPwd, expectedLocalhost, "popup 自动模式生成结果与 PWA 不一致");
          evidence.autoGenerate = { siteId: site.siteId, matchedPwa: true };

          // 自动 → 手动：旧结果必须清除，手动站点初值为当前站点。
          await clickTestId(opened.popupPage, "site-mode-manual", { viaDom: true });
          await waitForTestIdGone(opened.popupPage, "generated-password", { timeout: 8000 });
          const manualValue = await getInputValue(opened.popupPage, "manual-site-input");
          assertEqual(manualValue, "localhost", "切换手动模式时未带入当前站点标识");
          evidence.autoToManual = { staleResultCleared: true, manualValue };

          // 手动模式生成，再切回自动：仍能识别当前标签页且旧结果清除。
          await setInputValue(opened.popupPage, "master-input", GOLDEN_MASTER);
          await clickTestId(opened.popupPage, "generate-button", { viaDom: true });
          await waitForFunction(
            opened.popupPage,
            () => {
              const el = document.querySelector('[data-testid="generated-password"]');
              return !!el && el.getClientRects().length > 0 && (el.textContent ?? "").trim().length > 0;
            },
            { timeout: 60000, description: "popup 手动模式生成" },
          );
          const manualPwd = await readExtPassword(opened.popupPage);
          assertEqual(manualPwd, expectedLocalhost, "popup 手动模式生成与 PWA 不一致");
          if (await exists(opened.popupPage, "site-mode-auto", { visible: true })) {
            await clickTestId(opened.popupPage, "site-mode-auto", { viaDom: true });
            await waitForTestIdGone(opened.popupPage, "generated-password", { timeout: 8000 });
            await waitForFunction(
              opened.popupPage,
              () => {
                const host = document.querySelector('[data-testid="site-host"]');
                return !!host && host.getClientRects().length > 0;
              },
              { timeout: 15000, description: "切回自动后重新识别标签页" },
            );
            const backSite = await extPopupSite(opened.popupPage);
            assertEqual(backSite.siteId, "localhost", "切回自动后 Site ID 未从当前标签页重新识别");
            evidence.manualToAuto = { staleResultCleared: true, siteId: backSite.siteId };
          } else {
            throw new Error("手动模式下未找到切回自动按钮");
          }

          // 先生成自动模式结果，再模拟复制前 query 无法返回 url：结果必须清除且不写剪贴板。
          await setInputValue(opened.popupPage, "master-input", GOLDEN_MASTER);
          await clickTestId(opened.popupPage, "generate-button", { viaDom: true });
          await waitForFunction(
            opened.popupPage,
            () => {
              const el = document.querySelector('[data-testid="generated-password"]');
              return !!el && el.getClientRects().length > 0;
            },
            { timeout: 60000, description: "复制前复核用例的结果" },
          );
          const stub = await opened.popupPage.evaluate(() => {
            window.__cvCopyCalls = 0;
            try {
              Object.defineProperty(navigator.clipboard, "writeText", {
                configurable: true,
                value: async () => {
                  window.__cvCopyCalls += 1;
                },
              });
              const original = chrome.tabs.query;
              Object.defineProperty(chrome.tabs, "query", {
                configurable: true,
                value: async () => [{ id: 424242, url: undefined }],
              });
              return { ok: true, originalQueryStored: typeof original === "function" };
            } catch (error) {
              return { ok: false, error: String(error?.message ?? error) };
            }
          });
          assert(stub.ok, `无法注入当前标签页 URL 不可用场景：${stub.error ?? ""}`);
          await clickTestId(opened.popupPage, "copy-password", { viaDom: true });
          await waitForTestIdGone(opened.popupPage, "generated-password", { timeout: 8000 });
          const copyResult = await opened.popupPage.evaluate(() => ({
            calls: window.__cvCopyCalls,
            error: document.querySelector('[data-testid="ext-error"]')?.textContent?.trim() ?? "",
            notice: document.querySelector('[data-testid="ext-notice"]')?.textContent?.trim() ?? "",
          }));
          assertEqual(copyResult.calls, 0, "无法取得当前标签页 URL 时仍写入了剪贴板");
          evidence.copyGuard = { stub, ...copyResult, resultCleared: true };
        } finally {
          await opened.cleanup().catch(() => {});
        }

        // 自动模式结果存在时切换标签页：旧结果不可见（popup 可关闭或结果被清除）。
        const switchOpened = await openActionPopupOnUrl(session, server.localhostUrl);
        let otherTab = null;
        try {
          await extPopupGenerate(switchOpened.popupPage, GOLDEN_MASTER);
          otherTab = await session.browser.newPage();
          await otherTab.goto(server.loopbackUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
          await otherTab.bringToFront();
          await sleep(1200);
          const closed = switchOpened.popupPage.isClosed();
          let cleared = false;
          if (!closed) {
            try {
              await waitForTestIdGone(switchOpened.popupPage, "generated-password", { timeout: 8000 });
              cleared = true;
            } catch {
              cleared = false;
            }
          }
          assert(closed || cleared, "标签页切换后自动模式旧结果仍然可见");
          evidence.tabSwitch = { popupClosed: closed, resultCleared: cleared };
        } finally {
          if (otherTab) await otherTab.close().catch(() => {});
          await switchOpened.cleanup().catch(() => {});
        }

        // 计算期间标签页重定向：最终不得显示旧站点结果。
        const redirectOpened = await openActionPopupOnUrl(session, server.localhostUrl);
        let popupCdp = null;
        try {
          await extPopupGenerate(redirectOpened.popupPage, GOLDEN_MASTER);
          await clickTestId(redirectOpened.popupPage, "clear-result", { viaDom: true }).catch(() => {});
          const popupTarget = session.browser.targets().find((t) => /\/popup\.html(?:$|[?#])/.test(t.url()));
          assert(popupTarget, "找不到 action popup 目标以设置 CPU 节流");
          popupCdp = await popupTarget.createCDPSession();
          await popupCdp.send("Emulation.setCPUThrottlingRate", { rate: 20 });
          await setInputValue(redirectOpened.popupPage, "master-input", GOLDEN_MASTER);
          await clickTestId(redirectOpened.popupPage, "generate-button", { viaDom: true });
          await waitForTestId(redirectOpened.popupPage, "cancel-button", { timeout: 15000, visible: true });
          await redirectOpened.tabPage.goto(server.loopbackUrl, {
            waitUntil: "domcontentloaded",
            timeout: 30000,
          });
          await popupCdp.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => {});
          await sleep(900);
          const closed = redirectOpened.popupPage.isClosed();
          let cleared = false;
          if (!closed) {
            try {
              await waitForTestIdGone(redirectOpened.popupPage, "generated-password", { timeout: 10000 });
              cleared = true;
            } catch {
              cleared = false;
            }
          }
          assert(closed || cleared, "目标页重定向后仍显示旧站点密码结果");
          evidence.inflightRedirect = { popupClosed: closed, resultCleared: cleared };
        } finally {
          if (popupCdp) await popupCdp.detach().catch(() => {});
          await redirectOpened.cleanup().catch(() => {});
        }

        return { evidence: { ...evidence, pwaExpectedLocalhost: true } };
      } finally {
        await server.close().catch(() => {});
        await session.close().catch(() => {});
      }
    },
    { browser },
  );
}

async function caseLocks(runCase, browser, extensionDist) {
  await runCase(
    `LOCK-FALLBACK-${browser}`,
    "Web Locks 不可用时读取与生成仍可用、持久化写入被拒绝且存储不被改写",
    async () => {
      const session = await launchSession(browser, extensionDist);
      const evidence = {};
      let options = null;
      let generator = null;
      try {
        options = await openOptionsWithGlobalA(session);
        const before = (await extStore(options)).store;
        assertEqual(before.profile.defaults.length, 16, "初始默认长度应为 16");
        const disabled = await disableWebLocks(options);
        evidence.optionsLocksDisabled = disabled;
        await ensurePolicyInput(options, "policy-length");
        await setInputValue(options, "policy-length", "18");
        await clickTestId(options, "save-defaults", { viaDom: true });
        let errorText = "";
        try {
          await waitForFunction(
            options,
            () => {
              const el = document.querySelector('[data-testid="ext-error"]');
              return !!el && el.getClientRects().length > 0 && (el.textContent ?? "").trim().length > 0;
            },
            { timeout: 10000, description: "扩展拒绝无锁持久化写入" },
          );
          errorText = (await maybeText(options, "ext-error")) ?? "";
        } catch {
          errorText = "";
        }
        assert(
          /Web Locks|不支持|锁|协调|写入/.test(errorText),
          `无锁环境下保存默认规则未返回明确拒绝：${JSON.stringify(errorText)}`,
        );
        const after = (await extStore(options)).store;
        assertEqual(profileSignatureOf(after), profileSignatureOf(before), "无锁保存失败后存储却被改写");
        evidence.optionsWriteRejected = { errorText, storeUnchanged: true };

        // 生成页禁用 Web Locks 后仍应正常读取存储并离线派生。
        generator = await extOpenGenerator(session);
        const genDisabled = await disableWebLocks(generator);
        const password = await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
        assertEqual(password, GOLDEN_PASSWORD, "无 Web Locks 时生成结果错误");
        const afterGen = (await extStore(generator)).store;
        assertEqual(profileSignatureOf(afterGen), profileSignatureOf(before), "无锁生成改写了存储");
        evidence.generator = { locksDisabled: genDisabled, golden: true, storeUnchanged: true };
        return { evidence };
      } finally {
        if (generator) await generator.close().catch(() => {});
        if (options) await options.close().catch(() => {});
        await session.close().catch(() => {});
      }
    },
    { browser },
  );
}

async function caseOffline(runCase, browser, extensionDist) {
  await runCase(
    `OFFLINE-${browser}`,
    "扩展离线生成与 PWA 离线生成（输出与在线一致）",
    async () => {
      const results = {};
      const session = await launchSession(browser, extensionDist);
      let generator = null;
      let pwa = null;
      try {
        const options = await openOptionsWithGlobalA(session);
        await options.close();
        generator = await extOpenGenerator(session);
        const externalRequests = [];
        generator.on("request", (req) => {
          if (/^https?:\/\//i.test(req.url())) externalRequests.push(req.url());
        });
        const onlineExt = await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
        assertEqual(onlineExt, GOLDEN_PASSWORD, "扩展在线生成失败");
        const cdp = await setOffline(generator, true);
        try {
          await clickTestId(generator, "clear-result", { viaDom: true }).catch(() => {});
          await setInputValue(generator, "site-input", "example.com");
          const offlineExt = await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
          assertEqual(offlineExt, GOLDEN_PASSWORD, "扩展离线生成结果不一致");
          assertEqual(externalRequests.length, 0, "扩展离线生成期间出现外部 HTTP 请求");
          results.extension = { offlineGolden: true, externalHttpRequests: externalRequests };
        } finally {
          await cdp.send("Network.emulateNetworkConditions", {
            offline: false,
            latency: 0,
            downloadThroughput: -1,
            uploadThroughput: -1,
          }).catch(() => {});
          await cdp.detach().catch(() => {});
        }

        pwa = await startPwaSession({ repoRoot: REPO_ROOT, headless: true, browser });
        await pwa.importGlobalText(JSON.stringify(await buildGlobalA()), {
          expectedFingerprint: GOLDEN_FINGERPRINT,
        });
        await pwa.setAccountRevision({ account: "", revision: 0 });
        const onlinePwa = await pwa.generateManual({
          site: "example.com",
          master: GOLDEN_MASTER,
          rule: GOLDEN_RULE,
        });
        assertEqual(onlinePwa, GOLDEN_PASSWORD, "PWA 在线生成失败");
        const pwaCdp = await setOffline(pwa.page, true);
        let offlineReload = false;
        try {
          try {
            await pwaCdp.send("Page.enable");
            await pwa.page.reload({ waitUntil: "domcontentloaded", timeout: 20000 });
            offlineReload = true;
            await pwa.ensureGenerateView();
          } catch {
            offlineReload = false;
          }
          const offlinePwa = await pwa.generateManual({
            site: "example.com",
            master: GOLDEN_MASTER,
            rule: GOLDEN_RULE,
          });
          assertEqual(offlinePwa, GOLDEN_PASSWORD, "PWA 离线生成结果不一致");
          results.pwa = { offlineGolden: true, offlineReload, onlineMatched: true };
        } finally {
          await pwaCdp.send("Network.emulateNetworkConditions", {
            offline: false,
            latency: 0,
            downloadThroughput: -1,
            uploadThroughput: -1,
          }).catch(() => {});
          await pwaCdp.detach().catch(() => {});
        }
        return { evidence: results };
      } finally {
        if (generator) await generator.close().catch(() => {});
        if (pwa) await pwa.close().catch(() => {});
        await session.close().catch(() => {});
      }
    },
    { browser },
  );
}

function prepareWorkDir(browser, label, sourceDist) {
  const base = path.join(
    REPO_ROOT,
    "reports",
    "extension",
    "tmp",
    "lifecycle",
    `${browser}-${Date.now()}-${label}`,
  );
  ensureDir(base);
  const ext = path.join(base, "ext");
  cpSync(sourceDist, ext, { recursive: true });
  const userDir = (name) => ensureDir(path.join(base, name));
  return { base, ext, userDir };
}

async function launchWithRetry(browser, extensionDir, userDataDir, attempts = 5) {
  let lastError = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await launchSession(browser, extensionDir, userDataDir);
    } catch (error) {
      lastError = error;
      await sleep(600);
    }
  }
  throw lastError ?? new Error("扩展启动重试失败");
}

async function importAAndGenerateGolden(session, label) {
  const options = await extOpenOptions(session);
  try {
    await extImportGlobal(options, await buildGlobalA(), { expectedFingerprint: GOLDEN_FINGERPRINT });
    const store = (await extStore(options)).store;
    assertEqual(store?.profile?.fingerprint, GOLDEN_FINGERPRINT, `${label} 配置指纹`);
  } finally {
    await options.close().catch(() => {});
  }
  const generator = await extOpenGenerator(session);
  try {
    const pwd = await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
    assertEqual(pwd, GOLDEN_PASSWORD, `${label} 生成密码`);
    return pwd;
  } finally {
    await generator.close().catch(() => {});
  }
}

async function caseLifecycle(runCase, browser, extensionDist) {
  await runCase(
    `LIFECYCLE-${browser}`,
    "浏览器重启、扩展重新加载、卸载重装后的配置保留与恢复",
    async () => {
      const work = prepareWorkDir(browser, "lifecycle", extensionDist);
      const evidence = {};
      // 1) 浏览器重启后保留配置。
      let session = await launchWithRetry(browser, work.ext, work.userDir("restart"));
      try {
        await importAAndGenerateGolden(session, "浏览器重启前");
      } finally {
        await session.close().catch(() => {});
      }
      await sleep(900);
      session = await launchWithRetry(browser, work.ext, work.userDir("restart"));
      try {
        const options = await extOpenOptions(session);
        const store = (await extStore(options)).store;
        assertEqual(store?.profile?.fingerprint, GOLDEN_FINGERPRINT, "浏览器重启后配置指纹");
        await options.close().catch(() => {});
        const generator = await extOpenGenerator(session);
        const pwd = await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
        assertEqual(pwd, GOLDEN_PASSWORD, "浏览器重启后生成密码");
        await generator.close().catch(() => {});
        evidence.browserRestart = { configPersisted: true, golden: true };
      } finally {
        await session.close().catch(() => {});
      }

      // 2) 扩展 reload（chrome://extensions 的重新加载按钮）后保留配置。
      session = await launchWithRetry(browser, work.ext, work.userDir("reload"));
      try {
        await importAAndGenerateGolden(session, "扩展重载前");
        const extensionsPage = await session.browser.newPage();
        await extensionsPage.goto("chrome://extensions", { waitUntil: "domcontentloaded", timeout: 30000 });
        await sleep(1200);
        const devMode = await extensionsPage.evaluate(() => {
          const findId = (root, id) => {
            for (const el of root.querySelectorAll("*")) {
              if (el.id === id) return el;
              if (el.shadowRoot) {
                const found = findId(el.shadowRoot, id);
                if (found) return found;
              }
            }
            return null;
          };
          const chromeToggle = findId(document, "devMode");
          if (chromeToggle) {
            const alreadyEnabled = Boolean(chromeToggle.checked);
            if (!alreadyEnabled) chromeToggle.click();
            return { found: true, ui: "chrome", alreadyEnabled };
          }
          const edgeToggle = findId(document, "dev-switch");
          if (edgeToggle) {
            const alreadyEnabled =
              Boolean(edgeToggle.checked) ||
              edgeToggle.hasAttribute("checked") ||
              edgeToggle.getAttribute("aria-checked") === "true";
            if (!alreadyEnabled) edgeToggle.click();
            return { found: true, ui: "edge", alreadyEnabled };
          }
          return { found: false };
        });
        assert(devMode.found, "未找到 chrome://extensions 开发者模式开关");
        await sleep(1000);
        let clicked = await extensionsPage.evaluate((extensionId) => {
          const findAndClick = (root) => {
            for (const el of root.querySelectorAll("*")) {
              if (el.id === extensionId && el.shadowRoot) {
                const button =
                  el.shadowRoot.getElementById("dev-reload-button") ??
                  el.shadowRoot.querySelector('cr-icon-button#dev-reload-button, [title="重新加载"], [aria-label="重新加载"]');
                if (button) {
                  button.click();
                  return true;
                }
              }
              if (el.shadowRoot && findAndClick(el.shadowRoot)) return true;
            }
            return false;
          };
          return findAndClick(document);
        }, session.extensionId);
        if (!clicked) {
          clicked = await extensionsPage.evaluate(() => {
            const findAndClick = (root) => {
              for (const el of root.querySelectorAll("*")) {
                if (el.shadowRoot) {
                  const text = (el.shadowRoot.textContent || "").replace(/\s+/g, " ").trim();
                  if (text.includes("OnePass") && text.includes("重新加载")) {
                    const button = [...el.shadowRoot.querySelectorAll("fluent-button, button")].find(
                      (candidate) => (candidate.textContent || "").trim() === "重新加载",
                    );
                    if (button) {
                      button.click();
                      return true;
                    }
                  }
                  if (findAndClick(el.shadowRoot)) return true;
                }
              }
              return false;
            };
            return findAndClick(document);
          });
        }
        assert(clicked, "未在 chrome://extensions 找到扩展重新加载按钮");
        await sleep(2200);
        await extensionsPage.close().catch(() => {});
        let reopened = null;
        let lastError = null;
        for (let i = 0; i < 8 && !reopened; i += 1) {
          try {
            reopened = await extOpenOptions(session);
          } catch (error) {
            lastError = error;
            await sleep(500);
          }
        }
        assert(reopened, `扩展重载后无法重新打开 Options：${lastError?.message ?? ""}`);
        const store = (await extStore(reopened)).store;
        assertEqual(store?.profile?.fingerprint, GOLDEN_FINGERPRINT, "扩展重载后配置指纹");
        await reopened.close().catch(() => {});
        const generator = await extOpenGenerator(session);
        const pwd = await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
        assertEqual(pwd, GOLDEN_PASSWORD, "扩展重载后生成密码");
        await generator.close().catch(() => {});
        evidence.extensionReload = {
          method: `${devMode.ui === "edge" ? "edge://extensions" : "chrome://extensions"}#reload-button`,
          developerModeEnabled: true,
          configPersisted: true,
          golden: true,
        };
      } finally {
        await session.close().catch(() => {});
      }

      // 3) 卸载后重装（全新用户目录），通过外部全局配置文件恢复。
      session = await launchWithRetry(browser, work.ext, work.userDir("reinstall"));
      try {
        const options = await extOpenOptions(session);
        const storeBefore = (await extStore(options)).store;
        assert(!storeBefore?.profile, "重装后的全新用户目录不应存在全局配置");
        await extImportGlobal(options, await buildGlobalA(), { expectedFingerprint: GOLDEN_FINGERPRINT });
        const storeAfter = (await extStore(options)).store;
        assertEqual(storeAfter?.profile?.fingerprint, GOLDEN_FINGERPRINT, "重装导入外部配置后指纹");
        await options.close().catch(() => {});
        const generator = await extOpenGenerator(session);
        const pwd = await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
        assertEqual(pwd, GOLDEN_PASSWORD, "重装导入外部配置后生成密码");
        await generator.close().catch(() => {});
        evidence.reinstallRestore = {
          freshProfileEmpty: true,
          restoredFromExternalFile: true,
          golden: true,
        };
      } finally {
        await session.close().catch(() => {});
      }
      return { evidence };
    },
    { browser },
  );
}

async function caseExtensionUpdate(runCase, browser, extensionDist) {
  await runCase(
    `UPDATE-${browser}`,
    "同一路径替换构建产物（模拟扩展更新）后配置保留且密码输出一致",
    async () => {
      const oldDist = path.join(REPO_ROOT, "reports", "extension", "update-baseline-dist");
      assert(
        existsSync(path.join(oldDist, "manifest.json")),
        "缺少旧版构建报告目录 reports/extension/update-baseline-dist",
      );
      const work = prepareWorkDir(browser, "update", oldDist);
      const oldAssets = readdirSync(path.join(work.ext, "assets")).filter((n) => n.startsWith("GeneratePanel-"));
      const oldHashBefore = readFileSync(path.join(work.ext, "manifest.json")).toString("utf8");
      const userDir = work.userDir("profile");
      let session = await launchWithRetry(browser, work.ext, userDir);
      let oldPwd = null;
      try {
        oldPwd = await importAAndGenerateGolden(session, "更新前旧构建");
      } finally {
        await session.close().catch(() => {});
      }
      await sleep(900);
      rmSync(work.ext, { recursive: true, force: true });
      cpSync(path.resolve(REPO_ROOT, extensionDist), work.ext, { recursive: true });
      const newAssets = readdirSync(path.join(work.ext, "assets")).filter((n) => n.startsWith("GeneratePanel-"));
      const newManifest = readFileSync(path.join(work.ext, "manifest.json")).toString("utf8");
      assertEqual(oldHashBefore, newManifest, "模拟更新应保持 manifest 版本一致");
      session = await launchWithRetry(browser, work.ext, userDir);
      try {
        const options = await extOpenOptions(session);
        const store = (await extStore(options)).store;
        assertEqual(store?.profile?.fingerprint, GOLDEN_FINGERPRINT, "扩展更新后配置指纹");
        await options.close().catch(() => {});
        const generator = await extOpenGenerator(session);
        const newPwd = await extGenerateNormal(generator, { site: "example.com", master: GOLDEN_MASTER });
        assertEqual(newPwd, oldPwd, "扩展更新前后密码输出不一致");
        assertEqual(newPwd, GOLDEN_PASSWORD, "扩展更新后密码与冻结向量不一致");
        await generator.close().catch(() => {});
        return {
          evidence: {
            configPersisted: true,
            oldGolden: oldPwd,
            newGolden: newPwd,
            oldGeneratePanelAssets: oldAssets,
            newGeneratePanelAssets: newAssets,
            simulatedUpdate: oldAssets.join(",") !== newAssets.join(","),
          },
        };
      } finally {
        await session.close().catch(() => {});
      }
    },
    { browser },
  );
}

function walkFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

async function caseStatic(runCase, extensionDist) {
  await runCase(
    "STATIC-SAFETY",
    "扩展生产产物权限/CSP/测试秘密与调试入口静态核查",
    async () => {
      const dist = path.resolve(REPO_ROOT, extensionDist);
      const manifestPath = path.join(dist, "manifest.json");
      assert(existsSync(manifestPath), `缺少构建 manifest：${manifestPath}`);
      const manifest = readJsonFile(manifestPath);
      const extensionPackage = readJsonFile(path.join(REPO_ROOT, "extension", "package.json"));
      assertEqual(manifest.manifest_version, 3, "manifest_version");
      assertEqual(manifest.version, extensionPackage.version, "扩展构建版本");
      assertEqual(JSON.stringify(manifest.permissions), JSON.stringify(["activeTab", "storage"]), "扩展权限");
      assert(!manifest.host_permissions, "不应声明 host_permissions");
      assert(!manifest.optional_permissions, "不应声明 optional_permissions");
      assert(!manifest.content_scripts, "不应声明 content_scripts");
      assert(!manifest.background, "不应声明 background");
      assert(!manifest.update_url, "不应声明 update_url");
      const csp = manifest.content_security_policy?.extension_pages ?? "";
      for (const required of ["default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "object-src 'self'"]) {
        assert(csp.includes(required), `CSP 缺少 ${required}`);
      }
      assert(!/(^|[\s;])'unsafe-eval'($|[\s;])/.test(csp), "CSP 不得包含 'unsafe-eval'");
      assert(!/(^|[\s;])'unsafe-inline'($|[\s;])/.test(csp), "CSP 不得包含 'unsafe-inline'");
      const files = walkFiles(dist);
      const mapFiles = files.filter((f) => f.endsWith(".map"));
      assertEqual(mapFiles.length, 0, "生产产物不应包含 source map");
      const forbidden = ["test-only-master", "onepass-e2e", "__onepass", "GV-001", "cross-validation", "runtime-safety"];
      const hits = [];
      for (const file of files) {
        const buf = readFileSync(file);
        for (const marker of forbidden) {
          if (buf.indexOf(marker) !== -1) hits.push({ file: path.relative(REPO_ROOT, file), marker });
        }
      }
      assertEqual(hits.length, 0, `构建产物包含测试标记：${JSON.stringify(hits.slice(0, 5))}`);
      const names = files.map((f) => path.relative(dist, f).replaceAll("\\", "/"));
      const suspicious = names.filter((n) => /(^|\/)(test|tests|e2e|debug|fixture|spec)[^/]*$/i.test(n));
      assertEqual(suspicious.length, 0, `构建产物包含疑似测试文件：${JSON.stringify(suspicious)}`);
      const hasWorker = names.some((n) => /assets\/worker-[^/]+\.js$/.test(n));
      const hasWasm = names.filter((n) => /\.wasm$/.test(n)).length;
      assert(hasWorker, "构建产物缺少 Worker 脚本");
      assert(hasWasm >= 2, `构建产物 wasm 文件不足：${hasWasm}`);
      return {
        evidence: {
          manifest: {
            name: manifest.name,
            version: manifest.version,
            minimum_chrome_version: manifest.minimum_chrome_version,
            permissions: manifest.permissions,
            csp,
          },
          files: names.length,
          forbiddenHits: hits,
          hasWorker,
          wasmFiles: hasWasm,
        },
      };
    },
  );
}

async function main() {
  const args = parseArgs(process.argv);
  const outPath = path.resolve(REPO_ROOT, args.out);
  ensureDir(path.dirname(outPath));
  ensureDir(path.join(REPO_ROOT, "reports", "extension", "tmp"));
  const extensionDist = path.resolve(REPO_ROOT, args.extensionDist);
  const browsers = args.browser === "both" ? ["chrome", "edge"] : [args.browser];
  const results = {
    schemaVersion: 1,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    extensionDist,
    browsers,
    selected: args.only,
    cases: [],
  };
  const { runCase } = createRunner(results);
  const wants = (name) => args.only.includes(name);
  try {
    if (wants("params")) {
      for (const browser of browsers) await caseParams(runCase, browser, extensionDist);
    }
    if (wants("popup")) {
      for (const browser of browsers) await casePopup(runCase, browser, extensionDist);
    }
    if (wants("locks")) {
      for (const browser of browsers) await caseLocks(runCase, browser, extensionDist);
    }
    if (wants("offline")) {
      for (const browser of browsers) await caseOffline(runCase, browser, extensionDist);
    }
    if (wants("lifecycle")) {
      for (const browser of browsers) {
        await caseLifecycle(runCase, browser, extensionDist);
        await caseExtensionUpdate(runCase, browser, extensionDist);
      }
    }
    if (wants("static")) await caseStatic(runCase, extensionDist);
  } finally {
    results.finishedAt = new Date().toISOString();
    writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
  }
  const pass = results.cases.filter((c) => c.status === "PASS").length;
  const fail = results.cases.filter((c) => c.status === "FAIL").length;
  console.log(`[runtime] 结果：${outPath}；PASS=${pass} FAIL=${fail}`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`[runtime] 致命错误：${error?.stack ?? error}`);
  process.exitCode = 1;
});
