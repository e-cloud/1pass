# OnePass Modern：确定性密码生成器技术方案

> **版本：v0.2.1｜设计定稿 / Agent 验证基线**  
> 日期：2026-12-12  
> 原项目：[e-cloud/1pass](https://github.com/e-cloud/1pass)，并非商业产品 1Password。  
> 状态：本轮架构与需求设计定稿；候选密码生成协议尚未冻结，待 Stage 1 实测后定案。未执行本项目 PoC、真机性能测试或独立密码学审计。  
> 用途：供 AI Agent 进行规范核查、最小原型验证、性能测试与独立审阅，而非直接部署到真实账户。

本文整合 v0.1、v0.2、Gemini 两轮审阅及复核结论，完整替代此前设计稿。此次仅做增量修订，不扩大实施范围。设计定稿不等于密码学协议冻结或发布许可。**本版不要求将旧版集成到新版，不要求实现浏览器扩展，不要求为未知未来需求预建框架。**

## 1. 摘要与设计边界

OnePass Modern 是轻量、独立、纯本地的确定性密码生成器。其核心是把最终密码从需要持久化保存的数据转换为可重复计算的结果：

```
Master Password + 固定 Profile + 账户上下文 → 最终密码
```

原版最值得保留的体验是：**常态使用本地 Salt 和默认规则，输入域名及 Master Password 即可直接生成；只有例外账户和灾难恢复才需要外部密码管理器。**

### 1.1 需求

- 生成过程中无需网络、用户注册、后端服务或密码平台托管；无需付费订阅。
- Android 和桌面以独立 Web/PWA 为主要入口。未来浏览器扩展只做技术可行性评估，按需实现；不开发 Android 原生 App。
- 保留自动域名识别思想，但不在第三方网站 DOM 中输入主密码。
- 适配网站实际要求的 11、15、16 等密码长度，以及其他合理长度、字符集和基本必含字符规则。
- 不主动持久化 Master Password、派生密钥、最终密码；允许本地保存明确公开的 Profile Salt 和固定默认规则。
- 使用 KeePass 系工具管理例外账户、分类、搜索与灾备；个人 Google Drive 可存放加密 KDBX，但不是生成器的运行依赖。
- 旧版通过独立入口及离线归档恢复历史密码，新版自由设计，不承担旧版兼容技术债。
- 同一正式协议、同一有效输入必须跨设备、跨实现产生相同输出。

### 1.2 首版范围

| 类别 | 内容 |
|---|---|
| 必须实现 | Modern 生成函数、独立 PWA、手动输入/粘贴 URL、固定域名规则、本地 Profile、例外参数 JSON 导入导出、精确长度、无偏采样、基本密码策略、Dedicated Worker、离线运行 |
| 正式使用前必须具备 | 冻结协议、独立参考向量、Android/桌面测试、安全部署、可独立校验的离线发行包、恢复说明 |
| 独立工作 | Legacy 实际配置提取与归档；不影响 Modern PoC |
| 后续可选 | Chrome/Edge/Firefox 扩展、Web Share Target、纯域名捕获 Bookmarklet；只在实际需求足够时启动 |
| 明确排除 | 完整 Modern Bookmarklet、Android 原生 App、账户数据库、Google Drive API、自动填充、用户系统、通用插件/多算法框架、Legacy 路由、自动迁移、生产多密码学后端 |

## 2. 决策状态与 Agent 使用说明

状态约定：

- **BASELINE**：本版拟采用的架构/产品基线，可据此验证；不等于已实现或用户已逐项签字。
- **CANDIDATE**：有明确候选值或实现方式，必须在相应门槛前验证、审阅并决定是否冻结。
- **UNVERIFIED**：需要实际环境或源码证据，不能写成已支持。
- **DEFERRED**：不在首版实施范围；不要求 Agent 编写生产代码、创建空壳或设计预留接口。

### 2.1 核心决策登记表

| ID | 事项 | 状态 | 本版选择或候选 | 冻结/验证条件 |
|---|---|---|---|---|
| D01 | 新旧版本关系 | BASELINE | 完全独立；旧版归档，不进入 Modern 构建 | 历史恢复单独验收 |
| D02 | 日常模式 | BASELINE | 单个本地 Profile + 默认直出；例外使用外部 Metadata | 工作流与恢复测试 |
| D03 | 本地持久化 | BASELINE | 公开 Salt、固定默认规则；不保存主密码/密钥/最终密码 | 存储与失败路径检查 |
| D04 | Master Password | BASELINE | Modern 建议独立于 Legacy、KDBX 解锁凭据 | 用户自行确认，不收集真实密码 |
| D05 | KDF 算法 | BASELINE | Argon2id v1.3，32 字节输出，16 字节随机公开 Salt | 标准及独立实现向量 |
| D06 | KDF 成本 m/t/p | CANDIDATE | 优先评估 p=1；64 MiB / t=3 / p=4 为 RFC 对照 | V02 真机测试及安全审阅 |
| D07 | 账户派生 | CANDIDATE | 单层 HMAC-SHA256 Counter Mode，明确 Label/Context/L | V03 标准复核、独立向量 |
| D08 | Unicode | BASELINE | Modern 对主密码/自定义文本 ID 执行 NFC，不 trim；自动域名按 ASCII 规范化 | V03/V05 跨端验证 |
| D09 | 采样及边界 | CANDIDATE | 字节拒绝采样 + 整串规则筛选；长度 1–128、4096 候选/1 MiB 预算 | V03/V04，冻结精确错误语义 |
| D10 | 字符集/默认策略 | CANDIDATE | 默认候选 16 位、common72、mask=15；完整有序字符集；其他见 §5 | 用户确认使用习惯，测试后冻结定义 |
| D11 | 域名规则 | CANDIDATE | 固定 tldts/PSL 快照、包含私有后缀、ASCII/Punycode | V05 确定边界规则和快照 |
| D12 | WASM 实现 | CANDIDATE | OpenPGP.js Argon2id 优先；hash-wasm 对照；最终只选一个 | V01/V02/V03/V07 |
| D13 | Metadata | BASELINE | 两种简单 JSON 对象，统一完整有序 charset；删除 accountSalt；标准 JSON.parse + 白名单；二进制指纹 | V06，验证实际交换/失败行为 |
| D14 | SW 更新与安全部署 | BASELINE | 标准等待生命周期，禁止计算中强制切换；独立离线包 | V07/V08；非安全审批边界 |
| D15 | 其他入口 | DEFERRED | 扩展/分享/捕获 Bookmarklet 仅兼容评估 | 未来另行决策 |

**优先级：** D06、D07、D08、D09、D11 及实际编码细节均须在生成真实密码前冻结；D12 只能依据证据选定。PoC 可先使用临时候选参数，但测试产物必须标记为非正式，不得与最终协议共用已发布的协议身份。D10 默认预设在首次真实 Profile 初始化前由用户确认，不能以测试通过代替用户偏好。

## 3. 最小架构与日常工作流

```mermaid
flowchart TD
    P[本地固定 Profile] --> U[Modern PWA 单页表单]
    D[手动输入或粘贴 URL] --> R[固定域名解析]
    R --> U
    K[外部 KeePass：例外和灾备] <-->|主动复制 JSON| U
    G[个人 Google Drive] <-->|KeePass 自行管理 KDBX| K
    U -->|有效参数 + Master Password| W[Dedicated Worker]
    W --> C[Argon2id + HMAC Counter Mode + 采样]
    C --> W
    W -->|最终密码| U
    S[Service Worker] -.->|仅缓存应用静态资源| U
    L[独立 Legacy 归档] --> H[恢复旧版密码]
```

五个职责足够：

| 模块 | 职责 |
|---|---|
| Generator | 参数到密码的确定性计算，不访问 DOM、存储、云盘、扩展 API |
| Domain | URL 解析及固定 PSL 域名建议 |
| Metadata | JSON 解析、白名单校验、导入导出、Profile 指纹 |
| UI | 输入、默认/例外模式、生成、复制、清除、配置恢复 |
| PWA | Manifest、离线资源缓存、正常更新 |

Worker 只是计算执行方式，不是额外框架或强安全边界。核心直接使用选定 WASM 库与 Web Crypto。无需 Runtime Adapter、Crypto Provider、Protocol Router、SDK 或 Monorepo。

### 3.1 三条主要使用路径

1. **常态直出：** 本地已配置 Profile → 输入或粘贴域名/URL → 展示实际 Site ID 和默认参数 → 输入 Master Password → 生成/复制。无需打开 KeePass。默认 Account ID 为空，Revision=0。
2. **例外账户：** 从 KeePass 复制完整例外 Metadata，或明确修改当前表单参数 → 核对有效参数 → 生成/复制。例外覆盖仅在当前表单中存在，不改变全局 Profile；开始新账户时可一键恢复默认。
3. **恢复：** 本地 Profile 缺失/损坏 → 阻断常态生成 → 用户导入已有 Profile，或者明确选择首次初始化。不得因缺失配置而静默重新随机生成 Salt。

**重要限制：** 没有账户索引的生成器不能知道某个输入域名是否早已成为例外账户，也不能知道主密码是否正确。曾经修改 Revision、使用非默认账号/域名/密码策略的网站必须在外部库登记，并由用户主动选择例外记录。首版不为自动识别例外增加账户数据库。重要账户可额外保存完整参数，即便它目前使用默认值。

## 4. 威胁模型及固有权衡

| 威胁 | 防御与边界 |
|---|---|
| 已知某站密码与生成参数 | 攻击者可离线猜测主密码；Argon2id 提高每次猜测成本，HMAC 上下文隔离不同账户，不等于完全无跨账户风险 |
| 多站密码泄露 | 同一 Profile 下每个主密码候选只需一次 Argon2id，即可低成本验证多个账户；多密码主要增加候选过滤信息，不会免除 KDF 计算 |
| 主密码低熵或失陷 | KDF 无法创造熵；使用高熵、可可靠恢复的独立主密码；失陷需轮换真实账户 |
| Legacy 主密码泄露/被猜中 | 若 Modern 复用旧主密码，旧版低成本 KDF 可能成为突破口；建议 Modern 与 Legacy 使用不同主密码 |
| Metadata 或公开 Salt 泄露 | 不假设其秘密性；Metadata 仍暴露账户关系及猜测上下文，外部 KDBX 使用独立强解锁凭据 |
| 钓鱼、域名误判 | 显示当前 Hostname、实际 Site ID；用户确认；不自动访问目标网站、不填充 |
| 恶意目标网页 | 在独立可信 PWA Origin 输入主密码，不向目标页注入生成面板 |
| 同源 XSS、恶意部署/SW、供应链 | 独立 Origin、严格 CSP、自包含资源、锁定依赖、独立验证发行包；Web 应用无法完全抵御恶意第一方代码 |
| OS/浏览器被控制、键盘/剪贴板泄露 | 缩短秘密生命周期；不能承诺防御被控制设备或保证物理内存擦除 |
| Profile 丢失/改动、域名规则变化 | 冻结协议和默认派生规则，备份 Profile 和实际例外参数，明确失败并演练恢复 |

攻击成本解释：六位均匀数字密码对错误主密码候选的匹配概率约为 10^-6；若三个独立账户的完整参数及密码均已知，错误候选同时匹配概率在理想模型下约为 10^-18。是否实际找到主密码仍取决于候选分布、算力、KDF 成本，不能将过滤位数等同于破解速度。一个足够长的已知密码也可能已足以验证候选。首版不为此改成每账户独立 KDF。

输出空间上限 `length × log2(charsetSize)` 不是整个系统安全强度；必含规则会减小可用空间，密钥长度与主密码熵也构成上限。短密码显示定性风险提示即可，不必开发复杂强度评分。建议重要账户启用 MFA/Passkey；随机恢复码及非确定性凭据仍由外部工具保存。

不引入持久化随机 Root Key：保留“主密码 + Profile + 例外参数即可恢复”模型。代价是改变主密码或 KDF 参数会改变派生结果，必须逐站轮换。用户可以在外部备份中保留旧配置，而新版不开发多 Profile 管理框架。独立 Legacy、Modern 和 KDBX 凭据会带来过渡期记忆/恢复成本；由用户自行确认可接受并建立独立恢复路径，不为此增加程序功能。

## 5. Modern 密码生成协议（候选规范，未冻结）

本章给出可直接用于最小 PoC 的明确候选。Agent 若发现问题，应提交最小修订和影响分析，不自行发布新协议或偷偷切换算法。

### 5.1 主密钥派生

```
K = Argon2id(
    password = UTF8(NFC(masterPassword)),
    salt = profileSaltBytes,
    version = 0x13,
    m = M_KiB,
    t = T,
    p = P,
    outputLength = 32
)
```

- Salt 使用 `crypto.getRandomValues(new Uint8Array(16))` 初始化一次，固定、公开、可备份；不每次随机变化。它不是额外秘密。
- Argon2id 不使用 secret/associated-data（均为空）。输出为原始 32 字节，不转 HEX 再作为 HMAC 密钥。
- RFC 9106 第二推荐配置为 64 MiB、t=3、p=4；本项目需要验证常见单线程 WASM 中 p=1 的体验和成本。[R1]
- p 是逻辑 lanes，而不是实际线程数。p=4 不必然给攻击者四倍破解吞吐量，p=1 也不能阻止跨候选并行。不可依据这一错误推导选参。
- **候选矩阵：** A=64 MiB/3/4；B=64 MiB/3/1；C=128 MiB/3/1；D=256 MiB/2/1（高内存探索，可在设备受限时停止）。具体性能见 V02。允许 Agent 根据实际结果建议更合理的固定值，并说明安全和可用性权衡。
- 只在协议冻结前选参。一旦使用真实账户，设备差异仅影响耗时，不影响输出。内存不足、WASM 不支持时明确失败，不静默改用 PBKDF2、降低 m/t/p 或切换 Legacy。
- 首版不缓存 K；一次生成一次 Argon2id。若以后确需短时会话，另行评估，不在本版增加状态。

### 5.2 输入与规范化

| 字段 | 候选规范 |
|---|---|
| masterPassword | 非空有效 Unicode 字符串，先拒绝不成对代理项，再 NFC、UTF-8；不 trim、不改大小写；候选上限 4096 UTF-8 字节 |
| profileSalt | 16 个原始字节；外部 JSON 用规范无填充 Base64url 表示 |
| siteId | 非空；自动域名按 §7 产生；手工值 NFC，保持大小写及空白；候选上限 1024 UTF-8 字节 |
| accountId | 默认空串；自定义值 NFC、保持大小写及空白；候选上限 1024 UTF-8 字节 |
| revision | uint32，0–4294967295；默认 0，不允许回绕 |
| length | 整数 1–128（候选）；允许网站限制的短长度，不擅自扩展 |
| charset | 完整有序、不重复的 ASCII 0x21–0x7E 字符串，2–94 字符 |
| requiredMask | 0–15，bit0 小写、bit1 大写、bit2 数字、bit3 符号 |

处理顺序：类型校验 → 原始 UTF-16 码元限额 → 拒绝不成对代理项 → NFC → UTF-8 → 最终字节限额。候选原始上限：Master Password 16384 码元，手工 Site ID / Account ID 各 4096 码元；最终上限仍分别为 4096 / 1024 / 1024 字节。拒绝超限，不截断；自动 URL 原始输入也应限长（候选 16384 码元，V05 验证）。所有限额在协议冻结前确认。

Unicode NFC 用于提高视觉等价输入的可复现性；不意味着任何视觉相似字符都等价。不要使用 NFKC 或自动消除空格。对显著首尾空白可提示，但不更改实际输入。测试 Unicode 新增字符及不同运行时规范化差异；若不能合理保障某类输入，冻结前定义并记录限制。Legacy 维持原行为，不受本规则影响。NIST SP 800-63B-4 对 Unicode 验证方采用 NFC 的建议可作为参考，不是本生成协议的合规证明。[R4]

`accountSalt` 已删除：不同网站用 Site ID，同站多账号用 Account ID，轮换用 Revision。登录用户名、显示名称、网站 URL、备注不自动参与派生。NFC 后相同的文本 ID 代表相同的派生 ID；若需要区分两个真实账户，必须显式使用不同 ID。

### 5.3 单层 HMAC Counter Mode

v0.1 原直接 HMAC 构造未发现明显 PRF 拼接漏洞，但本版优先采用更易对照标准的 NIST SP 800-108 Rev.1 Update 1 计数器结构。[R2] 不额外派生账户子密钥，不同时实现 HKDF 版本。RFC 5869 的 HKDF 是备选研究资料，而不是另一套用户可选算法；Web Crypto HKDF API 执行完整 Extract+Expand，不是独立 Expand-only 接口。[R3]

**候选字节规范**（所有数字、顺序、标签、预算均为协议输出的一部分）：

```
U32(x) = 4 字节无符号大端编码
BYTE(x) = 单字节编码
LP(b) = U32(字节长度(b)) || b
UTF8(s) = 已校验 Unicode 字符串的 UTF-8 编码

Label = UTF8("onepass-modern-v1/password-stream")
Context =
    LP(UTF8(siteId))
 || LP(UTF8(accountId))
 || U32(revision)
 || U32(length)
 || LP(UTF8(charset))
 || BYTE(requiredMask)

L_bits = 8_388_608             # 候选最大流长度：1 MiB
B_i = HMAC-SHA256(
    key = K,
    message = U32(i) || Label || 0x00 || Context || U32(L_bits)
)
stream = B_1 || B_2 || ... || B_32768
```

- 计数器从 1 开始，每块 32 字节。按需计算，不预分配全部 1 MiB；超过预算明确失败。`L_bits` 是固定流预算，不是密码字符长度。用 bit 为单位与 SP 800-108 字段一致。
- 不省略 Label/分隔符/长度字段，不将整数编码成文本；不同字段通过长度前缀避免边界碰撞。
- `K` 仅用于本协议定义的密码流；不用于加密、签名或额外功能。Profile Salt 已经参与 Argon2id，不再重复放入 Context。
- 使用 Web Crypto `importKey` 导入原始 HMAC key（不可导出，`sign` 用途），逐块 `sign`。不得以随机数替代确定性流。
- 采用标准计数器布局不等于整个自定义密码生成协议已经标准化或通过审计；V03 需核查 SP 800-108 对输入密钥、Label/Context 编码、L/截断及适用范围的要求。

PoC 可使用上述 Label 作为明确候选；测试产物另标 `draft` 与候选 m/t/p 等参数。未冻结前不得声明 `onepass-modern-v1` 已发布。正式冻结后 Label、预算、参数及输出规则不得以同一标识重新定义。

### 5.4 精确长度、字符采样及密码规则

UI 字符集快捷填充候选（顺序固定；存储及派生一律使用完整字符串，不存预设 ID）：

| ID | 精确定义 |
|---|---|
| digits | `0123456789` |
| alphanumeric | `ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789` |
| common72 | `ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-` |
| ascii94 | 依 ASCII 0x21–0x7E 升序拼接全部 94 个字符 |
| custom | 使用用户提供的完整有序 ASCII 字符串，不排序、不自动去重 |

默认 Profile 候选：长度 **16**、common72（上述 72 个字符）、requiredMask=15（四类各至少一个）；新建时可选其他值（如 alphanumeric + mask=7、ASCII94、15/20/24 位、自定义字符集）。这不是经验证的网站兼容率结论，也不是密码学硬要求。common72 排除了引号、反斜杠、尖括号等常见受限字符，但其符号仍可能被网站禁止；实际默认策略由用户结合既有使用习惯确认，无需大规模网站注册测试。已经投入使用的默认配置不能随普通设置变更。

理论上，均匀 ASCII94 的 24 位候选不含数字的概率为 `(84/94)^24`，约 6.7%；不能等同于网站拒收率。设置必含规则只重试低成本字符采样，不重算 Argon2id。V04 用精确容斥计算命中率、输出空间和预算耗尽风险。网站可能静默截断密码，迁移时必须独立验证真实登录。

采样：对于 N=字符集大小，`limit = floor(256/N)*N`；接受 `b < limit` 的字节，输出 `charset[b % N]`，否则继续读流。62 字符集 limit=248，94 字符集 limit=188。使用原始二进制流，避免原版 HEX 再编码和 32 bit 分块问题。

```
validateAllInputs()          # KDF 前执行
validatePolicy()             # INVALID_POLICY
K = deriveMasterKey()
stream = makeCounterStream(K, context, maxBytes=1_048_576)
for attempt = 1 .. 4096:
    candidate = ""
    while len(candidate) < length:
        b = nextByte(stream) # 跨 HMAC 块连续消费，不复位
        if b < limit:
            candidate += charset[b % N]
    if satisfies(candidate, requiredMask):
        return candidate
raise POLICY_EXHAUSTED
```

- ASCII 字符类别互斥：小写 a–z，大写 A–Z，数字 0–9，符号为其余 0x21–0x7E 字符。
- 预检每个必含类别存在，长度至少等于必含类别数；非法字符集/重复字符/未知 mask/矛盾策略在昂贵 KDF 之前拒绝。
- 整串不合格时丢弃整个候选，继续消费同一字节流。在理想 PRF 模型下，接受结果在符合规则的密码空间均匀分布（条件于生成成功）。
- 4096 个完整候选、1 MiB 消费预算为两个独立的候选上限，先达到且未成功则失败。生成第 4096 个候选且恰好成功仍返回；读完最后允许字节后可以完成当前候选并返回，不能尝试读取预算之外的字节。因两项上限失败统一 `POLICY_EXHAUSTED`，可提供非敏感原因码 `attempt_limit` / `byte_limit`。
- 某些理论可满足但极度偏斜的字符集/规则，可能有较高确定性失败率。V04 需量化这种失败，决定保留现预算、缩小支持范围或采用经过审阅的简单替代。禁止静默调整策略、Revision、字符集或密码长度。
- 首版不支持正则表达式、规则 DSL、强制插入再自定义洗牌。若网站规则无法表达，由用户选择可用的字符集/长度，或作为外部密码管理例外。
- 长度、字符集、规则及 Revision 都参与 Context，因此改变长度不再只是增加旧密码前缀。但短输出仍可能偶然相等；真正轮换需确认新密码不同于原密码并完成网站修改。

### 5.5 错误语义与不变性

| 错误码（建议） | 含义与行为 |
|---|---|
| PROFILE_REQUIRED / INVALID_PROFILE | 本地缺失/损坏/未知配置；停止常态生成，提供导入/显式初始化 |
| INVALID_METADATA / UNSUPPORTED_PROTOCOL | JSON/字段/版本不合法；不得部分生效 |
| INVALID_INPUT | 文本、整数、Salt 编码等不符合规范；拒绝计算 |
| INVALID_POLICY | 字符集或必含策略非法/不可满足；KDF 前拒绝 |
| POLICY_EXHAUSTED | 合法策略的候选/字节预算耗尽；不得降级 |
| KDF_UNAVAILABLE / KDF_FAILED | 环境不支持或计算/内存失败；不切换算法 |
| CANCELLED / TIMEOUT | 终止任务，丢弃旧结果 |

错误码是工程约定，不需要复杂异常体系。具体超时属于运行环境控制而非派生输出参数。任何失败不得返回截短、不满足规则或其他协议生成的密码。

## 6. Profile、例外 Metadata 与本地状态

### 6.1 全局 Profile JSON

单个当前 Profile 保存公开 Salt、默认规则与域名规则标识；可一次性导出/导入。以下为虚构结构示例，不是正式测试向量或可使用的 Salt：

```json
{
  "protocol": "onepass-modern-v1",
  "profileSalt": "AAECAwQFBgcICQoLDA0ODw",
  "domainRule": "modern-domain-v1",
  "defaults": {
    "length": 16,
    "charset": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*_-",
    "requiredMask": 15
  }
}
```

- 首版仅支持一套冻结的 Modern 协议及域名规则；标识用于校验和恢复，不实现多版本运行时路由。
- Profile 与例外均使用完整有序字符集字符串，允许用户在初始化时自定义默认字符集。预设仅用于 UI 快捷填充；不允许隐式映射、排序、去重或随 UI 预设升级改变已存字符集。
- 全局默认 accountId 固定为空串，revision 固定为 0，无需保存两个重复字段。
- 使用规范无填充 Base64url 表示 Salt：只接受合法字符和确切解码长度，重新编码后应与输入一致。
- 首次使用前提供 Profile 导出及备份提醒。Profile 保存成功不代表备份完成；正式使用由用户确认已备份。没有配置时禁止静默新建。
- 初始化阶段可以选择默认规则；保存并投入使用后默认设置页只读。需要改变全局派生关系时，显式导出原配置并重新初始化/导入其他配置，提示会影响所有未记录的默认账户；不实现多 Profile 管理器。

### 6.2 例外账户 Metadata JSON

例外记录自包含全部有效派生参数，无需另外查找全局 Profile；`siteId` 已是最终值，因此无需域名解析规则字段。

```json
{
  "protocol": "onepass-modern-v1",
  "profileSalt": "AAECAwQFBgcICQoLDA0ODw",
  "siteId": "example.com",
  "accountId": "example-user",
  "revision": 2,
  "length": 15,
  "charset": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
  "requiredMask": 7
}
```

- 例外导出保存实际字符集，不保存预设简称，不依赖默认继承。文本 ID 输出 NFC 后的实际参与派生值。
- 例外导入仅替换临时表单，明确显示与当前 Profile 的 Salt/规则差异；不静默修改全局配置。若 Salt 不同，必须确认使用导入记录的有效 Salt 和正确的对应主密码。
- 空状态阻断仅针对依赖本地 Profile 的默认直出。例外记录自身已具备派生参数，因此允许用户明确导入并在临时表单中独立生成；不得将此操作视为已初始化本地 Profile，也不得静默保存其 Salt。此规则避免自包含备份反而依赖另一份配置。
- 标准 `JSON.parse` 后进行严格白名单、必填、类型、范围、未知字段、版本和嵌套对象校验；仅手工构建已知字段的新对象，不做通用深度合并。建议原始 JSON 输入最多 16 KiB（V06 核实）。
- 不实现重复键专用解析器；明确 `JSON.parse` 对重复键采用后值。导入结果应回显实际生效字段供用户核对，不能宣称拒绝了重复键。只接收用户主动导入的自有 Metadata，不自动加载来自网络的配置。

### 6.3 本地存储及防呆

| 数据 | 应用持久化规则 |
|---|---|
| 公开 Profile | localStorage；外部 KDBX/离线备份 |
| UI 主题、语言等非派生设置 | 可用 localStorage |
| 例外参数及当前 URL | 默认临时内存；外部 KeePass 管理 |
| Master Password、K、最终密码 | 禁止主动持久化；仅必要的临时内存/用户主动复制 |
| JS、WASM、Worker、CSS、PSL、图标 | Cache Storage，仅静态应用资源 |

Profile 指纹使用公开字段的 SHA-256 前 12 个大写 HEX 字符，显示为 `XXXX-XXXX-XXXX`，用于肉眼核对，不是防篡改签名。复用 §5.3 的 LP/U32/BYTE/UTF8，无需规范 JSON 序列化。候选精确编码（V06 验证）：

```
ProfileBytes =
    LP(UTF8("onepass-profile-fingerprint-v1"))
 || LP(UTF8(protocol))
 || LP(profileSaltBytes)
 || LP(UTF8(domainRule))
 || U32(defaults.length)
 || LP(UTF8(defaults.charset))
 || BYTE(defaults.requiredMask)
Fingerprint = UPPERCASE(HEX(SHA256(ProfileBytes)))[0:12]
```

Salt 用解码后原始字节；格式化连字符不参与哈希。不得把主密码、K 或生成结果加入指纹或主密码校验值。

本地存储缺失、损坏、超出配额、不可读、未知协议等情况必须明确提示；不要误把写入失败当作保存成功。Profile 指纹不能证明用户输入的主密码正确。普通 UI 无法检测正确但不匹配历史账户的主密码；以站点认证结果为准。

## 7. 域名获取与固定解析规则

原版利用浏览器 Cookie Domain 探测，避免打包 PSL，符合当时 Bookmarklet 体积约束；另外存在历史 Core Domain 缩减规则。[R5] 新版不复刻其探测及缩减逻辑。

PWA 不能直接读取另一标签页的 URL。首版只提供手动域名输入和用户主动粘贴 URL。获取后不访问目标站点，不发送网络请求、不保存完整 URL。只用当前 Hostname 计算建议值，并保留手工输入 Site ID 的能力。

### 7.1 候选解析规范

- 采用标准 URL 解析（WHATWG URL），接受 http/https URL 或明确的裸主机名；拒绝带用户凭据、其他协议、歧义输入。裸主机名如何识别/补全及端口语法在 V05 冻结；候选裸 IPv6 必须带方括号或使用完整 URL，拒绝歧义，不自行猜测。
- 自动域名使用小写 ASCII/Punycode；显示实际值，可辅助显示 Unicode 域名但不以视觉相似作为等价。手工 Site ID 独立于自动解析，按 §5.2 NFC 处理。
- 使用固定版本 `tldts` 与其本地 PSL 快照，`allowPrivateDomains: true`，建议 eTLD+1；必须明确采用何种条件判断已知公共/私人后缀（如 isIcann/isPrivate 等，以实测 API 为准）。仅为公共后缀、未知后缀、内网地址时不得盲目合并；候选回退为完整规范 Hostname 并提示确认。IPv4/IPv6 直接采用 WHATWG URL.hostname，不经 PSL 切分；IPv6 保留方括号，localhost 保持。DNS 主机名候选规则：去掉单个末尾根标签点后再做 PSL 解析；多个末尾点或空标签等异常输入拒绝。默认不包含端口、路径、Query、Fragment、协议；V05 验证后冻结。
- `login.example.com` 和 `example.com` 通常同一 Site ID；不同实际服务或同域不同端口需要手工区分。域名只是默认建议，不等于真实 SSO/账号边界。

| 输入示例 | 候选建议 |
|---|---|
| https://WWW.Example.com:443/a | example.com |
| https://login.example.co.uk | example.co.uk |
| https://alice.github.io | alice.github.io（私人后缀） |
| https://bob.github.io | bob.github.io |
| https://例子.中国 | ASCII/Punycode，V05 验证精确值 |
| http://localhost:8080 | localhost |
| http://192.168.1.10:8080 | 192.168.1.10 |
| http://[::1]:8080 | [::1]（保留方括号） |
| http://[2001:db8::1]:443 | [2001:db8::1] |
| https://example.com. | example.com（移除末尾根标签点） |
| http://login.company.internal | 完整主机名，确认 |
| 仅输入公共后缀（如 co.uk） | 不自动合并；提示确认实际 Site ID |

### 7.2 规则冻结及更新

常态直出没有逐账户 Site ID 记录，因此 PSL/tldts、IDNA/URL 处理行为也构成恢复契约。**不能将普通依赖自动升级直接应用到派生域名规则。**

- 固定 tldts 版本、实际打包 PSL 数据或可追溯包完整性、私有后缀选项、解析边界与域名向量；记录 `modern-domain-v1` 的定义及其发行包。
- 浏览器内置 URL/IDNA 实现仍可能随平台版本变化；冻结 PSL 不能消除此残余风险。重要和特殊账户保存实际 Site ID；跨浏览器向量测试和独立离线归档用于检测/恢复。
- 新规则与旧规则出现差异时，不得静默改变常态派生值。首版不设计动态多版本 PSL 引擎；保留旧规则/发行包并手工指定原 Site ID，必要时另行评估迁移。
- 冻结派生规则并不意味禁止修复安全缺陷；若必须改变解析输出，需要显式迁移策略，不能假装兼容。

## 8. 技术栈及兼容性矩阵

### 8.1 最小技术栈

TypeScript + Vue 3（构建时模板预编译，runtime-only）+ Vite；Argon2id WASM、Web Crypto HMAC、tldts、Dedicated Worker、Service Worker、Web App Manifest；Vitest + Playwright。全部资源本地打包。无需 Pinia、路由、UI 大型组件库、后端服务、多语言绑定。

| 库 | 角色 |
|---|---|
| [openpgpjs/argon2id](https://github.com/openpgpjs/argon2id) | 第一 PoC 候选：专一轻量、文档说明 SIMD/非 SIMD、内存行为；实际版本/许可证/审计范围须核实 |
| [hash-wasm](https://github.com/Daninet/hash-wasm) | 第二 PoC 候选：对比性能、维护、集成和 CSP；不预先认定停更或已审计 |
| Python argon2-cffi + hashlib/hmac 或官方 C 实现 | 独立参考向量及交叉验证；只用于测试，不进入前端 |
| Web Crypto | HMAC-SHA256、SHA-256 指纹、安全随机数（getRandomValues） |
| tldts | 固定 PSL 数据及域名解析 |

不再将 argon2-browser 纳入首版候选；纯 JS Argon2id 可作为研究参考，不提供生产回退。不同语言栈不保证底层实现独立，须核对实现来源、使用标准向量并验证整个协议。库有开源代码或与某审计过的上游有关，不等于当前版本及本项目集成已获安全审计。

### 8.2 运行环境矩阵

以下为技术可行性判断，**均非本项目实测结果**。可行不代表承诺实现，条件表示需核实具体 API/版本/构建。

| 能力 | HTTPS PWA | Chromium MV3 扩展页 | Firefox 扩展页 | 完整 Bookmarklet | localhost 离线包 |
|---|---|---|---|---|---|
| Argon2id WASM | 可行 | 条件：本地打包/CSP | 条件：本地打包/CSP | 受限，不建议 | 可行，待测 |
| Web Crypto HMAC | 可行 | 可行 | 可行 | 受安全上下文限制 | 可行，待测 |
| 拒绝采样/PSL | 可行 | 可行 | 可行 | 理论可行，体积受限 | 可行 |
| 获取目标标签 URL | 手动输入/粘贴 | 用户主动触发 activeTab | 用户主动触发，待核 | 可获取所在页 | 手动输入/粘贴 |
| 独立主密码输入 | 独立 Origin | 扩展自身页面 | 扩展自身页面 | 不具备 | 独立本地 Origin |
| Dedicated Worker | 可行 | 条件：生命周期/CSP | 条件：生命周期/CSP | 受限 | 可行，待测 |
| 无网络生成 | 预缓存后可行 | 可本地打包 | 可本地打包 | 视构建 | 本地资源 |
| 交付范围 | 首版 | 后续评估 | 后续评估 | 不开发 | 正式使用前必须提供 |

未来扩展只需复用生成函数和必要 UI；不得在 Content Script/目标 DOM 中输入主密码。MV3 不允许远程可执行代码，WASM 需相应 CSP；Popup 关闭生命周期需另测。[R9] 当前无需开发扩展或通用适配层。纯域名捕获 Bookmarklet 可留在可行性矩阵，首版不实现。

### 8.3 浏览器及平台矩阵

| 平台 | Web 生成目标 | 安装/离线 | 扩展路线 | 测试范围 |
|---|---|---|---|---|
| Android Chrome | 是 | 重点验证 | 普通版本不依赖桌面扩展 | 首版 P0 |
| Windows Chrome / Edge | 是 | 重点验证 | MV3 可选 | 首版 P0 |
| Android Firefox | 可行性评估 | 依版本/安装行为 | 部分 WebExtensions，待核实 | P1 按可用设备 |
| Desktop Firefox | 可行性评估 | 依版本/平台 | WebExtensions | P1 |
| macOS Safari | 可行性评估 | 依系统版本 | 额外分发/封装 | P2 |
| iOS Safari | 可行性评估 | 添加主屏幕及离线需实测 | 额外分发/封装 | P2 |
| 其他浏览器 | 未知/条件 | 待核实 | 待核实 | 按需 |

所有浏览器存储可能因用户清理、配额、设备回收或模式差异丢失。WebKit 的普通 Safari ITP 七天脚本可写存储限制不能简单套用到全部主屏幕 Web App；后者仍有存储驱逐风险。[R10] 不依赖任何浏览器作为唯一备份。

Web Share Target 不是跨浏览器通用能力。首版不配置 Manifest share_target，不实现 SW 分享拦截。若后续评估，必须处理 text/url 字段差异、冷启动、离线、未受 SW 控制时 GET/POST 到服务器的隐私风险及 405 等失败；不能仅凭 SW 拦截假定绝不泄露。[R11]

## 9. PWA 安全、离线与部署

### 9.1 秘密生命周期

一次操作：校验所有参数 → 读取主密码 → Dedicated Worker 计算 → 返回结果 → 终止 Worker → 清除主密码及临时引用。取消、超时、异常也终止 Worker，旧任务返回值不得覆盖新表单。首版不缓存主密钥、不允许同一页面启动多个并行高内存 KDF。结果仅保留在当前界面，默认遮蔽，由用户主动复制；生成新结果或清除会话时移除旧结果。

- 使用可擦除字节缓冲区时尽力 `fill(0)`；避免不必要的 JS/WASM 副本，及时释放引用。不可变字符串、GC、WASM 内存、系统交换空间和崩溃转储不完全可控，不能宣称绝对擦除。
- Worker 是性能与生命周期工具，不是防御恶意同源脚本的安全沙箱。Service Worker 不接收主密码、K、最终密码或 Metadata，不缓存生成请求/结果。
- 禁止应用主动写入密码或密钥到 localStorage、IndexedDB、Cache Storage、URL、日志、错误报告及遥测。浏览器、输入法、自动完成和系统剪贴板不完全受应用控制；尽力设置合适表单属性及缩短暴露，不能保证后台剪贴板自动清除。
- 不通过网络查询目标域名、获取 favicon 或加载远程配置；所有资源自包含，无第三方统计、字体及 CDN。

### 9.2 静态部署与 CSP

使用独立 HTTPS Origin（不同路径不等于不同 Origin）。选择支持自定义 HTTP 响应头的静态托管，如 Cloudflare Pages `_headers`，或自有静态服务器；不绑定供应商。[R12] GitHub Pages 不作为默认严格响应头部署目标，若选用须另证实响应头能力，不用 meta CSP 假装完整替代。

候选页面 CSP（PoC 后依据真实打包调整）：

```http
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'
```

- WASM 可采用同源静态 `.wasm` 或 JS 内联字节实例化；若库使用 `fetch(data:...)`、动态执行或其他与 CSP 冲突的路径，需实测、选择更合适的实现，不能直接打开宽泛的 `unsafe-eval`/任意源。
- URL 加载的 Dedicated Worker 需要独立的响应头策略，不能只依赖页面 CSP。SW 更新和 WASM 资源加载可能需要同源连接；若资源已内联，计算 Worker 可进一步尝试 `connect-src 'none'`。这不是对全部数据外泄途径的完整防护。
- 在真正的生产构建、HTTPS/localhost、安全响应头条件下测试，不能以 Vite 开发服务器通过代替生产验证。页面、Worker、SW 响应均需核对；Vue SFC 构建时编译，不引入运行时模板编译器。

### 9.3 离线与正常更新

- 预缓存当前构建全部必需资源：HTML、JS、CSS、WASM、Worker、PSL、Manifest、图标。采用带内容哈希资源、完整构建清单及版本缓存，避免新旧资源混合。只有当前版本全部资源可用、SW 已接管时才显示离线就绪。
- 采用标准 SW waiting/activate 生命周期；不在计算中自动刷新或无条件 `skipWaiting()`。新版本在旧页面全部关闭后可能自动激活，这是平台行为。若提供用户主动更新，可在确认无运行任务后触发激活并刷新；也可以不实现该按钮，正常生命周期已足够。
- 更新异常时明确告知，不清理仍需使用的旧构建资源；验证多页面、断网及中断升级。App 版本允许变化，协议输出和派生默认规则不可静默变化。
- 显示简短构建版本/标识便于排障；不把页面显示的哈希、更新弹窗、HTTPS 或 CSP 当作防御被攻陷托管服务器的安全审批机制。恶意第一方能够修改它们，也能改变 SW 行为。[R13]

### 9.4 独立离线发行包与供应链

**正式用于真实账户之前，必须提供独立可校验的离线发行包。** 这与可选扩展或分享功能无关，不延迟到后续阶段。

- 归档已构建静态资源、构建标识、协议与域名规则、依赖锁文件、许可证、校验清单、运行及恢复说明。
- 对归档包计算 SHA-256；预期校验值必须留在独立可信渠道/离线备份中。由同一失陷站点同时提供代码和哈希没有独立真实性保证。离线校验只证明与可信留存版本一致，不证明该版本本身无漏洞。
- 桌面高安全及灾备场景优先使用可信本地静态服务（仅绑定 loopback），断网运行经过校验的包。验证 localhost 安全上下文、Worker、WASM MIME、CSP 与 Profile 导入。不要假定双击 `file://` 能正常工作，也不需要 Electron/原生 App。
- 锁定依赖及构建版本，最小化供应链，检查传递依赖、构建脚本及许可证；仓库/部署账号启用 MFA、最小权限和审查。依赖扫描只是一项证据，不等于安全审计。

## 10. Legacy：独立归档及迁移

| 事项 | 决策 |
|---|---|
| 历史密码输出 | 由独立旧版恢复，Modern 不兼容 |
| SHA3/HMAC/BaseN、字符集、旧语法 | 保留实际版本的精确输出行为，不进入新版 |
| Cookie Domain 探测与 Core Domain 缩减 | 旧版归档记录实际派生域名；离线工具允许手工输入，不假定可自动重建 |
| 原版 localStorage / URL 配置 | 逐设备提取和核对；不自动迁移，不暴露秘密 Salt |
| 原版 Bookmarklet | 历史保留；不建议在目标网页中输入共同主密码 |
| 旧版部署 | 尽可能独立 Origin/可信本地归档，不与 Modern 共用 SW 或存储 |
| 迁移 | 手工逐账户改变站点密码，并更新外部 Metadata |

### 10.1 独立保护工作

优先备份当前实际在用的 PC 和 Android 配置（含不同浏览器/PWA 安装实例），核对实际生效的 Salt、迭代次数、字符集及长度，而不只看项目默认值。旧 Salt 如果被用户当作秘密，按秘密处理，不能因为 Modern Salt 是公开参数而改变其安全属性。

归档已编译、可脱离旧 npm 工具链运行的静态包，以及可取得的源代码、commit、依赖锁定信息、许可证、恢复说明。用虚构输入生成黄金向量，覆盖 10/62/64/94 字符集、迭代、长度、Unicode、Salt、特殊域名；从原版真实可执行构建交叉确认。必要时将旧 UI 安全地独立运行，但任何变动都不得破坏已有输出；若历史行为未验证，明确标记不确定性。

此前分析涉及 `generate.js`、`BaseN.js`、`BaseNHelpers.js`、`domainExtractor.js` 等源码中的快速派生、HEX 采样、32 位运算、拼接歧义及目标页面环境风险。这些应按实际 commit 和运行结果复核，不能直接当作用户实际版本已证实漏洞。没有实际旧版环境时不猜测个人配置。

Stage 0 可与 Modern PoC 并行。它是迁移真实账户前的保护条件，而不是新增 Modern 运行依赖。

### 10.2 真实账户迁移/轮换

1. 确认原密码可恢复，准备正确的旧 Metadata。
2. 使用 Modern 独立主密码和固定 Profile 生成新密码；先保存待启用的新 Metadata，保留旧记录（默认账户可仅记录所用 Profile/确切规则，但重要账户宜完整备份）。
3. 在网站实际修改密码；验证新密码可独立登录，再标记新记录生效。
4. 如果是非默认 Revision/字符集/长度/账号/域名，该站之后必须走例外流程。不能只在本地修改 Revision 或协议标识就算完成轮换。

不自动批量迁移、不自动覆盖旧记录、不将真实账户或密码交给 Agent 执行测试。

## 11. 恢复、最小 UI 与工程结构

### 11.1 恢复闭环

权威灾备材料：独立可访问的加密 KDBX/其他可信备份、完整 Profile JSON、例外记录、重要账户的实际 Site ID、已校验发行包、协议及域名规则、MFA 恢复材料。KDBX 解锁凭据不依赖仅存在于该 KDBX 的信息；若 Google Drive 密码依赖仅存于 Drive 的 Metadata，会产生恢复循环。Google 账号和其他根级认证必须有独立恢复途径。

本地 Profile 是日常副本，不是唯一权威。换机、清缓存、存储驱逐后，使用原 Profile 恢复；不要生成新 Salt 取代丢失配置。用备用设备和虚构账户执行无 Drive 登录、无 PWA 缓存的恢复演练。用户自行在安全环境核对真实账户。

### 11.2 最小 UI

单页表单：当前 Profile 状态/指纹、URL/域名与实际 Site ID、Master Password、生成/复制/清除。默认规则清晰显示，Account ID、Revision、长度、字符集及必含类别可折叠为例外设置。提供 Profile 初始化、导入/导出、例外 JSON 导入/导出、恢复默认。当前模式明确显示「默认」或「例外」，不能让例外值无提示继承到下一个账户。

自动 URL/域名解析与手工 Site ID 覆盖应有明确切换和状态提示；始终显示实际参与派生的 Site ID。手工 ID 保留大小写与空白（NFC）。URL、手工 Site ID、Account ID、charset 和 Metadata 输入控件设置 `autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off"`；主密码使用合适的 password 控件并禁用自动修正，尽力避免浏览器保存。上述属性不保证所有输入法/自动填充遵守，V06/V07 真机验证；不得宣传为安全隔离。

不设计 Dashboard、账号列表、多 Profile 管理器或复杂配置中心。不在生成器里登录 Google 或直接读取 KDBX。

### 11.3 项目结构（建议，不是硬性目录规范）

```text
onepass-modern/
  src/
    generator/            # Argon2id 调用、HMAC、采样
    domain/               # 固定域名规则
    metadata/             # Profile、校验、JSON
    components/           # 少量 UI
    generator.worker.ts
    App.vue
    main.ts
    sw.ts                 # 或构建工具生成的最小 SW
  public/                 # manifest、图标
  tests/                  # 单元、固定向量、浏览器
  docs/                   # 冻结协议、兼容矩阵、恢复说明
  package.json
  vite.config.ts
```

Legacy 另行归档。不创建未使用的 extension、bookmarklet、legacy/provider/router 空壳，不为测试候选实现设计生产抽象。开发 Agent 可以按真实代码量合并小模块。

## 12. Agent 验证任务总览（尚未执行）

这是本版的重点交付部分。任务可按顺序进行，也可将独立事项并行验证。**不要为了完成任务而搭建完整应用，更不能以假数据、浏览器模拟器或推测填写真机结果。**

| 任务 ID | 验证内容 | 优先级/门槛 | 主要交付物 | 当前状态 |
|---|---|---|---|---|
| V01 | Argon2id 库与构建证据 | P1 / 选库前 | 两库对比、锁定候选版本、最小加载 PoC | NOT RUN |
| V02 | KDF 性能和内存 | P0 / 协议冻结前 | 真机矩阵、原始数据、参数推荐 | NOT RUN |
| V03 | 协议及独立密码学向量 | P0 / 协议冻结前 | 标准核查、参考脚本、黄金向量及测试结果 | NOT RUN |
| V04 | 拒绝采样/边界/密码策略 | P0 / 协议冻结前 | 边界用例、失败率分析、预算建议 | NOT RUN |
| V05 | PSL、Unicode、URL 与跨端复现 | P0 / 协议冻结前 | 域名向量、解析规范、固定数据快照 | NOT RUN |
| V06 | 本地 Profile 与例外数据流 | P0 / 最小 PWA 验收 | JSON/指纹/存储/模式切换测试 | NOT RUN |
| V07 | 生产 CSP、WASM、Worker、安全存储 | P0 / 正式发布前 | 生产构建、响应头、网络/存储审计日志 | NOT RUN |
| V08 | PWA 离线、更新与独立发行包 | P0 / 正式发布前 | 离线包、校验清单、更新/恢复结果 | NOT RUN |
| V09 | Legacy 独立归档 | P0 / 迁移真实账户前 | 归档清单、历史版本向量及手工验证说明 | NOT RUN |
| V10 | 可选应用形态兼容性 | P2 / 非首版阻塞 | 核实后的兼容性矩阵及局限 | DEFERRED |

P0 是冻结/上线/迁移门槛，不表示每项都是已确认严重漏洞。V09 不阻塞 Modern PoC；V10 不需要编写完整扩展或其他客户端。

## 13. Agent 详细验证任务与验收标准

### V01｜选库与最小浏览器 PoC

**问题：** OpenPGP.js Argon2id 与 hash-wasm 是否能在目标环境提供一致、受控、可离线运行的 Argon2id v1.3？

- 从官方仓库、发布页及 npm 包核实版本、commit、许可证、发布日期/维护历史、依赖、实际 WASM 来源、构建可追溯性和公开审计覆盖范围。区分项目 README 声明、源码核查及实际运行结果；不要按 GitHub Stars 排安全性。
- 分别锁定一个可复现候选版本；通过 Vite 生产构建、Dedicated Worker 加载，验证二进制 32 字节结果及 m/t/p 参数含义、单位、版本与 secret/AD 行为。尤其核实是否支持 p=1、p=4，是否内部忽略或改变参数、是否为单线程/SIMD。
- 检查 WASM 内联/同源资源、实例化方式、CSP、是否需要 SharedArrayBuffer/COOP/COEP、是否存在 CDN/动态代码、实际内存清理及释放机制。测量实际生产包大小（原始/gzip，可选 brotli），而非仅引用 README 体积。
- 两库先用 V03 的同参数向量验证，才允许比较性能。不能用不同 KDF 参数比较速度后宣称优劣。

**交付：** 最小 PoC、精确版本及 lockfile、对比表、命令及日志、候选淘汰理由。最终只保留一套生产库；若两个候选均不满足，报告阻塞并提出可验证备选，不擅自切换算法。

### V02｜Argon2id 性能、内存与选参（必须真机）

测试矩阵（候选，不是最终协议）：

| 配置 | m (KiB) | t | p | 目标 |
|---|---:|---:|---:|---|
| A | 65536 | 3 | 4 | RFC 9106 对照 |
| B | 65536 | 3 | 1 | 单线程候选 |
| C | 131072 | 3 | 1 | 更高内存成本 |
| D | 262144 | 2 | 1 | 高内存探索，设备受限可明确跳过 |

**测试设计：**

- 目标 Android 手机真实 Chrome，Windows Chrome/Edge 真实桌面；报告设备、CPU/内存、OS/浏览器版本、库及构建、是否 SIMD、线程、供电/温度/后台状态。不确定时注明。桌面 Playwright 移动设备模拟仅用于 UI，不代表 Android 性能。
- 每个设备/库/配置使用同一虚构输入，建议冷启动至少 5 次、热环境至少 20 次；资源不足时报告实际次数。每次创建/销毁 Worker，测量加载/编译/实例化、KDF、整个生成及清理阶段；同时检查取消和 UI 响应性。
- 输出原始 CSV/JSON、样本数、p50/p95/min/max，记录失败、OOM、页面崩溃、超时、长任务及连续运行/后台切换表现。小样本 p95 只作描述；不伪造精度。
- 内存指标必须标明测量口径：WASM linear memory、浏览器 renderer/PSS/RSS、JS heap 等不能混为一谈。可用 Android ADB/DevTools、系统测量及库内存信息；若无法测量真实峰值，报告 UNKNOWN 和可获得的代理指标。验证 Worker 终止后内存是否回落，不要求浏览器立即将物理内存归零。
- 安全讨论基于规范和成本模型，不把防御方浏览器耗时直接当作 GPU 破解速度。比较内存、迭代、lanes 及低端设备可用性；不凭空推导 p=1 一定更安全。约 0.5–2 秒是候选体验目标，不是硬安全指标；安全/可靠性优先，允许根据实测重新权衡。

**通过条件：** 目标设备无不可接受的失败/卡死，固定参数在各端输出相同，能够说明实际测量口径及可接受性能。Agent 提出唯一推荐 m/t/p 与理由，用户确认后冻结。若无 Android 真机：状态为 BLOCKED 或 PARTIAL，不允许选参结果标为真机验证通过。

### V03｜协议标准核查与独立黄金向量

**问题：** §5 的密码学组合、数据编码和 Counter Mode 是否准确、无歧义、可跨语言实现？

- 核对 RFC 9106 及 NIST SP 800-108 Rev.1 Update 1 原文、适用条件与字段布局；核查 32 字节 Argon2id 输出作为 HMAC key、域分离、计数器、固定 L 与按需消费前缀的合理性。若需修订，给出精确字节规范、理由和输出影响。不要仅因为使用标准原语就认定整套协议已审计。
- 独立 Python（argon2-cffi + hashlib/hmac + 自己实现的简单编码/采样）或官方 C 参考路线；核实底层来源，不能只调用浏览器待测代码作为参考。Argon2id 标准向量若含库未暴露的 secret/AD，注明范围并使用支持参数的参考向量补充。
- 校验 HMAC 标准向量、Argon2id 标准/参考向量，必要时核对 SP 800-108 官方向量或独立实现。然后分别验证候选完整流程，不能只证明基础库正确。
- 用虚构数据（如 `test-only-master-🔒`、固定 00–0F Salt、example.com）生成端到端测试集。每条包含协议候选 ID、m/t/p、规范化前后输入、KDF 输出 HEX、Context HEX、首批 HMAC Block HEX、消费字节数/候选次数、最终密码。**只有测试用 K 可以记录；真实运行绝不记录 K。**
- 至少覆盖：默认/例外、空 Account ID、不同 Site ID、同站多账号、Revision、长度及字符集改变、NFC/NFD 等价输入、含空白及分隔符的 ID、整数端序和极值；对比不同浏览器/Node 与 Python 的结果。短密码偶然相等不是派生失败；比较实际 Context 及 HMAC 流差异。

**通过条件：** 每条黄金向量由独立实现得到并逐字节匹配；任何差异有明确定位。交付参考脚本、固定 JSON 向量、可重复执行命令和测试日志、协议修订建议。本文不预填未经计算验证的向量。

### V04｜拒绝采样、策略概率及失败边界

**问题：** 候选预算是否足够？是否存在静态非法、可满足但容易失败、越界、偏差或规则冲突？

- 在采样模块注入确定的测试字节序列，验证 N=10/62/64/94 及自定义集合的 `limit-1/limit/255` 边界、跨块消费、整串重试不复位、精确长度、最后允许字节和最后候选成功、预算耗尽异常。
- 枚举/分析长度 1、6、11、15、16、24、32、128；mask=0..15；不可满足（缺某必含类、长度不足）、重复字符、非法 ASCII、空/单字符集合；确认错误在正确阶段出现，不消耗 KDF 或静默放宽规则。
- 对常见预设（含 common72）以及最偏斜的自定义集合（例如某必含类别仅一个字符）及短长度多必含规则，优先用几十行 Python 容斥公式计算精确候选成功率；无需复杂模拟工程。对于每次独立候选成功概率 q，4096 次候选仍失败约为 `(1-q)^4096`（忽略字节上限时）；另需考虑字节预算。不能把理论可满足等同于实际可靠直出。
- 可用少量固定输入及模拟作辅助，不要求大规模随机统计。优先穷举 256 个字节的映射、确定性边界测试及精确概率；不将统计测试当作密码学审计。固定输入若耗尽预算，原样重试仍会失败。

**通过条件：** 有明确错误码、无无限循环、无静默降级、输出严格满足规则。列出常见策略与最坏情况的失败率/计算成本，决定 4096 / 1 MiB / 1–128 是否冻结或收窄首版范围；改变预算/L_bits 会改变输出，必须在协议冻结前定案。

### V05｜域名与 Unicode 可复现性

- 锁定 tldts 包版本、PSL 实际数据快照/可追溯完整性、私有后缀选项及未知后缀判定 API；确认如何区分 registrable domain、仅公共后缀、未知后缀、IP 和 localhost。
- 定义可执行输入规则：完整 http/https URL、裸域名、大小写、尾点、端口、路径、Query/Fragment、用户凭据、非 HTTP 协议、特殊 IPv4 表示、IPv6、IDN/Punycode、混淆字符、企业内网、公共及私有后缀。对容易产生歧义的输入明确拒绝或要求确认，不猜测。
- 建立黄金域名向量（输入、完整 Hostname、建议 Site ID、是否需确认/拒绝）；覆盖 example.com、co.uk、com.cn、github.io、IDN、IPv4/IPv6（保留方括号、压缩表示、裸地址拒绝/接受边界）、DNS 尾点、未知后缀和同域不同端口。不要真实联网解析目标站点。
- 在 Android/桌面目标浏览器以及参考运行时执行，核查 URL/IDNA/NFC 差异；NFC/NFD 等价输入应匹配，首尾空白或大小写差异应依规则保留。测试原始 UTF-16 码元和最终 UTF-8 字节限额、不成对代理项与超限拒绝；旧协议不执行 Modern 规范化。
- 模拟 PSL 规则升级导致域名变化，验证已有保存的 Site ID 不重算，常态直出规则不随普通依赖升级而变。报告哪些残余差异无法冻结（如浏览器 IDNA 变化）及恢复路径。

**通过条件：** 固定域名规范、向量和数据快照可复现；默认与手工 Site ID 的规则不混淆。不得声称 PSL 等同真实账户边界。

### V06｜Profile、Metadata 与最小工作流

- 用虚构 Profile 演练首次初始化、明确备份、重启恢复默认、跨设备导入、清除缓存、无 Profile、损坏 JSON、非法 Salt、未知协议、localStorage 写入失败、字段缺失等；检查不存在静默随机 Salt、部分导入或自动回退。
- 正常输入域名、不同 Account ID/Revision/特殊长度、例外 JSON 导入导出；验证例外不会修改本地 Profile，恢复默认和开始新账户正确清除覆盖；展示使用的实际参数。
- 检查不同 Profile Salt 的自包含例外：必须显式确认，不静默切换全局 Profile；验证本地缺失时的独立例外恢复行为与 §6.2 一致。所有成功路径使用完整输入，不暗中猜测旧参数。
- 白名单、严格类型、整数边界、Base64url 规范表示、嵌套对象、未知字段、`__proto__` 等风险输入及重复键后值回显；测试导入尺寸限制。用独立脚本验证 §6.3 二进制 Profile 指纹，包括字符集含引号、反斜杠、字符顺序不同和 Salt 原始字节；指纹不含秘密。测试两个 JSON 结构均使用完整 charset，预设仅快捷填充。
- 测试默认规则锁定、显式重置/导入替换、确认新配置备份，以及错误 Master Password 无法被生成器天然识别的提示。测试移动输入控件禁用自动大写/纠错的实际行为，以及自动域名与手工 ID 的显式切换；不要实现额外主密码校验值或账户索引。

**通过条件：** 常态无需打开外部库；例外及灾备操作准确；任何错误配置不会无提示生成新的默认派生关系。提交状态用例表、截图/测试日志、必要的小幅 UX 修订建议。

### V07｜生产构建、CSP、网络及秘密生命周期

- 用锁定依赖生成真正 production build，部署在具备正确响应头的 HTTPS/localhost 测试 Origin。记录 HTML、Worker、SW、WASM 请求和响应头、MIME、CSP；验证 Vue runtime-only、WASM 加载、模块 Worker、无通用 unsafe-eval 及第三方远程代码。
- 生成、取消、超时、异常、重复点击、切换账户、页面后台/关闭；检查 Worker 终止、旧结果丢弃、UI 秘密清除、单页面高内存任务限制。无法证明物理内存擦除时明确写明。
- 使用可识别的虚构秘密/Metadata（测试标记）检查 DevTools/Playwright 网络记录、URL、console、localStorage、sessionStorage、IndexedDB、Cache Storage、错误输出及 SW 消息。正常在线及离线生成均不应发送账户信息/秘密或请求第三方；静态资源加载/正常版本检测需单独区分，不能宣称整个在线 PWA 永不联网。
- 检查 Clipboard 写入是否仅由用户触发；自动清除若不可保证则记录限制。测试无剪贴板权限时的明确失败/手工复制降级。
- 检查依赖锁定、许可证和安全告警；说明 CSP 对同源恶意代码、用户设备已失陷及更新投毒的限制。

**通过条件：** 生产 CSP 下核心生成可用，无非必要网络传输、无应用主动持久化秘密、异常不降级。输出实际响应头、构建记录、测试日志及未覆盖的安全边界；不把扫描无告警等同审计通过。

### V08｜PWA 离线、更新及独立恢复

- 安装/首次预缓存、关闭并冷启动、飞行模式、离线 WASM/Worker、清缓存/卸载重装、资源下载失败；只有完整当前构建可离线运行才标记就绪。
- 模拟 vA→vB 正常更新、两个页面、计算中更新、下载中断和旧页面全关闭，验证不混用资源、不计算中强制刷新。记录浏览器正常自动激活行为，不将其描述为强制用户审批防御。
- 生成完整离线静态包、独立保存 SHA-256 及运行说明；使用可信 localhost 服务在断网环境测试，导入虚构 Profile 并与黄金向量比较。模拟无 Google 登录、无 PWA 缓存的恢复。
- 平台范围：Android Chrome 和 Windows Chrome/Edge 为必测目标；Safari/Firefox 若无真实环境，标为未测试，不影响已明确排除的额外交付。核查存储清理风险及备份说明。

**通过条件：** 必测目标离线生成可靠，独立包可恢复、校验及运行，升级不改变正式协议或冻结域名结果。提交包/清单/运行命令/恢复日志。没有真实设备时按部分完成报告，不伪造验证记录。

### V09｜Legacy 独立恢复验证

- 获取公开原仓库准确 commit、依赖与构建；用户现用的编译产物和设备配置由用户自行备份，Agent 不读取或上传真实 Salt、密码、账户清单。若无法确认现用版本，明确标记未知。
- 从虚构测试输入建立旧版黄金向量，核对原始编译产物与归档版本；复核已提出的 HEX/BaseN、32 bit 运算、域名缩减、配置持久化等风险线索，区分实际证据与推断。
- 验证独立运行时手动输入原实际 domain 的恢复路径；说明原 Cookie 探测在离线环境中的限制。保留配置提取说明与可执行静态包，避免依赖将来重新安装老依赖。

**通过条件：** 实际用户配置的备份和恢复由用户在本地确认；Agent 只验证虚构输入和归档技术。Modern 不增加旧版模块。无实际版本时不能声称历史密码已兼容。

### V10｜其他入口兼容性（按需、非阻塞）

只核实平台官方文档、CSP、WASM、Web Crypto、Worker 与扩展权限的兼容性；如必要，仅做最小加载探针，不开发完整扩展。列明 PWA/Chrome MV3/Firefox/Bookmarklet/localhost 技术可行性、平台差异、证据日期及测试状态。Web Share Target 或域名捕获 Bookmarklet 若未决定实施，保留 DEFERRED；不以未来兼容为理由修改新版核心架构。

## 14. Agent 回传格式与冻结门槛

**立即执行顺序：** 先 V01 + V03，以临时 m/t/p 跑通两库及 Python/其他独立参考实现的向量；随后 V02 真机选参；V04/V05 可并行。最终 m/t/p、流预算和域名规则确定后必须重新生成正式黄金向量。Stage 1 只做最小 PoC，不开发完整 PWA；没有真实 Android 设备时标记 PARTIAL/BLOCKED，不自行冻结。

### 14.1 建议回传格式

每项任务使用以下结构，避免长篇概念复述：

```yaml
task: V02
status: NOT_RUN | PASS | FAIL | PARTIAL | BLOCKED | DEFERRED
environment: # 设备/OS/浏览器/库版本/commit/构建
sources:     # 官方规范、源码位置、版本、链接
commands:    # 可重跑的真实命令
artifacts:   # 原始数据、测试日志、代码、向量等实际路径
findings:    # 已验证事实、失败结果、推论与未知分开
recommendation: # 唯一推荐或明确备选，说明取舍
impact:      # 是否改变协议输出、数据结构、兼容或安全边界
unverified:  # 没有完成的测试、阻塞及下一步所需条件
```

- 必须提供真实可复现的证据；静态核查、模拟、真实浏览器、Android 真机、正式发布验证分别标记。
- 测试失败、不可用设备或无测量权限是有效结果，不能用估算填补。性能不确定时保留 CANDIDATE。
- 不发送真实主密码、账户密码、秘密 Salt 或 KDBX 给 AI/CI；仅使用虚构输入、专用测试数据和本地安全环境。若操作会读取真实用户资料，先停止并要求用户自行核对或提供脱敏结果。
- 不自行修改用户现有账户、部署正式服务或覆盖旧版；PoC 使用独立测试目录与隔离 Origin。
- 不为了使设计看起来完整而增加生产抽象层。若发现实质问题，提出最小更改，注明对输出和恢复的影响。

### 14.2 待拍板/待验证决策清单

| 决策 | 当前候选/基线 | 所需证据 | 最迟决定时点 |
|---|---|---|---|
| KDF m/t/p | A–D 中选一套或有据调整 | V01/V02/V03，真机及安全分析 | 协议冻结前 |
| 单一 WASM 库及精确版本 | OpenPGP.js 优先，hash-wasm 对照 | V01/V02/V03/V07 | 正式实现前；冻结依赖 |
| Counter Mode 字节规范 | §5.3 固定结构，L=1 MiB | V03 规范复核及向量 | 协议冻结前 |
| Unicode/文本限额 | NFC、保留空白；原始码元及 4096/1024 字节候选限额 | V03/V05 | 协议冻结前 |
| 字符集/长度/mask/预算 | §5.4 候选 | V04；真实常见限制和失败率 | 协议冻结前 |
| PSL/域名边界及快照 | tldts、私有后缀、Punycode | V05 | 协议冻结前 |
| 默认 Profile 规则 | 16 位 common72、mask=15；可首次选择完整自定义字符集 | 用户使用偏好、V06 | 首次真实 Profile 初始化前 |
| Profile/例外导入及指纹 | §6 | V06 | 最小 PWA 验收前 |
| CSP/WASM 资源加载与部署 | 独立 Origin、严格响应头 | V07 | 正式发布前 |
| SW 更新、离线包与恢复 | §9 | V08 | 正式发布前 |
| Legacy 恢复 | 独立归档 | V09、用户本地确认 | 真实迁移前 |
| 扩展/Share Target/Bookmarklet | DEFERRED | V10 按需 | 无首版门槛 |

### 14.3 实施阶段

| 阶段 | 交付 | 进入下一阶段的条件 |
|---|---|---|
| 0. Legacy 归档（独立并行） | 实际配置保护、离线旧版及向量 | V09；真实迁移前完成 |
| 1. 最小密码学 PoC | 两库比较、候选协议、参考向量、性能及域名测试 | V01–V05；开放决策有明确依据，不提前使用真实账号 |
| 2. 冻结协议与最小 PWA | 单一协议/库、固定参数和规则、Profile、例外导入、离线功能 | 冻结字节规范、黄金向量、V06；普通 UI 迭代不改变输出 |
| 3. 安全发布及恢复 | 生产构建、严格 CSP、真实平台测试、校验离线包 | V07/V08，通过用户认可的恢复演练；Legacy 迁移另须 V09 |

协议冻结时应留下一个明确的正式 `PROTOCOL.md`（可从本稿 §5/§7 提炼），包含所有决定后的精确值、字符集、字节规则、错误边界、黄金向量、实现版本和域名快照。不要同时保留多套生产候选；如果无法验证核心决策，就停留在草案/PoC 状态。

## 15. Gemini 审阅意见处置记录

### 15.1 首轮（v0.2 已处理）

| 编号 | 处置 | v0.2 变化 |
|---|---|---|
| 1 | 采纳并加强 | 公开 Profile 本地存储、常态直出、空状态防呆、全配置指纹、默认规则锁定 |
| 2 | 部分采纳 | p=1 优先验证；拒绝固定四倍攻击收益推导，保留 p=4 对照 |
| 3 | 采纳并区分字段 | NFC 主密码/手工 ID，自动域名 ASCII/Punycode，不 trim |
| 4 | 修正后采纳 | 单层标准布局 HMAC Counter Mode；不误用 HKDF-Expand API；区分策略非法/耗尽 |
| 5 | 修正后采纳 | 标准 SW 生命周期，不承诺纯手动授权安全边界；离线发行包前置 |
| 6 | 大部分采纳 | OpenPGP.js 第一 PoC 候选，hash-wasm 对照；异构参考验证；维护/审计待证据 |
| 7 | 采纳 | 真实响应头 CSP、Worker/WASM/运行时预编译测试 |
| 8 | 采纳并加强 | 冻结 PSL 规则，明确 URL/IDNA 残余风险；常态可复现性列冻结门槛 |
| 9 | 采纳并纠正 | 明确一次 KDF 多账户验证，过滤概率不等于破解成本 |
| 10 | 采纳 | 各端 Legacy 配置、可执行静态包、特殊域名及向量独立归档 |
| 11 | 采纳 | 删除 accountSalt |
| 12 | 采纳 | 标准 JSON.parse + 白名单/类型校验及回显，明确后值语义 |
| 13 | 裁剪 | 完整 Modern Bookmarklet 排除，轻量捕获首版不做，仅保留可行性评估 |
| 14 | 采纳 | Web Share Target 延后，不假设 SW 拦 POST 永远可靠 |
| 15 | 修正后采纳 | 浏览器存储可能驱逐；不混淆 Safari ITP 与全部主屏幕 PWA |

额外纳入：独立 Modern 主密码建议；错误主密码无法天然识别；例外不污染 Profile；密码轮换后必须登记例外；避免把输出字符空间当系统安全强度。

### 15.2 第二轮（v0.2.1 增量修订）

| 审阅项 | 处置与定稿边界 |
|---|---|
| 默认密码策略 | 采纳问题；16 位 common72/mask=15 为新候选，不假定网站覆盖率，用户初始化前确认 |
| Profile/Exception charset | 统一完整有序字符串，UI 预设仅快捷填充 |
| 移动键盘与手工 Site ID | 禁用自动修正属性、明确模式并显示实际输入，真机验证 |
| Profile 指纹 | 改用 LP 二进制结构，V06 独立向量 |
| IPv6、尾点 | 保留 URL.hostname 方括号；DNS 尾点显式处理，V05 冻结 |
| NFC 前置限长 | 原始码元检查、拒绝非法代理项，再 NFC 与字节长度检查 |
| 执行纪律及凭据成本 | V04 轻量数学/边界测试；明确独立凭据成本；停止扩大架构，直接进入 Stage 1 |

未改动新版独立性、PWA 优先、单层 Counter Mode 候选、单 WASM 库、外部 KeePass 管例外和灾备等总体决策。

## 16. 参考资料与验证边界

以下是核查与 Agent 复核入口，优先使用官方规范/仓库，并在验证报告中记录实际访问日期与版本。库维护、平台细节、响应头、运行性能不得仅凭本文引用直接标为已验证。

- [R1] RFC 9106 — Argon2：<https://www.rfc-editor.org/rfc/rfc9106.html>（参数与参考向量）。
- [R2] NIST SP 800-108 Rev.1 Update 1：<https://csrc.nist.gov/pubs/sp/800/108/r1/upd1/final>（计数器 KDF；验证时核对正式版本及适用条件）。
- [R3] RFC 5869 — HKDF：<https://www.rfc-editor.org/rfc/rfc5869.html>；Web Crypto HKDF 参数：<https://developer.mozilla.org/en-US/docs/Web/API/HkdfParams>；Web Crypto API：<https://developer.mozilla.org/en-US/docs/Web/API/Web_Crypto_API>。
- [R4] NIST SP 800-63B-4：<https://pages.nist.gov/800-63-4/sp800-63b.html>；Unicode NFC：<https://unicode.org/reports/tr15/>。
- [R5] e-cloud/1pass：<https://github.com/e-cloud/1pass>；生成源码：<https://github.com/e-cloud/1pass/blob/master/src/mvo/generate.js>；域名：<https://github.com/e-cloud/1pass/blob/master/src/domainExtractor.js>；BaseN：<https://github.com/e-cloud/1pass/blob/master/src/lib/BaseN.js>、<https://github.com/e-cloud/1pass/blob/master/src/lib/BaseNHelpers.js>。实际 Legacy 验证应锁定 commit，而非长期依赖 master 链接。
- [R6] WASM 候选：<https://github.com/openpgpjs/argon2id>、<https://github.com/Daninet/hash-wasm>；参考：<https://github.com/hynek/argon2-cffi>、<https://github.com/P-H-C/phc-winner-argon2>。
- [R7] PSL：<https://publicsuffix.org/>；tldts：<https://github.com/remusao/tldts>；WHATWG URL：<https://url.spec.whatwg.org/>。
- [R8] CSP：<https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy>；安全上下文：<https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts>；Clipboard：<https://developer.mozilla.org/en-US/docs/Web/API/Clipboard_API>。
- [R9] Chrome 扩展 CSP：<https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy>；activeTab：<https://developer.chrome.com/docs/extensions/develop/concepts/activeTab>；远程代码限制：<https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code>；Firefox 扩展：<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions>。
- [R10] WebKit Full Third-Party Cookie Blocking and More：<https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/>；Storage Policy：<https://webkit.org/blog/14403/updates-to-storage-policy/>。
- [R11] Web Share Target：<https://developer.chrome.com/docs/capabilities/web-apis/web-share-target>；<https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/share_target>。
- [R12] Cloudflare Pages Headers：<https://developers.cloudflare.com/pages/configuration/headers/>。
- [R13] Service Worker 生命周期：<https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers>；skipWaiting：<https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerGlobalScope/skipWaiting>。

本稿已经将架构约束、候选协议与实际验证分离。尚无 Modern 真实构建、黄金向量、Android 性能数据、生产 CSP 实验或独立安全审计；不得将这些未完成事项描述为通过。当前设计基线定稿，可以直接启动 V01–V05 最小验证，不再要求下一轮全面文档审阅。性能、正式密码学协议、默认预设用户确认等未完成事项按 §14.2 和验证门槛处理。

**最终定位：独立轻量 PWA，固定 Profile 常态直出，外部 KeePass 管例外与灾备，Legacy 独立恢复；新版协议先验证再冻结，其他应用形态按需评估。**
