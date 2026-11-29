## 变更摘要

- **PR 类型（严格二分，仅选其一）**：`[feat]` / `[fix]` / `[perf]` / `[refactor]` / `[docs]` / `[test]` / `[chore]`
- **核心改动说明**：

---

## 提交前核对清单

- [ ] **PR 类型纯洁**：`[refactor]` 未夹带行为/线程模型变更且既有断言与 Golden 夹具零改动；`[fix]`/`[perf]`/`[feat]` 已附带定向自动化测试。
- [ ] **工程铁律遵守**：纯 Rust 零 C/C++ 原生依赖；`DocBlock` / `OneDocToolName` 保持编译期穷举（无 `_ =>` 通配或防御式回退）；无死代码与过渡 shim。
- [ ] **文档同步（Code-to-Doc）**：已对照 [AGENTS.md#code-to-doc-ownership](../AGENTS.md#code-to-doc-ownership) 核查并同步对应唯一真相源（SSOT）文档。
- [ ] **本地 Windows 权威门禁全绿**：已实跑 `npm run verify`（含 `verify:fe`、`test:rust`、`check:rust`、`check:docs`）且 exit 0，工作区无尾随空白与 CRLF 污染（`git diff --check` 通过）。
- [ ] **桌面端核心冒烟（按需）**：涉及 UI / IPC / 样式 / Agent 变更时，已在 `npm run tauri dev` 下完成 [12 步桌面端冒烟清单](../docs/guides/DEVELOPMENT_AND_TESTING.md) 对应项验证。

---

## 本地实测输出摘要

```text
# 粘贴 npm run verify 关键通过摘要（及按需执行的桌面冒烟结果）
```
