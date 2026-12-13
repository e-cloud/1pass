/**
 * Android Chrome 手动验证页的本地服务器。
 *
 * 为什么需要它：手机访问 `http://<PC-IP>` 不是安全上下文，`crypto.subtle` 不存在，
 * 生产密码学路径无法运行。因此脚本用自签证书起一个 HTTPS 服务（仅局域网、仅测试）：
 *
 *   node scripts/serve-android.mjs [--port=8443] [--ip=192.168.1.10]
 *
 * 首次运行会用 Git 自带的 openssl 生成 30 天有效期的自签证书（存于
 * `reports/_raw/android-test-cert/`，不进入产物、不是秘密）。手机首次打开会提示证书
 * 不受信任，选择“高级 → 继续前往”即可；该页面只在本机局域网内可用。
 *
 * 页面路径：https://<PC-IP>:8443/android.html
 * 注意：Android 真机验证属于 Stage 1.1 的 UNVERIFIED 项，此脚本只提供可直接执行的入口，
 *       不代表已完成真机测试。
 */
import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureCert } from "./selfsigned.mjs";
import { startServer } from "./serve-dist.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const stage1 = resolve(root, "..");
const dist = join(root, "dist");
const certDir = join(stage1, "reports/_raw/android-test-cert");

const argv = new Map(
  process.argv.slice(2).map((arg) => {
    const [k, ...rest] = arg.split("=");
    return [k.replace(/^--/, ""), rest.join("=")];
  }),
);
const PORT = Number(argv.get("port") ?? 8443);

function pickLanIp(explicit) {
  if (explicit) return explicit;
  const nets = networkInterfaces();
  const preferred = [];
  const others = [];
  for (const list of Object.values(nets)) {
    for (const net of list ?? []) {
      if (net.family !== "IPv4" || net.internal) continue;
      if (/^192\.168\./.test(net.address) || /^10\./.test(net.address) || /^172\.(1[6-9]|2\d|3[01])\./.test(net.address)) {
        preferred.push(net.address);
      } else {
        others.push(net.address);
      }
    }
  }
  const chosen = preferred[0] ?? others[0];
  if (!chosen) throw new Error("未找到局域网 IPv4 地址；请用 --ip=<PC-IP> 显式指定");
  return chosen;
}

const LAN_IP = pickLanIp(argv.get("ip"));
if (!existsSync(join(dist, "android.html"))) throw new Error("缺少 dist/android.html，请先 npm run build");

const cert = ensureCert({ dir: certDir, sanIp: LAN_IP });
const { url, close } = await startServer({
  root: dist, port: PORT, host: "0.0.0.0", isolation: false,
  tls: { key: cert.key, cert: cert.cert }, publicHost: LAN_IP,
});
console.log("[serve-android] openssl:", cert.opensslVersion);
console.log(`[serve-android] 测试页： ${url}android.html`);
console.log(`[serve-android] 基准页： ${url}index.html（仅调试用）`);
console.log(`[serve-android] 证书： ${cert.certPath}`);
console.log("[serve-android] 手机与 PC 需同一局域网；首次打开接受自签证书；Ctrl+C 停止。");

process.on("SIGINT", async () => {
  await close();
  process.exit(0);
});
