import type {
  DocBlock,
  DocDocument,
  FontCheckResult,
  LintIssue,
  LintReport,
} from "../types/document";
import type { DotxTemplateEntry, StyleProfile } from "../types/style";
import { withHeadingPrefix } from "./headingRuns";
import { assertNever } from "./assertNever";
import { resolveTableGrid, TableGridError } from "./tableGrid";
import {
  checkHeadingNumberingCompliance,
  renumberDocumentHeadings,
  stripAutoNumberingPrefix,
} from "./numbering";

const TABLE_CAPTION_NUM_RE = /^(?:表|Table)\s*(\d+)\s*(.*)$/i;
const IMAGE_CAPTION_NUM_RE = /^(?:图|Figure|Fig\.?)\s*(\d+)\s*(.*)$/i;

function isFontEquivalent(actual: string, expectedPart: string): boolean {
  const a = actual.trim().toLowerCase();
  const e = expectedPart.trim().toLowerCase();
  return a === e || a.startsWith(e);
}

export interface LintDocumentOptions {
  fontChecks?: FontCheckResult[];
  nativeTemplate?: DotxTemplateEntry | null;
}

export function lintDocument(
  doc: DocDocument,
  style: StyleProfile,
  opts?: LintDocumentOptions
): LintReport {
  const issues: LintIssue[] = [];
  const blocks = doc.blocks;

  let prevHeadingLevel: number | null = null;
  let headingCount = 0;
  let tableSeq = 0;
  let imageSeq = 0;

  for (const b of blocks) {
    // 1. empty-block (exhaustive DocBlock switch with fail-fast assertNever)
    switch (b.type) {
      case "title":
      case "subtitle":
      case "heading":
        if (!b.text.trim()) {
          issues.push({
            id: `empty-block-${b.id}`,
            severity: "warning",
            rule: "empty-block",
            blockId: b.id,
            autoFixable: false,
            message: `存在空${b.type === "title" ? "主标题" : b.type === "subtitle" ? "副标题" : "章节标题"}区块`,
            suggestion: "补充标题内容或删除该空区块",
          });
        }
        break;
      case "paragraph":
        if (!b.artwork && b.runs.map((r) => r.text).join("").trim() === "") {
          issues.push({
            id: `empty-block-${b.id}`,
            severity: "info",
            rule: "empty-block",
            blockId: b.id,
            autoFixable: false,
            message: "存在空白正文段落",
            suggestion: "删除多余空段落，改用样式间距控制段距",
          });
        }
        break;
      case "list":
        if (
          b.items.length === 0 ||
          b.items.every((it) => it.map((r) => r.text).join("").trim() === "")
        ) {
          issues.push({
            id: `empty-block-${b.id}`,
            severity: "warning",
            rule: "empty-block",
            blockId: b.id,
            autoFixable: false,
            message: "存在空列表区块",
            suggestion: "补充列表项或移除空列表",
          });
        }
        break;
      case "quote":
        if (!b.text.trim() && !(b.title ?? "").trim()) {
          issues.push({
            id: `empty-block-${b.id}`,
            severity: "warning",
            rule: "empty-block",
            blockId: b.id,
            autoFixable: false,
            message: "存在空引用提示框",
            suggestion: "补充引用正文或删除该区块",
          });
        }
        break;
      case "code_block":
        if (!b.code.trim()) {
          issues.push({
            id: `empty-block-${b.id}`,
            severity: "warning",
            rule: "empty-block",
            blockId: b.id,
            autoFixable: false,
            message: "存在空代码块",
            suggestion: "补充代码内容或移除该代码块",
          });
        }
        break;
      case "table":
        if (b.headers.length === 0 && b.rows.length === 0) {
          issues.push({
            id: `empty-block-${b.id}`,
            severity: "error",
            rule: "empty-block",
            blockId: b.id,
            autoFixable: false,
            message: "存在没有任何表头与数据行的空表格",
            suggestion: "补充表格列与行数据，或删除该表格",
          });
        }
        break;
      case "image":
        if (!b.src.trim()) {
          issues.push({
            id: `empty-block-${b.id}`,
            severity: "error",
            rule: "empty-block",
            blockId: b.id,
            autoFixable: false,
            message: "图片区块缺少有效的图片路径或数据 URI (src)",
            suggestion: "重新选择图片文件或移除该图片区块",
          });
        }
        break;
      case "divider":
      case "page_break":
      case "toc":
      case "section_break":
        break;
      default:
        assertNever(b, "lintDocument:empty-block");
    }

    // 2. heading-level-skip
    if (b.type === "heading") {
      headingCount++;
      if (prevHeadingLevel === null && b.level > 1) {
        issues.push({
          id: `heading-level-skip-${b.id}`,
          severity: "warning",
          rule: "heading-level-skip",
          blockId: b.id,
          autoFixable: false,
          message: `首个章节标题直接使用 H${b.level}（“${b.text}”），建议从一级标题 (H1) 开始`,
          suggestion: "将首个标题调整为 H1 或在前方补充一级标题",
        });
      } else if (prevHeadingLevel !== null && b.level > prevHeadingLevel + 1) {
        issues.push({
          id: `heading-level-skip-${b.id}`,
          severity: "warning",
          rule: "heading-level-skip",
          blockId: b.id,
          autoFixable: false,
          message: `标题层级跳级：从 H${prevHeadingLevel} 直接跳至 H${b.level}（“${b.text}”）`,
          suggestion: `建议调整为 H${prevHeadingLevel + 1} 或补充中间层级标题`,
        });
      }
      prevHeadingLevel = b.level;
    }

    // 4. caption-sequence & 5. table-column-mismatch
    if (b.type === "table") {
      tableSeq++;
      const cap = (b.caption ?? "").trim();
      if (!cap) {
        issues.push({
          id: `caption-sequence-${b.id}`,
          severity: "info",
          rule: "caption-sequence",
          blockId: b.id,
          autoFixable: true,
          message: `第 ${tableSeq} 个表格缺少题注（建议命名为“表${tableSeq} ...”）`,
          suggestion: `自动补充“表${tableSeq}”题注`,
        });
      } else {
        const m = cap.match(TABLE_CAPTION_NUM_RE);
        const actualNum = m ? Number(m[1]) : null;
        if (actualNum === null || actualNum !== tableSeq) {
          issues.push({
            id: `caption-sequence-${b.id}`,
            severity: "warning",
            rule: "caption-sequence",
            blockId: b.id,
            autoFixable: true,
            message: `表格题注编号不连续：期望“表${tableSeq}”，当前为“${cap}”`,
            suggestion: `自动重编号为“表${tableSeq}”`,
          });
        }
      }

      // A header is optional in a logical grid. Inserting one or padding
      // visible cells would change all span coordinates.
      if (b.grid !== undefined) {
        try {
          resolveTableGrid(b);
        } catch (error) {
          if (!(error instanceof TableGridError)) throw error;
          issues.push({
            id: `table-column-mismatch-${b.id}`,
            severity: "error",
            rule: "table-column-mismatch",
            blockId: b.id,
            autoFixable: false,
            message: error.message,
            suggestion: "请检查表格跨格、错列和单元格内容",
          });
        }
      } else {
        const targetCols =
          b.headers.length > 0
            ? b.headers.length
            : Math.max(0, ...b.rows.map((r) => r.length));
        if (targetCols > 0) {
          const rowMismatch = b.rows.some((r) => r.length !== targetCols);
          const widthMismatch =
            b.colWidths !== undefined && b.colWidths.length !== targetCols;
          const alignMismatch =
            b.colAligns !== undefined && b.colAligns.length !== targetCols;
          const missingHeaders = b.headers.length === 0;
          if (rowMismatch || widthMismatch || alignMismatch || missingHeaders) {
            issues.push({
              id: `table-column-mismatch-${b.id}`,
              severity: "error",
              rule: "table-column-mismatch",
              blockId: b.id,
              autoFixable: true,
              message: `表格“${cap || b.id}”存在列数不一致（表头 ${b.headers.length} 列，部分行或列配置不匹配）`,
              suggestion: "自动补齐缺失单元格并对齐列数",
            });
          }
        }
      }
    }

    if (b.type === "image") {
      imageSeq++;
      const cap = (b.caption ?? "").trim();
      if (!cap) {
        issues.push({
          id: `caption-sequence-${b.id}`,
          severity: "info",
          rule: "caption-sequence",
          blockId: b.id,
          autoFixable: true,
          message: `第 ${imageSeq} 张图片缺少图注（建议命名为“图${imageSeq} ...”）`,
          suggestion: `自动补充“图${imageSeq}”图注`,
        });
      } else {
        const m = cap.match(IMAGE_CAPTION_NUM_RE);
        const actualNum = m ? Number(m[1]) : null;
        if (actualNum === null || actualNum !== imageSeq) {
          issues.push({
            id: `caption-sequence-${b.id}`,
            severity: "warning",
            rule: "caption-sequence",
            blockId: b.id,
            autoFixable: true,
            message: `图片图注编号不连续：期望“图${imageSeq}”，当前为“${cap}”`,
            suggestion: `自动重编号为“图${imageSeq}”`,
          });
        }
      }
    }
  }

  // 3. Heading numbering compliance (auto-numbering residual check) & stale cross-references
  const numberingCompliance = checkHeadingNumberingCompliance(
    blocks,
    style.numbering
  );
  let staleRefSeq = 0;
  for (const item of numberingCompliance.issues) {
    if (item.kind === "heading-manual-prefix") {
      issues.push({
        id: `heading-manual-prefix-${item.blockId}`,
        severity: item.severity,
        rule: "heading-manual-prefix",
        blockId: item.blockId,
        autoFixable: true,
        message: item.message,
        suggestion: item.suggestion,
      });
    } else if (
      item.kind === "heading-numbering-mismatch" &&
      !style.numbering.enabled
    ) {
      issues.push({
        id: `heading-numbering-mismatch-${item.blockId}`,
        severity: item.severity,
        rule: "heading-numbering-mismatch",
        blockId: item.blockId,
        autoFixable: true,
        message: item.message,
        suggestion: item.suggestion,
      });
    } else if (item.kind === "stale-cross-reference") {
      staleRefSeq++;
      issues.push({
        id: `stale-cross-reference-${item.blockId}-${staleRefSeq}`,
        severity: item.severity,
        rule: "stale-cross-reference",
        blockId: item.blockId,
        autoFixable: false,
        message: item.message,
        suggestion: item.suggestion,
      });
    }
  }

  // 6. toc-recommended
  const hasToc = blocks.some((b) => b.type === "toc");
  if (headingCount >= 6 && !hasToc) {
    issues.push({
      id: "toc-recommended-doc",
      severity: "info",
      rule: "toc-recommended",
      autoFixable: true,
      message: `当前文档共有 ${headingCount} 个章节标题，尚未包含目录 (TOC) 区块`,
      suggestion: "在正文前自动插入 Word 动态目录区块",
    });
  }

  // 7. gov-compliance
  if (style.category === "gov") {
    const { marginTopMm, marginBottomMm, marginLeftMm, marginRightMm } = style.page;
    const marginDeviates =
      Math.abs(marginTopMm - 37) > 1 ||
      Math.abs(marginBottomMm - 35) > 1 ||
      Math.abs(marginLeftMm - 28) > 1 ||
      Math.abs(marginRightMm - 26) > 1;
    if (marginDeviates) {
      issues.push({
        id: "gov-compliance-margins",
        severity: "warning",
        rule: "gov-compliance",
        autoFixable: false,
        message: `公文版心页边距不符合 GB/T 9704 标准（应为上37/下35/左28/右26mm，当前为 ${marginTopMm}/${marginBottomMm}/${marginLeftMm}/${marginRightMm}mm）`,
        suggestion: "在样式工作室将页边距调整为国标版心参数",
      });
    }

    const body = style.typography.body;
    if (!isFontEquivalent(body.fontZh, "仿宋")) {
      issues.push({
        id: "gov-compliance-body-font",
        severity: "warning",
        rule: "gov-compliance",
        autoFixable: false,
        message: `公文正文中文字体应为仿宋_GB2312（当前为“${body.fontZh}”）`,
        suggestion: "在样式工作室将正文中文字体设为仿宋_GB2312",
      });
    }
    if (Math.abs(body.sizePt - 16) > 0.5) {
      issues.push({
        id: "gov-compliance-body-size",
        severity: "warning",
        rule: "gov-compliance",
        autoFixable: false,
        message: `公文正文字号应为三号 (16pt)（当前为 ${body.sizePt}pt）`,
        suggestion: "将正文字号调整为 16pt（三号）",
      });
    }
    if (
      body.lineSpacingRule !== "exact" ||
      Math.abs(body.lineSpacingValue - 28) > 1
    ) {
      issues.push({
        id: "gov-compliance-line-spacing",
        severity: "warning",
        rule: "gov-compliance",
        autoFixable: false,
        message: `公文正文行距应为固定值 28pt（当前为 ${body.lineSpacingRule} ${body.lineSpacingValue}）`,
        suggestion: "将正文行距设置为固定值 28pt",
      });
    }
    if (body.firstLineIndentChars < 2) {
      issues.push({
        id: "gov-compliance-indent",
        severity: "warning",
        rule: "gov-compliance",
        autoFixable: false,
        message: `公文正文应左空二字（首行缩进 2 字符，当前为 ${body.firstLineIndentChars}）`,
        suggestion: "将正文首行缩进设为 2 字符",
      });
    }

    const nt = opts?.nativeTemplate;
    const hasNativeGovPrefix =
      style.category === "gov" &&
      nt?.id === style.id &&
      nt?.sourceKind === "external_dotx" &&
      nt?.category === "gov" &&
      nt?.slotMeta?.hasPrefix === true;
    const titleBlock = blocks.find((b) => b.type === "title");
    if (!titleBlock) {
      issues.push({
        id: "gov-compliance-missing-title",
        severity: "warning",
        rule: "gov-compliance",
        autoFixable: false,
        message: "公文缺少主标题 (title) 区块",
        suggestion: "在文档开头添加公文主标题",
      });
    } else if (
      !hasNativeGovPrefix &&
      !blocks.some((b) => b.type === "divider" && b.style === "double_red")
    ) {
      issues.push({
        id: "gov-compliance-redline-divider",
        severity: "info",
        rule: "gov-compliance",
        blockId: titleBlock.id,
        autoFixable: false,
        message: "正式红头公文通常在发文机关标志下方配红头双分割线 (double_red)",
        suggestion: "如需发文红头，可在标题附近插入红头双线分割线",
      });
    }
  }

  // 8. missing-font & alias-font
  if (opts?.fontChecks && opts.fontChecks.length > 0) {
    const seenFonts = new Set<string>();
    for (const fc of opts.fontChecks) {
      const key = fc.font.trim();
      if (!key || seenFonts.has(key)) continue;
      seenFonts.add(key);
      if (fc.status === "missing" || !fc.installed) {
        issues.push({
          id: `missing-font-${key}`,
          severity: "warning",
          rule: "missing-font",
          autoFixable: false,
          message: `样式引用的字体“${key}”未在当前操作系统安装，导出或渲染时可能发生字体回退`,
          suggestion: "安装对应字体文件或在样式工作室更换为系统已安装字体",
        });
      } else if (fc.status === "alias") {
        const resolved = fc.resolvedFamily?.trim();
        issues.push({
          id: `alias-font-${key}`,
          severity: "info",
          rule: "alias-font",
          autoFixable: false,
          message: resolved
            ? `样式引用的字体“${key}”未精确安装，当前仅匹配到系统别名字体“${resolved}”，导出或渲染时可能存在版式微小漂移风险`
            : `样式引用的字体“${key}”未精确安装，当前仅匹配到系统别名字体，导出或渲染时可能存在版式微小漂移风险`,
          suggestion: resolved
            ? `如需严格一致版式，请安装“${key}”原字库或在样式工作室切换为“${resolved}”`
            : `如需严格一致版式，请安装“${key}”原字库或在样式工作室更换为精确安装字体`,
        });
      }
    }
  }

  const errors = issues.filter((x) => x.severity === "error").length;
  const warnings = issues.filter((x) => x.severity === "warning").length;
  const infos = issues.filter((x) => x.severity === "info").length;
  const score = Math.max(0, Math.min(100, 100 - errors * 15 - warnings * 6 - infos * 2));

  return {
    score,
    issues,
    checkedAt: new Date().toISOString(),
    summary: { errors, warnings, infos },
  };
}

export function autoFixLintIssues(
  doc: DocDocument,
  style: StyleProfile,
  issueIds?: string[],
  opts?: Pick<LintDocumentOptions, "nativeTemplate">
): { doc: DocDocument; fixedCount: number } {
  const report = lintDocument(doc, style, opts);
  const targetSet =
    issueIds && issueIds.length > 0
      ? new Set(issueIds)
      : new Set(report.issues.filter((i) => i.autoFixable).map((i) => i.id));

  let fixedCount = 0;
  let tableSeq = 0;
  let imageSeq = 0;

  // Precompute deterministic heading renumbering once via the shared state machine
  const hasHeadingFixTarget = doc.blocks.some(
    (b) =>
      b.type === "heading" &&
      targetSet.has(`heading-numbering-mismatch-${b.id}`)
  );
  const renumberedById = new Map<string, DocBlock>();
  if (hasHeadingFixTarget) {
    const renumbered = renumberDocumentHeadings(doc.blocks, style.numbering);
    for (const blk of renumbered.blocks) {
      if (blk.type === "heading") {
        renumberedById.set(blk.id, blk);
      }
    }
  }

  let nextBlocks: DocBlock[] = doc.blocks.map((b) => {
    if (b.type === "heading") {
      const manualPrefixIssueId = `heading-manual-prefix-${b.id}`;
      if (targetSet.has(manualPrefixIssueId) && style.numbering.enabled) {
        const stripped = stripAutoNumberingPrefix(
          b.text,
          b.level,
          style.numbering,
          { allowGenericSafe: true }
        );
        const nextText = stripped.stripped ? stripped.text : b.text;
        const hadNumPrefix = b.numPrefix !== undefined;
        if (nextText !== b.text || hadNumPrefix) {
          const { numPrefix: _omit, ...rest } = b;
          fixedCount++;
          return withHeadingPrefix(rest, nextText);
        }
      }

      const issueId = `heading-numbering-mismatch-${b.id}`;
      if (targetSet.has(issueId)) {
        const targetBlock = renumberedById.get(b.id);
        if (
          targetBlock &&
          targetBlock.type === "heading" &&
          ((targetBlock.numPrefix ?? "") !== (b.numPrefix ?? "") ||
            targetBlock.text !== b.text)
        ) {
          fixedCount++;
          return targetBlock;
        }
      }
      return b;
    }

    if (b.type === "table") {
      tableSeq++;
      let updated = { ...b };

      const capIssueId = `caption-sequence-${b.id}`;
      if (targetSet.has(capIssueId)) {
        const oldCap = (b.caption ?? "").trim();
        let nextCap: string;
        if (!oldCap) {
          nextCap = `表${tableSeq} 数据表`;
        } else {
          const m = oldCap.match(TABLE_CAPTION_NUM_RE);
          const tail = m ? m[2].trim() : oldCap;
          nextCap = tail ? `表${tableSeq} ${tail}` : `表${tableSeq}`;
        }
        if (nextCap !== b.caption) {
          updated.caption = nextCap;
          fixedCount++;
        }
      }

      const colIssueId = `table-column-mismatch-${b.id}`;
      if (b.grid === undefined && targetSet.has(colIssueId)) {
        const maxCols = Math.max(
          b.headers.length,
          ...b.rows.map((r) => r.length)
        );
        if (maxCols > 0) {
          const nextHeaders = [...b.headers];
          while (nextHeaders.length < maxCols) {
            nextHeaders.push(`列${nextHeaders.length + 1}`);
          }
          const nextRows = b.rows.map((r) => {
            const copy = [...r];
            while (copy.length < maxCols) copy.push("");
            return copy;
          });
          updated.headers = nextHeaders;
          updated.rows = nextRows;

          if (b.headerRuns) {
            const hr = [...b.headerRuns];
            while (hr.length < maxCols) {
              hr.push([{ text: nextHeaders[hr.length] }]);
            }
            updated.headerRuns = hr;
          }
          if (b.rowRuns) {
            updated.rowRuns = b.rowRuns.map((rr) => {
              const copy = [...rr];
              while (copy.length < maxCols) copy.push([{ text: "" }]);
              return copy;
            });
          }
          if (b.colWidths) {
            const cw = [...b.colWidths];
            while (cw.length < maxCols) cw.push(1);
            updated.colWidths = cw.slice(0, maxCols);
          }
          if (b.colAligns) {
            const ca = [...b.colAligns];
            while (ca.length < maxCols) ca.push("left");
            updated.colAligns = ca.slice(0, maxCols);
          }
          fixedCount++;
        }
      }
      return updated;
    }

    if (b.type === "image") {
      imageSeq++;
      const capIssueId = `caption-sequence-${b.id}`;
      if (targetSet.has(capIssueId)) {
        const oldCap = (b.caption ?? "").trim();
        let nextCap: string;
        if (!oldCap) {
          nextCap = b.alt?.trim()
            ? `图${imageSeq} ${b.alt.trim()}`
            : `图${imageSeq} 插图`;
        } else {
          const m = oldCap.match(IMAGE_CAPTION_NUM_RE);
          const tail = m ? m[2].trim() : oldCap;
          nextCap = tail ? `图${imageSeq} ${tail}` : `图${imageSeq}`;
        }
        if (nextCap !== b.caption) {
          fixedCount++;
          return { ...b, caption: nextCap };
        }
      }
      return b;
    }

    return b;
  });

  if (
    targetSet.has("toc-recommended-doc") &&
    !nextBlocks.some((b) => b.type === "toc")
  ) {
    let insertIdx = nextBlocks.findIndex((b) => b.type === "heading");
    if (insertIdx === -1) insertIdx = nextBlocks.length;
    const tocBlock: DocBlock = {
      type: "toc",
      id: `toc-${Date.now().toString(36)}`,
      title: "目 录",
      maxLevel: 3,
    };
    nextBlocks = [
      ...nextBlocks.slice(0, insertIdx),
      tocBlock,
      ...nextBlocks.slice(insertIdx),
    ];
    fixedCount++;
  }

  return {
    doc: {
      ...doc,
      blocks: nextBlocks,
      updatedAt: fixedCount > 0 ? new Date().toISOString() : doc.updatedAt,
    },
    fixedCount,
  };
}
