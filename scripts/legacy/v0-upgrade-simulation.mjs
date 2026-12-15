/**
 * Stage 3 · 历史升级模拟（0.5.0 根路径部署 → 统一构建产物 dist/）
 *
 * 场景（同一静态服务、同一 origin）：
 *   A. 根路径服务 0.5.0 归档 → 打开根安装页与 /pwa.html，等旧根 SW（scope=/、脚本 /sw.js）
 *      注册并完成预缓存；写入虚构配置（onepass.salt/itCount/passOutLen/charset/user-confirm），
 *      创建其他应用数据（localStorage other.app.data、CacheStorage other-cache），生成密码。
 *   B. 同端口把根切换为 dist/ 快照（根版本选择页 + /v0/ + /v1/）→ 刷新页面，验证：
 *      - 旧根 SW 是否被退役、是否还控制页面；
 *      - /v0/ 下 0.5.1 新 SW（scope=/v0/）是否注册；
 *      - /v1/ SW（scope=/v1/）是否不受影响；
 *      - 旧配置在 /v0/pwa.html 下是否仍可用、生成结果是否与升级前一致；
 *      - 1pass-* / image-cache / onepass-v0-* / onepass-v1-* / other-cache 各自去向。
 *   C. 在 /v0/pwa.html 点击“重置”（#reset）→ 只允许删除 v0 自己的 5 个 localStorage 键。
 *
 * 说明：
 *   - 服务端只发 Content-Type / Content-Length，不注入 COOP/COEP/CSP/Cache-Control；
 *   - 页面侧 `page.setCacheEnabled(false)` 仅关闭 HTTP 缓存，避免切换根目录后读到旧的
 *     HTML/JS；Service Worker 缓存不受影响，这是本模拟要验证的对象；
 *   - dist 先做字节级快照（含 SHA256 清单）再服务，避免其它并行构建改变证据。
 *   - 判据边界（B3）：0.5.0 旧 SW 用 cacheFirst 拦截 /app.js，因此“旧 SW 是否遮蔽 app.js”
 *     只影响 B3 自然路径是否成功。dist 已改为退役脚本内联 + 入口资源 `?v=<buildId>`：
 *     内联脚本不经过旧 SW 资源路由，版本化 URL 不命中旧 precache 键，遮蔽条件不再成立。
 *     探针分支（CDP 绕过 SW）仅在自然路径失败时运行，用于定位缺陷，不作为通过条件。
 *
 * 用法：
 *   node scripts/legacy/v0-upgrade-simulation.mjs [--dist dist] [--out <json>]
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { launchBrowser } from "../lib/browser.mjs";
import { startStaticServer } from "./lib/static-server.mjs";
import {
  TEST_PASSWORD,
  charsetCheck,
  fillAndGenerate,
  gotoAndWaitForm,
  pageState,
  prepareBrowserPage,
  runtimeSnapshot,
} from "./lib/v0-page.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const V0_VERSION = JSON.parse(readFileSync(path.join(ROOT, "v0", "package.json"), "utf8")).version;
const BASELINE_DIR = path.join(ROOT, "validation/baseline-v0-0.5.0");
const ARTIFACT_DIR = path.join(ROOT, "reports/Stage3_验证/_raw/legacy");
const DEFAULT_OUT = path.join(ARTIFACT_DIR, "v0_upgrade_simulation.json");

/** 当前静态服务实例：仅用于把每阶段的 HTTP 请求记入证据。 */
let activeServer = null;

const REQUIRED_DIST_FILES = [
  "index.html",
  "pwa.html",
  "app.js",
  "styles.css",
  "build-meta.json",
  "v0/pwa.html",
  "v0/app.js",
  "v0/sw.js",
  "v1/index.html",
  "v1/sw.js",
];

const FICTIONAL_CONFIG = {
  salt: "Stage3-Upgrade-Fictional-Salt-2026",
  itCount: "777",
  passOutLen: "24",
  charset: "62",
};

const CASE = {
  site: "upgrade.example.test",
  account: "legacy-user",
  password: TEST_PASSWORD,
  params: {
    charset: Number(FICTIONAL_CONFIG.charset),
    passOutLen: Number(FICTIONAL_CONFIG.passOutLen),
    itCount: Number(FICTIONAL_CONFIG.itCount),
    salt: FICTIONAL_CONFIG.salt,
  },
};

const OTHER_APP_DATA = JSON.stringify({ app: "other", marker: "stage3-other-app", version: 1 });

function parseArgs(argv) {
  const args = { dist: path.join(ROOT, "dist"), out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--dist") args.dist = path.resolve(process.cwd(), argv[++i]);
    else if (argv[i] === "--out") args.out = path.resolve(process.cwd(), argv[++i]);
  }
  return args;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sha256File(filePath) {
  const buffer = await fsp.readFile(filePath);
  return createHash("sha256").update(buffer).digest("hex");
}

async function listFilesRecursive(dir, base = dir) {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const relative = path.relative(base, full).split(path.sep).join("/");
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursive(full, base)));
    } else if (entry.isFile()) {
      const stat = await fsp.stat(full);
      files.push({ path: relative, size: stat.size, sha256: await sha256File(full) });
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

async function snapshotDist(distDir) {
  const meta = JSON.parse(await fsp.readFile(path.join(distDir, "build-meta.json"), "utf8"));
  // 统一构建的根入口按 build-meta.json 的 serviceWorker.root 决定是否产出根 sw.js：
  // 当前设计为 "none"（根入口不再注册 SW），因此根 sw.js 不作为必需文件。
  const missing = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    missing.length = 0;
    for (const relative of REQUIRED_DIST_FILES) {
      try {
        await fsp.access(path.join(distDir, relative));
      } catch {
        missing.push(relative);
      }
    }
    if (!missing.length) break;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  if (missing.length) {
    throw new Error(`dist 不完整，缺少：${missing.join(", ")}；请先完成统一构建`);
  }
  const rootSwFile = path.join(distDir, "sw.js");
  let rootSwPresent = false;
  try {
    await fsp.access(rootSwFile);
    rootSwPresent = true;
  } catch {
    rootSwPresent = false;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = path.join(ARTIFACT_DIR, `dist-snapshot-${meta.buildId}-${stamp}`);
  await fsp.cp(distDir, target, { recursive: true });
  const files = await listFilesRecursive(target);
  await fsp.writeFile(
    path.join(target, "SNAPSHOT_SHA256SUMS.json"),
    JSON.stringify({ snapshotOf: distDir, buildMeta: meta, files }, null, 2) + "\n",
    "utf8",
  );
  return {
    dir: target,
    meta,
    files,
    totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    rootSwPresent,
  };
}

function check(result, name, condition, detail) {
  const record = { name, pass: !!condition, detail: detail === undefined ? null : detail };
  result.assertions.push(record);
  console.log(`CHECK ${record.pass ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail).slice(0, 240)}`);
  return record.pass;
}

async function recordPhase(result, page, name, extra = {}) {
  const requestStart = activeServer ? activeServer.requests.length : 0;
  const snapshot = await runtimeSnapshot(page);
  const state = await pageState(page).catch(() => null);
  const httpRequests = activeServer
    ? activeServer.requests.slice(requestStart).map((request) => ({
        method: request.method,
        url: request.url,
        status: request.status,
      }))
    : [];
  result.phases[name] = {
    at: new Date().toISOString(),
    url: snapshot.url,
    snapshot,
    pageState: state,
    httpRequests,
    ...extra,
  };
  console.log(
    `PHASE ${name} url=${snapshot.url} version=${state && state.versionLabel} regs=[${snapshot.registrations
      .map((item) => `${item.scope}|${item.scriptURL}`)
      .join(", ")}] caches=[${Object.keys(snapshot.caches).join(", ")}] controller=${snapshot.controller}`,
  );
  return result.phases[name];
}

function hasRegistration(snapshot, scopeSuffix, scriptSuffix) {
  return (snapshot.registrations || []).some(
    (item) => item.scope.endsWith(scopeSuffix) && (!scriptSuffix || (item.scriptURL || "").endsWith(scriptSuffix)),
  );
}

/** 是否存在 scope 恰为站点根（pathname === "/"）的注册；避免 endsWith("/") 误匹配 /v0/、/v1/。 */
function hasRootScopeRegistration(snapshot) {
  return (snapshot.registrations || []).some((item) => {
    try {
      return new URL(item.scope).pathname === "/";
    } catch {
      return false;
    }
  });
}

function cacheNames(snapshot) {
  return Object.keys(snapshot.caches || {});
}

async function waitFor(page, predicate, arg, timeoutMs = 20000) {
  try {
    await page.waitForFunction(predicate, { timeout: timeoutMs, polling: 200 }, arg);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const logs = [];
  const result = {
    stage: "Stage3 · 历史升级模拟（0.5.0 → 统一构建 dist）",
    generatedAt: new Date().toISOString(),
    environment: null,
    baseline: { dir: BASELINE_DIR },
    distSnapshot: null,
    fictionalConfig: FICTIONAL_CONFIG,
    testCase: CASE,
    phases: {},
    generations: {},
    assertions: [],
    summary: {},
  };

  // ---------- 0. dist 快照 ----------
  const snapshot = await snapshotDist(args.dist);
  result.distSnapshot = {
    dir: snapshot.dir,
    buildMeta: snapshot.meta,
    fileCount: snapshot.files.length,
    totalBytes: snapshot.totalBytes,
    requiredFiles: REQUIRED_DIST_FILES,
    rootSwPresent: snapshot.rootSwPresent,
    rootSwMode: snapshot.meta && snapshot.meta.serviceWorker ? snapshot.meta.serviceWorker.root : null,
  };
  console.log(
    `DIST_SNAPSHOT ${snapshot.dir} buildId=${snapshot.meta.buildId} files=${snapshot.files.length} bytes=${snapshot.totalBytes} rootSw=${snapshot.rootSwPresent ? "present" : "none"}`,
  );

  // ---------- 1. 同一服务：先根路径挂 0.5.0 归档 ----------
  const server = await startStaticServer([["/", BASELINE_DIR]]);
  const origin = server.origin;
  activeServer = server;
  result.server = { origin, mountsInitial: server.mounts() };

  const { browser, executablePath, version } = await launchBrowser();
  result.environment = { node: process.version, platform: process.platform, chromePath: executablePath, chromeVersion: version };

  const page = await prepareBrowserPage(browser, logs);

  try {
    // ===== A. 历史状态建立 =====
    await page.goto(`${origin}/index.html`, { waitUntil: "load", timeout: 30000 });
    await sleep(800);
    await recordPhase(result, page, "A0_legacy_root_install");
    check(
      result,
      "A0：0.5.0 安装页（index.html）本身不注册 SW",
      result.phases.A0_legacy_root_install.snapshot.registrations.length === 0,
      result.phases.A0_legacy_root_install.snapshot.registrations,
    );

    await gotoAndWaitForm(page, `${origin}/pwa.html`);
    const swReady = await waitFor(
      page,
      async () => {
        const regs = await navigator.serviceWorker.getRegistrations();
        return regs.some((registration) => {
          const worker = registration.active || registration.waiting || registration.installing;
          return registration.scope === location.origin + "/" && worker && worker.scriptURL.endsWith("/sw.js");
        });
      },
      null,
      25000,
    );
    const precacheReady = await waitFor(
      page,
      async () => (await caches.keys()).some((name) => name.indexOf("1pass-precache") === 0),
      null,
      25000,
    );
    await sleep(500);
    await recordPhase(result, page, "A1_legacy_sw_ready", { swReady, precacheReady });
    const a1 = result.phases.A1_legacy_sw_ready.snapshot;
    check(result, "A1：旧根 SW 注册（scope=/、脚本 /sw.js）", hasRegistration(a1, "/", "/sw.js"), a1.registrations);
    check(result, "A1：旧根预缓存 1pass-precache-* 建立", cacheNames(a1).some((name) => name.indexOf("1pass-") === 0), cacheNames(a1));
    check(result, "A1：0.5.0 页面版本标签为 v0.5.0", result.phases.A1_legacy_sw_ready.pageState.versionLabel === "v0.5.0", result.phases.A1_legacy_sw_ready.pageState);

    // 写入虚构配置（模拟用户既有数据）
    await page.evaluate((config) => {
      localStorage.setItem("onepass.salt", config.salt);
      localStorage.setItem("onepass.itCount", config.itCount);
      localStorage.setItem("onepass.passOutLen", config.passOutLen);
      localStorage.setItem("onepass.charset", config.charset);
      localStorage.setItem("onepass.user-confirm", "true");
    }, FICTIONAL_CONFIG);
    await page.reload({ waitUntil: "load", timeout: 30000 });
    await page.waitForSelector("#op_keygen", { timeout: 15000 });
    await recordPhase(result, page, "A2_config_written_reloaded");
    const a2 = result.phases.A2_config_written_reloaded;
    check(result, "A2：salt 由 localStorage 回填", a2.pageState.saltValue === FICTIONAL_CONFIG.salt, a2.pageState.saltValue);
    check(result, "A2：itCount 由 localStorage 回填", String(a2.pageState.itCountValue) === FICTIONAL_CONFIG.itCount, a2.pageState.itCountValue);

    // 其他应用数据：localStorage + CacheStorage
    await page.evaluate(async (otherData) => {
      localStorage.setItem("other.app.data", otherData);
      const cache = await caches.open("other-cache");
      await cache.put(new Request("./other-cache-marker"), new Response("other-app-payload", { headers: { "Content-Type": "text/plain" } }));
    }, OTHER_APP_DATA);

    // 升级前生成密码（显式使用虚构配置参数，explicit 路径）
    const before = await fillAndGenerate(page, CASE);
    const beforeCharset = charsetCheck(before.output, CASE.params.charset);
    result.generations.before = {
      output: before.output,
      echo: before.echo,
      charsetCheck: beforeCharset,
    };
    await recordPhase(result, page, "A3_before_switch");
    const a3 = result.phases.A3_before_switch.snapshot;
    check(result, "A3：升级前生成密码长度=24", before.output.length === 24, before.output.length);
    check(result, "A3：升级前密码只含字母数字", beforeCharset.valid, beforeCharset);
    check(result, "A3：升级前 other.app.data 存在", a3.localStorage["other.app.data"] === OTHER_APP_DATA, null);
    check(result, "A3：升级前 other-cache 存在", !!a3.caches["other-cache"], a3.caches);
    check(result, "A3：升级前页面已受旧根 SW 控制", (a3.controller || "").endsWith("/sw.js"), a3.controller);

    // ===== B. 切换根为统一构建 =====
    server.setMount("/", snapshot.dir);
    result.server.mountsAfterSwitch = server.mounts();
    console.log(`MOUNT_SWITCH -> ${snapshot.dir}`);

    // B2：只刷新旧书签 /pwa.html（旧 SW 可能从预缓存直接返回旧页面）
    await page.goto(`${origin}/pwa.html`, { waitUntil: "load", timeout: 30000 });
    await sleep(1200);
    await recordPhase(result, page, "B2_reload_pwa_only");
    const b2 = result.phases.B2_reload_pwa_only;
    result.generations.b2Version = b2.pageState.versionLabel;
    check(
      result,
      "B2：仅刷新 /pwa.html 时旧 SW 仍从预缓存返回 0.5.0 页面（升级需先访问根入口）",
      b2.pageState.versionLabel === "v0.5.0",
      { version: b2.pageState.versionLabel, url: b2.url, controller: b2.snapshot.controller },
    );

    // B3：访问新的根入口 /index.html，验证旧根 SW 退役
    await page.goto(`${origin}/index.html`, { waitUntil: "load", timeout: 30000 });
    let retired = await waitFor(
      page,
      () => document.documentElement.dataset.legacyRootSw === "retired",
      null,
      8000,
    );
    result.generations.b3RetiredWithoutProbe = retired;
    result.generations.b3NaturalRetired = retired;
    await recordPhase(result, page, "B3_root_entry_loaded", { retired });
    const b3 = result.phases.B3_root_entry_loaded;
    const b3Dataset = b3.snapshot.dataset;
    check(
      result,
      "B3：根入口执行业绩：data-legacy-root-sw=retired",
      b3Dataset.legacyRootSw === "retired",
      b3Dataset,
    );
    // 单列一条恒存在的断言：明确“自然刷新路径”是否完成退役，避免依赖探针兜底。
    check(
      result,
      "B3：退役在自然刷新路径完成（未回退到绕过探针）",
      result.generations.b3NaturalRetired === true,
      result.generations.b3NaturalRetired,
    );

    if (!retired) {
      // 生产路径被旧 SW 预缓存遮蔽（/app.js 命中旧 precache）时，绕过 SW 验证退役逻辑本身。
      const cdp = await page.createCDPSession();
      await cdp.send("Network.enable");
      await cdp.send("Network.setBypassServiceWorker", { bypass: true });
      await page.goto(`${origin}/index.html`, { waitUntil: "load", timeout: 30000 });
      retired = await waitFor(page, () => document.documentElement.dataset.legacyRootSw === "retired", null, 15000);
      await recordPhase(result, page, "B3b_root_entry_bypass_sw", { retired });
      check(result, "B3b：绕过旧 SW 预缓存后，根入口退役逻辑执行成功（诊断探针）", retired, result.phases.B3b_root_entry_bypass_sw.snapshot.dataset);
      await cdp.send("Network.setBypassServiceWorker", { bypass: false });
      await cdp.detach();
    }

    const b3Final = result.phases.B3b_root_entry_bypass_sw || b3;
    const dataset = b3Final.snapshot.dataset;
    check(
      result,
      "B3：旧根注册已注销（legacy-root-sw-unregistered ≥ 1）",
      Number(dataset.legacyRootSwUnregistered || 0) >= 1,
      dataset.legacyRootSwUnregistered,
    );
    check(
      result,
      "B3：旧根缓存已删除（legacy-root-cache-deleted ≥ 1）",
      Number(dataset.legacyRootCacheDeleted || 0) >= 1,
      dataset.legacyRootCacheDeleted,
    );

    // B4：重新加载根入口，确认旧 SW 不再控制页面、根 scope 无注册
    await page.reload({ waitUntil: "load", timeout: 30000 });
    await sleep(800);
    await recordPhase(result, page, "B4_root_after_retirement");
    const b4 = result.phases.B4_root_after_retirement;
    check(result, "B4：根入口不再被 SW 控制", b4.snapshot.controller === null, b4.snapshot.controller);
    check(result, "B4：根 scope 无 SW 注册", !hasRootScopeRegistration(b4.snapshot), b4.snapshot.registrations);
    check(
      result,
      "B4：1pass-precache-* / 1pass-runtime-* 已清理",
      !cacheNames(b4.snapshot).some((name) => name.indexOf("1pass-precache") === 0 || name.indexOf("1pass-runtime") === 0),
      cacheNames(b4.snapshot),
    );
    check(result, "B4：image-cache 已清理（根入口显式删除）", !cacheNames(b4.snapshot).includes("image-cache"), cacheNames(b4.snapshot));
    check(result, "B4：other-cache 未被根入口删除", !!b4.snapshot.caches["other-cache"], b4.snapshot.caches);
    check(result, "B4：other.app.data 未被根入口删除", b4.snapshot.localStorage["other.app.data"] === OTHER_APP_DATA, null);

    // B4.5：创建 1pass-* 探针缓存，验证 0.5.1 v0 SW 自己的 activate 清理边界
    await page.evaluate(async () => {
      await caches.open("1pass-precache-probe");
      await caches.open("1pass-runtime-probe");
      await caches.open("image-cache");
    });

    // B5：/pwa.html 现在应重定向到 /v0/pwa.html，注册 scope=/v0/ 的新 SW
    await page.goto(`${origin}/pwa.html`, { waitUntil: "load", timeout: 30000 });
    const redirected = await waitFor(page, () => location.pathname.endsWith("/v0/pwa.html"), null, 15000);
    await page.waitForSelector("#op_keygen", { timeout: 15000 });
    const v0SwReady = await waitFor(
      page,
      async () => {
        const regs = await navigator.serviceWorker.getRegistrations();
        return regs.some((registration) => registration.scope.endsWith("/v0/") && registration.active);
      },
      null,
      25000,
    );
    const probesCleared = await waitFor(
      page,
      async () => {
        const names = await caches.keys();
        return !names.includes("1pass-precache-probe") && !names.includes("1pass-runtime-probe");
      },
      null,
      20000,
    );
    await sleep(500);
    await recordPhase(result, page, "B5_redirect_to_v0", { redirected, v0SwReady, probesCleared });
    const b5 = result.phases.B5_redirect_to_v0;
    check(result, "B5：/pwa.html 重定向到 /v0/pwa.html", redirected, b5.url);
    check(
      result,
      `B5：${V0_VERSION} 页面版本标签为 v${V0_VERSION}`,
      b5.pageState.versionLabel === `v${V0_VERSION}`,
      b5.pageState.versionLabel,
    );
    check(result, "B5：/v0/ 新 SW 注册（scope=/v0/）", hasRegistration(b5.snapshot, "/v0/", "/v0/sw.js"), b5.snapshot.registrations);
    check(
      result,
      "B5：v0 SW activate 清理 1pass-precache/runtime 探针",
      probesCleared && !cacheNames(b5.snapshot).includes("1pass-precache-probe") && !cacheNames(b5.snapshot).includes("1pass-runtime-probe"),
      cacheNames(b5.snapshot),
    );
    check(result, "B5：image-cache 探针保留（v0 SW 不删图片缓存）", cacheNames(b5.snapshot).includes("image-cache"), cacheNames(b5.snapshot));
    check(result, "B5：other-cache 未被 v0 SW 删除", !!b5.snapshot.caches["other-cache"], b5.snapshot.caches);
    check(result, "B5：虚构配置 5 键仍在 localStorage", b5.snapshot.localStorage["onepass.salt"] === FICTIONAL_CONFIG.salt, null);

    // B6：旧配置在 /v0/pwa.html 下仍可用，输出与升级前一致
    await page.reload({ waitUntil: "load", timeout: 30000 });
    await page.waitForSelector("#op_keygen", { timeout: 15000 });
    await sleep(500);
    const v0Controlled = await waitFor(
      page,
      () => !!navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL.endsWith("/v0/sw.js"),
      null,
      15000,
    );
    await recordPhase(result, page, "B6_v0_pwa_recovered", { v0Controlled });
    const b6 = result.phases.B6_v0_pwa_recovered;
    check(result, "B6：/v0/pwa.html 受 scope=/v0/ 的 SW 控制", v0Controlled, b6.snapshot.controller);
    check(result, "B6：salt 仍由 localStorage 回填", b6.pageState.saltValue === FICTIONAL_CONFIG.salt, b6.pageState.saltValue);

    const after = await fillAndGenerate(page, CASE);
    const afterCharset = charsetCheck(after.output, CASE.params.charset);
    result.generations.after = {
      output: after.output,
      echo: after.echo,
      charsetCheck: afterCharset,
    };
    result.generations.equalBeforeAfter = before.output === after.output;
    check(result, "B6：升级后生成结果与升级前字节级一致", before.output === after.output, {
      before: before.output,
      after: after.output,
    });
    check(result, "B6：升级后密码长度=24 且只含字母数字", after.output.length === 24 && afterCharset.valid, afterCharset);

    // B7：v1 注册，形成“v1 不受 v0/根退役影响”的基线
    await page.goto(`${origin}/v1/`, { waitUntil: "load", timeout: 45000 });
    const v1Registered = await waitFor(
      page,
      async () => {
        const regs = await navigator.serviceWorker.getRegistrations();
        return regs.some((registration) => registration.scope.endsWith("/v1/") && registration.active);
      },
      null,
      30000,
    );
    const v1CacheReady = await waitFor(
      page,
      async () => (await caches.keys()).some((name) => name.indexOf("onepass-v1-") === 0),
      null,
      30000,
    );
    await sleep(800);
    await recordPhase(result, page, "B7_v1_registered", { v1Registered, v1CacheReady });
    const b7 = result.phases.B7_v1_registered;
    const v1Caches = cacheNames(b7.snapshot).filter((name) => name.indexOf("onepass-v1-") === 0);
    check(result, "B7：v1 SW 注册（scope=/v1/）", hasRegistration(b7.snapshot, "/v1/", "/v1/sw.js"), b7.snapshot.registrations);
    check(result, "B7：v1 版本化缓存 onepass-v1-* 存在", v1Caches.length > 0, v1Caches);

    // B8：再次进入 v0，确认 v1 注册/缓存、v0 缓存、其他应用数据均未被误删
    await gotoAndWaitForm(page, `${origin}/v0/pwa.html`);
    await sleep(800);
    await recordPhase(result, page, "B8_v0_after_v1");
    const b8 = result.phases.B8_v0_after_v1;
    check(result, "B8：v1 SW 注册仍在", hasRegistration(b8.snapshot, "/v1/", "/v1/sw.js"), b8.snapshot.registrations);
    check(result, "B8：v1 缓存仍在", cacheNames(b8.snapshot).some((name) => name.indexOf("onepass-v1-") === 0), cacheNames(b8.snapshot));
    check(result, "B8：onepass-v0-* 缓存存在且未被在途删除", cacheNames(b8.snapshot).some((name) => name.indexOf("onepass-v0") === 0), cacheNames(b8.snapshot));
    check(result, "B8：other-cache 仍在", !!b8.snapshot.caches["other-cache"], b8.snapshot.caches);
    check(result, "B8：other.app.data 仍在", b8.snapshot.localStorage["other.app.data"] === OTHER_APP_DATA, null);
    check(result, "B8：根 scope 仍无 SW 注册", !hasRootScopeRegistration(b8.snapshot), b8.snapshot.registrations);

    // ===== C. v0 重置按钮 =====
    await page.click("#reset");
    await sleep(1000);
    await recordPhase(result, page, "C1_after_v0_reset");
    const c1 = result.phases.C1_after_v0_reset.snapshot;
    const v0Keys = ["onepass.salt", "onepass.itCount", "onepass.passOutLen", "onepass.charset", "onepass.user-confirm"];
    check(result, "C1：v0 自己的 5 个 localStorage 键已清除", v0Keys.every((key) => !(key in c1.localStorage)), v0Keys.filter((key) => key in c1.localStorage));
    check(result, "C1：other.app.data 未被重置删除", c1.localStorage["other.app.data"] === OTHER_APP_DATA, null);
    check(result, "C1：other-cache 未被重置删除", !!c1.caches["other-cache"], c1.caches);
    check(result, "C1：onepass-v1-* 缓存未被重置删除", Object.keys(c1.caches).some((name) => name.indexOf("onepass-v1-") === 0), c1.caches);
    check(result, "C1：onepass-v0-* 缓存未被重置删除", Object.keys(c1.caches).some((name) => name.indexOf("onepass-v0") === 0), c1.caches);
    check(result, "C1：v1 SW 注册未被重置影响", hasRegistration(c1, "/v1/", "/v1/sw.js"), c1.registrations);

    result.summary = {
      totalChecks: result.assertions.length,
      passed: result.assertions.filter((item) => item.pass).length,
      failed: result.assertions.filter((item) => !item.pass).length,
      beforeOutput: before.output,
      afterOutput: after.output,
      equalBeforeAfter: before.output === after.output,
      b3NaturalRetired: result.generations.b3NaturalRetired,
      b3RetiredAfterProbe: retired,
    };
  } finally {
    result.serverRequests = { total: server.requests.length, byStatus: countByStatus(server.requests) };
    await browser.close();
    await server.close();
  }

  await fsp.mkdir(path.dirname(args.out), { recursive: true });
  await fsp.writeFile(args.out, JSON.stringify(result, null, 2) + "\n", "utf8");
  await fsp.writeFile(
    args.out.replace(/\.json$/, ".log"),
    result.assertions
      .map((item) => `${item.pass ? "PASS" : "FAIL"} ${item.name}${item.detail ? " " + JSON.stringify(item.detail) : ""}`)
      .concat(logs.map((entry) => `[${entry.kind}] ${entry.type || ""} ${entry.text || entry.error || ""}`))
      .join("\n") + "\n",
    "utf8",
  );
  console.log(JSON.stringify(result.summary, null, 2));
  console.log("WROTE " + args.out);
  if (result.summary.failed > 0) process.exitCode = 1;
}

function countByStatus(requests) {
  const byStatus = {};
  for (const request of requests) byStatus[request.status] = (byStatus[request.status] || 0) + 1;
  return byStatus;
}

main().catch((error) => {
  console.error("FAILED", error);
  process.exit(1);
});
