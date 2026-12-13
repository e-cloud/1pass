# OnePass Modern — Stage 1.1 验证总结

> 结论：Stage 1 遗留的**报告口径错误、依赖能力误述、基准相位缺陷、决策编号重复**已在代码与文档层修正；
> T01/T03/T04 均用新版脚本复跑并留下原始证据。**协议本身未发生密码输出变化**。
> 协议仍为 **DRAFT-NOT-FROZEN**：Android 真机 UNVERIFIED、KDF 参数待用户决策（见 §5/§6）。

## 0. 环境与范围

- Windows 10 19045；Chrome 159.0.8154.58（headless）、Edge 159.0.4402.55；Node v24.20.0；Python 3.12.3。
- 仅复用 Stage 1 的 PoC/参考实现/脚本，未新增运行时框架、数据库、插件或 PWA 功能；未集成 Legacy。
- 全部测试输入为虚构数据，未使用真实主密码或账户；无网络访问被测站点。

## 1. 已修正问题

| # | 原问题 | 实际根因 | 修订 |
|---|---|---|---|
| 1 | V01/V03 报告称长度前缀为 little-endian，与设计稿 BE 冲突 | **报告笔误**，非实现错误：T01 线级核查 `U32(1)=00000001`、`U32(256)=00000100`、`U32(0xFFFFFFFF)=ffffffff`、`U32(8388608)=00800000`，`LP("example.com")=0000000b…`；`revision`/`length`/`charset`/`mask`/`L_bits`/Profile 指纹/Context/Label 全部 BE | 更正 V01/V03 与 `Stage1_总览` 的表述；复用 `wasm-poc/scripts/wire-check.mjs` 重跑线级探针作为回归（`reports/_raw/wire_encoding_js.json`、`wire_encoding_compare.json`） |
| 2 | V01 称 hash-wasm 不支持 secret+AD，V03 却把含 secret+AD 的 RFC 9106 官方向量列为“三向一致” | `hash-wasm@4.13.0` **接受 secret，但静默忽略未知 `associatedData` 字段**：实测 `c814…/0d64…/0034de…` 与 secret-only 相等，仅 `argon2id-lib` 命中 RFC 值 | V01/V03 改为：RFC 9106 KAT 仅 `argon2id-lib` 与 Python `argon2-cffi` 覆盖；hash-wasm 降级为“选定的 8 组无 AD 输入交叉对照”，并显式记录 AD 不被支持 |
| 3 | V02 称 m=64MiB/t=2 `kdf`（130.7ms）> `derive`（128.8ms），超出 0.75–1.04 界 | **基准脚本相位缺陷**：先测 `kdf` 再测 `derive`，两个计时区间分属不同相位（模块/对象/WASM 预热差异），且输入形态不同（string vs bytes） | 重写 `worker.js` 基准为逐轮交错测量（复用同一输入字节）+ 归一化；v12 相位比 A 0.99 / B 0.99 / C 1.01 / D 0.98；V02 补根因说明 |
| 4 | V02 把配置 B（64MiB/3/1）称作 RFC 9106 第二推荐配置 | RFC 9106 §4 第二推荐配置为 **64MiB / 3 / 4（配置 A）**；B 并非 RFC 配置 | 更正 V02/总览；删除“安全性 = 内存 × 迭代 × 并行度乘积”等无依据表述，改为不做乘积式断言 |
| 5 | 冷启动指标混用（将“相对热路径增量”与“总耗时”并列） | Stage 1 文案混用两种口径 | 统一口径：冷路径=新 Worker→模块加载→首次派生→终止→密码（命令行 p50 366.6 ms；页面内 206 ms 因页面已预热，单独标注）；删除“+230–290 ms”对照表 |
| 6 | V04 对“非法用例数”“字符集最小长度”“质量门”描述不精确 | 原始 `v04_python.json`/`v04_js.json` 的 `invalid_input` 分类为 28 = 27 条非法 + 1 条对照（H99 `kdfCalls=1`）；长度/门限表需按 `v04_probability.json` 复算 | 更正 V04：27 条非法输入、H99 为对照；最小长度表按原始数据重排；质量门 q/P 数值逐项复算（pFail 最坏 0.5637）；保留“q 假设有偏”的证据说明 |
| 7 | 决策编号重复：总览 D-V02-* 与 V02 报告不一致；D-V01-01 与 D-V02-03 重复 | 跨阶段文档未统一 | 统一为 **22 项唯一决策**，V02 正文改为 D-V02-01..03 并重映射；总览新增 D-V05-01..05，删除重复项；各报告交叉引用同步 |

## 2. 测试结果（实际执行）

| 命令 | 结果 | 产物 |
|---|---|---|
| `wasm-poc\scripts\wire-check.mjs` | 15/15 PASS（U32/LP 边界、Label/Context 精确 hex、计数器从 1、`L_bits` 字节），跨实现差异 0 | `reports/_raw/wire_encoding_js.json`、`wire_encoding_compare.json` |
| `wasm-poc\scripts\verify-vectors.mjs` | 660 项，**0 失败**（25 向量 × 2 后端 × 13 字段 + 5 指纹 × 2 后端） | `reports/_raw/verify_node.json` |
| `reference\gen_vectors.py`（T03 重生成） | 25 条，`GOLDEN_EQUAL PASS`（与 pre-T03 逐密码一致） | `reference/vectors/golden_vectors.json` |
| `wasm-poc\scripts\verify-errors.mjs` | 29 项，**0 失败**（拒绝用例断言 `kdfCalls` 未被调用） | `reports/_raw/verify_errors.json` |
| `reference\boundary_v11.py` | 49/49 PASS，拒绝用例 `kdfCalls=0` | `reports/_raw/boundary_v11_py.json` |
| `wasm-poc\scripts\boundary-check.mjs` | 49/49 PASS，与 Python 一致 | `reports/_raw/boundary_v11_js.json` |
| `reference\v05_domains.py` / `wasm-poc\scripts\v05-domains.mjs` | 55 例：一致 53、登记差异 2（V05-040/041）、**unexpectedDiverge=0** | `reports/_raw/v05_domain_compare.json` |
| `reference\kat.py` | 10/10（RFC 9106 d/i/id、RFC 4231 HMAC、FIPS SHA-256、U32/LP） | `reports/_raw/kat_result.json` |
| `wasm-poc\scripts\kat-node.mjs` | 19/19（同批 KAT + 8 组跨实现 KDF，双后端） | `reports/_raw/kat_node.json` |
| `wasm-poc\scripts\t04-check.mjs` | **4/4 PASS**：隔离(A)/无 COOP-COEP(B)/强制非 SIMD(C)/oneShot 生命周期(D：成功+失败+取消) | `reports/_raw/t04_browser.json` |
| `wasm-poc\scripts\v05-check.mjs` | Chrome 53/53；Edge 53/53（各 55 例，2 例登记差异） | `reports/_raw/v05_browser_chrome.json`、`v05_browser_edge.json` |
| `wasm-poc\scripts\android-page-check.mjs` | 桌面 HTTPS 走完三个按钮：**PASS**（25 向量 0 不匹配、B/A p50 176.7/173.3 ms、冷 206 ms、取消 83.2 ms、errors=0） | `reports/_raw/android_page_check.json` |

失败记录：首轮 `android-page-check` 因 Chrome 路径与自签证书两次失败（`net::ERR_CERT_AUTHORITY_INVALID`），均已修复；修复后的页面检查结果见 `reports/_raw/android_page_check.json`（当时的控制台日志未入库，仅在本文记录）；无其它失败遗留。

## 3. 输出影响

- **不改变密码输出**：T03 重生成的 25 条向量与 pre-T03 逐密码一致；Protocol 常量、Label/Context、Counter Mode、采样均未改。
- Metadata/Profile：格式未变；`v05_domain.json` 因新增 14 条用例与 `needsConfirmation/confirmReason` 字段而重新生成（域名建议层，不进入派生上下文）。
- 恢复规则：已保存的例外 Site ID 永不自动重算（T03 模拟验证）；域名规则变化只影响建议值。错误契约保持 `code+field`（message 仍非契约）。

## 4. 已确定（可进入正式协议的事项）

1. 协议字节序为**大端**，实现与设计稿一致（T01 线级证据）。
2. `hash-wasm` 仅测试对照，生产只用 `argon2id@1.0.1`（SIMD/非 SIMD 等价已验）。
3. 采样参数：4096 尝试 / 1 MiB / length 1–128 / mask 0–15；无强制字符集质量门；耗尽 → `POLICY_EXHAUSTED`（用户已接受）。
4. Profile/Exception JSON 结构、Profile 指纹格式（SHA-256 前 12 hex，4-4-4）按草案可作 V06 基线。
5. `modern-domain-v1` 候选规则：WHATWG 规范化、固定 tldts 7.6.7 + PSL 2026-05-24 快照、allowPrivateDomains、IP 需显式确认、未知后缀回退+确认、不联网。
6. 一次性 Dedicated Worker 生命周期：成功/失败/取消均终止；取消后 UI 不阻塞（T04）。

## 5. 待确定（需证据或用户确认）

1. **Argon2id 最终 m/t/p**：桌面 A（64MiB/3/4）169 ms、B（64MiB/3/1）162 ms，冷路径 366 ms；缺 Android 真机数据，建议 B，但**未冻结**。
2. Android Chrome 真机性能/兼容性：UNVERIFIED，需用户按 `PROTOCOL_DRAFT.md` §9 执行测试页。
3. 输出显示格式（OnePass v1 分段/校验和/空白）是否按候选实现冻结（不影响派生）。
4. Python 参考实现的 WHATWG IPv4 对齐（可选，不阻塞生产路径）。
5. 完整决策清单 22 项：见 `reports/Stage1_总览.md` §6。

## 6. 阻塞项

| 阻塞 | 原因 | 解除方式 |
|---|---|---|
| 正式协议冻结 | 缺 Android 真机证据 + 参数未定 | 用户执行 §9 页面并回传 JSON；或书面接受残余风险后由用户拍板参数 |
| 最小 PWA 验收（V06） | Profile/Exception 运行时尚未实现 | 冻结后进入 V06 实现与验收 |
| Python 完整等价 | 无 WHATWG IPv4 解析器；PSL 快照旧 | 可选补齐后重跑 55 例 |

## 7. 后续步骤与冻结条件

1. 用户执行 Android 测试页（`npm run serve:android`）→ 回传 JSON。
2. 依据真机数据与 §8 建议确定 m/t/p；如参数与当前向量参数不同，按 T01 流程归档并重生成向量。
3. 满足“协议一致性 + 目标设备验证 + 正式向量复现 + 用户确认”后，`PROTOCOL_DRAFT.md` 改名为 `PROTOCOL.md` 并冻结。
4. 冻结后方可开展最小 PWA（V06）与真实账户迁移；迁移前建议再用日常手机浏览器做一次功能/性能复核。

## 8. 直接回答本阶段问题

1. **实现是否符合设计稿，而不仅是彼此一致？** 是。T01 以实际中间字节核查编码/字段/计数器，确认 BE 与设计稿 §5.3 一致；Stage 1 的 LE 描述确认为报告错误。KAT 与跨实现 KDF 进一步验证原语，而非仅“两边一样”。
2. **是否还有会改变密码结果的协议歧义？** 当前未发现。仍开放的是**参数选择**（m/t/p）与**输出显示格式**，前者会改变输出、必须在冻结前定稿；协议结构与编码无歧义。
3. **Android 真机是否完成？** 未完成（UNVERIFIED）。已交付可直接执行的 HTTPS 测试页与操作说明，用户可用日常手机执行并回传结果。
4. **哪些确定、哪些阻塞？** 见 §4/§5/§6：字节协议与采样可确定；参数、Android、输出格式、V06 阻塞正式冻结。
5. **是否可以进入冻结与最小 PWA？** 可以**进入冻结准备**（`PROTOCOL_DRAFT.md` 已就绪），但在用户确认参数/接受移动端不确定性之前，不得宣布冻结，也不得开始依赖“已冻结参数”的 V06 实现。
