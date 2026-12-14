/**
 * C09 复核：候选发行包中的 offline-v1 与被验收的独立生产构建是否只是“构建标识不同”。
 *
 * 判定口径：
 *   1) 文件集合必须一一对应（允许 assets/index-<hash>.js|css 因哈希命名不同）；
 *   2) 对应文件按“构建标识归一化 + assets/index 哈希归一化”后必须逐字节一致；
 *   3) 原始差异只允许出现在 sw.js、assets/index-*.js|css 等注入构建号的文本文件中。
 *
 * 该脚本只读文件，不重新构建、不改发行包。
 *
 * 用法：
 *   node scripts/ci/verify-release-trace.mjs \
 *     --release release/onepass-0.5.1-mxn2y6ci \
 *     --reference v1/dist-prod \
 *     --json reports/Stage5_复核/_raw/release_trace.json
 */
import { readFile, readdir, stat, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const RELEASE = path.resolve(ROOT, arg("--release", ""));
if (!arg("--release")) {
  console.error("缺少 --release <dir>；脚本不会自动挑选发行包，避免误检旧候选。");
  process.exit(2);
}
const REFERENCE = path.resolve(ROOT, arg("--reference", "v1/dist-prod"));
const OUT = path.resolve(ROOT, arg("--json", "reports/Stage5_复核/_raw/release_trace.json"));
const PACKAGE = path.join(RELEASE, "offline-v1");

async function listFiles(dir, prefix = "") {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) result.push(...(await listFiles(path.join(dir, entry.name), rel)));
    else if (entry.isFile()) result.push(rel);
  }
  return result;
}

const [releaseMeta, packageFiles, referenceFiles] = await Promise.all([
  readFile(path.join(RELEASE, "site", "build-meta.json"), "utf8").then(JSON.parse),
  listFiles(PACKAGE),
  listFiles(REFERENCE),
]);

const releaseId = String(releaseMeta.v1BuildId ?? releaseMeta.buildId ?? "");
const referenceSw = await readFile(path.join(REFERENCE, "sw.js"), "utf8");
const referenceId = releaseId && referenceSw.includes(releaseId) ? releaseId : (referenceSw.match(/mxn[a-z0-9]{4,8}/) ?? [""])[0];
if (!releaseId || !referenceId) throw new Error(`无法确定构建标识：release=${releaseId} reference=${referenceId}`);

const buildIds = [...new Set([releaseId, referenceId])];
const assetPattern = /assets\/index-[A-Za-z0-9_-]{8,}\.(js|css)/g;

function normalize(text) {
  let out = text;
  for (const id of buildIds) out = out.split(id).join("<BUILD_ID>");
  return out.replace(assetPattern, (_all, ext) => `assets/index-<HASH>.${ext}`);
}

function logicalName(rel) {
  const match = rel.match(/^assets\/index-[A-Za-z0-9_-]{8,}\.(js|css)$/);
  return match ? `assets/index-<HASH>.${match[1]}` : rel;
}

const referenceByLogical = new Map();
for (const rel of referenceFiles) {
  const key = logicalName(rel);
  if (referenceByLogical.has(key)) throw new Error(`参考构建存在重复逻辑文件：${key}`);
  referenceByLogical.set(key, rel);
}
const packageByLogical = new Map();
for (const rel of packageFiles) {
  const key = logicalName(rel);
  if (packageByLogical.has(key)) throw new Error(`发行包存在重复逻辑文件：${key}`);
  packageByLogical.set(key, rel);
}

const missing = [...referenceByLogical.keys()].filter((key) => !packageByLogical.has(key));
const extra = [...packageByLogical.keys()].filter((key) => !referenceByLogical.has(key));
if (missing.length || extra.length) {
  throw new Error(`文件集合无法对应：缺少 ${missing.join(",") || "-"}；多出 ${extra.join(",") || "-"}`);
}

const rows = [];
for (const [key, referenceRel] of referenceByLogical) {
  const packageRel = packageByLogical.get(key);
  const [a, b] = await Promise.all([
    readFile(path.join(REFERENCE, referenceRel)),
    readFile(path.join(PACKAGE, packageRel)),
  ]);
  const rawEqual = a.equals(b);
  const normalizedEqual = normalize(a.toString("utf8")) === normalize(b.toString("utf8"));
  rows.push({
    logical: key,
    reference: referenceRel,
    packaged: packageRel,
    bytes: a.length,
    rawEqual,
    normalizedEqual,
    rawDiffersOnlyByIdentity: !rawEqual && normalizedEqual,
  });
}

const mismatched = rows.filter((row) => !row.normalizedEqual);
const rawDifferent = rows.filter((row) => !row.rawEqual);
const identityOnly = rows.filter((row) => row.rawDiffersOnlyByIdentity);

const report = {
  release: path.relative(ROOT, RELEASE).replaceAll("\\", "/"),
  reference: path.relative(ROOT, REFERENCE).replaceAll("\\", "/"),
  releaseBuildId: releaseId,
  referenceBuildId: referenceId,
  files: rows.length,
  rawDifferent: rawDifferent.map((row) => row.logical),
  identityOnlyDifference: identityOnly.map((row) => row.logical),
  normalizedMismatch: mismatched.map((row) => row.logical),
  rows,
  verdict: mismatched.length === 0 ? "PASS" : "FAIL",
};

await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(OUT, `${JSON.stringify(report, null, 2)}\n`, "utf8");

console.log(
  `[${report.verdict}] 文件 ${report.files}；原始不同 ${rawDifferent.length}（仅构建标识不同 ${identityOnly.length}）；归一化不一致 ${mismatched.length}`,
);
if (mismatched.length) {
  for (const row of mismatched) console.error(`  - ${row.logical}`);
  process.exitCode = 1;
}
