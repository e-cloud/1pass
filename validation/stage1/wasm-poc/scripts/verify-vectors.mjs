/**
 * V03：Node 侧逐字节复现黄金向量。
 * 对两个 WASM 库各跑一遍完整协议（KDF + HMAC 流 + 采样），比较：
 *   规范化输入、masterPassword UTF-8、Context、首块、已消费流摘要、密码、attempts、bytes。
 * 同时核对 Profile 指纹向量与 Base64url 规范编码。
 * 输出 reports/_raw/verify_node.json
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import setupWasm from "argon2id/lib/setup.js";
import { argon2id as hashWasmArgon2id } from "hash-wasm";
import {
  derive, profileFingerprint, profileBytes, b64urlEncode, b64urlDecodeStrict, toHex, PRESETS,
} from "../shared/protocol.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STAGE1 = path.resolve(__dirname, "..", "..");
const VECTORS = path.join(STAGE1, "reference", "vectors", "golden_vectors.json");
const OUT = path.join(STAGE1, "reports", "_raw", "verify_node.json");
fs.mkdirSync(path.dirname(OUT), { recursive: true });

const golden = JSON.parse(fs.readFileSync(VECTORS, "utf8"));
const argon2id = await setupWasm(
  (io) => WebAssembly.instantiate(fs.readFileSync(path.join(__dirname, "..", "node_modules/argon2id/dist/simd.wasm")), io),
  (io) => WebAssembly.instantiate(fs.readFileSync(path.join(__dirname, "..", "node_modules/argon2id/dist/no-simd.wasm")), io),
);

const backends = {
  "argon2id@1.0.1": async ({ password, salt, m_kib, t, p, hashLen }) => argon2id({
    password, salt, parallelism: p, passes: t, memorySize: m_kib, tagLength: hashLen,
  }),
  "hash-wasm@4.13.0": async ({ password, salt, m_kib, t, p, hashLen }) => hashWasmArgon2id({
    password, salt, parallelism: p, iterations: t, memorySize: m_kib, hashLength: hashLen,
    outputType: "binary",
  }),
};

const failures = [];
const rows = [];
function check(backend, vid, field, expected, actual) {
  const ok = expected === actual;
  rows.push({ backend, vectorId: vid, field, ok });
  if (!ok) failures.push({ backend, vectorId: vid, field, expected, actual });
}

for (const [backend, kdf] of Object.entries(backends)) {
  for (const v of golden.vectors) {
    const input = {
      masterPassword: v.rawInputs.masterPassword,
      profileSalt: Uint8Array.from(Buffer.from(v.rawInputs.profileSaltHex, "hex")),
      siteId: v.rawInputs.siteId,
      accountId: v.rawInputs.accountId,
      revision: v.rawInputs.revision,
      length: v.rawInputs.length,
      charset: v.rawInputs.charset,
      requiredMask: v.rawInputs.requiredMask,
      ...v.params,
    };
    const t0 = performance.now();
    const got = await derive(input, kdf, { record: true });
    const ms = performance.now() - t0;
    check(backend, v.vectorId, "kHex", v.kHex, toHex(got.k));
    check(backend, v.vectorId, "masterPasswordUtf8Hex", v.masterPasswordUtf8Hex, toHex(got.masterPasswordUtf8));
    check(backend, v.vectorId, "labelHex", v.labelHex, toHex(got.label));
    check(backend, v.vectorId, "contextHex", v.contextHex, toHex(got.context));
    check(backend, v.vectorId, "firstBlockHex", v.firstBlockHex, toHex(got.firstBlock));
    check(backend, v.vectorId, "streamConsumedSha256", v.streamConsumedSha256, got.streamDigestHex);
    check(backend, v.vectorId, "password", v.password, got.password);
    check(backend, v.vectorId, "attempts", v.attempts, got.attempts);
    check(backend, v.vectorId, "bytesConsumed", v.streamConsumedBytes, got.bytesConsumed);
    check(backend, v.vectorId, "masterPasswordNfc", v.normalized.masterPasswordNfc,
      got.normalized.masterPasswordNfc);
    check(backend, v.vectorId, "siteIdNfc", v.normalized.siteIdNfc, got.normalized.siteIdNfc);
    rows.push({ backend, vectorId: v.vectorId, field: "derive ms", ms: Number(ms.toFixed(1)) });
    console.log(`${failures.some((f) => f.vectorId === v.vectorId && f.backend === backend) ? "FAIL" : "PASS"} ${backend} ${v.vectorId} ${ms.toFixed(1)}ms`);
  }
}

// Profile 指纹与 profileBytes 逐字节
for (const p of golden.profileFingerprintVectors) {
  const salt = Uint8Array.from(Buffer.from(p.saltHex, "hex"));
  const args = {
    protocol: p.protocol, salt, domainRule: p.domainRule,
    length: p.length, charset: p.charset, requiredMask: p.requiredMask,
  };
  check("shared", p.vectorId, "profileBytesHex", p.profileBytesHex, toHex(profileBytes(args)));
  check("shared", p.vectorId, "fingerprint", p.fingerprint, await profileFingerprint(args));
  console.log(`PASS shared ${p.vectorId} ${p.fingerprint}`);
}

// Base64url 规范编码
for (const v of golden.vectors) {
  const salt = Uint8Array.from(Buffer.from(v.rawInputs.profileSaltHex, "hex"));
  check("shared", v.vectorId, "b64urlEncode", v.rawInputs.profileSaltBase64url, b64urlEncode(salt));
  check("shared", v.vectorId, "b64urlDecodeHex", v.rawInputs.profileSaltHex,
    toHex(b64urlDecodeStrict(v.rawInputs.profileSaltBase64url)));
}

const summary = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  backends: Object.keys(backends),
  vectors: golden.vectors.length,
  profileVectors: golden.profileFingerprintVectors.length,
  checks: rows.length,
  failures: failures.length,
  failureDetails: failures,
  goldenAggregate: golden.aggregate,
  status: failures.length === 0 ? "PASS" : "FAIL",
};
fs.writeFileSync(OUT, JSON.stringify(summary, null, 2));
console.log(`\n检查 ${summary.checks} 项，失败 ${summary.failures}；状态 ${summary.status}`);
if (failures.length) console.log(JSON.stringify(failures, null, 2));
process.exit(failures.length === 0 ? 0 : 1);
