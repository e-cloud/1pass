/**
 * V01：argon2id@1.0.1 内存清理 / 释放行为探针（仅本机、仅测试密码）。
 *
 * 依据源码 node_modules/argon2id/lib/argon2id.js：
 *   offset 累加到 newBlock 后为 5128；blockMemory 从 5128 开始、长度 memorySize*1024，
 *   但代码没有把 blockMemory.length 累加进 offset（第 208–209 行）；
 *   收尾 `allocatedMemory.fill(0)`（第 281 行）只覆盖 [0, 5128)，不含 blockMemory 区域。
 * 本脚本用与 setup.js 相同的线性内存布局直接调用底层 argon2id()，测量：
 *   1) 调用返回后 blockMemory 区域是否仍是非零（派生状态是否残留）；
 *   2) 线性内存是否只增不减（memory.grow 不可收缩）。
 * 输出 reports/_raw/argon2id_memory_probe.json
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import argon2id from "argon2id/lib/argon2id.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STAGE1 = path.resolve(__dirname, "..", "..");
const WASM = path.join(__dirname, "..", "node_modules/argon2id/dist/no-simd.wasm");
const OUT = path.join(STAGE1, "reports", "_raw", "argon2id_memory_probe.json");

const BLOCK = 1024;
const UTIL_OFFSET = BLOCK * 5 + 8; // gZ/prngR/prngTmp/ZERO1024/newBlock + lz(8B)

const memory = new WebAssembly.Memory({ initial: 1040, maximum: 65536 });
const wasm = fs.readFileSync(WASM);
const { instance } = await WebAssembly.instantiate(wasm, { env: { memory } });

function hex(bytes, n = 16) {
  return [...bytes.slice(0, n)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function countNonZero(bytes) {
  let count = 0;
  for (let i = 0; i < bytes.length; i += 1) if (bytes[i] !== 0) count += 1;
  return count;
}

function snapshot(stage, memorySizeKiB) {
  const buffer = memory.buffer;
  const blockEnd = UTIL_OFFSET + memorySizeKiB * 1024;
  const inRange = buffer.byteLength >= blockEnd;
  const block = inRange ? new Uint8Array(buffer, UTIL_OFFSET, memorySizeKiB * 1024) : null;
  const util = new Uint8Array(buffer, 0, UTIL_OFFSET);
  return {
    stage,
    memorySizeKiB,
    linearMemoryBytes: buffer.byteLength,
    linearMemoryMiB: Math.round((buffer.byteLength / 1048576) * 100) / 100,
    blockRegionWithinBuffer: inRange,
    blockRegionNonZeroBytes: block ? countNonZero(block) : null,
    blockRegionSizeBytes: block ? block.length : null,
    blockRegionFirst16Hex: block ? hex(block) : null,
    utilRegionNonZeroBytes: countNonZero(util),
  };
}

const results = [];
results.push(snapshot("baseline 初始线性内存（未调用）", 1024));

const password = Uint8Array.from({ length: 8 }, (_, i) => i + 1);
const salt = Uint8Array.from({ length: 16 }, (_, i) => 0x10 + i);

function run(memorySize) {
  const t0 = performance.now();
  const tag = argon2id(
    { password, salt, parallelism: 1, passes: 2, memorySize, tagLength: 32 },
    { instance, memory },
  );
  const ms = performance.now() - t0;
  return { tagHex: hex(tag, 32), ms: Math.round(ms * 100) / 100 };
}

const first = run(1024);
results.push({ ...snapshot("第一次调用(1 MiB)返回后", 1024), tagHex: first.tagHex, callMs: first.ms });

const second = run(1024);
results.push({ ...snapshot("第二次调用(1 MiB)返回后", 1024), tagHex: second.tagHex, callMs: second.ms });

const grown = run(131072);
results.push({ ...snapshot("第三次调用(128 MiB)返回后", 131072), tagHex: grown.tagHex, callMs: grown.ms });

const again = run(1024);
results.push({ ...snapshot("第四次调用(1 MiB)返回后（内存不收缩）", 1024), tagHex: again.tagHex, callMs: again.ms });

// 关键结论所需的判定（不掩盖任何失败）
const afterFirst = results[1];
const afterSecond = results[2];
const afterGrow = results[3];
const afterShrinkAttempt = results[4];
const findings = {
  utilClearedAfterCall: afterFirst.utilRegionNonZeroBytes === 0,
  blockRegionResidualAfterFirstCall: afterFirst.blockRegionNonZeroBytes > 0,
  blockRegionResidualAfterSecondCall: afterSecond.blockRegionNonZeroBytes > 0,
  linearMemoryGrows: afterGrow.linearMemoryBytes > afterSecond.linearMemoryBytes,
  linearMemoryDoesNotShrink: afterShrinkAttempt.linearMemoryBytes === afterGrow.linearMemoryBytes,
  offsetUsedForBlockRegion: UTIL_OFFSET,
  blockRegionBytesAt1MiB: 1024 * 1024,
};

const summary = {
  schema: "onepass-modern-stage1/argon2id-memory-probe/v1",
  generatedAt: new Date().toISOString(),
  library: "argon2id@1.0.1 (dist/no-simd.wasm, 直接调用 lib/argon2id.js)",
  sourceFinding: {
    file: "wasm-poc/node_modules/argon2id/lib/argon2id.js",
    lines: "208-209 未将 blockMemory.length 累加进 offset；281 行 allocatedMemory.fill(0) 只覆盖 [0, offset)",
    offsetBytes: UTIL_OFFSET,
    note: "WASM 线性内存由 setupWasm 闭包在多次调用间复用；memory.grow 只增不减。",
  },
  findings,
  measurements: results,
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
console.log(JSON.stringify(findings, null, 2));
for (const r of results) {
  console.log(`${r.stage}: linear=${r.linearMemoryMiB}MiB blockNonZero=${r.blockRegionNonZeroBytes} utilNonZero=${r.utilRegionNonZeroBytes} first16=${r.blockRegionFirst16Hex}`);
}
console.log(`\n输出 ${OUT}`);
