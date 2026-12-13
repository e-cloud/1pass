/**
 * V05 浏览器侧验证：在真实 Chrome 中加载 vite 生产构建的 v05 页面，
 * 跑同一份输入向量，与 Node 侧黄金向量（reference/vectors/v05_domain.json）逐字段比对。
 *
 * 产出：
 * - reports/_raw/v05_browser.json  浏览器环境、逐用例结果、与黄金向量的差异
 * - reports/evidence/v05_domain.png 页面截图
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
const evidence = join(stage1, "reports/evidence");
const raw = join(stage1, "reports/_raw");

const argv = new Map(
  process.argv.slice(2).map((arg) => {
    const [k, ...rest] = arg.split("=");
    return [k.replace(/^--/, ""), rest.join("=")];
  }),
);
const BROWSER = argv.get("browser") ?? "chrome";
const PORT = Number(argv.get("port") ?? 0);

const FIELDS = ["ok", "kind", "reason", "siteId", "hostname", "needsConfirmation", "source", "publicSuffix", "isIcann", "isPrivate"];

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

const norm = (v) => (v === undefined ? null : v);

function diffResult(a, b) {
  const diffs = [];
  for (const f of FIELDS) {
    if (norm(a[f]) !== norm(b[f])) diffs.push({ field: f, expected: norm(a[f]), actual: norm(b[f]) });
  }
  return diffs;
}

async function main() {
  const inputsPath = join(stage1, "reference/vectors/v05_domain_inputs.json");
  const goldenPath = join(stage1, "reference/vectors/v05_domain.json");
  if (!existsSync(join(dist, "v05.html"))) throw new Error(`缺少 ${join(dist, "v05.html")}，请先 npm run build`);
  const inputs = JSON.parse(readFileSync(inputsPath, "utf8")).cases;
  const golden = JSON.parse(readFileSync(goldenPath, "utf8"));
  const expectedById = new Map(golden.expectations.map((e) => [e.id, e.expected]));
  const divergenceIds = new Set(golden.divergences.map((d) => d.id));

  const { url, close } = await startServer({ root: dist, port: PORT });
  const pageUrl = `${url.replace(/\/+$/, "")}/v05.html`;
  const browser = await puppeteer.launch({
    executablePath: findBrowser(BROWSER),
    headless: true,
    args: ["--disable-extensions", "--no-first-run", "--no-default-browser-check", "--disable-dev-shm-usage"],
  });
  const out = {
    schema: "onepass-modern-stage1/v05-browser/v1",
    generatedAt: new Date().toISOString(),
    browser: { name: BROWSER, version: await browser.version() },
    server: { url, dist },
    golden: { path: goldenPath, status: golden.status, ruleId: golden.ruleId },
    cases: [],
    totals: { cases: inputs.length, compared: 0, passed: 0, failed: 0, registeredDivergences: divergenceIds.size },
    console: [],
  };
  try {
    const page = await browser.newPage();
    page.on("console", (msg) => out.console.push({ type: msg.type(), text: msg.text() }));
    page.on("pageerror", (err) => out.console.push({ type: "pageerror", text: String(err?.message ?? err) }));
    await page.setViewport({ width: 1100, height: 800 });
    await page.goto(pageUrl, { waitUntil: "networkidle0", timeout: 60000 });
    try {
      await page.waitForFunction("typeof window.v05 === 'object' && typeof window.v05.suggestAll === 'function'", { timeout: 20000 });
    } catch (err) {
      // 页面未就绪时把浏览器控制台原样落盘，避免只看得到超时看不到根因
      mkdirSync(raw, { recursive: true });
      writeFileSync(
        join(raw, "v05_browser_failure.json"),
        `${JSON.stringify({ generatedAt: new Date().toISOString(), url: pageUrl, console: out.console, error: String(err?.message ?? err) }, null, 2)}\n`,
        "utf8",
      );
      throw err;
    }
    out.env = await page.evaluate(() => window.v05.env());
    out.ruleId = await page.evaluate(() => window.v05.ruleId);
    out.steps = await page.evaluate(() => window.v05.steps);

    const browserResults = await page.evaluate((cases) => window.v05.suggestAll(cases), inputs);
    for (const row of browserResults) {
      const expected = expectedById.get(row.id);
      if (!expected) {
        out.cases.push({
          id: row.id,
          input: row.input,
          status: divergenceIds.has(row.id) ? "REGISTERED_DIVERGENCE" : "NOT_IN_GOLDEN",
          actual: row.result,
        });
        continue;
      }
      const diffs = diffResult(expected, row.result);
      out.totals.compared += 1;
      if (diffs.length === 0) out.totals.passed += 1;
      else out.totals.failed += 1;
      out.cases.push({ id: row.id, input: row.input, status: diffs.length === 0 ? "PASS" : "FAIL", diffs, expected, actual: row.result });
    }
    mkdirSync(evidence, { recursive: true });
    mkdirSync(raw, { recursive: true });
    await page.screenshot({ path: join(evidence, "v05_domain.png"), fullPage: true });
    writeFileSync(join(raw, "v05_browser.json"), `${JSON.stringify(out, null, 2)}\n`, "utf8");
    console.log(`[v05-browser] ${out.browser.name} ${out.browser.version} 比较 ${out.totals.compared} 例，PASS ${out.totals.passed}，FAIL ${out.totals.failed}`);
    if (out.totals.failed > 0) {
      for (const c of out.cases.filter((x) => x.status === "FAIL")) {
        console.log(`  FAIL ${c.id} ${JSON.stringify(c.input)} -> ${JSON.stringify(c.diffs)}`);
      }
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
    await close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
