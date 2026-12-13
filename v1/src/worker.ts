/**
 * OnePass v1 派生 Worker。
 *
 * 职责边界（T05/T08 验收点）：
 *   1. Argon2id、HMAC、采样全部在本 Worker 内完成，主线程不接触 K/Context/字节流；
 *   2. 主线程只发送用户输入，接收“最终密码 + 计数”，不接收任何中间密钥；
 *   3. 除协议必需输入外不记录日志，不在错误信息中回显密码；
 *   4. KDF 参数固定为 kdf.mjs 中的唯一取值（Stage 3 §三-B），不接受消息里的自定义 m/t/p；
 *      若调用方误传了不同的 kdf，明确拒绝而不是静默替换。
 *
 * 运行时依赖固定为 argon2id@1.0.1：SIMD 可用时走 SIMD，不可用时自动回退 no-simd，
 * 二者都由同一份 argon2id setup 自动选择，用户不可配置，也没有 URL 调试开关。
 */
import argon2idSetup from "argon2id/lib/setup.js";
import simdWasmUrl from "argon2id/dist/simd.wasm?url";
import noSimdWasmUrl from "argon2id/dist/no-simd.wasm?url";
import { derive, OnePassError } from "./crypto/protocol.mjs";
import { assertFixedKdf, fixedKdf } from "./crypto/kdf.mjs";

interface DeriveMessage {
  id: number;
  /** 主线程侧代际号，原样回显；主线程据此丢弃迟到消息。 */
  generation: number;
  op: "derive";
  payload: {
    masterPassword: string;
    profileSalt: string;
    siteId: string;
    accountId: string;
    revision: number;
    length: number;
    charset: string;
    requiredMask: number;
    /** 仅用于防御性校验：存在时必须等于固定值。 */
    kdf?: { m_kib: number; t: number; p: number; hash_len?: number; hashLen?: number };
  };
}

interface DeriveResult {
  password: string;
  attempts: number;
  bytesConsumed: number;
}

type ComputeHash = (args: {
  password: Uint8Array;
  salt: Uint8Array;
  parallelism: number;
  passes: number;
  memorySize: number;
  tagLength: number;
}) => Uint8Array;

const workerScope = self as unknown as {
  postMessage: (message: unknown) => void;
  addEventListener: (type: "message", handler: (event: MessageEvent) => void) => void;
};

let computePromise: Promise<ComputeHash> | null = null;

async function loadWasm(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`wasm 加载失败：HTTP ${response.status}`);
  return response.arrayBuffer();
}

function getCompute(): Promise<ComputeHash> {
  if (!computePromise) {
    computePromise = argon2idSetup(
      async (imports: WebAssembly.Imports) => WebAssembly.instantiate(await loadWasm(simdWasmUrl), imports),
      async (imports: WebAssembly.Imports) => WebAssembly.instantiate(await loadWasm(noSimdWasmUrl), imports),
    ).catch((error: unknown) => {
      computePromise = null;
      throw error;
    });
  }
  return computePromise;
}

function decodeBase64Url(text: string): Uint8Array {
  const normalized = text.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function handleDerive(message: DeriveMessage): Promise<DeriveResult> {
  const { payload } = message;
  // 固定参数：既不允许消息覆盖，也不允许“缺省时按别的值跑”。
  const kdfParams = payload.kdf === undefined ? fixedKdf() : assertFixedKdf(payload.kdf, { source: "derive 请求" });
  const compute = await getCompute();

  const trace = await derive(
    {
      masterPassword: payload.masterPassword,
      profileSalt: decodeBase64Url(payload.profileSalt),
      siteId: payload.siteId,
      accountId: payload.accountId,
      revision: payload.revision,
      length: payload.length,
      charset: payload.charset,
      requiredMask: payload.requiredMask,
      m_kib: kdfParams.m_kib,
      t: kdfParams.t,
      p: kdfParams.p,
    },
    async (args: { password: Uint8Array; salt: Uint8Array; m_kib: number; t: number; p: number; hashLen: number }) =>
      compute({
        password: args.password,
        salt: args.salt,
        parallelism: args.p,
        passes: args.t,
        memorySize: args.m_kib,
        tagLength: args.hashLen,
      }),
    { record: false },
  );

  const result = trace as unknown as DeriveResult;
  if (typeof result.password !== "string" || result.password.length === 0) {
    throw new OnePassError("INTERNAL_ERROR", "派生结果为空");
  }
  return { password: result.password, attempts: result.attempts, bytesConsumed: result.bytesConsumed };
}

workerScope.addEventListener("message", (event: MessageEvent) => {
  const message = event.data as DeriveMessage | undefined;
  if (!message || message.op !== "derive" || typeof message.id !== "number") return;

  handleDerive(message)
    .then((result) => workerScope.postMessage({ id: message.id, generation: message.generation, ok: true, result }))
    .catch((error: unknown) => {
      const known = error instanceof OnePassError;
      workerScope.postMessage({
        id: message.id,
        generation: message.generation,
        ok: false,
        error: {
          name: error instanceof Error ? error.name : "Error",
          code: known ? (error as OnePassError).code : "INTERNAL_ERROR",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    });
});
