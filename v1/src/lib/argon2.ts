/**
 * 主线程侧 Worker 客户端：只发送输入、只接收最终密码与计数。
 * 超时由主线程兜底（派生本身不可中途取消，超时后该 Worker 将整体重建）。
 */
export interface KdfParams {
  m_kib: number;
  t: number;
  p: number;
}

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

interface Pending {
  resolve: (value: DeriveOutput) => void;
  reject: (error: Error) => void;
  timer: number;
  startedAt: number;
}

let worker: Worker | null = null;
let sequence = 0;
const pending = new Map<number, Pending>();

const DEFAULT_TIMEOUT_MS = 60_000;

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("../worker.ts", import.meta.url), { type: "module", name: "onepass-derive" });
  worker.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as { id: number; ok: boolean; result?: DeriveOutput; error?: { code: string; message: string } };
    const entry = pending.get(data.id);
    if (!entry) return;
    pending.delete(data.id);
    window.clearTimeout(entry.timer);
    if (data.ok && data.result) {
      entry.resolve({ ...data.result, elapsedMs: Math.round(performance.now() - entry.startedAt) });
    } else {
      entry.reject(new DeriveError(data.error?.code ?? "INTERNAL_ERROR", data.error?.message ?? "派生失败"));
    }
  });
  worker.addEventListener("error", (event: ErrorEvent) => {
    // Worker 崩溃：拒绝全部挂起请求并丢弃实例，下一次派生重建。
    for (const [id, entry] of pending) {
      pending.delete(id);
      window.clearTimeout(entry.timer);
      entry.reject(new DeriveError("WORKER_CRASHED", event.message || "Worker 异常终止"));
    }
    worker?.terminate();
    worker = null;
  });
  return worker;
}

export function derivePassword(input: DeriveInput, kdf: KdfParams, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<DeriveOutput> {
  const id = (sequence += 1);
  const instance = ensureWorker();
  const startedAt = performance.now();
  return new Promise<DeriveOutput>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      // 无法安全中断正在执行的派生：销毁 Worker，避免继续占用内存。
      instance.terminate();
      worker = null;
      reject(new DeriveError("TIMEOUT", "派生超时，已终止 Worker"));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer, startedAt });
    // 必须复制成纯数据再结构化克隆：kdf 可能来自 Vue reactive 代理，代理不可 postMessage。
    instance.postMessage({
      id,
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
        kdf: { m_kib: Number(kdf.m_kib), t: Number(kdf.t), p: Number(kdf.p) },
      },
    });
  });
}

/** 仅供测试/诊断：当前是否存在造访中的派生请求（不暴露任何密钥）。 */
export function pendingDerivations(): number {
  return pending.size;
}

/** §9.1：派生完成/取消/卸载后调用，释放 Worker 与其 WASM 堆（含主密码副本）。 */
export function disposeWorker(): void {
  for (const [id, entry] of pending) {
    pending.delete(id);
    window.clearTimeout(entry.timer);
    entry.reject(new DeriveError("WORKER_DISPOSED", "Worker 已释放"));
  }
  worker?.terminate();
  worker = null;
}
