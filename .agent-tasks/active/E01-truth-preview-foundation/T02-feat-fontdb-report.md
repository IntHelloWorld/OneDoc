# E01-T02：使用 `fontdb` 重写 `font_checker.rs` 实现精确/别名/缺失三态字体报告

- **子任务 ID**：`E01-T02`
- **所属主任务**：[E01-truth-preview-foundation](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：无
- **预估体量**：~250 行 Rust + ~120 行前端/IPC 契约与测试

---

## 1. 目标与背景

当前 `src-tauri/src/font_checker.rs` 存在两类失真问题：
1. 只扫文件 stem 与 `reg.exe` 展示名，不解析字体文件内的 OpenType `name` 表（含 `zh-CN` 本地化家族名），导致很多中文字体按族名对不上。
2. 过于宽松的 `font_aliases` 组让 `"仿宋_GB2312"` 只要命中 `simfang.ttf` 就返回 `installed: true`，但 Word 实际按 `fontTable` 的 `altName`/`panose` 替换（可能回退成宋体），导致用户误以为模板字体完备。

---

## 2. 涉及文件与符号

- `src-tauri/Cargo.toml`：引入纯 Rust `fontdb`（`resvg` 生态，底层 `ttf-parser`，只读字体系统与 `name` 表，无 C/C++ 依赖）。
- `src-tauri/src/font_checker.rs`：
  - 移除手写 `scan_font_directory` / `scan_windows_font_registry` (`reg.exe`) 逻辑，改用 `fontdb::Database::load_system_fonts()`。
  - 遍历 `db.faces()` 读取所有 `families`（含本地化语言标签，如中文家族名 `"仿宋_GB2312"`、`"宋体"`、`"方正小标宋简体"`）。
  - 在 `FontCheckResult` 中扩展三态字段（保持向后兼容与 zero-`null` 约束）：
    - `installed: bool`（`exact` 或 `alias` 为 true，或精确语义对齐调用方）
    - `status: "exact" | "alias" | "missing"`
    - `resolved_family: Option<String>`（`#[serde(default, skip_serializing_if = "Option::is_none")]`）
    - `matched_file: Option<String>`（保持现有 skip_serializing_if）
- `src-tauri/tests/fixtures/ipc/` 与相关 G1 测试：补充/更新 `FontCheckResult` 零 `null` 夹具校验。
- `src/lib/tauri/` & 前端字体校验消费点（检查 `checkInstalledFonts` 类型与展示）：将“别名替代”以明确提示区分于“精确匹配”。
- `docs/specs/IPC_AND_SIDECAR_RPC.md`、`docs/architecture/OVERVIEW.md`：同步 `FontCheckResult` DTO 与 `Cargo.toml` crate 基线。

---

## 3. 详细技术规格

1. **三态判定规则**：
   - `exact`：归一化家族名精确命中 `fontdb` 读取到的任意 `face.families`（包含中文本地化 `name` 表）。
   - `alias`：未精确命中，但命中 `font_aliases` 等价替换组中的实际已安装字体（如请求 `"仿宋_GB2312"` 而本机仅装 `"仿宋"` / `simfang`），明确标记为 `alias` 并填入 `resolved_family` 提示用户存在版式微小漂移风险。
   - `missing`：精确与别名均未找到。
2. **去除 `reg.exe` 子进程**：Windows 下 `fontdb` 会枚举系统字体目录与用户字体目录；如测试发现需补充 `%LOCALAPPDATA%\Microsoft\Windows\Fonts`，可显式调用 `db.load_fonts_dir(...)` 补充扫描，绝不 spawn `reg.exe`。
3. **测试升级**：保留 `test_check_installed_fonts_live_system` 的合理断言，新增测试验证 `仿宋_GB2312` 在仅有 `simfang`/`仿宋` 别名时报告 `"alias"` 而非 `"exact"`，且精确字体报告 `"exact"`。

---

## 4. 红线与同步要求

- **零 `null` IPC**：`Option<String>` 必须标注 `#[serde(default, skip_serializing_if = "Option::is_none")]`。
- **Code-to-Doc**：修改 `Cargo.toml`、`font_checker.rs` 及 IPC DTO 必须同步更新 `docs/architecture/OVERVIEW.md` 与 `docs/specs/IPC_AND_SIDECAR_RPC.md`。
- 不引入任何带 C/C++ 编译依赖的 crate。

---

## 5. 验收标准与验证命令

- [x] `fontdb` 精确解析系统安装字体的中文/英文 `name` 表。
- [x] `FontCheckResult` 稳定输出 `"exact" | "alias" | "missing"`，且 G1 零-`null` 测试全绿。
- [x] 前端可区分展示“精确安装 / 别名替代 / 缺失字体”。
- [x] 运行以下命令全绿：
  - `npm run verify`

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：- (landed via `swarm:fontdb-feat`, coordinator `56623ebb`)
- **Claimed At**：`2026-12-05T12:16:00+08:00`
- **Branch / Base SHA / Worktree**：`main` (merged `--ff-only` from `task/e01-t02-feat-fontdb-report`, landed `99ac89b`)
- **Modified / Uncommitted**：-
- **Last Green Command**：`npm run verify` on `99ac89b` (`typecheck`, `test:fe` 25/192, `test:sidecar` 33+smoke, `test:integration` 53, `check:cycles`, `vite build`, `test:rust` 111+17, `check:rust`, `check:docs` all PASS)
- **Blocker**：-
- **Next First Action**：None (`E01-T02` DONE)
- **Decisions**：Added pure-Rust `fontdb = "0.24"` (zero C/C++ deps, ADR-0002 verified); removed `reg.exe` / directory hand-scan; implemented 3-state `exact | alias | missing` `FontCheckResult` (`resolvedFamily?`, `matchedFile?`), `docLinter` `alias-font` info issue, G1 zero-`null` fixture sync, and `OVERVIEW.md`/`IPC_AND_SIDECAR_RPC.md`/`AGENT_TOOLS_AND_LINTER.md` sync.

## 7. 进度日志（追加写）

- `2026-12-05`：任务创建（状态以 `BOARD.md` 为唯一 SSOT）。
- `2026-12-05`：完成 `E01-T02` 并通过 `@verifier` 审查与 `npm run verify`，合入 `main`：`99ac89b [feat] rewrite font_checker with fontdb and 3-state font reporting`。
