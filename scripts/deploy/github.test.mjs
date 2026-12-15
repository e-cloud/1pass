import test from "node:test";
import assert from "node:assert/strict";
import {
  GitHubApiError,
  assertCommitInMaster,
  createGitHubClient,
  resolveTagCommit,
} from "./github.mjs";

const REPO = "e-cloud/1pass";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_2 = "89abcdef0123456789abcdef0123456789abcdef";

const jsonResponse = (body, { status = 200, headers = {} } = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

test("API 客户端：分页、鉴权头与分页上限", async () => {
  const calls = [];
  const page1 = Array.from({ length: 100 }, (_, index) => ({ id: index + 1 }));
  const page2 = [{ id: 101 }];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), headers: options.headers });
    if (new URL(String(url)).searchParams.get("page") === "1") {
      return jsonResponse(
        { total_count: 101, jobs: page1 },
        {
          headers: { link: '<https://api.github.com/example?page=2>; rel="next", <https://api.github.com/example?page=2>; rel="last"' },
        },
      );
    }
    return jsonResponse({ total_count: 101, jobs: page2 });
  };
  const client = createGitHubClient({ token: "test-token", repository: REPO, fetchImpl });
  const jobs = await client.getAttemptJobs(100, 2);
  assert.equal(jobs.length, 101);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /\/repos\/e-cloud\/1pass\/actions\/runs\/100\/attempts\/2\/jobs\?per_page=100&page=1$/);
  assert.equal(calls[0].headers.Authorization, "Bearer test-token");
  assert.equal(calls[0].headers["X-GitHub-Api-Version"], "2022-11-28");

  const tagCalls = [];
  const tagsClient = createGitHubClient({
    token: "test-token",
    repository: REPO,
    fetchImpl: async (url) => {
      tagCalls.push(String(url));
      return jsonResponse([{ name: "1.0.0" }]);
    },
  });
  assert.deepEqual(await tagsClient.listTags(), [{ name: "1.0.0" }]);
  assert.match(tagCalls[0], /\/repos\/e-cloud\/1pass\/tags\?per_page=100&page=1$/);

  const artifactCalls = [];
  const artifactsClient = createGitHubClient({
    token: "test-token",
    repository: REPO,
    fetchImpl: async (url) => {
      artifactCalls.push(String(url));
      return jsonResponse({ total_count: 1, artifacts: [{ id: 555, name: "dist-100-2" }] });
    },
  });
  assert.deepEqual(await artifactsClient.getRunArtifacts(100), [{ id: 555, name: "dist-100-2" }]);
  assert.match(artifactCalls[0], /\/actions\/runs\/100\/artifacts\?per_page=100&page=1$/);
});

test("API 客户端：错误响应抛出，404 可按需返回 null", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("/git/ref/tags/") || String(url).includes("/git/ref/heads/")) {
      return new Response("Not Found", { status: 404 });
    }
    return new Response("Server Error", { status: 500 });
  };
  const client = createGitHubClient({ token: "test-token", repository: REPO, fetchImpl });
  assert.equal(await client.getTagRef("1.0.0"), null);
  assert.equal(await client.getBranchRef("1.0.0"), null);
  await assert.rejects(() => client.getRun(100), (error) => {
    assert.ok(error instanceof GitHubApiError);
    assert.equal(error.status, 500);
    return true;
  });
});

test("API 客户端：非数组分页响应与超过分页上限均拒绝", async () => {
  const nonArray = createGitHubClient({
    token: "test-token",
    repository: REPO,
    fetchImpl: async () => jsonResponse({ message: "not an array" }),
  });
  await assert.rejects(() => nonArray.getAttemptJobs(1, 1), /分页响应不是数组/);

  let page = 0;
  const endless = createGitHubClient({
    token: "test-token",
    repository: REPO,
    fetchImpl: async () => {
      page += 1;
      return jsonResponse({ total_count: 1, artifacts: [{ id: page }] }, {
        headers: { link: '<https://api.github.com/example?page=999>; rel="next"' },
      });
    },
  });
  await assert.rejects(() => endless.getRunArtifacts(1), /分页超过安全上限/);
});

test("tag 解引用：lightweight 与多层 annotated", async () => {
  const lightweight = {
    async getTagRef() {
      return { ref: "refs/tags/1.0.0", object: { type: "commit", sha: COMMIT } };
    },
  };
  assert.equal(await resolveTagCommit(lightweight, "1.0.0"), COMMIT);

  let objects = 0;
  const annotated = {
    async getTagRef() {
      return { ref: "refs/tags/1.0.0", object: { type: "tag", sha: COMMIT_2 } };
    },
    async getTagObject(sha) {
      objects += 1;
      if (objects === 1) return { object: { type: "tag", sha: "1".repeat(40) } };
      return { object: { type: "commit", sha: COMMIT } };
    },
  };
  assert.equal(await resolveTagCommit(annotated, "1.0.0"), COMMIT);
  assert.equal(objects, 2);

  assert.equal(
    await resolveTagCommit({ async getTagRef() { return null; } }, "1.0.0"),
    null,
  );
  await assert.rejects(
    () =>
      resolveTagCommit(
        {
          async getTagRef() {
            return { ref: "refs/tags/1.0.0", object: { type: "tree", sha: COMMIT } };
          },
        },
        "1.0.0",
      ),
    /最终未指向 commit/,
  );
  await assert.rejects(
    () =>
      resolveTagCommit(
        {
          async getTagRef() {
            return { ref: "refs/tags/1.0.0", object: { type: "tag", sha: COMMIT_2 } };
          },
          async getTagObject() {
            return { object: { type: "tag", sha: COMMIT_2 } };
          },
        },
        "1.0.0",
      ),
    /解引用层级超过上限/,
  );
});

test("compare API：目标提交必须在 master 历史中", async () => {
  const clientWith = (comparison) => ({ async getCompare() { return comparison; } });
  await assert.doesNotReject(() => assertCommitInMaster(clientWith({ status: "identical" }), COMMIT));
  await assert.doesNotReject(() =>
    assertCommitInMaster(
      clientWith({ status: "behind", ahead_by: 0, merge_base_commit: { sha: COMMIT } }),
      COMMIT,
    ),
  );
  await assert.rejects(() => assertCommitInMaster(clientWith({ status: "ahead", ahead_by: 2 }), COMMIT), /不在 master/);
  await assert.rejects(
    () => assertCommitInMaster(clientWith({ status: "behind", ahead_by: 0, merge_base_commit: { sha: COMMIT_2 } }), COMMIT),
    /不在 master/,
  );
});
