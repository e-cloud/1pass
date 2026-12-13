/**
 * V01 PoC 主线程：只负责创建 Worker、传递黄金向量、展示结果。
 * 主线程不执行 Argon2id、不执行 HMAC、不接触主密码派生。
 */
const state = {
  worker: null,
  seq: 0,
  pending: new Map(),
};

const metaEl = document.getElementById("meta");
const statusEl = document.getElementById("status");
const outEl = document.getElementById("out");

function render(meta) {
  const rows = [
    ["Dedicated Worker", meta.isDedicatedWorker ? "是" : "否"],
    ["crossOriginIsolated", String(meta.crossOriginIsolated)],
    ["hardwareConcurrency", String(meta.hardwareConcurrency)],
    ["SIMD 分支", meta.simdUsed === null ? "未初始化" : String(meta.simdUsed)],
    ["User-Agent", meta.userAgent],
  ];
  metaEl.replaceChildren(...rows.flatMap(([k, v]) => {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    return [dt, dd];
  }));
}

function createWorker() {
  // 页面 query 里的 ?nosimd=1 通过 Worker 名称透传（Worker URL 必须是静态字符串，构建工具才能解析）。
  const workerName = window.location.search.includes("nosimd=1") ? "onepass-worker-nosimd" : "onepass-worker";
  const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module", name: workerName });
  worker.addEventListener("message", (event) => {
    const { id, ok, result, error, type } = event.data ?? {};
    if (type === "ready") {
      state.readyResolve?.(event.data);
      return;
    }
    const entry = state.pending.get(id);
    if (!entry) return;
    state.pending.delete(id);
    if (ok) entry.resolve(result);
    else entry.reject(Object.assign(new Error(error?.message ?? "worker error"), error));
  });
  worker.addEventListener("error", (event) => {
    state.readyReject?.(event.error ?? new Error(event.message));
    for (const [, entry] of state.pending) entry.reject(event.error ?? new Error(event.message));
    state.pending.clear();
  });
  return worker;
}

function call(type, payload) {
  const worker = state.worker;
  if (!worker) throw new Error("worker 未启动");
  const id = ++state.seq;
  return new Promise((resolve, reject) => {
    state.pending.set(id, { resolve, reject });
    worker.postMessage({ id, type, payload });
  });
}

async function boot() {
  state.worker = createWorker();
  const ready = await new Promise((resolve, reject) => {
    state.readyResolve = resolve;
    state.readyReject = reject;
    setTimeout(() => reject(new Error("worker 启动超时")), 20000);
  });
  render(await call("meta", {}));
  statusEl.textContent = `Worker 已就绪（模块加载 ${ready.moduleLoadMs.toFixed(1)} ms）`;
  return ready;
}

async function loadVectors() {
  const res = await fetch("/vectors/golden_vectors.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`加载黄金向量失败: HTTP ${res.status}`);
  return res.json();
}

async function runVectors(backend) {
  const golden = await loadVectors();
  outEl.textContent = `正在用 ${backend} 复现 ${golden.vectors.length} 条黄金向量…`;
  const result = await call("vectors", { vectors: golden.vectors, backends: [backend] });
  const rows = result.results.filter((r) => r.backend === backend);
  const failed = rows.reduce((n, r) => n + r.mismatches.length, 0);
  outEl.textContent = rows.map((r) => `${r.mismatches.length === 0 ? "PASS" : "FAIL"} ${r.vectorId} ${r.ms.toFixed(1)}ms password=${r.password}`).join("\n");
  statusEl.textContent = `${backend}: ${rows.length} 条向量，字段不匹配 ${failed} 个`;
  return { rows, failed };
}

async function bench({ backend, params, rounds = 20, skipWarmup = false }) {
  return call("bench", { backend, params, rounds, skipWarmup });
}

async function memory() {
  return call("memory", {});
}

async function coldSample({ backend, params }) {
  // 每次冷启动：新建 worker → 等 ready → 首次派生 → 采样内存 → 终止
  const spawnT0 = performance.now();
  const worker = createWorker();
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("worker 启动超时")), 20000);
    const prev = state.readyResolve;
    state.readyResolve = (payload) => {
      clearTimeout(timer);
      state.readyResolve = prev;
      resolve(payload);
    };
  });
  const spawnMs = performance.now() - spawnT0;
  const id = ++state.seq;
  const benchT0 = performance.now();
  const result = await new Promise((resolve, reject) => {
    state.pending.set(id, { resolve, reject });
    worker.postMessage({ id, type: "bench", payload: { backend, params, rounds: 1, skipWarmup: true, cold: true } });
  });
  const benchMs = performance.now() - benchT0;
  const mem = await new Promise((resolve) => {
    const mid = ++state.seq;
    state.pending.set(mid, { resolve, reject: () => resolve(null) });
    worker.postMessage({ id: mid, type: "memory", payload: {} });
  });
  worker.terminate();
  return { spawnMs, benchMs, moduleLoadMs: ready.moduleLoadMs, ...result, memoryDuring: mem };
}

globalThis.poc = { boot, runVectors, bench, memory, coldSample, meta: () => call("meta", {}) };

/**
 * T04：一次性 Dedicated Worker 生命周期（生产策略的最小演示）。
 * - 成功：返回结果后立即 terminate；
 * - 失败：reject 后立即 terminate；
 * - 取消：调用 cancel() 立即 terminate，并拒绝为 CancelledError。
 * 记录 moduleLoadMs、elapsedMs、terminated，供测试断言。
 */
let oneShotSeq = 0;
function workerScriptName() {
  // 与 createWorker 保持一致：?nosimd=1 通过 Worker 名称透传给子线程。
  return window.location.search.includes("nosimd=1") ? "onepass-worker-nosimd" : "onepass-worker";
}

function oneShot({ backend, input }) {
  oneShotSeq += 1;
  const record = {
    id: oneShotSeq,
    state: "running",
    terminated: false,
    moduleLoadMs: null,
    elapsedMs: null,
  };
  const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module", name: workerScriptName() });
  let settle = () => {};
  const done = new Promise((resolve, reject) => {
    settle = (kind, value) => {
      if (record.state !== "running") return;
      record.state = kind;
      record.terminated = true;
      record.elapsedMs = performance.now() - record.startedAt;
      worker.terminate();
      if (kind === "ok") resolve(value);
      else reject(value);
    };
    worker.addEventListener("message", (event) => {
      const data = event.data ?? {};
      if (data.type === "ready") {
        record.moduleLoadMs = data.moduleLoadMs;
        worker.postMessage({ id: record.id, type: "derive", payload: { backend, input } });
        return;
      }
      if (!data.ok) {
        settle("error", Object.assign(new Error(data.error?.message ?? "derive failed"), data.error));
        return;
      }
      settle("ok", data.result);
    });
    worker.addEventListener("error", (event) => {
      settle("error", event.error ?? new Error(event.message));
    });
  });
  record.startedAt = performance.now();
  const cancel = () => {
    const err = new Error("CancelledError");
    err.name = "CancelledError";
    settle("cancelled", err);
  };
  return { done, record, cancel };
}

globalThis.poc.oneShot = oneShot;
