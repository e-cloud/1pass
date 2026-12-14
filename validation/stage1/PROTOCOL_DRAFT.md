# OnePass Modern 协议草案（PROTOCOL_DRAFT）

> 状态：**DRAFT-NOT-FROZEN** · 基线：Design v0.2.1 Final + Stage 1（V01–V05）+ Stage 1.1（T01–T04）
> 生成：2026-12-13 · 规范文本仅依据实际代码与实测证据，未经真机与最终参数确认前不得冻结。
> 本文件是“候选字节规范 + 已核实事实 + 未决项”的合并稿；`wasm-poc/shared/protocol.mjs` 为当前规范实现，
> `reference/onepass_ref.py` 为独立参考实现（覆盖范围有限，见 §7.4）。
>
> **2026-12-14 更正注（以 `docs/PROTOCOL_FREEZE_CANDIDATE.md` 为冻结入口）**：① `requiredMask` 位序以实现为准——**bit0 小写、bit1 大写**（原 §1 写成 bit0 大写，已在下文更正）；② 运行时持久化已实现（store v3、Exception 自包含），§0/§7.1 的“未实现”为 Stage 1 时点状态；③ Profile 导入上限 16 KiB、Exception 上限 8 KiB；④ 协议标识拆为 `PROTOCOL_ID=onepass-modern-v1`（JSON 校验/导出）与 `FINGERPRINT_PROTOCOL=onepass-modern-v1-draft`（仅指纹输入，待决策）；⑤ `v05_domain.json` 实测 SHA-256 已更正为 `d4463732…`。

## 0. 冻结状态与适用范围

| 项 | 状态 | 说明 |
|---|---|---|
| 字节协议（编码、Context、Counter Mode） | **已核查一致** | T01 线级探测确认实现与设计稿均为 U32/LP 大端（§1、§4、§5） |
| 输入规范化与限额 | **已核查一致** | 49 条边界用例双运行时一致（§2） |
| 采样算法与预算 | **已核查一致** | 4096 尝试 / 1 MiB / 1–128 长度 / mask 0–15（§6） |
| 错误语义 | **已核查一致** | code+field 稳定；message 非契约（§7.2） |
| 域名规则 `modern-domain-v1` | **候选规则已完成** | 55 例中 53 一致、2 例 WHATWG IPv4 差异已登记（§7.3） |
| Argon2id 参数 m/t/p | **未冻结** | 桌面数据支持多个候选；缺 Android 真机证据（§8.1） |
| Profile / Exception 持久化 | **已实现（Stage 3 起）** | store v3 + Exception 自包含；格式见 §7.1，运行证据见 `reports/Stage3_验证/V1_收敛.md` |
| Android 目标设备 | **UNVERIFIED** | 未完成真机；测试页可直接交付用户执行（§9） |

**不得**据本文件宣称协议已冻结；`golden_vectors.json` 与 `v05_domain.json` 仍为 `DRAFT-NOT-FROZEN`。

## 1. 编码原语（规范字节层）

所有多字节整数均为**大端**；长度前缀表示**字节数**，不是字符数。

| 原语 | 定义 | 参考值（T01 实测） |
|---|---|---|
| `BYTE(x)` | 单字节 | `0F` = 15 |
| `U32(x)` | 4 字节无符号大端 | `U32(1)=00000001`、`U32(256)=00000100`、`U32(0xFFFFFFFF)=ffffffff`、`U32(8388608)=00800000` |
| `LP(b)` | `U32(len(b)) \|\| b` | `LP("")=00000000`；`LP("example.com")=0000000b6578616d706c652e636f6d` |
| `UTF8(s)` | UTF-8 编码（已 NFC） | 同上 |
| `B64U(b)` | 无填充 Base64url，规范编码 | `AAECAwQFBgcICQoLDA0ODw` = 16 字节盐 |

`LP` 的长度字段是**字节数**且与内容一致；实现由 LP 的 `len` 字段重算长度并与 `b.length` 严格比较（T01 线级探针 `B-PY-24`/`B-PY-25` 通过）。**禁止**把长度当 UTF-16 码元数或字符数，**禁止**改用小端——Argon2 内部的 RFC 9106 小端编码属于 KDF 原语内部，不属于 OnePass 协议层。

## 2. 输入规范化与限额

顺序固定，任何一步失败即拒绝，且**在 KDF 执行前**完成（边界用例断言 `kdfCalls=0`）。

1. **类型**：必须为字符串（`typeof === "string"`），否则 `INVALID_INPUT`，`field` 指向字段。
2. **空值**：`masterPassword`、`siteId`、`charset` 不允许空；`accountId` 允许空串（默认账户即为空串）。
3. **原始码元限额**：`masterPassword` ≤ **16384** UTF-16 码元；`siteId`/`accountId` 各 ≤ **4096** UTF-16 码元。
4. **代理项**：拒绝孤立的 UTF-16 代理项（不静默替换为 U+FFFD）。
5. **NFC**：统一 `String.prototype.normalize("NFC")`；NFC 后与原文不同不报错，但参与派生的值为 NFC 结果。
6. **UTF-8 字节限额**：`masterPassword` ≤ **4096 B**；`siteId`/`accountId` 各 ≤ **1024 B**（NFC 后计算）。
7. **策略字段**：`revision` 为 uint32（0–4294967295）；`length` ∈ [1,128]；`requiredMask` ∈ [0,15]；`charset` 见 §3。

域名字符串的 ASCII 首尾空白裁剪发生在**域名规则层**（§7.3），不属于本协议层；协议层把 `siteId` 当作普通文本 ID（空格、分隔符、emoji 都合法，只要满足上述限额）。

## 3. 字符集与掩码策略

- 长度 **2–94**，字符不重复，每个字符必须落在 ASCII `0x21–0x7E`（可打印、非空格）。
- 字符集是**完整有序字符串**；不排序、不去重、不隐式映射；`charset` 参与派生的形式是其 **UTF-8 字节序列**（因此字符顺序影响密码）。
- `requiredMask` 4 位：**bit0 = 小写 `a–z`，bit1 = 大写 `A–Z`**，bit2 = 数字 `0–9`，bit3 = 其他可打印 ASCII（与 `protocol.mjs` `CLASS_CHARS` 顺序、设计 §6.3、参考实现一致；原稿位序写反，2026-12-14 更正）。
- `length >= popcount(requiredMask)`；字符集必须覆盖掩码要求的每个类别，否则 `INVALID_POLICY`（`field=charset` 或 `field=requiredMask`）。
- 执行期（每次派生、每轮尝试后）再次核对掩码命中；watcher 不成立则以 `POLICY_EXHAUSTED` 结束，而不是返回不满足策略的密码。
- 候选预设（非协议）：16 位、common72、`requiredMask=15`。**不宣称**该预设的网站兼容率最优；用户可自定义并保存于 Profile。

## 4. 上下文（Context）字节

```text
Site      = LP(UTF8(NFC(siteId)))
Account   = LP(UTF8(NFC(accountId)))
Revision  = U32(revision)
Length    = U32(length)
Charset   = LP(UTF8(charset))
Mask      = BYTE(requiredMask)
Context   = Site || Account || Revision || Length || Charset || Mask
```

- 字段顺序固定，任何新增字段都改变全部输出，属于**协议变更**，必须递增协议标识并走向量变更流程。
- `Site`/`Account`/`Charset` 的 LP 长度均为**UTF-8 字节数**。
- 变长字段之间无分隔符，靠 LP 消除歧义；因此 LP 的 `len` 校验是安全边界（T01 缺长度/长度不符用例被拒绝）。
- 示例（GV-001）：`siteId="example.com"`、`accountId=""`、`revision=0`、`length=16`、`charset=common72`、`mask=15` 时

```text
contextHex = 0000000b6578616d706c652e636f6d
             00000000
             00000000
             00000010
             000000484142434445464748494a4b4c4d4e4f505152535455565758595a
             6162636465666768696a6b6c6d6e6f707172737475767778797a303132
             3334353637383921402324255e262a5f2d
             0f
```

（为便于阅读分行；实际为无分隔连续字节。`labelHex` = `6f6e65706173732d6d6f6465726e2d76312f70617373776f72642d73747265616d`。）

## 5. KDF 与 Counter Mode 密钥流

### 5.1 Argon2id

- 算法：**Argon2id v1.3**（RFC 9106），输出长度固定 **32 字节**，盐固定 **16 字节**。
- 密码输入：`UTF8(NFC(masterPassword))` 原始字节（**不再附加**站点、长度、协议标签等任何内容）。
- 盐：Profile 的 16 字节 `profileSalt`，B64U 解码后使用；不得截断/填充。
- 参数 `m_kib`、`t`、`p` 由 Profile/例外显式给出；产品路径已固定 `65536 / 3 / 1 / 32B`（候选 B），**正式冻结仍待用户书面授权**（§8）。
- 引擎：生产候选 `argon2id@1.0.1`（SIMD 与非 SIMD 两个 WASM 产物等价，T04 已验证）；`hash-wasm@4.13.0` 仅测试对照，不进入生产路径。
- Argon2 内部的 `H0`、块排列、32 位字序（小端）属于算法内部，**不构成** OnePass 协议层字节序选择。

### 5.2 Counter Mode（NIST SP 800-108r1，KDF in Counter Mode）

```text
K_i = HMAC-SHA256(K, U32(i) || Label || 0x00 || Context || U32(L_bits))
K   = 32 字节 Argon2id 输出（原始字节，不经 HEX/Base64/字符串拼接）
i   = 1, 2, 3, ...（从 1 开始，无 0 号块）
Label   = UTF8("onepass-modern-v1/password-stream")   # 33 字节
L_bits  = U32(8388608)                                # 8 Mibit = 1 MiB
0x00    = 单字节分隔符（Label 与 Context 之间，无 LP）
```

- 每个 `K_i` 为 32 字节；密钥流为 `K_1 || K_2 || ...` 的前缀，按需生成；不存在额外 HEX 转换、隐式类型转换或参数省略。
- 计数器不重复使用；`L_bits` 单位为 **bit**（不是字节、不是块数）。标准对应关系：PRF = HMAC-SHA256，固定输入数据为空，仅计数器作为变量。
- 设计稿 §5.3 与实现一致；T01 以独立 HMAC 计算与官方测试向量核查通过（§11 证据）。
- 该构造的结论仅限**原语正确 + 协议一致**，不构成密码学安全审计；单层 HMAC-SHA256 Counter Mode 是已接受的设计选择，不提供额外抗量子或密钥分离保证。

## 6. 密钥流采样（拒绝采样 + 预算）

设当前尝试次数 `attempts = 0`，候选密码 `candidate = ""`，字节流 `S` 为 Counter Mode 前缀。

1. 若 `attempts >= 4096` → `POLICY_EXHAUSTED`（`reason="attempt_limit"`）。
2. 若 `S` 已产出 `>= 1048576` 字节 → `POLICY_EXHAUSTED`（`reason="byte_limit"`）。
3. 取一个字节 `raw`；令 `limit = floor(256 / n) * n`（`n = |charset|`），若 `raw >= limit` 则丢弃并回到 2（拒绝采样，保证字符等概率）；否则继续。
4. 否则取 `charset[raw % n]` 追加到 `candidate`。
5. 当 `|candidate| == length` 且掩码约束全部满足时，返回 `candidate`；否则 `attempts += 1`，`candidate` 清空，回到 1。
6. 每次尝试共享同一个字节流（不重置、不回卷）；预算耗尽即失败，不降级为偏置采样，不静默截断。

- 掩码在**策略层**已保证可满足；执行期 watcher 再次核对（防实现回归）。
- 4096 尝试 / 1 MiB 字节预算是**协议常量**，不是 UI 建议；`attempts` 计数以“完整生成失败一次”为单位。
- 采样不依赖 JS 的 `crypto.getRandomValues`：随机性全部来自 KDF 输出，输入相同则输出确定（这正是可复现测试的基础）。

## 7. 错误、Profile/Exception 与域名规则

### 7.1 Profile 与例外 Metadata（格式已定，运行时已实现）

两者均为**公开**配置（不含主密码/密钥/密码），使用 UTF-8 JSON；严格白名单校验：必填、类型、范围、未知字段拒绝、版本匹配、不做通用深度合并；重复键按 `JSON.parse` 的后值处理并在 UI 回显，**不宣称**拒绝重复键。上限：**Profile 16 KiB、Exception 8 KiB**（实现常量，2026-12-14 核实）。

```json
{
  "protocol": "onepass-modern-v1",
  "profileSalt": "AAECAwQFBgcICQoLDA0ODw",
  "domainRule": "modern-domain-v1",
  "defaults": { "length": 16, "charset": "ABC...xyz0-9!@#$%^&*_-", "requiredMask": 15 }
}
```

- `profileSalt` 必须是规范无填充 Base64url，解码后**恰好 16 字节**；重新编码必须与输入一致。
- Profile 只保存公开默认值；`accountId` 恒为空串、`revision` 恒为 0，不重复存储。首版单 Profile，不实现多版本路由或多 Profile 管理框架。
- 例外记录自包含全部有效派生参数，`siteId` 已是最终值，不含域名规则字段、不依赖全局 Profile：

```json
{
  "protocol": "onepass-modern-v1",
  "profileSalt": "AAECAwQFBgcICQoLDA0ODw",
  "siteId": "example.com",
  "accountId": "example-user",
  "revision": 2,
  "length": 15,
  "charset": "ABC...xyz0-9",
  "requiredMask": 7
}
```

- 例外导入只替换**临时表单**，显式展示与当前 Profile 的 Salt/规则差异，不静默修改全局 Profile；Salt 不同必须要求用户确认。
- **已保存的例外 Site ID 永不自动按规则重新计算**；域名规则变化只影响“建议值”，不追溯修改已有记录（T03 证据：`reports/_raw/v05_psl_upgrade.json`，保存 Site ID 前后输出一致，重新计算则改变）。
- 普通默认账户依靠冻结的域名规则**直接派生**，不要求为每个站点建立持久化记录。

### 7.2 Profile 指纹

```text
ProfileBytes =
    LP(UTF8("onepass-profile-fingerprint-v1"))
 || LP(UTF8(protocol))
 || LP(profileSaltBytes)
 || LP(UTF8(domainRule))
 || U32(defaults.length)
 || LP(UTF8(defaults.charset))
 || BYTE(defaults.requiredMask)
Fingerprint = UPPERCASE(HEX(SHA256(ProfileBytes)))[0:12]，显示为 XXXX-XXXX-XXXX
```

- 仅用于肉眼核对配置是否一致，**不是防篡改签名**，不进入派生输入。
- 实现复用 §1 的 LP/U32/BYTE，不依赖规范 JSON 序列化；5 条指纹向量见 §7.5。

### 7.3 错误语义

错误对象结构：`{ code, message, field?, reason?, detail? }`。

| code | 触发 | 契约字段 |
|---|---|---|
| `INVALID_INPUT` | 类型/空值/码元/字节限额/代理项/`revision` 越界/`length` 越界/`m*t` 越界 | `code` + `field`（`masterPassword`、`siteId`、`accountId`、`profileSalt`、`revision`、`length`、`m_kib`、`t`、`p`） |
| `INVALID_POLICY` | 字符集长度/内容/重复、mask 越界、长度小于类别数、字符集缺类别 | `code` + `field`（`charset`/`requiredMask`/`length`）；reason 可选 |
| `POLICY_EXHAUSTED` | 4096 次尝试或 1 MiB 预算耗尽 | `code` + `reason`（`attempt_limit`/`byte_limit`），附 `attempts`/`bytesConsumed` |
| `KDF_FAILED` | KDF 异常或输出非 32 字节 | `code` + `detail` |

- `code` 与 `field`/`reason` 属于**测试契约**；`message` 文案不保证永久不变，不得作为程序分支依据。
- 校验顺序固定 → 同一输入总是同一错误，且**全部在 KDF 之前**完成（边界用例断言 `kdfCalls === 0`）。
- 错误向量覆盖 28 条（INVALID_INPUT/INVALID_POLICY）；`POLICY_EXHAUSTED`/`KDF_FAILED` 由 49 条边界用例覆盖。

### 7.4 域名规则（候选 `modern-domain-v1` + T03 修订）

执行步骤（JS 实现，`wasm-poc/shared/domain.mjs`；顺序即规范）：

1. 类型校验；原始长度上限 16384 UTF-16 码元。
2. 仅裁剪首尾 ASCII 空白（空格、TAB、LF、FF、CR）；内部空白拒绝。
3. 形如 `<scheme>://` 时按 WHATWG URL 解析：仅接受 `http`/`https`，拒绝携带用户凭据，拒绝无主机。
4. 裸主机名：拒绝空白、`/ ? # @ \ %`、未配对方括号、非方括号内的冒号（端口/裸 IPv6 歧义）。
5. 裸主机名允许单个末尾根标签点并移除；多个末尾点、空标签、单标签超 63 字节拒绝。
6. 借 WHATWG URL 完成 ASCII 小写与 UTS46 → Punycode；取 `URL.hostname`。
7. **IPv4/IPv6**：IPv6 保留方括号；IPv4 采用 WHATWG 规范化后的 4 段十进制；两者均 `needsConfirmation=true`（`confirmReason="ip-address"`）。
8. `localhost`（ASCII 小写精确匹配）直接作为 Site ID。
9. 其余交给固定版本 `tldts`（`allowPrivateDomains=true`）：仅当 `isIcann` 或 `isPrivate` 命中时取 eTLD+1。
10. 公共后缀本身、未知后缀、内网域名回退为完整规范 Hostname，并 `needsConfirmation=true`（`confirmReason="unknown-or-private-suffix"`）。

- 全程不访问输入网站、不查询 DNS、不跟随重定向；`siteId` 可被用户手工覆盖为最终值。
- **非规范 IPv4 决策**：`1.2.3`、`192.168.1.010` 等交给 WHATWG 规范化（得到 `1.2.0.3`、`192.168.1.8`），并强制 `needsConfirmation=true`，**不得静默使用**；不自行实现完整 WHATWG 解析器。Python 参考实现对这类输入显式 `reject(ipv4_not_canonical)`，差异登记为参考实现限制（不改变 JS 候选规则）。

**固定依赖与数据标识**

| 项 | 值 |
|---|---|
| `tldts` | `7.6.7`，bundle `node_modules/tldts/dist/cjs/index.js` SHA-256 `dffd0f7f94e5a78e83fc9ca374feabb03ff622c2b77d28c57555f687950397e0` |
| 生产 PSL 快照 | 数据内日期 `2026-05-24`，`allowPrivateDomains=true`；随发行包冻结，不随普通应用更新自动变化 |
| Python 参考 PSL | `tldextract` 快照 `2025-04-07_15-51-09_UTC`（sha256 `b69315c085d53972724b8f2df111ffc329b0c84fe0a47d62c8c91655cc774a38`），**仅覆盖其数据范围**，不声称与生产快照完整等价 |

**平台/实现差异（已知）**

| 差异 | 表现 | 处理 |
|---|---|---|
| WHATWG IPv4 简写 | JS 接受并确认（`1.2.3`→`1.2.0.3`；`192.168.1.010`→`192.168.1.8`）；Python 拒绝 | 登记 `allowDivergence`；正式参考实现如需等价，应先补 WHATWG IPv4 处理（T03 建议） |
| PSL 快照日期 | 2026-05-24 vs 2025-04-07 | 生产以 `tldts` 快照为唯一权威；Python 结果不得用于冻结判断 |
| 私有后缀语义 | JS 用 `isPrivate` 标记区分公开/私有命中（`github.io`、`blogspot.com`）；Python 以布尔值表达 | 对外 `kind`/`siteId` 一致，标记字段的 `false`/缺失差异已在比较脚本归一 |

### 7.5 参考实现与向量索引

- JS `protocol.mjs`：完整候选规范实现（生成、错误、域名、指纹），Node + 浏览器双环境。
- Python `onepass_ref.py` / `v05_domain.py`：独立参考，覆盖规范化、KDF、Counter Mode、采样、错误、域名建议；不实现 Profile 持久化。Python `sha256` 不可用，指纹向量以 JS 与 Node 交叉核对。
- `hash-wasm@4.13.0`：仅测试对照。它支持 `secret`，但**静默忽略未知的 `associatedData` 字段**（T02 实测），不得作为生产依赖。

| 资产 | 内容 | 数量 | SHA-256 / 状态 |
|---|---|---|---|
| `reference/vectors/golden_vectors.json` | 协议向量（密码、context、首块、记录用 K、流哈希、Profile 指纹） | 25 + 5 | `9f11d585655981d761868d22f9572651daa9ccaa3aeb691ddba752886f969819`；聚合 `2ff9d13ed25674cd0a2331c36db1212df94cc9a0646c8f72a0892590cc346f53`；`DRAFT-NOT-FROZEN` |
| `reference/vectors/error_vectors.json` | 错误映射（code/field） | 28 | `b963f238e43588a69dca7feeef2b752bed5a6881518a379278c45042ec651db8` |
| `reference/vectors/kdf_cross.json` | 跨实现 KDF 输入/输出（含 UTF-8、空字节、32B、盐全 0xFF、边界 m） | 8 | `d89b006e70a3d9b5171b30e20eede91cd814a2aae40876f89c92b067235895eb` |
| `reference/vectors/v05_domain.json` | 域名建议（JS/Python 并排，含差异标记） | 55 | `d4463732d1cf8d150e05b51014dab54491d6478e87fffad48ed14ce1275bece3`；`DRAFT-NOT-FROZEN` |
| `reports/_raw/boundary_v11_cases.json` | 边界用例（kdfCalls 断言） | 49 | 见 `reports/_raw/boundary_v11_{py,js}.json`（49/49 一致） |
| `reports/_raw/kat_result.json` | RFC 9106 Argon2d/i/id、RFC 4231 HMAC-SHA256、FIPS 180-2 SHA-256、U32/LP 自检 | 10 | `10/10 PASS`（Python `argon2-cffi`） |
| `reports/_raw/kat_node.json` | 同一批 KAT + 8 组跨实现 KDF，JS 双后端 | 19 | `19/19 PASS`（argon2id-lib + hash-wasm） |
| `reports/_raw/t04_browser.json` | 隔离/非隔离/强制非 SIMD/oneShot 生命周期 | 4 场景 | `4/4 PASS`（Chrome 159） |

Profile 指纹向量（`profileFingerprintVectors`，SHA-256 前 12 hex）：`PF-001 11DA-DEFB-BDA1`、`PF-002 B5DE-0E8E-1CC3`、`PF-003 275B-C48A-8909`、`PF-004 8DF1-710F-86E6`、`PF-005 F5C5-70C8-9E20`。

### 7.6 复现命令（最短路径）

```powershell
cd E:\github\group-e-cloud\1pass\onepass-modern-stage1
node wasm-poc\scripts\verify-vectors.mjs      # 660 项，0 失败
node wasm-poc\scripts\verify-errors.mjs       # 29 条，0 失败
node wasm-poc\scripts\boundary-check.mjs      # 49 条，0 失败
node wasm-poc\scripts\v05-domains.mjs         # 55 例，unexpectedDiverge=0
npm --prefix wasm-poc run build
node wasm-poc\scripts\t04-check.mjs           # 4/4 PASS
node wasm-poc\scripts\v05-check.mjs           # Chrome 53/53
node wasm-poc\scripts\android-page-check.mjs  # Android 页（桌面 HTTPS）PASS
```

预期：以上命令非 0 退出即失败；原始输出写入 `reports/_raw/`，不覆盖历史证据。

## 8. Argon2id 参数候选（未冻结）

### 8.1 实测基线（桌面 Chrome 159 / Node 24，Windows 10）

| 配置 | m | t | p | 热路径 derive p50 | 冷路径总耗时 p50 |
|---|---|---|---|---|---|
| A | 65536 KiB | 3 | 4 | 169.1 ms | — |
| B | 65536 KiB | 3 | 1 | 161.9–167.1 ms | 366.6 ms |
| C | 131072 KiB | 3 | 1 | 353.1 ms | — |
| D | 262144 KiB | 2 | 1 | 510.5 ms | — |

- “热路径”= 复用已加载模块的 20 次重复派生；`kdf` 与 `derive` 相位差 0.98–1.03，Stage 1 报告的“KDF 耗时 > 完整 derive”已确认是**基准脚本相位顺序缺陷**，不是实现问题（已修正脚本并重测）。
- “冷路径”= 新建 Dedicated Worker → 模块/WASM 加载 → 首次派生 → 终止 → 得到密码，命令行实测 p50 366.6 ms；页面内（已预热页面、仍有新 Worker）实测 206 ms。两者计时边界不同，不可互换引用；用户感知的首次生成按 330–450 ms 估计。
- 主线程阻塞 0 ms，峰值 UI 卡顿 16.7 ms；不可测量项标注为 null，不伪造。

### 8.2 建议（供用户决策，不是冻结）

- **首选候选：m=65536 KiB、t=3、p=1（配置 B）**。理由：桌面 ~170 ms 可用；单 Worker、单线程 WASM 下 p=1 行为稳定，避免 p=4 带来的内存/调度差异；64 MiB 在 4–8 GB 手机上是可接受峰值（另加 WASM 实例与页面内存）。
- **备选：m=65536、t=3、p=4（RFC 9106 第二推荐配置 A）**。若用户更看重与 RFC 参数完全对齐，可选 A；但不得声称“A 与 B 的安全性差异等于并行度倍数”——该乘积式表述没有依据，V02 已删除。
- 不推荐 C/D 作为移动端默认（350–510 ms 热路径 + 128–256 MiB 峰值）；也不把 `hash-wasm` 或更低内存参数作为“移动端自动降级”——禁止按设备静默改变密码学参数。
- **未冻结**：缺 Android Chrome 真机数据；参数一经修改会改变全部密码，属于协议级变更（§10）。

### 8.3 冻结阻塞项

| 阻塞项 | 类型 | 关闭条件 |
|---|---|---|
| Android Chrome 真机性能/兼容性 | 证据缺失（UNVERIFIED） | 用户用 §9 页面在至少一台日常 Android 设备执行并回传 JSON；或用户书面接受残余风险 |
| m/t/p 最终值 | 用户决策 | 依据 §8.1–8.2 明确选择并记录 |
| Profile/Exception 运行时与存储 | 已实现（Stage 3 起） | store v3、Exception 自包含；证据见 `reports/Stage3_验证/V1_收敛.md` |
| 输出显示格式（“OnePass v1”分段/校验和/空白） | 决策未关闭 | 属导出/显示层，不改变派生；冻结前需与派生结果一并确认 |
| Python 参考与 WHATWG IPv4 语义差异 | 参考实现限制 | 可选：补 WHATWG IPv4 解析后重跑 55 例；不作为 JS 生产路径前置条件 |

## 9. Android 手动验证页（交付给用户执行）

页面与服务器已随 PoC 交付，**不代表已完成真机验证**；在真机执行前，Android 项目保持 `UNVERIFIED`。

```powershell
cd E:\github\group-e-cloud\1pass\onepass-modern-stage1\wasm-poc
npm run build
npm run serve:android            # 默认 8443；可选 -- --port=8443 --ip=192.168.1.10
```

1. 手机与 PC 同一局域网；打开终端打印的 `https://<PC-IP>:8443/android.html`。
2. 首次会提示自签证书不受信任 → “高级/详细信息 → 继续前往”。该证书仅用于本地测试，不进入发行包、不是秘密。
3. 页面按钮：① 复现 25 条向量（输出不匹配字段数）② 性能 B/A 各 3 轮（p50/p95）③ 冷路径（新 Worker→首次派生→终止）与取消（KDF 进行中取消，断言降到 100 ms 内并终止 Worker）。结果 JSON 显示在页面底部，可复制回传。
4. **不要输入真实主密码**：页面使用公开测试向量中的虚构主密码与虚构账号。
5. 需回传：设备型号/Android 版本/Chrome 版本、`cases.env`、`cases.quick`、`cases.perf`、`cases.cold`、`cases.cancel`、`errors`。任一按钮失败也请回传完整 JSON 与现象。

判定：`quick.mismatchedFields===0` 且 `simdUsed` 记录、`cold.passwordMatchesGolden===true`、`cancel.name==="CancelledError"`、`errors` 为空，方可把该设备记为通过；否则记为失败并保留证据。

## 10. 变更与向量冻结流程

1. 任何影响 `Context`、`Label`、Counter Mode、采样、KDF 输入或域名建议的修改，都属于协议变更；先写变更说明与影响面，不得静默改实现。
2. 归档旧向量：复制到 `reports/_raw/archive_<stage>/`，记录 SHA-256 与差异字段（T03 已按此归档 `golden_vectors.pre_t03.json` 等）。
3. 重新生成候选向量并保持 `DRAFT-NOT-FROZEN`；跑全量回归（向量、错误、边界、域名、T04、V05）。
4. 只有“协议一致性 + 目标设备验证 + 正式向量复现 + 用户确认”四项齐备，才允许改名为 `PROTOCOL.md` 并冻结；冻结后修改必须递增协议标识（如 `onepass-modern-v2`），旧版本只读保留。

## 11. 结论分级（避免过度声明）

| 结论 | 状态 | 依据 |
|---|---|---|
| **原语正确** | 已核实（有限范围） | Python `argon2-cffi` KAT 10/10（RFC 9106 三型、RFC 4231 HMAC、FIPS 180-2 SHA-256、U32/LP）；JS 双后端 KAT 19/19 且与 Python 在 8 组跨实现 KDF 输入上一致；HMAC-SHA256 Counter Mode 由 Python `hmac` 与 WebCrypto 两套独立实现覆盖全部 25 向量首块 |
| **协议一致** | 已核实（实现 ↔ 设计稿，非仅彼此一致） | T01 线级字节核查（U32/LP 大端、Label/Context 精确 hex、L_bits、计数器起点）；T03 域名 55 例；T04 生命周期 4/4；Stage 1 的 LE 表述确认是**报告笔误**，实现与设计稿均为 BE |
| **安全审计** | **未进行** | 本阶段仅功能/一致性验证；无不依赖第三方库的密码学审计，不宣称“经审计” |

## 12. 待用户确认事项（进入冻结前）

1. 接受 §8.2 的 Argon2id 参数选择（或改选），并确认“Android UNVERIFIED”的残余风险处理方式。
2. 确认 §7.1 Profile/Exception JSON 与 §7.2 指纹格式可作为 V06 实现基线。
3. 确认 §7.4 域名规则（含 IP `needsConfirmation`、非规范 IPv4 显式确认、Python 差异登记）作为 `modern-domain-v1` 的最终候选。
4. 确认协议常量：4096 尝试 / 1 MiB / length 1–128 / mask 0–15 / 无强制质量门；采样耗尽返回 `POLICY_EXHAUSTED`。
5. 确认输出显示格式（含校验和/空白/分段）是否仍按 Stage 1 候选实现，或单独冻结为导出层规范。
6. 确认 `hash-wasm` 仅作对照、不进入生产依赖；生产只允许 `argon2id@1.0.1` 的两个 WASM 产物。

## 13. 证据索引

- 设计基线：`..\OnePass_Modern_Technical_Design_v0.2.1_Final.md`
- Stage 1 报告：`reports/V01..V05_验证报告.md`、`reports/Stage1_总览.md`
- Stage 1.1 总结：`reports/Stage1.1_验证总结.md`
- 原始数据：`reports/_raw/`（线级核查、T04、V05 复测、Android 页面检查、回归日志、归档哈希）
- 代码：`wasm-poc/shared/protocol.mjs`、`wasm-poc/shared/domain.mjs`、`wasm-poc/src/*`、`reference/*.py`、`wasm-poc/scripts/*`
