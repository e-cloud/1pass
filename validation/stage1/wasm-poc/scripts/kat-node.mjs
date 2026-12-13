/**
 * V01 第一步：两个候选库在 Node 中直接跑 RFC 9106 / 本协议 KDF 语义。
 * 目的：在写浏览器 PoC 前确认 API 参数含义（memorySize 单位、passes/iterations、tagLength）、
 *       secret/ad 支持情况、以及库自身的输入下限。
 * 输出：reports/_raw/kat_node.json
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import setupWasm from "argon2id/lib/setup.js";
import { argon2id as hashWasmArgon2id } from "hash-wasm";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "..", "reports", "_raw");
fs.mkdirSync(OUT, { recursive: true });

const hex = (u8) => Buffer.from(u8).toString("hex");

const argon2id = await setupWasm(
  (io) => WebAssembly.instantiate(fs.readFileSync(path.join(ROOT, "node_modules/argon2id/dist/simd.wasm")), io),
  (io) => WebAssembly.instantiate(fs.readFileSync(path.join(ROOT, "node_modules/argon2id/dist/no-simd.wasm")), io),
);

const results = [];
function record(name, expectedHex, actualHex, meta = {}) {
  const item = { name, expectedHex, actualHex, match: expectedHex === actualHex, ...meta };
  results.push(item);
  console.log(`[${item.match ? "PASS" : "FAIL"}] ${name}: ${actualHex.slice(0, 32)}...`);
}

// ---- 1) RFC 9106 §5.3 Argon2id 官方向量（含 secret 与 AD）----
const katParams = {
  password: new Uint8Array(32).fill(0x01),
  salt: new Uint8Array(16).fill(0x02),
  secret: new Uint8Array(8).fill(0x03),
  ad: new Uint8Array(12).fill(0x04),
  parallelism: 4,
  passes: 3,
  memorySize: 32,
  tagLength: 32,
};
const rfcTag = "0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659";
try {
  record("argon2id-lib rfc9106-argon2id(secret+ad)", rfcTag, hex(argon2id(katParams)), {
    lib: "argon2id@1.0.1", params: { m_kib: 32, t: 3, p: 4, hashLen: 32, secret: 8, ad: 12 },
  });
} catch (e) {
  results.push({ name: "argon2id-lib rfc9106-argon2id(secret+ad)", match: false, error: String(e) });
  console.log("[ERROR]", String(e));
}

// ---- 2) 无 secret/AD 时两库与 Python 参考实现的 KDF 输出对比 ----
// 输入与 Python 侧 gen_kdf_cross.py 完全一致
const crossFile = path.join(ROOT, "..", "reference", "vectors", "kdf_cross.json");
if (!fs.existsSync(crossFile)) {
  console.error(`缺少 ${crossFile}，先运行 reference/gen_kdf_cross.py`);
  process.exit(2);
}
const cross = JSON.parse(fs.readFileSync(crossFile, "utf8"));
for (const c of cross.cases) {
  const password = new Uint8Array(Buffer.from(c.passwordHex, "hex"));
  const salt = new Uint8Array(Buffer.from(c.saltHex, "hex"));
  const params = { m_kib: c.m_kib, t: c.t, p: c.p, hashLen: 32 };
  // argon2id@1.0.1
  try {
    const out = argon2id({
      password, salt, parallelism: c.p, passes: c.t, memorySize: c.m_kib, tagLength: 32,
    });
    record(`argon2id-lib kdf ${c.name}`, c.kHex, hex(out), { lib: "argon2id@1.0.1", params });
  } catch (e) {
    results.push({ name: `argon2id-lib kdf ${c.name}`, match: false, error: String(e), params });
    console.log("[ERROR]", c.name, String(e));
  }
  // hash-wasm@4.13.0
  try {
    const out = await hashWasmArgon2id({
      password, salt, parallelism: c.p, iterations: c.t, memorySize: c.m_kib,
      hashLength: 32, outputType: "binary",
    });
    record(`hash-wasm kdf ${c.name}`, c.kHex, hex(out), { lib: "hash-wasm@4.13.0", params });
  } catch (e) {
    results.push({ name: `hash-wasm kdf ${c.name}`, match: false, error: String(e), params });
    console.log("[ERROR]", c.name, String(e));
  }
}

// ---- 3) 短主密码行为（设计文档允许任意非空字符串）----
const shortPwd = new Uint8Array(Buffer.from("short", "utf8")); // 5 字节
const salt16 = new Uint8Array(16).fill(7);
const shortProbe = { passwordBytes: shortPwd.length, saltBytes: 16, m_kib: 64, t: 2, p: 1 };
try {
  argon2id({ password: shortPwd, salt: salt16, parallelism: 1, passes: 2, memorySize: 64, tagLength: 32 });
  results.push({ name: "argon2id-lib short-password(5B)", match: null, accepted: true, params: shortProbe });
  console.log("[INFO] argon2id-lib 接受 5 字节密码");
} catch (e) {
  results.push({ name: "argon2id-lib short-password(5B)", match: null, accepted: false, error: String(e), params: shortProbe });
  console.log("[INFO] argon2id-lib 拒绝 5 字节密码:", String(e));
}
try {
  await hashWasmArgon2id({ password: shortPwd, salt: salt16, parallelism: 1, iterations: 2,
    memorySize: 64, hashLength: 32, outputType: "binary" });
  results.push({ name: "hash-wasm short-password(5B)", match: null, accepted: true, params: shortProbe });
  console.log("[INFO] hash-wasm 接受 5 字节密码");
} catch (e) {
  results.push({ name: "hash-wasm short-password(5B)", match: null, accepted: false, error: String(e), params: shortProbe });
  console.log("[INFO] hash-wasm 拒绝 5 字节密码:", String(e));
}

const summary = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  libs: { "argon2id": "1.0.1", "hash-wasm": "4.13.0" },
  total: results.length,
  failed: results.filter((r) => r.match === false).length,
  results,
};
fs.writeFileSync(path.join(OUT, "kat_node.json"), JSON.stringify(summary, null, 2));
console.log(`\n失败 ${summary.failed}/${summary.total}；输出 ${path.join(OUT, "kat_node.json")}`);
process.exit(summary.failed === 0 ? 0 : 1);
