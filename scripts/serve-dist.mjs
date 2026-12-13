/**
 * 静态服务器：服务 dist/，用于本地验收与 E2E。
 * 只做静态托管与必要响应头，不实现任何应用逻辑。
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

// v1/入口 HTML 的保守 CSP：脚本只允许自身与 WASM 编译，不允许内联/外链/被嵌入。
// v0 是 2018 年的 Legacy 构建（含内联脚本），不做同样约束，保持其可运行。
const CSP_V1 =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; connect-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

export function createHandler({ getRoot, isolation = true }) {
  return async function handler(req, res) {
    const send = (status, headers = {}, body = "") => {
      res.writeHead(status, { "cache-control": "no-store", ...headers });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    try {
      if (req.method !== "GET" && req.method !== "HEAD") return send(405, { allow: "GET, HEAD" });
      const host = req.headers.host;
      const url = new URL(req.url ?? "/", `http://${host}`);
      let pathname = decodeURIComponent(url.pathname);
      if (pathname.includes("\0") || pathname.split("/").some((part) => part === "..")) return send(400);
      const root = getRoot();
      let file = path.join(root, pathname);
      if (pathname.endsWith("/")) file = path.join(file, "index.html");
      let info = await stat(file).catch(() => null);
      if (!info || !info.isFile()) {
        if (pathname.startsWith("/v1/") && !path.extname(pathname)) {
          file = path.join(root, "v1", "index.html");
          info = await stat(file).catch(() => null);
        } else if (pathname === "/v0" || pathname === "/v1" || pathname === "/") {
          file = path.join(root, pathname === "/" ? "" : pathname.slice(1), "index.html");
          info = await stat(file).catch(() => null);
        }
      }
      if (!info || !info.isFile()) return send(404, { "content-type": "text/plain; charset=utf-8" }, "Not Found\n");
      const headers = {
        "content-type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
        "content-length": String(info.size),
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "cross-origin-opener-policy": isolation ? "same-origin" : "unsafe-none",
        "cross-origin-embedder-policy": isolation ? "require-corp" : "unsafe-none",
        "cross-origin-resource-policy": isolation ? "same-origin" : "cross-origin",
      };
      const normalized = pathname.replace(/\\/g, "/");
      const isV1Document =
        (normalized === "/" || normalized.endsWith("/index.html") || normalized === "/v1" || normalized === "/v1/") &&
        !normalized.startsWith("/v0");
      if (isV1Document) headers["content-security-policy"] = CSP_V1;
      if (/\.(html|js|mjs|css|json|webmanifest)$/.test(file)) headers["cache-control"] = "no-store";
      res.writeHead(200, headers);
      if (req.method === "HEAD") return res.end();
      createReadStream(file).pipe(res);
    } catch (error) {
      send(500, { "content-type": "text/plain; charset=utf-8" }, `Server Error: ${error.message}\n`);
    }
  };
}

export async function startServer({ root = path.join(ROOT, "dist"), port = 48100, host = "127.0.0.1", isolation = true } = {}) {
  const holder = { root };
  const server = createServer(createHandler({ getRoot: () => holder.root, isolation }));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  return {
    server,
    url: `http://${host}:${actualPort}`,
    port: actualPort,
    setRoot(next) {
      holder.root = next;
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // 端口优先级：--port 参数 > PORT 环境变量 > 默认 48100
  const portArgIndex = process.argv.indexOf("--port");
  const portArg = portArgIndex >= 0 ? process.argv[portArgIndex + 1] : undefined;
  const port = Number(portArg ?? process.env.PORT ?? 48100);
  if (!Number.isInteger(port) || port <= 0) throw new Error(`非法端口：${portArg ?? process.env.PORT}`);
  const { url } = await startServer({ port });
  console.log(`[serve] ${url}/  (dist)`);
}
