#!/usr/bin/env node
/**
 * CI 门禁：离线完整性校验（不联网）。
 *
 * 覆盖：
 * 1. 关键文档/证据存在，且协议状态仍为 DRAFT-NOT-FROZEN；
 * 2. 依赖与锁文件固定（argon2id / tldts / puppeteer-core / v0 版本）；
 * 3. WASM 与 Stage 1 向量文件的 SHA-256 与记录一致（供应链可追溯）；
 * 4. 仓库卫生：不提交 dist/node_modules/证书，.gitignore 覆盖产物；
 * 5. 敏感串扫描（私钥、GitHub/AWS/Slack/Google API token）。
 *
 * 用法：node scripts/ci/check-integrity.mjs
 * 任何一项失败即退出码 1。
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const failures = [];
let passed = 0;

function check(name, ok, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`[PASS] ${name}${detail ? `：${detail}` : ""}`);
  } else {
    failures.push(name);
    console.error(`[FAIL] ${name}${detail ? `：${detail}` : ""}`);
  }
}

function abs(p) {
  return path.join(ROOT, p);
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function gmStat() {
  try {
    return execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "buffer" })
      .toString("utf8")
      .split("\0")
      .filter(Boolean);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 1. 关键文件与协议状态
// ---------------------------------------------------------------------------
const REQUIRED_FILES = [
  "README.md",
  "docs/Stage2_实现总结.md",
  "docs/PROTOCOL.md",
  "docs/DEPLOY_STRUCTURE.md",
  "docs/MIGRATION_v0_to_v1.md",
  "docs/Stage2_验证计划.md",
  "validation/stage1/PROTOCOL_DRAFT.md",
  "validation/stage1/reports/Stage1_总览.md",
  "validation/stage1/reports/Stage1.1_验证总结.md",
  "validation/stage1/reports/V01_验证报告.md",
  "validation/stage1/reports/V02_验证报告.md",
  "validation/stage1/reports/V03_验证报告.md",
  "validation/stage1/reports/V04_验证报告.md",
  "validation/stage1/reports/V05_验证报告.md",
  "validation/stage1/reference/vectors/golden_vectors.json",
  "validation/stage1/reference/vectors/error_vectors.json",
  "validation/stage1/reference/vectors/kdf_cross.json",
  "validation/stage1/reference/vectors/v05_domain.json",
  "validation/stage1/reference/vectors/v05_domain_inputs.json",
  "reports/Stage2_验证/_raw/e2e_v1.json",
  "reports/Stage2_验证/_raw/e2e_root.json",
  "reports/Stage2_验证/_raw/build.log",
  "reports/Stage2_验证/_raw/v0_mocha.log",
];
const missing = REQUIRED_FILES.filter((p) => !existsSync(abs(p)));
check("关键文档与证据存在", missing.length === 0, missing.length ? `缺少 ${missing.join(", ")}` : `${REQUIRED_FILES.length} 个文件`);

const protocolText = existsSync(abs("docs/PROTOCOL.md"))
  ? readFileSync(abs("docs/PROTOCOL.md"), "utf8")
  : "";
check(
  "正式协议 PROTOCOL.md 存在且标记 FROZEN",
  protocolText.includes("FROZEN") && protocolText.includes("onepass-modern-v1"),
  protocolText.includes("FROZEN") ? "" : "docs/PROTOCOL.md 缺少 FROZEN 或正式协议标识",
);
const golden = JSON.parse(readFileSync(abs("validation/stage1/reference/vectors/golden_vectors.json"), "utf8"));
check("黄金向量状态为 FROZEN 且协议为正式标识",
  golden.status === "FROZEN" && golden.protocol === "onepass-modern-v1",
  `status=${golden.status}, protocol=${golden.protocol}`);
const pf001 = (golden.profileFingerprintVectors ?? []).find((row) => row.vectorId === "PF-001");
check("正式指纹 PF-001 为 F5C5-70C8-9E20", pf001?.fingerprint === "F5C5-70C8-9E20",
  String(pf001?.fingerprint));

// ---------------------------------------------------------------------------
// 2. 依赖与锁文件固定
// ---------------------------------------------------------------------------
const v1Pkg = readJson(abs("v1/package.json"));
const rootPkg = readJson(abs("package.json"));
const v0Pkg = readJson(abs("v0/package.json"));
const v1Lock = readJson(abs("v1/package-lock.json"));
const rootLock = readJson(abs("package-lock.json"));

check("v1 密码学依赖精确锁定", v1Pkg.dependencies?.argon2id === "1.0.1" && v1Pkg.dependencies?.tldts === "7.6.7",
  `argon2id=${v1Pkg.dependencies?.argon2id}, tldts=${v1Pkg.dependencies?.tldts}`);
check("根 puppeteer-core 精确锁定", rootPkg.devDependencies?.["puppeteer-core"] === "26.1.0",
  String(rootPkg.devDependencies?.["puppeteer-core"]));
check("v0 版本固定为 0.5.1", v0Pkg.version === "0.5.1", String(v0Pkg.version));

const lockVersion = (lock, name) => lock?.packages?.[`node_modules/${name}`]?.version ?? null;
check("v1 锁文件 argon2id=1.0.1", lockVersion(v1Lock, "argon2id") === "1.0.1", String(lockVersion(v1Lock, "argon2id")));
check("v1 锁文件 tldts=7.6.7", lockVersion(v1Lock, "tldts") === "7.6.7", String(lockVersion(v1Lock, "tldts")));
check("根锁文件 puppeteer-core=26.1.0", lockVersion(rootLock, "puppeteer-core") === "26.1.0",
  String(lockVersion(rootLock, "puppeteer-core")));

const floating = (pkg) =>
  Object.entries({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) })
    .filter(([, v]) => v === "latest" || v === "*" || v === "")
    .map(([k]) => k);
const floatingAll = [
  ...floating(rootPkg).map((n) => `root:${n}`),
  ...floating(v1Pkg).map((n) => `v1:${n}`),
  ...floating(v0Pkg).map((n) => `v0:${n}`),
];
check("无 latest/* 浮动依赖", floatingAll.length === 0, floatingAll.join(", "));

// ---------------------------------------------------------------------------
// 3. WASM / 向量哈希固定
// ---------------------------------------------------------------------------
const PINNED = {
  "v1/node_modules/argon2id/dist/simd.wasm": "50647e10fc8e0adba4f60726f3f0d77db0e3c73516b05a83ad10390b3a8b4b0e",
  "v1/node_modules/argon2id/dist/no-simd.wasm": "1f16d8de5a6d8a3a4fad5885c4784f57713d3626fd7d55f852fd79ecadbc4f8e",
  "validation/stage1/reference/vectors/golden_vectors.json": "28ae4d688254fed82a879dc9c81d65fb0dbe39d582049185dcc90b3c6b071bb9",
  "validation/stage1/reference/vectors/error_vectors.json": "b963f238e43588a69dca7feeef2b752bed5a6881518a379278c45042ec651db8",
  "validation/stage1/reference/vectors/kdf_cross.json": "d89b006e70a3d9b5171b30e20eede91cd814a2aae40876f89c92b067235895eb",
  "validation/stage1/reference/vectors/v05_domain.json": "d4463732d1cf8d150e05b51014dab54491d6478e87fffad48ed14ce1275bece3",
  "validation/stage1/reference/vectors/v05_domain_inputs.json": "14400fec6d179dc091bf269f4b903ba27040d8a5957ce1067bc057a66d949f40",
};
for (const [file, expected] of Object.entries(PINNED)) {
  if (!existsSync(abs(file))) {
    check(`哈希固定 ${file}`, false, "文件不存在");
    continue;
  }
  const actual = sha256(abs(file));
  check(`哈希固定 ${file}`, actual === expected, actual === expected ? actual.slice(0, 12) : `期望 ${expected}，实际 ${actual}`);
}

// ---------------------------------------------------------------------------
// 4. 仓库卫生
// ---------------------------------------------------------------------------
const tracked = gmStat();
check("git 仓库可读取", tracked !== null, tracked ? `${tracked.length} 个跟踪文件` : "git ls-files 失败");

if (tracked) {
  const trackedDirs = tracked.filter((p) => p.startsWith("dist/") || p.startsWith("node_modules/") || p.includes("/node_modules/"));
  check("未提交 dist/node_modules", trackedDirs.length === 0, trackedDirs.slice(0, 5).join(", "));

  const certs = tracked.filter((p) => /\.(pem|key|p12|pfx|crt)$/i.test(p));
  check("未提交证书/私钥文件", certs.length === 0, certs.slice(0, 5).join(", "));

  const ignore = readFileSync(abs(".gitignore"), "utf8");
  check(".gitignore 覆盖产物目录", /^dist\/?$/m.test(ignore) && /^node_modules\/?$/m.test(ignore), "");

  // 5. 敏感串扫描（只扫文本配置/代码，向量与原始日志属于测试数据，单独跳过）
  const TEXT_EXT = /\.(js|mjs|cjs|ts|vue|py|json|jsonc|ya?ml|toml|md|html|css|sh|ps1|txt|ini|env)$/i;
  const SKIP_PREFIXES = [
    "validation/stage1/reference/vectors/",
    "reports/",
    "package-lock.json",
    "v0/package-lock.json",
    "v1/package-lock.json",
  ];
  const PATTERNS = [
    ["private-key", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/],
    ["github-token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
    ["aws-access-key", /\bAKIA[0-9A-Z]{16}\b/],
    ["slack-token", /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
    ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ];
  const hits = [];
  for (const rel of tracked) {
    if (SKIP_PREFIXES.some((p) => rel === p || rel.startsWith(p))) continue;
    if (!TEXT_EXT.test(rel)) continue;
    const full = abs(rel);
    if (!existsSync(full)) continue;
    const buf = readFileSync(full);
    if (buf.length > 1_500_000 || buf.includes(0)) continue;
    const text = buf.toString("utf8");
    for (const [name, re] of PATTERNS) {
      if (re.test(text)) hits.push(`${rel}(${name})`);
    }
  }
  check("敏感串扫描", hits.length === 0, hits.slice(0, 5).join(", "));
}

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------
console.log(`\n完整性校验：${passed} 项通过，${failures.length} 项失败。`);
if (failures.length > 0) {
  console.error(`失败项：${failures.join(" | ")}`);
  process.exit(1);
}
