/**
 * 主线程侧 Worker 客户端：只发送输入、只接收最终密码与计数。
 *
 * Stage 3 §三-A/D：
 *   - KDF 参数固定（不再由调用方传入），因此本模块不存在“选哪个后端/哪组参数”的入口；
 *   - 同一时刻只允许一个在途派生；新的派生会作废旧的在途请求；
 *   - 每次派生登记一个 {generation, requestId} 令牌，并随消息发给 Worker 原样回显；
 *     只有“代际 + requestId 都与当前令牌一致且仍在 pending 表内”的回复才会被接受，
 *     其余一律当作迟到消息丢弃（不改写界面状态）。
 *   - 成功 / 失败 / 超时 / 取消 / 配置切换都由调用方调用 terminateWorker()，释放 WASM 堆。
 */
import { createDeriveGate } from "./derive-gate.mjs";
import { KDF_FIXED } from "../crypto/kdf.mjs";

export interface DeriveInput {
  masterPassword: string;
  profileSalt: string;
  siteId: string;
  accountId: string;
  revision: number;
  length: number;
  charset: string;
  requiredMask: number;
}

export interface DeriveOutput {
  password: string;
  attempts: number;
  bytesConsumed: number;
  elapsedMs: number;
}

export class DeriveError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DeriveError";
    this.code = code;
  }
}

interface DeriveToken {
  generation: number;
  requestId: number;
}

interface Pending {
  token: DeriveToken;
  resolve: (value: DeriveOutput) => void;
  reject: (error: Error) => void;
  timer: number;
  startedAt: number;
}

const gate = createDeriveGate();
let worker: Worker | null = null;
let sequence = 0;
const pending = new Map<number, Pending>();

const DEFAULT_TIMEOUT_MS = 60_000;

function settle(id: number, kind: "resolve" | "reject", value: DeriveOutput | Error): void {
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
  window.clearTimeout(entry.timer);
  if (kind === "resolve") entry.resolve(value as DeriveOutput);
  else entry.reject(value as Error);
}

/** 拒绝全部在途请求，并终止 Worker（WASM 堆里的主密码副本随实例一起释放）。 */
function terminateAll(code: string, message: string): void {
  for (const [id, entry] of pending) {
    pending.delete(id);
    window.clearTimeout(entry.timer);
    entry.reject(new DeriveError(code, message));
  }
  worker?.terminate();
  worker = null;
}

function ensureWorker(): Worker {
  if (worker) return worker;
  const instance = new Worker(new URL("../worker.ts", import.meta.url), { type: "module", name: "onepass-derive" });
  instance.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as {
      id: number;
      generation: number;
      ok: boolean;
      result?: Omit<DeriveOutput, "elapsedMs">;
      error?: { code: string; message: string };
    };
    if (!data || typeof data.id !== "number") return;
    const entry = pending.get(data.id);
    // 已结算（成功/取消/超时）后到达的回复：直接丢弃，不触碰任何状态。
    if (!entry) return;
    // 代际或 requestId 不匹配：说明这属于旧一轮派生，同样丢弃。
    if (data.generation !== entry.token.generation || !gate.isCurrent(entry.token)) return;
    if (data.ok && data.result) {
      settle(data.id, "resolve", { ...data.result, elapsedMs: Math.round(performance.now() - entry.startedAt) });
    } else {
      settle(data.id, "reject", new DeriveError(data.error?.code ?? "INTERNAL_ERROR", data.error?.message ?? "派生失败"));
    }
  });
  instance.addEventListener("error", (event: ErrorEvent) => {
    // Worker 崩溃：拒绝全部挂起请求并丢弃实例，下一次派生重建。
    for (const [id, entry] of pending) {
      pending.delete(id);
      window.clearTimeout(entry.timer);
      entry.reject(new DeriveError("WORKER_CRASHED", event.message || "Worker 异常终止"));
    }
    instance.terminate();
    if (worker === instance) worker = null;
  });
  worker = instance;
  return instance;
}

/**
 * 发起一次派生。KDF 参数固定为 kdf.mjs 中的唯一取值，不再作为入参，
 * 因此调用点无法传入 m/t/p（编译期即被拒绝）。
 */
export function derivePassword(input: DeriveInput, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<DeriveOutput> {
  // 单飞：新的派生必须先作废旧的在途请求，否则旧结果可能与新结果竞争。
  if (pending.size > 0) terminateAll("SUPERSEDED", "新的派生请求已开始，旧请求作废");
  const id = (sequence += 1);
  const token = gate.begin();
  const instance = ensureWorker();
  const startedAt = performance.now();
  return new Promise<DeriveOutput>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      // 无法安全中断正在执行的派生：销毁 Worker，避免继续占用内存。
      terminateAll("TIMEOUT", "派生超时，已终止 Worker");
    }, timeoutMs);
    pending.set(id, { token, resolve, reject, timer, startedAt });
    // 必须复制成纯数据再结构化克隆：避免把 Vue reactive 代理直接 postMessage。
    instance.postMessage({
      id,
      generation: token.generation,
      op: "derive",
      payload: {
        masterPassword: String(input.masterPassword),
        profileSalt: String(input.profileSalt),
        siteId: String(input.siteId),
        accountId: String(input.accountId),
        revision: Number(input.revision),
        length: Number(input.length),
        charset: String(input.charset),
        requiredMask: Number(input.requiredMask),
        kdf: {
          m_kib: KDF_FIXED.m_kib,
          t: KDF_FIXED.t,
          p: KDF_FIXED.p,
          hash_len: KDF_FIXED.hash_len,
        },
      },
    });
  });
}

/**
 * 取消/作废在途派生：代际 +1 使迟到消息失效，并终止 Worker。
 * 返回新的代际号（仅供测试与诊断）。
 */
export function cancelDerivations(code = "CANCELLED", message = "派生已取消"): number {
  const generation = gate.cancel();
  terminateAll(code, message);
  return generation;
}

/** §9.1：派生完成/取消/卸载后调用，释放 Worker 与其 WASM 堆（含主密码副本）。 */
export function terminateWorker(code = "WORKER_DISPOSED", message = "Worker 已释放"): void {
  gate.cancel();
  terminateAll(code, message);
}

/** 仅供测试/诊断：当前是否存在在途派生请求（不暴露任何密钥）。 */
export function pendingDerivations(): number {
  return pending.size;
}

/** 仅供测试/诊断（经 ?e2e=1 注入 window.__onepassV1Debug）：不包含任何秘密。 */
export function derivationDiagnostics(): {
  workerAlive: boolean;
  pending: number;
  generation: number;
  active: boolean;
} {
  const snapshot = gate.snapshot();
  return {
    workerAlive: worker !== null,
    pending: pending.size,
    generation: snapshot.generation,
    active: snapshot.active !== null,
  };
}
