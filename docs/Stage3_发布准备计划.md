# Stage 3 发布准备计划（设计收敛 / 协议冻结候选 / 发布验收）

> 基线：`docs/OnePass_Modern_Technical_Design_v0.2.1_Final.md`（v0.2.1 Final）、`docs/Stage2_实现总结.md`、Stage 1.1 验证成果（`validation/stage1/`）。
> 原则：不新增功能、不做大规模架构重构、不改变 V0 历史密码算法、不改变 V1 协议语义（除非有明确依据与向量说明）。
> 状态：**已完成**（2026-12-13 启动，2026-12-14 收尾）；未获用户确认前不冻结协议、不推送远程、不覆盖线上部署。

## 1. 任务分解与验收

| ID | 主题 | 主要交付 | 验收 |
| --- | --- | --- | --- |
| T01 | V0 维护版本验收 | 0.5.0 vs 0.5.1 浏览器输出对照；BaseN 8 个既有失败测试处置；`/pwa.html` 重定向保 query/fragment | 对照矩阵全一致；mocha 全绿（除声明 skip）；重定向保留参数 |
| T02 | 历史升级模拟 | 原版根路径 PWA 安装 → SW/缓存/配置 → 切换版本化部署 → 更新与迁移 | 旧根 SW 退役、v0 配置可用、v1/其他应用数据不误删 |
| T03 | 根入口职责收敛 | 版本选择页；移除 Profile/指纹/导入导出/跨版本缓存管理；移除长期根 SW 但保留退役能力 | 根入口无业务依赖；根 SW 不注册；历史根 SW 与 `1pass-*` 缓存可退役 |
| T04 | V1 密码学收敛 | 生产仅 argon2id@1.0.1；SIMD/非 SIMD；删除后端选择；固定 KDF（65536/3/1/32B） | 构建产物无 hash-wasm 生产引用；无自定义 m/t/p；GV 向量输出不变 |
| T05 | Profile/Metadata 收敛 | 单一活动 Profile；沿用配置不可被普通编辑覆盖；Exception 自包含 | 多配置数据不丢失；改配置需显式新建/导入；Exception 不依赖当前 Profile |
| T06 | 错误语义与生命周期 | 错误主密码语义澄清；Worker 终止/秘密清理/迟到消息/结果失效 | 无“主密码校验”机制；失败不产出可用结果；测试覆盖 |
| T07 | 生产与离线验收 | GitHub Pages 等价子路径（BASE/v0、BASE/v1）；无额外响应头；完整离线生成；隐私检查 | 资源/Worker/WASM/Manifest/Scope/缓存路径正确；断网关闭重开可复现 GV-001 |
| T08 | 构建与发行 | v0 独立构建 + 预构建复用；版本化目录；独立离线包 + SHA-256 + 恢复说明 | 不依赖 Node 10 的常规 v1 发布；离线包可校验可恢复 |
| T09 | 文档与总结 | `Stage3_发布准备总结.md`（7 问）；PROTOCOL 冻结候选清单 | 明确修复项、输出是否变化、可冻结项、发布条件、剩余决策 |

## 2. 写入分工（互斥）

- `legacy-v0`：`v0/`、`scripts/legacy/`、`scripts/build-v0.mjs`（预构建复用）、`validation/legacy-vectors/`、`reports/Stage3_验证/_raw/legacy/`、`reports/Stage3_验证/V0_维护验收.md`
- `root-entry`：`site/`、`scripts/build.mjs`、`scripts/serve-dist.mjs`、`scripts/test-root.mjs`、`.github/workflows/ci.yml`、`docs/DEPLOY_STRUCTURE.md`、`reports/Stage3_验证/根入口收敛.md`
- `v1-converge`：`v1/src/`、`v1/vite.config.ts`、`v1/package.json`、`scripts/test-pwa.mjs`、`reports/Stage3_验证/V1_收敛.md`
- Lead：设计文档/PROTOCOL/PROTOCOL 冻结候选、Stage 3 总结、生产离线与发行包、最终集成与全量回归

## 3. 冻结与发布边界

- **协议冻结**：需用户明确授权。本阶段只把 65536/3/1/32B 作为最终候选实现，`PROTOCOL` 文档保持 DRAFT，列出冻结清单与剩余待确认项。
- **V0**：不改历史算法；只做维护性验收与发布准备。
- **V1**：固定 KDF 后输出必须与候选 B 向量一致；任何输出变化需给出依据与向量变更说明。
- **发布**：只生成本地产物与离线包；不推送、不覆盖线上。

## 4. 证据目录

- `reports/Stage3_验证/_raw/{legacy,root,v1,release}/`：原始 JSON/日志/截图（可复现命令写在对应报告）
- `reports/Stage3_验证/{V0_维护验收,根入口收敛,V1_收敛,生产离线验收,发行打包}.md`
- `docs/Stage3_发布准备总结.md`：最终 7 问总结

## 5. 完成情况（2026-12-14）

| ID | 状态 | 关键证据 |
| --- | --- | --- |
| T01 | DONE | 0.5.0 vs 0.5.1 浏览器输出 37/37；mocha 76 passing / 0 failing；`/pwa.html` 重定向 49/49 |
| T02 | DONE | 升级模拟 47/47（自然路径自动退役、配置与其它应用数据保留、二次刷新幂等） |
| T03 | DONE | 根入口 E2E 68/68（含旧 SW 遮蔽 `app.js` 的 6 项升级回归） |
| T04 | DONE | 生产仅 `argon2id@1.0.1`；GV 25/25、候选 B 21/21、指纹 5/5、derive-gate 11/11 |
| T05 | DONE | store v2 单活动配置；例外自包含 9/9；派生字段改动被拒 |
| T06 | DONE | `E2E 61/61` 含取消/迟到结果/配置切换失效/Worker 终止断言 |
| T07 | DONE | 子路径生产/离线 19/19（含断网重开 GV-001、无 COOP/COEP、生产包扫描） |
| T08 | DONE | 发行包 128/128 SHA-256；解包复验与“仅 offline-v1”挂载通过；预构建 v0 清单 |
| T09 | DONE | `docs/Stage3_发布准备总结.md`（§0–§11，含 7 问与待确认决策）、`docs/PROTOCOL_FREEZE_CANDIDATE.md` |
