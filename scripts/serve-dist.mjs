/**
 * 本地静态服务：模拟 GitHub Pages 的纯静态行为。
 *
 * 生产目标是 GitHub Pages —— 它不会注入 CSP / COOP / COEP / CORP / Referrer-Policy
 * 等任何附加安全响应头。本地验收必须与生产一致，否则测试通过不代表线上可用，
 * 因此默认只做「静态文件 + MIME + 目录索引」，不隐藏任何部署差异。
 *
 * `--isolation` 仅用于需要 crossOriginIsolated 的其他实验（例如性能对照），
 * 不作为验收路径；它只加 COOP/COEP/CORP，不加 CSP。
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
};

/** 这些类型不缓存，保证本地反复加载时拿到刚构建的产物。 */
const NO_STORE_TYPES = new Set([".html", ".js", ".mjs", ".css", ".json", ".webmanifest"]);

function ensureInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

function createHandler({ getRoot, isolation = false }) {
  return async (req, res) => {
    const send = (status, headers, body) => {
      res.writeHead(status, headers);
      res.end(body);
    };

    if (req.method !== "GET" && req.method !== "HEAD") {
      return send(405, { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" }, "Method Not Allowed\n");
    }

    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      return send(400, { "content-type": "text/plain; charset=utf-8" }, "Bad Request\n");
    }

    let pathname = url.pathname;
    if (pathname.includes("\0") || pathname.includes("\r") || pathname.includes("\n")) {
      return send(400, { "content-type": "text/plain; charset=utf-8" }, "Bad Request\n");
    }
    try {
      pathname = decodeURIComponent(pathname);
    } catch {
      return send(400, { "content-type": "text/plain; charset=utf-8" }, "Bad Request\n");
    }
    // 目录请求必须带尾斜杠（GitHub Pages 会 301），先记录原始请求路径用于重定向。
    const requestedPath = url.pathname;

    const root = getRoot();
    let file = path.resolve(root, `${pathname.replace(/^\/+/, "")}`);
    if (!ensureInside(root, file)) {
      return send(403, { "content-type": "text/plain; charset=utf-8" }, "Forbidden\n");
    }

    let info = await stat(file).catch(() => null);
    if (info?.isDirectory()) {
      if (!requestedPath.endsWith("/")) {
        // 与 GitHub Pages 一致：/v1 → 301 /v1/（保留查询串）。
        const location = `${requestedPath}/${url.search}`;
        return send(301, { location, "content-type": "text/plain; charset=utf-8" }, `Moved Permanently: ${location}\n`);
      }
      file = path.join(file, "index.html");
      info = await stat(file).catch(() => null);
    }

    if (!info?.isFile()) {
      return send(404, { "content-type": "text/plain; charset=utf-8" }, "Not Found\n");
    }

    const ext = path.extname(file).toLowerCase();
    const headers = {
      "content-type": MIME[ext] ?? "application/octet-stream",
      "content-length": String(info.size),
    };
    if (NO_STORE_TYPES.has(ext)) headers["cache-control"] = "no-store";
    if (isolation) {
      headers["cross-origin-opener-policy"] = "same-origin";
      headers["cross-origin-embedder-policy"] = "require-corp";
      headers["cross-origin-resource-policy"] = "same-origin";
    }

    if (req.method === "HEAD") {
      res.writeHead(200, headers);
      return res.end();
    }
    const body = await readFile(file);
    return send(200, headers, body);
  };
}

export function startServer({ root = path.join(ROOT_DIR, "dist"), port = 48100, host = "127.0.0.1", isolation = false } = {}) {
  let currentRoot = root;
  const server = createServer(createHandler({ getRoot: () => currentRoot, isolation }));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const actualPort = server.address().port;
      resolve({
        server,
        url: `http://${host}:${actualPort}`,
        port: actualPort,
        setRoot(nextRoot) {
          currentRoot = nextRoot;
        },
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const portArg = process.argv.indexOf("--port");
  const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : Number(process.env.PORT ?? 48100);
  const isolation = process.argv.includes("--isolation");
  const server = await startServer({ port, isolation });
  console.log(`[serve] ${server.url} · root=${path.join(ROOT_DIR, "dist")}`);
  if (isolation) console.log("[serve] isolation=on（仅实验用，不作为验收路径）");
  else console.log("[serve] 纯静态：不注入 CSP/COOP/COEP/CORP/Referrer-Policy（与 GitHub Pages 一致）");
}
