# v0（Legacy）到 v1（Modern）迁移说明

> 结论先行：**v0 配置无法自动迁移到 v1，也不需要迁移**。两套协议在输入、KDF 与输出上完全不同；
> 用户需要按 v0 记录过的站点/账号/修订号，在 v1 中手工重建配置，才能得到 v1 的密码。
> 手工重建后，v1 生成的密码与 v0 生成的密码**不相同**，旧站点密码需要用 v1 重新设置。

## 1. 两套协议对比

| 维度 | v0（0.5.2，冻结基线） | v1（Modern 1.0.0） |
| --- | --- | --- |
| 派生输入 | `domain`、`username`、`salt`（全局） | `siteId`、`accountId`、`revision`、`profileSalt`（每个 Profile 16 字节）、`length`、`charset`、`requiredMask`、KDF 参数 |
| KDF | SHA3-512 迭代 `itCount` 次，再对 `hex(hash)` 文本做 SHA3-512 HMAC | Argon2id v=19，m=65536 KiB、t=3、p=1、tag=32；password 为主密码 UTF-8（NFC），secret/AD 为空；`context` 只进入 HMAC-SHA256 计数器流的 Label/Context |
| 编码 | BaseN 自定义字母表 + 截断，可能丢弃信息 | 每类字符集池内流式抽样（无偏、可复现），带字符类必需掩码 |
| 主密码处理 | 仅内存；不落盘 | 仅内存；不写 localStorage / IndexedDB / 导出 |
| 站点记录 | 无（每次手动输入域名/用户名） | `onepass.v1.store`（schema v3） |
| 导出 | 无 | `onepass.v1.global` / 例外参数 JSON（仅配置与恢复材料，无主密码） |
| 密码可复现范围 | 同 domain/username/salt/itCount/charset/length | 同 Profile 参数 + revision + 主密码 |

## 2. 迁移路径（人工）

1. 在 v0 安装页确认当时的参数：长度、字符集、迭代次数、salt（安装页可导出查询串，`mobile.html?...` 与 `pwa.html?...` 均带参数）。
2. 在 v1「配置」页新建 Profile：`Site ID` 填 v0 记录的域名（如 `github.com`）；`账号` 填 v0 当时用的用户名（v0 的 username 即 v1 的 accountId）；`修订号` 从 0 开始；长度/字符集按需选择。
3. v1 会为每个 Profile 生成独立 16 字节 salt 与指纹（`XXXX-XXXX-XXXX`），与 v0 的全局 salt 无关。
4. 迁移后到目标站点执行“改密码”流程，用 v1 新密码替换旧密码。
5. 不迁移旧导出（v0 没有导出）；v0 的 localStorage（`onepass.*`）不会影响 v1，两套存储键互不相交。

> 注意：v0 的 `username` 参与派生，空字符串是合法值；v1 的 `accountId=""` 表示默认账号，语义与 v0 的空 username 接近但**派生算法不同**，不能互换密码。

## 3. v0 基线修复清单（0.5.1 / 0.5.2，相对 master@31d6c43）

| 文件 | 修复 | 原因 |
| --- | --- | --- |
| `v0/src/pwa/sw.js` | 缓存前缀 `onepass-v0`，图片缓存 `onepass-v0-image`；`register('./sw.js')` 由部署位置决定 scope（本期为 `/v0/`） | 原前缀 `1pass` 会与未来命名空间冲突；需与根 `/`、v1 `/v1/` 显式隔离 |
| `v0/src/pwa/storage.js` | `clearCache()` 从 `localStorage.clear()` 改为白名单删除（onepass.salt/itCount/passOutLen/charset/user-confirm） | 原实现会清空同源下其它应用的 localStorage，破坏根入口与 v1 |
| `v0/src/pwa/sw.js` + 页面 | 保持 `/v0/` 作用域；实测注册脚本为 `/v0/sw.js` | 与根 `/`、v1 `/v1/` 隔离 |
| `v0/gulpfile.babel.js` | `mobile:pwa:index` 增加模板替换（`$VERSION$`/`$PASS_OUT_RANGE$`/`$IT_COUNT$`/`$SALT$`） | 构建出的 `pwa.html` 原本把这些占位符原样写进表单，PWA 页初始值非法 |
| `v0/src/install/install.js` | 书签面板模板同样替换上述占位符并转义 salt | 安装页书签面板此前显示 `$VERSION$` 等字面量，长度选项缺失 |
| `v0/package.json` | 版本 `0.5.0` → `0.5.1` | 与页面显示、缓存前缀一致，便于识别部署版本 |
| `v0/src/mvo/view.js` | `initMobile` 在 `preRender` 后显式按 `state` 回填 `passOutLen` 与 `itCount`（`0.5.2` 修复） | 0.5.1 构建已预渲染这两个字段，新 `/v0/` 原先忽略 localStorage 中的历史配置，会生成不同密码 |

`0.5.2` 只包含上述 `view.js` 修复、版本号/锁文件对齐与校验脚本同步，不改变协议、密码算法、存储键或 v1；对应 Legacy 版本标签为 `v0.5.2`（带 `v` 前缀，不是正式 Pages 部署标签）。

未修复（有意）：v0 自带 mocha 测试 66 pass / 8 fail，失败集中在 `BaseN.spec.js` 的长字符串用例；
`v0/src/lib/BaseN.js` 与 master@31d6c43 的 blob 一致（`e4893fb…`），属于既有缺陷，v0 算法保持原样；
`v0/test/BaseN.spec.js` 为锁定这些既有失败输出已相对基线修改（当前 blob `a376ee5…`，基线 `a38dade…`，差异为 54 insertions / 12 deletions）。
原始日志归档于 git 历史提交 `e86e213`：`git show e86e213:reports/Stage2_验证/_raw/v0_mocha.log`。

## 4. 隔离保证

- 存储键：v0 仅读写 `onepass.salt`、`onepass.itCount`、`onepass.passOutLen`、`onepass.charset`、`onepass.user-confirm`；v1 使用 `onepass.v1.store` 与 `onepass.v1.store.backup.*` 备份键；根入口不写业务键。
- Service Worker：根 `/` 不注册 SW；v1 `/v1/`（`onepass-v1-<v1BuildId>`）、v0 `/v0/`（`onepass-v0-*`）。
- 入口页不加载 v0/v1 的业务脚本；E2E 断言 `/v1/` 与 `/v0/` 目录不互相请求资源。
- 升级：v0/v1 两套 SW 的 `activate` 都不自动删除旧缓存；清理由用户显式确认（v1 设置页）。

## 5. 验证命令与证据

```powershell
$env:VITE_E2E = "1"
npm --prefix v1 run build -- --outDir dist-e2e
node scripts/test-pwa.mjs --dist v1/dist-e2e    # V1 E2E 104 项（含迁移/隔离相关断言）
npm run test:root                               # 根 E2E 70 项
Remove-Item Env:VITE_E2E
```

- `git show e86e213:reports/Stage2_验证/_raw/e2e_v1.json`：GV-001 密码、SW scope、缓存命名空间、离线外壳。
- `git show e86e213:reports/Stage2_验证/_raw/e2e_root.json`：导入/导出、损坏存储不覆盖、旧缓存保留/清理、v0 安装页与书签面板占位符。
- `git show e86e213:reports/Stage2_验证/_raw/v0_mocha.log`：v0 既有 8 个失败（BaseN 长字符串）。

上述证据路径已归档于历史提交 `e86e213`，`reports/` 不再纳入版本库（本地测试可能重新生成该 gitignored 目录）；当前发行级验证矩阵见 [`docs/RELEASE.md`](RELEASE.md)。

## 6. 未覆盖（PARTIAL）

- v0 真机（Android/iOS）安装与生成未验证；桌面浏览器加载、SW 注册与版本隔离已验证。
- v0 生成密码的浏览器端比对已用合成配置覆盖历史 `gh-pages` 到新 `/v0/` 的配置恢复与密码一致性（`scripts/test-root.mjs` 与定向检查）；未覆盖真实用户配置、真机 Android/iOS。
- gh-pages 实际发布未执行（可生成 `dist/`，但本轮未推送远端）；线上验收待推送后回填，见 [`docs/RELEASE.md`](RELEASE.md)。
