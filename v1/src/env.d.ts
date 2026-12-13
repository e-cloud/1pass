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
  export const PROTOCOL_DRAFT_ID: string;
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
}

declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  export default component;
}
