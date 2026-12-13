/**
 * V03：异常路径跨实现比对（Python 生成期望 → JS 参考实现复现）。
 *
 * 比对内容：错误码、错误文本（与 Python 逐字一致）、错误字段；
 * 另断言：所有输入/策略类错误必须在 KDF 之前抛出（KDF 若被调用即判失败）。
 * 输出 reports/_raw/verify_errors.json
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { derive, OnePassError } from "../shared/protocol.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STAGE1 = path.resolve(__dirname, "..", "..");
const VECTORS = path.join(STAGE1, "reference", "vectors", "error_vectors.json");
const OUT = path.join(STAGE1, "reports", "_raw", "verify_errors.json");

const document = JSON.parse(fs.readFileSync(VECTORS, "utf8"));

function fieldOf(message) {
  const idx = message.indexOf(":");
  if (idx <= 0) return null;
  const head = message.slice(0, idx);
  return /\s/.test(head) ? null : head;
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const rows = [];
for (const entry of document.cases) {
  const raw = entry.input;
  const input = {
    masterPassword: raw.masterPassword,
    profileSalt: hexToBytes(raw.profileSaltHex),
    siteId: raw.siteId,
    accountId: raw.accountId,
    revision: raw.revision,
    length: raw.length,
    charset: raw.charset,
    requiredMask: raw.requiredMask,
    m_kib: raw.m_kib,
    t: raw.t,
    p: raw.p,
  };
  let kdfCalled = false;
  const stubKdf = async () => {
    kdfCalled = true;
    return new Uint8Array(32);
  };
  let caught = null;
  try {
    await derive(input, stubKdf);
  } catch (err) {
    caught = err;
  }
  const problems = [];
  if (kdfCalled) problems.push("KDF 被提前调用");
  if (!caught) {
    problems.push("未抛出错误");
  } else {
    if (!(caught instanceof OnePassError)) problems.push(`错误类型不是 OnePassError: ${caught?.name}`);
    if (caught.code !== entry.expected.code) problems.push(`code ${caught.code} != ${entry.expected.code}`);
    if (caught.message !== entry.expected.message) {
      problems.push(`message ${JSON.stringify(caught.message)} != ${JSON.stringify(entry.expected.message)}`);
    }
    if (entry.expected.field !== null && fieldOf(caught.message ?? "") !== entry.expected.field) {
      problems.push(`field ${JSON.stringify(fieldOf(caught.message ?? ""))} != ${JSON.stringify(entry.expected.field)}`);
    }
  }
  rows.push({
    id: entry.id,
    description: entry.description,
    status: problems.length === 0 ? "PASS" : "FAIL",
    code: caught?.code ?? null,
    message: caught?.message ?? null,
    field: caught ? fieldOf(caught.message ?? "") : null,
    kdfCalled,
    problems,
  });
  console.log(`[${rows.at(-1).status}] ${entry.id} ${caught?.code ?? "-"} ${caught?.message ?? "-"}`);
}

// JS 侧独有：KDF 契约失败（返回长度不是 32 字节）
const kdfShort = {
  id: "EV-JS-001",
  description: "KDF 返回 16 字节而非 32 字节",
  input: {
    masterPassword: "test-only-master-🔒",
    profileSalt: Uint8Array.from({ length: 16 }, (_, i) => i),
    siteId: "example.com",
    accountId: "",
    revision: 0,
    length: 16,
    charset: document.cases[0].input.charset,
    requiredMask: 15,
    m_kib: 1024,
    t: 1,
    p: 1,
  },
};
let shortError = null;
try {
  await derive(kdfShort.input, async () => new Uint8Array(16));
} catch (err) {
  shortError = err;
}
const shortOk = shortError instanceof OnePassError && shortError.code === "KDF_FAILED";
rows.push({
  id: kdfShort.id,
  description: kdfShort.description,
  status: shortOk ? "PASS" : "FAIL",
  code: shortError?.code ?? null,
  message: shortError?.message ?? null,
  field: shortError ? fieldOf(shortError.message ?? "") : null,
  kdfCalled: true,
  problems: shortOk ? [] : [`KDF_FAILED 未按预期抛出: ${shortError?.name}: ${shortError?.message}`],
});
console.log(`[${shortOk ? "PASS" : "FAIL"}] ${kdfShort.id} ${shortError?.code} ${shortError?.message}`);

const failures = rows.filter((r) => r.status !== "PASS");
const summary = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  vectorsFile: VECTORS,
  note: "期望值由 reference/gen_error_vectors.py 从 Python 参考实现自校验后生成；KDF 若被提前调用即失败。",
  caseCount: rows.length,
  failures: failures.length,
  failureDetails: failures,
  status: failures.length === 0 ? "PASS" : "FAIL",
  rows,
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
console.log(`\n共 ${rows.length} 条异常用例，失败 ${failures.length}；输出 ${OUT}`);
process.exit(failures.length === 0 ? 0 : 1);
