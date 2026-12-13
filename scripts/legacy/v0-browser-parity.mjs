/**
 * Stage 3 · V0 维护版本验收 · 浏览器输出对照
 *
 * 对照对象：
 *   - A：validation/baseline-v0-0.5.0（0.5.0 归档，根路径部署形态，访问 /pwa.html）
 *   - B：v0/dist（0.5.1 当前构建，相对路径产物，挂到 /v0/，访问 /v0/pwa.html）
 *
 * 覆盖：
 *   - 默认参数 1 组（itCount=100、passOutLen=16、charset=94、固定 salt）
 *   - 矩阵 charset 10/62/64/94 × passOutLen 6/16/32 × itCount 1/10/100 = 36 组
 *   - 合计 37 组，每组 site/account/password 固定，逐组比较两套页面的输出字符串
 *
 * 用法：
 *   node scripts/legacy/v0-browser-parity.mjs [--out <json>] [--limit N] [--only id1,id2]
 */
import { createHash } from "node:crypto";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { launchBrowser } from "../lib/browser.mjs";
import { startStaticServer } from "./lib/static-server.mjs";
import {
  FIXED_SALT,
  TEST_PASSWORD,
  charsetCheck,
  fillAndGenerate,
  pageState,
  preparePage,
  preloadStorageAndReload,
  v0StorageDump,
} from "./lib/v0-page.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const BASELINE_DIR = path.join(ROOT, "validation/baseline-v0-0.5.0");
const CURRENT_DIR = path.join(ROOT, "v0/dist");
const DEFAULT_OUT = path.join(ROOT, "reports/Stage3_验证/_raw/legacy/v0_browser_parity.json");

function parseArgs(argv) {
  const args = { out: DEFAULT_OUT, limit: 0, only: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === "--out") args.out = path.resolve(process.cwd(), argv[++i]);
    else if (item === "--limit") args.limit = Number(argv[++i]);
    else if (item === "--only") args.only = String(argv[++i]).split(",").filter(Boolean);
  }
  return args;
}

function buildCases() {
  const cases = [
    {
      id: "default",
      group: "default",
      site: "parity-default.example.test",
      account: "alice",
      password: TEST_PASSWORD,
      params: { charset: 94, passOutLen: 16, itCount: 100, salt: FIXED_SALT },
    },
  ];

  for (const charset of [10, 62, 64, 94]) {
    for (const passOutLen of [6, 16, 32]) {
      for (const itCount of [1, 10, 100]) {
        const suffix = `${charset}-${passOutLen}-${itCount}`;
        cases.push({
          id: `matrix-${suffix}`,
          group: "matrix",
          site: `site-${suffix}.example.test`,
          account: `user-${suffix}`,
          password: TEST_PASSWORD,
          params: { charset, passOutLen, itCount, salt: FIXED_SALT },
        });
      }
    }
  }
  return cases;
}

async function sha256File(filePath) {
  try {
    const buffer = await fsp.readFile(filePath);
    return createHash("sha256").update(buffer).digest("hex");
  } catch {
    return null;
  }
}

async function readJsonIfExists(filePath) {
  try {
    return JSON.parse(await fsp.readFile(filePath, "utf8"));
  } catch {
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let cases = buildCases();
  if (args.only.length) cases = cases.filter((item) => args.only.includes(item.id));
  if (args.limit > 0) cases = cases.slice(0, args.limit);

  const logs = [];
  const servers = [];

  // 0.5.0 必须是根路径形态：单独一个服务，站点根 = 归档目录
  const legacyServer = await startStaticServer([["/", BASELINE_DIR]]);
  servers.push(legacyServer);
  // 0.5.1 dist 是相对路径产物：挂到 /v0/，模拟统一构建里的子路径部署
  const currentServer = await startStaticServer([["/v0/", CURRENT_DIR]]);
  servers.push(currentServer);

  const { browser, executablePath, version } = await launchBrowser();
  const result = {
    stage: "Stage3 · V0 维护版本验收 · 浏览器输出对照",
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: process.platform,
      chromePath: executablePath,
      chromeVersion: version,
    },
    targets: {
      baseline: { label: "0.5.0 归档", dir: BASELINE_DIR, origin: legacyServer.origin, url: `${legacyServer.origin}/pwa.html` },
      current: { label: "0.5.1 v0/dist", dir: CURRENT_DIR, origin: currentServer.origin, url: `${currentServer.origin}/v0/pwa.html` },
    },
    fixed: { salt: FIXED_SALT, password: TEST_PASSWORD },
    hashes: {},
    pageMeta: {},
    cases: [],
    summary: {},
    logs,
  };

  try {
    for (const [name, dir] of [["baseline", BASELINE_DIR], ["current", CURRENT_DIR]]) {
      result.hashes[name] = {};
      for (const file of ["pwa.html", "app.js", "bundle.js", "sw.js", "mobile.js", "manifest.json"]) {
        const hash = await sha256File(path.join(dir, file));
        if (hash) result.hashes[name][file] = hash;
      }
    }
    result.hashes.currentBuildMeta = await readJsonIfExists(path.join(ROOT, "dist/build-meta.json"));
    result.hashes.baselineCompare = await readJsonIfExists(path.join(BASELINE_DIR, "gh-pages-compare.json"));

    const pageLegacy = await preparePage(browser, result.targets.baseline.url, logs);
    const pageCurrent = await preparePage(browser, result.targets.current.url, logs);

    result.pageMeta.baselineBefore = await pageState(pageLegacy);
    result.pageMeta.currentBefore = await pageState(pageCurrent);

    result.pageMeta.baselineAfterPreload = await preloadStorageAndReload(pageLegacy, v0StorageDump());
    result.pageMeta.currentAfterPreload = await preloadStorageAndReload(pageCurrent, v0StorageDump());

    for (const [index, item] of cases.entries()) {
      const legacy = await fillAndGenerate(pageLegacy, {
        site: item.site,
        account: item.account,
        password: item.password,
        params: item.params,
      });
      const current = await fillAndGenerate(pageCurrent, {
        site: item.site,
        account: item.account,
        password: item.password,
        params: item.params,
      });

      const record = {
        id: item.id,
        group: item.group,
        site: item.site,
        account: item.account,
        params: item.params,
        output0: legacy.output,
        output1: current.output,
        output0Length: legacy.output.length,
        output1Length: current.output.length,
        equal: legacy.output === current.output,
        legacyEcho: legacy.echo,
        currentEcho: current.echo,
        charsetCheck0: charsetCheck(legacy.output, item.params.charset),
        charsetCheck1: charsetCheck(current.output, item.params.charset),
      };
      result.cases.push(record);
      const tag = record.equal ? "EQUAL" : "DIFF ";
      console.log(
        `[${String(index + 1).padStart(2, "0")}/${cases.length}] ${tag} ${item.id} charset=${item.params.charset} len=${item.params.passOutLen} it=${item.params.itCount} out0=${JSON.stringify(legacy.output.slice(0, 24))} len=${legacy.output.length}`,
      );
    }

    const equalCount = result.cases.filter((item) => item.equal).length;
    const emptyCount = result.cases.filter((item) => !item.output0 || !item.output1).length;
    result.summary = {
      total: result.cases.length,
      equal: equalCount,
      unequal: result.cases.length - equalCount,
      emptyOutput: emptyCount,
      defaultCase: result.cases.find((item) => item.id === "default") || null,
      allEqual: equalCount === result.cases.length && result.cases.length > 0,
      baselineVersion: result.pageMeta.baselineBefore.versionLabel,
      currentVersion: result.pageMeta.currentBefore.versionLabel,
      baselineSalt: result.pageMeta.baselineAfterPreload.saltValue,
      currentSalt: result.pageMeta.currentAfterPreload.saltValue,
      baselinePassOutLenOptions: result.pageMeta.baselineAfterPreload.passOutLenOptions,
      currentPassOutLenOptions: result.pageMeta.currentAfterPreload.passOutLenOptions,
    };
    result.serverRequests = {
      baseline: summarizeRequests(legacyServer.requests),
      current: summarizeRequests(currentServer.requests),
    };

    console.log(
      `SUMMARY total=${result.summary.total} equal=${result.summary.equal} unequal=${result.summary.unequal} empty=${result.summary.emptyOutput} baseline=${result.summary.baselineVersion} current=${result.summary.currentVersion}`,
    );
  } finally {
    await browser.close();
    for (const server of servers) await server.close();
  }

  await fsp.mkdir(path.dirname(args.out), { recursive: true });
  await fsp.writeFile(args.out, JSON.stringify(result, null, 2) + "\n", "utf8");
  const logPath = args.out.replace(/\.json$/, ".log");
  const logLines = result.cases.map(
    (item) =>
      `${item.equal ? "EQUAL" : "DIFF"} ${item.id} site=${item.site} account=${item.account} charset=${item.params.charset} passOutLen=${item.params.passOutLen} itCount=${item.params.itCount} salt=${item.params.salt} output0=${JSON.stringify(item.output0)} output1=${JSON.stringify(item.output1)}`,
  );
  const consoleLines = logs.map((entry) => `[${entry.kind}] ${entry.type || ""} ${entry.text || entry.error || ""}`);
  await fsp.writeFile(logPath, logLines.concat(consoleLines).join("\n") + "\n", "utf8");
  console.log("WROTE " + args.out);
  console.log("WROTE " + logPath);

  if (!result.summary.allEqual) {
    process.exitCode = 1;
  }
}

function summarizeRequests(requests) {
  const byStatus = {};
  for (const request of requests) {
    byStatus[request.status] = (byStatus[request.status] || 0) + 1;
  }
  return { total: requests.length, byStatus };
}

main().catch((error) => {
  console.error("FAILED", error);
  process.exit(1);
});
