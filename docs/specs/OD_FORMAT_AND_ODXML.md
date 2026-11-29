# OneDoc `.od` 容器与 ODXML 规范

> 本文档是 OneDoc 语义文档容器格式（`.od`）与受限 XHTML 语义正文（`doc.xml` / ODXML）的**唯一真相源（SSOT）**，核验基线为 [models/document.rs](../../src-tauri/src/models/document.rs)、[od_format/mod.rs](../../src-tauri/src/od_format/mod.rs)、[document.ts](../../src/types/document.ts)、[odxml/index.ts](../../src/lib/odxml/index.ts) 与 [imagePolicy.ts](../../src/lib/imagePolicy.ts)。样式契约与 OOXML 编译规则请见 [STYLE_AND_OOXML.md](./STYLE_AND_OOXML.md)。

---

## 1. `.od` ZIP 容器结构、确定性封装与安全限额

### 1.1 格式版本与 ZIP 条目布局

`.od` 是标准 ZIP 压缩包（`OD_FORMAT = "onedoc-document"`，`OD_SCHEMA_VERSION = 1`）。Rust writer（`od_format::write_od_file_with_options`）使用 `BTreeMap` 按路径**严格字典序**写入全部条目，并统一使用固定时间戳 **`2026-01-01T00:00:00`**（`DateTime::from_date_and_time(2026, 1, 1, 0, 0, 0)`），保证相同文档内容重复落盘字节确定：

| ZIP 条目路径（按字典序） | 必需性 | 压缩方式 | 内容格式与职责 |
| :--- | :---: | :---: | :--- |
| `assets/<sha256_16>.<ext>` | 按需 | `Deflated` | 文档内嵌光栅图片二进制；以内容 SHA-256 前 16 位小写十六进制命名去重 |
| `doc.xml` | **必需** | `Stored` | UTF-8 受限 XHTML 语义正文（ODXML），磁盘默认无运行时 `id` |
| `manifest.json` | **必需** | `Stored` | 缩进 JSON + 尾换行，`OdManifest` 元数据与模板指纹 |
| `overrides.json` | 读可选 / 写必出 | `Stored` | 缩进 JSON + 尾换行，文档级扁平 RFC 6901 样式覆写映射（空则为 `{}`） |
| `style.json` | **必需** | `Stored` | 缩进 JSON + 尾换行，文档绑定模板的完整 `StyleProfile` 快照 |

### 1.2 容器元数据与 IPC 载荷契约

- **`OdManifest`**（`manifest.json`）：`format` (`"onedoc-document"`), `schemaVersion` (`1`), `docId`, `title`, `templateId`, `templateName`, `templateHash`（64 位小写 hex，由 `compute_style_hash` 计算）, `updatedAt`（ISO-8601 UTC）。
- **`OdPackagePayload`**（`read_od_file` 返回）：`path`, `manifest`, `document`, `docXml`, `templateSnapshot`, `docOverrides`, `assets`（`Record<string, dataUri>`）, `warnings`, `error?`。若 `doc.xml` 语法损坏，`read_od_file` 不丢弃文件，而是返回 `document.blocks = []`、`error = Some(err)` 与原始 `docXml`，供前端切入 XML 源码模式修复。
- **`OdSaveResult`**（`write_od_file` / `create_od_file` 返回）：`path`, `manifest`, `docXml`, `document`, `assets`, `assetsWritten`, `assetsRemoved`, `warnings`。

### 1.3 安全限额与 Zip-Slip / Zip-Bomb 防护（读写双侧强制）

`od_format/` 在**读取**（`read_archive_entries_safely`）与**写入前**（`validate_zip_entries_for_write`）执行完全一致的硬上限：

| 防护项 | 常量 / 函数 | 强制上限 / 规则 |
| :--- | :--- | :--- |
| **单条未压缩字节上限** | `MAX_ENTRY_UNCOMPRESSED_BYTES` | **≤ 20 MiB**（`20 * 1024 * 1024` 字节）；读侧先校验 ZIP 头声明大小，再以 `.take(MAX + 1)` 流式限流读取校验真实解压字节，防御伪造头 Zip-Bomb |
| **归档总未压缩字节上限** | `MAX_TOTAL_UNCOMPRESSED_BYTES` | **≤ 64 MiB**（`64 * 1024 * 1024` 字节）；覆盖文本条目与全部 `assets/*` 累计解压大小 |
| **压缩包最大条目数** | `MAX_ZIP_ENTRIES` | **≤ 1024** 条目 |
| **Zip-Slip 路径校验** | `validate_zip_entry_path` | 拒绝空路径、前导 `/` 或 `\`、任意 `\` 或 `\0`、任意 `:`（驱动器号/ADS）、空段或 `.`/`..` 段，并校核 `entry.enclosed_name().is_some()` |

### 1.4 原子落盘、排他新建与资产回收（GC）

1. **覆写保存（`write_od_file`）**：在目标父目录写入独占 UUID 临时文件 `.{name}.{uuid}.tmp` → `sync_all()` → `fs::rename` 原子替换；校验样式告警仅记入 `warnings`，不阻断正文落盘。
2. **排他新建（`create_od_file`，`create_new: true`）**：先在父目录创建 UUID 临时文件并 `sync_all()`，随后通过 `fs::hard_link` 原子不覆盖发布并删去临时链接；目标已存在返回 `[ALREADY_EXISTS]`；**仅**在文件系统显式返回不支持硬链接（如 FAT32/exFAT 的 `Unsupported` / Windows `1|50` / Unix `EXDEV|ENOSYS|EOPNOTSUPP`）时回退 `OpenOptions::create_new(true)`，且回退写失败后**严禁**按路径盲删 `target`。
3. **资产收编、引用保护与 GC**：
   - 合法光栅 `data:image/*;base64,...` 保存时解码并写入 `assets/{sha256_hex[..16]}.{ext}` 去重，同时将 `DocBlock::Image.src` 改写为对应 `assets/*` 键；
   - 未被任何 `Image` 块引用的旧 `assets/*` 在保存时自动回收（计入 `assetsRemoved`）；
   - 若 `doc.xml` 引用了某个 `assets/*`，但在目标 `.od`、`source_od_path` 与 `fallback_assets` 中均找不到对应字节，**保存立即失败报错**，严禁写出资产残缺的 `.od` 文件。

---

## 2. 全部 13 种 `DocBlock` 契约与 ODXML 映射

`DocBlock` 是前端画布、ODXML 编解码器、Agent 工具与 Rust 编译/导出内核共享的唯一块级语义模型（Rust 侧标注 `#[serde(tag = "type", rename_all = "snake_case")]`，字段兼容 `camelCase` 与 `snake_case` alias；TS 侧以字面量 `type` 判别联合体定义）。

<!-- AUTO-GEN:DOCBLOCK-INDEX:START -->
> **自动校验索引（13 种变体，按字母序）**：`code_block` · `divider` · `heading` · `image` · `list` · `page_break` · `paragraph` · `quote` · `section_break` · `subtitle` · `table` · `title` · `toc`
<!-- AUTO-GEN:DOCBLOCK-INDEX:END -->

<!-- VERIFY:DOCBLOCK-VARIANTS:START -->
| `type` (snake_case) | Rust 枚举变体 | ODXML 元素与允许属性 | 自动 ID 前缀 | AST 字段契约与序列化语义 |
| :--- | :--- | :--- | :---: | :--- |
| `title` | `Title` | `<od-title>` (`id?`) | `ttl` | `id`, `text`；文档主标题 |
| `subtitle` | `Subtitle` | `<od-subtitle>` (`id?`) | `sub` | `id`, `text`；文档副标题/发文字号/密级 |
| `heading` | `Heading` | `<h1>`–`<h4>` (`id?`, `numbered?`) + 可选 `<num>` | `s` | `id`, `level` (`1..4`), `text`, `numPrefix?`, `numbered?` (`true`/`false`) |
| `paragraph` | `Paragraph` | `<p>` (`id?`, `align?`, `indent?`) | `p` | `id`, `runs: TextRun[]`, `indent?`, `align?` (`left\|center\|right\|justify`) |
| `list` | `List` | `<ul>` / `<ol>` (`id?`) + 子 `<li>` | `l` | `id`, `ordered: boolean`, `items: TextRun[][]` |
| `quote` | `Quote` | `<blockquote>` (`id?`, `data-variant?`, `data-title?`) | `q` | `id`, `title?`, `text`（换行用 `<br/>`）, `variant?` (`note\|warning\|tip`) |
| `code_block` | `CodeBlock` | `<pre data-lang?><code><![CDATA[...]]></code></pre>` | `c` | `id`, `language?`, `code`（内含 `]]>` 拆分为 `]]]]><![CDATA[>`） |
| `table` | `Table` | `<table>` (`id?`, `data-col-widths?`, `data-col-aligns?`) + `<caption>?` / `<thead>` / `<tbody>` | `t` | `id`, `caption?`, `headers`, `rows`, `colWidths?`, `colAligns?`, `headerRuns?`, `rowRuns?` |
| `image` | `Image` | `<figure data-align? data-width-mm?><img src="..." alt? /><figcaption?>` | `img` | `id`, `src`, `alt?`, `caption?`, `widthMm?`, `align?` (`left\|center\|right`) |
| `toc` | `Toc` | `<od-toc title? max-level? />` | `toc` | `id`, `title?`, `maxLevel?` (`1..4`) |
| `section_break` | `SectionBreak` | `<od-section-break break-type? orientation? page-number-style? page-number-start? different-first-page? header-text? footer-text? label? />` | `sb` | `id`, `breakType?` (`nextPage\|continuous\|evenPage\|oddPage`), `orientation?` (`portrait\|landscape`), `pageNumberStyle?` (`decimal\|lowerRoman\|upperRoman\|none`), `pageNumberStart?`, `differentFirstPage?`, `headerText?`, `footerText?`, `label?` |
| `divider` | `Divider` | `<hr data-style? />` | `hr` | `id`, `style?` (`solid\|double_red`) |
| `page_break` | `PageBreak` | `<od-page-break />` | `pb` | `id`；硬分页符 |
<!-- VERIFY:DOCBLOCK-VARIANTS:END -->

### 2.1 行内富文本（`TextRun`）与实体规则
- **字段**：`text`, `bold?`, `italic?`, `underline?`, `code?`, `color?`。
- **规范嵌套顺序（由外到内）**：`<b>` → `<i>` → `<u>` → `<code>` → `<span color="...">`。解析期兼容别名 `<strong>`（等价 `<b>`）与 `<em>`（等价 `<i>`），并将相邻同属性 run 合并；文本内 `\n` 序列化为 `<br/>`。
- **实体与非法字符**：序列化前过滤非法 XML 控制字符（保留 `0x09`/`0x0A`/`0x0D` 及合法 Unicode 区间）；解析前将 CDATA 外的裸 `&` 容错转义为 `&amp;`，并将 `&nbsp;` 归一化为 U+00A0（`&#160;`）。

### 2.2 ID-less 磁盘源码与两遍 ID 分配算法
- 磁盘 `doc.xml` 与 Agent `od_read`/`od_edit`/`od_write` 面向人类与模型隐藏运行时 `id`（默认不输出 `id` 属性）。
- 读取时 Rust 与 TS 执行**完全一致的两遍分配算法**：
  1. **Pass 1**：预扫根 `<od-doc>` 下全部直接子块声明的非空 `id`，加入 `reserved` 集合；
  2. **Pass 2**：按块类型维护独立计数器（见上表前缀 `ttl`..`pb`），为缺失或重复的块分配首个不在 `reserved` 与 `assigned` 中的 `{prefix}{n}`，避免前序无 ID 块抢占后序显式 ID；重复 ID 必发 warning。

### 2.3 禁用样式标签与属性清洗
- ODXML 严禁夹带排版细节样式。解析期剥离 `<font>`、`<center>`、`<big>`、`<small>`、`<strike>`、`<s>`、`<mark>`（保留内部纯文本并报 warning）。
- **属性清洗对齐（B9）**：双端写侧统一严格过滤 15 项禁用样式属性（`style|class|font|face|size|bgcolor|width|height|background|border|cellpadding|cellspacing|valign|color|align` 非白名单用法）与 `<span color>` 安全值校验（`^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$` 或 3–20 位纯字母色名），读侧按读宽写严发射结构化 warning。

---

## 3. 跨端一致性契约（无 Profile 模式 / Rust Writer 基准 / 读宽写严）

1. **无 Profile 模式双端字节一致**：
   - TS `blocksToOdXml(blocks, { profile })` 与 `normalizeBlocksAgainstProfile` 感知激活 `StyleProfile`（例如开启 `numbering.enabled` 时剥离 `<num>` 与非免编号名单上的冗余 `numbered="true"`、剥离与正文默认对齐相同的 `align`、剥离图片默认 `center`、剥离冗余黑/默认色 `<span color>`）；
   - Rust `blocks_to_od_xml` / `od_xml_to_blocks` **不感知 `StyleProfile`**（只要 AST 含 `num_prefix` 即输出 `<num>`）；
   - 因此，**跨端共享 Golden 夹具严格限定在无 Profile 模式**（TS 不传 `profile`/`numbering`），断言 Rust 与 TS 序列化输出逐字节相等；带 `profile` 的 delta-only 归一化行为由 TS 专属单元测试覆盖。
2. **磁盘规范以 Rust Writer 为准**：
   - 为保护既有 `.od` 文件重新打开零 diff，双端出现纯格式差异时默认**以 Rust writer 为磁盘规范形态**，仅对已证实的数据丢失或语义 Bug 例外（详见第 5 节 #13–#16 逐项裁定）。
3. **读宽写严纪律**：
   - 任何收紧规则（如单段 `assets/` 约束、移除 `tiff` Data URI、补全 15 项禁用属性与 `<span color>` 过滤）仅强制约束 writer 与新写入内容；
   - reader 遇到存量合法多段 `assets/`（通过 `validate_zip_entry_path`）、遗留 `data:image/tiff` 或非白名单样式属性/色值时，**绝不静默清空或丢弃用户数据**，必须保留兼容回退或发射明确结构化 warning。
4. **三步往返稳定不变量**：
   - `create_sample_workspace` 产物及全部 16 组夹具经「打开 → 保存 → 再打开 → 再保存」往返后，二次落盘字节必须 100% 稳定且重解析告警数为 0。

---

## 4. 图片安全白名单与边界

`doc.xml` 的 `<img src="...">` 遵循零本地隐式读取、零自动外联铁律（Rust [common/image.rs](../../src-tauri/src/common/image.rs) `classify_safe_img_src` 与 TS [imagePolicy.ts](../../src/lib/imagePolicy.ts) `isSafeImageSrc`）：

| 类别 | 写侧规则（严格） | 读侧规则（读宽写严） | 运行时加载与编译行为 |
| :--- | :--- | :--- | :--- |
| **空占位** | `""` 允许 | 允许 | 渲染占位框 |
| **`.od` 包内资产** | 仅允许单段 **`^assets/[A-Za-z0-9._-]+$`**（排除 `assets/.`、`assets/..`，与 Rust writer 产出的 `assets/{hash16}.{ext}` 100% 吻合） | 兼容通过 `validate_zip_entry_path` 的存量多段 `assets/...` 并报 warning | 从 `.od` 解包加载，DOCX 编译内嵌至 `word/media/` |
| **光栅 Data URI** | 仅允许 Base64 编码的 **`png \| jpeg \| jpg \| gif \| webp \| bmp`**（单张 ≤ 20 MiB，魔数嗅探校验；Phase 1 `PR-1a` 移除 TS `tif`/`tiff` 并补齐 `docx_compiler` BMP 嗅探与尺寸解析） | 遇到存量 `data:image/tiff` 发射 warning 降级，不静默崩溃 | 保存 `.od` 时自动收编去重入 `assets/{hash16}.{ext}` |
| **外部 HTTP(S)** | `http://` / `https://` 字面保留 | 字面保留 | **绝不自动网络请求**；前端预览仅在用户显式点击后放行，DOCX 编译不拉取远程图 |
| **禁止路径与协议** | **一律拦截清空并报 warning**：本地绝对路径（`C:\...`、`/etc/...`）、Windows UNC（`\\host\share\...`）、`file://`、相对磁盘路径（`../...`）、`javascript:`、`vbscript:`、`data:image/svg+xml`、`data:text/html` | 同左，绝不对 `doc.xml` 内路径执行 `fs::read` / `fs::metadata` | 拒绝加载 |

> **显式用户选图边界（`read_local_image_data_uri`）**：仅限 UI 文件选择框显式触发，**严禁暴露给 AI Agent 工具**；拒绝 UNC 路径，提供 `workspace_root` 时通过 `fs::canonicalize` 强制校验位于工作区内，单图上限 20 MiB，严格按魔数校验 PNG/JPEG/GIF/WebP/BMP。

---

## 5. 16 组跨语言黄金夹具清单

所有共享夹具位于 [src-tauri/tests/fixtures/odxml](../../src-tauri/tests/fixtures/odxml)，由 Rust [odxml_fixtures.rs](../../src-tauri/tests/odxml_fixtures.rs) 与前端 [odxmlFixtures.golden.test.ts](../../src/lib/__tests__/odxmlFixtures.golden.test.ts) 在无 Profile 模式下双向验证“解析 → 规范序列化 → 幂等重解析（0 warning）”（16 组全绿）。

| 编号 | 夹具基名 | 验证核心不变量 | 规范裁定与校验状态 |
| :---: | :--- | :--- | :--- |
| **01** | `01-missing-dup-reserved-ids` | 全 13 块两遍 ID 分配（防抢占与重复重分配）及 ID-less 输出 | Rust & TS 双端全绿 |
| **02** | `02-loose-ampersand` | 文本与属性内裸 `&` 容错转义，合法实体保持不变 | Rust & TS 双端全绿 |
| **03** | `03-nbsp-entity` | `&nbsp;` 归一化为 U+00A0 | Rust & TS 双端全绿 |
| **04** | `04-cdata-edge` | 代码块 CDATA 内 `]]>` 拆分与 `<`/`&` 原样保留 | Rust & TS 双端全绿 |
| **05** | `05-strip-style-and-font` | 剥离禁用样式标签（`<font>`）与禁用属性，保留合法语义属性 | Rust & TS 双端全绿 |
| **06** | `06-heading-plain-no-num` | 无 Profile 模式下普通标题与显式 `<num>` 保留，不误拆 `2024年` | Rust & TS 双端全绿 |
| **07** | `07-heading-numbered-false` | `numbered="false"` 精确往返保留 | Rust & TS 双端全绿 |
| **08** | `08-dangerous-img-src` | 拦截 `javascript:`/`vbscript:`/`svg+xml`/`file://`/UNC/本地与穿越路径，放行安全 `assets/`、光栅 Data URI 与 `https://` | Rust & TS 双端全绿 |
| **09** | `09-table-rich-runs` | 表格 `data-col-widths`/`data-col-aligns`、`<caption>` 与表头/单元格富文本 runs | Rust & TS 双端全绿 |
| **10** | `10-section-break-full` | `<od-toc>` 与 `<od-section-break>` 全属性往返 | Rust & TS 双端全绿 |
| **11** | `11-inline-nesting-and-lists` | `<strong>`/`<em>` 归一化、`<b><i><u><code><span>` 规范嵌套与 `<ol>`/`<ul>` 列表 | Rust & TS 双端全绿 |
| **12** | `12-quotes-and-empty-blocks` | 多段 `<blockquote>` `<p>`→`<br/>`、空 `<p/>` 与空单元格归一化 | Rust & TS 双端全绿 |
| **13** | `13-heading-numbered-true` | 锁定 `numbered="true"` 往返不丢失（修 Rust B1 数据丢失 Bug） | **裁定采用 TS 形态**（双端全绿） |
| **14** | `14-empty-list` | 锁定空列表 `<ul>`/`<ol>` 规范换行格式（两行 `  <ul>\n  </ul>`） | **裁定采用 Rust 形态**（双端全绿） |
| **15** | `15-image-src-policy` | 锁定图片白名单（`png\|jpeg\|jpg\|gif\|webp\|bmp` + 写侧单段 `assets/`）与读宽写严 warning | **裁定写侧混合对齐 + 读宽写严**（双端全绿） |
| **16** | `16-empty-attrs-and-jagged-table` | (a) 不齐表格行 pad 至 `.max(header_cols)` 取 **Rust**；(b) 一般空白装饰属性省略取 **Rust**；(c) `SectionBreak` `header-text=""`/`footer-text=""` 显式保留取 **TS**（区分 `Some("")` 清空与 `None` 继承）；(d) 15 项禁用属性与 `<span color>` 白名单对齐 | **分项裁定**（双端全绿） |
