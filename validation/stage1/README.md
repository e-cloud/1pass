# OnePass Modern · 独立复核入口

本目录保留 OnePass Modern 的**独立复核资产**：与生产代码不共享实现的 Python 参考实现、黄金向量，以及最小 WASM PoC 与复核脚本。协议与 KDF 参数已**正式冻结**（`onepass-modern-v1`），规范见 [`docs/PROTOCOL.md`](../../docs/PROTOCOL.md)；本文只说明如何复核，不重复协议内容。

> 所有测试输入均为虚构数据；未使用真实主密码、账户密码、秘密 Salt 或 KDBX。
> 本目录不是产品代码，不进入前端构建，不用于真实账户。

## 目录

```
validation/stage1/
├─ reference/                     # Python 独立参考实现 + 向量 + KAT/边界/域名测试
│  ├─ onepass_ref.py              # 协议参考实现（与 JS 不共享代码）
│  ├─ kat.py                      # RFC 9106 Argon2id KAT
│  ├─ boundary_v11.py             # 边界向量复核
│  ├─ verify_golden_frozen.py     # 冻结向量独立复算
│  ├─ gen_vectors.py              # 向量生成器
│  ├─ v05_domain.py               # 域名规则参考实现
│  ├─ v05_psl_upgrade_sim.py      # PSL 规则升级模拟
│  ├─ vectors/                    # 黄金向量（FROZEN）、错误、KDF 交叉、域名输入/向量
│  └─ requirements.txt            # Python 依赖（argon2-cffi / idna / tldextract）
└─ wasm-poc/                      # 最小浏览器 PoC（Vite + Dedicated Worker + WASM）
   ├─ shared/protocol.mjs         # 协议 JS 参考实现
   ├─ shared/domain.mjs           # 域名规则 JS 实现（WHATWG URL + tldts）
   ├─ src/worker.js               # Worker：WASM 加载、derive
   ├─ scripts/*.mjs               # 向量/错误/边界/域名/浏览器复核脚本
   ├─ android.html + src/android.js + scripts/serve-android.mjs  # Android 手工测试页（HTTPS + 自签证书）
   └─ package.json
```

历史 V01–V05 报告、`PROTOCOL_DRAFT.md`、Stage1.1 总结、原始 JSON/截图与 `MANIFEST.txt` 已归档于 git 历史提交 `e86e213`，不再纳入版本库（本地测试可能重新生成 gitignored 的 `reports/`）：

```pwsh
git show e86e213:validation/stage1/reports/
git show e86e213:validation/stage1/PROTOCOL_DRAFT.md
```

## 复核命令（仓库根执行）

```pwsh
# 依赖
npm ci --prefix validation/stage1/wasm-poc
python -m venv validation/stage1/.venv
validation/stage1/.venv/Scripts/python.exe -m pip install -r validation/stage1/reference/requirements.txt

# Node 侧：双侧实现复核黄金向量与域名规则
node validation/stage1/wasm-poc/scripts/verify-vectors.mjs
node validation/stage1/wasm-poc/scripts/v05-domains.mjs

# Python 侧：KAT 与边界向量
validation/stage1/.venv/Scripts/python.exe validation/stage1/reference/kat.py
validation/stage1/.venv/Scripts/python.exe validation/stage1/reference/boundary_v11.py
```

可选的补充复核（需本机 Chrome/Edge）：

```pwsh
node validation/stage1/wasm-poc/scripts/verify-errors.mjs
node validation/stage1/wasm-poc/scripts/wire-check.mjs
node validation/stage1/wasm-poc/scripts/boundary-check.mjs
npm --prefix validation/stage1/wasm-poc run build
node validation/stage1/wasm-poc/scripts/poc-check.mjs --warm-rounds=20 --cold-runs=5
node validation/stage1/wasm-poc/scripts/v05-check.mjs
```

Android 手工测试页（手机与电脑同一 Wi-Fi；自签证书，仅用于虚构数据）：

```pwsh
npm --prefix validation/stage1/wasm-poc run serve:android
# 手机打开 https://<局域网IP>:8443/android.html → 继续访问 → 按页面提示操作
```

CI 中对应 `vectors` job（见 [`docs/CI.md`](../../docs/CI.md)）：Node 双侧实现复核、域名规则、Python KAT 与边界向量；向量与 WASM 的 SHA-256 由 `scripts/ci/check-integrity.mjs` 固定。

## 边界

- 不是完整 PWA：无 Profile 存储、无离线/同步、无产品 UI。
- 不集成 Legacy，不读取或迁移任何既有配置。
- 未引入多算法框架/插件/后端协商层；双库仅用于复核。
- 未开发完整 PWA / Android App / 扩展。
- Android/iOS、Safari/Firefox、真实读屏与跨应用剪贴板仍为未验证/PARTIAL，见 [`docs/RELEASE.md`](../../docs/RELEASE.md) §7。
