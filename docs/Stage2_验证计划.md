# Stage 2 验证计划（统一入口与 v0/v1 共存）

> 依据：`docs/OnePass_Modern_Technical_Design_v0.2.1_Final.md`、Stage 1/1.1 验证结论。
> 原则：不冻结密码参数；不把 Legacy(v0) 集成进 Modern(v1)；不预缓存子应用资源；不向 gh-pages 推送。

## 目标

1. 在同一 GitHub Pages 源下同时提供 v1（Modern，Stage 1 基线）与 v0（Legacy 0.5.1），互不代理、互不覆盖。
2. 入口页只负责版本选择与缓存清点，不加载 v0/v1 的业务脚本。
3. 两套 Service Worker 严格按路径作用域隔离：根 `/`、v1 `/v1/`、v0 `/v0/`；升级时不自动删除旧缓存，删除必须显式确认。
4. 统一构建：一次 `npm run build` 产出可部署目录 `dist/`，构建号可追溯（`build-meta.json`）。
5. 以真实浏览器（本机 Chrome/Edge 内核）验证关键路径，保留原始结果 JSON。

## 环境

| 项 | 值 |
| --- | --- |
| OS | Windows 10（PowerShell 7.5） |
| Node（项目） | v24.20.0 |
| Node（v0 构建专用） | v10.24.1（`npx -y node@10.24.1`，gulp 3/babel-register 限制） |
| 浏览器 | 本机 Chrome/Edge（`scripts/lib/browser.mjs` 自动探测，可用 `CHROME_PATH` 指定） |
| 端口 | 入口 48100，v1 E2E 48101，根 E2E 48100（脚本内可改） |

## 任务与状态

| 编号 | 任务 | 状态 | 证据 |
| --- | --- | --- | --- |
| T01 | 现状勘察与基线归档（master@31d6c43、gh-pages 174382c） | 完成 | `validation/baseline-v0-0.5.0/`、`scripts/t01_baseline_archive.py`、`t01_*.json` |
| T02 | v0 移入 `v0/`、构建产物忽略、基线归档 | 完成 | `7513b35` |
| T03 | v0 基线修复（SW 前缀、存储白名单、模板占位符、0.5.1） | 完成（Android 真机 PARTIAL） | `f8dd680`、`9390a34`、`5d8d003` |
| T04 | 根入口壳 + 统一构建 + 版本化目录 | 完成 | `8057a8b`、`scripts/build.mjs`、`dist/` |
| T05 | v1 页内实现（生成/配置/设置） | 完成 | `2b609f7`、`v1/src/` |
| T06 | v1 E2E（黄金向量/例外直出/配置确认/域账号/离线/SW 隔离） | 完成 | `fcede39`、`e2e_v1.json` 27/27 |
| T07 | 根入口数据路径 E2E（导入/导出/损坏/缓存/CSP/旧链接重定向） | 完成 | `5d8d003`、`e2e_root.json` 29/29 |
| T08 | 主路径/边界/离线/隔离 | 完成（桌面）；真机 PARTIAL | T06/T07 证据 |
| T09 | 文档与实现总结 | 完成 | 本文件、`MIGRATION_v0_to_v1.md`、`DEPLOY_STRUCTURE.md`、`Stage2_实现总结.md` |
| T10 | 最终汇报与待确认决策 | 进行中 | `Stage2_实现总结.md` 末节 |
| T11 | 评审决策落实（旧 `/pwa.html` 重定向、缓存名去双前缀、Stage 1 证据收敛） | 完成 | `dist/pwa.html`、E2E 21 项、`build-meta.json` |

## 关键验收（可复现命令）

```powershell
npm ci; npm ci --prefix v1; npm ci --prefix v0   # 首次
npm run build             # v1 → v0 → 根入口，产出 dist/
npm run test:pwa          # v1 生成 GV-001、离线、SW 隔离、v0 加载
npm run test:root         # 入口隔离、持久化、导入导出、损坏存储、缓存保留/清理、v0 安装页
npm run serve             # 本地起 dist（默认 48100）
```

通过标准：

- `test:pwa` 27/27 PASS；`test:root` 29/29 PASS；原始 JSON 落在 `reports/Stage2_验证/_raw/`。
- GV-001 在真实浏览器中生成 `YFyzkdYua9m$Z6_p`，attempts=1。
- 入口页不请求 `/v0/`、`/v1/` 的脚本/样式（图标除外）。
- 根、v1、v0 三套 SW 的 scope 分别为 `/`、`/v1/`、`/v0/`；旧缓存默认保留，显式清理只删指定命名空间。

## 约束

- 本文档中的 KDF/密码参数仍为候选值，未冻结。
- 不把 v0 代码搬进 v1；v1 不读取 v0 存储；v0 无法也不需要读取 v1 配置。
- 不提前开发完整 PWA（不加入推送、同步、通知、安装引导等）。
- 真机（Android/iOS）与 gh-pages 实际部署不在本阶段自动执行，相关结论标记 PARTIAL。
