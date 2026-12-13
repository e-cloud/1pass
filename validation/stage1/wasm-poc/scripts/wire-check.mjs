/**
 * T01.1 / T01.2：线格式与 Counter Mode 交叉核查（JS/WASM 侧）。
 *
 * 读取 reference/wire_encoding.py 生成的 Python 结果，用 protocol.mjs + argon2id@1.0.1
 * 复算同一组字节，逐字段对比；输出：
 *   reports/_raw/wire_encoding_js.json
 *   reports/_raw/wire_encoding_compare.json
 *
 * 只读核查：不修改协议实现，不重写向量。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import setupWasm from "argon2id/lib/setup.js";
import {
  u32, lp, buildContext, profileBytes, profileFingerprint,
  LABEL_TEXT, STREAM_L_BITS, derive, toHex,
} from "../shared/protocol.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
const RAW = path.join(ROOT, "reports", "_raw");
const encoder = new TextEncoder();

const py = JSON.parse(fs.readFileSync(path.join(RAW, "wire_encoding_py.json"), "utf8"));
const golden = JSON.parse(fs.readFileSync(path.join(ROOT, "reference", "vectors", "golden_vectors.json"), "utf8"));
const gv1 = golden.vectors[0];

const argon2id = await setupWasm(
  (io) => WebAssembly.instantiate(fs.readFileSync(path.join(ROOT, "wasm-poc/node_modules/argon2id/dist/simd.wasm")), io),
  (io) => WebAssembly.instantiate(fs.readFileSync(path.join(ROOT, "wasm-poc/node_modules/argon2id/dist/no-simd.wasm")), io),
);
const kdf = async ({ password, salt, m_kib, t, p, hashLen }) => argon2id({
  password, salt, parallelism: p, passes: t, memorySize: m_kib, tagLength: hashLen,
});

const hex = (u8) => Buffer.from(u8).toString("hex");
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

const checks = [];
function check(name, ok, detail = {}) {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}`);
}

// ---- U32 / LP ----
const u32Map = {};
for (const v of [0, 1, 256, 0xffffffff, 8388608, 0x01020304, 0x00ff00ff]) {
  u32Map[String(v)] = hex(u32(v));
}
const lpMap = {
  empty: hex(lp(new Uint8Array(0))),
  abc: hex(lp(encoder.encode("abc"))),
  "utf8_例": hex(lp(encoder.encode("例"))),
  charset72: hex(lp(encoder.encode("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-"))),
};

check("U32(1)=00000001", u32Map["1"] === "00000001", u32Map["1"]);
check("U32(256)=00000100", u32Map["256"] === "00000100", u32Map["256"]);
check("U32(0xFFFFFFFF)=FFFFFFFF", u32Map["4294967295"] === "ffffffff", u32Map["4294967295"]);
check("U32(8388608)=00800000", u32Map["8388608"] === "00800000", u32Map["8388608"]);
check("U32(0x01020304)=01020304", u32Map["16909060"] === "01020304", u32Map["16909060"]);

// ---- Context ----
const ctxGv1 = buildContext({
  siteBytes: encoder.encode(gv1.rawInputs.siteId),
  accountBytes: encoder.encode(gv1.rawInputs.accountId),
  revision: gv1.rawInputs.revision,
  length: gv1.rawInputs.length,
  charset: gv1.rawInputs.charset,
  requiredMask: gv1.rawInputs.requiredMask,
});
check("GV-001 context 与黄金向量一致", hex(ctxGv1) === gv1.contextHex, hex(ctxGv1));
const ctxSynthetic = buildContext({
  siteBytes: encoder.encode("Exämple.COM"),
  accountBytes: encoder.encode("Alice"),
  revision: 0x01020304,
  length: 24,
  charset: Array.from({ length: 94 }, (_, i) => String.fromCharCode(0x21 + i)).join(""),
  requiredMask: 5,
});

// ---- Counter Mode ----
const K = new Uint8Array(Array.from({ length: 32 }, (_, i) => i));
const keyHandle = await crypto.subtle.importKey("raw", K, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
const labelBytes = encoder.encode(LABEL_TEXT);

async function block(i, context) {
  const message = Buffer.concat([
    Buffer.from(u32(i)), Buffer.from(labelBytes), Buffer.from([0]),
    Buffer.from(context), Buffer.from(u32(STREAM_L_BITS)),
  ]);
  const sig = await crypto.subtle.sign("HMAC", keyHandle, message);
  return { message, block: Buffer.from(sig) };
}

const b1 = await block(1, ctxGv1);
const b2 = await block(2, ctxGv1);
const b32 = await block(32, ctxGv1);
check("B_1 消息与 Python 一致", hex(b1.message) === py.contexts.gv001.messageHex);

const blocks = [];
for (let i = 1; i <= 32; i += 1) blocks.push((await block(i, ctxGv1)).block);
const stream1024 = Buffer.concat(blocks);
const prefix640 = Buffer.concat(blocks.slice(0, 20));
check("JS 1024 字节流与 Python 一致", hex(stream1024) === py.stream.stream1024Hex, sha256(stream1024));

// ---- GV-001 派生 ----
const input = {
  masterPassword: gv1.rawInputs.masterPassword,
  profileSalt: Uint8Array.from(Buffer.from(gv1.rawInputs.profileSaltHex, "hex")),
  siteId: gv1.rawInputs.siteId,
  accountId: gv1.rawInputs.accountId,
  revision: gv1.rawInputs.revision,
  length: gv1.rawInputs.length,
  charset: gv1.rawInputs.charset,
  requiredMask: gv1.rawInputs.requiredMask,
  m_kib: gv1.params.m_kib, t: gv1.params.t, p: gv1.params.p,
};
const d = await derive(input, kdf, { record: true });
check("GV-001 K 与向量一致", hex(d.k) === gv1.kHex, hex(d.k));
check("GV-001 context 与向量一致", hex(d.context) === gv1.contextHex);
check("GV-001 firstBlock 与向量一致", hex(d.firstBlock) === gv1.firstBlockHex, hex(d.firstBlock));
check("GV-001 密码与向量一致", d.password === gv1.password, d.password);
check("GV-001 attempts/bytes 与向量一致",
  d.attempts === gv1.attempts && d.bytesConsumed === gv1.streamConsumedBytes,
  { attempts: d.attempts, bytesConsumed: d.bytesConsumed });

// ---- Profile 指纹 ----
const pf = golden.profileFingerprintVectors[0];
const pfSalt = Uint8Array.from(Buffer.from(pf.saltHex, "hex"));
const pfBytes = profileBytes({
  protocol: pf.protocol, salt: pfSalt, domainRule: pf.domainRule,
  length: pf.length, charset: pf.charset, requiredMask: pf.requiredMask,
});
const pfFp = await profileFingerprint({
  protocol: pf.protocol, salt: pfSalt, domainRule: pf.domainRule,
  length: pf.length, charset: pf.charset, requiredMask: pf.requiredMask,
});
check("PF-001 profileBytes 与向量一致", hex(pfBytes) === pf.profileBytesHex, hex(pfBytes));
check("PF-001 指纹与向量一致", pfFp === pf.fingerprint, pfFp);

const payload = {
  schema: "onepass-modern-stage1/wire-encoding/v1",
  impl: "js-protocol-mjs",
  constants: { labelHex: hex(labelBytes), lBitsHex: hex(u32(STREAM_L_BITS)), labelText: LABEL_TEXT },
  u32: u32Map,
  lp: lpMap,
  contexts: {
    gv001: { contextHex: hex(ctxGv1), messageHex: hex(b1.message) },
    synthetic: { contextHex: hex(ctxSynthetic) },
  },
  stream: {
    blocks: { b1: hex(b1.block), b2: hex(b2.block), b32: hex(b32.block) },
    stream1024Sha256: sha256(stream1024),
    prefix640Sha256: sha256(prefix640),
  },
  gv001: {
    kHex: hex(d.k), firstBlockHex: hex(d.firstBlock), contextHex: hex(d.context),
    password: d.password, attempts: d.attempts, bytesConsumed: d.bytesConsumed,
  },
  profilePf001: { profileBytesHex: hex(pfBytes), fingerprint: pfFp },
  checks,
  failures: checks.filter((c) => !c.ok).map((c) => c.name),
};

// ---- 与 Python 结果逐字段对比 ----
const diffs = [];
function compare(name, a, b) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    diffs.push({ field: name, py: a, js: b });
  }
}
compare("constants.labelHex", py.constants.labelHex, payload.constants.labelHex);
compare("constants.lBitsHex", py.constants.lBitsHex, payload.constants.lBitsHex);
compare("u32", py.u32, payload.u32);
compare("lp", py.lp, payload.lp);
compare("contexts.gv001", py.contexts.gv001, payload.contexts.gv001);
compare("contexts.synthetic", py.contexts.synthetic, payload.contexts.synthetic);
compare("stream.blocks", py.stream.blocks, payload.stream.blocks);
compare("stream.stream1024Sha256", py.stream.stream1024Sha256, payload.stream.stream1024Sha256);
compare("stream.prefix640Sha256", py.stream.prefix640Sha256, payload.stream.prefix640Sha256);
compare("gv001.kHex", py.gv001.kHex, payload.gv001.kHex);
compare("gv001.firstBlockHex", py.gv001.firstBlockHex, payload.gv001.firstBlockHex);
compare("gv001.contextHex", py.gv001.contextHex, payload.gv001.contextHex);
compare("gv001.password", py.gv001.password, payload.gv001.password);
compare("gv001.attempts", py.gv001.attempts, payload.gv001.attempts);
compare("gv001.bytesConsumed", py.gv001.bytesConsumed, payload.gv001.bytesConsumed);
compare("profilePf001", py.profilePf001, payload.profilePf001);

const comparePayload = {
  schema: "onepass-modern-stage1/wire-encoding-compare/v1",
  compared: 16,
  diffs,
  pyFailures: py.failures,
  jsFailures: payload.failures,
};

fs.writeFileSync(path.join(RAW, "wire_encoding_js.json"), JSON.stringify(payload, null, 1));
fs.writeFileSync(path.join(RAW, "wire_encoding_compare.json"), JSON.stringify(comparePayload, null, 1));
console.log(`\nJS 失败 ${payload.failures.length}/${checks.length}；跨实现差异 ${diffs.length}`);
for (const diff of diffs) console.log("DIFF", diff.field, diff.py, diff.js);
if (payload.failures.length || diffs.length) process.exit(1);
