/**
 * Profile 指纹跨实现核对（Stage 3 §五 E）。
 *
 * 期望值来自 Stage 1.1 参考实现 onepass_ref.py（见 reports/Stage3_验证/_raw/v1/_pf_ref.py，
 * 使用 validation/stage1/.venv 运行）；本脚本用 v1/src/crypto/protocol.mjs 复算并逐项比对。
 * 用法：node scripts/check-fingerprints.mjs [--json <path>]
 */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PRESETS, PROTOCOL_DRAFT_ID, profileFingerprint } from "../src/crypto/protocol.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const OUT_FILE = path.resolve(ROOT, argValue("--json", "reports/Stage3_验证/_raw/v1/fingerprints.json"));

const SALT_SEQ = Uint8Array.from({ length: 16 }, (_, index) => index);
const SALT_ZERO = new Uint8Array(16);

/** 与 validation/stage1/reference/gen_vectors.py 的 PROFILE_CASES 一一对应。 */
const CASES = [
  ["PF-001", "默认 Profile", "11DA-DEFB-BDA1", {
    protocol: PROTOCOL_DRAFT_ID, salt: SALT_SEQ, domainRule: "modern-domain-v1",
    length: 16, charset: PRESETS.common72, requiredMask: 15,
  }],
  ["PF-002", "ascii94/128/mask15", "B5DE-0E8E-1CC3", {
    protocol: PROTOCOL_DRAFT_ID, salt: SALT_SEQ, domainRule: "modern-domain-v1",
    length: 128, charset: PRESETS.ascii94, requiredMask: 15,
  }],
  ["PF-003", "mask 7 与 mask 15 必须不同", "275B-C48A-8909", {
    protocol: PROTOCOL_DRAFT_ID, salt: SALT_SEQ, domainRule: "modern-domain-v1",
    length: 16, charset: PRESETS.common72, requiredMask: 7,
  }],
  ["PF-004", "域名规则名变化必须改变指纹", "8DF1-710F-86E6", {
    protocol: PROTOCOL_DRAFT_ID, salt: SALT_ZERO, domainRule: "modern-domain-v1-experimental",
    length: 16, charset: PRESETS.common72, requiredMask: 15,
  }],
  ["PF-005", "协议 ID 变化必须改变指纹", "F5C5-70C8-9E20", {
    protocol: "onepass-modern-v1", salt: SALT_SEQ, domainRule: "modern-domain-v1",
    length: 16, charset: PRESETS.common72, requiredMask: 15,
  }],
];

const rows = [];
for (const [id, description, expected, args] of CASES) {
  const actual = await profileFingerprint(args);
  const passed = actual === expected;
  rows.push({ id, description, expected, actual, passed });
  console.log(`${passed ? "PASS" : "FAIL"} ${id} ${actual} (期望 ${expected})`);
  assert.equal(actual, expected, `${id} 指纹不一致`);
}

const distinct = new Set(rows.map((row) => row.actual));
assert.equal(distinct.size, rows.length, "PF-005 要求协议 ID 变化必须改变指纹");

await mkdir(path.dirname(OUT_FILE), { recursive: true });
await writeFile(
  OUT_FILE,
  `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    implementation: "v1/src/crypto/protocol.mjs profileFingerprint",
    reference: "validation/stage1/reference/onepass_ref.py profile_fingerprint",
    protocolId: PROTOCOL_DRAFT_ID,
    total: rows.length,
    passed: rows.filter((row) => row.passed).length,
    rows,
  }, null, 2)}\n`,
  "utf8",
);
console.log(`\n${rows.length}/${rows.length} 指纹一致；报告：${path.relative(ROOT, OUT_FILE).replaceAll("\\", "/")}`);
