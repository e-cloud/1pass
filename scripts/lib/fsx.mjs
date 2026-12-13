/**
 * 构建/测试脚本共用的文件工具。
 * 只用 Node 内置模块，避免为构建引入额外依赖。
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export async function listFilesRelative(dir, prefix = "") {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...(await listFilesRelative(path.join(dir, entry.name), rel)));
    } else {
      out.push(rel);
    }
  }
  return out.sort();
}

export async function readText(file) {
  return readFile(file, "utf8");
}

export async function writeText(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text, "utf8");
}

export async function copyTree(from, to) {
  await rm(to, { recursive: true, force: true });
  await mkdir(path.dirname(to), { recursive: true });
  await cp(from, to, { recursive: true });
}

export async function sha256File(file) {
  const hash = createHash("sha256");
  await new Promise((resolve, reject) => {
    const stream = createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", resolve);
    stream.on("error", reject);
  });
  return hash.digest("hex");
}

export async function dirSize(dir) {
  let total = 0;
  for (const rel of await listFilesRelative(dir)) {
    total += (await stat(path.join(dir, rel))).size;
  }
  return total;
}

/** 把模板里的 {{TOKEN}} 全部替换；缺少 token 直接报错，避免产出半成品。 */
export function fillTokens(template, values) {
  const missing = [];
  const out = template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, token) => {
    if (!(token in values)) {
      missing.push(token);
      return match;
    }
    return String(values[token]);
  });
  if (missing.length > 0) {
    throw new Error(`模板缺少替换值：${[...new Set(missing)].join(", ")}`);
  }
  return out;
}
