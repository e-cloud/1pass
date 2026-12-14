/**
 * V05 域名规则验证：JS 规范实现（浏览器/Node 同一份 shared/domain.mjs）
 * 与 Python 独立参考实现逐字段对比，产出：
 * - reports/_raw/v05_domain_js.json      JS 侧原始结果 + 依赖溯源
 * - reports/_raw/v05_domain_py.json      Python 侧原始结果
 * - reports/_raw/v05_domain_compare.json 逐字段差异
 * - reference/vectors/v05_domain.json    黄金向量草案（只收双方一致用例，状态 DRAFT-NOT-FROZEN）
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { suggestSiteId, DOMAIN_RULE_ID, DOMAIN_RULE_STEPS } from "../shared/domain.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const stage1 = resolve(root, "..");
const require = createRequire(import.meta.url);
const tldts = require("tldts");
const tldtsPkg = require("tldts/package.json");

const inputsPath = join(stage1, "reference/vectors/v05_domain_inputs.json");
const pyRef = join(stage1, "reference/v05_domain.py");
// 清理历史报告后输出目录不再预置，脚本自行创建（位置已被 .gitignore 的 reports/ 覆盖）。
mkdirSync(join(stage1, "reports/_raw"), { recursive: true });
const pyOut = join(stage1, "reports/_raw/v05_domain_py.json");

/** 跨平台解析 Python：显式环境变量 → 仓库 venv → 系统 python3/python。 */
function resolvePython() {
  const candidates = [
    process.env.ONEPASS_PYTHON,
    join(stage1, ".venv/Scripts/python.exe"),
    join(stage1, ".venv/bin/python"),
    "python3",
    "python",
  ].filter(Boolean);
  for (const candidate of candidates) {
    const isPath = candidate.includes("/") || candidate.includes("\\");
    if (!isPath) return candidate;
    if (existsSync(candidate)) return candidate;
  }
  return "python3";
}

const py = resolvePython();

const COMPARE_FIELDS = [
  "ok",
  "kind",
  "reason",
  "siteId",
  "hostname",
  "needsConfirmation",
  "source",
  "publicSuffix",
  "isIcann",
  "isPrivate",
];

const norm = (value) => (value === undefined ? null : value);

function compareCase(jsResult, pyResult) {
  const diffs = [];
  for (const field of COMPARE_FIELDS) {
    const a = norm(jsResult[field]);
    const b = norm(pyResult[field]);
    if (a !== b) diffs.push({ field, js: a, py: b });
  }
  return diffs;
}

function main() {
  if (!existsSync(inputsPath)) throw new Error(`缺少输入向量 ${inputsPath}`);
  const payload = JSON.parse(readFileSync(inputsPath, "utf8"));
  const cases = payload.cases;

  const jsRunner = {
    ruleId: DOMAIN_RULE_ID,
    steps: DOMAIN_RULE_STEPS,
    pslDependency: {
      name: "tldts",
      version: tldtsPkg.version,
      bundle: "node_modules/tldts/dist/cjs/index.js",
      bundleSha256: createHash("sha256").update(readFileSync(join(root, "node_modules/tldts/dist/cjs/index.js"))).digest("hex"),
      snapshotDateInBundle: (() => {
        const src = readFileSync(join(root, "node_modules/tldts/dist/cjs/index.js"), "utf8");
        return [...new Set(src.match(/20\d{2}-\d{2}-\d{2}/g) ?? [])].slice(0, 3);
      })(),
      allowPrivateDomains: true,
    },
    runtime: { node: process.version, platform: process.platform, arch: process.arch },
  };

  const jsResults = [];
  for (const c of cases) {
    let result;
    try {
      result = suggestSiteId(c.input, tldts);
    } catch (err) {
      result = { ok: false, kind: "reject", reason: `js_reference_error: ${err?.name}: ${err?.message}` };
    }
    jsResults.push({ id: c.id, input: c.input, note: c.note, allowDivergence: c.allowDivergence === true, result });
  }
  writeFileSync(join(stage1, "reports/_raw/v05_domain_js.json"), `${JSON.stringify({ ...jsRunner, cases: jsResults }, null, 2)}\n`, "utf8");

  const proc = spawnSync(py, [pyRef, inputsPath, pyOut], { encoding: "utf8" });
  if (proc.status !== 0) {
    throw new Error(`Python 参考实现失败（exit=${proc.status}）:\n${proc.stderr || proc.stdout}`);
  }
  const pyPayload = JSON.parse(readFileSync(pyOut, "utf8"));
  const pyById = new Map(pyPayload.cases.map((c) => [c.id, c]));

  const comparisons = [];
  const agreed = [];
  const divergences = [];
  for (const row of jsResults) {
    const pyRow = pyById.get(row.id);
    if (!pyRow) {
      divergences.push({ id: row.id, input: row.input, note: row.note, kind: "missing_python_result" });
      continue;
    }
    const diffs = compareCase(row.result, pyRow);
    const entry = {
      id: row.id,
      input: row.input,
      note: row.note,
      status: diffs.length === 0 ? "AGREE" : "DIVERGE",
      allowDivergence: row.allowDivergence,
      diffs,
      js: row.result,
      py: { ...pyRow, id: undefined },
    };
    comparisons.push(entry);
    if (diffs.length === 0) {
      agreed.push({ id: row.id, input: row.input, note: row.note, expected: row.result });
    } else {
      divergences.push(entry);
    }
  }

  const unexpected = divergences.filter((d) => d.allowDivergence !== true);
  const compareDoc = {
    schema: "onepass-modern-stage1/domain-compare/v1",
    generatedAt: new Date().toISOString(),
    ruleId: DOMAIN_RULE_ID,
    inputs: inputsPath,
    js: { ...jsRunner, cases: undefined },
    python: { implementation: pyPayload.implementation, pslSnapshot: pyPayload.pslSnapshot },
    totals: {
      cases: cases.length,
      agree: comparisons.filter((c) => c.status === "AGREE").length,
      diverge: divergences.length,
      unexpectedDiverge: unexpected.length,
    },
    comparisons,
  };
  writeFileSync(join(stage1, "reports/_raw/v05_domain_compare.json"), `${JSON.stringify(compareDoc, null, 2)}\n`, "utf8");

  const golden = {
    schema: "onepass-modern-stage1/domain-vectors/v1",
    ruleId: DOMAIN_RULE_ID,
    status: "DRAFT-NOT-FROZEN",
    statement:
      "期望值由 JS 规范实现（shared/domain.mjs）产生，并已与 Python 独立参考实现（urllib + idna + 自写 PSL 匹配）逐字段一致。仍缺 Android/Chrome-Android 与多浏览器验证，未冻结。",
    pslDependency: jsRunner.pslDependency,
    pythonReference: { implementation: pyPayload.implementation, pslSnapshot: pyPayload.pslSnapshot },
    expectations: agreed,
    divergences: divergences.map((d) => ({
      id: d.id,
      input: d.input,
      note: d.note,
      kind: d.kind,
      allowDivergence: d.allowDivergence,
      diffs: d.diffs,
    })),
  };
  writeFileSync(join(stage1, "reference/vectors/v05_domain.json"), `${JSON.stringify(golden, null, 2)}\n`, "utf8");

  console.log(`[v05] 用例 ${cases.length}，双方一致 ${compareDoc.totals.agree}，差异 ${divergences.length}（非预期 ${unexpected.length}）`);
  for (const d of divergences) {
    console.log(`[v05] 差异 ${d.id} ${JSON.stringify(d.input)} kind=${d.kind} allowDivergence=${d.allowDivergence === true}`);
    for (const f of d.diffs ?? []) console.log(`        ${f.field}: js=${JSON.stringify(f.js)} py=${JSON.stringify(f.py)}`);
  }
  console.log("[v05] 写出 reports/_raw/v05_domain_js.json、v05_domain_py.json、v05_domain_compare.json、reference/vectors/v05_domain.json");
  if (unexpected.length > 0) {
    console.error("[v05] 存在未解释的跨实现差异，判定 FAIL");
    process.exitCode = 1;
  }
}

main();
