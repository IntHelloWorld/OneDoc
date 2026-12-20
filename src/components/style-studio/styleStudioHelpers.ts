import { dedupeTemplateColors } from "../../presets/colorPalette";
import {
  BUILTIN_STYLE_PRESETS,
  DEFAULT_UNNUMBERED_TITLES,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import {
  NUMBERING_PRESET_SCHEMES,
  parseUnnumberedTitlesText,
  resolveNumberingSchemeId,
  type ComputedHeadingDisplay,
  type ManualPrefixDetectionResult,
} from "../../lib/numbering";
import type { TemplateStudioTab } from "../../store/types";
import type { DocBlock } from "../../types/document";
import type {
  DotxTemplateEntry,
  HeadingNumbering,
  HeadingNumberingSchemeId,
  StyleProfile,
  TemplateLeakAuditReport,
  TemplateLeakDocPropItem,
  TemplateLeakImageItem,
  TemplateLeakTextItem,
  TypographySet,
} from "../../types/style";

export type StudioTab = TemplateStudioTab;

export function isReviewedTemplate(entries: readonly DotxTemplateEntry[], reviewed: DotxTemplateEntry) {
  return entries.some(entry => entry.id === reviewed.id &&
    entry.sourceKind === reviewed.sourceKind && entry.shellHash === reviewed.shellHash &&
    entry.templateRevision === reviewed.templateRevision);
}

export const STRUCTURAL_LOCK_TOOLTIP =
  "存在结构性修改（初始大纲、模板名称或跨模板切换），请使用「保存模板变更...」进行拆分确认";

export function isNativeShellTemplateEntry(entry: {
  sourceKind?: string;
  slotMeta?: { hasPrefix?: boolean; hasSuffix?: boolean };
}): boolean {
  return (
    entry.sourceKind === "external_dotx" ||
    entry.sourceKind === "dotx" ||
    Boolean(entry.slotMeta?.hasPrefix || entry.slotMeta?.hasSuffix)
  );
}
export type TypographyRole = keyof TypographySet;
export type LevelPatternKey =
  | "h1Pattern"
  | "h2Pattern"
  | "h3Pattern"
  | "h4Pattern";

export interface MigrationPromptMeta {
  title: string;
  inlineDesc: string;
  modalDesc: string;
  applyInlineLabel: string;
  skipInlineLabel: string;
  applyModalLabel: string;
  skipModalLabel: string;
  samples: { id: string; before: string; after: string }[];
}

export interface StatusBadgeMeta {
  label: string;
  className: string;
}

export interface NumberingLevelMeta {
  key: LevelPatternKey;
  level: 1 | 2 | 3 | 4;
  label: string;
  short: string;
  defaultPattern: string;
  tokens: string[];
}

export const IDENTITY_OVERRIDE_POINTERS = new Set([
  "/id",
  "/name",
  "/description",
  "/category",
  "/schemaVersion",
]);

export const ROLE_LABELS: {
  key: TypographyRole;
  label: string;
  short: string;
}[] = [
  { key: "title", label: "主标题", short: "Title" },
  { key: "subtitle", label: "副标题", short: "Subtitle" },
  { key: "h1", label: "一级标题", short: "H1" },
  { key: "h2", label: "二级标题", short: "H2" },
  { key: "h3", label: "三级标题", short: "H3" },
  { key: "h4", label: "四级标题", short: "H4" },
  { key: "body", label: "正文", short: "Body" },
  { key: "quote", label: "引用 / 提示框", short: "Quote" },
  { key: "caption", label: "图表题注", short: "Caption" },
  { key: "tableHeader", label: "表格表头", short: "Th" },
  { key: "tableCell", label: "表格正文", short: "Td" },
];

export const NUMBERING_LEVEL_META: NumberingLevelMeta[] = [
  {
    key: "h1Pattern",
    level: 1,
    label: "一级标题 (H1)",
    short: "H1",
    defaultPattern: "{n1}. ",
    tokens: ["{zh1}", "{n1}"],
  },
  {
    key: "h2Pattern",
    level: 2,
    label: "二级标题 (H2)",
    short: "H2",
    defaultPattern: "{n1}.{n2} ",
    tokens: ["{zh1}", "{zh2}", "{n1}", "{n2}"],
  },
  {
    key: "h3Pattern",
    level: 3,
    label: "三级标题 (H3)",
    short: "H3",
    defaultPattern: "{n1}.{n2}.{n3} ",
    tokens: ["{zh1}", "{zh2}", "{zh3}", "{n1}", "{n2}", "{n3}"],
  },
  {
    key: "h4Pattern",
    level: 4,
    label: "四级标题 (H4)",
    short: "H4",
    defaultPattern: "（{n4}）",
    tokens: [
      "{zh1}",
      "{zh2}",
      "{zh3}",
      "{zh4}",
      "{n1}",
      "{n2}",
      "{n3}",
      "{n4}",
    ],
  },
];

export const SAMPLE_OUTLINE_BLOCKS: DocBlock[] = [
  { type: "heading", id: "outline-abs", level: 1, text: "摘要" },
  { type: "heading", id: "outline-h1-1", level: 1, text: "项目背景与建设目标" },
  { type: "heading", id: "outline-h2-1", level: 2, text: "业务现状与痛点" },
  { type: "heading", id: "outline-h3-1", level: 3, text: "核心流程瓶颈" },
  { type: "heading", id: "outline-h4-1", level: 4, text: "人工核对耗时分析" },
  { type: "heading", id: "outline-h2-2", level: 2, text: "总体技术路线" },
  { type: "heading", id: "outline-h1-2", level: 1, text: "实施方案与进度" },
  { type: "heading", id: "outline-ref", level: 1, text: "参考文献" },
];

export const SPECIMEN_HEADING_BLOCKS: DocBlock[] = [
  { type: "heading", id: "spec-h1", level: 1, text: "项目背景与目标" },
  { type: "heading", id: "spec-h2", level: 2, text: "核心技术路线" },
];

export const PAGE_SIZES: Record<string, { w: number; h: number }> = {
  A4: { w: 210, h: 297 },
  B5: { w: 176, h: 250 },
  Letter: { w: 215.9, h: 279.4 },
  A3: { w: 297, h: 420 },
};

export function areStringArraysEqual(
  a: readonly string[],
  b: readonly string[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function collectDraftTemplateColors(draft: StyleProfile): string[] {
  const raw: string[] = [];
  if (draft.colors) {
    raw.push(
      draft.colors.primary,
      draft.colors.accent,
      draft.colors.text,
      draft.colors.muted,
      draft.colors.border,
      draft.colors.tableHeaderBg,
      draft.colors.tableZebraBg,
      draft.colors.calloutBg
    );
  }
  for (const meta of ROLE_LABELS) {
    const spec = draft.typography[meta.key];
    if (spec?.color) raw.push(spec.color);
    if (spec?.backgroundColor) raw.push(spec.backgroundColor);
  }
  if (draft.table) {
    raw.push(
      draft.table.headerBg,
      draft.table.headerTextColor,
      draft.table.borderColor,
      draft.table.zebraBg
    );
  }
  return dedupeTemplateColors(raw);
}

export function buildMigrationPromptMeta(
  transitionDirection: "disable" | "enable" | null,
  solidifyPlan: {
    count: number;
    samples: { id: string; before: string; after: string }[];
    displayMap: Map<string, ComputedHeadingDisplay>;
  },
  stripPlan: ManualPrefixDetectionResult
): MigrationPromptMeta | null {
  if (transitionDirection === "disable" && solidifyPlan.count > 0) {
    const sampleHint = solidifyPlan.samples[0]
      ? `（如「${solidifyPlan.samples[0].before}」→「${solidifyPlan.samples[0].after}」）`
      : "";
    return {
      title: "是否将当前计算出的编号固化为标题文本？",
      inlineDesc: `当前 .od 文档共有 ${solidifyPlan.count} 个自动编号标题${sampleHint}。固化后关闭自动编号仍会保留现有编号文字。`,
      modalDesc: `当前 .od 文档共有 ${solidifyPlan.count} 个自动编号标题。关闭自动编号后，选择「固化」可将现有编号写入标题正文；选择「不固化」则保持纯文本标题。`,
      applyInlineLabel: "固化编号到标题文本（应用时执行）",
      skipInlineLabel: "不固化，保留纯标题文本",
      applyModalLabel: "固化编号并应用",
      skipModalLabel: "不固化直接应用",
      samples: solidifyPlan.samples,
    };
  }
  if (transitionDirection === "enable" && stripPlan.count > 0) {
    const sampleHint = stripPlan.samples[0]
      ? `（如「${stripPlan.samples[0].before}」→「${stripPlan.samples[0].after}」）`
      : "";
    return {
      title: "检测到手写编号前缀，是否自动剥离并交由样式统一管理编号？",
      inlineDesc: `当前 .od 文档中有 ${stripPlan.count} 个标题存在疑似手写前缀${sampleHint}，建议剥离以避免重复编号。`,
      modalDesc: `检测到当前 .od 文档中有 ${stripPlan.count} 个标题包含疑似手写编号前缀。建议自动剥离，避免与样式自动计算的编号叠加造成双重编号。`,
      applyInlineLabel: "自动剥离手写前缀（应用时执行）",
      skipInlineLabel: "保留原标题文本",
      applyModalLabel: "自动剥离并应用",
      skipModalLabel: "保留原文本直接应用",
      samples: stripPlan.samples,
    };
  }
  return null;
}

export function resolveStatusBadge(opts: {
  isNewDraft: boolean;
  isInstalledCustomDraft: boolean;
  isBuiltinDraft: boolean;
}): StatusBadgeMeta {
  if (opts.isNewDraft) {
    return {
      label: "新建草稿",
      className: "bg-[#FEF3C7] text-[#B45309] border border-[#FDE68A]",
    };
  }
  if (opts.isInstalledCustomDraft) {
    return {
      label: "已安装模板",
      className: "bg-[#E3F6EF] text-[#0E7A5F] border border-[#A7F3D0]",
    };
  }
  if (opts.isBuiltinDraft) {
    return {
      label: "内置预置",
      className:
        "bg-[#F2F4F7] text-[#475569] border border-[rgba(15,23,42,0.08)]",
    };
  }
  return {
    label: "文档内嵌快照",
    className: "bg-[#E0F2FE] text-[#0369A1] border border-[#BAE6FD]",
  };
}

export function buildToggleNumberingEnabled(
  prev: HeadingNumbering,
  enabled: boolean,
  lastActiveScheme: HeadingNumberingSchemeId
): { next: HeadingNumbering; nextLastActiveScheme: HeadingNumberingSchemeId } {
  if (!enabled) {
    const curScheme = resolveNumberingSchemeId(prev);
    return {
      next: {
        ...prev,
        enabled: false,
        schemeId: "none",
      },
      nextLastActiveScheme: curScheme !== "none" ? curScheme : lastActiveScheme,
    };
  }
  const restoredScheme =
    lastActiveScheme !== "none"
      ? lastActiveScheme
      : resolveNumberingSchemeId({ ...prev, enabled: true });
  const hasAnyPattern = [
    prev.h1Pattern,
    prev.h2Pattern,
    prev.h3Pattern,
    prev.h4Pattern,
  ].some((p) => p.trim().length > 0);
  const next: HeadingNumbering = {
    ...prev,
    enabled: true,
    schemeId: restoredScheme === "none" ? "custom" : restoredScheme,
    ...(hasAnyPattern
      ? {}
      : {
          h1Pattern: NUMBERING_LEVEL_META[0].defaultPattern,
          h2Pattern: NUMBERING_LEVEL_META[1].defaultPattern,
          h3Pattern: NUMBERING_LEVEL_META[2].defaultPattern,
          h4Pattern: NUMBERING_LEVEL_META[3].defaultPattern,
        }),
  };
  return { next, nextLastActiveScheme: lastActiveScheme };
}

export function buildSelectNumberingScheme(
  prev: HeadingNumbering,
  schemeId: HeadingNumberingSchemeId
): HeadingNumbering {
  const preset = NUMBERING_PRESET_SCHEMES.find((s) => s.id === schemeId);
  if (preset?.apply) {
    return {
      ...prev,
      ...preset.apply,
    };
  }
  const hasAnyPattern = [
    prev.h1Pattern,
    prev.h2Pattern,
    prev.h3Pattern,
    prev.h4Pattern,
  ].some((p) => p.trim().length > 0);
  return {
    ...prev,
    enabled: true,
    schemeId: "custom",
    ...(hasAnyPattern
      ? {}
      : {
          h1Pattern: NUMBERING_LEVEL_META[0].defaultPattern,
          h2Pattern: NUMBERING_LEVEL_META[1].defaultPattern,
          h3Pattern: NUMBERING_LEVEL_META[2].defaultPattern,
          h4Pattern: NUMBERING_LEVEL_META[3].defaultPattern,
        }),
  };
}

export function buildAddedUnnumberedTitles(
  prev: HeadingNumbering,
  rawText: string
): HeadingNumbering | null {
  const additions = parseUnnumberedTitlesText(rawText);
  if (additions.length === 0) return null;
  const current = prev.unnumberedTitles ?? [...DEFAULT_UNNUMBERED_TITLES];
  const existingKeys = new Set(
    current.map((t) => t.trim().replace(/\s+/g, "").toLowerCase())
  );
  const nextList = [...current];
  for (const item of additions) {
    const key = item.replace(/\s+/g, "").toLowerCase();
    if (!existingKeys.has(key)) {
      existingKeys.add(key);
      nextList.push(item);
    }
  }
  return { ...prev, unnumberedTitles: nextList };
}

export function prepareProfileForSaveAsTemplate(
  effectiveDraft: StyleProfile,
  isInstalledCustomDraft: boolean
): { prepared: StyleProfile; isUpdatingExisting: boolean } {
  const builtinMatch = BUILTIN_STYLE_PRESETS.find(
    (b) => b.id === effectiveDraft.id
  );
  const isBuiltinId = Boolean(builtinMatch);
  const isUpdatingExisting = isInstalledCustomDraft && !isBuiltinId;
  const trimmedName = effectiveDraft.name.trim() || "自定义样式模板";
  const sanitizedCustomId =
    effectiveDraft.id
      .trim()
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 96) || `custom-${Date.now().toString(36)}`;
  const prepared: StyleProfile = isBuiltinId
    ? {
        ...cloneStyleProfile(effectiveDraft),
        id: `custom-${Date.now().toString(36)}`,
        name:
          trimmedName === builtinMatch?.name && !trimmedName.endsWith("(自定义)")
            ? `${trimmedName} (自定义)`
            : trimmedName,
        category: "custom",
      }
    : {
        ...cloneStyleProfile(effectiveDraft),
        id: sanitizedCustomId,
        name: trimmedName,
        category: effectiveDraft.category || "custom",
      };
  return { prepared, isUpdatingExisting };
}

export interface ExportLeakRiskSummary {
  prefixSuffixItems: TemplateLeakTextItem[];
  headerFooterItems: TemplateLeakTextItem[];
  embeddedImages: TemplateLeakImageItem[];
  metadataItems: TemplateLeakDocPropItem[];
  totalRisks: number;
}

export function summarizeExportLeakRisks(
  report: TemplateLeakAuditReport
): ExportLeakRiskSummary {
  const prefixSuffixItems = report.fixedZoneTexts.filter(
    (item) => item.zone === "prefix" || item.zone === "suffix"
  );
  const headerFooterItems = report.fixedZoneTexts.filter(
    (item) => item.zone === "header" || item.zone === "footer"
  );
  const embeddedImages = report.embeddedImages;

  const metadataItems: TemplateLeakDocPropItem[] = [
    ...(report.docPropsItems ?? []),
  ];
  const seenCustomKeys = new Set(
    metadataItems
      .filter((d) => d.part === "docProps/custom.xml")
      .map((d) => d.key)
  );
  for (const prop of report.customProperties) {
    if ((!prop.referencedByField || Boolean(prop.valuePreview)) && !seenCustomKeys.has(prop.name)) {
      seenCustomKeys.add(prop.name);
      metadataItems.push({
        part: "docProps/custom.xml",
        key: prop.name,
        value: prop.valuePreview ?? "(未引用自定义属性)",
      });
    }
  }

  return {
    prefixSuffixItems,
    headerFooterItems,
    embeddedImages,
    metadataItems,
    totalRisks:
      prefixSuffixItems.length +
      headerFooterItems.length +
      embeddedImages.length +
      metadataItems.length,
  };
}
