# Legacy（v0）黄金向量复现记录

本目录证明 **v0（Legacy）0.5.0 的派生算法在 Stage 2 基线修复后仍逐字节一致**。

## 生成方式

`legacy-vectors.cjs` 由 `v0/tools/legacy/rollup.legacy.js` 在 Node 10 下用 Rollup 打包
`v0/tools/legacy/vectors-entry.js` 生成（CommonJS，内联 v0 的 `BaseN`/`generate` 逻辑），随后用
当前 Node 执行并捕获标准输出：

```powershell
node validation/legacy-vectors/legacy-vectors.cjs > validation/legacy-vectors/legacy-golden-vectors.json
```

## 本次记录

| 项 | 值 |
| --- | --- |
| 命令 | 见上（仓库根执行） |
| 退出码 | 0 |
| Node | v24.20.0 |
| 执行时间 | 2026-12-13（Asia/Shanghai） |
| 输出 SHA-256 | `5CBE7B590627B99D804FE2B1CD11499D169F16C02DD93A1FFD67F6299865B577` |
| `legacy-golden-vectors.json` / `.after.json` | 哈希相同；`run-stdout.txt` 为同次运行的原始 stdout |

说明：`.after.json` 是 v0 修复（SW/存储/模板）后重新生成的结果，与修复前基线哈希一致，
证明修复未改变派生算法输出。
