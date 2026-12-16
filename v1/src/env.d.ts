/// <reference types="vite/client" />

declare const __V1_BUILD_ID__: string;

declare module "argon2id/lib/setup.js" {
  type WasmModule = WebAssembly.WebAssemblyInstantiatedSource | WebAssembly.Instance;

  interface ComputeArgs {
    password: Uint8Array;
    salt: Uint8Array;
    parallelism: number;
    passes: number;
    memorySize: number;
    tagLength: number;
  }

  const setup: (
    loadSIMD: (io: WebAssembly.Imports) => Promise<WasmModule>,
    loadNoSIMD?: (io: WebAssembly.Imports) => Promise<WasmModule>,
  ) => Promise<(args: ComputeArgs) => Uint8Array>;

  export default setup;
}

declare module "*.wasm?url" {
  const url: string;
  export default url;
}

declare module "*.mjs" {
  export function derive(input: Record<string, unknown>, kdf: (args: Record<string, unknown>) => Promise<Uint8Array>, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  export function generatePassword(input: Record<string, unknown>, kdf: (args: Record<string, unknown>) => Promise<Uint8Array>): Promise<{ password: string; attempts: number; bytesConsumed: number }>;
  export function profileFingerprint(args: Record<string, unknown>): Promise<string>;
  export function profileBytes(args: Record<string, unknown>): Uint8Array;
  export function b64urlEncode(bytes: Uint8Array): string;
  export function b64urlDecodeStrict(text: string): Uint8Array;
  export function validateCharset(charset: string): string;
  export function validatePolicy(charset: string, length: number, mask: number): void;
  export function suggestSiteId(rawInput: string, psl: { parse: (host: string, options: { allowPrivateDomains: boolean }) => unknown }): Record<string, unknown>;
  export const PROTOCOL_ID: string;
  export const PRESETS: Record<string, string>;
  export const MASKS: number;
  export const LENGTH_MIN: number;
  export const LENGTH_MAX: number;
  export class OnePassError extends Error {
    code: string;
    reason?: string;
    attempts?: number;
    bytesConsumed?: number;
  }

  // kdf.mjs：固定 KDF 参数层（不参与密码学计算，只做常量与相等性校验）。
  export const KDF_FIXED: { m_kib: number; t: number; p: number; hash_len: number };
  export const KDF_VERSION: number;
  export const KDF_LABEL: string;
  export function fixedKdf(): { m_kib: number; t: number; p: number; hashLen: number };
  export function isFixedKdf(value: unknown): boolean;
  export function kdfSummary(): string;
  export function assertFixedKdf(
    value: unknown,
    options?: { allowMissing?: boolean; source?: string },
  ): { m_kib: number; t: number; p: number; hashLen: number };

  // derive-gate.mjs：派生请求的代际门（纯逻辑，可 Node 单元测试）。
  export interface DeriveToken {
    generation: number;
    requestId: number;
  }
  export function createDeriveGate(): {
    begin(): DeriveToken;
    cancel(): number;
    isCurrent(token: unknown): boolean;
    snapshot(): { generation: number; requestId: number; active: DeriveToken | null };
  };

  // exception.mjs：自包含例外元数据的解析（纯逻辑，可 Node 单元测试）。
  export const EXCEPTION_PROTOCOL: string;
  export const EXCEPTION_MAX_BYTES: number;
  export const EXCEPTION_KEYS: readonly string[];
  export function buildExceptionDocument(
    params: Record<string, unknown>,
    appVersion?: string,
  ): Record<string, unknown>;
  export interface ExceptionMetadata {
    protocol: string;
    profileSalt: string;
    siteId: string;
    accountId: string;
    revision: number;
    length: number;
    charset: string;
    requiredMask: number;
    kdf: { m_kib: number; t: number; p: number; hashLen: number };
    appVersion: string;
  }
  export function parseExceptionMetadata(text: string): {
    metadata: ExceptionMetadata;
    saltHex: string;
    notes: string[];
  };
}

interface Window {
  /** 仅在测试构建（VITE_E2E=1）注入，用于 E2E 断言 Worker/代际与存储形状；不含任何秘密。 */
  __onepassV1Debug?: {
    derivation(): { workerAlive: boolean; pending: number; generation: number; active: boolean };
    store(): {
      schema: string;
      version: number;
      hasProfile: boolean;
      legacyCount: number;
      migrationPending: boolean;
      view: string;
    };
  };
}


declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  export default component;
}
