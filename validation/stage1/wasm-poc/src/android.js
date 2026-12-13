// Android Chrome 手动验证页的交互逻辑。
// 复用 index 页同一个 Worker 协议实现（window.poc 由 /src/main.js 暴露），不新增密码学路径。
// 页面只做“测量 + 展示”，不访问网络、不保存任何输入；所有输入都是公开测试向量。

const $ = (id) => document.getElementById(id);
const statusEl = $("status");
const outEl = $("out");
const envEl = $("env");
const results = {
  schema: "onepass-modern-stage1/android-manual/v1",
  startedAt: new Date().toISOString(),
  env: {},
  cases: {},
  errors: [],
};

let booted = false;
let busy = false;

function envSnapshot() {
  return {
    userAgent: navigator.userAgent,
    language: navigator.language,
    secureContext: window.isSecureContext === true,
    crossOriginIsolated: window.crossOriginIsolated === true,
    hardwareConcurrency: navigator.hardwareConcurrency ?? null,
    deviceMemoryGiB: navigator.deviceMemory ?? null,
    location: location.href,
  };
}

function showEnv() {
  results.env = envSnapshot();
  envEl.textContent = [
    `secureContext=${results.env.secureContext}`,
    `COI=${results.env.crossOriginIsolated}`,
    `cores=${results.env.hardwareConcurrency}`,
    `deviceMemory=${results.env.deviceMemoryGiB}`,
  ].join("  ");
}

function log(line) {
  outEl.textContent = `${new Date().toISOString().slice(11, 19)}  ${line}\n${outEl.textContent}`.slice(0, 12000);
}

function renderResults() {
  $("result").value = JSON.stringify(results, null, 2);
}

async function ensureBoot() {
  if (!window.isSecureContext) {
    throw new Error("当前页面不是安全上下文（需要 HTTPS 或 localhost），crypto.subtle 不可用");
  }
  if (!booted) {
    const ready = await window.poc.boot();
    const meta = await window.poc.meta();
    booted = true;
    results.cases.boot = {
      moduleLoadMs: ready.moduleLoadMs,
      setupMs: meta.argon2idWasmSetupMs,
      simdUsed: meta.simdUsed,
      crossOriginIsolated: meta.crossOriginIsolated,
    };
    log(`Worker 就绪：moduleLoad=${ready.moduleLoadMs.toFixed(1)} ms, simd=${meta.simdUsed}`);
  }
}

function percentile(values, p) {
  if (!values || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

async function withBusy(fn) {
  if (busy) return;
  busy = true;
  document.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  try {
    await fn();
  } catch (err) {
    results.errors.push({ at: new Date().toISOString(), message: String(err?.message ?? err) });
    statusEl.textContent = `失败：${err?.message ?? err}`;
    log(`失败：${err?.message ?? err}`);
  } finally {
    busy = false;
    document.querySelectorAll("button").forEach((b) => { b.disabled = false; });
    renderResults();
  }
}

async function runQuick() {
  await ensureBoot();
  const meta = await window.poc.meta();
  results.cases.meta = meta;
  statusEl.textContent = "正在复现 25 条黄金向量…";
  const t0 = performance.now();
  const res = await window.poc.runVectors("argon2id-lib");
  const totalMs = performance.now() - t0;
  results.cases.quick = {
    simdUsed: meta.simdUsed,
    vectors: res.rows.length,
    mismatchedFields: res.failed,
    totalMs: Math.round(totalMs),
    perVectorMs: Math.round((totalMs / res.rows.length) * 10) / 10,
    pass: res.failed === 0 && res.rows.length === 25,
  };
  statusEl.textContent = `向量：${res.rows.length} 条，不匹配字段 ${res.failed}`;
  log(`向量 ${res.rows.length} 条 / 不匹配 ${res.failed} / 用时 ${Math.round(totalMs)} ms`);
}

async function runPerformance(rounds = 3) {
  await ensureBoot();
  const profiles = [
    { id: "B", m_kib: 65536, t: 3, p: 1 },
    { id: "A", m_kib: 65536, t: 3, p: 4 },
  ];
  results.cases.perf = { rounds, profiles: {} };
  for (const params of profiles) {
    statusEl.textContent = `正在测 ${params.id}（${params.m_kib} KiB / t=${params.t} / p=${params.p}）…`;
    const t0 = performance.now();
    const bench = await window.poc.bench({ backend: "argon2id-lib", params, rounds });
    const wallMs = performance.now() - t0;
    results.cases.perf.profiles[params.id] = {
      params: { m_kib: params.m_kib, t: params.t, p: params.p },
      deriveP50Ms: Math.round(percentile(bench.deriveMs, 50) * 10) / 10,
      deriveP95Ms: Math.round(percentile(bench.deriveMs, 95) * 10) / 10,
      deriveMinMs: Math.round(Math.min(...bench.deriveMs) * 10) / 10,
      deriveMaxMs: Math.round(Math.max(...bench.deriveMs) * 10) / 10,
      kdfP50Ms: Math.round(percentile(bench.kdfMs, 50) * 10) / 10,
      setupMs: Math.round(bench.setupMs * 10) / 10,
      warmupMs: Math.round(bench.warmupMs * 10) / 10,
      wallMs: Math.round(wallMs),
    };
    log(`${params.id}: derive p50=${results.cases.perf.profiles[params.id].deriveP50Ms} ms`);
  }
  statusEl.textContent = "性能测量完成";
}

async function runColdAndCancel() {
  await ensureBoot();
  // 冷路径：新建 Worker → meta → 首次派生 → 终止（oneShot 内部实现）
  const golden = await fetch("/vectors/golden_vectors.json", { cache: "no-store" }).then((r) => r.json());
  const hexToBytes = (hex) =>
    Uint8Array.from({ length: hex.length / 2 }, (_, i) => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  const v = golden.vectors[0];
  const base = {
    masterPassword: v.rawInputs.masterPassword,
    profileSalt: hexToBytes(v.rawInputs.profileSaltHex),
    siteId: v.rawInputs.siteId,
    accountId: v.rawInputs.accountId,
    revision: v.rawInputs.revision,
    length: v.rawInputs.length,
    charset: v.rawInputs.charset,
    requiredMask: v.rawInputs.requiredMask,
    m_kib: v.params.m_kib,
    t: v.params.t,
    p: v.params.p,
  };
  const one = window.poc.oneShot({ backend: "argon2id-lib", input: base });
  const out = await one.done;
  results.cases.cold = {
    passwordMatchesGolden: out.password === v.password,
    totalMs: Math.round(one.record.elapsedMs * 10) / 10,
    moduleLoadMs: one.record.moduleLoadMs,
    terminated: one.record.terminated,
    pass: out.password === v.password && one.record.terminated === true,
  };
  log(`冷路径：${results.cases.cold.totalMs} ms，pwd 匹配=${results.cases.cold.passwordMatchesGolden}`);

  const slow = window.poc.oneShot({ backend: "argon2id-lib", input: base });
  await new Promise((r) => setTimeout(r, 80));
  slow.cancel();
  let cancelErr = null;
  try {
    await slow.done;
  } catch (err) {
    cancelErr = err;
  }
  const rafT0 = performance.now();
  await new Promise((r) => requestAnimationFrame(() => r()));
  results.cases.cancel = {
    rejected: cancelErr !== null,
    name: cancelErr?.name ?? null,
    state: slow.record.state,
    terminated: slow.record.terminated,
    elapsedMs: Math.round(slow.record.elapsedMs * 10) / 10,
    rafAfterCancelMs: Math.round((performance.now() - rafT0) * 10) / 10,
    pass: cancelErr?.name === "CancelledError" && slow.record.terminated === true,
  };
  statusEl.textContent = "冷路径与取消测试完成";
}

async function copyResults() {
  const text = $("result").value;
  try {
    await navigator.clipboard.writeText(text);
    statusEl.textContent = "结果已复制，请粘贴回传";
  } catch {
    $("result").select();
    document.execCommand("copy");
    statusEl.textContent = "已尝试复制（请确认）";
  }
}

showEnv();
renderResults();
$("btn-quick").addEventListener("click", () => withBusy(runQuick));
$("btn-perf").addEventListener("click", () => withBusy(() => runPerformance(3)));
$("btn-cancel").addEventListener("click", () => withBusy(runColdAndCancel));
$("btn-copy").addEventListener("click", copyResults);
$("btn-clear").addEventListener("click", () => {
  results.cases = {};
  results.errors = [];
  outEl.textContent = "";
  renderResults();
  statusEl.textContent = "已清空";
});
log("页面已加载；首次点击按钮时启动 Worker。");
