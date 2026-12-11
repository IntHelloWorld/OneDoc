import { cloneBlocksWithFreshIds } from "../../lib/templatePayload";
import type { DocBlock, DocDocument } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import type { TypographyRole } from "./styleStudioHelpers";

export type StudioPreviewVariant = "compact" | "specimen";

export const STUDIO_PREVIEW_SPECIMEN_WATERMARK = "仅预览，绝不写入";
export const STUDIO_MICRO_SAMPLE_BADGE = "仅预览，不写入";

const SPECIMEN_HEADING_IDS_BY_LEVEL: Record<1 | 2 | 3 | 4, string> = {
  1: "studio-spec-h1-1",
  2: "studio-spec-h2-1",
  3: "studio-spec-h3-1",
  4: "studio-spec-h4-1",
};

function buildSpecimenBlocks(profile: StyleProfile): DocBlock[] {
  return [
    {
      type: "title",
      id: "studio-spec-title",
      text: `${profile.name || "模板"} 版式样板`,
    },
    {
      type: "subtitle",
      id: "studio-spec-subtitle",
      text: "用于实时校对标题层级、正文段落、表格与页眉页脚样式",
    },
    {
      type: "heading",
      id: "studio-spec-h1-1",
      level: 1,
      text: "项目立项背景与建设目标",
    },
    {
      type: "paragraph",
      id: "studio-spec-p1",
      runs: [
        {
          text: `本段为正文排版示例（${profile.typography.body.fontZh} / ${profile.typography.body.fontEn}，${profile.typography.body.sizePt}pt），用于呈现行距、首行缩进与版心页边距效果。`,
        },
      ],
    },
    {
      type: "heading",
      id: "studio-spec-h2-1",
      level: 2,
      text: "研究背景与核心需求",
    },
    {
      type: "heading",
      id: "studio-spec-h3-1",
      level: 3,
      text: "指标体系与约束条件",
    },
    {
      type: "heading",
      id: "studio-spec-h4-1",
      level: 4,
      text: "版式还原率基线要求",
    },
    {
      type: "quote",
      id: "studio-spec-quote",
      title: "引用与提示框示例",
      text: "此处展示引用与提示区块的边框、底纹与缩进样式；该内容仅用于实时预览。",
      variant: "note",
    },
    {
      type: "heading",
      id: "studio-spec-h3-2",
      level: 3,
      text: "多级编号联动示例",
    },
    {
      type: "heading",
      id: "studio-spec-h4-2",
      level: 4,
      text: "跨节样式继承细则",
    },
    {
      type: "heading",
      id: "studio-spec-h2-2",
      level: 2,
      text: "实施路径与表格规范",
    },
    {
      type: "paragraph",
      id: "studio-spec-caption",
      runs: [{ text: "表 1 模板参数与排版指标对照" }],
    },
    {
      type: "table",
      id: "studio-spec-table",
      caption: "表 1 模板参数与排版指标对照",
      headers: ["指标类别", "当前基线", "目标要求"],
      rows: [
        [
          "纸张与页边距",
          `${profile.page.size} 上${profile.page.marginTopMm}mm`,
          `${profile.typography.body.fontZh} ${profile.typography.body.sizePt}pt`,
        ],
        ["样式匹配状态", "已对齐", "自动校验通过"],
      ],
      colWidths: [1, 1, 1],
      colAligns: ["left", "left", "left"],
    },
    {
      type: "heading",
      id: "studio-spec-h1-2",
      level: 1,
      text: "保障措施与进度安排",
    },
  ];
}

function buildCompactPlaceholderBlocks(
  skeletonBlocks: readonly DocBlock[],
  hasFixedZones: boolean
): DocBlock[] {
  const clonedSkeleton =
    skeletonBlocks.length > 0
      ? cloneBlocksWithFreshIds(skeletonBlocks, "studiocompact")
      : [];
  const placeholder: DocBlock = {
    type: "paragraph",
    id: "studio-compact-body-slot",
    runs: [
      {
        text: hasFixedZones
          ? "正文区：当前模板包含原生固定区，新建文档时将在固定区之间按本规范写入正文。"
          : "正文区：划定固定区与正文插槽后，切换至「全局样式」可展开实时排版样板。",
      },
    ],
  };
  return [...clonedSkeleton, placeholder];
}

/**
 * Builds an ephemeral in-memory `DocDocument` for template-mode Studio preview.
 * In `compact` mode (zoning / current segment), keeps the body slot compact;
 * in `specimen` mode (global styles), expands representative formatting examples.
 */
export function buildStudioPreviewDocument(opts: {
  variant: StudioPreviewVariant;
  profile: StyleProfile;
  skeletonBlocks: readonly DocBlock[];
  hasFixedZones: boolean;
}): DocDocument {
  const { variant, profile, skeletonBlocks, hasFixedZones } = opts;
  const blocks: DocBlock[] =
    variant === "specimen"
      ? buildSpecimenBlocks(profile)
      : buildCompactPlaceholderBlocks(skeletonBlocks, hasFixedZones);

  return {
    id: "studio-preview-doc",
    title: profile.name || "模板预览",
    styleProfileId: profile.id,
    blocks,
    updatedAt: "2026-12-07T00:00:00.000Z",
  };
}

function findMatchingBlockId(
  blocks: readonly DocBlock[],
  role: TypographyRole
): string | null {
  for (const block of blocks) {
    if (role === "title" && block.type === "title") return block.id;
    if (role === "subtitle" && block.type === "subtitle") return block.id;
    if (role === "h1" && block.type === "heading" && block.level === 1) return block.id;
    if (role === "h2" && block.type === "heading" && block.level === 2) return block.id;
    if (role === "h3" && block.type === "heading" && block.level === 3) return block.id;
    if (role === "h4" && block.type === "heading" && block.level === 4) return block.id;
    if (role === "body" && block.type === "paragraph") return block.id;
    if (role === "quote" && block.type === "quote") return block.id;
    if (
      role === "caption" &&
      ((block.type === "image" && Boolean(block.caption)) ||
        (block.type === "table" && Boolean(block.caption)) ||
        block.id === "studio-spec-caption")
    ) {
      return block.id;
    }
    if (
      (role === "tableHeader" || role === "tableCell") &&
      block.type === "table"
    ) {
      return block.id;
    }
  }
  return null;
}

/**
 * Resolves the target block ID inside a specimen or document preview
 * corresponding to the active typography role or heading numbering focus.
 */
export function resolveSpecimenTargetBlockId(
  blocks: readonly DocBlock[],
  role: TypographyRole,
  numberingFocused = false
): string | null {
  if (numberingFocused) {
    const firstHeading = blocks.find((b) => b.type === "heading");
    if (firstHeading) return firstHeading.id;
  }
  const directMatch = findMatchingBlockId(blocks, role);
  if (directMatch) return directMatch;
  if (role === "h1" || role === "h2" || role === "h3" || role === "h4") {
    const level = Number(role.slice(1)) as 1 | 2 | 3 | 4;
    const specId = SPECIMEN_HEADING_IDS_BY_LEVEL[level];
    if (blocks.some((b) => b.id === specId)) return specId;
  }
  return blocks[0]?.id ?? null;
}

function createMicroSampleForRole(
  role: TypographyRole,
  profile: StyleProfile
): DocBlock {
  const id = `studio-micro-${role}`;
  switch (role) {
    case "title":
      return { type: "title", id, text: `${profile.name || "文档"} 主标题示例` };
    case "subtitle":
      return { type: "subtitle", id, text: "副标题样式示例" };
    case "h1":
      return { type: "heading", id, level: 1, text: "一级标题示例" };
    case "h2":
      return { type: "heading", id, level: 2, text: "二级标题示例" };
    case "h3":
      return { type: "heading", id, level: 3, text: "三级标题示例" };
    case "h4":
      return { type: "heading", id, level: 4, text: "四级标题示例" };
    case "body":
      return {
        type: "paragraph",
        id,
        runs: [{ text: "正文段落微样例：用于预览字体、字号与行距设置。" }],
      };
    case "quote":
      return {
        type: "quote",
        id,
        title: "引用示例",
        text: "引用或提示框微样例：用于预览边框与底纹样式。",
        variant: "note",
      };
    case "caption":
      return {
        type: "paragraph",
        id,
        runs: [{ text: "图 1 图表题注样式微样例" }],
      };
    case "tableHeader":
    case "tableCell":
      return {
        type: "table",
        id,
        caption: "表 1 表格样式微样例",
        headers: ["维度", "样式配置"],
        rows: [
          ["表头与边框", `${profile.table.style}`],
          ["单元格文字", `${profile.typography.tableCell.sizePt}pt`],
        ],
        colWidths: [1, 2],
        colAligns: ["left", "left"],
      };
  }
}

export interface TuneActiveDocPreviewResult {
  doc: DocDocument;
  targetBlockId: string | null;
  microSampleBlockIds: string[];
  hasMicroSample: boolean;
}

/**
 * Resolves `tune_active_doc` preview: locates real instances in the active `.od`
 * first and ONLY appends an in-memory micro-sample when the active document lacks
 * the inspected element (or lacks >= 2 headings while adjusting numbering).
 */
export function buildTuneActiveDocPreview(
  activeDoc: DocDocument,
  opts: {
    profile: StyleProfile;
    activeRole: TypographyRole;
    isGlobalTab: boolean;
    numberingFocused: boolean;
  }
): TuneActiveDocPreviewResult {
  if (!opts.isGlobalTab) {
    return {
      doc: activeDoc,
      targetBlockId: null,
      microSampleBlockIds: [],
      hasMicroSample: false,
    };
  }

  if (opts.numberingFocused) {
    const existingHeadings = activeDoc.blocks.filter((b) => b.type === "heading");
    if (existingHeadings.length >= 2) {
      return {
        doc: activeDoc,
        targetBlockId: existingHeadings[0].id,
        microSampleBlockIds: [],
        hasMicroSample: false,
      };
    }
    const extraHeadings: DocBlock[] = [];
    if (existingHeadings.length === 0) {
      extraHeadings.push(
        { type: "heading", id: "studio-micro-num-h1", level: 1, text: "编号级联示例一" },
        { type: "heading", id: "studio-micro-num-h2", level: 2, text: "编号级联示例二" }
      );
    } else {
      extraHeadings.push({
        type: "heading",
        id: "studio-micro-num-h2",
        level: 2,
        text: "连续子级编号示例",
      });
    }
    const microIds = extraHeadings.map((b) => b.id);
    return {
      doc: {
        ...activeDoc,
        blocks: [...activeDoc.blocks, ...extraHeadings],
      },
      targetBlockId: existingHeadings[0]?.id ?? microIds[0],
      microSampleBlockIds: microIds,
      hasMicroSample: true,
    };
  }

  const realMatch = findMatchingBlockId(activeDoc.blocks, opts.activeRole);
  if (realMatch) {
    return {
      doc: activeDoc,
      targetBlockId: realMatch,
      microSampleBlockIds: [],
      hasMicroSample: false,
    };
  }

  const microBlock = createMicroSampleForRole(opts.activeRole, opts.profile);
  return {
    doc: {
      ...activeDoc,
      blocks: [...activeDoc.blocks, microBlock],
    },
    targetBlockId: microBlock.id,
    microSampleBlockIds: [microBlock.id],
    hasMicroSample: true,
  };
}
