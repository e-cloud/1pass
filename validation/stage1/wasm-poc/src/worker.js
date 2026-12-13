/**
 * V01 PoC 的 Dedicated Worker。
 *
 * 职责边界（与设计文档 V01 对齐）：
 * 1. 所有 Argon2id / HMAC / 采样全部在此 Worker 内执行，主线程不参与派生；
 * 2. WASM 仅从同源静态资源加载（vite ?url 产物），不使用 CDN、不使用 eval/动态代码；
 * 3. 记录“模块加载 / WASM 取回与编译实例化 / 首次派生”的分阶段耗时，供 V02 冷启动口径使用。
 */
import argon2idSetup from "argon2id/lib/setup.js";
import simdWasmUrl from "argon2id/dist/simd.wasm?url";
import noSimdWasmUrl from "argon2id/dist/no-simd.wasm?url";
import { argon2id as hashWasmArgon2id } from "hash-wasm";
import { derive, PRESETS, toHex } from "../shared/protocol.mjs";

const WORKER_T0 = performance.now();
// T04：URL 查询参数 `?nosimd=1` 强制回退到 no-simd.wasm（用于验证真实回退路径与等价性）。
// 浏览器里由主线程用 Worker 名称透传；Node 测试环境没有名称，读环境变量。
const FORCE_NO_SIMD = String(self.name ?? "").includes("nosimd");

const cache = {
  "argon2id-lib": { kdf: null, setupMs: null, simdUsed: null },
  "hash-wasm": { kdf: null, setupMs: null, simdUsed: null },
};

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (typeof value === "string") return new TextEncoder().encode(value);
  throw new Error("期望 Uint8Array");
}

async function getArgon2idLib() {
  const slot = cache["argon2id-lib"];
  if (slot.kdf) return slot;
  const t0 = performance.now();
  let simdUsed = null;
  // setupWasm 先尝试 SIMD 实例化，失败时回退 no-simd；用成功的分支判定真实运行路径。
  const setup = await argon2idSetup(
    async (io) => {
      // T04：`?nosimd=1` 强制让 SIMD 加载器失败，走真实回退路径（no-simd.wasm）。
      if (FORCE_NO_SIMD) throw new Error("SIMD disabled by ?nosimd=1");
      const buf = await fetch(simdWasmUrl, { cache: "no-store" }).then((r) => {
        if (!r.ok) throw new Error(`simd.wasm HTTP ${r.status}`);
        return r.arrayBuffer();
      });
      try {
        const result = await WebAssembly.instantiate(buf, io);
        simdUsed = true;
        return result;
      } catch (err) {
        simdUsed = null;
        throw err;
      }
    },
    async (io) => {
      const buf = await fetch(noSimdWasmUrl, { cache: "no-store" }).then((r) => {
        if (!r.ok) throw new Error(`no-simd.wasm HTTP ${r.status}`);
        return r.arrayBuffer();
      });
      const result = await WebAssembly.instantiate(buf, io);
      simdUsed = false;
      return result;
    },
  );
  slot.kdf = async ({ password, salt, m_kib, t, p, hashLen }) =>
    // setupWasm 返回的是 computeHash 闭包（不是 {run} 对象）；参数名为
    // parallelism/passes/memorySize(KiB)/tagLength，version 由库内固定为 0x13。
    setup({
      password: toBytes(password),
      salt: toBytes(salt),
      parallelism: p,
      passes: t,
      memorySize: m_kib,
      tagLength: hashLen,
    });
  slot.setupMs = performance.now() - t0;
  slot.simdUsed = simdUsed;
  return slot;
}

async function getHashWasm() {
  const slot = cache["hash-wasm"];
  if (slot.kdf) return slot;
  const t0 = performance.now();
  slot.kdf = async ({ password, salt, m_kib, t, p, hashLen }) =>
    hashWasmArgon2id({
      password: toBytes(password),
      salt: toBytes(salt),
      parallelism: p,
      iterations: t,
      memorySize: m_kib,
      hashLength: hashLen,
      outputType: "binary",
    });
  // hash-wasm 内部按需初始化 wasm，无法把“编译”与“首次派生”分开；首次调用的耗时归入 firstCall。
  slot.setupMs = performance.now() - t0;
  slot.simdUsed = null;
  return slot;
}

async function getKdf(backend) {
  if (backend === "argon2id-lib") return getArgon2idLib();
  if (backend === "hash-wasm") return getHashWasm();
  throw new Error(`未知后端 ${backend}`);
}

function vectorInput(vector) {
  const raw = vector.rawInputs;
  return {
    // 向量文件同时保留了原始字符串与 NFC 后的 UTF-8 字节；这里传入原始字符串，
    // 由协议实现自己完成 NFC 归一化，再用输出字节与向量中的 masterPasswordUtf8Hex 比对。
    masterPassword: raw.masterPassword,
    profileSalt: hexToBytes(raw.profileSaltHex),
    siteId: raw.siteId,
    accountId: raw.accountId,
    revision: raw.revision,
    length: raw.length,
    charset: raw.charset,
    requiredMask: raw.requiredMask,
    m_kib: vector.params.m_kib,
    t: vector.params.t,
    p: vector.params.p,
  };
}

function hexToBytes(hex) {
  if (hex.length % 2 !== 0) throw new Error("奇数长度 hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function runVectors({ vectors, backends }) {
  const results = [];
  for (const backend of backends) {
    const { kdf } = await getKdf(backend);
    for (const vector of vectors) {
      const t0 = performance.now();
      const out = await derive(vectorInput(vector), kdf, { record: true });
      const ms = performance.now() - t0;
      const mismatches = [];
      const check = (name, actual, expected) => {
        if (actual !== expected) mismatches.push({ field: name, actual, expected });
      };
      check("password", out.password, vector.password);
      check("attempts", out.attempts, vector.attempts);
      check("bytesConsumed", out.bytesConsumed, vector.streamConsumedBytes);
      check("label", toHex(out.label), vector.labelHex);
      check("context", toHex(out.context), vector.contextHex);
      check("firstBlock", toHex(out.firstBlock), vector.firstBlockHex);
      check("streamDigest", out.streamDigestHex, vector.streamConsumedSha256);
      if (vector.kRecordedForTestOnly) check("k", toHex(out.k), vector.kHex);
      check("masterPasswordUtf8", toHex(out.masterPasswordUtf8), vector.masterPasswordUtf8Hex);
      results.push({ backend, vectorId: vector.vectorId, ms, password: out.password, mismatches });
    }
  }
  return { results };
}

function benchInput(params) {
  return {
    masterPassword: "PoC-bench-master-🔒",
    profileSalt: Uint8Array.from({ length: 16 }, (_, i) => i),
    siteId: "example.com",
    accountId: "",
    revision: 0,
    length: 16,
    charset: PRESETS.common72,
    requiredMask: 15,
    m_kib: params.m_kib,
    t: params.t,
    p: params.p,
  };
}

async function bench({ backend, params, rounds, skipWarmup, cold }) {
  const { kdf, setupMs, simdUsed } = await getKdf(backend);
  const input = benchInput(params);
  const out = {
    backend,
    params,
    rounds,
    simdUsed,
    setupMs,
    cold: cold === true,
    skipWarmup: skipWarmup === true,
    warmupMs: null,
    deriveMs: [],
    kdfMs: [],
    lastPassword: null,
  };
  if (!out.skipWarmup) {
    const t0 = performance.now();
    await derive(input, kdf);
    out.warmupMs = performance.now() - t0;
  }
  // 修正 Stage 1 的计时缺陷：
  // 1) 原实现先连续测 20 轮 derive，再连续测 20 轮 kdf，后一段受热漂移/GC 影响，
  //    导致部分配置出现 kdf p50 > derive p50（derive 本应包含 kdf）。
  // 2) 原实现把 masterPassword 字符串直接传给 kdf，而 derive 传的是 NFC 后的 UTF-8 字节；
  //    计时对照应使用同一份字节。
  // 现在按轮交替测量（偶数轮先 kdf、奇数轮先 derive），并把偏差摊平。
  const encoder = new TextEncoder();
  const masterBytes = encoder.encode(input.masterPassword.normalize("NFC"));
  for (let i = 0; i < rounds; i += 1) {
    if (i % 2 === 0) {
      let t0 = performance.now();
      await kdf({ password: masterBytes, salt: input.profileSalt, ...params, hashLen: 32 });
      out.kdfMs.push(performance.now() - t0);
      t0 = performance.now();
      const result = await derive(input, kdf);
      out.deriveMs.push(performance.now() - t0);
      out.lastPassword = result.password;
    } else {
      let t0 = performance.now();
      const result = await derive(input, kdf);
      out.deriveMs.push(performance.now() - t0);
      out.lastPassword = result.password;
      t0 = performance.now();
      await kdf({ password: masterBytes, salt: input.profileSalt, ...params, hashLen: 32 });
      out.kdfMs.push(performance.now() - t0);
    }
  }
  return out;
}

async function memory() {
  const result = {
    crossOriginIsolated: self.crossOriginIsolated,
    userAgentSpecificMemory: null,
    userAgentSpecificMemoryError: null,
    jsHeap: null,
  };
  if (typeof performance.measureUserAgentSpecificMemory === "function") {
    try {
      result.userAgentSpecificMemory = await performance.measureUserAgentSpecificMemory();
    } catch (err) {
      result.userAgentSpecificMemoryError = `${err.name}: ${err.message}`;
    }
  }
  if (performance.memory) {
    result.jsHeap = {
      usedJSHeapSize: performance.memory.usedJSHeapSize,
      totalJSHeapSize: performance.memory.totalJSHeapSize,
      jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
    };
  }
  return result;
}

async function deriveOnce({ backend, input }) {
  const slot = backend === "hash-wasm" ? await getHashWasm() : await getArgon2idLib();
  return derive(input, slot.kdf);
}

async function meta() {
  const { setupMs, simdUsed } = await getArgon2idLib();
  return {
    isDedicatedWorker: typeof DedicatedWorkerGlobalScope !== "undefined" && self instanceof DedicatedWorkerGlobalScope,
    crossOriginIsolated: self.crossOriginIsolated,
    hardwareConcurrency: navigator.hardwareConcurrency,
    userAgent: navigator.userAgent,
    simdUsed,
    argon2idWasmSetupMs: setupMs,
    moduleLoadMs: performance.now() - WORKER_T0,
    backends: Object.keys(cache),
    presets: Object.keys(PRESETS),
  };
}

const handlers = {
  meta,
  vectors: runVectors,
  derive: deriveOnce,
  bench,
  memory,
};

self.addEventListener("message", async (event) => {
  const { id, type, payload } = event.data ?? {};
  try {
    const handler = handlers[type];
    if (!handler) throw new Error(`未知消息类型 ${type}`);
    const result = await handler(payload ?? {});
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: { name: err?.name ?? "Error", code: err?.code ?? null, message: err?.message ?? String(err) },
    });
  }
});

self.postMessage({ type: "ready", moduleLoadMs: performance.now() - WORKER_T0 });
