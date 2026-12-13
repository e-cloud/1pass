/**
 * T04 浏览器运行验证（无 Android 真机；KR-01 实测于桌面 Chrome）。
 *
 * 覆盖：
 *   A. 带 COOP/COEP 的隔离环境：Worker + WASM 正常，25 条向量全过；
 *   B. 不带 COOP/COEP 的普通环境：crossOriginIsolated=false，仍需 25 条全过；
 *   C. `?nosimd=1` 强制回退：simdUsed=false（真实走 no-simd.wasm），25 条全过；
 *   D. 一次性 Worker 生命周期：成功 / 失败 / 取消 三种路径都必须 terminate，且主线程在取消后保持响应。
 *
 * 用法：node scripts/t04-check.mjs [--browser=chrome|edge] [--headful=0|1]
 * 输出：reports/_raw/t04_browser.json
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
const BROWSER = argv.get("browser") ?? "chrome";
const HEADFUL = argv.get("headful") === "1";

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
  if (!found) throw new Error(`未找到 ${name} 可执行文件`);
  return found;
}

async function openPage(browser, url) {
  const page = await browser.newPage();
  const consoleMessages = [];
  page.on("console", (msg) => consoleMessages.push({ type: msg.type(), text: msg.text() }));
  page.on("pageerror", (err) => consoleMessages.push({ type: "pageerror", text: String(err?.message ?? err) }));
  await page.setCacheEnabled(false);
  await page.goto(url, { waitUntil: "networkidle0", timeout: 60000 });
  await page.waitForFunction("typeof window.poc === 'object' && typeof window.poc.boot === 'function'", { timeout: 20000 });
  return { page, consoleMessages };
}

const results = {
  schema: "onepass-modern-stage1/t04-browser/v1",
  generatedAt: new Date().toISOString(),
  browser: { name: BROWSER, executablePath: findBrowser(BROWSER), version: null },
  headless: !HEADFUL,
  cases: {},
};

const browser = await puppeteer.launch({
  executablePath: results.browser.executablePath,
  headless: !HEADFUL,
  args: ["--disable-extensions", "--no-first-run", "--no-default-browser-check", "--disable-dev-shm-usage"],
});
results.browser.version = await browser.version();

try {
  // ---------- A/B：隔离 vs 非隔离 ----------
  for (const isolation of [true, false]) {
    const key = isolation ? "A_isolated" : "B_no_coop_coep";
    const { url, close } = await startServer({ root: dist, isolation });
    try {
      const { page, consoleMessages } = await openPage(browser, url);
      const meta = await page.evaluate(async () => {
        await window.poc.boot();
        return window.poc.meta();
      });
      const vectors = await page.evaluate(() => window.poc.runVectors("argon2id-lib"));
      results.cases[key] = {
        crossOriginIsolated: meta.crossOriginIsolated,
        isDedicatedWorker: meta.isDedicatedWorker,
        simdUsed: meta.simdUsed,
        vectors: vectors.rows.length,
        mismatchedFields: vectors.failed,
        pass: vectors.failed === 0 && vectors.rows.length === 25 && meta.crossOriginIsolated === isolation,
        console: consoleMessages.filter((m) => m.type === "pageerror" || m.type === "error"),
      };
      await page.close();
    } finally {
      await close();
    }
  }

  // ---------- C：强制 no-simd 回退 ----------
  {
    const { url, close } = await startServer({ root: dist, isolation: false });
    try {
      const { page, consoleMessages } = await openPage(browser, `${url}?nosimd=1`);
      const meta = await page.evaluate(async () => {
        await window.poc.boot();
        return window.poc.meta();
      });
      const vectors = await page.evaluate(() => window.poc.runVectors("argon2id-lib"));
      const first = vectors.rows[0];
      results.cases.C_forced_nosimd = {
        crossOriginIsolated: meta.crossOriginIsolated,
        simdUsed: meta.simdUsed,
        vectors: vectors.rows.length,
        mismatchedFields: vectors.failed,
        firstVectorPassword: first.password,
        pass: meta.simdUsed === false && vectors.failed === 0 && vectors.rows.length === 25,
        console: consoleMessages.filter((m) => m.type === "pageerror" || m.type === "error"),
      };
      await page.close();
    } finally {
      await close();
    }
  }

  // ---------- D：一次性 Worker 生命周期 ----------
  {
    const { url, close } = await startServer({ root: dist, isolation: true });
    try {
      const { page, consoleMessages } = await openPage(browser, url);
      await page.evaluate(() => window.poc.boot());
      const lifecycle = await page.evaluate(async () => {
        const golden = await fetch("/vectors/golden_vectors.json", { cache: "no-store" }).then((r) => r.json());
        const hexToBytes = (hex) =>
          Uint8Array.from({ length: hex.length / 2 }, (_, i) => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16));
        const v = golden.vectors[0];
        const base = {
          masterPassword: v.rawInputs.masterPassword,
          profileSalt: hexToBytes(v.rawInputs.profileSaltHex),
          siteId: v.rawInputs.siteId,
          accountId: v.rawInputs.accountId,
          revision: v.rawInputs.revision,
          length: v.rawInputs.length,
          charset: v.rawInputs.charset,
          requiredMask: v.rawInputs.requiredMask,
          m_kib: v.params.m_kib,
          t: v.params.t,
          p: v.params.p,
        };
        const out = {};

        // 成功路径
        const success = window.poc.oneShot({ backend: "argon2id-lib", input: base });
        const ok = await success.done;
        out.success = {
          passwordMatchesGolden: ok.password === v.password,
          passwordMatchesExpected: ok.password === v.password,
          state: success.record.state,
          terminated: success.record.terminated,
          elapsedMs: Math.round(success.record.elapsedMs * 10) / 10,
        };

        // 失败路径：字符集只有 1 个字符，必须在 KDF 前被拒绝
        const failing = window.poc.oneShot({ backend: "argon2id-lib", input: { ...base, charset: "A" } });
        try {
          await failing.done;
          out.failure = { rejected: false, state: failing.record.state };
        } catch (err) {
          out.failure = {
            rejected: true,
            code: err?.code ?? null,
            message: String(err?.message ?? err),
            state: failing.record.state,
            terminated: failing.record.terminated,
          };
        }

        // 取消路径：启动 64 MiB/t=3 的派生，40 ms 后取消
        const slow = window.poc.oneShot({ backend: "argon2id-lib", input: { ...base, m_kib: 65536, t: 3, p: 1 } });
        await new Promise((r) => setTimeout(r, 40));
        slow.cancel();
        let cancel;
        try {
          await slow.done;
          cancel = { rejected: false, state: slow.record.state };
        } catch (err) {
          cancel = {
            rejected: true,
            name: err?.name ?? null,
            message: String(err?.message ?? err),
            state: slow.record.state,
            terminated: slow.record.terminated,
            elapsedMs: Math.round(slow.record.elapsedMs * 10) / 10,
          };
        }
        const rafStart = performance.now();
        await new Promise((r) => requestAnimationFrame(() => r()));
        out.cancel = { ...cancel, rafAfterCancelMs: Math.round((performance.now() - rafStart) * 10) / 10 };
        return out;
      });
      const d = lifecycle;
      results.cases.D_oneshot_lifecycle = {
        ...lifecycle,
        pass:
          d.success.state === "ok" &&
          d.success.passwordMatchesGolden === true &&
          d.success.terminated === true &&
          d.failure.rejected === true &&
          d.failure.terminated === true &&
          d.cancel.rejected === true &&
          d.cancel.terminated === true &&
          d.cancel.rafAfterCancelMs < 100,
        console: consoleMessages.filter((m) => m.type === "pageerror" || m.type === "error"),
      };
      await page.close();
    } finally {
      await close();
    }
  }
} finally {
  await browser.close();
}

const allPass = Object.values(results.cases).every((c) => c.pass === true);
results.summary = {
  pass: allPass,
  cases: Object.fromEntries(Object.entries(results.cases).map(([k, v]) => [k, v.pass === true])),
};
const outPath = join(stage1, "reports/_raw/t04_browser.json");
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
for (const [k, v] of Object.entries(results.summary.cases)) console.log(`[t04] ${k}: ${v ? "PASS" : "FAIL"}`);
console.log(`[t04] 总体 ${allPass ? "PASS" : "FAIL"}；输出 ${outPath}`);
process.exitCode = allPass ? 0 : 1;
