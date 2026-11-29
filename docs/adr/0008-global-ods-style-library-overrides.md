# ADR-0008：全局 `.ods` 样式库与文档级 RFC 6901 Overrides 隔离机制

- **Status**: Accepted（2026-11）
- **关联规范**：[STYLE_AND_OOXML.md](../specs/STYLE_AND_OOXML.md)

---

## 背景

在文档排版工作中，用户同时需要两种能力：
1. **跨工作区复用统一模板**：公文（GB/T 9704）、学术论文、标书与企业报告模板应当一次配置、全机通用，并支持 `.ods` 文件在团队间导入导出；
2. **单篇文档局部微调不污染全局**：某篇特定文稿临时修改页眉文字、微调正文字号或关闭某级编号，绝不应反向修改本机全局模板，否则会导致所有其他文档联动走样。

早期版本曾把样式存放在工作区 `.onedoc/styles/` 或前端 `localStorage` 中，既无法跨工作区共享，也难以区分“全局模板升级”与“当前文档个体覆写”。

## 决策

1. **本机全局样式库迁至 `<app_data_dir>/styles/<styleId>.ods`**：
   - 采用 UTF-8 JSON 外壳 `OdStyleFile { format: "onedoc-style", schemaVersion: 1, profile: StyleProfile }`（单文件上限 `5 MiB`），通过 `atomic_write` 原子落盘；
   - 严格校验 `validate_style_id`（1–128 位 ASCII `[A-Za-z0-9_-]`，拒绝路径字符与 Windows 保留名）与 `validate_style_profile`（纸张与四边距正值及版心可用空间不变量）；
   - `parse_ods_file` 显式拒绝 ZIP 魔数（`PK\x03\x04` 等）与 NUL 字节，防止用户误导入 LibreOffice Calc `.ods` 电子表格；导入时若 ID 与 4 套内置预置冲突，自动重命名为 `custom-<id>-<6位hex>` 防遮蔽。
   - 历史 `.onedoc/styles/` 与 `localStorage` 样式仅在 `migrate_legacy_styles` 中执行一次性只读迁移，且按 OD-2 A 彻底删除旧的 `load_workspace_styles` / `save_workspace_style` IPC 命令。
2. **文档内“模板快照 + RFC 6901 Overrides”双层隔离**：
   - `.od` 包同时保存 `style.json`（基准模板快照）与 `overrides.json`（扁平 `Record<JsonPointer, Value>` 覆写表，遵循 RFC 6901 先 `~1`→`/` 再 `~0`→`~` 解码规范，禁止原型链污染键，数组整值替换）；
   - 双端维护一致的已知可选字段指针白名单（`is_known_optional_style_pointer`），避免序列化省略 `None`/`undefined` 可选字段时将合法覆写误判为孤儿路径；
   - `manifest.json.templateHash` 采用双端一致的递归键排序 Canonical JSON + 自研纯 Rust / 纯 TS FIPS 180-4 SHA-256 指纹，用于精准检测本机模板升级与当前文档覆写的冲突指针。

## 权衡与后果

- **优点**：全局模板资产与单文档微调彻底解耦；文档换机打开仍保持原样渲染（依赖 `style.json` 快照）；本机模板升级时能精准提示冲突而非静默覆盖用户微调。
- **代价**：`compute_style_hash`（Canonical JSON 浮点规整与纯实现 SHA-256）及 RFC 6901 白名单属于高敏跨端契约，任何改动必须同步更新 Rust 与 TS 两侧并通过双端黄金指纹测试。
