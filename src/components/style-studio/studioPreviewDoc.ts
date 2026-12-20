import { buildTemplateInitialBlocks } from "../../lib/templatePayload";
import type { DocBlock, DocDocument } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import type { TypographyRole } from "./styleStudioHelpers";

export type StudioPreviewVariant = "compact" | "specimen";

export const STUDIO_MICRO_SAMPLE_BADGE = "仅预览，不写入";

const SPECIMEN_HEADING_IDS_BY_LEVEL: Record<1 | 2 | 3 | 4, string> = {
  1: "studio-spec-h1-1",
  2: "studio-spec-h2-1",
  3: "studio-spec-h3-1",
  4: "studio-spec-h4-1",
};

function buildSpecimenBlocks(): DocBlock[] {
  return [
    {
      type: "title",
      id: "studio-spec-title",
      text: "公共图书馆服务提升方案",
    },
    {
      type: "subtitle",
      id: "studio-spec-subtitle",
      text: "社区分馆试点工作报告",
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
          text: "过去一年，社区分馆的周末到馆人数增长了 18%。为方便读者借阅，我们计划延长周末开放时间，在交通便利的社区试点自助借还服务，并通过 OPAC 提供馆藏查询。",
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
      text: "开放时间与服务范围",
    },
    {
      type: "quote",
      id: "studio-spec-quote",
      title: "读者意见",
      text: "周末闭馆时间如果能延后一个小时，家长就可以带孩子来参加晚间阅读活动。",
      variant: "note",
    },
    {
      type: "heading",
      id: "studio-spec-h3-2",
      level: 3,
      text: "试点分馆选择",
    },
    {
      type: "heading",
      id: "studio-spec-h4-2",
      level: 4,
      text: "场地与人员安排",
    },
    {
      type: "heading",
      id: "studio-spec-h2-2",
      level: 2,
      text: "实施步骤",
    },
    {
      type: "table",
      id: "studio-spec-table",
      caption: "表 1 分馆服务试点计划",
      headers: ["服务项目", "试点范围", "实施时间"],
      rows: [
        ["延长开放时间", "城区分馆", "4 月至 6 月"],
        ["自助借还", "社区服务点", "7 月至 9 月"],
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

/** Only the specimen substitutes examples for the new document's editable body. */
export function buildStudioPreviewDocument(opts: {
  variant: StudioPreviewVariant;
  profile: StyleProfile;
  ordinaryBlocks?: DocBlock[];
  skeletonBlocks: readonly DocBlock[];
  fullTemplate: boolean;
}): DocDocument {
  const { variant, profile, skeletonBlocks, fullTemplate } = opts;
  const title = profile.name.trim() || "新建文档";
  const blocks = variant === "specimen"
    ? buildSpecimenBlocks()
    : opts.ordinaryBlocks ?? buildTemplateInitialBlocks({ title, profile, fullTemplate, skeletonBlocks, purpose: "preview" });

  return {
    id: "studio-preview-doc",
    title,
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
        (block.type === "table" && Boolean(block.caption)))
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
