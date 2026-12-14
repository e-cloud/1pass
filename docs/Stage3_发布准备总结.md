# Stage 3 发布准备总结

> 日期：2026-12-14（构建时间 2026-12-13T16:08:23Z）
> 依据：`docs/OnePass_Modern_Technical_Design_v0.2.1_Final.md` §14.2 决策 D01–D08、§14.3 阶段目标
> 最终构建：`buildId = mxm1foq2`、`v1BuildId = mxm1foq2`、`v0Version = 0.5.1`、`dist/` 50 个文件 / 887.0 KiB
> 本轮只做收敛、协议冻结候选、发布准备；**未推送远端、未冻结 PROTOCOL.md**，所有参数仍标 CANDIDATE。

## 0. 结论摘要

1. **V0 历史输出未改变**：0.5.0 归档与 0.5.1 当前构建在 37/37 组参数下字节级一致；BaseN 8 个失败测试按历史行为冻结（76 passing / 0 failing），算法源码未动。
2. **V1 密码输出未改变**：`protocol.mjs` / `domain.mjs` 与 Stage 1.1 参考实现 SHA-256 逐字节相同，25/25 向量、21/21 候选 B 产品路径、5/5 指纹、浏览器 GV-001 全部一致。唯一展示层变化是指纹协议标识从 `onepass-modern-v1` 变为 `onepass-modern-v1-draft`（对齐 PF 向量，不参与派生）。
3. **根入口收敛完成**：单一版本选择页，无根 Service Worker；旧 0.5.x 根 SW 在页面加载时**自动注销并只清理** `1pass-*` / `image-cache` / `onepass-root-*`，不触碰 `/v0/`、`/v1/` 子 scope 与其它同源应用数据；退役脚本内联，入口资源带 `?v=<buildId>`，破解了旧 SW cacheFirst 造成的升级死锁。
4. **生产/离线验收通过**：GitHub Pages 等价子路径（`/1pass/`）、零额外响应头、非跨源隔离，19/19 断言通过；完整离线路径“在线生成→关页面→断网→重开→生成”复现 GV-001。
5. **发布物可交付**：`release/onepass-0.5.1-mxm1foq2/`（site / offline-v1 / offline-v0 / prebuilt-v0 / SHA256SUMS / RECOVERY.md）、`.zip`（sha256 `41ef1e03…`）与 `.tar.gz`（sha256 `7b77ce88…`）；解包后 SHA256 128/128 校验一致，完整站点与“仅 offline-v1”挂载均自检通过。

## 1. 本阶段实际执行的命令与结果

| 命令 | 结果 |
| --- | --- |
| `node scripts/build.mjs` | build ok，`mxm1foq2`，50 文件 / 887.0 KiB，root SW=none |
| `node scripts/ci/verify-dist.mjs` | 25/25 PASS |
| `node scripts/test-pwa.mjs` | 61/61 PASS（真实 Chrome 159） |
| `node scripts/test-root.mjs` | 68/68 PASS |
| `node scripts/verify-production.mjs --dist=dist --base=/1pass --port=48140` | 19/19 PASS（子路径/非隔离/在线与断网 GV-001/manifest/v0 scope/生产包扫描） |
| `node scripts/legacy/v0-browser-parity.mjs` | 37/37 组字节一致 |
| `npx -y node@10.24.1 …mocha` | 76 passing / 0 failing |
| `node scripts/legacy/v0-upgrade-simulation.mjs` | 47/47 PASS（`mxm1foq2` 上复跑；`mxm18q8e` 同口径） |
| `node v1/scripts/verify-vectors.mjs` | 25/25；候选 B 产品路径 21/21 |
| `node v1/scripts/check-fingerprints.mjs` | 5/5 |
| `node v1/scripts/test-derive-gate.mjs` / `test-exception.mjs` | 11/11、9/9 |
| `node scripts/release/package.mjs` → `archive.mjs` → `verify-package.mjs` | 128 条校验和；解包站点验收通过；仅 offline-v1 可独立挂载 |

## 2. §一 V0 维护版本验收

### 2.1 历史密码不变

- 对照对象：`validation/baseline-v0-0.5.0/`（归档的 0.5.0 构建）与当前 0.5.1 构建。
- 方法：同一浏览器（Chrome 159）、同一表单路径、默认参数 + 36 组参数矩阵（charset 10/62/64/94 × passOutLen 6/16/32 × itCount 1/10/100）。
- 结果：37/37 组输出完全一致；默认输出 `KC]YEe/]y8}CNfe)`；无空输出。
- 证据：`reports/Stage3_验证/_raw/legacy/v0_browser_parity.json`。

### 2.2 BaseN 既有 8 个失败测试

- 根因：`BaseN` 块宽 63/59 超过 32 位，历史实现对 charset 10/62 发生截断；这是**既有行为**，不是本阶段引入。
- 处理：仅在 `v0/test/BaseN.spec.js` 中把 8 个期望锁定为历史行为，并新增 2 条冻结测试；算法源码未修改。
- 结果：66 passing / 8 failing → 76 passing / 0 failing（无 skip/only）。
- 证据：`_raw/legacy/v0_mocha_before.log`、`v0_mocha_after.log`、`capture-basn-historical.cjs`（node@10 采集）。

### 2.3 旧入口与历史升级

- `/pwa.html` 改为跳转 `./v0/pwa.html` 并保留 `query` 与 `#fragment`（`<noscript>` meta refresh 兜底）。
- 升级模拟：同源根路径先运行 0.5.0 PWA（注册根 SW、写 `1pass-*` 缓存、写虚构配置），再切换到 0.5.1 版本化部署；断言 47 项全部通过：
  - 旧根注册被注销（`unregistered=1`），根 scope 无注册，`controller=null`；
  - 删除 `1pass-precache-temp`/`1pass-precache`/`1pass-runtime` 共 3 个旧缓存；`onepass-v0-*`（22 条）、`onepass-v1-*`（11 条）、`other-cache`、`other.app.data` 保留；
  - 升级前后同一虚构配置输出均 `AA7AIfzBAAAAxLbBCBAAAA79`（charset 62 / len 24 / itCount 777）；
  - v0 “重置”只清 v0 的 5 个 localStorage 键，不触发全源清空。
- 证据：`_raw/legacy/v0_upgrade_simulation.json`、`dist-snapshot-mxm18q8e-…/`（含 `SNAPSHOT_SHA256SUMS.json`）。

### 2.4 V0 验收口径

- 0.5.0 归档无 `install.html`（文件名为 `index.html`），已按实际形态服务；不影响对照结论。
- `gulp test` 在本仓库不存在，实际入口为 `mocha --compilers js:babel-core/register "test/**.spec.js"`（node@10）。

## 3. §二 根入口收敛

- `site/index.html` 只保留版本选择与构建元数据；`site/app.js` 只读取 `./build-meta.json`，不读写任何版本配置、不注册 SW。
- `scripts/build.mjs` 不再生成 `dist/sw.js`（存在即构建失败）；根文件显式清单，缺 `__BUILD_ID__` 占位符即失败。
- 历史 SW 退役（内联脚本）四条边界：
  1. 只退役根 scope（scope=本页目录、脚本=该目录 `sw.js`）；
  2. 缓存白名单 `1pass-*` / `image-cache` / `onepass-root-*`，绝不触碰 `onepass-v0-*`、`onepass-v1-*` 或其它应用缓存；
  3. 可观测：`console.info("[root] retired legacy service worker: …")` + `data-legacy-root-*` 属性，不阻塞渲染；
  4. 幂等：二次刷新计数 0/0、无 pageerror、子 scope 保留。
- 升级死锁修复：旧 SW 用 cacheFirst 命中根 `/app.js` 时页面仍能退役（内联脚本）且入口资源 `?v=<buildId>` 使旧预缓存键不命中；回归 fixture 6 项覆盖。
- 证据：`reports/Stage3_验证/根入口收敛.md`、`_raw/root/e2e_root.json`（68/68）。

## 4. §三 V1 密码学收敛

### 4.1 生产仅保留一个 Argon2id 实现

- 运行时代码只依赖 `argon2id@1.0.1`（WASM，SIMD / 非 SIMD 自动选择），构建产物含 `simd-*.wasm` 与 `no-simd-*.wasm` 两份。
- `hash-wasm` 仅用于 Node 参考测试；生产包全文检索 `hash-wasm` 命中 0。
- 删除后端选择（原 `backend: "argon2id-lib" | "hash-wasm"`）与设置页/生成页的后端控件；`nosimd=1` 仅解析 URL 参数、不在界面暴露。
- 证据：`V1_收敛.md` §3、`_raw/v1/`（typecheck/build/unit 日志、bundle 检索）。

### 4.2 固定 KDF

- 产品路径唯一常量 `KDF_FIXED = { m_kib: 65536, t: 3, p: 1, hash_len: 32 }`（设计文档候选 B）；`assertFixedKdf` 拒绝其它取值。
- Profile 不再保存 `kdf` / `kdfPreset`；旧 v1 存储迁移时，kdf 合法的配置成为唯一活动配置，自定义 kdf 的旧配置归档（`archivedReason: "legacy-kdf"`）但数据保留。
- 导出/导入：导出只含固定 `kdf`；导入若携带不同 kdf 会被明确拒绝。
- 证据：`v1/src/crypto/kdf.mjs`、`V1_收敛.md` §4、`_raw/v1/e2e_v1.json`。

### 4.3 与 Stage 1.1 协议的一致性

| 项 | Stage 1.1 | v1 产品 | 差异 |
| --- | --- | --- | --- |
| `protocol.mjs` / `domain.mjs` | 基准 | SHA-256 相同（15 316 B / 6 853 B） | 无 |
| 常量/编码/Context/流/采样/derive | 参考实现 | 同文件逐函数对应 | 无 |
| KDF 参数来源 | 每向量显式传参 | `KDF_FIXED` + `assertFixedKdf` | 策略封装，不改变派生 |
| KDF 实现 | Python argon2-cffi | `argon2id@1.0.1` WASM | 载体不同、输出相同 |
| salt / hash_len | 16 B / 32 B | 16 B / 32 B（旧存储补 32 后校验） | 无 |
| 指纹协议 ID | PF 向量用 `onepass-modern-v1-draft` | `FINGERPRINT_PROTOCOL = PROTOCOL_DRAFT_ID` | 指纹字符串变化，不影响密码 |

### 4.4 输出与向量

- 25/25 黄金向量与 Stage 1.1 完全一致；候选 B 产品路径 21/21（含默认配置、例外直出、长度边界）。
- 浏览器 GV-001：`test-only-master-🔒` + `example.com`/空账号/rev0/len16/mask15/common72 → `YFyzkdYua9m$Z6_p`，在线与断网重开一致。
- 指纹 5/5 与 PF-001…PF-005 一致；`PROTOCOL_DRAFT_ID = "onepass-modern-v1-draft"`。
- 证据：`_raw/v1/verify-vectors.json`、`fingerprints.json`、`protocol-sha256.txt`、`_raw/production_offline.json`。

## 5. §四 Profile / Metadata 收敛

- 任意时刻最多一条活动配置参与生成；历史配置 `archived=true` 只读保留，界面可见不可切换。
- Salt/Site ID/账号/修订号不提供原地编辑入口；默认长度/字符集/掩码可在“设置”中原地修改，但必须先持久备份旧配置（备份失败即中止）并按同一 Salt 重算指纹，界面明确提示旧密码需旧规则才能复现（Stage 5 S5-01 复核，`applyMetaEdit` 实际不存在，原文表述有误）。
- 换 Salt 只能“创建或导入新配置”；导入使旧活动配置归档（`replaced`），存档必新 ID。
- 例外/迁移直出：`lib/exception.mjs` 严格自包含——siteId、profileSalt、accountId、revision、length、charset、requiredMask 全部必需；携带 kdf 时必须等于固定参数，否则拒绝；**绝不用当前配置补齐任何影响密码的字段**。
- 证据：`V1_收敛.md` §5、`v1/scripts/test-exception.mjs`（9/9）、`test-derive-gate.mjs`（11/11）。

## 6. §五 错误语义与生命周期

- 不引入 Master Password / Master Key 校验：错误主密码只得到不同密码，不弹“密码错误”。
- 错误分类：`INVALID_INPUT`（输入/参数非法）、`INVALID_POLICY`（Profile/例外策略非法）、`POLICY_EXHAUSTED`（采样预算耗尽）、`KDF_FAILED`（KDF 失败）；取消与参数变更不是错误。
- 生命周期：成功/失败/取消/参数变化/配置切换都会终止 Worker、清空主密码缓存、让旧结果失效；Worker 侧 generation + 页面侧 epoch 双重丢弃迟到消息。
- 浏览器断言：取消后无结果、迟到结果被丢弃、切换配置使旧结果失效、Worker 被终止（`e2e_v1.json` / `test-pwa.mjs` 61 项内）。
- 说明：`?e2e=1` 只读诊断钩子（`window.__onepassV1Debug`）随生产 bundle 发布，必须显式参数启用、不含任何秘密；是否在正式冻结版本中剥离，列入待确认决策。

## 7. §六 生产 / 离线验收

- 服务器把 `dist/` 挂在 `/1pass/` 子路径，只发 MIME 与 `cache-control`，**不注入** COOP/COEP/CSP；实测 `crossOriginIsolated=false`、v1 HTML 无 COOP/COEP 头。
- 在线：v1 外壳加载、GV-001 生成、SW scope `/1pass/v1/`、缓存名与 `build-meta.v1BuildId` 一致、localStorage 无主密码/密码、无三方请求。
- 断网：关闭页面 → `setOfflineMode` → 重开 `/1pass/v1/` → 外壳可用 → 生成 GV-001 一致（Worker 与 WASM 均来自缓存）。
- manifest：200，`start_url="./"`；根入口与 v0 均在子路径可用；v0 SW scope `/1pass/v0/`，v0 页面不请求 v1 资源。
- 生产包扫描：`test-only-master`、`hash-wasm`、`E2E0-E2E0`、`__onepassE2E` 命中均为 0。
- 未要求 Android；移动端性能与 iOS 存储策略仍未验证（见 §9）。

## 8. §七 构建与发行

### 8.1 V0 独立构建与预构建复用

- `scripts/build-v0.mjs` 支持 `--skip-install`，内部用 node@10 跑 gulp；产物与 `v0/prebuilt/` 复用策略见 `docs/DEPLOY_STRUCTURE.md`。
- 发行包额外携带 `prebuilt-v0/`（含 `V0_PREBUILT.json` 逐文件 SHA-256），后续发布可直接复用，不必每次依赖 Node 10。

### 8.2 版本化目录与缓存

- 部署结构：`<BASE>/`（根入口）、`<BASE>/v0/`、`<BASE>/v1/`；三个作用域互不覆盖。
- 缓存命名空间：v1 `onepass-v1-<buildId>`；v0 `onepass-v0-*`（Legacy Workbox）；根入口无 SW；旧根缓存 `1pass-*` / `image-cache` 由根页退役清理。
- `scripts/release/package.mjs` 产出：`site/`、`offline-v1/`、`offline-v0/`、`prebuilt-v0/`、`version.json`、`SHA256SUMS.txt`、`RECOVERY.md`。

### 8.3 最终发行物

- 目录：`release/onepass-0.5.1-mxm1foq2/`（site 50 文件 / 887.0 KiB；offline-v1 12 文件 / 505.1 KiB；offline-v0 32 文件 / 345.7 KiB；128 条校验和）。
- 归档：`release/onepass-0.5.1-mxm1foq2.zip`（sha256 `41ef1e03bc1dd11534ea5d309655d86a016410896f8aa98d972381cc0fad6d3a`）、`.tar.gz`（sha256 `7b77ce889ab52c8fd4a6810888a07d2274590db14556c4fe3869ee8ee03b8cac`）。
- 自检：`verify-package.mjs` 解包后 128/128 SHA-256 一致；解包站点跑 `verify-production.mjs` 通过；“仅 offline-v1”独立挂载 + SW 注册通过。
- 冻结边界：本阶段未冻结 `PROTOCOL.md`、未推送 `gh-pages`、未改设计文档；冻结需用户确认（见 §9）。

## 9. §八 必须回答的七个问题

### 9.1 修复了哪些架构/安全/兼容性偏差？

| 类别 | 偏差 | 修复 |
| --- | --- | --- |
| 安全 | 生产同时打包两套 Argon2id、设置页可选后端与 KDF 预设 | 生产只留 `argon2id@1.0.1`；KDF 固定候选 B；删除后端/预设 UI |
| 安全 | 多 Profile 可切换、可原地改派生参数 | 单一活动配置 + Salt/Site/账号/修订号只读 + 默认规则修改需持久备份与指纹重算 |
| 安全 | 例外直出可能用当前配置补齐字段 | 例外元数据严格自包含，缺字段/自定义 kdf 明确拒绝 |
| 安全 | 迟到 Worker 消息、取消后的结果可能写回 | Worker generation + 页面 epoch 双重失效，生命周期显式 |
| 兼容 | 旧根 SW cacheFirst 返回旧 `/app.js` 导致升级死锁 | 退役内联进 HTML + 入口资源 `?v=<buildId>`；回归 fixture 6 项 |
| 兼容 | v0 脱离 gh-pages 构建后 SW 前缀/重置行为不可控 | v0 0.5.1：`onepass-v0` 前缀、重置只清 v0 键、`/pwa.html` 保参跳转 |
| 兼容 | 根页曾承担 Profile/缓存管理，与 v1 状态耦合 | 根页只做版本选择；各版本自管配置与缓存 |
| 工程质量 | BaseN 8 个失败测试长期红灯 | 冻结历史行为（76 passing / 0 failing），不改算法 |
| 发布 | 无发行包与恢复说明 | `release/` 目录 + SHA256SUMS + RECOVERY.md + 自检脚本 |

### 9.2 是否改变 V0 历史密码？

**没有。** 37/37 组浏览器输出字节一致；算法源码未改动；仅测试期望按历史行为锁定。默认输出 `KC]YEe/]y8}CNfe)` 与 0.5.0 相同。

### 9.3 是否改变 V1 候选向量？

**密码没有。** 25/25 向量、21/21 候选 B 产品路径、5/5 指纹一致；`protocol.mjs`/`domain.mjs` 与参考实现 SHA-256 相同。**展示层有变化**：指纹协议标识由 `onepass-modern-v1` 改为 `onepass-modern-v1-draft`（对齐 PF 向量，不参与派生）。旧存储里已存在的指纹可能仍显示旧值，导入/新建会重算。

### 9.4 是否完成历史 SW 迁移与完整离线验证？

- 历史 SW 迁移：**完成**（47/47）。旧 0.5.0 根 SW 被注销、旧 `1pass-*` 缓存被清理、`/v0/` 子 scope 与其它同源应用数据保留、二次刷新幂等。
- 完整离线：**完成**（19/19）。在线生成 → 关页面 → 断网 → 重开 → 生成 GV-001 一致；v1 外壳、Worker、WASM 均由缓存提供。
- 部署形态：GitHub Pages 等价子路径、零额外响应头、非跨源隔离。

### 9.5 哪些部分可以正式冻结？

可以进入冻结评审（仍需用户签字）：

1. 密码派生协议：标签、Context、HMAC 流、采样、`mask`/长度语义、错误优先级、域名规则（`modern-domain-v1` + tldts 7.6.7 + PSL 2026-05-24）。
2. 固定 KDF 参数候选 B（64 MiB / t=3 / p=1 / 32 字节）——**参数本身未获授权冻结**，当前只是产品唯一取值。
3. 黄金向量集与指纹向量（25 + 5）及其校验方法。
4. 存储 schema v2 与例外元数据 v1 的字段语义。
5. V0 0.5.1 的“历史输出不变 + SW 退役”边界。

不宜现在冻结：跨平台（Firefox/Safari）行为、移动端性能、PSL 更新策略、`?e2e` 调试钩子去留。

### 9.6 V0 与 V1 是否具备发布条件？

- **V0 0.5.1（维护版）**：具备条件。历史输出一致、SW 退役与数据隔离已验证、发行包含 v0 离线包与预构建；限制是仍依赖 Node 10 构建（可用预构建复用规避）。
- **V1（Beta/离线包）**：具备“受控发布”条件，但应标注 Beta：Chrome/Edge 桌面已验证；Firefox/Safari、Android/iOS 未验证；`?e2e` 钩子仍在生产包；指纹标识变化需写入迁移说明。**补充（2026-12-14）**：UI 经静态审查存在结构性缺陷（见 §12），当前更适合“只对开发者/评审者开放”，不建议作为面向普通用户的 Beta 发布，直到 UI 修订。
- **根入口**：具备条件（68/68；旧 SW 升级回归通过）。

### 9.7 剩余未验证项与待确认决策

| 编号 | 事项 | 状态/影响 |
| --- | --- | --- |
| D-S3-01 | 是否正式冻结 KDF 候选 B（64 MiB/t=3/p=1） | 待用户确认；不影响当前实现，只影响文档“FROZEN”措辞 |
| D-S3-02 | 指纹协议标识是否保持 `-draft` | 待确认；改名会使已展示指纹待重算（不影响密码） |
| D-S3-03 | `?e2e=1` 调试钩子是否在正式版剥离 | 待确认；当前需显式参数、无秘密 |
| D-S3-04 | PSL 快照更新策略（是否随版本固定并年检） | 待确认；影响域名归一化的长期一致性 |
| D-S3-05 | 是否把 store v2 迁移规则写入主设计文档（设计文档当前禁改） | 待确认；现行于代码注释与 `V1_收敛.md` §5.3 |
| D-S3-06 | 是否向 `gh-pages` 发布、发布时间窗 | 未授权，本轮未推送 |
| U-01 | Firefox / Safari 行为 | UNVERIFIED（脚本仅 Chrome/Edge 内核） |
| U-02 | Android / iOS 真机性能、存储清理策略 | UNVERIFIED（任务书不要求 Android） |
| U-03 | 生产 CDN 是否残留旧 `sw.js`/`pwa.html` | 需按 `DEPLOY_STRUCTURE.md` §6 发布清单核对 |
| U-04 | 移动端「本标签页记住主密码」在系统杀进程后的行为 | UNVERIFIED（仅 session 内存） |

## 10. 证据索引

| 证据 | 路径 |
| --- | --- |
| 构建日志 | `reports/Stage3_验证/_raw/build.log` |
| 根入口 E2E | `_raw/root/e2e_root.json`（68/68）、`_raw/root/test-root_run.log` |
| v1 E2E | `_raw/v1/e2e_v1.json`、`_raw/v1/e2e-console.txt` |
| v1 向量/指纹/单元 | `_raw/v1/verify-vectors.json`、`fingerprints.json`、`unit-*.txt`、`protocol-sha256.txt` |
| 生产/离线 | `_raw/production_offline.json` |
| V0 对照/测试/升级 | `_raw/legacy/v0_browser_parity.json`、`v0_mocha_*.log`、`v0_upgrade_simulation.json` |
| V0 快照 | `_raw/legacy/dist-snapshot-mxm18q8e-*/`（含 `SNAPSHOT_SHA256SUMS.json`） |
| 报告 | `reports/Stage3_验证/V0_维护验收.md`、`根入口收敛.md`、`V1_收敛.md` |
| 发行包 | `release/onepass-0.5.1-mxm1foq2/`、`.zip`、`.tar.gz`、`release/onepass-verify/verify_package.json` |

## 11. 本阶段仍未做的事（明确边界）

- 未开发完整 PWA 新功能（无新业务页面、无同步、无账号体系）。
- 未把 Legacy 集成进 Modern：v0 仍是独立子应用，只是放在同一静态站点的 `/v0/` 下。
- 未引入多算法框架、插件系统或跨版本统一抽象。
- 未编造 Android/iOS、Firefox/Safari 结论；相关项保持 UNVERIFIED。
- 未使用真实账户密码或真实秘密数据；所有测试均为虚构输入。
- 未冻结协议、未推送远端、未删除既有证据。

## 12. V1 UI 审查意见（本阶段不修改，供外部审阅）

> 范围与方法：对 `v1/src/App.vue`、`components/{GenerateView,ProfilesView,SettingsView}.vue`、`lib/*`、`style.css` 做静态代码与文案审查；**未做用户测试**，结论是“结构性缺陷候选”，不是可用性定论。按用户指示，本节只记录、不改代码。

### 12.1 现有信息架构（事实）

| 屏 | 内容 |
|---|---|
| 顶部 | 标题、`build <id>`、更新横幅、迁移横幅；3 个 tab：生成 / 配置 / 设置；底部“返回入口” |
| 生成 | 主密码输入 → **只读**“当前配置（唯一活动配置，不可在此切换）” → 账号下拉 → KDF 说明 → 生成/取消 → “本标签页记住主密码” → 输出框（显示/隐藏/复制/清除）→ 输出元信息（含耗时、自动清除倒计时）→ 折叠的“例外/迁移”JSON 直出 |
| 配置 | 当前配置（名称、站点输入可编辑，Site ID/长度/字符集/掩码/修订号/账号/Salt/指纹/KDF 只读展示）+ 保存/导出 + 新建/导入（折叠面板）+ 历史归档表（仅“导出”） |
| 设置 | 协议与构建信息、会话（记住主密码）、导入/导出（与配置页功能重复）、缓存管理（清 v0/v1 缓存）、重置 |

### 12.2 主要问题（按严重度）

1. **核心流程与产品模型冲突（高）**：生成页只接受“当前唯一配置”的 `siteId`，没有站点输入或配置选择；换站点必须去“配置”页新建，而新建会**归档**旧配置；归档配置只有“导出”，**没有“恢复为活动配置”**（`ProfilesView.vue` 归档表仅 `exportArchived`）。结果是“多站点轮换”变成单向棘轮：每次换站都要重新导入，旧配置无法一键切回。这直接违背密码管理器的基本使用节奏。
2. **概念过载（高）**：面向普通用户的生成主界面暴露 `Site ID / profileSalt / fingerprint / KDF / mask / revision / protocol` 等实现细节；“当前配置（唯一活动配置，不可在此切换）”“KDF：…没有后端或参数选择项”是**架构决策的自我说明**，不是用户文案。
3. **同一功能多处入口且语义重叠（中）**：导入/导出同时出现在“配置”和“设置”；“记住主密码”同时出现在生成页与设置页（共享同一 `preferences.rememberMasterInSession`，状态一致，但两处入口让用户猜哪个是“正式设置”）；缓存清理在设置页与根入口页重复。
4. **可编辑外观与只读规则混排（中）**：当前配置区“名称/站点输入”可编辑，其余派生字段只读；保存后若改动派生字段会被拒绝并提示，但用户无法一眼分辨“哪些能改、哪些会锁死”。新建表单里 Site ID 由站点输入推导、又可勾选手填，规则没有图形化呈现。
5. **高级/危险功能置于主流程（中）**：例外/迁移 JSON 直出以 `<details>` 折叠在生成页底部，属于需要理解协议元数据的高风险操作，却与日常生成同屏；设置页“导出原始存储文本”（`exportRawStorage`）同样偏调试用途。
6. **空状态与错误引导弱（中）**：无配置时只显示“请到‘配置’页创建或导入”，没有直达按钮；错误直接把 `Error.message` 渲染（多为中文，但缺乏“下一步该做什么”）；复制成功/失败反馈只走错误通道。
7. **没有首次使用路径（中）**：新用户落地即面对“生成密码”但无配置、主密码输入框在最上方且可输入；没有 onboarding、没有站点识别引导、没有“你先建一个配置”的强制前置。
8. **移动端未知（低-中）**：仅有 1 条 `@media (max-width: 640px)`；tab + 长 `<dl>` + textarea 的窄屏布局未做真机验证（Android/iOS 本身也未验证）。
9. **重置语义不完整（低）**：设置页“重置本地配置”与根入口缓存清理、v0 重置并列，用户难以预期“重置”到底清配置、清缓存还是两者；主密码在取消/配置切换/重置时被清空的时机没有界面提示。

### 12.3 根因假设

- UI 是从 Stage 1 的**协议验收工具**演进而来（参数、指纹、例外、缓存清理都是验证需要），在“不新增功能”的约束下，把“安全收敛规则”翻译成了**只读展示 + 文案告知**，而不是交互设计。
- “单一活动配置”是数据模型约束，但被直接映射成“不可切换”，缺少“站点 ↔ 配置”的中间层（站点选择器 / 最近使用 / 收藏）。
- 归档只读是为了“历史可审计”，但缺少“恢复为活动配置（新修订）”的入口，导致模型单向。

### 12.4 建议方向（供外部 AI 评审，暂不实施）

1. **重划信息架构**：生成页 = 站点（可输入/选择最近站点）+ 账号 + 主密码 + 生成；配置 = 配置列表（活动/归档，可切换或“恢复为活动（生成新修订）”）；高级 = 协议/指纹/例外/缓存/诊断。
2. **站点为中心而非配置为中心**：默认按站点自动建/选配置；配置细节进二级页；避免“换站=新建=归档”。
3. **降噪**：主界面移除 KDF/指纹/Salt/mask/协议文案，移入“高级/关于”；“记住主密码”只保留一处。
4. **可逆性**：归档配置支持“设为活动（新修订）”，并明确提示“不会改变历史密码，只影响后续生成”。
5. **错误与引导**：空状态给主按钮；错误带下一步；复制成功给明确反馈；首次使用给最小向导。
6. **危险操作隔离**：例外/原始存储导出移到“高级”，加二次确认与说明。
7. **移动端**：真机走查 + 布局重排（tab 可保留，长列表折叠）。

### 12.5 给外部评审的开放问题

- 产品是否允许多配置并存/切换？还是坚持“单活动配置”并把“换站”定义为“新建+归档”？
- 站点识别用自动解析（v1 已有 `domain.mjs`）还是手填？自动解析失败时如何降级？
- “例外/迁移直出”是产品能力还是仅验证工具？若是后者，是否应从生产 UI 移除？
- 归档配置是“只读证据”还是“可恢复资产”？
- 是否接受把“记住主密码”设计为默认关闭、且仅 session 内存？

## 13. Stage 5 发布前质量修复（2026-12-14 增量）

Stage 5 在本文基础上继续收敛发布前质量缺陷，**不改变协议参数，不新增业务能力**。完整清单与证据见 `docs/Stage5_发布前质量修复总结.md`（T01–T21、D1–D10、Q1–Q6）。

本节只记录对本文结论有影响的变化：

1. **配置生命周期**：单一活动 Profile 的派生字段（Salt/长度/字符集/掩码/站点/账号/修订号）运行时禁止原地修改；改参数只能新建/导入配置（`applyMetaEdit` + `setProfile` 护栏）。例外参数降为运行时输入，不进 Profile。
2. **Revision 上限**：UI 与例外校验统一为 `0xFFFFFFFF`（原 UI 为 `0x7FFFFFFF`），并新增独立向量 `L*gOFIkBmtb1tgTi`；历史 `r ≤ 0x7FFFFFFF` 输出不变。
3. **生命周期与清密**：成功/取消/参数变化/卸载清主密码与结果；结果到期用绝对时间判断；刷新保留主密码仍按既定决策走 `sessionStorage`（关闭标签即清）。后台节流会导致倒计时显示延后，已登记为已知限制。
4. **存储与恢复**：升级/导入/恢复前自动备份（含 `raw-` 原文，写入后回读）；恢复页先校验再确认导入；`clearAllData` 失败不再假装成功；多标签通过 `storage` 事件重载。
5. **生产隔离与静态托管**：生产构建无诊断钩子，`?e2e=1` 无效；meta CSP + 响应头双层（静态托管无法下发 `frame-ancestors`，已登记）。
6. **更新与离线**：A/B 两构建同源更新测试 13/13 通过（旧缓存保留、配置指纹保留、断网复现 GV-001）。
7. **新增证据**：生产冒烟 10/10、静态托管 10/10、真实剪贴板 6/6、生产截图 6/6、入口 E2E 85/85、根入口 68/68、单元 47 项、向量 660/0、边界 49/49、域名规则 55 用例 53 一致 2 登记分歧。

**仍未做的事**：协议冻结、m/t/p 换参、Android 真机验证、Firefox/Safari 实测、缓存自动 prune、发布包重新打包（`release/` 数字未在本节刷新）。
