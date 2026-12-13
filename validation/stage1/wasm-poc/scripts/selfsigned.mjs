/**
 * 自签证书生成（仅本机测试用，不进入发行产物）。
 * 依赖 Git for Windows 自带的 openssl；Node 原生没有生成 X.509 的公开 API。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function findOpenssl() {
  const candidates = [
    process.env.OPENSSL_BIN,
    "C:\\Program Files\\Git\\usr\\bin\\openssl.exe",
    "C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe",
    "openssl",
  ].filter(Boolean);
  for (const bin of candidates) {
    const res = spawnSync(bin, ["version"], { encoding: "utf8" });
    if (res.status === 0) return { bin, version: res.stdout.trim() };
  }
  throw new Error("未找到 openssl：请安装 Git for Windows，或设置 OPENSSL_BIN 指向 openssl 可执行文件");
}

/** @returns {{key: Buffer, cert: Buffer, certPath: string, san: string, opensslVersion: string}} */
export function ensureCert({ dir, sanIp, days = 30 }) {
  const keyPath = join(dir, "key.pem");
  const certPath = join(dir, "cert.pem");
  const sanPath = join(dir, "san.txt");
  const san = `DNS:localhost,IP:127.0.0.1,IP:${sanIp}`;
  const openssl = findOpenssl();
  mkdirSync(dir, { recursive: true });
  const stale = !existsSync(keyPath) || !existsSync(certPath) || !existsSync(sanPath)
    || readFileSync(sanPath, "utf8").trim() !== san;
  if (stale) {
    const res = spawnSync(
      openssl.bin,
      [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", String(days),
        "-keyout", keyPath, "-out", certPath,
        "-subj", "/CN=onepass-android-test",
        "-addext", `subjectAltName=${san}`,
      ],
      { encoding: "utf8" },
    );
    if (res.status !== 0) throw new Error(`openssl 生成证书失败：${res.stderr || res.stdout}`);
    writeFileSync(sanPath, `${san}\n`, "utf8");
  }
  return { key: readFileSync(keyPath), cert: readFileSync(certPath), certPath, san, opensslVersion: openssl.version };
}
