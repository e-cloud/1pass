# OnePass Modern Stage 1 总览：V01–V05 最小验证交付

> 基线文档：《OnePass Modern Technical Design v0.2.1 Final》（`E:\github\group-e-cloud\1pass\OnePass_Modern_Technical_Design_v0.2.1_Final.md`，sha256 见 §5）。
> 本总览只汇总事实与证据索引；各项细节以对应验证报告与原始数据为准。
> 生成日期：2026-12-12 至 2026-12-13（Asia/Shanghai）。

---

## 0. Stage 1.1 增量（2026-12-13）

- **修正 7 类问题**（详见 [Stage1.1_验证总结](Stage1.1_验证总结.md) §1）：LE/BE 报告笔误；hash-wasm 的 AD 假覆盖；V02 基准相位缺陷与 RFC 第二推荐配置错误；冷启动口径混用；V04 非法用例/长度表述；决策编号重复。
- **新增证据与产物**：`PROTOCOL_DRAFT.md`（DRAFT-NOT-FROZEN）；重跑 `wire-check`（线级 BE 核查 15/15）、`boundary-check`（JS/Python 49 例等价）、`t04-check`（隔离/无 COOP-COEP/强制非 SIMD/一次性 Worker 4/4 PASS）、Android HTTPS 测试页与 `android-page-check`（桌面 PASS，真机 UNVERIFIED）；V05 用例扩至 55（53 一致 + 2 登记差异，unexpected=0）。
- **未改变密码输出**：T03 重生成的 25 条向量逐密码与 pre-T03 一致；错误向量未变；Protocol 常量未改。
- **状态更新**：仍 `DRAFT-NOT-FROZEN`；Android V02/V05 维持 BLOCKED（待用户真机执行）；待确认决策统一为 §6 的 **22 项**。

---

## 1. 状态矩阵

| 任务 | 内容 | 状态 | 报告 |
| --- | --- | --- | --- |
| V01 | Argon2id 候选库、供应链与最小浏览器 PoC | **PASS（桌面 Chromium）/ PARTIAL（跨平台、上游审计）** | [V01 报告](V01_验证报告.md) |
| V02 | 性能、内存与 m/t/p 选参（要求真机） | **PARTIAL（桌面 Chrome 完成；Android BLOCKED）** | [V02 报告](V02_验证报告.md) |
| V03 | 协议标准核查、独立参考实现与黄金向量 | **PASS（向量层）；冻结门槛 BLOCKED（等参数/域名决断）** | [V03 报告](V03_验证报告.md) |
| V04 | 拒绝采样、策略概率与失败边界 | **PASS（边界/概率）；字符集质量门待决策** | [V04 报告](V04_验证报告.md) |
| V05 | PSL/域名规则、Unicode 与浏览器一致性 | **PARTIAL（桌面 Chrome/Edge + Python 一致；Android BLOCKED；IPv4 差异已登记）** | [V05 报告](V05_验证报告.md) |

**当前没有任何候选参数被冻结**：`golden_vectors.json`、`v05_domain.json` 均为 `DRAFT-NOT-FROZEN`；m/t/p 维持 `CANDIDATE`。冻结须先有 §6 的决策结论。

---

## 2. 交付物清单

### 2.1 代码（可运行的最小 PoC + 独立参考实现）

| 路径 | 说明 |
| --- | --- |
| `wasm-poc/shared/protocol.mjs` | 协议 JS 参考实现：NFC/限额 → Argon2id(K) → Context → HMAC 计数器流 → 拒绝采样 → 派生结果（含 `samplePasswordFromSource` 可注入流） |
| `wasm-poc/src/worker.js` | Dedicated Worker：加载 WASM、暴露 derive/PoC 探针、两库对比、一次性 Worker 支持 |
| `wasm-poc/shared/domain.mjs` | 域名规则 JS 实现（WHATWG URL 解析 + tldts eTLD+1 + 回退/确认标记） |
| `wasm-poc/src/main.js`、`wasm-poc/index.html`、`wasm-poc/v05.html`、`wasm-poc/src/v05.js` | PoC 页面（含性能测量、两库对比、域名解析对照） |
| `reference/onepass_ref.py` | Python 独立参考实现（不共享 JS 代码；自写 HMAC 流与采样器） |
| `reference/v05_domain.py` | Python 域名规则参考实现（urllib + idna + 自写 PSL 匹配器） |
| `reference/gen_vectors.py`、`gen_error_vectors.py`、`gen_kdf_cross.py` | 向量生成（25 协议向量 + 5 Profile 指纹 + 28 拒绝向量 + 10 KDF 交叉） |
| `reference/kat.py`、`test_boundaries.py`、`v04_probability.py` | RFC KAT、V04 边界测试、V04 概率分析 |
| `reference/v05_psl_upgrade_sim.py` | PSL 规则升级模拟（API 层） |
| `wasm-poc/scripts/*.mjs` | Node 侧验证：`verify-vectors`、`verify-errors`、`kat-node`、`test-boundaries`、`v05-domains`、`v05-check`、`diag-console`、`poc-check`、`probe_memory`、`serve-dist`、`copy-vectors` |

### 2.2 向量与原始数据

| 路径 | 内容 |
| --- | --- |
| `reference/vectors/golden_vectors.json` | 25 协议向量 + 5 Profile 指纹；聚合 SHA-256 `2ff9d13ed25674cd0a2331c36db1212df94cc9a0646c8f72a0892590cc346f53`；`DRAFT-NOT-FROZEN` |
| `reference/vectors/kdf_cross.json` | 10 组 Argon2id 交叉输入/输出（含 RFC 9106 官方向量） |
| `reference/vectors/v05_domain_inputs.json` / `v05_domain.json` | 41 个域名用例与浏览器黄金向量（含 2 条登记差异） |
| `reports/_raw/*.json` / `*.md` / `*.txt` | 全部原始测量与逐用例结果（清单见 §7） |
| `reports/evidence/v01_poc.png`、`v05_domain.png` | 页面截图 |

### 2.3 报告

`reports/V01_验证报告.md` … `V05_验证报告.md`，每份均以 §14.1 的 YAML 回传块开头（task/status/environment/sources/commands/artifacts/findings/recommendation/impact/unverified），后接详细证据。

---

## 3. 复现命令（按序）

```powershell
# 0) 环境
cd E:\github\group-e-cloud\1pass\onepass-modern-stage1
.\.venv\Scripts\python.exe -m pip install -r reference\requirements.txt
npm --prefix wasm-poc install --no-audit --no-fund

# 1) 向量与参考实现
.\.venv\Scripts\python.exe reference\gen_vectors.py
.\.venv\Scripts\python.exe reference\gen_error_vectors.py
.\.venv\Scripts\python.exe reference\gen_kdf_cross.py
.\.venv\Scripts\python.exe reference\kat.py
.\.venv\Scripts\python.exe reference\test_boundaries.py
.\.venv\Scripts\python.exe reference\v04_probability.py

# 2) Node / 浏览器
node wasm-poc\scripts\kat-node.mjs
node wasm-poc\scripts\verify-vectors.mjs
node wasm-poc\scripts\verify-errors.mjs
node wasm-poc\scripts\test-boundaries.mjs
npm --prefix wasm-poc run build
node wasm-poc\scripts\poc-check.mjs            # Chrome；加 --browser=edge 跑 Edge
node wasm-poc\scripts\v05-domains.mjs
node wasm-poc\scripts\v05-check.mjs            # Chrome
node wasm-poc\scripts\v05-check.mjs --browser=edge

# 3) 域名参考与规则升级模拟
.\.venv\Scripts\python.exe reference\v05_domain.py
.\.venv\Scripts\python.exe reference\v05_psl_upgrade_sim.py

# 4) 内存探针（可选）
cd wasm-poc
node scripts\probe_memory.mjs
```

> Windows 上 `poc-check`/`v05-check` 需 Chrome（默认）或 Edge（`--browser=edge`）；无浏览器时该步会明确报错，而不是空跑。

---

## 4. 关键量化结果

| 指标 | 结果 | 出处 |
| --- | --- | --- |
| 协议黄金向量 | 25 条 + 5 指纹，660 项断言，失败 0 | `verify_node.json` |
| 浏览器复现 | 协议页 Chrome 50/50（25 向量 × 2 后端）；域名页 Chrome 39/39、Edge 39/39 | `poc_browser.json`、`v05_browser_chrome.json`、`v05_browser_edge.json` |
| KDF 一致性 | Node argon2id 与 Python argon2-cffi 10 组逐字节一致（含 RFC 9106 secret+AD `0d640df5…`）；hash-wasm 仅 8 组无 AD 输入一致（其 AD 参数被静默忽略，Stage 1.1 更正） | `kdf_cross.json`、`secret_ad_probe.json` |
| 热派生 p50（桌面 Chrome，SIMD） | Stage 1：A 170.28 / B 161.16 / C 349.80 / D 502.90 ms；Stage 1.1 复测：A 176.57 / B 167.05 / C 360.29 / D 511.99 ms | `perf_desktop.json`、`perf_desktop_v11.json` |
| 冷路径首次密码总计 p50 | Stage 1：287.15 ms（argon2id-lib）/254.71 ms（hash-wasm）；Stage 1.1 复测：190.43 ms（argon2id-lib，spawn+setup+首次派生），属运行间波动 | `perf_desktop.json`、`perf_desktop_v11.json` |
| 边界用例 | Python 84/84、JS 84/84、跨实现 84/84 | `v04_python.json`、`v04_js.json` |
| 概率最坏合法字符集 | P(4096 次失败)≈56.37%（mask=7、L=3、N=35） | `v04_probability.json` |
| 字节预算最紧点 | N=86、L=128：均值 780,336 B，切比雪夫超额界 ≤5.296e-6 | `v04_probability.json` |
| 域名用例 | 41 例：一致 39、登记差异 2、意外差异 0 | `v05_domain_compare.json` |
| PoC 体积/内存 | 应用代码 59,217 B（22,399 B gzip）；页面内存 1.40 MB；WASM 堆 65→128.06 MiB 不回落 | `poc_page_bundle.json`、`perf_desktop.json` |

---

## 5. 证据可信度声明

| 证据类型 | 覆盖 | 不能外推的结论 |
| --- | --- | --- |
| 真实浏览器（Chrome 159 / Edge 158，headless） | V01 向量、V02 性能、V05 域名 | 不能外推到 Android/iOS/Safari/Firefox |
| 真机（Android） | **无** | 不得声称“移动端已验证”“真机性能达标” |
| Node / Python 交叉 | 向量、KDF、边界、域名 | 不能代替浏览器对 WASM/WebCrypto 的实现差异 |
| 静态源码核查 | 两库 API/内存实现、PSL 解析 | 不能替代第三方审计与渗透测试 |
| 构建可复现 | 同机同源码两次构建 10/10 产物一致 | 不能外推到不同 Node/Vite/OS 组合 |

构建锁定值：Node `v24.20.0`、npm `10.8.1`、Vite `8.4.2`、argon2id `1.0.1`、hash-wasm `4.13.0`、tldts `7.6.7`、puppeteer-core `26.1.0`、Python `3.12.3`、argon2-cffi `25.1.0`。

---

## 6. 待确认决策（**22 项唯一事项**，按报告分组；D-V02-03 与 D-V01-01 为同一事项，不重复计数）

> 这些决策不是“实现细节”，而是会改变协议输出、兼容性或安全边界的取舍。未确认前不冻结。

| ID | 问题 | 建议 |
| --- | --- | --- |
| D-V01-01 | 是否强制每次生成使用一次性 Worker | 是（每次走冷路径，本机总耗时约 190–287 ms，UI 提示） |
| D-V01-02 | 候选库选型 | `argon2id@1.0.1` 唯一候选，hash-wasm 仅测试对照 |
| D-V01-03 | 是否随包发布 no-simd.wasm | 是（+1,332 B gzip） |
| D-V01-04 | wasm 哈希 + npm audit 是否入 CI 门禁 | 是 |
| D-V01-05 | 无第三方审计的风险接受方式 | 文档登记已知风险，不阻断 Stage 2 |
| D-V01-06 | 跨平台验证排期 | Android/Safari/Firefox 各 ≥1 台；完成前不得冻结 |
| D-V02-01 | 是否接受「桌面数据 + 待 Android 补测」作为 Stage 1 的 PARTIAL 交付 | A：接受并继续，但冻结必须等真机 |
| D-V02-02 | 是否采纳 B（65536/3/1）作为**待冻结**候选 | A：采纳 B（变体，非 RFC 原文配置）；参数未冻结 |
| D-V02-03 | 是否确认「一次性 Worker」策略（= D-V01-01） | A：是；本行不重复计数 |
| D-V02-04 | Android 最低支持门槛（机型年份/RAM/Chrome 版本） | A：3 年内、≥4 GB、Chrome 最新两版 |
| D-V03-01 | 向量冻结是否需第二独立实现复核 | A：需要，可延期至 Stage 2 前 |
| D-V03-02 | 向量文件是否随产品发布 | A：仅测试包/仓库保留 |
| D-V03-03 | 错误 message 定用户文案还是调试文案 | A：调试文案（英文固定），UI 另映射 |
| D-V03-04 | 冻结后参数变更用版本号并行还是覆盖 | A：版本化（v1/v2 并行） |
| D-V04-01 | 是否采纳字符集质量门（q≥0.003367 / P≤1e-6） | A：采纳 |
| D-V04-02 | 拒绝 UX 提示方式 | A+B：提示补充稀有类别字符或降低必含要求 |
| D-V04-03 | 4096/1 MiB/长度 1–128 是否冻结 | A：冻结 |
| D-V04-04 | Python 错误属性布局是否统一 | A：增加同名只读属性 |
| D-V05-01 | PSL 依赖固定方式 | A：tldts 7.6.7 + bundle sha256 |
| D-V05-02 | Python 是否补齐 WHATWG IPv4 | A：补齐 |
| D-V05-03 | 未知后缀/内网是否强制确认 | A：强制 |
| D-V05-04 | Site ID 是否允许用户手动修改 | A：允许 |
| D-V05-05 | localhost 全端口同一 Site ID 是否接受 | A：接受（例外用 accountId） |

---

## 7. 关键发现与最小修订

| 编号 | 级别 | 发现 | 最小修订 | 对安全性/输出/恢复的影响 |
| --- | --- | --- | --- | --- |
| P-V01-1 | 中 | 两库的长度校验对 `Uint8Array` 不生效（5 字节密码不被拒绝） | 协议层自行校验字节长度（`onepass_ref.py`/`protocol.mjs` 已做；**不依赖库校验**） | 输出不变；避免“以为库在兜底”的错觉 |
| P-V01-2 | 中 | argon2id WASM 计算后 block 区残留且线性内存不回缩 | 生产每次派生用一次性 Worker + 明确“内存清零”不可宣称 | 不改密码字节；影响内存硬性与多 Profile 隔离声明 |
| P-V01-3 | 低 | 上游无公开第三方审计 | 锁定 wasm SHA-256 + `npm audit` 入 CI | 供应链可追溯性，不影响密码学 |
| P-V04-1 | 中 | 最坏合法字符集约 56% 概率 4096 次耗尽 | 加字符集质量门（D-V04-01） | 安全不变；仅把“几乎必败”输入提前拒绝；失败恢复指引明确 |
| P-V04-2 | 低 | Python/JS 错误属性布局不一致 | Python 增加同名只读属性 | 无输出影响；防跨语言误用 |
| P-V05-1 | 中 | 生产与参考 PSL 快照不同源（2026-05-24 vs 2025-04-07） | 以 tldts bundle 为唯一快照，Python 对齐或标注仅对照 | 影响未来新后缀的 Site ID 建议，不影响已保存值 |
| P-V05-2 | 低 | Python 未实现 WHATWG IPv4 简写 | 补齐或固定“浏览器为准”并登记差异 | 仅参考实现一致性 |

完整清单见各报告 §6/§7。

---

## 8. 明确未做（边界声明）

1. **未开发完整 PWA**；只有最小 PoC 页面与 Worker，无 Profile 存储、无离线/同步、无 UI 产品化。
2. **未集成 Legacy**；未读取、未比对、未迁移任何 Legacy 配置或数据。
3. **未使用真实主密码/账户密码/秘密 Salt/KDBX**；全部为虚构测试输入。
4. **未实现多算法框架/插件系统/后端协商层**；双库并存仅用于验证。
5. **Android 真机、Safari、iOS 未验证**；相关任务标记 PARTIAL/BLOCKED，未做任何推断性结论。
6. **未冻结任何参数或向量**；`DRAFT-NOT-FROZEN` 是当前唯一允许的状态。

---

## 9. 下一步建议（Stage 1 → 冻结门槛）

1. 用户确认 §6 的 22 项唯一决策（或授权默认口径；D-V02-03 已与 D-V01-01 合并计数）。
2. 完成 Android 真机（V02/V05）与桌面 Edge/Firefox 补充测量。
3. 依据决策重新生成正式黄金向量（v1），并写入 `PROTOCOL.md` 精确值。
4. 落地 V04 质量门、V05 IPv4 补齐与 PSL 快照对齐。
5. 随后才进入 Stage 2（冻结协议与最小 PWA）。

---

## 10. 文件索引

| 类别 | 路径 |
| --- | --- |
| 设计基线 | `..\OnePass_Modern_Technical_Design_v0.2.1_Final.md` |
| 报告 | `reports\V01_验证报告.md` … `V05_验证报告.md`、本文件 |
| 原始数据 | `reports\_raw\`（见 `reports\_raw\MANIFEST.txt`） |
| 截图 | `reports\evidence\v01_poc.png`、`v05_domain.png` |
| 向量 | `reference\vectors\`（golden_vectors/kdf_cross/v05_domain*） |
| 依赖锁 | `wasm-poc\package.json`、`package-lock.json`、`reference\requirements.txt` |
