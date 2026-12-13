/**
 * T02.1：确认三个 Argon2id 实现的能力边界（secret / associated data）。
 *
 * RFC 9106 §5 的 Argon2id 官方测试向量同时带 secret 与 AD:
 *   0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659
 * 已知：argon2id@1.0.1 与 Python argon2-cffi 均通过该向量（见 kat_node.json / kat_result.json）；
 * hash-wasm 4.13.0 没有 AD API。本脚本补充“只带 secret、不带 AD”的两库对照，
 * 以区分“hash-wasm 不支持 secret”和“仅不支持 AD”两种结论。
 *
 * 用法：node wasm-poc/scripts/probe-secret.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import setupWasm from "argon2id/lib/setup.js";
import { argon2id as hashWasmArgon2id } from "hash-wasm";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const STAGE1 = path.resolve(ROOT, "..");

const argon2id = await setupWasm(
  (io) => WebAssembly.instantiate(fs.readFileSync(path.join(ROOT, "node_modules/argon2id/dist/simd.wasm")), io),
  (io) => WebAssembly.instantiate(fs.readFileSync(path.join(ROOT, "node_modules/argon2id/dist/no-simd.wasm")), io),
);

const hex = (b) => Buffer.from(b).toString("hex");
const password = new Uint8Array(32).fill(0x01);
const salt = new Uint8Array(16).fill(0x02);
const secret = new Uint8Array(8).fill(0x03);
const ad = new Uint8Array(12).fill(0x04);
const params = { parallelism: 4, passes: 3, memorySize: 32, tagLength: 32 };

const rows = [];
function record(name, expected, actual, note) {
  const match = expected === null ? null : expected === actual;
  rows.push({ name, expectedHex: expected, actualHex: actual, match: match, note });
  console.log(`[${match === false ? "FAIL" : match ? "PASS" : "INFO"}] ${name}: ${actual}`);
}

// 1) 带 secret + AD：argon2id@1.0.1 对 RFC 9106 向量
let libSecretAd = null;
try {
  // argon2id@1.0.1 的 AD 参数名是 `ad`（不是 associatedData）；KAT 用的是同一写法
  libSecretAd = hex(argon2id({ password, salt, secret, ad, ...params }));
  record("argon2id-lib secret+ad (RFC 9106)", "0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659", libSecretAd);
} catch (e) {
  record("argon2id-lib secret+ad (RFC 9106)", "0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659", `<error ${e}>`);
}

// 2) 带 secret + AD：hash-wasm 是否支持
let hwSecretAd = null;
try {
  hwSecretAd = hex(await hashWasmArgon2id({ password, salt, secret, associatedData: ad,
    parallelism: 4, iterations: 3, memorySize: 32, hashLength: 32, outputType: "binary" }));
  record("hash-wasm secret+ad", null, hwSecretAd, "若与上方相同则说明被静默忽略");
} catch (e) {
  record("hash-wasm secret+ad", null, `<error ${e}>`, "拒绝属预期（无 AD 支持）");
}

// 3) 只带 secret（无 AD）：两库对照
const libSecret = hex(argon2id({ password, salt, secret, ...params }));
const hwSecret = hex(await hashWasmArgon2id({ password, salt, secret,
  parallelism: 4, iterations: 3, memorySize: 32, hashLength: 32, outputType: "binary" }));
record("argon2id-lib secret-only", null, libSecret);
record("hash-wasm secret-only", libSecret, hwSecret);

const out = {
  schema: "onepass-modern-stage1/secret-ad-probe/v1",
  generatedAt: new Date().toISOString(),
  libs: { "argon2id": "1.0.1", "hash-wasm": "4.13.0" },
  params: { m_kib: 32, t: 3, p: 4, hashLen: 32 },
  rows,
  conclusion: {
    libSecretAd: rows[0]?.match === true,
    hashWasmSecretAd: hwSecretAd === null ? "rejected" : "accepted",
    hashWasmSecretOnlyMatches: rows.at(-1)?.match === true,
  },
};
const outPath = path.join(STAGE1, "reports", "_raw", "secret_ad_probe.json");
fs.writeFileSync(outPath, JSON.stringify(out, null, 1), "utf8");
console.log(`\n输出 ${outPath}`);
