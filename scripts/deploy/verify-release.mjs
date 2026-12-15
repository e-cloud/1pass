#!/usr/bin/env node
/**
 * 正式发布资格、产物完整性与上线探测 CLI。
 *
 * 只使用当前可信 master 上的本脚本；不执行待部署产物中的任何脚本。
 * 输入全部来自环境变量（避免把 tag / run ID 拼进 shell），输出写入 GITHUB_OUTPUT。
 *
 * 用法：
 *   node scripts/deploy/verify-release.mjs prepare
 *   node scripts/deploy/verify-release.mjs verify-artifact <artifact-dir>
 *   node scripts/deploy/verify-release.mjs final-check
 *   node scripts/deploy/verify-release.mjs post-deploy
 */
import { appendFileSync, readFileSync } from "node:fs";
import process from "node:process";
import {
  assertCommitSha,
  assertMasterRef,
  assertReleaseTag,
  assertReleaseTagExists,
  assertRepositoryFullName,
  assertRunId,
  assertAutoTriggerNotAmbiguous,
  assertUniqueReleaseTagForVersion,
  classifyTrigger,
  evaluateTagCommit,
  evaluateHighestTagPolicy,
  probePublishedSite,
  selectDistArtifact,
  validateArtifactDirectory,
  validateRequiredJobs,
  validateRunForRelease,
} from "./lib.mjs";
import {
  assertCommitInMaster,
  createGitHubClient,
  resolveTagCommit,
} from "./github.mjs";

function requireEnv(name) {
  const value = process.env[name];
  if (typeof value !== "string" || value.length === 0) throw new Error(`缺少环境变量 ${name}`);
  return value;
}

function sanitizeOutput(value) {
  return String(value).replace(/[\r\n]+/g, " ").slice(0, 2000);
}

function setOutput(name, value) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`非法 output 名称：${name}`);
  const text = sanitizeOutput(value);
  const outputFile = process.env.GITHUB_OUTPUT;
  if (outputFile) appendFileSync(outputFile, `${name}=${text}\n`, "utf8");
  console.log(`[release] output ${name}=${text}`);
}

function skip(reason) {
  console.log(`[release] SKIP: ${reason}`);
  setOutput("should-deploy", "false");
  setOutput("skip-reason", reason);
}

function parsePositiveIntegerEnv(name) {
  const raw = requireEnv(name);
  if (!/^[1-9][0-9]*$/.test(raw)) throw new Error(`${name} 不是正整数：${JSON.stringify(raw)}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new Error(`${name} 超出安全整数范围`);
  return value;
}

function createClient(repository) {
  return createGitHubClient({
    token: requireEnv("GITHUB_TOKEN"),
    repository,
    apiBase: process.env.GITHUB_API_URL || "https://api.github.com",
  });
}

function validateRepo(repo, expectedFullName) {
  if (!repo || typeof repo !== "object") throw new Error("repository API 响应缺失");
  if (repo.full_name !== expectedFullName) {
    throw new Error(`repository API 返回 ${JSON.stringify(repo.full_name)}，与 ${expectedFullName} 不一致`);
  }
  if (repo.default_branch !== "master") {
    throw new Error(`仓库默认分支为 ${JSON.stringify(repo.default_branch)}，要求 master`);
  }
  if (!Number.isInteger(repo.id) || repo.id < 1) throw new Error("repository id 非法");
  return repo;
}

async function prepare() {
  const eventName = requireEnv("GITHUB_EVENT_NAME");
  const ref = requireEnv("GITHUB_REF");
  const repository = assertRepositoryFullName(requireEnv("GITHUB_REPOSITORY"));
  let event;
  try {
    event = JSON.parse(readFileSync(requireEnv("GITHUB_EVENT_PATH"), "utf8"));
  } catch {
    throw new Error("无法读取或解析 GitHub 事件载荷");
  }
  const inputs =
    eventName === "workflow_dispatch"
      ? {
          tag: process.env.INPUT_TAG ?? "",
          run_id: process.env.INPUT_RUN_ID ?? "",
        }
      : {};
  const trigger = classifyTrigger({ eventName, ref, repository, event, inputs });
  if (trigger.skip) {
    skip(trigger.skip);
    return;
  }
  const client = createClient(repository);
  const repo = validateRepo(await client.getRepository(), repository);
  const run = await client.getRun(trigger.runId);
  const tagCommit = await resolveTagCommit(client, trigger.tag);
  assertReleaseTagExists(tagCommit, { tag: trigger.tag, runHeadBranch: run?.head_branch });
  const bound = validateRunForRelease({
    run,
    repo,
    expected: { tag: trigger.tag, runId: trigger.runId, attempt: trigger.attempt, commit: trigger.commit },
  });
  const tagOutcome = evaluateTagCommit({
    mode: trigger.mode,
    tag: trigger.tag,
    tagCommit,
    runCommit: bound.commit,
  });
  if (tagOutcome.skip) {
    skip(tagOutcome.skip);
    return;
  }
  const branchRef = trigger.mode === "auto" ? await client.getBranchRef(trigger.tag) : null;
  assertAutoTriggerNotAmbiguous({
    mode: trigger.mode,
    tag: trigger.tag,
    branchRef,
    commit: bound.commit,
  });
  await assertCommitInMaster(client, bound.commit);
  const jobs = await client.getAttemptJobs(trigger.runId, bound.attempt);
  validateRequiredJobs({ jobs, runId: trigger.runId, attempt: bound.attempt, commit: bound.commit });
  const artifacts = await client.getRunArtifacts(trigger.runId);
  const artifact = selectDistArtifact({
    artifacts,
    expected: {
      runId: trigger.runId,
      attempt: bound.attempt,
      commit: bound.commit,
      tag: trigger.tag,
      repoId: repo.id,
    },
  });
  setOutput("should-deploy", "true");
  setOutput("tag", trigger.tag);
  setOutput("commit", bound.commit);
  setOutput("run-id", String(trigger.runId));
  setOutput("run-attempt", String(bound.attempt));
  setOutput("artifact-id", String(artifact.id));
  setOutput("artifact-digest", artifact.digest);
  setOutput("mode", trigger.mode);
  console.log(
    `[release] READY mode=${trigger.mode} version=${trigger.tag} commit=${bound.commit} run=${trigger.runId}/${bound.attempt} artifact=${artifact.id} (${artifact.name})`,
  );
}

async function verifyArtifact() {
  const dir = process.argv[3] || "deploy/artifact";
  const repository = assertRepositoryFullName(requireEnv("TARGET_REPOSITORY"));
  const tag = assertReleaseTag(requireEnv("TARGET_TAG"));
  const commit = assertCommitSha(requireEnv("TARGET_COMMIT"));
  const runId = assertRunId(requireEnv("TARGET_RUN_ID"));
  const runAttempt = parsePositiveIntegerEnv("TARGET_RUN_ATTEMPT");
  const summary = validateArtifactDirectory(dir, { tag, commit, runId, runAttempt, repository });
  console.log(
    `[release] artifact OK: ${summary.fileCount} files / ${summary.totalBytes} bytes · version=${summary.meta.version} build=${summary.meta.buildId} v1=${summary.meta.v1BuildId}`,
  );
}

async function finalCheck() {
  assertMasterRef(requireEnv("GITHUB_REF"));
  const repository = assertRepositoryFullName(requireEnv("TARGET_REPOSITORY"));
  const tag = assertReleaseTag(requireEnv("TARGET_TAG"));
  const commit = assertCommitSha(requireEnv("TARGET_COMMIT"));
  const mode = requireEnv("TARGET_MODE");
  if (mode !== "auto" && mode !== "manual") throw new Error(`TARGET_MODE 非法：${JSON.stringify(mode)}`);
  const client = createClient(repository);
  const tagCommit = await resolveTagCommit(client, tag);
  if (tagCommit === null) throw new Error(`正式标签 ${tag} 已不存在`);
  evaluateTagCommit({ mode: "manual", tag, tagCommit, runCommit: commit });
  const tags = await client.listTags();
  if (!Array.isArray(tags)) throw new Error("GitHub tags API 响应不是数组");
  const tagNames = tags.map((item) => item?.name);
  assertUniqueReleaseTagForVersion(tagNames, tag);
  const decision =
    mode === "auto"
      ? evaluateHighestTagPolicy({ mode, tag, tagNames })
      : { action: "proceed", reason: "manual" };
  if (decision.action === "skip") {
    setOutput("proceed", "false");
    setOutput("skip-reason", decision.reason);
    console.log(`[release] FINAL SKIP: ${decision.reason}`);
    return;
  }
  setOutput("proceed", "true");
  console.log(`[release] FINAL PROCEED: ${decision.reason}`);
}

async function postDeploy() {
  const repository = assertRepositoryFullName(requireEnv("TARGET_REPOSITORY"));
  const tag = assertReleaseTag(requireEnv("TARGET_TAG"));
  const commit = assertCommitSha(requireEnv("TARGET_COMMIT"));
  const runId = assertRunId(requireEnv("TARGET_RUN_ID"));
  const runAttempt = parsePositiveIntegerEnv("TARGET_RUN_ATTEMPT");
  const timeoutMs = Number(process.env.POST_DEPLOY_TIMEOUT_MS ?? "600000");
  const intervalMs = Number(process.env.POST_DEPLOY_INTERVAL_MS ?? "20000");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 3600000) {
    throw new Error(`POST_DEPLOY_TIMEOUT_MS 非法：${JSON.stringify(process.env.POST_DEPLOY_TIMEOUT_MS)}`);
  }
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > 600000) {
    throw new Error(`POST_DEPLOY_INTERVAL_MS 非法：${JSON.stringify(process.env.POST_DEPLOY_INTERVAL_MS)}`);
  }
  const result = await probePublishedSite({
    baseUrl: requireEnv("DEPLOY_URL"),
    expected: { tag, commit, runId, runAttempt, repository },
    timeoutMs,
    intervalMs,
  });
  console.log(`[release] post-deploy OK: ${result.url} version=${result.version} (${result.attempts} 次探测)`);
}

async function main() {
  const command = process.argv[2];
  if (command === "prepare") await prepare();
  else if (command === "verify-artifact") await verifyArtifact();
  else if (command === "final-check") await finalCheck();
  else if (command === "post-deploy") await postDeploy();
  else throw new Error("用法：verify-release.mjs <prepare|verify-artifact|final-check|post-deploy> [artifact-dir]");
}

main().catch((error) => {
  console.error(`[release] FAIL: ${error?.message ?? String(error)}`);
  if (process.env.RELEASE_DEBUG === "1" && error?.stack) console.error(error.stack);
  process.exitCode = 1;
});
