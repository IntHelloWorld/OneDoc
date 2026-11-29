# ADR-0010：安全边界、统一图片白名单策略、范围外已知基线与 OD-5 本地门禁

- **Status**: Accepted（2026-11）
- **关联规范**：[OD_FORMAT_AND_ODXML.md](../specs/OD_FORMAT_AND_ODXML.md) · [IPC_AND_SIDECAR_RPC.md](../specs/IPC_AND_SIDECAR_RPC.md) · [AGENTS.md](../../AGENTS.md)

---

## 背景

OneDoc 是集成了本地文件系统读写、ZIP/OOXML 解包、浏览器 WebView 渲染、外部进程拉起（Node Sidecar / LibreOffice / Edge / Word COM）与 AI Agent 工具调用的桌面应用。随着重构与文档体系化推进，必须清晰划定两类边界：
1. **已实施的硬性安全防线**：哪些攻击面已被解析边界与 IPC 边界主动拦截，任何后续重构均严禁退化；
2. **范围外已知基线（Known Limitations）**：哪些当前架构权衡尚未收紧、属于公开已知局限而非代码意外缺陷，在对外公开发布前需单独立项治理，重构期间严禁顺带臆改导致功能回归；
3. **OD-5 验证与文档治理模式**：明确本项目面向本地 Windows 开发的验证权威路径。

## 决策

### 1. 已实施核心安全防线（不可退化红线）
1. **统一图片 `src` 白名单（[common/image.rs](../../src-tauri/src/common/image.rs)）**：
   - `doc.xml` 解析器、`.od` 写入器、DOCX 编译器与 PDF HTML 导出器共享 `classify_safe_img_src`，仅允许空占位、严格单段 `assets/[A-Za-z0-9._-]+`（历史多段 `assets/...` 经 Zip-Slip 校验后仅读兼容并告警）、base64 栅格 `data:image/(png|jpeg|jpg|gif|webp|bmp);base64,...` 以及不主动抓取的 `http(s)://` 引用；
   - 一律拦截本地磁盘路径、Windows UNC（`\\host\share`）、`file://`、`javascript:`、`vbscript:`、`data:image/svg+xml` 与 `data:image/tiff`。
2. **本地图片导入 UI 独占隔离**：`read_local_image_data_uri` 拒绝 UNC 路径、在提供 `workspace_root` 时强制 `canonicalize` 边界检查、限流 `20 MiB` 并校验栅格魔数，且**严禁暴露为 AI Agent 工具**。
3. **压缩包统一安全守卫（[common/zip_guard.rs](../../src-tauri/src/common/zip_guard.rs)）**：`.od` 与 `.docx` 读入统一拦截 Zip-Slip（绝对路径、反斜杠、驱动器号、NUL、`..`/`.`）与解压炸弹（默认单条 `20 MiB`、总量 `64 MiB`、条目数 `1024`）。
4. **敏感 IPC 与凭据防线**：
   - `delete_workspace_file` 强制 `canonicalize` 确认目标严格位于工作区内；
   - `open_external_url` 仅放行 `http://`/`https://`，Windows 下经环境变量 `$env:ONEDOC_OPEN_URL` 传参杜绝命令注入；
   - `auth.json` 跨进程锁拒绝不安全路径级过期锁自动 `rmdir`（`ELOCKSTALE`）、损坏 JSON 拒覆盖、Windows 创建即设当前用户私有 DACL；`onedoc.customEndpointDraft.v1` 剥离并清洗明文 `apiKey`；
   - 崩溃恢复草稿（[recovery.rs](../../src-tauri/src/recovery.rs)）文件名严格由 SHA-256 派生，彻底消除路径穿越与 Windows 保留名问题。

### 2. 正式登记的范围外已知基线（Known Limitations）
以下三项基线为当前本地桌面开发阶段的明确已知限制，**严禁在常规重构 PR 中未经评审顺带臆改**，将在面向外部终端用户正式分发前单独立项治理：
1. **WebView CSP 配置**：[tauri.conf.json](../../src-tauri/tauri.conf.json) 当前配置 `"security": { "csp": null }`（尚未收紧为显式策略）。
2. **基础文本/二进制读取 IPC 路径边界**：`read_text_file`、`write_text_file` 与 `read_file_base64` 当前接受绝对路径而未施加工作区根目录围栏（仅 `delete_workspace_file` 与 `read_local_image_data_uri` 实施工作区边界校验）。
3. **Sidecar 宿主 Node 运行时依赖**：[pi_sidecar/mod.rs](../../src-tauri/src/pi_sidecar/mod.rs) 运行期依赖宿主环境中的 `node`（或 `ONEDOC_NODE_PATH`），`agent-sidecar/dist/server.js` 及其 Node 运行时尚未打包为独立桌面安装包内嵌二进制。

### 3. OD-5 本地 Windows 验证门禁与旧文档清理策略
- **零云端 CI 文件**：按 OD-5 拍板方向，本仓库**不创建 `.github/workflows/` CI 配置文件**；所有里程碑与 PR 均以本地 Windows 宿主机实跑 `npm run verify`（覆盖前端/Sidecar 类型检查与单测、循环依赖检查、Vite 构建、Rust `cargo test`、`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings` 及 `node scripts/verify-docs.mjs`）叠加本地 `npm run tauri dev` 12 步桌面端核心冒烟作为唯一权威门禁。
- **直删旧文档零存根**：Wave D1 完成历史 ADR 拆分后，Wave D2 已原地重写 `README.zh-CN.md`/`README.md` 并直接删除历史旧文档 `docs/{ARCHITECTURE,DESIGN_DECISIONS,STYLE_AND_OOXML}.md`，不留重定向存根文件。

## 权衡与后果

- **优点**：安全防线与已知局限白纸黑字显式区分，既避免重构期漏守已建防线，也避免开发人员误将尚未立项的 CSP / 路径围栏 / Sidecar 打包混入无关 PR；同时完全契合本地 Windows 工程流。
- **代价**：在正式面向公网终端用户发布安装包前，必须针对上述 3 项 Known Limitations 逐项立项补齐并新增取代本节基线的后续 ADR。
