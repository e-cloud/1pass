/**
 * GitHub REST API 与公开站点探测（部署验证用，不依赖第三方库）。
 * 所有 API 失败、缺失字段、分页异常都向调用方抛出，由 CLI 终止发布。
 */
import {
  assertCommitSha,
  assertRepositoryFullName,
} from "./lib.mjs";

export class GitHubApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
  }
}

function hasNextLink(linkHeader) {
  return typeof linkHeader === "string" && /<[^>]+>;\s*rel="next"/.test(linkHeader);
}

export function createGitHubClient({ token, repository, apiBase = "https://api.github.com", fetchImpl = fetch }) {
  if (typeof token !== "string" || token.length === 0) throw new Error("缺少 GITHUB_TOKEN");
  const fullName = assertRepositoryFullName(repository);
  const [owner, repo] = fullName.split("/");
  const baseUrl = (() => {
    try {
      return new URL(apiBase.endsWith("/") ? apiBase : `${apiBase}/`);
    } catch {
      throw new Error(`GitHub API 地址非法：${JSON.stringify(apiBase)}`);
    }
  })();
  if (baseUrl.protocol !== "https:" && baseUrl.protocol !== "http:") {
    throw new Error(`GitHub API 地址协议不受支持：${baseUrl.protocol}`);
  }
  const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  async function request(pathName, { allow404 = false, method = "GET" } = {}) {
    const url = new URL(pathName.replace(/^\/+/, ""), baseUrl);
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "onepass-release-verification",
        },
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      throw new Error(`GitHub API 请求失败：${method} ${url.pathname}（${error?.message ?? String(error)}）`);
    }
    if (allow404 && response.status === 404) {
      await discardBody(response);
      return null;
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new GitHubApiError(
        `GitHub API 返回 HTTP ${response.status}：${method} ${url.pathname}${text ? ` · ${text.slice(0, 300)}` : ""}`,
        response.status,
      );
    }
    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error(`GitHub API 响应不是合法 JSON：${method} ${url.pathname}`);
    }
    return { data, headers: response.headers };
  }

  async function getPaginated(pathName, { perPage = 100, maxPages = 50, collectionKey = null } = {}) {
    const items = [];
    let page = 1;
    while (page <= maxPages) {
      const separator = pathName.includes("?") ? "&" : "?";
      const { data, headers } = await request(`${pathName}${separator}per_page=${perPage}&page=${page}`);
      // /jobs 与 /artifacts 返回 { total_count, <collectionKey> }；/tags 直接返回数组。
      const pageItems = collectionKey ? data?.[collectionKey] : data;
      if (!Array.isArray(pageItems)) throw new Error(`GitHub API 分页响应不是数组：${pathName}`);
      items.push(...pageItems);
      const link = headers.get("link");
      if (link) {
        if (!hasNextLink(link)) break;
      } else if (pageItems.length < perPage) {
        break;
      }
      page += 1;
    }
    if (page > maxPages) throw new Error(`GitHub API 分页超过安全上限 ${maxPages}：${pathName}`);
    return items;
  }

  return {
    repository: fullName,
    async getRepository() {
      const { data } = await request(repoPath);
      return data;
    },
    async getRun(runId) {
      const { data } = await request(`${repoPath}/actions/runs/${runId}`);
      return data;
    },
    async getAttemptJobs(runId, attempt) {
      return getPaginated(`${repoPath}/actions/runs/${runId}/attempts/${attempt}/jobs`, {
        collectionKey: "jobs",
      });
    },
    async getRunArtifacts(runId) {
      return getPaginated(`${repoPath}/actions/runs/${runId}/artifacts`, {
        collectionKey: "artifacts",
      });
    },
    async listTags() {
      return getPaginated(`${repoPath}/tags`);
    },
    async getTagRef(tag) {
      const result = await request(`${repoPath}/git/ref/tags/${encodeURIComponent(tag)}`, { allow404: true });
      return result ? result.data : null;
    },
    async getBranchRef(branch) {
      const result = await request(`${repoPath}/git/ref/heads/${encodeURIComponent(branch)}`, { allow404: true });
      return result ? result.data : null;
    },
    async getTagObject(sha) {
      const { data } = await request(`${repoPath}/git/tags/${sha}`);
      return data;
    },
    async getCompare(base, head) {
      const { data } = await request(
        `${repoPath}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
      );
      return data;
    },
  };
}

/** 将 lightweight 或 annotated（含多层）tag 解引用到 commit SHA；不存在返回 null。 */
export async function resolveTagCommit(client, tag) {
  const ref = await client.getTagRef(tag);
  if (ref === null) return null;
  if (!ref || typeof ref !== "object") throw new Error(`tag ref 响应缺失：${tag}`);
  if (ref.ref !== `refs/tags/${tag}`) throw new Error(`tag ref 名称不匹配：${JSON.stringify(ref.ref)}`);
  let object = ref.object;
  let depth = 0;
  while (object?.type === "tag") {
    depth += 1;
    if (depth > 10) throw new Error(`tag ${tag} 解引用层级超过上限`);
    assertCommitSha(object.sha, "tag object sha");
    const tagObject = await client.getTagObject(object.sha);
    object = tagObject?.object;
  }
  if (object?.type !== "commit") throw new Error(`tag ${tag} 最终未指向 commit（type=${JSON.stringify(object?.type)}）`);
  return assertCommitSha(object.sha, "tag commit");
}

/** 通过 compare API 确认目标提交位于 master 历史中（identical 或 behind）。 */
export async function assertCommitInMaster(client, commit) {
  assertCommitSha(commit);
  const comparison = await client.getCompare("master", commit);
  if (!comparison || typeof comparison !== "object") throw new Error("compare API 响应缺失");
  const inHistory =
    comparison.status === "identical" ||
    (comparison.status === "behind" &&
      comparison.ahead_by === 0 &&
      comparison.merge_base_commit?.sha === commit);
  if (!inHistory) {
    throw new Error(
      `目标提交 ${commit} 不在 master 提交历史中（status=${JSON.stringify(comparison.status)}, ahead_by=${JSON.stringify(comparison.ahead_by)}）`,
    );
  }
  return comparison;
}

async function discardBody(response) {
  try {
    await response.body?.cancel();
  } catch {
    // 忽略释放连接失败
  }
}
