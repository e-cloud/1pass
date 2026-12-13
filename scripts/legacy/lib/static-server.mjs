/**
 * Stage 3 遗留验证专用静态服务。
 *
 * 设计约束（来自 Stage 3 任务书）：
 *   - 只发 Content-Type / Content-Length，不注入 COOP / COEP / CSP / Cache-Control 等
 *     任何会改变页面行为的额外响应头；
 *   - 支持在同一端口上把某个路径前缀挂到不同目录，并提供 setMount 以便在
 *     “历史升级模拟”里把根路径从 0.5.0 归档切换到统一构建产物，保持同源；
 *   - 记录每个请求，作为证据的一部分。
 *
 * 用法示例：
 *   const server = await startStaticServer([["/", baselineDir]]);
 *   const origin = server.origin;            // http://127.0.0.1:<port>
 *   server.setMount("/", distDir);           // 切换根路径，端口不变
 *   await server.close();
 */
import { createServer } from "node:http";
import { promises as fsp } from "node:fs";
import path from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

function normalizePrefix(prefix) {
  if (!prefix.startsWith("/")) prefix = "/" + prefix;
  if (!prefix.endsWith("/")) prefix += "/";
  return prefix;
}

function mimeFor(filePath) {
  return MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

export async function startStaticServer(mounts, options = {}) {
  const host = options.host || "127.0.0.1";
  const requests = [];
  const mountTable = [];

  for (const [prefix, root] of mounts) {
    mountTable.push({ prefix: normalizePrefix(prefix), root: path.resolve(root) });
  }
  mountTable.sort((a, b) => b.prefix.length - a.prefix.length);

  const state = { stopped: false };

  const server = createServer(async (req, res) => {
    const startedAt = Date.now();
    let status = 0;
    let bytes = 0;
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        pathname = url.pathname;
      }

      const mount = mountTable.find((m) => pathname === m.prefix.slice(0, -1) || pathname.startsWith(m.prefix));
      if (!mount) {
        status = 404;
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("No mount for " + pathname);
        return;
      }

      let relative = pathname.slice(mount.prefix.length);
      if (relative === "" || relative.endsWith("/")) relative += "index.html";

      const resolved = path.resolve(mount.root, relative);
      const rootWithSep = mount.root.endsWith(path.sep) ? mount.root : mount.root + path.sep;
      if (resolved !== mount.root && !resolved.startsWith(rootWithSep)) {
        status = 403;
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }

      let stat;
      try {
        stat = await fsp.stat(resolved);
      } catch {
        stat = null;
      }

      // 目录请求：补 index.html（不重定向，避免额外响应头）
      if (stat && stat.isDirectory()) {
        const indexPath = path.join(resolved, "index.html");
        try {
          stat = await fsp.stat(indexPath);
          if (stat.isFile()) {
            const body = await fsp.readFile(indexPath);
            status = 200;
            bytes = body.length;
            res.writeHead(200, { "Content-Type": mimeFor(indexPath), "Content-Length": body.length });
            res.end(req.method === "HEAD" ? undefined : body);
            return;
          }
        } catch {
          status = 404;
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not Found");
          return;
        }
      }

      if (!stat || !stat.isFile()) {
        status = 404;
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }

      const body = await fsp.readFile(resolved);
      status = 200;
      bytes = body.length;
      res.writeHead(200, { "Content-Type": mimeFor(resolved), "Content-Length": body.length });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch (error) {
      status = 500;
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Internal Error: " + error.message);
    } finally {
      requests.push({
        method: req.method,
        url: req.url,
        status,
        bytes,
        durationMs: Date.now() - startedAt,
      });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port || 0, host, resolve);
  });

  const port = server.address().port;
  const origin = `http://${host}:${port}`;

  return {
    origin,
    port,
    requests,
    /** 切换某个前缀挂载的目录（同端口、同源）。 */
    setMount(prefix, root) {
      const normalized = normalizePrefix(prefix);
      const entry = mountTable.find((m) => m.prefix === normalized);
      if (entry) {
        entry.root = path.resolve(root);
      } else {
        mountTable.push({ prefix: normalized, root: path.resolve(root) });
        mountTable.sort((a, b) => b.prefix.length - a.prefix.length);
      }
    },
    /** 当前挂载表快照（证据用）。 */
    mounts() {
      return mountTable.map((m) => ({ prefix: m.prefix, root: m.root }));
    },
    async close() {
      if (state.stopped) return;
      state.stopped = true;
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
