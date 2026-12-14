OnePass
=========

Introduction
------------

*OnePass* is a bookmarklet to create passwords easily and securely.
With the aid of it, a user can log on different websites with different passwords, while keeping only one master password in mind.

> DECLARATION: OnePass is heavily inspired by [1pass4all](https://github.com/hzheng/1pass4all). Even this README.

The best part is that one compromised password will hardly impact other ones.

Please refer to the [this article](http://en.zhenghui.org/2012/02/21/one-pass-for-all-intro/) for more details.

> 注：以下 Introduction/Usage 描述的是 **v0（Legacy，0.5.1）** 的旧行为；Stage 2 起本仓库为
> “根入口 + v1（Modern）+ v0（冻结）” 三代同源部署，v0 源码已移至 `v0/`。旧安装页链接
> （`/dist/install.html`、`/pwa.html`）在统一布局下已迁移为 `/v0/`（安装入口）与 `/v0/pwa.html`。

## 当前仓库结构（Stage 5）

```text
v1/                       # v1（Modern）源码：Vue 3 + TypeScript + Vite，Argon2id worker
site/                     # 统一入口页源码（版本选择、缓存清理、构建信息）
v0/                       # v0（Legacy）冻结基线，0.5.1
scripts/                  # build.mjs / build-v0.mjs / serve-dist.mjs / test-pwa.mjs / test-root.mjs
scripts/release/          # package.mjs / archive.mjs / verify-package.mjs（发行包与校验）
docs/                     # 设计基线、迁移说明（MIGRATION_v0_to_v1.md）、部署结构（DEPLOY_STRUCTURE.md）、Stage 4 / 4.1 总结
reports/Stage2_验证/_raw/ # E2E 与构建原始证据（JSON/日志）
reports/Stage3_验证/_raw/ # v0 维护 / 根入口 / v1 收敛 / 生产离线 / 发行包原始证据
reports/Stage4_验证/      # 产品与 UI 改造的 E2E 原始数据与截图
reports/Stage4.1_验证/    # 界面重做后的 10 张截图、改造前对照、可访问性原始数据
reports/Stage4.2_验证/    # 发布前质量：E2E/静态生产/更新/剪贴板原始数据与生产截图
reports/Stage5_验证/      # 发布前质量修复：生产冒烟原始数据与生产截图（screens-prod/）
release/                  # 本地发行包（site / offline-v1 / offline-v0 / prebuilt-v0 / SHA256SUMS）
```

构建与验证：

```powershell
npm ci; npm ci --prefix v1; npm ci --prefix v0
npm run build       # v1 → v0 → 根入口，产物在 dist/
npm run serve       # http://127.0.0.1:48100
npm run test:pwa    # v1 E2E 104 项（全部硬断言 PASS；需 VITE_E2E=1 构建；默认读 dist/，v1-only 用 --dist v1/dist）
npm run test:root   # 根入口 E2E 68 项
npm --prefix v1 run test:unit   # v1 单元：25 + 11 + 9 + 18 = 63（mocha + node:test）
npm run verify:production   # 子路径生产/离线验收（19 项）
npm run test:static:prod    # 无特殊响应头静态托管（子路径，15 项，含 CSP 负向）
npm run test:pwa:update     # 两个生产构建间 SW 更新接管（13 项）
npm run test:clipboard      # 真实系统剪贴板（6 项，headless + CDP 授权）
npm run test:prod-smoke     # 生产构建冒烟（11 项：无钩子/CSP/Worker/确定性/无三方请求）
npm run test:prod-screens   # 生产构建关键页面截图与 GV 复核（6 项）
npm run screenshot:prod     # 生产构建截图与体积事实
npm run release:package     # 生成 release/onepass-<版本>-<构建号>/
npm run release:verify      # 解包复验（SHA-256 134 项 + 站点复验）
npm run test:offline-recovery  # 离线包无配置 + 例外元数据恢复（5 项）
npm run test:expiry         # 真实 120s 到期与边界（10 项）
```

CI 门禁（GitHub Actions，见 `.github/workflows/ci.yml`）：

| Job | 内容 |
| --- | --- |
| `static` | v1 类型检查；`npm run ci:integrity`（文档/依赖锁定/WASM/向量哈希/敏感串）；三处 `npm audit --omit=dev` |
| `vectors` | Stage 1 双实现黄金向量 660 项、域名规则 55 例、Python KAT 与边界向量 |
| `build` | v1 + v0 + 根入口全量构建；`npm run ci:dist` 校验产物结构与 `build-meta` 尺寸 |
| `e2e` | 用 `VITE_E2E=1` 构建测试产物，真实 Chrome 内核运行 `test:pwa`（104 项，全部硬断言 PASS）与 `test:root`（68 项） |

本地等价命令与固定哈希清单见 [`docs/CI.md`](docs/CI.md)。

Stage 3 发布准备（v0 维护验收 / 根入口收敛 / v1 收敛 / 生产离线 / 发行包）见
[`docs/Stage3_发布准备总结.md`](docs/Stage3_发布准备总结.md) 与
[`docs/PROTOCOL_FREEZE_CANDIDATE.md`](docs/PROTOCOL_FREEZE_CANDIDATE.md)。

Stage 4 产品与 UI 改造（功能裁剪 / 普通用户流程 / 字符集与必含统一 / Revision / 旧数据保护）见
[`docs/Stage4_产品与UI改造总结.md`](docs/Stage4_产品与UI改造总结.md)。

Stage 4.1 界面重做（浅色单卡片 / Tailwind v4 / 齿轮设置页 / 工程术语清理 / 可访问性与响应式复验）见
[`docs/Stage4.1_UI优化总结.md`](docs/Stage4.1_UI优化总结.md)；
改造前后截图与原始检查数据在 `reports/Stage4.1_验证/`。
Stage 4 改造前的问题清单仍保留在
[`docs/Stage4_UI现状与外部审阅.md`](docs/Stage4_UI现状与外部审阅.md) 作对照。

Stage 4.2 发布前质量（配置生命周期/备份恢复/缓存误删/生产 TDZ/静态托管/更新/剪贴板/生产截图）见
[`docs/Stage4.2_发布前质量总结.md`](docs/Stage4.2_发布前质量总结.md)；
原始数据在 `reports/Stage4.2_验证/`。本阶段仍**不冻结协议**，不解决 Android 真机与 gh-pages 真实部署。

Stage 5 发布前质量修复（配置锁定/例外运行化/生命周期清密/Revision 上限/存储边界/恢复校验/真实剪贴板/生产隔离）见
[`docs/Stage5_发布前质量修复总结.md`](docs/Stage5_发布前质量修复总结.md)。

Stage 5 最终纠偏与发行准备（S5-01…S5-18：恢复新简报/事务与跨页保护/参数契约/秘密生命周期/meta CSP/安全模型/
PWA 回归/UI 与可访问性/剪贴板/生产向量/冻结候选/构建隔离/唯一发行候选）见
[`docs/Stage5_最终纠偏与发行准备总结.md`](docs/Stage5_最终纠偏与发行准备总结.md)；
安全边界见 [`docs/SECURITY_MODEL_V1.md`](docs/SECURITY_MODEL_V1.md)。
Stage 5 Final Closure（FCL-01…FCL-10、发行门禁与离线恢复包）见
[`docs/Stage5_FinalClosure_总结.md`](docs/Stage5_FinalClosure_总结.md)。
冻结前候选 `release/onepass-0.5.1-mxn8f2di` 仅作历史审计；正式冻结与发行动作见下节。
**正式发行候选**：`release/onepass-0.5.1-mxnfby3e/`（Build ID `mxnfby3e`，134 条校验和，已集成用户提供的 V1 logo/favicon），
门禁 13/13；完整总结见 [`OnePass_V1_正式冻结与发行总结.md`](OnePass_V1_正式冻结与发行总结.md)。

安全提示：v1 主密码不落盘、导出不包含主密码。

**发布状态（2026-12-14）**：OnePass Modern V1 协议正式 **FROZEN**，规范见
[`docs/PROTOCOL.md`](docs/PROTOCOL.md)；v1 软件版本 `1.0.0`。Argon2id 固定为
m=65536 KiB / t=3 / p=1 / 32 B，密码流为 HMAC-SHA256 Counter Mode，域名规则 `modern-domain-v1`。
指纹协议标识已统一为 `onepass-modern-v1`（PF-001 = `F5C5-70C8-9E20`），25 条密码黄金向量保持不变。
Android/iOS 真机性能矩阵、真实读屏认证与跨应用剪贴板自动化仍为 UNVERIFIED/PARTIAL（不阻塞协议冻结）。
发行候选：Build ID `mxnfby3e`；ZIP SHA-256 `57d8aac226780800366826b640de6e950cad63a44d47dbdd70100e55a95cae10`。
线上入口：`https://e-cloud.github.io/1pass/`（发布与验收结果见
[`OnePass_V1_正式冻结与发行总结.md`](OnePass_V1_正式冻结与发行总结.md) §E.2）。

Difference with 1pass4all
------------

In 1pass4all, the encryption code is not considerate enough.

* It uses sha-256/sha-224 for hashing.
* The BaseX encoding algorithms except base64 drop their outputs to fit with their given charset, which are commented as *lossy* in [1pass4all/hasher.js](https://github.com/hzheng/1pass4all/blob/master/src/hasher.js).
* And its iteration logic in [1pass4all/passCreator.js](https://github.com/hzheng/1pass4all/blob/master/src/passCreator.js) is not well designed, which is widespread criticized by the community in other context.
* Also, the bookmarklet also includes some unnecessary interaction logic and a big **TLD_LIST**, which makes it size too big(~50kb).
* It provides auto-login functionality.


**Instead**,

* OnePass uses a universal algorithm **BaseN** which is created by @KvanTTT in [BaseNcoding](https://github.com/KvanTTT/BaseNcoding) to perform hash result encoding with arbitrary charset.

* It uses [sha3-512](https://en.wikipedia.org/wiki/SHA-3) (source from [jsSHA](https://github.com/Caligatio/jsSHA)) for hashing.

* It uses a simple MVO pattern to implement the interaction logic.

* It uses HTML5 forms feature to simplify the validation logic.

* It uses bootstrap4 for better look of the installation page.

* It does not provide auto-login functionality.

* bookmarklet size is about 18.5kb


Installation
------------

* Approach 1:

  simply check out the [**installation page**](https://e-cloud.github.io/1pass/dist/install.html)


* Approach 2:

  1. make sure you install node.js and npm/yarn.

  2. install dependencies via npm or yarn.

  3. After `gulp/npm run build`, open the install.html under `/dist` directory, then follow the instructions there.

Usage
-----

One click on the OnePass bookmarklet will prompt out a panel to for generating the password. You should enter the master password and click on the generate button. Then select(auto-selected) and copy the generated password to the form field you need to filled in.

If the user would like the username to be taken into account,
he can enter the username.

More generally, the password syntax is(bracketed terms are optional):

```text
[user ]master_password[ pass_len][ @domain][ *hash_iteration][ +salt]
```

where `master_password`'s length is at least 6,
generated password's length `pass_len` is less than 100,
`hash_iteration` indicates the hash iteration times(0-9999),
`salt` is a [cryptographic salt](http://en.wikipedia.org/wiki/Salt_(cryptography)).


*NOTE:*

* User name and domain are all case-insensitive.
* The domain of the site may be imperfectly extracted(for some cross domain website).

Troubleshooting
---------------

* website complains that the generated password has illegal characters

  Some websites disallow special characters in password. If that is the case, you may try another charset and mark it down somewhere else to check when someday you forget the chosen charset.

* website complains that the generated password is too long

  Currently you may manually truncate the result password.

TODO
--------

* [ ] find a better way the handle bitwise operation on large integer, to remove the BigInteger library and then reduce the code size.

* [ ] figure out a better way to handle incompatible charset for some website.


Feedback
--------

This software has been tested(but not fully) in latest browsers including
Firefox, Chrome, IE, Safari and Opera, and you're welcome to report any bug
or suggestion to [here](https://github.com/e-cloud/1pass/issues).


License
-------

Copyright 2017 e-cloud

Released under the [MIT License](http://www.opensource.org/licenses/mit-license.php).
