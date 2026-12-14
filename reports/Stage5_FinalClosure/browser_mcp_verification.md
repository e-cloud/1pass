# 浏览器 MCP 复验记录（发行包站点）

> 日期：2026-12-14 22:26–22:36（Asia/Shanghai）
> 对象：`release/onepass-0.5.1-mxn8f2di/site/v1/`（静态服务 `http://127.0.0.1:48200/v1/`）
> 浏览器：Chrome/159.0.0.0（Windows NT 10.0; Win64; x64），受控标签页
> 目的：用真实浏览器替代 headless 脚本复核“发行包”而非仅 `dist/`

## 1. 步骤与结果

| # | 操作 | 期望 | 实测 | 结论 |
|---|---|---|---|---|
| 1 | 打开 `/v1/` | 首屏“创建全局配置” | 正常渲染，无诊断钩子 | PASS |
| 2 | 创建全局配置 | 生成随机 Salt，保存 | 指纹显示 `9277-038C-E333` | PASS |
| 3 | 打开“导入例外参数”，粘贴 GV-001 例外 JSON（Salt `AAECAwQFBgcICQoLDA0ODw`） | 进入例外模式，使用参数自带 Salt | 显示“正在使用例外参数：它的 Salt 与当前全局配置不同” | PASS |
| 4 | 输入主密码 `test-only-master-🔒` → 生成 | 16 位、common72、mask=15 | 生成结果（显示后）`YFyzkdYua9m$Z6_p` | PASS（= `golden_vectors.json` GV-001） |
| 5 | 设置页 | 全局配置/默认规则/备份恢复/离线缓存/关于/危险操作均可见 | 全部折叠组渲染正常 | PASS |
| 6 | 缓存明细 + 刷新 | 只列当前构建缓存 | `onepass-v1-mxn8f2di`，缓存 11 项（含主 JS/CSS/no-simd WASM） | PASS |
| 7 | 离开生成页再返回 | 主密码清空、结果清除 | 密码输入 `value.length=0`，`[data-testid="generated-password"]` 为 null | PASS |
| 8 | 刷新页面 | 全局配置保留、主密码为空 | 指纹仍 `9277-038C-E333`，主密码长为 0 | PASS |
| 9 | 生产钩子 | 任意路径都无 `window.__onepassV1Debug` | `typeof = "undefined"`；`?e2e=1` 下仍为 `undefined` | PASS |
| 10 | Service Worker | 已注册并控制页面 | `navigator.serviceWorker.controller === true` | PASS |
| 11 | Meta CSP | 存在且实际生效 | `<meta http-equiv="Content-Security-Policy">` 存在；`eval('1+1')` 被 `EvalError` 拒绝（`wasm-unsafe-eval` 允许 WASM） | PASS |

## 2. 未覆盖项（本轮）

- 真实断网离线：未关闭网络/未用 CDP 离线模拟；离线能力仍以 `test-prod-smoke`、`test-static-prod`、`test-offline-recovery`、`release:verify` 的证据为准。
- 真实剪贴板到 KeePass：仍为 PARTIAL（需人工粘贴）。
- 截图：受控窗口未聚焦，`browser_screenshot` 拒绝抓帧；本记录只用 DOM/控制台结果，不伪造截图。

## 3. 结论

发行包站点在真实 Chrome 中完成“创建配置 → 例外参数 → GV-001 生成 → 设置/缓存 → 秘密清理 → 刷新持久化 → 生产隔离/CSP/SW”链路，结果与自动化断言一致，未发现新缺陷。
