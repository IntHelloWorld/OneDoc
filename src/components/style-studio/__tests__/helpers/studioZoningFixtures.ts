import { studioChildren } from "./studioChildren";
import {
  BUILTIN_STYLE_PRESETS,
  cloneStyleProfile,
} from "../../../../presets/stylePresets";
import type {
  DotxTemplateEntry,
  StyleProfile,
  TemplateLeakAuditReport,
} from "../../../../types/style";
import type {
  DocxBodyStructureReport,
  StudioDraftSessionInfo,
} from "../../../../types/studioCompare";

export function makeStructureReport(): DocxBodyStructureReport {
  return {
    totalTopLevelChildren: 5,
    children: studioChildren(["红头与标题", "目录", "第1章 绪论", "正文", "附注"], { 1: { containsToc: true } }),
    existingSlotChildIndices: [],
    groups: [
      { groupId: "g-cover", kind: "cover", title: "红头与标题", previewText: "关于印发专项工作通知", range: { startChildIdx: 0, endChildIdxExclusive: 1 }, childCount: 1, anchorBlockId: "odp1", containsToc: false, hasSectionBreak: false, hasPageBreak: false },
      { groupId: "g-toc", kind: "toc", title: "目录", previewText: "目录 TOC", range: { startChildIdx: 1, endChildIdxExclusive: 2 }, childCount: 1, anchorBlockId: "odp2", containsToc: true, hasSectionBreak: false, hasPageBreak: false },
      { groupId: "g-body", kind: "heading_section", title: "第1章 绪论", previewText: "第1章 绪论及实施范围", range: { startChildIdx: 2, endChildIdxExclusive: 5 }, childCount: 3, anchorBlockId: "odp3", headingLevel: 1, containsToc: false, hasSectionBreak: false, hasPageBreak: false },
    ],
    cutBoundaries: [
      { cutIdx: 0, allowed: true, anchorBlockId: "odp1" },
      { cutIdx: 1, allowed: true, anchorBlockId: "odp2" },
      { cutIdx: 2, allowed: true, anchorBlockId: "odp3" },
      { cutIdx: 3, allowed: true, anchorBlockId: "odp4" },
      { cutIdx: 4, allowed: false, anchorBlockId: "odp5", disabledReason: "Inside table" },
      { cutIdx: 5, allowed: true },
    ],
    tocNotices: [{ code: "StaleToc", message: "检测到 Word 原文包含目录域 (TOC)，建议纳入正文区并重建 <od-toc/>。", range: { startChildIdx: 1, endChildIdxExclusive: 2 }, anchorBlockId: "odp2" }],
    fieldsSummary: { totalCount: 2, placeholderKeys: ["client"], docpropertyKeys: ["dept"], corePropertyKeys: [], fields: [] },
    warnings: [],
  };
}

export function makeSavedEntry(id = "tpl-zoning-1", name = "政务标准模板"): DotxTemplateEntry {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  profile.id = id;
  profile.name = name;
  return {
    id,
    name,
    description: "智能分区提取模板",
    category: "gov",
    shellHash: "hash-zoning-v1",
    templateRevision: "rev-zoning-1",
    sourceKind: "external_dotx",
    profile,
    roleMap: { body: "Normal", h1: "Heading1" },
    fonts: ["仿宋"],
    warnings: [],
    slotMeta: { kind: "userSelectedRange", prefixFlow: "inlineFlow", suffixFlow: "inlineFlow", hasPrefix: true, hasSuffix: false, slotSectionIndex: 0 },
    fields: [],
  };
}

export function makeSessionInfo(): StudioDraftSessionInfo {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  return {
    fieldRevision: 0, sessionId: "studio-sess-1",
    sourceFilePath: "C:\\ws\\source.docx",
    sourceRenderPath: "C:\\sessions\\studio-1\\normalized-source.docx",
    sourceDocKey: "src:studio-1",
    draftDocKey: "od:studio-draft-1",
    sourceKind: "docx",
    dotxNormalizedInMemory: false,
    convertedFromLegacy: false,
    profile,
    roleMap: { body: "Normal", h1: "Heading1" },
    slotMeta: { kind: "userSelectedRange", prefixFlow: "inlineFlow", suffixFlow: "inlineFlow", hasPrefix: true, hasSuffix: false, slotSectionIndex: 0 },
    importedDoc: {
      id: "studio-draft-doc",
      title: "政务标准模板",
      styleProfileId: profile.id,
      updatedAt: "2026-01-01T00:00:00Z",
      blocks: [
        { type: "title", id: "t1", text: "关于印发专项工作通知" },
        { type: "heading", id: "h1", level: 1, text: "第1章 绪论" },
        { type: "paragraph", id: "p1", runs: [{ text: "正文内容" }] },
      ],
    },
    conversionDiagnostics: [],
    anchorMappings: [
      { sourceAnchorId: "odp2", draftBlockId: "odp2", blockType: "toc", label: "目录", sourceTopLevelIndex: 1, isPrefixFixed: true },
      { sourceAnchorId: "odp3", draftBlockId: "h1", blockType: "heading", label: "第1章 绪论", sourceTopLevelIndex: 2, isPrefixFixed: false },
    ],
    warnings: [],
  };
}

export function makeAuditReport(): TemplateLeakAuditReport {
  return { fixedZoneTexts: [], embeddedImages: [], outlineHeadings: [], customProperties: [], sanitizationNotices: [], headerFooterLock: { locked: false, lockedParts: [], reasons: [] } };
}

export function makeOdSaveResult(path: string, doc: import("../../../../types/document").DocDocument, tpl: StyleProfile) {
  return {
    path,
    manifest: { format: "onedoc-document", schemaVersion: 1, docId: doc.id, title: doc.title, templateId: tpl.id, templateName: tpl.name, templateHash: "hash-zoning-v1", updatedAt: "2026-01-01T00:00:00Z" },
    docXml: "<od-doc/>", document: doc, assets: {}, assetsWritten: 0, assetsRemoved: 0, warnings: [],
  };
}
