import test from "node:test";
import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  REQUIRED_CI_JOBS,
  assertReleaseTag,
  assertReleaseTagExists,
  assertUniqueReleaseTagForVersion,
  assertRunId,
  assertAutoTriggerNotAmbiguous,
  classifyTrigger,
  compareReleaseVersions,
  evaluateTagCommit,
  evaluateHighestTagPolicy,
  highestReleaseTag,
  normalizeWorkflowPath,
  parseReleaseVersion,
  probePublishedSite,
  releaseVersionFromTag,
  selectDistArtifact,
  validateArtifactDirectory,
  validateBuildMetaForRelease,
  validateRequiredJobs,
  validateRunForRelease,
} from "./lib.mjs";

const REPO = "e-cloud/1pass";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_2 = "89abcdef0123456789abcdef0123456789abcdef";
const RUN_ID = 100;
const ATTEMPT = 2;
const TAG = "1.0.1";

function baseMeta(overrides = {}) {
  const meta = {
    schemaVersion: 2,
    version: TAG,
    buildId: "abcd1234",
    v1BuildId: "abcd1234",
    v0Version: "0.5.1",
    builtAt: "2026-12-15T00:00:00.000Z",
    source: {
      commit: COMMIT,
      ref: `refs/tags/${TAG}`,
      event: "push",
      repository: REPO,
      runId: String(RUN_ID),
      runAttempt: ATTEMPT,
    },
    serviceWorker: {
      root: "none",
      v1: "onepass-v1-abcd1234",
      v0: "onepass-v0-*",
    },
    entry: { root: "/", v0: "/v0/", v1: "/v1/", legacyPwa: "/pwa.html" },
    sizes: {
      rootIndexBytes: 1,
      rootAppBytes: 1,
      rootStylesBytes: 1,
      rootPwaBytes: 1,
      v1AssetsBytes: 1,
      v0TotalBytes: 1,
    },
  };
  const source = overrides.source ? { ...meta.source, ...overrides.source } : meta.source;
  return { ...meta, ...overrides, source };
}

const META_EXPECTED = {
  tag: TAG,
  commit: COMMIT,
  runId: RUN_ID,
  runAttempt: ATTEMPT,
  repository: REPO,
};

function makeRepo() {
  return { id: 1, full_name: REPO, default_branch: "master" };
}

function makeRun(overrides = {}) {
  const repo = makeRepo();
  return {
    id: RUN_ID,
    workflow_id: 5,
    path: ".github/workflows/ci.yml",
    event: "push",
    status: "completed",
    conclusion: "success",
    repository: repo,
    head_repository: repo,
    head_branch: TAG,
    head_sha: COMMIT,
    run_attempt: ATTEMPT,
    ...overrides,
  };
}

function makeJobs(overrides = {}) {
  return REQUIRED_CI_JOBS.map((required) => ({
    name: required.name,
    run_id: RUN_ID,
    run_attempt: ATTEMPT,
    head_sha: COMMIT,
    status: "completed",
    conclusion: "success",
    ...overrides,
  }));
}

function makeArtifact(overrides = {}) {
  return {
    id: 555,
    name: `dist-${RUN_ID}-${ATTEMPT}`,
    expired: false,
    digest: `sha256:${"a".repeat(64)}`,
    workflow_run: {
      id: RUN_ID,
      repository_id: 1,
      head_repository_id: 1,
      head_branch: TAG,
      head_sha: COMMIT,
    },
    ...overrides,
  };
}

function makeTriggerEvent(overrides = {}) {
  return {
    repository: { id: 1, full_name: REPO },
    workflow_run: {
      id: RUN_ID,
      run_attempt: 1,
      event: "push",
      status: "completed",
      conclusion: "success",
      head_branch: TAG,
      head_sha: COMMIT,
      path: ".github/workflows/ci.yml",
      head_repository: { id: 1, full_name: REPO },
      ...overrides,
    },
  };
}

function trigger(event, extra = {}) {
  return classifyTrigger({
    eventName: "workflow_run",
    ref: "refs/heads/master",
    repository: REPO,
    event,
    ...extra,
  });
}

function writeArtifactFixture(root) {
  const write = (rel, content) => {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const meta = baseMeta();
  write("index.html", `<script src="./app.js?v=${meta.buildId}"></script><link rel="stylesheet" href="./styles.css?v=${meta.buildId}">`);
  write("app.js", "console.log(1);\n");
  write("styles.css", "body{}\n");
  write("pwa.html", '<script>location.replace("./v0/pwa.html")</script>\n');
  write("favicon.ico", "x");
  write("build-meta.json", JSON.stringify(meta, null, 2));
  write("v1/index.html", '<link rel="manifest" href="./site.webmanifest">\n');
  write("v1/sw.js", `const CACHE = "onepass-v1-${meta.v1BuildId}";\n`);
  write("v1/site.webmanifest", '{"start_url":"./","icons":[]}\n');
  for (const icon of [
    "favicon.ico",
    "favicon-16x16.png",
    "favicon-32x32.png",
    "apple-touch-icon.png",
    "android-chrome-192x192.png",
    "android-chrome-512x512.png",
    "logo.svg",
  ]) {
    write(`v1/${icon}`, "x");
  }
  write("v1/assets/index-abc.js", "console.log(2);\n");
  write("v1/assets/index-abc.css", "body{}\n");
  write("v1/assets/worker-abc.js", "console.log(3);\n");
  write("v1/assets/simd-abc.wasm", "x");
  write("v1/assets/no-simd-abc.wasm", "x");
  write("v0/index.html", "v0\n");
  write("v0/sw.js", 'const PREFIX = "onepass-v0";\n');
  write("v0/pwa.html", "v0 pwa\n");
  return meta;
}

test("正式标签格式：合法与非法输入", () => {
  for (const tag of ["1.0.0", "1.0.1", "1.12.3", "2.0.0", "10.0.0", "0.0.0", "v1.0.0", "v0.5.2", "v10.0.0"]) {
    assert.equal(assertReleaseTag(tag), tag);
  }
  for (const tag of [
    "V1.0.0",
    "vv1.0.0",
    "v1.0",
    "v1.0.0-beta",
    "v01.0.0",
    "1.0",
    "1.0.0-beta",
    "1.0.0-rc.1",
    "1.0.0+build",
    "01.0.0",
    "1.00.0",
    "1.0.01",
    "onepass-modern-v1-draft",
    "release-1.0.0",
    "1.0.0\n",
    "1.0.0\r\n",
    " 1.0.0",
    "1.0.0 ",
    "1.0.0\t",
    "1.0.0.0",
    "",
    "1.0.0; id",
    "$(id)",
    "1.0.0 && echo pwn",
    null,
    undefined,
    100,
  ]) {
    assert.throws(() => assertReleaseTag(tag), /正式版本标签/);
  }
});

test("版本按数值语义比较", () => {
  assert.equal(compareReleaseVersions("1.9.0", "1.10.0"), -1);
  assert.equal(compareReleaseVersions("9.0.0", "10.0.0"), -1);
  assert.equal(compareReleaseVersions("1.0.1", "1.0.1"), 0);
  assert.equal(compareReleaseVersions("2.0.0", "1.99.99"), 1);
  assert.equal(compareReleaseVersions("1.0.0", "1.0.0"), 0);
  assert.equal(compareReleaseVersions("v1.9.0", "1.10.0"), -1);
  assert.equal(compareReleaseVersions("9.0.0", "v10.0.0"), -1);
  assert.equal(compareReleaseVersions("v1.0.1", "1.0.1"), 0);
  assert.equal(releaseVersionFromTag("v1.0.1"), "1.0.1");
  assert.equal(releaseVersionFromTag("1.0.1"), "1.0.1");
  const parsed = parseReleaseVersion("10.2.3");
  assert.deepEqual(parsed, { major: 10n, minor: 2n, patch: 3n });
  assert.deepEqual(parseReleaseVersion("v10.2.3"), { major: 10n, minor: 2n, patch: 3n });
});

test("run ID 严格解析", () => {
  assert.equal(assertRunId("123456789"), 123456789);
  assert.equal(assertRunId(123), 123);
  for (const value of ["", "0", "0123", "-1", "abc", "1; id", "123456789012345678901234", " 1", "1 ", null]) {
    assert.throws(() => assertRunId(value), /CI run ID/);
  }
});

test("自动触发资格：只接受本仓库 push 成功的正式标签 CI", () => {
  const ok = trigger(makeTriggerEvent());
  assert.deepEqual(ok, {
    mode: "auto",
    tag: TAG,
    runId: RUN_ID,
    attempt: 1,
    commit: COMMIT,
  });
  assert.equal(trigger(makeTriggerEvent({ path: `${REPO}/.github/workflows/ci.yml@refs/heads/master` })).tag, TAG);
  assert.ok(trigger(makeTriggerEvent({ run_attempt: 2 })).skip);
  assert.match(trigger(makeTriggerEvent({ head_branch: "master" })).skip, /head_branch/);
  assert.match(trigger(makeTriggerEvent({ event: "pull_request", head_branch: "feature" })).skip, /不是 push/);
  assert.match(trigger(makeTriggerEvent({ conclusion: "failure" })).skip, /conclusion/);
  assert.match(trigger(makeTriggerEvent({ conclusion: "cancelled" })).skip, /conclusion/);
  const fork = makeTriggerEvent();
  fork.workflow_run.head_repository = { id: 2, full_name: "someone/1pass" };
  assert.match(trigger(fork).skip, /fork\/跨仓库/);
  assert.equal(trigger(makeTriggerEvent({ head_branch: "1.0.0" })).tag, "1.0.0");
  assert.equal(trigger(makeTriggerEvent({ head_branch: "v1.0.0" })).tag, "v1.0.0");
  assert.throws(() => trigger(makeTriggerEvent({ path: ".github/workflows/other.yml" })), /不是 \.github\/workflows\/ci\.yml/);
  assert.throws(() => trigger(makeTriggerEvent({ path: null })), /workflow 路径/);
  assert.throws(() => trigger(makeTriggerEvent({ run_attempt: undefined })), /run_attempt/);
  assert.throws(() => trigger(makeTriggerEvent({ id: 0 })), /workflow_run.id/);
  assert.throws(() => trigger(makeTriggerEvent({ head_sha: "abc" })), /提交 SHA/);
});

test("自动触发：普通 master 分支与 PR 不产生候选", () => {
  assert.equal(trigger(makeTriggerEvent({ head_branch: "master" })).mode, "auto");
  assert.ok(trigger(makeTriggerEvent({ head_branch: "master" })).skip);
  assert.ok(trigger(makeTriggerEvent({ event: "pull_request", head_branch: "1.0.0" })).skip);
  assert.ok(trigger(makeTriggerEvent({ conclusion: "cancelled" })).skip);
});

test("自动触发：同名分支与标签指向同一提交时保守拒绝", () => {
  const sameCommit = {
    ref: `refs/heads/${TAG}`,
    object: { type: "commit", sha: COMMIT },
  };
  assert.throws(
    () => assertAutoTriggerNotAmbiguous({ mode: "auto", tag: TAG, branchRef: sameCommit, commit: COMMIT }),
    /同名分支/,
  );
  assert.equal(
    assertAutoTriggerNotAmbiguous({
      mode: "auto",
      tag: TAG,
      branchRef: { ref: `refs/heads/${TAG}`, object: { type: "commit", sha: COMMIT_2 } },
      commit: COMMIT,
    }),
    undefined,
  );
  assert.equal(
    assertAutoTriggerNotAmbiguous({ mode: "auto", tag: TAG, branchRef: null, commit: COMMIT }),
    undefined,
  );
  assert.equal(
    assertAutoTriggerNotAmbiguous({ mode: "manual", tag: TAG, branchRef: sameCommit, commit: COMMIT }),
    undefined,
  );
  assert.throws(
    () =>
      assertAutoTriggerNotAmbiguous({
        mode: "auto",
        tag: TAG,
        branchRef: { ref: "refs/heads/other", object: { type: "commit", sha: COMMIT } },
        commit: COMMIT,
      }),
    /branch ref 名称/,
  );
});

test("手动触发：输入校验与安全拒绝", () => {
  const base = {
    eventName: "workflow_dispatch",
    ref: "refs/heads/master",
    repository: REPO,
    event: { repository: { full_name: REPO } },
  };
  const ok = classifyTrigger({
    ...base,
    inputs: { tag: "1.0.0", run_id: "123" },
  });
  assert.deepEqual(ok, {
    mode: "manual",
    tag: "1.0.0",
    runId: 123,
    attempt: null,
    commit: null,
  });
  const withV = classifyTrigger({ ...base, inputs: { tag: "v1.0.0", run_id: "123" } });
  assert.equal(withV.tag, "v1.0.0");
  assert.throws(() => classifyTrigger({ ...base, inputs: { tag: "1.0.0", run_id: "abc" } }), /CI run ID/);
  assert.throws(
    () => classifyTrigger({ ...base, ref: "refs/heads/feature", inputs: { tag: "1.0.0", run_id: "123" } }),
    /只能从 master 运行/,
  );
  assert.throws(
    () => classifyTrigger({ ...base, inputs: { tag: "1.0.0 && cat /etc/passwd", run_id: "123" } }),
    /正式版本标签/,
  );
});

test("标签解析结果与 CI 提交联合校验", () => {
  assert.deepEqual(evaluateTagCommit({ mode: "auto", tag: TAG, tagCommit: COMMIT, runCommit: COMMIT }), {
    commit: COMMIT,
  });
  assert.match(evaluateTagCommit({ mode: "auto", tag: TAG, tagCommit: null, runCommit: COMMIT }).skip, /未找到正式标签/);
  assert.throws(() => evaluateTagCommit({ mode: "manual", tag: TAG, tagCommit: null, runCommit: COMMIT }), /标签不存在/);
  assert.throws(
    () => evaluateTagCommit({ mode: "auto", tag: TAG, tagCommit: COMMIT_2, runCommit: COMMIT }),
    /不一致/,
  );
  assert.throws(
    () => evaluateTagCommit({ mode: "manual", tag: TAG, tagCommit: COMMIT_2, runCommit: COMMIT }),
    /不一致/,
  );
});

test("正式标签存在性与同版本标签名诊断", () => {
  assert.equal(assertReleaseTagExists(COMMIT, { tag: TAG, runHeadBranch: TAG }), COMMIT);
  assert.throws(
    () => assertReleaseTagExists(null, { tag: "0.5.2", runHeadBranch: "v0.5.2" }),
    /正式标签 0\.5\.2 不存在.*v0\.5\.2/,
  );
  assert.throws(
    () => assertReleaseTagExists(null, { tag: "0.5.2", runHeadBranch: "master" }),
    /正式标签 0\.5\.2 不存在/,
  );
});

test("CI run 元数据校验：仓库 / workflow / event / 结果 / 提交 / attempt", () => {
  const repo = makeRepo();
  const expected = { tag: TAG, runId: RUN_ID, attempt: ATTEMPT, commit: COMMIT };
  assert.deepEqual(validateRunForRelease({ run: makeRun(), repo, expected }), {
    attempt: ATTEMPT,
    commit: COMMIT,
  });
  const manual = validateRunForRelease({
    run: makeRun(),
    repo,
    expected: { tag: TAG, runId: RUN_ID, attempt: null, commit: null },
  });
  assert.deepEqual(manual, { attempt: ATTEMPT, commit: COMMIT });
  assert.deepEqual(
    validateRunForRelease({
      run: makeRun({ path: `${REPO}/.github/workflows/ci.yml@refs/tags/${TAG}` }),
      repo,
      expected,
    }),
    { attempt: ATTEMPT, commit: COMMIT },
  );
  for (const [overrides, pattern] of [
    [{ event: "pull_request" }, /不是 push/],
    [{ event: "workflow_dispatch" }, /不是 push/],
    [{ conclusion: "failure" }, /结论/],
    [{ status: "in_progress" }, /尚未完成/],
    [{ path: ".github/workflows/other.yml" }, /workflow 路径/],
    [{ head_branch: "1.0.0" }, /head_branch/],
    [{ head_sha: COMMIT_2 }, /期望提交/],
    [{ head_repository: { id: 2, full_name: "fork/1pass" } }, /head_repository/],
    [{ repository: { id: 2, full_name: "fork/1pass" } }, /run.repository/],
    [{ run_attempt: 3 }, /attempt/],
    [{ id: 101 }, /run.id/],
  ]) {
    assert.throws(() => validateRunForRelease({ run: makeRun(overrides), repo, expected }), pattern);
  }
  assert.throws(
    () =>
      validateRunForRelease({
        run: makeRun({ head_branch: "v0.5.2" }),
        repo,
        expected: { tag: "0.5.2", runId: RUN_ID, attempt: null, commit: null },
      }),
    /同名版本的实际标签是 v0\.5\.2/,
  );
  assert.equal(normalizeWorkflowPath(".github/workflows/ci.yml", REPO), ".github/workflows/ci.yml");
  assert.equal(
    normalizeWorkflowPath(`${REPO}/.github/workflows/ci.yml@refs/heads/master`, REPO),
    ".github/workflows/ci.yml",
  );
  assert.throws(() => normalizeWorkflowPath("other/repo/.github/workflows/ci.yml@main", REPO), /workflow 路径/);
});

test("五个必要 CI job：全部成功且必须在同一 attempt 实际执行", () => {
  assert.equal(
    validateRequiredJobs({
      jobs: makeJobs(),
      runId: RUN_ID,
      attempt: ATTEMPT,
      commit: COMMIT,
    }).length,
    5,
  );
  for (const status of ["skipped", "cancelled", "failure", "timed_out", "neutral", "action_required", "in_progress"]) {
    const jobs = makeJobs();
    jobs[2].status = "completed";
    jobs[2].conclusion = status === "in_progress" ? "success" : status;
    if (status === "in_progress") jobs[2].status = "in_progress";
    assert.throws(
      () => validateRequiredJobs({ jobs, runId: RUN_ID, attempt: ATTEMPT, commit: COMMIT }),
      /未成功/,
    );
  }
  assert.throws(
    () =>
      validateRequiredJobs({
        jobs: makeJobs().filter((job) => !job.name.startsWith("build")),
        runId: RUN_ID,
        attempt: ATTEMPT,
        commit: COMMIT,
      }),
    /缺少必要 CI job/,
  );
  const partialRerun = makeJobs();
  partialRerun[4].run_attempt = 1;
  assert.throws(
    () => validateRequiredJobs({ jobs: partialRerun, runId: RUN_ID, attempt: ATTEMPT, commit: COMMIT }),
    /未在 attempt 2 完整重跑/,
  );
  const duplicateFailure = [...makeJobs(), { ...makeJobs()[3], conclusion: "failure" }];
  assert.throws(
    () => validateRequiredJobs({ jobs: duplicateFailure, runId: RUN_ID, attempt: ATTEMPT, commit: COMMIT }),
    /不唯一/,
  );
  const wrongSha = makeJobs();
  wrongSha[0].head_sha = COMMIT_2;
  assert.throws(
    () => validateRequiredJobs({ jobs: wrongSha, runId: RUN_ID, attempt: ATTEMPT, commit: COMMIT }),
    /提交不匹配/,
  );
});

test("artifact 选择：唯一名称、attempt 绑定、未过期、digest 与来源", () => {
  const expected = {
    runId: RUN_ID,
    attempt: ATTEMPT,
    commit: COMMIT,
    tag: TAG,
    repoId: 1,
  };
  const selected = selectDistArtifact({ artifacts: [makeArtifact()], expected });
  assert.equal(selected.id, 555);
  assert.throws(
    () =>
      selectDistArtifact({
        artifacts: [makeArtifact({ name: `dist-${RUN_ID}-1` })],
        expected,
      }),
    /未找到本次 attempt/,
  );
  assert.throws(
    () => selectDistArtifact({ artifacts: [makeArtifact(), makeArtifact({ id: 556 })], expected }),
    /名称不唯一/,
  );
  assert.throws(
    () => selectDistArtifact({ artifacts: [makeArtifact({ expired: true })], expected }),
    /已过期/,
  );
  assert.throws(
    () => selectDistArtifact({ artifacts: [makeArtifact({ digest: undefined })], expected }),
    /digest/,
  );
  assert.throws(
    () =>
      selectDistArtifact({
        artifacts: [makeArtifact({ workflow_run: { ...makeArtifact().workflow_run, id: 101 } })],
        expected,
      }),
    /来源 run/,
  );
  assert.throws(
    () =>
      selectDistArtifact({
        artifacts: [makeArtifact({ workflow_run: { ...makeArtifact().workflow_run, head_sha: COMMIT_2 } })],
        expected,
      }),
    /来源提交/,
  );
  assert.throws(
    () =>
      selectDistArtifact({
        artifacts: [makeArtifact({ workflow_run: { ...makeArtifact().workflow_run, head_branch: "master" } })],
        expected,
      }),
    /来源分支/,
  );
  assert.throws(
    () =>
      selectDistArtifact({
        artifacts: [makeArtifact({ workflow_run: { ...makeArtifact().workflow_run, repository_id: 2 } })],
        expected,
      }),
    /来源仓库/,
  );
});

test("build-meta 校验：版本与 CI 来源", () => {
  assert.deepEqual(validateBuildMetaForRelease(baseMeta(), META_EXPECTED), baseMeta());
  const vMeta = baseMeta({ version: "1.0.1", source: { ref: "refs/tags/v1.0.1" } });
  assert.deepEqual(validateBuildMetaForRelease(vMeta, { ...META_EXPECTED, tag: "v1.0.1" }), vMeta);
  for (const [overrides, pattern] of [
    [{ version: "1.0.0" }, /构建版本/],
    [{ schemaVersion: 1 }, /schemaVersion/],
    [{ source: { commit: COMMIT_2 } }, /source.commit/],
    [{ source: { ref: "refs/heads/master" } }, /source.ref/],
    [{ source: { event: "workflow_dispatch" } }, /source.event/],
    [{ source: { repository: "other/repo" } }, /source.repository/],
    [{ source: { runId: "101" } }, /source.runId/],
    [{ source: { runAttempt: 1 } }, /source.runAttempt/],
  ]) {
    assert.throws(
      () => validateBuildMetaForRelease(baseMeta(overrides), META_EXPECTED),
      pattern,
    );
  }
  const missingSource = baseMeta();
  delete missingSource.source;
  assert.throws(() => validateBuildMetaForRelease(missingSource, META_EXPECTED), /缺少 CI source/);
});

test("发布目录校验：必要文件、禁止文件与链接", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "onepass-artifact-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const meta = writeArtifactFixture(root);
  const expected = {
    tag: meta.version,
    commit: meta.source.commit,
    runId: RUN_ID,
    runAttempt: ATTEMPT,
    repository: REPO,
  };
  const summary = validateArtifactDirectory(root, expected);
  assert.equal(summary.meta.version, TAG);
  assert.ok(summary.fileCount >= 20);
  // 允许契约外的普通文件，不硬编码文件总数
  writeFileSync(path.join(root, "extra.txt"), "extra");
  assert.doesNotThrow(() => validateArtifactDirectory(root, expected));

  rmSync(path.join(root, "v1", "sw.js"));
  assert.throws(() => validateArtifactDirectory(root, expected), /缺少必要文件/);
  writeFileSync(path.join(root, "v1", "sw.js"), `const CACHE = "onepass-v1-${meta.v1BuildId}";`);

  writeFileSync(path.join(root, "v1", "extra.js.map"), "{}");
  assert.throws(() => validateArtifactDirectory(root, expected), /禁止文件/);
  rmSync(path.join(root, "v1", "extra.js.map"));

  writeFileSync(path.join(root, ".env"), "SECRET=1");
  assert.throws(() => validateArtifactDirectory(root, expected), /隐藏文件/);
  rmSync(path.join(root, ".env"));

  const hardlinkPath = path.join(root, "v1", "hardlink-extra.js");
  try {
    linkSync(path.join(root, "app.js"), hardlinkPath);
    assert.throws(() => validateArtifactDirectory(root, expected), /硬链接/);
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES" || error?.code === "EXDEV") {
      t.diagnostic(`跳过硬链接测试：${error.code}`);
    } else {
      throw error;
    }
  } finally {
    rmSync(hardlinkPath, { force: true });
  }

  const symlinkPath = path.join(root, "v1", "symlink-extra.js");
  try {
    symlinkSync(path.join(root, "app.js"), symlinkPath, "file");
    assert.throws(() => validateArtifactDirectory(root, expected), /符号链接/);
  } catch (error) {
    if (error?.code === "EPERM" || error?.code === "EACCES" || error?.code === "UNKNOWN") {
      t.diagnostic(`跳过符号链接测试：${error.code}`);
    } else {
      throw error;
    }
  } finally {
    rmSync(symlinkPath, { force: true });
  }
});

test("最高正式标签：数值比较、忽略非法标签、自动限制与手动放行", () => {
  assert.equal(highestReleaseTag([]), null);
  assert.equal(highestReleaseTag(["v1.0.0", "1.0.0-beta", "1.9.0", "1.10.0", "2.0.0-rc.1"]), "1.10.0");
  assert.equal(highestReleaseTag(["v1.9.0", "v1.10.0"]), "v1.10.0");
  assert.equal(highestReleaseTag(["9.0.0", "10.0.0"]), "10.0.0");
  assert.equal(highestReleaseTag(["1.0.0", 3, null]), "1.0.0");
  assert.throws(() => highestReleaseTag(["v1.0.0", "1.0.0"]), /存在多个标签/);
  assert.throws(() => highestReleaseTag("not-array"), /不是数组/);

  assert.deepEqual(
    evaluateHighestTagPolicy({ mode: "auto", tag: "1.10.0", tagNames: ["1.9.0", "1.10.0", "2.0.0-rc.1"] }),
    { action: "proceed", reason: "highest-release-tag" },
  );
  assert.deepEqual(
    evaluateHighestTagPolicy({ mode: "auto", tag: "v1.10.0", tagNames: ["v1.9.0", "v1.10.0"] }),
    { action: "proceed", reason: "highest-release-tag" },
  );
  assert.deepEqual(
    evaluateHighestTagPolicy({ mode: "auto", tag: "1.9.0", tagNames: ["1.9.0", "1.10.0"] }),
    { action: "skip", reason: "目标版本 1.9.0 低于当前最高正式标签 1.10.0，跳过自动部署" },
  );
  assert.throws(
    () => evaluateHighestTagPolicy({ mode: "auto", tag: "2.0.0", tagNames: ["1.0.0"] }),
    /标签列表异常|未包含更高的目标标签/,
  );
  assert.throws(
    () => evaluateHighestTagPolicy({ mode: "auto", tag: "1.0.0", tagNames: ["v2.0.0-rc.1"] }),
    /未找到合法正式版本标签/,
  );
  assert.deepEqual(
    evaluateHighestTagPolicy({ mode: "manual", tag: "1.0.0", tagNames: ["2.0.0"] }),
    { action: "proceed", reason: "manual" },
  );
  assert.equal(assertUniqueReleaseTagForVersion(["v1.0.0", "v0.5.2"], "v1.0.0"), "v1.0.0");
  assert.throws(
    () => assertUniqueReleaseTagForVersion(["v1.0.0", "1.0.0"], "v1.0.0"),
    /存在多个标签/,
  );
  assert.throws(
    () => assertUniqueReleaseTagForVersion(["v1.0.0"], "1.0.0"),
    /实际标签是 v1\.0\.0/,
  );
});

test("上线探测：允许传播延迟并在重试后成功", async () => {
  const meta = baseMeta();
  let attempts = 0;
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.includes("build-meta.json")) {
      return new Response(JSON.stringify(meta), { status: 200 });
    }
    if (target.includes("v0/") || target.includes("v1/") || target.includes("__release_probe")) {
      attempts += 1;
      if (attempts <= 3) return new Response("", { status: 404 });
      return new Response("<html></html>", { status: 200 });
    }
    return new Response("missing", { status: 404 });
  };
  const result = await probePublishedSite({
    baseUrl: "https://e-cloud.github.io/1pass/",
    expected: META_EXPECTED,
    fetchImpl,
    timeoutMs: 1000,
    intervalMs: 1,
    requestTimeoutMs: 100,
    sleepImpl: async () => {},
  });
  assert.equal(result.version, TAG);
  assert.ok(result.attempts >= 2);
});

test("上线探测：v 前缀标签按规范化版本返回并校验元数据", async () => {
  const meta = baseMeta({ version: "1.0.1", source: { ref: "refs/tags/v1.0.1" } });
  const fetchImpl = async (url) => {
    if (String(url).includes("build-meta.json")) {
      return new Response(JSON.stringify(meta), { status: 200 });
    }
    return new Response("<html></html>", { status: 200 });
  };
  const result = await probePublishedSite({
    baseUrl: "https://e-cloud.github.io/1pass/",
    expected: { ...META_EXPECTED, tag: "v1.0.1" },
    fetchImpl,
    timeoutMs: 1000,
    intervalMs: 1,
    requestTimeoutMs: 100,
    sleepImpl: async () => {},
  });
  assert.equal(result.version, "1.0.1");
});

test("上线探测：超时后给出约定的失败提示且不静默成功", async () => {
  const fetchImpl = async () => new Response("not found", { status: 404 });
  await assert.rejects(
    () =>
      probePublishedSite({
        baseUrl: "https://e-cloud.github.io/1pass/",
        expected: META_EXPECTED,
        fetchImpl,
        timeoutMs: 5,
        intervalMs: 1,
        requestTimeoutMs: 100,
        sleepImpl: async () => {},
      }),
    /Deployment completed, post-deployment verification failed\./,
  );
});
