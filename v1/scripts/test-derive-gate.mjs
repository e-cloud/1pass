/**
 * 派生代际门 + 固定 KDF 参数层单元测试（Stage 3 §三-B/§三-D）。
 *
 * 这两个模块都是纯 JS / 纯函数，可直接在 Node 中运行，不需要浏览器与 Worker。
 * 用法：node scripts/test-derive-gate.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createDeriveGate } from "../src/lib/derive-gate.mjs";
import { KDF_FIXED, KDF_LABEL, assertFixedKdf, fixedKdf, isFixedKdf, kdfSummary } from "../src/crypto/kdf.mjs";

test("代际门：begin() 递增代际与请求号，令牌有效", () => {
  const gate = createDeriveGate();
  const first = gate.begin();
  assert.equal(first.generation, 1);
  assert.equal(first.requestId, 1);
  assert.equal(gate.isCurrent(first), true);

  const second = gate.begin();
  assert.equal(second.generation, 2);
  assert.equal(second.requestId, 2);
  assert.equal(gate.isCurrent(second), true);
  assert.equal(gate.isCurrent(first), false, "上一轮令牌必须立即失效");
});

test("代际门：cancel() 使在途结果全部作废", () => {
  const gate = createDeriveGate();
  const token = gate.begin();
  const generation = gate.cancel();
  assert.equal(generation, 2);
  assert.equal(gate.isCurrent(token), false);
  assert.deepEqual(gate.snapshot(), { generation: 2, requestId: 1, active: null });
});

test("代际门：取消后新请求不复用旧令牌", () => {
  const gate = createDeriveGate();
  const stale = gate.begin();
  gate.cancel();
  const fresh = gate.begin();
  assert.equal(gate.isCurrent(stale), false);
  assert.equal(gate.isCurrent(fresh), true);
  assert.notEqual(fresh.generation, stale.generation);
});

test("代际门：迟到消息（同代际不同请求号 / 结构异常）一律丢弃", () => {
  const gate = createDeriveGate();
  const token = gate.begin();
  assert.equal(gate.isCurrent({ generation: token.generation, requestId: token.requestId + 1 }), false);
  assert.equal(gate.isCurrent({ generation: token.generation + 1, requestId: token.requestId }), false);
  assert.equal(gate.isCurrent({ generation: "1", requestId: 1 }), false);
  assert.equal(gate.isCurrent({}), false);
  assert.equal(gate.isCurrent(null), false);
  assert.equal(gate.isCurrent(undefined), false);
});

test("代际门：isCurrent 只接受当前令牌，重复 begin 后旧令牌永久失效", () => {
  const gate = createDeriveGate();
  const stale = gate.begin();
  gate.begin();
  gate.cancel();
  gate.begin();
  assert.equal(gate.isCurrent(stale), false);
});

test("固定 KDF：常量与展示文案唯一", () => {
  assert.deepEqual({ ...KDF_FIXED }, { m_kib: 65536, t: 3, p: 1, hash_len: 32 });
  assert.equal(Object.isFrozen(KDF_FIXED), true);
  assert.deepEqual(fixedKdf(), { m_kib: 65536, t: 3, p: 1, hashLen: 32 });
  assert.equal(kdfSummary(), "65536/3/1/32");
  assert.match(KDF_LABEL, /64 MiB \/ t=3 \/ p=1 \/ 32 字节/);
});

test("固定 KDF：fixedKdf() 返回副本，修改它不影响常量", () => {
  const copy = fixedKdf();
  copy.m_kib = 8;
  assert.equal(KDF_FIXED.m_kib, 65536);
  assert.equal(fixedKdf().m_kib, 65536);
});

test("固定 KDF：isFixedKdf 接受 hashLen 别名，拒绝任何偏差", () => {
  assert.equal(isFixedKdf({ m_kib: 65536, t: 3, p: 1, hash_len: 32 }), true);
  assert.equal(isFixedKdf({ m_kib: 65536, t: 3, p: 1, hashLen: 32 }), true);
  assert.equal(isFixedKdf({ m_kib: 65536, t: 3, p: 1 }), false);
  assert.equal(isFixedKdf({ m_kib: 131072, t: 3, p: 1, hash_len: 32 }), false);
  assert.equal(isFixedKdf({ m_kib: 65536, t: 4, p: 1, hash_len: 32 }), false);
  assert.equal(isFixedKdf({ m_kib: 65536, t: 3, p: 4, hash_len: 32 }), false);
  assert.equal(isFixedKdf({ m_kib: 65536, t: 3, p: 1, hash_len: 64 }), false);
  assert.equal(isFixedKdf(null), false);
});

test("固定 KDF：assertFixedKdf 允许缺省（按固定参数）", () => {
  assert.deepEqual(assertFixedKdf(undefined, { allowMissing: true }), fixedKdf());
  assert.deepEqual(assertFixedKdf(null, { allowMissing: true }), fixedKdf());
  assert.throws(() => assertFixedKdf(undefined), /缺少 kdf 参数/);
});

test("固定 KDF：非固定参数必须明确拒绝（UNSUPPORTED_PROTOCOL）", () => {
  assert.throws(
    () => assertFixedKdf({ m_kib: 131072, t: 3, p: 1, hash_len: 32 }, { source: "导入文档" }),
    (error) => error.code === "UNSUPPORTED_PROTOCOL" && /导入文档/.test(error.message) && /131072\/3\/1\/32/.test(error.message),
  );
  assert.throws(
    () => assertFixedKdf({ m_kib: 65536, t: 3, p: 4, hashLen: 32 }),
    (error) => error.code === "UNSUPPORTED_PROTOCOL",
  );
});

test("固定 KDF：未知字段 / 非对象必须拒绝（INVALID_METADATA）", () => {
  assert.throws(
    () => assertFixedKdf({ m_kib: 65536, t: 3, p: 1, hash_len: 32, salt: "x" }),
    (error) => error.code === "INVALID_METADATA" && /未知字段/.test(error.message),
  );
  assert.throws(() => assertFixedKdf([65536, 3, 1, 32]), (error) => error.code === "INVALID_METADATA");
  assert.throws(() => assertFixedKdf("65536/3/1/32"), (error) => error.code === "INVALID_METADATA");
});
