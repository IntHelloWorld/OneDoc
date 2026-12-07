import { cloneBlocksWithFreshIds } from "../../lib/templatePayload";
import type { DocBlock, DocDocument } from "../../types/document";
import type { StyleProfile } from "../../types/style";

export type StudioPreviewContentMode = "real" | "specimen";

export const STUDIO_PREVIEW_SPECIMEN_BADGE = "合成样张 · 绝不写入模板";

/**
 * Resolves the initial `U1` preview mode (Option A):
 * prioritizes real template content when native fixed zones or outline headings
 * exist, falling back to an ephemeral specimen preview for pure-style drafts.
 */
export function resolveDefaultPreviewContentMode(opts: {
  hasFixedZones: boolean;
  skeletonCount: number;
}): StudioPreviewContentMode {
  return opts.hasFixedZones || opts.skeletonCount > 0 ? "real" : "specimen";
}

function buildSpecimenBlocks(profile: StyleProfile): DocBlock[] {
  return [
    {
      type: "title",
      id: "studio-spec-title",
      text: `${profile.name || "模板"} 版式样张`,
    },
    {
      type: "subtitle",
      id: "studio-spec-subtitle",
      text: "合成样张预览 · 仅用于实时校对字体、段落与表格规范",
    },
    {
      type: "heading",
      id: "studio-spec-h1-1",
      level: 1,
      text: "总体版式与层级规范",
    },
    {
      type: "paragraph",
      id: "studio-spec-p1",
      runs: [
        {
          text: `本段为正文排版示例（${profile.typography.body.fontZh} / ${profile.typography.body.fontEn}，${profile.typography.body.sizePt}pt），用于直观呈现行距、首行缩进与版心页边距效果。`,
        },
      ],
    },
    {
      type: "heading",
      id: "studio-spec-h2-1",
      level: 2,
      text: "核心样式与引用示例",
    },
    {
      type: "quote",
      id: "studio-spec-quote",
      title: "样张提示",
      text: "此处展示引用与提示区块的边框、底纹与缩进样式；该样张内容仅保存在内存预览中，绝不会写入模板文件。",
      variant: "note",
    },
    {
      type: "heading",
      id: "studio-spec-h3-1",
      level: 3,
      text: "表格排版规范",
    },
    {
      type: "table",
      id: "studio-spec-table",
      caption: "表 1 模板参数摘要",
      headers: ["排版维度", "当前配置"],
      rows: [
        [
          "纸张与页边距",
          `${profile.page.size}（上${profile.page.marginTopMm} / 左${profile.page.marginLeftMm} mm）`,
        ],
        [
          "正文字体与字号",
          `${profile.typography.body.fontZh} · ${profile.typography.body.sizePt}pt`,
        ],
      ],
      colWidths: [1, 2],
      colAligns: ["left", "left"],
    },
  ];
}

/**
 * Builds an ephemeral in-memory `DocDocument` for the Studio single-column
 * preview canvas. Never persisted to disk or document store.
 */
export function buildStudioPreviewDocument(opts: {
  mode: StudioPreviewContentMode;
  profile: StyleProfile;
  skeletonBlocks: readonly DocBlock[];
  hasFixedZones: boolean;
}): DocDocument {
  const { mode, profile, skeletonBlocks, hasFixedZones } = opts;
  const blocks: DocBlock[] =
    mode === "specimen"
      ? buildSpecimenBlocks(profile)
      : skeletonBlocks.length > 0
      ? cloneBlocksWithFreshIds(skeletonBlocks, "studioreal")
      : [
          {
            type: "paragraph",
            id: "studio-real-placeholder",
            runs: [
              {
                text: hasFixedZones
                  ? "当前模板包含原生固定区；新建文档时将在固定区之间按本规范撰写正文。"
                  : "当前模板尚未设置初始章节大纲，可在右侧「初始内容与常用内容」添加标题或切换「合成样张」查看完整版式。",
              },
            ],
          },
        ];

  return {
    id: "studio-preview-doc",
    title: profile.name || "模板预览",
    styleProfileId: profile.id,
    blocks,
    updatedAt: "2026-12-07T00:00:00.000Z",
  };
}
