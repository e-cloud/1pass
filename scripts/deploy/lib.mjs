/**
 * OnePass 正式发布资格与版本策略（纯逻辑，可单元测试）。
 *
 * 本模块不读取环境变量、不访问网络；调用方（verify-release.mjs / github.mjs）
 * 负责可信上下文、API 请求与文件系统读取。所有异常均为拒绝发布。
 */
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export const CI_WORKFLOW_PATH = ".github/workflows/ci.yml";
export const CI_WORKFLOW_FILE = "ci.yml";
export const CI_WORKFLOW_NAME = "CI";
// 兼容仓库既有的 vX.Y.Z 发布标签；v 只作为标签前缀，不参与版本比较。
export const RELEASE_TAG_PATTERN = "^(?:v)?(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$";
export const RELEASE_TAG_RE = new RegExp(RELEASE_TAG_PATTERN, "u");
export const RELEASE_METADATA_MAX_BYTES = 1024 * 1024;
export const MAX_ARTIFACT_FILES = 5000;
export const MAX_ARTIFACT_BYTES = 256 * 1024 * 1024;
export const MAX_ARTIFACT_FILE_BYTES = 64 * 1024 * 1024;
export const REQUIRED_CI_JOBS = Object.freeze([
  { key: "static", name: "static（类型检查 / 完整性 / 供应链）" },
  { key: "vectors", name: "vectors（参考实现黄金向量 / 边界 / KAT）" },
  { key: "build", name: "build（v1 + v0 + 根入口）" },
  { key: "e2e", name: "e2e（v1 PWA + 统一入口，真实 Chrome 内核）" },
  { key: "prod", name: "prod（生产构建冒烟 / 静态托管 / 跨版本更新）" },
]);

const FORBIDDEN_ARTIFACT_EXTENSIONS = /\.(map|pem|key|p12|pfx|crt)$/i;
function fail(message) {
  throw new Error(message);
}

function assertPositiveInteger(value, label) {
  if (!Number.isInteger(value) || value < 1) fail(`${label} 不是正整数：${JSON.stringify(value)}`);
  return value;
}

export function assertCommitSha(value, label = "commit") {
  if (typeof value !== "string" || !/^[0-9a-f]{40}$/.test(value)) {
    fail(`${label} 不是完整的小写 40 位提交 SHA：${JSON.stringify(value)}`);
  }
  return value;
}

export function assertRepositoryFullName(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) {
    fail(`repository 名称格式非法：${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * 校验 CI workflow 路径。官方 API 的 run.path 示例为
 * `owner/repo/.github/workflows/ci.yml@ref`，真实响应也可能不带前缀/后缀。
 */
export function normalizeWorkflowPath(rawPath, repository) {
  assertRepositoryFullName(repository);
  if (typeof rawPath !== "string" || rawPath.length === 0) {
    fail(`workflow 路径缺失或不是字符串：${JSON.stringify(rawPath)}`);
  }
  let normalized = rawPath;
  const at = normalized.lastIndexOf("@");
  if (at !== -1) normalized = normalized.slice(0, at);
  const prefix = `${repository}/`;
  if (normalized.startsWith(prefix)) normalized = normalized.slice(prefix.length);
  if (normalized !== CI_WORKFLOW_PATH) {
    fail(`workflow 路径 ${JSON.stringify(rawPath)} 不是 ${CI_WORKFLOW_PATH}`);
  }
  return normalized;
}

/** 严格校验发布标签：可选的 v 前缀 + MAJOR.MINOR.PATCH，纯 ASCII 数字，无空白/换行。 */
export function assertReleaseTag(tag) {
  if (typeof tag !== "string" || tag.length === 0 || tag.length > 128) {
    fail(`非法正式版本标签：${JSON.stringify(tag)}（要求 [v]MAJOR.MINOR.PATCH）`);
  }
  const match = RELEASE_TAG_RE.exec(tag);
  if (!match || match[0] !== tag) {
    fail(`非法正式版本标签：${JSON.stringify(tag)}（要求 [v]MAJOR.MINOR.PATCH）`);
  }
  return tag;
}

/** 实际版本号（不带 v 前缀），用于 build-meta.version 与数值比较。 */
export function releaseVersionFromTag(tag) {
  const releaseTag = assertReleaseTag(tag);
  return releaseTag.startsWith("v") ? releaseTag.slice(1) : releaseTag;
}

/** 实际标签必须真实存在；若 CI 由同版本的另一标签名触发，给出明确诊断。 */
export function assertReleaseTagExists(tagCommit, { tag, runHeadBranch = null }) {
  if (tagCommit !== null) return tagCommit;
  const sameVersion =
    typeof runHeadBranch === "string" &&
    isReleaseTag(runHeadBranch) &&
    compareReleaseVersions(runHeadBranch, tag) === 0;
  const hint = sameVersion
    ? `；CI run 由实际标签 ${JSON.stringify(runHeadBranch)} 触发，请使用该标签名`
    : "";
  fail(
    `正式标签 ${tag} 不存在${hint}；请核对仓库中的实际标签名，Deploy 要求输入标签与 Git tag、CI run.head_branch 完全一致`,
  );
}

export function isReleaseTag(value) {
  try {
    assertReleaseTag(value);
    return true;
  } catch {
    return false;
  }
}

export function parseReleaseVersion(tag) {
  const version = releaseVersionFromTag(tag);
  const [major, minor, patch] = version.split(".").map((part) => BigInt(part));
  return { major, minor, patch };
}

/** 按数值语义比较 MAJOR/MINOR/PATCH（忽略可选的 v 前缀），返回 -1 / 0 / 1。 */
export function compareReleaseVersions(left, right) {
  const a = parseReleaseVersion(left);
  const b = parseReleaseVersion(right);
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] < b[key]) return -1;
    if (a[key] > b[key]) return 1;
  }
  return 0;
}

export function assertRunId(value) {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || !/^[1-9][0-9]{0,19}$/.test(text)) {
    fail(`CI run ID 非法：${JSON.stringify(value)}`);
  }
  const numeric = Number(text);
  if (!Number.isSafeInteger(numeric)) fail(`CI run ID 超出安全整数范围：${JSON.stringify(value)}`);
  return numeric;
}

export function assertMasterRef(ref) {
  if (ref !== "refs/heads/master") {
    fail(`Deploy workflow 只能从 master 运行（当前 ref=${JSON.stringify(ref)}）`);
  }
  return ref;
}

/**
 * 根据事件上下文判断是否属于候选发布，以及绑定哪种触发模式。
 * 非正式发布候选返回 { mode:"auto", skip: string }；格式/上下文异常直接抛出。
 */
export function classifyTrigger({ eventName, ref, repository, event, inputs = {} }) {
  assertRepositoryFullName(repository);
  if (eventName === "workflow_run") {
    assertMasterRef(ref);
    if (!event || typeof event !== "object") fail("workflow_run 事件载荷缺失");
    const upstream = event.workflow_run;
    if (!upstream || typeof upstream !== "object") fail("workflow_run 载荷缺少 workflow_run 对象");
    if (event.repository?.full_name !== repository) {
      fail(`上游事件仓库 ${JSON.stringify(event.repository?.full_name)} 与当前仓库 ${repository} 不一致`);
    }
    const eventRepoId = assertPositiveInteger(event.repository?.id, "workflow_run.repository.id");
    if (upstream.event !== "push") return { mode: "auto", skip: `上游 CI 事件不是 push（event=${upstream.event}）` };
    if (upstream.status !== "completed") return { mode: "auto", skip: `上游 CI 尚未完成（status=${upstream.status}）` };
    if (upstream.conclusion !== "success") {
      return { mode: "auto", skip: `上游 CI 结论不是 success（conclusion=${upstream.conclusion}）` };
    }
    if (
      upstream.head_repository?.full_name !== repository ||
      upstream.head_repository?.id !== eventRepoId
    ) {
      return { mode: "auto", skip: `上游 CI 的 head_repository 与当前仓库不一致（fork/跨仓库）` };
    }
    if (!isReleaseTag(upstream.head_branch)) {
      return { mode: "auto", skip: `上游 CI 的 head_branch 不是正式版本标签（${JSON.stringify(upstream.head_branch)}）` };
    }
    normalizeWorkflowPath(upstream.path, repository);
    if (!Number.isInteger(upstream.id) || upstream.id < 1) {
      fail(`上游 workflow_run.id 非法：${JSON.stringify(upstream.id)}`);
    }
    const attempt = assertPositiveInteger(upstream.run_attempt, "workflow_run.run_attempt");
    if (attempt !== 1) {
      return { mode: "auto", skip: `CI 重新运行 attempt=${attempt} 不自动部署；请使用手动部署指定 run ID` };
    }
    assertCommitSha(upstream.head_sha, "workflow_run.head_sha");
    return {
      mode: "auto",
      tag: upstream.head_branch,
      runId: upstream.id,
      attempt,
      commit: upstream.head_sha,
    };
  }
  if (eventName === "workflow_dispatch") {
    assertMasterRef(ref);
    const tag = assertReleaseTag(inputs.tag);
    const runId = assertRunId(inputs.run_id);
    return {
      mode: "manual",
      tag,
      runId,
      attempt: null,
      commit: null,
    };
  }
  fail(`不支持的 Deploy 触发事件：${JSON.stringify(eventName)}`);
}

/** 校验 CI run 可信元数据；expected.attempt 为空表示手动模式，绑定 run 当前 attempt。 */
export function validateRunForRelease({ run, repo, expected }) {
  if (!run || typeof run !== "object") fail("CI run API 响应缺失");
  if (!repo || typeof repo !== "object") fail("repository API 响应缺失");
  const tag = assertReleaseTag(expected.tag);
  const runId = assertPositiveInteger(expected.runId, "runId");
  if (run.id !== runId) fail(`CI run.id=${JSON.stringify(run.id)} 与期望 ${runId} 不一致`);
  normalizeWorkflowPath(run.path, repo.full_name);
  if (run.event !== "push") fail(`CI run.event 不是 push：${JSON.stringify(run.event)}`);
  if (run.status !== "completed") fail(`CI run 尚未完成：status=${JSON.stringify(run.status)}`);
  if (run.conclusion !== "success") fail(`CI run 结论不是 success：${JSON.stringify(run.conclusion)}`);
  if (run.repository?.id !== repo.id) fail("CI run.repository 与当前仓库不一致");
  if (run.head_repository?.id !== repo.id) fail("CI run.head_repository 与当前仓库不一致");
  if (run.head_branch !== tag) {
    const sameVersion =
      typeof run.head_branch === "string" &&
      isReleaseTag(run.head_branch) &&
      compareReleaseVersions(run.head_branch, tag) === 0;
    const hint = sameVersion
      ? `（同名版本的实际标签是 ${run.head_branch}，发布标签必须与 CI run.head_branch 及 Git tag 完全一致）`
      : "";
    fail(`CI run.head_branch=${JSON.stringify(run.head_branch)} 与标签 ${tag} 不一致${hint}`);
  }
  const commit = assertCommitSha(run.head_sha, "run.head_sha");
  if (expected.commit != null && commit !== expected.commit) {
    fail(`CI run.head_sha=${commit} 与期望提交 ${expected.commit} 不一致`);
  }
  const attempt = assertPositiveInteger(run.run_attempt, "run.run_attempt");
  if (expected.attempt != null && attempt !== expected.attempt) {
    fail(`CI run_attempt=${attempt} 不是事件绑定的 attempt=${expected.attempt}`);
  }
  return { attempt, commit };
}

/**
 * 校验指定 attempt 下的五个必要 job。
 * 部分重跑时，未重跑的 job 会保留旧 attempt（run_attempt 小于当前 attempt），必须拒绝。
 */
export function validateRequiredJobs({ jobs, runId, attempt, commit }) {
  if (!Array.isArray(jobs)) fail("CI jobs API 响应不是数组");
  const checked = [];
  for (const required of REQUIRED_CI_JOBS) {
    const matches = jobs.filter((job) => job && job.name === required.name);
    if (matches.length === 0) fail(`缺少必要 CI job：${required.name}`);
    if (matches.length > 1) fail(`必要 CI job 不唯一：${required.name}（${matches.length} 个）`);
    for (const job of matches) {
      if (job.run_id !== runId) fail(`必要 CI job 不属于 run ${runId}：${required.name}`);
      if (job.head_sha !== commit) fail(`必要 CI job 提交不匹配：${required.name}`);
      if (job.run_attempt !== attempt) {
        fail(
          `必要 CI job 未在 attempt ${attempt} 完整重跑：${required.name}（job.run_attempt=${JSON.stringify(job.run_attempt)}）`,
        );
      }
      if (job.status !== "completed" || job.conclusion !== "success") {
        fail(
          `必要 CI job 未成功：${required.name}（status=${JSON.stringify(job.status)}, conclusion=${JSON.stringify(job.conclusion)}）`,
        );
      }
    }
    checked.push(required.name);
  }
  return checked;
}

/** 从 CI run 的 artifact 列表中按唯一名称选择并校验来源。 */
export function selectDistArtifact({ artifacts, expected }) {
  if (!Array.isArray(artifacts)) fail("CI artifacts API 响应不是数组");
  const runId = assertPositiveInteger(expected.runId, "runId");
  const attempt = assertPositiveInteger(expected.attempt, "attempt");
  assertCommitSha(expected.commit, "expected.commit");
  const tag = assertReleaseTag(expected.tag);
  const repoId = assertPositiveInteger(expected.repoId, "repoId");
  const expectedName = `dist-${runId}-${attempt}`;
  const matches = artifacts.filter((artifact) => artifact && artifact.name === expectedName);
  if (matches.length === 0) fail(`未找到本次 attempt 的发布产物 artifact：${expectedName}`);
  if (matches.length > 1) fail(`发布产物 artifact 名称不唯一：${expectedName}（${matches.length} 个）`);
  const artifact = matches[0];
  assertPositiveInteger(artifact.id, "artifact.id");
  if (artifact.expired !== false) fail(`发布产物 artifact 已过期或状态未知：${expectedName}`);
  if (typeof artifact.digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(artifact.digest)) {
    fail(`发布产物 artifact 缺少合法 digest：${JSON.stringify(artifact.digest)}`);
  }
  const wr = artifact.workflow_run;
  if (!wr || typeof wr !== "object") fail("发布产物 artifact 缺少 workflow_run 来源信息");
  if (wr.id !== runId) fail(`artifact 来源 run.id=${JSON.stringify(wr.id)} 与 ${runId} 不一致`);
  if (wr.head_sha !== expected.commit) fail(`artifact 来源提交 ${JSON.stringify(wr.head_sha)} 与 ${expected.commit} 不一致`);
  if (wr.head_branch !== tag) fail(`artifact 来源分支/标签 ${JSON.stringify(wr.head_branch)} 与 ${tag} 不一致`);
  if (wr.repository_id !== repoId || wr.head_repository_id !== repoId) {
    fail("artifact 来源仓库与当前仓库不一致");
  }
  return artifact;
}

/** 校验 build-meta.json 中的构建版本与可信 CI 来源字段。 */
export function validateBuildMetaForRelease(meta, expected) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) fail("build-meta.json 不是对象");
  const tag = assertReleaseTag(expected.tag);
  const version = releaseVersionFromTag(tag);
  if (meta.version !== version) {
    fail(`构建版本 ${JSON.stringify(meta.version)} 与发布标签版本 ${version}（${tag}）不一致`);
  }
  if (!Number.isInteger(meta.schemaVersion) || meta.schemaVersion < 2) {
    fail(`build-meta schemaVersion 非法：${JSON.stringify(meta.schemaVersion)}`);
  }
  const source = meta.source;
  if (!source || typeof source !== "object") fail("build-meta 缺少 CI source 字段");
  assertCommitSha(source.commit, "build-meta source.commit");
  if (source.commit !== expected.commit) {
    fail(`build-meta source.commit=${source.commit} 与目标提交 ${expected.commit} 不一致`);
  }
  if (source.ref !== `refs/tags/${tag}`) fail(`build-meta source.ref=${JSON.stringify(source.ref)} 与 refs/tags/${tag} 不一致`);
  if (source.event !== "push") fail(`build-meta source.event=${JSON.stringify(source.event)} 不是 push`);
  if (source.repository !== expected.repository) {
    fail(`build-meta source.repository=${JSON.stringify(source.repository)} 与 ${expected.repository} 不一致`);
  }
  if (typeof source.runId !== "string" || source.runId !== String(expected.runId)) {
    fail(`build-meta source.runId=${JSON.stringify(source.runId)} 与 ${expected.runId} 不一致`);
  }
  if (source.runAttempt !== expected.runAttempt) {
    fail(`build-meta source.runAttempt=${JSON.stringify(source.runAttempt)} 与 ${expected.runAttempt} 不一致`);
  }
  return meta;
}

/**
 * 标签与 CI run 提交的联合判定（纯逻辑）。
 * - 自动模式找不到 tag：普通分支名恰好为 1.0.0 或标签已删除，安全跳过；
 * - 手动模式找不到 tag：拒绝；
 * - tag 存在但指向其他提交：拒绝（标签被移动或 CI 与标签不一致）。
 */
export function evaluateTagCommit({ mode, tag, tagCommit, runCommit }) {
  if (mode !== "auto" && mode !== "manual") fail(`未知发布模式：${JSON.stringify(mode)}`);
  const releaseTag = assertReleaseTag(tag);
  const runSha = assertCommitSha(runCommit, "runCommit");
  if (tagCommit === null || tagCommit === undefined) {
    if (mode === "auto") return { skip: `未找到正式标签 refs/tags/${releaseTag}，不部署` };
    fail(`正式标签不存在：${releaseTag}`);
  }
  assertCommitSha(tagCommit, "tagCommit");
  if (tagCommit !== runSha) {
    fail(`正式标签 ${releaseTag} 指向 ${tagCommit}，与 CI 提交 ${runSha} 不一致`);
  }
  return { commit: tagCommit };
}

/**
 * GitHub API 不提供 CI run 的完整原始 ref。若同名分支与正式标签指向同一提交，
 * 自动模式无法区分触发来源，必须保守拒绝；手动模式仍由 artifact 的 source.ref 校验兜底。
 */
export function assertAutoTriggerNotAmbiguous({ mode, tag, branchRef, commit }) {
  if (mode !== "auto") return;
  const releaseTag = assertReleaseTag(tag);
  const runCommit = assertCommitSha(commit, "commit");
  if (branchRef === null || branchRef === undefined) return;
  if (typeof branchRef !== "object") fail("branch ref API 响应缺失");
  if (branchRef.ref !== `refs/heads/${releaseTag}`) {
    fail(`branch ref 名称不匹配：${JSON.stringify(branchRef.ref)}`);
  }
  if (branchRef.object?.sha === runCommit) {
    fail(
      `同名分支 refs/heads/${releaseTag} 与标签 refs/tags/${releaseTag} 指向同一提交 ${runCommit}，` +
        "无法确认 CI 由标签推送触发；拒绝自动部署，请确认来源后使用手动部署",
    );
  }
}

/** 从标签名列表中找出数值最高的合法正式版本标签；非法标签忽略。 */
export function highestReleaseTag(tagNames) {
  if (!Array.isArray(tagNames)) fail("标签列表不是数组");
  let highest = null;
  const byVersion = new Map();
  for (const name of tagNames) {
    if (typeof name !== "string" || !isReleaseTag(name)) continue;
    const version = releaseVersionFromTag(name);
    const existing = byVersion.get(version);
    if (existing !== undefined && existing !== name) {
      fail(`发布版本 ${version} 存在多个标签：${existing} 与 ${name}；请先解决标签歧义`);
    }
    byVersion.set(version, name);
    if (highest === null || compareReleaseVersions(name, highest) > 0) highest = name;
  }
  return highest;
}

/** 目标版本只能对应一个实际标签，避免 v 前缀与无前缀标签并存造成歧义。 */
export function assertUniqueReleaseTagForVersion(tagNames, tag) {
  if (!Array.isArray(tagNames)) fail("标签列表不是数组");
  const target = assertReleaseTag(tag);
  const version = releaseVersionFromTag(target);
  const matches = tagNames.filter(
    (name) => typeof name === "string" && isReleaseTag(name) && releaseVersionFromTag(name) === version,
  );
  if (matches.length > 1) {
    fail(`发布版本 ${version} 存在多个标签：${matches.join("、")}；请先解决标签歧义`);
  }
  if (matches.length === 1 && matches[0] !== target) {
    fail(`发布版本 ${version} 的实际标签是 ${matches[0]}，与目标标签 ${target} 不一致`);
  }
  return target;
}

/**
 * 自动部署只允许当前最高正式标签；手动部署不比较最高标签（用于补发与回滚）。
 * 返回 { action: "proceed" | "skip", reason }。
 */
export function evaluateHighestTagPolicy({ mode, tag, tagNames }) {
  if (mode !== "auto" && mode !== "manual") fail(`未知发布模式：${JSON.stringify(mode)}`);
  const target = assertReleaseTag(tag);
  if (mode === "manual") return { action: "proceed", reason: "manual" };
  const highest = highestReleaseTag(tagNames);
  if (highest === null) fail(`未找到合法正式版本标签（目标 ${target}）`);
  const comparison = compareReleaseVersions(target, highest);
  if (comparison < 0) {
    return {
      action: "skip",
      reason: `目标版本 ${target} 低于当前最高正式标签 ${highest}，跳过自动部署`,
    };
  }
  if (comparison > 0) fail(`标签列表未包含更高的目标标签 ${target}（当前最高 ${highest}）`);
  return { action: "proceed", reason: "highest-release-tag" };
}

function walkArtifact(root) {
  const files = [];
  let totalBytes = 0;
  const visit = (dir, rel) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const childAbs = path.join(dir, entry.name);
      const stat = lstatSync(childAbs);
      if (stat.isSymbolicLink()) fail(`发布产物包含符号链接：${childRel}`);
      if (stat.isDirectory()) {
        if (entry.name.startsWith(".")) fail(`发布产物包含隐藏目录：${childRel}`);
        visit(childAbs, childRel);
        continue;
      }
      if (!stat.isFile()) fail(`发布产物包含不支持的文件类型：${childRel}`);
      if (entry.name.startsWith(".")) fail(`发布产物包含隐藏文件：${childRel}`);
      if (stat.nlink > 1) fail(`发布产物包含硬链接：${childRel}`);
      if (FORBIDDEN_ARTIFACT_EXTENSIONS.test(entry.name)) fail(`发布产物包含禁止文件：${childRel}`);
      if (stat.size > MAX_ARTIFACT_FILE_BYTES) fail(`发布产物单文件过大：${childRel}`);
      if (files.length + 1 > MAX_ARTIFACT_FILES) fail("发布产物文件数量超过安全上限");
      totalBytes += stat.size;
      if (totalBytes > MAX_ARTIFACT_BYTES) fail("发布产物总大小超过安全上限");
      files.push(childRel);
    }
  };
  visit(root, "");
  files.sort();
  return { files, totalBytes };
}

/**
 * 部署前轻量目录检查：基于真实构建契约，不硬编码文件总数；不执行产物内脚本。
 */
export function validateArtifactDirectory(dir, expected) {
  let rootStat;
  try {
    rootStat = lstatSync(dir);
  } catch {
    fail(`发布产物目录不存在：${dir}`);
  }
  if (!rootStat.isDirectory()) fail(`发布产物路径不是目录：${dir}`);
  const { files, totalBytes } = walkArtifact(dir);
  const fileSet = new Set(files);
  const requireFile = (rel) => {
    if (!fileSet.has(rel)) fail(`发布产物缺少必要文件：${rel}`);
  };
  for (const rel of ["index.html", "styles.css", "app.js", "build-meta.json", "pwa.html", "favicon.ico"]) {
    requireFile(rel);
  }
  if (fileSet.has("sw.js")) fail("发布产物根目录不应存在 sw.js");
  for (const rel of ["v0/index.html", "v0/sw.js", "v0/pwa.html"]) requireFile(rel);
  for (const rel of [
    "v1/index.html",
    "v1/sw.js",
    "v1/site.webmanifest",
    "v1/favicon.ico",
    "v1/favicon-16x16.png",
    "v1/favicon-32x32.png",
    "v1/apple-touch-icon.png",
    "v1/android-chrome-192x192.png",
    "v1/android-chrome-512x512.png",
    "v1/logo.svg",
  ]) {
    requireFile(rel);
  }
  if (!files.some((file) => /^v1\/assets\/worker-[^/]+\.js$/.test(file))) fail("v1 缺少 worker 脚本");
  if (!files.some((file) => /^v1\/assets\/simd-[^/]+\.wasm$/.test(file))) fail("v1 缺少 SIMD WASM");
  if (!files.some((file) => /^v1\/assets\/no-simd-[^/]+\.wasm$/.test(file))) fail("v1 缺少非 SIMD WASM");
  if (!files.some((file) => /^v1\/assets\/index-[^/]+\.js$/.test(file))) fail("v1 缺少主脚本");
  if (!files.some((file) => /^v1\/assets\/index-[^/]+\.css$/.test(file))) fail("v1 缺少样式");

  const metaPath = path.join(dir, "build-meta.json");
  let metaText;
  try {
    metaText = readFileSync(metaPath, "utf8");
  } catch {
    fail("无法读取 build-meta.json");
  }
  if (Buffer.byteLength(metaText, "utf8") > RELEASE_METADATA_MAX_BYTES) fail("build-meta.json 过大");
  let meta;
  try {
    meta = JSON.parse(metaText);
  } catch {
    fail("build-meta.json 不是合法 JSON");
  }
  validateBuildMetaForRelease(meta, expected);
  return { fileCount: files.length, totalBytes, meta };
}

const sleepDefault = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 部署后轻量探测：根、v1、v0 可访问，公开 build-meta 与目标版本/提交/run 一致。
 * 允许 CDN 传播延迟，有限次数重试；失败时抛出约定的提示语。
 */
export async function probePublishedSite({
  baseUrl,
  expected,
  fetchImpl = fetch,
  timeoutMs = 600000,
  intervalMs = 20000,
  requestTimeoutMs = 10000,
  sleepImpl = sleepDefault,
  now = () => Date.now(),
}) {
  const tag = assertReleaseTag(expected.tag);
  assertCommitSha(expected.commit, "expected.commit");
  assertPositiveInteger(expected.runId, "expected.runId");
  assertPositiveInteger(expected.runAttempt, "expected.runAttempt");
  assertRepositoryFullName(expected.repository);
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    fail(`部署 URL 非法：${JSON.stringify(baseUrl)}`);
  }
  if (base.protocol !== "https:") fail(`部署 URL 必须为 HTTPS：${baseUrl}`);
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  const deadline = now() + timeoutMs;
  let attempt = 0;
  let lastDetail = "尚未探测";
  while (true) {
    attempt += 1;
    const stamp = now();
    const checkUrl = (rel) => {
      const url = new URL(rel, base);
      url.searchParams.set("__release_probe", String(stamp));
      return url;
    };
    const fetchText = async (rel) => {
      const response = await fetchImpl(checkUrl(rel), {
        headers: { "Cache-Control": "no-cache", Pragma: "no-cache", "User-Agent": "onepass-release-probe" },
        redirect: "follow",
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      return response;
    };
    const failures = [];
    try {
      for (const rel of ["", "v1/", "v0/"]) {
        const response = await fetchText(rel);
        const body = await response.arrayBuffer();
        if (response.status !== 200 || body.byteLength === 0) {
          failures.push(`${rel || "root"} HTTP ${response.status}/${body.byteLength}B`);
        }
      }
      if (failures.length === 0) {
        const response = await fetchText("build-meta.json");
        const body = await response.text();
        if (response.status !== 200) {
          failures.push(`build-meta.json HTTP ${response.status}`);
        } else if (Buffer.byteLength(body, "utf8") > RELEASE_METADATA_MAX_BYTES) {
          failures.push("build-meta.json 过大");
        } else {
          let meta;
          try {
            meta = JSON.parse(body);
          } catch {
            failures.push("build-meta.json 不是合法 JSON");
          }
          if (meta) {
            try {
              validateBuildMetaForRelease(meta, {
                tag,
                commit: expected.commit,
                runId: expected.runId,
                runAttempt: expected.runAttempt,
                repository: expected.repository,
              });
            } catch (error) {
              failures.push(error.message);
            }
          }
        }
      }
    } catch (error) {
      failures.push(`请求异常：${error?.message ?? String(error)}`);
    }
    if (failures.length === 0) {
  return { attempts: attempt, url: base.href, version: releaseVersionFromTag(tag) };
    }
    lastDetail = failures.join("; ");
    if (now() >= deadline) {
      fail(`Deployment completed, post-deployment verification failed. 探测 ${attempt} 次未通过：${lastDetail}`);
    }
    await sleepImpl(intervalMs);
  }
}
