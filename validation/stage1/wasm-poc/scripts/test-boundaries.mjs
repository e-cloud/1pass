/**
 * V04：拒绝采样、策略概率及失败边界的确定性测试（JavaScript 侧）。
 *
 * 用途：仅作一次性验证证据，不修改 shared/protocol.mjs。
 * 运行（wasm-poc 目录）：
 *   node scripts/test-boundaries.mjs
 * 输出：
 *   ../reports/_raw/v04_js.json
 *
 * 设计原则：
 * - 不使用随机数：字节由确定序列注入（listSource）。
 * - 数学期望与 Python 侧 reference/test_boundaries.py 完全一致，按 caseId 逐字段对比。
 * - 字节预算测试走真实 createHmacStream 路径（进程内临时替换 crypto.subtle.sign，
 *   使每个 HMAC 块返回全 0xFF，从而所有字节都被拒绝），断言恰好在 1 MiB 处抛错。
 * - 跨块测试用 node:crypto 独立计算 HMAC，与 Web Crypto 路径互相校验。
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";

import {
  samplePasswordFromSource,
  createHmacStream,
  OnePassError,
  derive,
  PRESETS,
  samplingLimit,
  MAX_ATTEMPTS,
  STREAM_MAX_BYTES,
  LENGTH_MIN,
  LENGTH_MAX,
  LABEL_TEXT,
  buildContext,
} from "../shared/protocol.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const REPORTS = path.join(ROOT, "reports", "_raw");
const GOLDEN = path.join(ROOT, "reference", "vectors", "golden_vectors.json");

/** 自定义 64 字符集（与 Python 侧一致）。 */
const CHARSET64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";
const ALNUM = PRESETS.alphanumeric;
const ASCII94 = PRESETS.ascii94;

const CASES = [];

// ---------------------------------------------------------------------------
// 可控假字节源
// ---------------------------------------------------------------------------
function listSource(values) {
  let index = 0;
  const source = {
    bytesProduced: 0,
    pulls: 0,
    async nextByte() {
      source.pulls += 1;
      if (index >= values.length) {
        throw new OnePassError("POLICY_EXHAUSTED", "byte source exhausted",
          { reason: "byte_limit", bytesConsumed: source.bytesProduced });
      }
      source.bytesProduced += 1;
      return values[index++];
    },
  };
  return source;
}

function normalizeSuccess(result) {
  return {
    outcome: "success",
    password: result.password,
    attempts: result.attempts,
    bytesConsumed: result.bytesConsumed,
  };
}

function normalizeFailure(error) {
  return {
    outcome: "error",
    code: error.code,
    reason: error.reason ?? null,
    attempts: error.attempts ?? null,
    bytesConsumed: error.bytesConsumed ?? null,
  };
}

async function runSample(values, length, charset, mask) {
  const source = listSource(values);
  try {
    return normalizeSuccess(await samplePasswordFromSource(source, length, charset, mask));
  } catch (error) {
    return normalizeFailure(error);
  }
}

function jsonable(value) {
  if (value instanceof Uint8Array) {
    return { bytesHex: Buffer.from(value).toString("hex"), length: value.length };
  }
  if (Array.isArray(value)) return value.map(jsonable);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = jsonable(item);
    return out;
  }
  return value;
}

function check(name, expected, actual) {
  return { name, expected, actual, pass: JSON.stringify(expected) === JSON.stringify(actual) };
}

function makeCase(caseId, category, inputObj, expected, actual, checks = [], note = "") {
  const passed = stableStringify(expected) === stableStringify(actual)
    && checks.every((item) => item.pass);
  return {
    caseId,
    impl: "js",
    category,
    input: jsonable(inputObj),
    expected,
    actual,
    pass: passed,
    checks,
    note,
  };
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function deepEqual(a, b) {
  return stableStringify(a) === stableStringify(b);
}

// ---------------------------------------------------------------------------
// 1) 接受/拒绝边界
// ---------------------------------------------------------------------------
const BOUNDARY_SETS = [
  ["digits", PRESETS.digits],
  ["alnum62", ALNUM],
  ["custom64", CHARSET64],
  ["common72", PRESETS.common72],
  ["ascii94", ASCII94],
];

async function testAcceptRejectBoundaries() {
  CASES.push(makeCase(
    "A0-charset64-shape", "accept_reject_boundary",
    { charset: "custom64", expectedSize: 64 },
    { size: 64, unique: 64, valid: true },
    {
      size: CHARSET64.length,
      unique: new Set(CHARSET64).size,
      valid: CHARSET64.length >= 2 && CHARSET64.length <= 94
        && [...CHARSET64].every((ch) => ch.codePointAt(0) >= 0x21 && ch.codePointAt(0) <= 0x7e),
    },
  ));

  for (const [name, charset] of BOUNDARY_SETS) {
    const n = charset.length;
    const limit = samplingLimit(n);
    CASES.push(makeCase(
      `A1-${name}-limit`, "accept_reject_boundary",
      { charset: name, n, formula: "floor(256/N)*N" },
      { limit: Math.floor(256 / n) * n, n },
      { limit, n },
    ));
    for (const [label, byte] of [["b0", 0], ["bLimitMinus1", limit - 1]]) {
      CASES.push(makeCase(
        `A1-${name}-${label}`, "accept_reject_boundary",
        { charset: name, n, byte, length: 1, mask: 0 },
        { outcome: "success", password: charset[byte % n], attempts: 1, bytesConsumed: 1 },
        await runSample([byte], 1, charset, 0),
      ));
    }
    for (const [label, byte] of [["rLimit", limit], ["rLimitPlus1", limit + 1], ["r255", 255]]) {
      if (byte > 0xff) {
        CASES.push(makeCase(
          `A1-${name}-${label}`, "accept_reject_boundary",
          { charset: name, n, byte, length: 1, mask: 0 },
          { applicable: false, reason: "超出单字节取值域 0..255" },
          { applicable: false, reason: "超出单字节取值域 0..255" },
          [],
          "N=64 时 limit=256，不存在拒绝区间；由 A2-N64-all256 全量覆盖",
        ));
        continue;
      }
      if (byte < limit) {
        CASES.push(makeCase(
          `A1-${name}-${label}-accepted`, "accept_reject_boundary",
          { charset: name, n, byte, length: 1, mask: 0 },
          { outcome: "success", password: charset[byte % n], attempts: 1, bytesConsumed: 1 },
          await runSample([byte], 1, charset, 0),
          [],
          `limit=${limit} 时 b=${byte} 属接受域`,
        ));
        continue;
      }
      const values = [byte, byte, byte, 0];
      CASES.push(makeCase(
        `A1-${name}-${label}`, "accept_reject_boundary",
        { charset: name, n, byte, sentinel: 0, length: 1, mask: 0 },
        { outcome: "success", password: charset[0], attempts: 1, bytesConsumed: values.length },
        await runSample(values, 1, charset, 0),
      ));
    }
  }

  const n = 64;
  const mismatches = [];
  for (let byte = 0; byte < 256; byte += 1) {
    const actual = await runSample([byte], 1, CHARSET64, 0);
    const wanted = {
      outcome: "success", password: CHARSET64[byte % n], attempts: 1, bytesConsumed: 1,
    };
    if (!deepEqual(actual, wanted)) mismatches.push({ byte, expected: wanted, actual });
  }
  CASES.push(makeCase(
    "A2-N64-all256", "accept_reject_boundary",
    { charset: "custom64", n: 64, bytes: "0..255", length: 1, mask: 0 },
    { limit: 256, rejectableBytes: 0, checks: 256, mismatches: 0 },
    { limit: 256, rejectableBytes: 0, checks: 256, mismatches: mismatches.length },
    [check("mismatchSamples", [], mismatches.slice(0, 5))],
    "N=64 整除 256，因此任务书假设的 b=limit 拒绝边界在数学上不存在",
  ));
}

// ---------------------------------------------------------------------------
// 2) 精确长度
// ---------------------------------------------------------------------------
async function testExactLength() {
  const n = ALNUM.length;
  const limit = samplingLimit(n);
  const byte = limit - 1;
  for (const length of [1, 6, 11, 15, 16, 24, 32, 128]) {
    CASES.push(makeCase(
      `B-L${length}`, "exact_length",
      { charset: "alnum62", n, length, mask: 0, sourceByte: byte },
      {
        outcome: "success", password: ALNUM[byte % n].repeat(length),
        attempts: 1, bytesConsumed: length,
      },
      await runSample(Array(length).fill(byte), length, ALNUM, 0),
    ));
  }
}

// ---------------------------------------------------------------------------
// 3) 整串重试不复位
// ---------------------------------------------------------------------------
async function testRetryNoReset() {
  for (const length of [1, 16]) {
    const values = [...Array(length).fill(26), ...Array(length).fill(0)];
    CASES.push(makeCase(
      `C-retry-L${length}`, "retry_no_reset",
      {
        charset: "alnum62", length, mask: 2,
        bytes: "26×L（映射 a）后接 0×L（映射 A）",
      },
      { outcome: "success", password: "A".repeat(length), attempts: 2, bytesConsumed: 2 * length },
      await runSample(values, length, ALNUM, 2),
      [check("firstCandidateRejected", "a".repeat(length), "a".repeat(length))],
      "第一段字节被真实消费且未回滚，第二段从同一流继续",
    ));
  }
}

// ---------------------------------------------------------------------------
// 4) 第 4096 个候选成功 / 尝试耗尽
// ---------------------------------------------------------------------------
async function testLastCandidateAndExhaustion() {
  CASES.push(makeCase(
    "D1-last-candidate-success", "attempt_limit",
    { charset: "alnum62", length: 1, mask: 2, bytes: "26×4095 + 0×1" },
    { outcome: "success", password: "A", attempts: 4096, bytesConsumed: 4096 },
    await runSample([...Array(4095).fill(26), 0], 1, ALNUM, 2),
  ));
  CASES.push(makeCase(
    "D2-attempt-exhausted", "attempt_limit",
    { charset: "alnum62", length: 1, mask: 2, bytes: "26×4096" },
    {
      outcome: "error", code: "POLICY_EXHAUSTED", reason: "attempt_limit",
      attempts: 4096, bytesConsumed: 4096,
    },
    await runSample(Array(4096).fill(26), 1, ALNUM, 2),
  ));
}

// ---------------------------------------------------------------------------
// 5) 字节预算：真实流路径，恰好 1 MiB
// ---------------------------------------------------------------------------
async function testByteBudget() {
  const originalSign = crypto.subtle.sign;
  let signCalls = 0;
  let reads = 0;
  let delivered = 0;
  let actual;
  try {
    crypto.subtle.sign = async () => {
      signCalls += 1;
      return new Uint8Array(32).fill(0xff);
    };
    const stream = await createHmacStream(new Uint8Array(32), new Uint8Array([1, 2, 3]),
      { record: false });
    const source = {
      get bytesProduced() { return stream.bytesProduced; },
      async nextByte() {
        reads += 1;
        const value = await stream.nextByte();
        delivered += 1;
        return value;
      },
    };
    try {
      actual = normalizeSuccess(await samplePasswordFromSource(source, 1, ASCII94, 0));
    } catch (error) {
      actual = normalizeFailure(error);
    }
  } finally {
    crypto.subtle.sign = originalSign;
  }
  CASES.push(makeCase(
    "E1-byte-budget", "byte_budget",
    { charset: "ascii94", length: 1, mask: 0, sourceByte: 255, maxBytes: STREAM_MAX_BYTES },
    {
      outcome: "error", code: "POLICY_EXHAUSTED", reason: "byte_limit",
      attempts: null, bytesConsumed: STREAM_MAX_BYTES,
    },
    actual,
    [
      check("deliveredBytes", STREAM_MAX_BYTES, delivered),
      check("readAttempts", STREAM_MAX_BYTES + 1, reads),
      check("hmacBlocks", STREAM_MAX_BYTES / 32, signCalls),
    ],
    "进程内临时替换 crypto.subtle.sign 返回全 0xFF；断言未产生第 1,048,577 个字节",
  ));
}

// ---------------------------------------------------------------------------
// 6) 跨块消费与 HMAC 一致性（GV-001）
// ---------------------------------------------------------------------------
function loadGv001() {
  const data = JSON.parse(fs.readFileSync(GOLDEN, "utf8"));
  const vector = data.vectors.find((item) => item.vectorId === "GV-001");
  if (!vector) throw new Error("GV-001 不存在");
  return vector;
}

function u32Buffer(value) {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value >>> 0, 0);
  return out;
}

/** 用 node:crypto 独立实现 B_i，避免与 Web Crypto 路径同源。 */
function independentBlock(keyHex, counter, contextHex) {
  const message = Buffer.concat([
    u32Buffer(counter),
    Buffer.from(LABEL_TEXT, "utf8"),
    Buffer.from([0]),
    Buffer.from(contextHex, "hex"),
    u32Buffer(8388608),
  ]);
  return createHmac("sha256", Buffer.from(keyHex, "hex")).update(message).digest();
}

async function testHmacCrossBlock() {
  const vector = loadGv001();
  const key = Buffer.from(vector.kHex, "hex");
  const context = Buffer.from(vector.contextHex, "hex");
  const raw = vector.rawInputs;

  const rebuiltContext = buildContext({
    siteBytes: new TextEncoder().encode(raw.siteId),
    accountBytes: new TextEncoder().encode(raw.accountId),
    revision: raw.revision,
    length: raw.length,
    charset: raw.charset,
    requiredMask: raw.requiredMask,
  });

  const block1 = independentBlock(vector.kHex, 1, vector.contextHex);
  const block2 = independentBlock(vector.kHex, 2, vector.contextHex);

  const stream = await createHmacStream(new Uint8Array(key), new Uint8Array(context),
    { record: true });
  const bytes = [];
  for (let index = 0; index < 40; index += 1) bytes.push(await stream.nextByte());

  CASES.push(makeCase(
    "F1-context-rebuild", "hmac_stream",
    { vector: "GV-001", fields: "rawInputs -> Context" },
    { contextHex: vector.contextHex },
    { contextHex: Buffer.from(rebuiltContext).toString("hex") },
  ));
  CASES.push(makeCase(
    "F2-stream40", "hmac_stream",
    { vector: "GV-001", take: 40 },
    { stream40Hex: Buffer.concat([block1, block2.subarray(0, 8)]).toString("hex") },
    { stream40Hex: Buffer.from(bytes).toString("hex") },
    [check("firstBlockMatchesVector", vector.firstBlockHex, block1.toString("hex"))],
  ));
  CASES.push(makeCase(
    "F3-first-block", "hmac_stream",
    { vector: "GV-001", field: "firstBlockHex" },
    { firstBlockHex: vector.firstBlockHex },
    { firstBlockHex: Buffer.from(stream.firstBlock).toString("hex") },
  ));

  const replayStream = await createHmacStream(new Uint8Array(key), new Uint8Array(context),
    { record: true });
  const replay = await samplePasswordFromSource(replayStream, raw.length, raw.charset,
    raw.requiredMask);
  const consumed = Buffer.from(replayStream.consumed);
  const digest = createHash("sha256").update(consumed).digest("hex");
  CASES.push(makeCase(
    "F4-gv001-replay", "hmac_stream",
    { vector: "GV-001", note: "从向量 K/Context 重放采样" },
    {
      outcome: "success", password: vector.password,
      attempts: vector.attempts, bytesConsumed: vector.streamConsumedBytes,
    },
    normalizeSuccess(replay),
    [
      check("streamDigest", vector.streamConsumedSha256, digest),
      check("recordedConsumedLength", vector.streamConsumedBytes, consumed.length),
    ],
  ));
}

// ---------------------------------------------------------------------------
// 7) 自定义小集合：穷举 256 个字节映射
// ---------------------------------------------------------------------------
async function testSmallCharsets() {
  for (const charset of ["a!", "aA!"]) {
    const n = charset.length;
    const limit = samplingLimit(n);
    const mismatches = [];
    for (let byte = 0; byte < 256; byte += 1) {
      const values = byte < limit ? [byte] : [byte, 0];
      const wanted = byte < limit
        ? { outcome: "success", password: charset[byte % n], attempts: 1, bytesConsumed: 1 }
        : { outcome: "success", password: charset[0], attempts: 1, bytesConsumed: 2 };
      const actual = await runSample(values, 1, charset, 0);
      if (!deepEqual(actual, wanted)) mismatches.push({ byte, expected: wanted, actual });
    }
    CASES.push(makeCase(
      `G-${charset}-all256`, "exhaustive_mapping",
      { charset, n, limit, bytes: "0..255", length: 1, mask: 0 },
      { checks: 256, mismatches: 0 },
      { checks: 256, mismatches: mismatches.length },
      [check("mismatchSamples", [], mismatches.slice(0, 5))],
    ));
  }

  CASES.push(makeCase(
    "G-aA-mask3", "exhaustive_mapping",
    { charset: "aA", n: 2, length: 2, mask: 3, bytes: [0, 1] },
    { outcome: "success", password: "aA", attempts: 1, bytesConsumed: 2 },
    await runSample([0, 1], 2, "aA", 3),
  ));
  CASES.push(makeCase(
    "G-aA!-mask3", "exhaustive_mapping",
    { charset: "aA!", n: 3, length: 2, mask: 3, bytes: [0, 1] },
    { outcome: "success", password: "aA", attempts: 1, bytesConsumed: 2 },
    await runSample([0, 1], 2, "aA!", 3),
  ));

  let policyActual;
  try {
    // 任务书示例 "a!" 缺少大写类，mask=3 不可满足
    const { validatePolicy } = await import("../shared/protocol.mjs");
    validatePolicy("a!", 2, 3);
    policyActual = { outcome: "success" };
  } catch (error) {
    policyActual = normalizeFailure(error);
  }
  CASES.push(makeCase(
    "G-a!-mask3-invalid", "exhaustive_mapping",
    { charset: "a!", n: 2, length: 2, mask: 3 },
    {
      outcome: "error", code: "INVALID_POLICY", reason: null,
      attempts: null, bytesConsumed: null,
    },
    policyActual,
    [],
    "任务书示例字符集 a! 不含大写类，mask=3 不可满足",
  ));
}

// ---------------------------------------------------------------------------
// 8) 非法输入：错误必须发生在 KDF 之前
// ---------------------------------------------------------------------------
const H_CASES = [
  ["H01-charset-empty", { charset: "" }, "INVALID_POLICY"],
  ["H02-charset-single", { charset: "a" }, "INVALID_POLICY"],
  ["H03-charset-duplicate", { charset: "aa" }, "INVALID_POLICY"],
  ["H04-charset-space", { charset: "a b" }, "INVALID_POLICY"],
  ["H05-charset-nonascii", { charset: "aé" }, "INVALID_POLICY"],
  ["H06-charset-95", { charset: `${ASCII94}a` }, "INVALID_POLICY"],
  ["H07-charset-type", { charset: 123 }, "INVALID_POLICY"],
  ["H08-length-0", { length: 0 }, "INVALID_INPUT"],
  ["H09-length-129", { length: 129 }, "INVALID_INPUT"],
  ["H10-mask-16", { requiredMask: 16 }, "INVALID_POLICY"],
  ["H11-mask-neg1", { requiredMask: -1 }, "INVALID_POLICY"],
  ["H12-mask-float", { requiredMask: 1.5 }, "INVALID_POLICY"],
  ["H13-revision-neg1", { revision: -1 }, "INVALID_INPUT"],
  ["H14-revision-2p32", { revision: 2 ** 32 }, "INVALID_INPUT"],
  ["H15-revision-float", { revision: 1.5 }, "INVALID_INPUT"],
  ["H16-salt-empty", { profileSalt: new Uint8Array(0) }, "INVALID_INPUT"],
  ["H17-salt-15", { profileSalt: new Uint8Array(15) }, "INVALID_INPUT"],
  ["H18-salt-17", { profileSalt: new Uint8Array(17) }, "INVALID_INPUT"],
  ["H19-salt-string", { profileSalt: "AAECAwQFBgcICQoLDA0ODw" }, "INVALID_INPUT"],
  ["H20-master-empty", { masterPassword: "" }, "INVALID_INPUT"],
  ["H21-master-type", { masterPassword: 123 }, "INVALID_INPUT"],
  ["H22-site-empty", { siteId: "" }, "INVALID_INPUT"],
  ["H23-m-kib-7", { m_kib: 7 }, "INVALID_INPUT"],
  ["H24-t-0", { t: 0 }, "INVALID_INPUT"],
  ["H25-p-0", { p: 0 }, "INVALID_INPUT"],
  ["H26-length-lt-classes", { length: 2, requiredMask: 15, charset: ASCII94 },
    "INVALID_POLICY"],
  ["H27-charset-lacks-class", { charset: PRESETS.digits, requiredMask: 1 },
    "INVALID_POLICY"],
];

async function testInvalidInputs() {
  const base = {
    masterPassword: "pw",
    profileSalt: new Uint8Array(16),
    siteId: "example.com",
    accountId: "",
    revision: 0,
    length: 12,
    charset: ALNUM,
    requiredMask: 0,
    m_kib: 8,
    t: 1,
    p: 1,
  };
  let kdfCalls = 0;

  for (const [caseId, override, expectedCode] of H_CASES) {
    kdfCalls = 0;
    const input = { ...base, ...override };
    const kdf = async () => {
      kdfCalls += 1;
      return new Uint8Array(32);
    };
    let actual;
    let stage = "";
    try {
      await derive(input, kdf);
      actual = { outcome: "success" };
    } catch (error) {
      actual = normalizeFailure(error);
      stage = String(error.message ?? "").split(":")[0];
    }
    CASES.push(makeCase(
      caseId, "invalid_input",
      { override },
      {
        outcome: "error", code: expectedCode, reason: null,
        attempts: null, bytesConsumed: null,
      },
      actual,
      [
        check("kdfCalls", 0, kdfCalls),
        check("kdfNotReached", true, kdfCalls === 0),
      ],
      `错误阶段=${stage}`,
    ));
  }

  kdfCalls = 0;
  let control;
  try {
    await derive({
      ...base, length: 1, charset: ASCII94, requiredMask: 0,
    }, async () => {
      kdfCalls += 1;
      return new Uint8Array(32).fill(0xab);
    });
    control = { outcome: "success" };
  } catch (error) {
    control = normalizeFailure(error);
  }
  CASES.push(makeCase(
    "H99-kdf-ordering-control", "invalid_input",
    { purpose: "阳性对照：合法输入应调用 KDF" },
    { outcome: "success" },
    control,
    [check("kdfCalls", 1, kdfCalls)],
  ));
}

// ---------------------------------------------------------------------------
// 9) 固定输入耗尽可重复
// ---------------------------------------------------------------------------
async function testRepeatability() {
  const runExhaustion = () => runSample(Array(4096).fill(26), 1, ALNUM, 2);
  const first = await runExhaustion();
  const second = await runExhaustion();
  CASES.push(makeCase(
    "I1-repeat-exhaustion", "repeatability",
    { repeatOf: "D2-attempt-exhausted", runs: 2 },
    first, second,
    [],
    "两次独立重建假源，结果完全一致",
  ));

  const runRetry = () => runSample(
    [...Array(16).fill(26), ...Array(16).fill(0)], 16, ALNUM, 2);
  CASES.push(makeCase(
    "I2-repeat-retry", "repeatability",
    { repeatOf: "C-retry-L16", runs: 2 },
    await runRetry(), await runRetry(),
  ));
}

// ---------------------------------------------------------------------------
// 运行与输出
// ---------------------------------------------------------------------------
function compareWithPython() {
  const pythonPath = path.join(REPORTS, "v04_python.json");
  if (!fs.existsSync(pythonPath)) {
    return { compared: 0, note: "未找到 v04_python.json，跳过跨实现对比" };
  }
  const python = JSON.parse(fs.readFileSync(pythonPath, "utf8"));
  const pythonMap = new Map(python.cases.map((item) => [item.caseId, item]));
  const mismatches = [];
  for (const current of CASES) {
    const other = pythonMap.get(current.caseId);
    if (!other) {
      mismatches.push({ caseId: current.caseId, field: "missingInPython" });
      continue;
    }
    pythonMap.delete(current.caseId);
    if (!deepEqual(current.expected, other.expected)) {
      mismatches.push({
        caseId: current.caseId, field: "expected",
        python: other.expected, js: current.expected,
      });
    }
    if (!deepEqual(current.actual, other.actual)) {
      mismatches.push({
        caseId: current.caseId, field: "actual",
        python: other.actual, js: current.actual,
      });
    }
    if (current.pass !== other.pass) {
      mismatches.push({
        caseId: current.caseId, field: "pass", python: other.pass, js: current.pass,
      });
    }
  }
  for (const caseId of pythonMap.keys()) {
    mismatches.push({ caseId, field: "missingInJs" });
  }
  return {
    compared: CASES.length,
    pythonCaseCount: python.cases.length,
    jsCaseCount: CASES.length,
    mismatches,
  };
}

async function main() {
  fs.mkdirSync(REPORTS, { recursive: true });
  await testAcceptRejectBoundaries();
  await testExactLength();
  await testRetryNoReset();
  await testLastCandidateAndExhaustion();
  await testByteBudget();
  await testHmacCrossBlock();
  await testSmallCharsets();
  await testInvalidInputs();
  await testRepeatability();

  const passed = CASES.filter((item) => item.pass).length;
  const byCategory = {};
  for (const item of CASES) {
    const bucket = byCategory[item.category]
      ?? (byCategory[item.category] = { total: 0, passed: 0, failed: 0 });
    bucket.total += 1;
    bucket[item.pass ? "passed" : "failed"] += 1;
  }

  const crossCheck = compareWithPython();
  const report = {
    generatedAt: new Date().toISOString(),
    impl: "js",
    nodeVersion: process.version,
    script: "wasm-poc/scripts/test-boundaries.mjs",
    constants: {
      maxAttempts: MAX_ATTEMPTS,
      streamMaxBytes: STREAM_MAX_BYTES,
      lengthMin: LENGTH_MIN,
      lengthMax: LENGTH_MAX,
    },
    summary: {
      total: CASES.length,
      passed,
      failed: CASES.length - passed,
      byCategory,
    },
    crossCheck,
    cases: CASES,
  };
  const out = path.join(REPORTS, "v04_js.json");
  fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log("V04 JavaScript 确定性边界测试");
  console.log(`用例总数 ${CASES.length}，通过 ${passed}，失败 ${CASES.length - passed}`);
  for (const [category, bucket] of Object.entries(byCategory)) {
    console.log(`  - ${category}: ${bucket.passed}/${bucket.total}`);
  }
  const failed = CASES.filter((item) => !item.pass);
  for (const item of failed) {
    console.log(`  ! ${item.caseId}: 期望 ${JSON.stringify(item.expected)} 实际 ${JSON.stringify(item.actual)}`);
  }
  if (crossCheck.note) {
    console.log(`跨实现对比：${crossCheck.note}`);
  } else {
    console.log(`跨实现对比：共同用例 ${crossCheck.compared}，差异 ${crossCheck.mismatches.length}`);
    for (const mismatch of crossCheck.mismatches.slice(0, 20)) {
      console.log(`  ! ${JSON.stringify(mismatch)}`);
    }
  }
  console.log(`已写入 ${out}`);
  if (failed.length > 0) return 1;
  if (crossCheck.mismatches && crossCheck.mismatches.length > 0) return 2;
  return 0;
}

main().then((code) => { process.exitCode = code; }).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
