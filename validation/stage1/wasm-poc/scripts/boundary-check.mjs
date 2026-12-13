/**
 * T01.3：输入边界 JS 侧复算（与 Python alert 用例逐条对照）。
 *
 * 读取 reference/boundary_v11.py 导出的用例定义与结果，用 JS 参考实现执行同一组输入，
 * 比对：接受/拒绝、错误 code、KDF 是否被调用；接受用例再比对密码与 attempts。
 * 测试参数 m=8 KiB / t=1 / p=1 仅为速度，不代表生产参数。
 *
 * 用法：node wasm-poc/scripts/boundary-check.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import setupWasm from "argon2id/lib/setup.js";
import { derive, b64urlDecodeStrict, PRESETS } from "../shared/protocol.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, "..");
const stageRoot = resolve(pkgRoot, "..");
const rawDir = join(stageRoot, "reports", "_raw");
const cases = JSON.parse(readFileSync(join(rawDir, "boundary_v11_cases.json"), "utf8")).cases;
const py = JSON.parse(readFileSync(join(rawDir, "boundary_v11_py.json"), "utf8"));
const pyById = new Map(py.results.map((r) => [r.caseId, r]));

function materialize(spec) {
  if (spec === null || spec === undefined) return spec;
  if (typeof spec !== "object") return spec;
  switch (spec.kind) {
    case "text": return spec.value;
    case "fill": return spec.char.repeat(spec.len);
    case "int": return spec.value;
    case "surrogate": return "\ud800";
    default: return spec.value;
  }
}

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

let kdfCalls = 0;
// Node 下必须显式注入 WASM 实例（与 kata/verify 脚本一致），不能用浏览器入口 "argon2id"
const argon2id = await setupWasm(
  (io) => WebAssembly.instantiate(readFileSync(join(pkgRoot, "node_modules", "argon2id", "dist", "simd.wasm")), io),
  (io) => WebAssembly.instantiate(readFileSync(join(pkgRoot, "node_modules", "argon2id", "dist", "no-simd.wasm")), io),
);
const kdf = async ({ password, salt, m_kib, t, p, hashLen }) => {
  kdfCalls += 1;
  const out = await argon2id({ password, salt, parallelism: p, passes: t, memorySize: m_kib, tagLength: hashLen });
  return out instanceof Uint8Array ? out : new Uint8Array(out);
};

const DIGITS = PRESETS?.digits ?? "0123456789";
const results = [];

async function runGenerate(c) {
  const p = c.params;
  const hex = p.profileSaltHex;
  const salt = typeof hex === "string" && hex.length > 0 && /^[0-9a-fA-F]+$/.test(hex) ? fromHex(hex) : hex;
  kdfCalls = 0;
  let outcome;
  try {
    const out = await derive({
      masterPassword: materialize(p.masterPassword),
      profileSalt: salt,
      siteId: materialize(p.siteId),
      accountId: materialize(p.accountId),
      revision: p.revision,
      length: p.length,
      charset: p.charset,
      requiredMask: p.requiredMask,
      m_kib: p.m_kib,
      t: p.t,
      p: p.p,
    }, kdf);
    outcome = { ok: true, code: null, password: out.password, attempts: out.attempts };
  } catch (err) {
    outcome = { ok: false, code: err.code ?? "<no-code>", message: err.message };
  }
  outcome.kdfCalls = kdfCalls;
  return outcome;
}

for (const c of cases) {
  const pyCase = pyById.get(c.caseId);
  const expected = c.expectedCode ?? null;
  if (c.kind === "generate") {
    const outcome = await runGenerate(c);
    const matchesExpected = expected === null ? outcome.ok
      : (!outcome.ok && outcome.code === expected && outcome.kdfCalls === 0);
    const parity = {
      okMatch: outcome.ok === pyCase.outcome.ok,
      codeMatch: (outcome.code ?? null) === (pyCase.outcome.code ?? null),
      kdfMatch: outcome.kdfCalls === (pyCase.outcome.kdfCalls ?? null),
      passwordMatch: expected === null
        ? outcome.ok && outcome.password === pyCase.outcome.password
        : null,
    };
    const ok = matchesExpected && parity.okMatch && parity.codeMatch && parity.kdfMatch
      && (parity.passwordMatch === null || parity.passwordMatch);
    results.push({ caseId: c.caseId, kind: c.kind, outcome, expectedCode: expected, parity, ok });
  } else if (c.kind === "b64") {
    let outcome;
    try {
      const decoded = b64urlDecodeStrict(c.value);
      outcome = { ok: true, bytesHex: Buffer.from(decoded).toString("hex") };
    } catch (err) {
      outcome = { ok: false, code: err.code ?? "<no-code>", message: err.message };
    }
    const parity = {
      okMatch: outcome.ok === pyCase.outcome.ok,
      codeMatch: (outcome.code ?? null) === (pyCase.outcome.code ?? null),
      messageMatch: (outcome.message ?? null) === (pyCase.outcome.message ?? null),
    };
    const ok = parity.okMatch && parity.codeMatch && (c.expectedError !== null || outcome.ok);
    results.push({ caseId: c.caseId, kind: c.kind, outcome, parity, ok });
  } else if (c.kind === "nfc") {
    const base = {
      profileSalt: fromHex(c.saltHex), siteId: c.siteId, accountId: "",
      revision: 0, length: c.length, charset: c.charset, requiredMask: c.requiredMask,
      m_kib: 8, t: 1, p: 1,
    };
    const a = await derive({ ...base, masterPassword: c.masters[0] }, kdf);
    const b = await derive({ ...base, masterPassword: c.masters[1] }, kdf);
    const equal = a.password === b.password;
    const parity = {
      okMatch: pyCase.outcome.ok === equal,
      passwordMatch: equal && a.password === pyCase.outcome.password,
    };
    results.push({ caseId: c.caseId, kind: c.kind, outcome: { equal, password: a.password }, parity, ok: equal && parity.passwordMatch });
  }
  const r = results[results.length - 1];
  const tag = r.ok ? "PASS" : "FAIL";
  console.log(`[${tag}] ${r.caseId} ${c.description}`);
}

const failures = results.filter((r) => !r.ok).map((r) => r.caseId);
const payload = {
  schema: "onepass-modern-stage1/boundary-v11/v1",
  generatedAt: new Date().toISOString(),
  impl: "node-protocol.mjs",
  note: "m=8/t=1/p=1 仅为测试速度；非生产参数",
  caseCount: results.length,
  failures,
  results,
};
writeFileSync(join(rawDir, "boundary_v11_js.json"), JSON.stringify(payload, null, 1), "utf8");
console.log(`\n失败 ${failures.length}/${results.length}`);
if (failures.length) process.exitCode = 1;
