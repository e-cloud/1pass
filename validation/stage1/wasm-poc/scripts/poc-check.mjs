/**
 * V01/V02 浏览器侧验证入口：真实 Chrome（puppeteer-core）+ vite 生产构建 + 同源 CSP 服务器。
 *
 * 产出（原始数据，不做任何人工修饰）：
 * - reports/_raw/poc_browser.json  向量复现、环境、冷启动、内存、包体积
 * - reports/_raw/perf_desktop.json 热/冷耗时矩阵与分位数
 * - reports/evidence/v01_poc.png   PoC 页面截图
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import puppeteer from "puppeteer-core";
import { startServer } from "./serve-dist.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const stage1 = resolve(root, "..");
const dist = join(root, "dist");

const argv = new Map(
  process.argv.slice(2).map((arg) => {
    const [k, ...rest] = arg.split("=");
    return [k.replace(/^--/, ""), rest.join("=")];
  }),
);
const COLD_RUNS = Number(argv.get("cold-runs") ?? 5);
const WARM_ROUNDS = Number(argv.get("warm-rounds") ?? 20);
const PORT = Number(argv.get("port") ?? 0);
const BROWSER = argv.get("browser") ?? "chrome";
// 允许把本轮结果写到新文件名，保留历史原始证据（Stage 1 的 perf_desktop.json 不被覆盖）
const OUT_NAME = argv.get("out") ?? "perf_desktop.json";
const POC_OUT_NAME = argv.get("poc-out") ?? "poc_browser.json";

const MATRIX = [
  { id: "A", m_kib: 65536, t: 3, p: 4 },
  { id: "B", m_kib: 65536, t: 3, p: 1 },
  { id: "C", m_kib: 131072, t: 3, p: 1 },
  { id: "D", m_kib: 262144, t: 2, p: 1 },
];
const BACKENDS = ["argon2id-lib", "hash-wasm"];

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function findBrowser(name) {
  const candidates = {
    chrome: [
      process.env.PUPPETEER_EXECUTABLE_PATH,
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      join(process.env.LOCALAPPDATA ?? "", "Google\\Chrome\\Application\\chrome.exe"),
    ],
    edge: [
      process.env.PUPPETEER_EXECUTABLE_PATH,
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    ],
  }[name];
  if (!candidates) throw new Error(`不支持的浏览器 ${name}`);
  const found = candidates.filter(Boolean).find((p) => existsSync(p));
  if (!found) throw new Error(`未找到 ${name} 可执行文件，已尝试:\n${candidates.filter(Boolean).join("\n")}`);
  return found;
}

function stats(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    n: sorted.length,
    minMs: round(sorted[0]),
    maxMs: round(sorted[sorted.length - 1]),
    p50Ms: round(at(0.5)),
    p95Ms: round(at(0.95)),
    meanMs: round(sum / sorted.length),
  };
}

const round = (v) => Math.round(v * 100) / 100;

function summarizeBench(res) {
  const derive = stats(res.deriveMs);
  const kdf = stats(res.kdfMs);
  return {
    backend: res.backend,
    params: res.params,
    simdUsed: res.simdUsed,
    setupMs: res.setupMs === null ? null : round(res.setupMs),
    warmupMs: res.warmupMs === null ? null : round(res.warmupMs),
    rounds: res.rounds,
    derive,
    kdf,
    ratioKdfOverDerive: derive && kdf ? round(kdf.p50Ms / derive.p50Ms) : null,
  };
}

function summarizeCold(samples) {
  // cold 总时延拆解口径（为什么这样算）：
  // - spawnMs  = 页面创建 Worker → 收到 ready（含 Worker 启动与 ESM 模块执行）
  // - benchMs  = 一次 derive 全流程（内部依次是 setup: wasm fetch+compile+instantiate、
  //              一条 derive、一条仅 KDF 的 25 KiB 调用，后者 < 1 ms）
  // - setupMs 已包含在 benchMs 内，不能与 benchMs 相加
  // 所以“到首个密码”的主指标 = spawn + setup + firstDerive，
  // totalToPasswordMs 保留为 spawn + bench 的保守上界（与前次结果口径一致便于回归比较）。
  const decomposed = samples.map((s) => s.spawnMs + (s.setupMs ?? 0) + s.deriveMs[0]);
  return {
    n: samples.length,
    spawnMs: stats(samples.map((s) => s.spawnMs)),
    moduleLoadMs: stats(samples.map((s) => s.moduleLoadMs)),
    setupMs: stats(samples.map((s) => s.setupMs ?? 0)),
    benchMs: stats(samples.map((s) => s.benchMs)),
    firstDeriveMs: stats(samples.map((s) => s.deriveMs[0])),
    firstPasswordDecomposedMs: stats(decomposed),
    totalToPasswordMs: stats(samples.map((s) => s.spawnMs + s.benchMs)),
    benchMinusDecomposedMs: stats(samples.map((s) => s.benchMs - ((s.setupMs ?? 0) + s.deriveMs[0]))),
    simdUsed: samples.map((s) => s.simdUsed),
    userAgentSpecificMemory: samples.map((s) => s.memoryDuring?.userAgentSpecificMemory ?? null),
    userAgentSpecificMemoryError: samples.map((s) => s.memoryDuring?.userAgentSpecificMemoryError ?? null),
  };
}

function bundleInfo() {
  const assetsDir = join(dist, "assets");
  if (!existsSync(assetsDir)) throw new Error("dist/assets 不存在，请先运行 npm run build");
  const files = [];
  for (const name of readdirSorted(assetsDir)) {
    const full = join(assetsDir, name);
    if (!statSync(full).isFile()) continue;
    const buf = readFileSync(full);
    files.push({
      name,
      bytes: buf.length,
      gzipBytes: gzipSync(buf, { level: 9 }).length,
    });
  }
  const wasm = files.filter((f) => f.name.endsWith(".wasm"));
  // 按页面归属统计：dist 同时包含 V05 页面（含 tldts），不能把两页资源混进 V01 首屏体积
  const indexHtml = readFileSync(join(dist, "index.html"), "utf8");
  const referenced = new Set(
    [...indexHtml.matchAll(/(?:src|href)="\/?(assets\/[^"]+)"/g)].map((m) => m[1].split("/").pop()),
  );
  const pocFiles = files.filter((f) => referenced.has(f.name));
  const others = files.filter((f) => !referenced.has(f.name));
  const sum = (list, key) => list.reduce((n, f) => n + f[key], 0);
  return {
    files,
    totals: {
      bytes: files.reduce((n, f) => n + f.bytes, 0),
      gzipBytes: files.reduce((n, f) => n + f.gzipBytes, 0),
      wasmBytes: wasm.reduce((n, f) => n + f.bytes, 0),
    },
    pocPage: {
      referencedFromIndexHtml: [...referenced],
      files: pocFiles,
      bytes: sum(pocFiles, "bytes"),
      gzipBytes: sum(pocFiles, "gzipBytes"),
    },
    otherPages: {
      files: others,
      bytes: sum(others, "bytes"),
      gzipBytes: sum(others, "gzipBytes"),
    },
  };
}

function readdirSorted(dir) {
  return readdirSync(dir).sort();
}

async function main() {
  if (!existsSync(join(dist, "index.html"))) throw new Error(`缺少构建产物 ${join(dist, "index.html")}，请先 npm run build`);
  const executablePath = findBrowser(BROWSER);
  const manifestPath = join(root, "public/vectors/manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const sourceVectors = join(stage1, "reference/vectors/golden_vectors.json");
  const vectorManifestOk = manifest.sha256 === sha256File(sourceVectors);

  const { url, close } = await startServer({ root: dist, port: PORT });
  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--disable-extensions", "--no-first-run", "--no-default-browser-check", "--disable-dev-shm-usage"],
  });
  const pageConsole = [];
  const results = {
    schema: "onepass-modern-stage1/poc-browser/v1",
    generatedAt: new Date().toISOString(),
    browser: { name: BROWSER, executablePath, version: await browser.version() },
    server: { url, dist },
    vectors: { manifestSha256: manifest.sha256, manifestOk: vectorManifestOk, source: sourceVectors },
    console: pageConsole,
    coldRuns: COLD_RUNS,
    warmRounds: WARM_ROUNDS,
    matrix: MATRIX,
  };
  try {
    const page = await browser.newPage();
    page.on("console", (msg) => pageConsole.push({ type: msg.type(), text: msg.text() }));
    page.on("pageerror", (err) => pageConsole.push({ type: "pageerror", text: String(err?.message ?? err) }));
    await page.setCacheEnabled(false);
    await page.goto(url, { waitUntil: "networkidle0", timeout: 60000 });
    await page.waitForFunction("typeof window.poc === 'object' && typeof window.poc.boot === 'function'", { timeout: 20000 });
    results.ready = await page.evaluate(() => window.poc.boot());
    results.meta = await page.evaluate(() => window.poc.meta());

    results.vectors.byBackend = {};
    for (const backend of BACKENDS) {
      const res = await page.evaluate((b) => window.poc.runVectors(b), backend);
      results.vectors.byBackend[backend] = {
        vectors: res.rows.length,
        failed: res.failed,
        rows: res.rows.map((row) => ({
          vectorId: row.vectorId,
          ms: round(row.ms),
          password: row.password,
          status: row.mismatches.length === 0 ? "PASS" : "FAIL",
          mismatches: row.mismatches,
        })),
      };
    }

    const perf = {
      schema: "onepass-modern-stage1/perf-desktop/v1",
      generatedAt: new Date().toISOString(),
      browser: results.browser,
      meta: results.meta,
      matrix: MATRIX,
      warm: {},
      cold: {},
      bundle: bundleInfo(),
    };
    for (const backend of BACKENDS) {
      perf.warm[backend] = {};
      for (const params of MATRIX) {
        const res = await page.evaluate(
          (b, p, rounds) => window.poc.bench({ backend: b, params: p, rounds }),
          backend,
          params,
          WARM_ROUNDS,
        );
        perf.warm[backend][params.id] = summarizeBench(res);
      }
    }
    for (const backend of BACKENDS) {
      const samples = [];
      for (let i = 0; i < COLD_RUNS; i += 1) {
        const sample = await page.evaluate((b, p) => window.poc.coldSample({ backend: b, params: p }), backend, MATRIX[1]);
        samples.push(sample);
      }
      perf.cold[backend] = summarizeCold(samples);
      perf.cold[backend].samples = samples.map((s) => ({
        spawnMs: round(s.spawnMs),
        benchMs: round(s.benchMs),
        moduleLoadMs: round(s.moduleLoadMs),
        setupMs: s.setupMs === null ? null : round(s.setupMs),
        firstDeriveMs: round(s.deriveMs[0]),
        password: s.lastPassword,
        simdUsed: s.simdUsed,
        userAgentSpecificMemoryBytes: s.memoryDuring?.userAgentSpecificMemory?.bytes ?? null,
        userAgentSpecificMemoryError: s.memoryDuring?.userAgentSpecificMemoryError ?? null,
      }));
    }
    perf.workerAliveMemory = await page.evaluate(() => window.poc.memory());
    perf.pageMemory = await page.evaluate(async () => {
      if (typeof performance.measureUserAgentSpecificMemory !== "function") {
        return { supported: false, reason: "performance.measureUserAgentSpecificMemory 不存在" };
      }
      try {
        const m = await performance.measureUserAgentSpecificMemory();
        return {
          supported: true,
          bytes: m.bytes,
          breakdown: (m.breakdown || []).map((b) => ({ bytes: b.bytes, types: b.types, attribution: b.attribution?.slice(0, 3) })),
        };
      } catch (err) {
        return { supported: true, error: String(err && err.name ? err.name + ": " + err.message : err) };
      }
    });

    mkdirSync(join(stage1, "reports/evidence"), { recursive: true });
    await page.screenshot({ path: join(stage1, "reports/evidence/v01_poc.png"), fullPage: true });
    mkdirSync(join(stage1, "reports/_raw"), { recursive: true });
writeFileSync(join(stage1, "reports/_raw", OUT_NAME), `${JSON.stringify(perf, null, 2)}\n`, "utf8");
    results.perfSummary = {
      warmP50: Object.fromEntries(BACKENDS.map((b) => [b, Object.fromEntries(MATRIX.map((p) => [p.id, perf.warm[b][p.id]?.derive?.p50Ms ?? null]))])),
      coldFirstPasswordP50: Object.fromEntries(BACKENDS.map((b) => [b, perf.cold[b].firstPasswordDecomposedMs?.p50Ms ?? null])),
      coldTotalP50: Object.fromEntries(BACKENDS.map((b) => [b, perf.cold[b].totalToPasswordMs?.p50Ms ?? null])),
      pageMemory: perf.pageMemory,
      bundleTotals: perf.bundle.totals,
    };
writeFileSync(join(stage1, "reports/_raw", POC_OUT_NAME), `${JSON.stringify(results, null, 2)}\n`, "utf8");

    const failedVectors = BACKENDS.reduce((n, b) => n + results.vectors.byBackend[b].failed, 0);
    console.log(`[poc] chrome ${results.browser.version}`);
    console.log(`[poc] meta: worker=${results.meta.isDedicatedWorker} coi=${results.meta.crossOriginIsolated} simd=${results.meta.simdUsed} hw=${results.meta.hardwareConcurrency}`);
    console.log(`[poc] vectors: ${BACKENDS.map((b) => `${b}=${results.vectors.byBackend[b].vectors} 条/失败 ${results.vectors.byBackend[b].failed}`).join(" ")}`);
    console.log(`[poc] warm p50: ${JSON.stringify(results.perfSummary.warmP50)}`);
    console.log(`[poc] cold total p50: ${JSON.stringify(results.perfSummary.coldTotalP50)}`);
    console.log(`[poc] bundle: ${JSON.stringify(perf.bundle.totals)}`);
console.log(`[poc] 写出 reports/_raw/${POC_OUT_NAME}、reports/_raw/${OUT_NAME}、reports/evidence/v01_poc.png`);
    if (failedVectors !== 0) {
      console.error(`[poc] 向量失败 ${failedVectors} 个，详见 poc_browser.json`);
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
    await close();
  }
}

await main();
