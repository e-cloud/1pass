/**
 * 本地预览：把 dist 挂在 BASE 前缀下，模拟 GitHub Pages 项目子路径。
 * 不注入任何额外响应头（无 COOP/COEP/CSP），与 Pages 行为一致。
 *
 * 用法：node scripts/serve-pages.mjs [--port=48200] [--base=/1pass] [--root=dist]
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

const args = new Map(
  process.argv
    .slice(2)
    .filter((item) => item.startsWith("--"))
    .map((item) => {
      const [key, ...rest] = item.slice(2).split("=");
      return [key, rest.join("=")];
    }),
);
const PORT = Number(args.get("port") ?? 48200);
const BASE = (args.get("base") ?? "/1pass").replace(/\/$/, "");
const ROOT = path.resolve(args.get("root") ?? "dist");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".xml": "text/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    let pathname = decodeURIComponent(url.pathname);
    if (!pathname.startsWith(BASE)) {
      response.writeHead(302, { location: `${BASE}/` }).end();
      return;
    }
    pathname = pathname.slice(BASE.length) || "/";
    if (pathname.endsWith("/")) pathname += "index.html";
    const target = path.join(ROOT, pathname);
    if (!target.startsWith(ROOT)) {
      response.writeHead(403).end("forbidden");
      return;
    }
    let filePath = target;
    const info = await stat(target).catch(() => null);
    if (info?.isDirectory()) filePath = path.join(target, "index.html");
    const data = await readFile(filePath);
    response.writeHead(200, {
      "content-type": MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
      "content-length": data.length,
      "cache-control": "no-store",
    });
    response.end(data);
  } catch {
    response.writeHead(404).end("not found");
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[serve-pages] http://127.0.0.1:${PORT}${BASE}/  (root=${ROOT})`);
});
