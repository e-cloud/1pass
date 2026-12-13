import { defineConfig } from "vite";

/**
 * V01 最小 PoC 的 Vite 生产构建配置。
 * - 单页、无框架、无 PWA/Service Worker；
 * - worker 采用 ES module 格式，WASM 作为同源静态资源（不使用 CDN、不内联大体积 wasm）；
 * - 关闭 modulepreload polyfill，避免生产构建注入内联脚本（CSP 要求）。
 */
export default defineConfig({
  base: "/",
  build: {
    target: "es2022",
    modulePreload: { polyfill: false },
    sourcemap: false,
    assetsInlineLimit: 0,
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: "index.html",
        v05: "v05.html",
        android: "android.html",
      },
    },
  },
  worker: { format: "es" },
  server: { port: 5174, strictPort: true },
  preview: { port: 4174, strictPort: true },
});
