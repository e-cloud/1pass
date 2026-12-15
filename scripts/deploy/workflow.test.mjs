import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ci = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const deploy = readFileSync(new URL("../../.github/workflows/deploy.yml", import.meta.url), "utf8");

function extractJob(text, jobName) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `  ${jobName}:`);
  assert.notEqual(start, -1, `缺少 job: ${jobName}`);
  let end = lines.findIndex(
    (line, index) => index > start && /^  [a-z0-9_-]+:$/.test(line),
  );
  if (end === -1) end = lines.length;
  return lines.slice(start, end).join("\n");
}

function assertAllActionsPinned(text) {
  const lines = text.split(/\r?\n/).filter((line) => /^\s*-?\s*uses:/.test(line));
  assert.ok(lines.length > 0);
  for (const line of lines) {
    assert.match(
      line,
      /^\s*-?\s*uses:\s+[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}\s+#\s+v\d+\.\d+\.\d+\s*$/,
      `Action 未固定到完整 SHA 与版本注释: ${line}`,
    );
  }
}

test("CI：保留五个必要 job，普通 push/PR/manual 均触发完整 CI", () => {
  assert.match(ci, /^name: CI$/m);
  assert.match(
    ci,
    /^on:\n  push:\n  pull_request:\n  workflow_dispatch:\n/m,
  );
  assert.doesNotMatch(ci, /^\s+tags:/m, "禁止用 tag glob 过滤正式标签");
  assert.doesNotMatch(ci, /^\s+paths:/m, "禁止用 path filter 跳过必要检查");
  const jobs = ["static", "vectors", "build", "e2e", "prod"].map((name) => extractJob(ci, name));
  assert.equal(jobs.length, 5);
  for (const job of jobs) {
    assert.match(job, /runs-on: ubuntu-latest/);
  }
  assert.match(extractJob(ci, "vectors"), /needs: static/);
  assert.match(extractJob(ci, "build"), /needs: static/);
  assert.match(extractJob(ci, "e2e"), /needs: build/);
  assert.match(extractJob(ci, "prod"), /needs: build/);
  assert.match(
    extractJob(ci, "static"),
    /node --test scripts\/deploy\/verify-release\.test\.mjs scripts\/deploy\/github\.test\.mjs scripts\/deploy\/workflow\.test\.mjs/,
  );
});

test("CI：唯一正式构建、90 天 artifact、按 artifact ID 传递并验证同一产物", () => {
  const build = extractJob(ci, "build");
  const e2e = extractJob(ci, "e2e");
  const prod = extractJob(ci, "prod");
  assert.equal((ci.match(/node scripts\/build\.mjs/g) ?? []).length, 1, "CI 中只能存在一次正式构建");
  assert.match(build, /outputs:\n\s+dist-artifact-id: \$\{\{ steps\.upload\.outputs\.artifact-id \}\}/);
  assert.match(build, /name: dist-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
  assert.match(build, /retention-days: 90/);
  assert.match(build, /if-no-files-found: error/);
  assert.match(build, /path: dist/);
  assert.match(build, /id: upload/);
  assert.match(build, /node scripts\/ci\/verify-dist\.mjs/);
  assert.doesNotMatch(ci, /retention-days: 3\b/);
  for (const job of [e2e, prod]) {
    assert.match(job, /actions\/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333/);
    assert.match(job, /artifact-ids: \$\{\{ needs\.build\.outputs\.dist-artifact-id \}\}/);
    assert.match(job, /path: artifacts\/dist/);
    assert.doesNotMatch(job, /node scripts\/build\.mjs/, "测试 job 不得重新执行正式构建");
    assert.match(job, /actions: read/);
  }
  assert.match(e2e, /VITE_E2E: "1"/);
  assert.match(e2e, /npm --prefix v1 run build -- --outDir dist-e2e/);
  assert.match(e2e, /node scripts\/test-pwa\.mjs --dist v1\/dist-e2e/);
  assert.match(e2e, /node scripts\/test-root\.mjs --dist artifacts\/dist/);
  assert.match(prod, /node scripts\/test-prod-smoke\.mjs --dist artifacts\/dist --base-path \/v1\//);
  assert.match(prod, /node scripts\/test-static-prod\.mjs --dist artifacts\/dist/);
  assert.match(prod, /node scripts\/test-pwa-update\.mjs --dist-a artifacts\/dist\/v1/);
});

test("CI：只读权限且 Actions 全部固定到完整 SHA", () => {
  assert.match(ci, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(ci, /permissions: write-all/);
  assert.doesNotMatch(ci, /^\s+[a-z-]+:\s*write$/m);
  assertAllActionsPinned(ci);
});

test("Deploy：触发条件、最小权限、并发与 Environment 符合约束", () => {
  assert.match(deploy, /^name: Deploy$/m);
  assert.match(
    deploy,
    /^on:\n  workflow_run:\n    workflows: \["CI"\]\n    types: \[completed\]\n  workflow_dispatch:/m,
  );
  assert.doesNotMatch(deploy, /^\s+push:/m);
  assert.doesNotMatch(deploy, /^\s+pull_request:/m);
  assert.match(deploy, /^permissions: \{\}$/m);
  assert.match(deploy, /tag:\n\s+description:.*\n\s+required: true\n\s+type: string/);
  assert.match(deploy, /run_id:\n\s+description:.*\n\s+required: true\n\s+type: string/);
  assert.doesNotMatch(deploy, /allow_rollback|initialize/);

  const prepare = extractJob(deploy, "prepare");
  const deployJob = extractJob(deploy, "deploy");
  assert.match(prepare, /if: github\.ref == 'refs\/heads\/master'/);
  assert.match(prepare, /permissions:\n\s+contents: read\n\s+actions: read/);
  assert.doesNotMatch(prepare, /pages: read|deployments: read/);
  assert.doesNotMatch(prepare, /pages: write|id-token: write|contents: write|actions: write/);
  assert.match(deployJob, /needs: prepare/);
  assert.match(deployJob, /if: needs\.prepare\.outputs\.should-deploy == 'true'/);
  assert.match(deployJob, /environment:\n\s+name: github-pages\n\s+url: \$\{\{ steps\.deployment\.outputs\.page_url \}\}/);
  assert.match(deployJob, /concurrency:\n\s+group: pages\n\s+cancel-in-progress: false\n\s+queue: max/);
  assert.match(deployJob, /pages: write/);
  assert.match(deployJob, /id-token: write/);
  assert.doesNotMatch(deployJob, /actions: read|deployments: read|contents: write|actions: write/);
  assert.doesNotMatch(deploy, /permissions: write-all/);
  assert.doesNotMatch(deploy, /configure-pages/);
  assertAllActionsPinned(deploy);
});

test("Deploy：不构建、不测试、不执行产物内脚本，只使用固定验证脚本", () => {
  assert.doesNotMatch(deploy, /\bnpm\s+(ci|install|run|test)\b/);
  assert.doesNotMatch(deploy, /\bnode scripts\/build\.mjs\b/);
  assert.doesNotMatch(deploy, /\bgit push\b/);
  assert.doesNotMatch(deploy, /gh-pages/);
  const runLines = deploy
    .split(/\r?\n/)
    .filter((line) => /^\s+run:/.test(line))
    .map((line) => line.trim());
  assert.ok(runLines.length > 0);
  for (const line of runLines) {
    assert.match(line, /^run: node scripts\/deploy\/verify-release\.mjs /);
  }
  assert.match(deploy, /verify-release\.mjs prepare/);
  assert.match(deploy, /verify-release\.mjs verify-artifact deploy\/artifact/);
  assert.match(deploy, /verify-release\.mjs final-check/);
  assert.match(deploy, /verify-release\.mjs post-deploy/);
  assert.doesNotMatch(deploy, /artifact-ids:.*\*/, "禁止通配符选择 artifact");
});

test("Deploy：精确下载、digest 强制失败、Pages artifact 封装与官方部署", () => {
  assert.match(deploy, /actions\/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333/);
  assert.match(deploy, /artifact-ids: \$\{\{ steps\.prepare\.outputs\.artifact-id \}\}/);
  assert.match(deploy, /path: deploy\/artifact/);
  assert.match(deploy, /github-token: \$\{\{ github\.token \}\}/);
  assert.match(deploy, /repository: \$\{\{ github\.repository \}\}/);
  assert.match(deploy, /run-id: \$\{\{ steps\.prepare\.outputs\.run-id \}\}/);
  assert.match(deploy, /digest-mismatch: error/);
  assert.match(deploy, /actions\/upload-pages-artifact@fc324d3547104276b827a68afc52ff2a11cc49c9/);
  assert.match(deploy, /path: deploy\/artifact/);
  assert.match(deploy, /actions\/deploy-pages@368f82528645a54fb793d4d04e342629a3f51346/);
  assert.match(deploy, /artifact_name: github-pages/);
  assert.match(deploy, /token: \$\{\{ github\.token \}\}/);
  assert.match(deploy, /actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1/);
  assert.match(deploy, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(deploy, /persist-credentials: false/);
  assert.doesNotMatch(deploy, /\$\{\{ inputs\.tag \}\}\s*\)/);
});

test("Deploy：准备阶段输出完整且最终检查与上线探测受 proceed 约束", () => {
  const prepare = extractJob(deploy, "prepare");
  for (const output of [
    "should-deploy",
    "tag",
    "commit",
    "run-id",
    "run-attempt",
    "artifact-id",
    "mode",
  ]) {
    assert.match(prepare, new RegExp(`${output}: \\$\\{\\{ steps\\.prepare\\.outputs\\.${output} \\}\\}`));
  }
  assert.doesNotMatch(prepare, /allow-rollback|initialize/);
  assert.match(deploy, /id: final[\s\S]*?run: node scripts\/deploy\/verify-release\.mjs final-check/);
  assert.match(deploy, /id: deployment\n\s+if: steps\.final\.outputs\.proceed == 'true'/);
  assert.match(deploy, /if: steps\.final\.outputs\.proceed == 'true'\n\s+env:\n\s+DEPLOY_URL:/);
});
