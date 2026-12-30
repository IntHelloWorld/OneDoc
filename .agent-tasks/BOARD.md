# OneDoc 核心任务主看板

> 协议与状态机说明见 [README.md](./README.md)；本文件严格只保留下方**唯一一张总表**作为全仓唯一状态 SSOT。

| ID | 任务名称与摘要 | 类型 | 状态 | 依赖 | 认领 / 分支 | 详情 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `E17` | **OneDoc Next · Pi Agent** · `多轮读写文档，审阅后一次应用` | Epic | `TODO` | `E16` | - | [EPIC.md](./active/E17-onedoc-next-pi-agent/EPIC.md) |
| `E17-T01` | `Pi Agent 接入第三方模型，实测多轮工具调用` | `[spike]` | `DONE` | `E16` | `Go · Pi 1.6.0 · 2 live cases` | [T01](./active/E17-onedoc-next-pi-agent/T01-spike-pi-provider.md) |
| `E17-T02` | `迁移 Pi Sidecar、进程管理与模型连接` | `[feat]` | `DONE` | `E17-T01` | `4c775b6 [feat] Connect OneDoc Next to an isolated Pi sidecar` | [T02](./active/E17-onedoc-next-pi-agent/T02-feat-pi-sidecar.md) |
| `E17-T03` | `Agent 对话、授权范围、大纲、阅读与搜索` | `[feat]` | `DONE` | `E17-T02` | `cab82a2 [feat] Let Pi inspect an authorized OneDoc Next draft` | [T03](./active/E17-onedoc-next-pi-agent/T03-feat-scoped-reads.md) |
| `E17-T04` | `生成正文和表格、精确改写、统一审阅与撤销` | `[feat]` | `DONE` | `E17-T03` | `a73fbb9 [feat] Review Pi insertions and text edits in one writer transaction` | [T04](./active/E17-onedoc-next-pi-agent/T04-feat-reviewed-writing.md) |
| `E17-T05` | `修改单元格、增删行列及删除正文块` | `[feat]` | `DONE` | `E17-T04` | `8285dce [feat] Review Pi table edits and scoped block deletions in OneDoc Next` | [T05](./active/E17-onedoc-next-pi-agent/T05-feat-table-and-delete.md) |
| `E17-T06` | `第三方模型实测、整体验收与 Word 交付回归` | `[test]` | `TODO` | `E17-T05` | - | [T06](./active/E17-onedoc-next-pi-agent/T06-test-agent-delivery.md) |
