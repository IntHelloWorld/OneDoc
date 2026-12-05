# E06-T01：Porcelain Azure v2 Design Tokens、品牌 SVG 与 `common/` 基础组件焕新

- **子任务 ID**：`E06-T01`
- **所属主任务**：[E06-porcelain-azure-ui](./EPIC.md)
- **PR 类型**：`[feat]`
- **前置依赖**：无
- **预估体量**：~250–380 行 TSX / CSS / 测试

---

## 1. 目标与背景

建立 `OneDoc Porcelain Azure` v2 的底层 CSS Token、纯矢量品牌徽标以及 `src/components/common/` 共享 UI 原语，为后续顶栏、侧栏、画布、AI 面板与两大重型弹窗提供统一、零暗黑按钮、零硬线框的基础设施（本地参考规格：`.stitch/DESIGN.md`）。

---

## 2. 涉及文件与符号

- `src/index.css`：
  - 更新 `:root` 语义 Token：`--surface-canvas: #f2f4f7`、`--surface-shell: #fafbfc`、`--surface-elevated: #ffffff`、`--border-hairline: rgba(15, 23, 42, 0.06)`、`--ink-primary: #0f172a`、`--ink-secondary: #475569`、`--ink-muted: #94a3b8`、`--accent-cobalt: #2563eb`、`--accent-cobalt-top: #3b82f6`、`--accent-sky: #38bdf8`、`--diff-insert-fg: #0e7a5f`、`--diff-insert-bg: #e3f6ef`、`--diff-delete-fg: #c2253a`、`--diff-delete-bg: #fdecee` 等。
  - 新增柔和钴蓝 CTA、纸张多层级弥散阴影、AI 聚焦细边光环（`#2563EB → #38BDF8`）及克制动效类（`150ms` 悬停、`200ms` Lens 弹出、`2.4s` 流式微光且包裹 `@media (prefers-reduced-motion: reduce)`）。
  - 完整保留 `@media print` 与 `.onedoc-print-*` / `.no-print` 契约，不做任何破坏性调整。
- `src/components/common/BrandIcons.tsx`（新建）：
  - `OneDocBrandLogo`：24px 圆角蓝天渐变徽章（`#2563EB → #38BDF8`）内嵌白色几何折叠文档页矢量 SVG。
  - `OneDocAiPrismIcon`：青蓝光环内的四芒光学棱镜（Optical Prism）矢量 SVG 徽标（支持尺寸变体，供顶栏/AI 面板/设置弹窗共用）。
  - 严格零 Store、零业务依赖（`npm run check:cycles` 合规）。
- `src/components/common/FormControls.tsx`、`ColorPickerField.tsx`、`ModalDialog.tsx`、`ToastViewport.tsx`、`ReadOnlyExternalNotice.tsx`：
  - 统一 `8px` 控件圆角、去重边框与清晰焦环；提供共用钴蓝主 CTA 样式常量与精致圆形色板外观；保持 `ModalDialog` 三层栈（`base` / `stacked` / `confirm`）与单栈顶 `Escape` 仲裁完全不变。
- `src/components/common/__tests__/`：
  - 补充或更新针对 `BrandIcons` 与 `common/` 组件渲染/无障碍/`ModalDialog` 栈行为的 Vitest 单测。
- `docs/architecture/FRONTEND_AND_STATE.md`：
  - 在 `common/` 栏位登记新建的 `BrandIcons.tsx`。

---

## 3. 详细技术规格

1. **禁止纯黑按钮与紫蓝旧渐变**：`FormControls.tsx` 及公共按钮样式不得出现 `#0F172A` 实心按钮背景或旧 `#4F46E5 → violet` 渐变；`#0F172A` 仅作文本与图标前景色。
2. **DAG 严格隔离**：`src/components/common/` 禁止导入 `src/store/*`、`src/lib/tauri/*` 或其他 `src/components/<feature>/`。
3. **测试与校验对齐**：若修改按钮类名或 `aria-*`，同步核查现有 `src/components/**/__tests__/` 断言，仅做与新 Token 匹配的必要更新。

---

## 4. 红线与同步要求

- 严禁触碰 `@media print` 规则及 `.onedoc-print-sheet` 类名。
- `src/components/common/BrandIcons.tsx` 新建后须在 `docs/architecture/FRONTEND_AND_STATE.md` 的 `2.2` 模块拓扑表中记录。

---

## 5. 验收标准与验证命令

- [x] `src/index.css` 完整定义 Porcelain Azure v2 Token 与克制动效（含 `prefers-reduced-motion`），打印样式零回归。
- [x] `BrandIcons.tsx` 与 `common/` 组件全部对齐 8px 圆角、钴蓝 CTA、圆形取色板与 `1.5px` 线性图标，且 `npm run check:cycles` 保持 0 环/0 违规。
- [x] 运行 `npm run verify` 全绿（`typecheck`、`test:fe`、`test:sidecar`、`test:integration`、`check:cycles`、`vite build`、`test:rust`、`check:rust`、`check:docs`）。
- [x] 完成 **Tier 1** `npm run tauri dev` WebView2 CDP 抽检（确认字体平滑、品牌图标清晰、弹窗 `Escape` 栈与无 console 错误），验收截图存 `.agent-acceptance/<YYYY-MM-DD>-E06-T01/`。

---

## 6. 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session**：`DONE (ebea5be)`
- **Claimed At**：`2026-12-06T01:14:35+08:00`
- **Branch / Base SHA / Worktree**：`main` (`ebea5be` from `6a5d97d`)
- **Modified / Uncommitted**：无（已合入 `main`）
- **Last Green Command**：`npm run verify`（PASS）+ Tier 1 WebView2 CDP（PASS，证据存 `.agent-acceptance/2026-12-06-E06-T01/`）
- **Blocker**：无
- **Next First Action**：`E06-T01` 已落地 `main`，下游 `E06-T02` 依赖已解除。
- **Decisions**：主 CTA 放弃 `#0F172A` 黑块改用 `#3B82F6 → #2563EB` 电光钴蓝；`BrandIcons.tsx` 置于 `common/` 以实现跨特征零耦合复用。

## 7. 进度日志（追加写）

- `2026-12-06`：任务建档（从 `E06-porcelain-azure-ui` 展开）。
- `2026-12-06`：完成 Porcelain Azure v2 CSS Token、`BrandIcons.tsx` 与 `common/` 原语重构并落地 `main`（`ebea5be [feat] add Porcelain Azure v2 design tokens, brand icons, and common primitives`）。`npm run verify` 全绿（31 Vitest 文件 / 223 测试、33 Sidecar + RPC smoke、53 集成测试、178 模块 `check:cycles` 0 环/0 违规、144 Rust 单元 + 16 契约套件、clippy 0 警告、`check:docs` `INV-1`–`INV-8` 全通）；Tier 1 `npm run tauri dev` WebView2 CDP 实机验收（`1440x900`）全部通过、0 JS/React/IPC 错误，证据存 `.agent-acceptance/2026-12-06-E06-T01/`。
