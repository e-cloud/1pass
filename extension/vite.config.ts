import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
/** 原型验证构建会额外包含 verify.html；正式构建永远不包含测试入口。 */
const PROTO = process.env.ONEPASS_EXT_PROTO === "1";
const OUT_DIR = process.env.ONEPASS_EXT_OUT_DIR || (PROTO ? "dist-proto" : "dist");

/** 把源 manifest.json 复制到构建产物根目录（保持扩展包根目录就是 manifest.json）。 */
function copyManifestPlugin(): Plugin {
  return {
    name: "onepass-ext-copy-manifest",
    apply: "build",
    async closeBundle() {
      const target = resolve(ROOT, OUT_DIR, "manifest.json");
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, await readFile(resolve(ROOT, "manifest.json"), "utf8"), "utf8");
    },
  };
}

const input: Record<string, string> = {
  popup: resolve(ROOT, "popup.html"),
  options: resolve(ROOT, "options.html"),
  generator: resolve(ROOT, "generator.html"),
};
if (PROTO) input.verify = resolve(ROOT, "verify.html");

export default defineConfig({
  base: "./",
  plugins: [vue(), tailwindcss(), copyManifestPlugin()],
  worker: { format: "es" },
  build: {
    outDir: OUT_DIR,
    emptyOutDir: true,
    target: "es2022",
    assetsDir: "assets",
    // WASM 必须落成独立文件，Worker 内 fetch 才能走 chrome-extension:// 本地资源。
    assetsInlineLimit: 0,
    sourcemap: false,
    rollupOptions: { input },
  },
});
