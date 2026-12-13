/**
 * 本地静态服务器：服务 vite build 产物，并下发与设计文档 V01 一致的 CSP / 隔离头。
 * 仅用于本机 PoC 验证，不对外网提供任何服务。
 */
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

export const SECURITY_HEADERS = Object.freeze({
  "Content-Security-Policy": [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
});

/**
 * @param {object} opts
 * @param {boolean} [opts.isolation=true] 是否下发 COOP/COEP/CORP。
 *   T04 要求验证「不依赖 COOP/COEP 的普通浏览器环境」，传 false 即可去掉隔离头（CSP 仍保留）。
 * @param {{key: Buffer|string, cert: Buffer|string}} [opts.tls] 提供时启动 HTTPS（Android 测试需要安全上下文）。
 * @param {string} [opts.publicHost] URL 中使用的主机名（HTTPS 下通常填局域网 IP）。
 */
export function startServer({ root, port = 0, host = "127.0.0.1", isolation = true, tls = null, publicHost = null } = {}) {
  const distRoot = resolve(root);
  const headers = { ...SECURITY_HEADERS };
  if (!isolation) {
    delete headers["Cross-Origin-Opener-Policy"];
    delete headers["Cross-Origin-Embedder-Policy"];
    delete headers["Cross-Origin-Resource-Policy"];
  }
  const handler = async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://${host}`);
      let pathname = decodeURIComponent(url.pathname);
      if (pathname.endsWith("/")) pathname += "index.html";
      const filePath = normalize(join(distRoot, pathname));
      if (!filePath.startsWith(distRoot)) {
        res.writeHead(403);
        res.end("forbidden");
        return;
      }
      const data = await readFile(filePath);
      res.writeHead(200, {
        "Content-Type": MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream",
        "Content-Length": data.length,
        "Cache-Control": "no-store",
        ...headers,
      });
      res.end(req.method === "HEAD" ? undefined : data);
    } catch (err) {
      if (err?.code === "ENOENT" || err?.code === "EISDIR") {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      res.writeHead(500);
      res.end(String(err));
    }
  };
  const server = tls ? createHttpsServer(tls, handler) : createServer(handler);
  return new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const { port: actualPort } = server.address();
      resolvePromise({
        server,
        url: `${tls ? "https" : "http"}://${publicHost ?? host}:${actualPort}/`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if (invokedDirectly) {
  const args = new Map(
    process.argv.slice(2).map((arg) => {
      const [k, ...rest] = arg.split("=");
      return [k.replace(/^--/, ""), rest.join("=")];
    }),
  );
  const root = resolve(args.get("dist") ?? "dist");
  const port = Number(args.get("port") ?? 5199);
  const { url, close } = await startServer({ root, port });
  console.log(`[serve-dist] root=${root}`);
  console.log(`[serve-dist] listening ${url}`);
  process.on("SIGINT", async () => {
    await close();
    process.exit(0);
  });
}
