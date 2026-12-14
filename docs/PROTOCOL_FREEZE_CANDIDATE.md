# OnePass Modern v1 协议冻结候选（FREEZE-CANDIDATE）

> 状态：**FREEZE-CANDIDATE · 未冻结**（等待用户书面确认）
> 基线：Design v0.2.1 Final + Stage 1（V01–V05）+ Stage 1.1（T01–T04）+ Stage 3 收敛 + Stage 4/4.1/4.2 + Stage 5（S5-01–S5-18）
> 生成：2026-12-13 · 本文件不替代 `validation/stage1/PROTOCOL_DRAFT.md`（字节级细节与证据索引仍以该文件为准）。
> 2026-12-14 复核修订：掩码位序、`applyMetaEdit`、错误码、16/8 KiB、store v3、E2E 项数、`?e2e` 边界、向量文件哈希等按实现与证据更正；协议标识/指纹标识的取舍仍待用户决策（§9 D-S3-02）。
> 2026-12-14 Stage 5 修订：备份语义改为“单份 + 手动刷新 + 可清理”（不自动轮转）；跨标签页保护为 Web Locks + revisionToken + `storage` 事件；meta CSP 只承诺静态托管下的部分纵深；测试计数更新为 E2E 101 / 单测 50 / 静态 15 / 生产冒烟 11 / 包校验 128；发行候选为 `onepass-0.5.1-mxn2y6ci`。
> 冻结动作：用户确认后，将 `PROTOCOL_DRAFT.md` 改名并升级为 `PROTOCOL.md`，同时把向量文件中的 `status` 从 `DRAFT-NOT-FROZEN` 改为 `FROZEN`。

## 1. 候选协议标识

| 项 | 候选值 |
|---|---|
| 协议标识（JSON 校验/导出） | `onepass-modern-v1` |
| 指纹标识（仅指纹输入） | 当前 `onepass-modern-v1-draft`；是否随冻结改为 `onepass-modern-v1` 待决策（§9 D-S3-02）。两者都不进入派生。 |
| 派生标签 | `onepass-modern-v1/password-stream`（33 字节 ASCII） |
| 计数器模式 | NIST SP 800-108r1 Counter Mode：`HMAC-SHA256(K, U32BE(i) ǁ Label ǁ 0x00 ǁ Context ǁ U32BE(L_bits))`，`i` 从 1 开始，`L_bits=8388608`（**大端**） |
| Context | `LP(UTF8(NFC(siteId))) ǁ LP(UTF8(NFC(accountId))) ǁ U32(revision) ǁ U32(length) ǁ LP(UTF8(charset)) ǁ BYTE(requiredMask)` |
| 采样 | 拒绝采样（`raw >= floor(256/n)` 丢弃）+ 掩码 watcher；预算 4096 次尝试 / 1 MiB 字节流，耗尽返回 `POLICY_EXHAUSTED` |
| 长度/掩码/字符集 | `length ∈ [1,128]`；`requiredMask ∈ [0,15]`：**bit0=小写 `a–z`、bit1=大写 `A–Z`、bit2=数字 `0–9`、bit3=其他可打印 ASCII**（与 `protocol.mjs` `CLASS_CHARS` 顺序、设计 §6.3、参考实现一致）。字符集按给定字符串的原始顺序参与派生，不排序、不去重、不做 NFC 之外的规范化。 |
| Revision | `U32(revision)`，`revision ∈ [0, 4294967295]` |
| 输入限额 | 主密码 ≤16384 UTF-16 码元且 ≤4096 UTF-8 字节；siteId/accountId 各 ≤4096 码元且 ≤1024 字节；NFC；拒绝孤立代理项 |

以上与 `PROTOCOL_DRAFT.md` §1–§6 一致（掩码位序已按实现更正，见该文件 2026-12-14 注）；任何字段/顺序/常量改动都属于协议变更（见 §7）。

## 2. 固定 Argon2id 参数（Stage 3 统一）

| 项 | 候选值 |
|---|---|
| 算法 | Argon2id v1.3（RFC 9106） |
| 内存 | `m = 65536 KiB`（64 MiB） |
| 迭代 | `t = 3` |
| 并行 | `p = 1` |
| 输出 | 32 字节（`hashLen = 32`） |
| 盐 | 每份 Profile 的 16 字节随机 `profileSalt`（B64U 无填充） |

- 这正是 Design §14.2 的**候选 B**，与 Stage 3 要求一致。
- **普通 Profile 与例外均不允许自定义 m/t/p**；参数不在允许集合内时，KDF 层返回 `UNSUPPORTED_PROTOCOL`（参数与协议不符）或 `INVALID_METADATA`（元数据结构/未知字段），协议层对 `m·t` 派生预算越界返回 `INVALID_INPUT`。**不使用** `INVALID_POLICY` 表示“参数不在允许集合”。
- 桌面实测（Stage 1.1，复用模块热路径 p50）：B ≈ 162–167 ms；冷路径（新建 Worker→加载→首次派生→终止）p50 ≈ 366.6 ms；页面内冷却 ≈ 206 ms。
- Android 真机证据仍为 **UNVERIFIED**；用户若接受残余风险需书面记录（见 §6）。

## 3. 生产密码学引擎

| 项 | 决定 |
|---|---|
| 生产 KDF | `argon2id@1.0.1` 的 SIMD 与非 SIMD 两个 WASM 产物（自动选择，行为等价） |
| 测试参考 | `hash-wasm@4.13.0` 仅用于测试/交叉验证，**不进入生产包** |
| 用户可选后端 | **删除**（不再暴露 backend 选择；`nosimd=1` 仅作为验证/故障排查地址参数，不属于产品界面） |
| 神秘字段 | 不使用 `secret` 或 `associatedData`（生产参数固定为空），避免不同库对未知字段的静默差异 |

## 4. 配置与持久化（Stage 3 收敛后）

- 常态使用**单一活动 Profile**：`profileSalt`、默认长度、字符集、必含掩码、域名规则版本；不提供多 Profile 管理框架。
- Profile 的**派生环境不可伪造**：`profileSalt`、`id`、Site ID、账号、修订号无编辑入口；换 Salt 只能“创建或导入新配置”。
- **默认密码规则可原地修改**（长度/字符集/必含掩码）：不自动备份、不自动轮转；用户可显式“刷新当前备份”（单份、同内容去重、写后回读，失败即中止并提示）；修改后按同一 `profileSalt` 重算指纹；旧密码需要旧默认规则才能复现，界面明确提示。运行时不存在 `applyMetaEdit` 一类的“编辑派生字段”入口。
- 删除当前配置前先提示导出/备份；删除后仍可用备份或导出的 JSON 恢复；彻底清除会删除 `onepass.v1.*`（含备份）并回读校验。
- Exception Metadata **自包含**：`protocol`、`profileSalt`、`siteId`（最终值）、`accountId`、`revision`、`length`、`charset`、`requiredMask`（另含 `appVersion`；`kdf` 可选）；导入/导出/切换路径不得用当前 Profile 补齐会改变密码结果的字段。
- 已保存的 Site ID 永不按域名规则自动重算；规则变化只影响新建建议值。
- Profile 指纹 = `UPPER(HEX(SHA256(ProfileBytes)))[0:12]`，显示 `XXXX-XXXX-XXXX`，仅用于人工核对，不是签名，不进入派生。
- 导入上限分开规定：**Profile 导出 JSON ≤ 16 KiB**（`profile.ts MAX_IMPORT_BYTES`），**Exception JSON ≤ 8 KiB**（`exception.mjs EXCEPTION_MAX_BYTES`）；严格白名单、未知字段拒绝。
- Profile 导出顶层固定为 `schema/exportedAt/app/kdf/profile`（`onepass.v1.global`），`profile` 只含 `name/protocol/saltB64/domainRule/defaults/fingerprint`；旧版单配置 `onepass.v1.export` 仍可导入（网站级字段明确丢弃并提示）。
- Exception 导出为 9 键（含 `appVersion`，不含 `kdf`）；校验侧接受 10 键（含可选 `kdf`）。重导入时若缺 `kdf`，只能按冻结常量 64 MiB/3/1/32B 验证。
- 版本规则：store 为 `onepass.v1.store` v3（自 v2 迁移）；Profile 导出用 `onepass.v1.global`；Exception 无版本字段，按键集合白名单校验。重复 JSON 键按 `JSON.parse` 取后值，规范不宣称拒绝。

## 5. 错误语义与生命周期

| 场景 | 契约 |
|---|---|
| 主密码错误 | **没有主密码校验机制**；错误主密码只会得到另一串确定性密码（不会报错、不会被识别） |
| 输入/策略错误 | `INVALID_INPUT` / `INVALID_POLICY`，带 `field`；全部在 KDF **之前**完成（`kdfCalls=0`） |
| 预算耗尽 | `POLICY_EXHAUSTED`，`reason=attempt_limit/byte_limit`，附 `attempts/bytesConsumed` |
| KDF 异常 | `KDF_FAILED` |
| 取消 | Worker 立即终止，秘密输入不保留，旧结果失效；迟到消息丢弃 |
| Profile 切换/参数变更 | 递增派生上下文版本，丢弃旧结果，不自动重算已保存例外 |

`message` 文案不保证稳定，不得作为程序分支依据；`code`/`field`/`reason` 是测试契约。

### 5.1 错误码全集

协议契约（冻结对象）：

| code | 层 | 触发条件 |
|---|---|---|
| `INVALID_INPUT` | 协议/输入 | 主密码/Site/Account 编码越界、非规范 B64U、字段缺失、类型错误、`m·t` 派生预算越界 |
| `INVALID_POLICY` | 协议/策略 | 长度、掩码、字符集等策略组合不合法 |
| `POLICY_EXHAUSTED` | 协议/采样 | 4096 次尝试或 1 MiB 预算耗尽 |
| `KDF_FAILED` | 协议/KDF | Argon2id 执行失败（WASM 异常等） |
| `UNSUPPORTED_PROTOCOL` | 元数据 | `protocol` 或 m/t/p 与冻结取值不符 |
| `INVALID_METADATA` | 元数据 | 元数据非对象、未知字段、结构不合法 |
| `INVALID_PROFILE` | 元数据 | Profile 内容损坏或字段不一致 |
| `PROFILE_REQUIRED` | 元数据 | 缺少全局 Profile |

**非协议契约**（实现层的错误码，冻结材料只登记语义、不作为协议兼容性依据）：

| code | 层 | 触发条件 |
|---|---|---|
| `STORAGE_FAILED` | 存储 | localStorage 写入/回读不一致 |
| `BACKUP_FAILED` | 存储 | 破坏性修改前的自动备份写入失败（必须中止修改） |
| `CANCELLED` | 生命周期 | 用户取消或新请求取代旧请求 |
| `TIMEOUT` | 生命周期 | 派生超时 |
| `SUPERSEDED` | 生命周期 | 旧请求被更新的请求取代 |
| `WORKER_CRASHED` | 生命周期 | Worker 异常退出 |
| `WORKER_DISPOSED` | 生命周期 | 页面卸载/重置时主动释放 |
| `INTERNAL_ERROR` | 生命周期 | 未分类内部错误 |

## 6. 域名规则 `modern-domain-v1`

- JS 生产实现 `v1/src/crypto/domain.mjs`（`v1/src/lib/domain.ts` 只是薄适配层；与 `validation/stage1/wasm-poc/shared/domain.mjs` 同源）；固定 `tldts@7.6.7`（npm integrity `sha512-NXpO45vQGNakb48p6aosE8msUBe6DxBZQd3bRObCe5EXCYwRRrQLWQ26/cwaQbvMHvh6dsZn/c2QEzeBjPDRhw==`）+ 内嵌 PSL 快照（数据内日期 2026-05-24，`allowPrivateDomains=true`），随发行包冻结。
- IP 地址（含 IPv4/IPv6）与未知/私有后缀一律 `needsConfirmation=true`，不自动合并为 eTLD+1；`localhost` 直接作为 Site ID。
- 非规范 IPv4（`1.2.3`、`192.168.1.010`）交给 WHATWG 规范化并要求显式确认；Python 参考实现显式拒绝，差异已登记（不影响 JS 生产规则）。
- 证据：55 例中 53 例 JS/Python 一致、2 例已登记差异、意外差异 0。

## 7. 变更规则（冻结后）

1. 任何影响 Context / Label / 计数器 / 采样 / KDF 输入 / 域名建议的修改 = 协议变更；先写影响面说明，不得静默改实现。
2. 归档旧向量到 `reports/_raw/archive_<stage>/` 并记录 SHA-256。
3. 重生成候选向量必须更新聚合哈希（`aggregate.sha256OfCanonicalJson`）并同步 `PROTOCOL_DRAFT.md` §12 的文件 SHA-256 表；`verify-vectors.mjs` 会校验向量文件哈希与聚合值，跑全量回归（协议向量、错误、边界、域名、T04、E2E）。
4. 只有“协议一致 + 目标设备/浏览器验证 + 正式向量复现 + 用户确认”四项齐备才可标记 `FROZEN`；冻结后修改必须递增协议标识（`onepass-modern-v2`），旧版只读。

## 8. 冻结前必须关闭的缺口

| 缺口 | 类型 | 关闭条件 | 当前状态 |
|---|---|---|---|
| m/t/p 固定为 B | 用户决策 | 用户书面确认 B（65536/3/1/32B） | 待确认（产品已固定该取值，仅缺授权措辞） |
| Android 真机性能/兼容 | 证据缺失 | 用户回传 `android.html` JSON，或书面接受残余风险 | UNVERIFIED |
| 输出显示格式（分段/校验和） | 用户决策 | 确认是否冻结为导出层规范 | 待确认 |
| 历史 SW 迁移与完整离线生成 | 证据 | Stage 3 §六 验收（BASE/v0、BASE/v1 子路径、断网重开复现 GV） | **已关闭**：升级模拟 47/47；生产/离线 19/19（`reports/Stage3_验证/`） |
| Profile/Exception 运行时持久化 | 功能 | Stage 3 收敛后的最小实现 + 测试 | **已关闭**：store v3（自 v2 迁移）+ 例外自包含；Stage 5 单测 50/50、E2E 101/101；跨标签页并发用例含于 E2E |
| Python 参考 WHATWG IPv4 差异 | 参考实现限制 | 可选补齐；不影响 JS 生产路径 | 登记 |
| 指纹协议标识 `-draft` | 用户决策 | 是否保持 `onepass-modern-v1-draft`（不影响密码，仅指纹展示） | 待确认（D-S3-02） |
| CSP（生产 HTML 无 `frame-ancestors`/report） | 实现+决策 | Stage 5 S5-09 已注入 meta CSP；需确认接受 meta 边界 | 已实现：静态生产 15/15（含 5 类负向）；待书面确认 |
| 跨标签页并发写入 | 实现 | Web Locks + 写入前内容签名比对；不支持环境给出能力提示 | 已实现（`state.ts` `STORE_LOCK_NAME`/`assertStoreFresh`/`revisionToken` + `storage` 事件），E2E 含“接近同时写入”用例；单进程测试限制见 Stage 5 §4 |
| 备份留存 | 用户决策 | 首版**单份 + 手动刷新 + 同内容去重**，无自动轮转、无单条删除；是否增加历史/上限由用户决定 | 待确认（Stage 5 D5） |
| `?e2e=1` 只读诊断钩子 | 实现边界 | 仅存在于 `VITE_E2E=1` 测试构建；生产构建已剔除（`App.vue` 编译期守卫） | **已关闭**：生产包扫描无标记；测试构建保留只读钩子 |

## 9. 需要用户确认的决策（一次性列出）

1. **KDF 参数**：确认固定 `65536 KiB / t=3 / p=1 / 32B`（候选 B）。产品路径已固定该取值，仅缺“正式冻结”的书面授权；Android 真机证据仍 UNVERIFIED，需接受残余风险或等待回传。
2. **协议/指纹标识**：协议标识候选 `onepass-modern-v1`；指纹输入当前用 `onepass-modern-v1-draft`。是否冻结为 `onepass-modern-v1`？改名只影响已展示指纹，不影响密码。
3. **PSL 快照策略**：`tldts@7.6.7` + `2026-05-24` 快照是否随版本固定并年检；更新快照会改变站点标识与密码输出，必须作为协议变更处理。
4. **CSP 接受度**：meta CSP 已实现（静态生产 15/15，含 5 类负向）；meta 无法表达 `frame-ancestors`/`report-uri`。接受该边界，或在静态托管层补响应头？
5. **备份留存**：首版“单份 + 手动刷新 + 同内容去重”，无自动轮转、无单条删除。接受，还是增加上限/历史/删除入口？
6. **输出显示格式**：确认沿用 16 位、common72、mask=15 作为默认展示/导出行为，或单列导出层规范。
7. **发布签名与托管**：当前只提供 SHA256SUMS 与打包自检（128 条一致）。是否需要签名离线包/固定发布渠道？
8. **发布授权**：本轮未推送 `gh-pages`、未冻结 `PROTOCOL.md`、未改设计文档；发布窗口与推送需明确授权（含 store v3 迁移规则是否补录主设计文档）。

## 10. 证据索引

- 字节级规范与证据：`validation/stage1/PROTOCOL_DRAFT.md` §1–§13
- 协议向量：`validation/stage1/reference/vectors/golden_vectors.json`（25+5，聚合 SHA-256 `2ff9d13e…6f53`，文件 SHA-256 `9f11d585…9819`）
- 错误向量：`…/error_vectors.json`（28，`b963f238…1db8`）；KDF 交叉：`…/kdf_cross.json`（8，`d89b006e…95eb`）；域名：`…/v05_domain.json`（55，`d4463732d1cf8d150e05b51014dab54491d6478e87fffad48ed14ce1275bece3`，27428 B）
- KAT/边界/浏览器：`reports/_raw/kat_result.json`（10/10）、`kat_node.json`（19/19）、`boundary_v11_{py,js}.json`（49/49）、`t04_browser.json`（4/4）
- 生产协议模块与规范实现逐字节一致：`v1/src/crypto/protocol.mjs` ≡ `validation/stage1/wasm-poc/shared/protocol.mjs`（2026-12-14 复校：416 行 / 15316 字节，SHA-256 均为 `f191dc00…7896`）
- Stage 3 端到端证据：`reports/Stage3_验证/`（`V0_维护验收.md`、`根入口收敛.md`、`V1_收敛.md`、`_raw/production_offline.json` 19/19、`_raw/legacy/v0_upgrade_simulation.json` 47/47）
- Stage 4.2 质量证据：`docs/Stage4.2_发布前质量总结.md`（E2E 78 项、静态生产化、跨构建升级、真实剪贴板、生产扫描/T14）与 `reports/Stage4_验证/`
- Stage 5 证据：`reports/Stage5_验证/_raw/{e2e_v1,expiry,prod_smoke,a11y_prod,static_prod,offline_recovery}.json`；`reports/Stage4.2_验证/_raw/pwa_update.json`；`docs/Stage5_最终纠偏与发行准备总结.md`
- Stage 5 单测：`v1/src/lib/{stage5-store,stage5-policy,vectors,worker,exceptions}.test.ts`（50/50）
- 唯一发行候选：`release/onepass-0.5.1-mxn2y6ci/`（SHA256SUMS 128 条）；归档 zip sha256 `da5924b6299031639948dedf5e5012c3ce0ba958d61fa36ac42eb5057aabdad9`，tar.gz sha256 `188db8013c256c911210325e8382167960626534382fcbb83ca61a3c96211512`；解包站点与 `dist/` 逐文件一致（50 文件）。
