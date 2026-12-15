/**
 * 黄金向量交叉验证（Stage 3 §五 E）。
 *
 * 用 Node + hash-wasm（仅测试参考实现）跑 25 条黄金向量：
 *   1) 全量 25 条按向量自带参数（含候选 A/C/D 与 CI 参数）验证参数化协议 API 的通用性；
 *   2) 其中「候选 B」向量走产品固定参数路径（fixedKdf()）再跑一遍，证明产品路径输出不变。
 *
 * 输出：控制台摘要 + 原始 JSON（默认 reports/Stage3_验证/_raw/v1/verify-vectors.json）。
 * 用法：node scripts/verify-vectors.mjs [--json <path>] [--only GV-001,GV-017]
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { argon2id } from "hash-wasm";
import { derive } from "../src/crypto/protocol.mjs";
import { KDF_FIXED, fixedKdf, kdfSummary } from "../src/crypto/kdf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V1 = path.resolve(HERE, "..");
const ROOT = path.resolve(V1, "..");
const VECTOR_FILE = path.join(ROOT, "validation/stage1/reference/vectors/golden_vectors.json");
/** 冻结证据：向量文件的 SHA-256（按 LF 规范化内容）必须与 PROTOCOL.md §13.2 登记一致（防止向量被静默替换）。 */
const EXPECTED_VECTOR_SHA256 = "f299af8dfb450ab49c0b4b3f5a576e1c5feadc4d8bc612d39f40704c22911a78";

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const OUT_FILE = path.resolve(ROOT, argValue("--json", "reports/Stage3_验证/_raw/v1/verify-vectors.json"));
const ONLY = argValue("--only", "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);

/** 仅测试使用：hash-wasm 作为参考 Argon2id 实现（生产构建不含它）。 */
async function testKdf({ password, salt, m_kib, t, p, hashLen }) {
  return argon2id({
    password,
    salt,
    iterations: t,
    memorySize: m_kib,
    parallelism: p,
    hashLength: hashLen,
    outputType: "binary",
  });
}

function hex(bytes) {
  return Buffer.from(bytes).toString("hex");
}

function sameHex(actual, expected) {
  return typeof actual === "string" && actual === expected;
}

/** 单条向量按给定参数跑一次并逐字段比对。 */
async function runVector(vector, params) {
  const raw = vector.rawInputs;
  const started = performance.now();
  const result = await derive(
    {
      masterPassword: raw.masterPassword,
      profileSalt: Buffer.from(raw.profileSaltBase64url, "base64url"),
      siteId: raw.siteId,
      accountId: raw.accountId,
      revision: raw.revision,
      length: raw.length,
      charset: raw.charset,
      requiredMask: raw.requiredMask,
      m_kib: params.m_kib,
      t: params.t,
      p: params.p,
    },
    testKdf,
    { record: true },
  );
  const elapsedMs = Math.round(performance.now() - started);

  const comparisons = {
    password: result.password === vector.password,
    attempts: result.attempts === vector.attempts,
    bytesConsumed: result.bytesConsumed === vector.streamConsumedBytes,
    contextHex: sameHex(hex(result.context), vector.contextHex),
    firstBlockHex: sameHex(hex(result.firstBlock), vector.firstBlockHex),
    kHex: sameHex(hex(result.k), vector.kHex),
    labelHex: sameHex(hex(result.label), vector.labelHex),
    masterPasswordUtf8Hex: sameHex(hex(result.masterPasswordUtf8), vector.masterPasswordUtf8Hex),
    streamConsumedSha256: result.streamDigestHex === vector.streamConsumedSha256,
  };
  const mismatches = Object.entries(comparisons)
    .filter(([, ok]) => !ok)
    .map(([field]) => field);

  return {
    vectorId: vector.vectorId,
    description: vector.description,
    params: { m_kib: params.m_kib, t: params.t, p: params.p },
    password: result.password,
    expectedPassword: vector.password,
    attempts: result.attempts,
    bytesConsumed: result.bytesConsumed,
    elapsedMs,
    passed: mismatches.length === 0,
    mismatches,
  };
}

function isCandidateB(params) {
  return (
    params.m_kib === KDF_FIXED.m_kib &&
    params.t === KDF_FIXED.t &&
    params.p === KDF_FIXED.p &&
    params.hash_len === KDF_FIXED.hash_len
  );
}

const vectorBytes = await readFile(VECTOR_FILE);
// 按 LF 规范化后计算哈希：仓库 blob/CI 为 LF，Windows 工作区可能出现 CRLF。
const vectorSha256 = createHash("sha256").update(vectorBytes.toString("utf8").replace(/\r\n/g, "\n")).digest("hex");
if (vectorSha256 !== EXPECTED_VECTOR_SHA256) {
  throw new Error(
    `向量文件 SHA-256 不一致：期望 ${EXPECTED_VECTOR_SHA256}，实际 ${vectorSha256}。` +
      "如确属有意更新向量，请同步更新 PROTOCOL.md §13.2 与本脚本常量后重跑全量回归。",
  );
}
const raw = JSON.parse(vectorBytes.toString("utf8"));
const vectors = raw.vectors.filter((vector) => ONLY.length === 0 || ONLY.includes(vector.vectorId));

const rows = [];
for (const vector of vectors) {
  const params = vector.params;
  const row = await runVector(vector, params);
  row.mode = "vector-params";
  if (isCandidateB(params)) {
    const product = await runVector(vector, { ...fixedKdf() });
    row.productPath = {
      params: { m_kib: product.params.m_kib, t: product.params.t, p: product.params.p },
      passed: product.passed,
      mismatches: product.mismatches,
      password: product.password,
    };
    row.passed = row.passed && product.passed;
  }
  rows.push(row);
  const mark = row.passed ? "PASS" : "FAIL";
  const extra = row.productPath ? ` productB=${row.productPath.passed ? "PASS" : "FAIL"}` : "";
  console.log(
    `${mark} ${row.vectorId} (${params.m_kib}KiB/t=${params.t}/p=${params.p}) ${row.elapsedMs}ms${extra}` +
      (row.mismatches.length ? ` mismatches=${row.mismatches.join(",")}` : ""),
  );
}

const bRows = rows.filter((row) => row.productPath);
const summary = {
  generatedAt: new Date().toISOString(),
  vectorFile: path.relative(ROOT, VECTOR_FILE).replaceAll("\\", "/"),
  vectorFileSha256: vectorSha256,
  vectorFileStatus: raw.status,
  vectorFileProtocol: raw.protocol,
  productKdf: kdfSummary(),
  total: rows.length,
  passed: rows.filter((row) => row.passed).length,
  failed: rows.filter((row) => !row.passed).map((row) => row.vectorId),
  candidateBVectors: bRows.length,
  candidateBProductPassed: bRows.filter((row) => row.productPath.passed).length,
  kdfImplementation: "hash-wasm 4.13.0 (devDependency, test reference only)",
  rows,
};

await mkdir(path.dirname(OUT_FILE), { recursive: true });
await writeFile(OUT_FILE, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

console.log("");
console.log(`向量文件：${summary.vectorFile}（${raw.status}）`);
console.log(`产品固定参数：${summary.productKdf}`);
console.log(`向量总数 ${summary.total}，通过 ${summary.passed}；候选 B 向量 ${summary.candidateBVectors}，产品路径通过 ${summary.candidateBProductPassed}`);
console.log(`报告：${path.relative(ROOT, OUT_FILE).replaceAll("\\", "/")}`);
if (summary.failed.length > 0) {
  console.error(`失败向量：${summary.failed.join(", ")}`);
  process.exit(1);
}
