# OnePass Modern · Stage 1 / 1.1（V01–V05 最小验证 + 冻结准备）

本目录是《OnePass Modern Technical Design v0.2.1 Final》Stage 1 的可运行交付物：
**最小密码学 PoC + 独立参考实现 + 黄金向量 + 性能/边界/域名验证 + 原始证据**。

> 状态：**未冻结**。`golden_vectors.json` 与 `v05_domain.json` 均为 `DRAFT-NOT-FROZEN`；KDF 参数 m/t/p 维持 `CANDIDATE`。
> 所有测试输入均为虚构数据；未使用真实主密码、账户密码、秘密 Salt 或 KDBX。

Stage 1.1 增量（2026-12-13）：协议一致性/证据一致性/域名规则/浏览器与选参已完成核查与修订，
产出 [`PROTOCOL_DRAFT.md`](PROTOCOL_DRAFT.md) 与 [`reports/Stage1.1_验证总结.md`](reports/Stage1.1_验证总结.md)；
**Android 真机仍 UNVERIFIED**，不宣布冻结。

## 目录

```
onepass-modern-stage1/
├─ reference/                 # Python 独立参考实现 + 向量生成 + KAT/边界/概率/域名测试
│  ├─ onepass_ref.py          # 协议参考实现（与 JS 不共享代码）
│  ├─ v05_domain.py           # 域名规则参考实现（urllib + idna + 自写 PSL 匹配器）
│  ├─ v05_psl_upgrade_sim.py  # PSL 规则升级模拟（API 层）
│  ├─ vectors/                # 黄金向量（草案态）、KDF 交叉、V05 域名输入/向量
│  └─ requirements.txt        # Python 依赖（argon2-cffi / idna / tldextract）
├─ wasm-poc/                  # 最小浏览器 PoC（Vite + Dedicated Worker + WASM）
│  ├─ shared/protocol.mjs     # 协议 JS 参考实现
│  ├─ shared/domain.mjs       # 域名规则 JS 实现（WHATWG URL + tldts）
│  ├─ src/worker.js           # Worker：WASM 加载、derive、两库对比
│  ├─ scripts/*.mjs           # 向量/错误/边界/域名/性能/浏览器验证脚本
│  └─ android.html + src/android.js + scripts/serve-android.mjs  # Android 测试页（HTTPS + 自签证书）
├─ PROTOCOL_DRAFT.md          # 冻结前协议草案（DRAFT-NOT-FROZEN）
└─ reports/
   ├─ Stage1_总览.md          # 状态矩阵、交付清单、复现命令、22 项唯一决策
   ├─ V01..V05_验证报告.md    # 每份含 §14.1 YAML 回传块 + 详细证据
   ├─ Stage1.1_验证总结.md    # 修正项/测试结果/输出影响/决策/阻塞/后续
   ├─ _raw/                   # 原始 JSON/TXT 证据 + MANIFEST.txt（sha256）
   └─ evidence/               # 页面截图
```

## 快速开始

```powershell
cd E:\github\group-e-cloud\1pass\onepass-modern-stage1
.\.venv\Scripts\python.exe -m pip install -r reference\requirements.txt
npm --prefix wasm-poc install --no-audit --no-fund

# 向量与参考实现
.\.venv\Scripts\python.exe reference\gen_vectors.py
.\.venv\Scripts\python.exe reference\kat.py
.\.venv\Scripts\python.exe reference\v05_domain.py

# Node 侧
node wasm-poc\scripts\verify-vectors.mjs
node wasm-poc\scripts\verify-errors.mjs
node wasm-poc\scripts\wire-check.mjs
node wasm-poc\scripts\boundary-check.mjs

# 浏览器（Chrome/Edge 已安装即可；无浏览器会明确报错）
npm --prefix wasm-poc run build
node wasm-poc\scripts\poc-check.mjs --warm-rounds=20 --cold-runs=5
node wasm-poc\scripts\v05-check.mjs
node wasm-poc\scripts\v05-check.mjs --browser=edge
node wasm-poc\scripts\v05-domains.mjs
node wasm-poc\scripts\t04-check.mjs

# Android 测试页（手机与电脑同一 Wi-Fi；使用自签证书）
npm --prefix wasm-poc run serve:android
# 手机打开 https://<局域网IP>:8443/android.html → 继续访问 → 用虚构数据点三个按钮
```

完整命令与顺序见 `reports/Stage1_总览.md` §3。

## 当前结论（详见报告）

| 任务 | 状态 |
| --- | --- |
| V01 候选库/供应链/PoC | PASS（桌面 Chromium）；PARTIAL（跨平台、上游审计） |
| V02 性能与选参 | PARTIAL：桌面 Chrome 完成；**Android BLOCKED** |
| V03 协议核查/向量 | PASS（向量层）；冻结 BLOCKED（待参数与域名决断） |
| V04 边界/概率 | PASS；字符集质量门待决策 |
| V05 域名/PSL | PARTIAL：桌面 Chrome/Edge + Python 一致；Android BLOCKED；2 例 WHATWG IPv4 差异已登记 |

## 明确边界

- 不是完整 PWA：无 Profile 存储、无离线/同步、无产品 UI。
- 未集成 Legacy，未读取或迁移任何既有配置。
- 未引入多算法框架/插件/后端协商层；双库仅用于验证。
- 没有 Android/Safari/iOS 真机数据，相关任务标记 PARTIAL/BLOCKED，不作推断。
- 未冻结任何参数或向量。
- 未开发完整 PWA / Android App / 扩展；未集成 Legacy；未引入多算法框架。

## 下一步

1. 用日常手机执行 `PROTOCOL_DRAFT.md` §9 的 Android 测试页并回传 JSON。
2. 确认 `reports/Stage1_总览.md` §6 的 22 项唯一决策（含 m/t/p 定稿）。
3. 按确认后的参数重生成正式黄金向量（v1），`PROTOCOL_DRAFT.md` → `PROTOCOL.md` 并冻结。
4. 冻结后进入最小 PWA（V06）：Profile/Exception 运行时、恢复与迁移验收。
