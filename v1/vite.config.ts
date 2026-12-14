import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const BUILD_ID = (process.env.ONEPASS_V1_BUILD_ID ?? "").trim() || Date.now().toString(36);
const CACHE_NAME = `onepass-v1-${BUILD_ID}`;

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(full)));
    else out.push(full);
  }
  return out;
}

/**
 * 构建后把预缓存清单与构建号注入 dist/sw.js。
 * 清单在构建时静态确定，避免运行时枚举（离线首访即可完整缓存）。
 */
function serviceWorkerPlugin(): Plugin {
  let outDir = "dist";
  return {
    name: "onepass-sw-inject",
    apply: "build",
    configResolved(config) {
      outDir = config.build.outDir;
    },
    async closeBundle() {
      const dist = join(ROOT, outDir);
      const files = (await listFiles(dist))
        .map((file) => relative(dist, file).split(sep).join("/"))
        .filter((file) => file !== "sw.js")
        .sort();
      const precache = files.map((file) => `./${file}`);
      const swPath = join(dist, "sw.js");
      const template = await readFile(swPath, "utf8");
      const sw = template
        .replaceAll("__CACHE_NAME__", CACHE_NAME)
        .replace("__PRECACHE__", JSON.stringify(precache, null, 2))
        .replaceAll("__BUILD_ID__", BUILD_ID);
      await writeFile(swPath, sw, "utf8");
      console.log(`[v1] build ${BUILD_ID} · cache ${CACHE_NAME} · precache ${precache.length} files`);
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [vue(), tailwindcss(), serviceWorkerPlugin()],
  define: {
    __V1_BUILD_ID__: JSON.stringify(BUILD_ID),
  },
  worker: { format: "es" },
  build: {
    outDir: "dist",
    target: "es2022",
    assetsDir: "assets",
    // 两个 Argon2id wasm 都必须落成独立文件：SW 预缓存清单需要稳定路径，
    // 内联成 data: URL 会让“no-simd 回退路径”失去可验证的产物。
    assetsInlineLimit: 0,
    sourcemap: false,
  },
});
