import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CopyPlus,
  Download,
  Eye,
  FileText,
  FileUp,
  FolderInput,
  Hash,
  Info,
  Layers,
  LayoutGrid,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Type,
  X,
} from "lucide-react";
import { ColorPickerField } from "./common/ColorPickerField";
import { dedupeTemplateColors } from "../presets/colorPalette";
import {
  BUILTIN_STYLE_PRESETS,
  CHINESE_FONT_SIZES,
  COMMON_EN_FONTS,
  COMMON_ZH_FONTS,
  DEFAULT_UNNUMBERED_TITLES,
  cloneStyleProfile,
} from "../presets/stylePresets";
import {
  NON_NUMBERED_HEADING_RE,
  computeHeadingDisplay,
  computeHeadingNumbers,
  formatHeadingNumberByPattern,
  isHeadingLevelManaged,
  stripAutoNumberingPrefix,
  type ComputedHeadingDisplay,
} from "../lib/headingNumbering";
import { buildFontFamily, specToCss } from "../lib/styleCssMapper";
import {
  diffStyleToOverrides,
  getStylePointerLabel,
  validateStyleProfile,
} from "../lib/styleOverrides";
import { useAppStore } from "../store/useAppStore";
import type { DocBlock } from "../types/document";
import type {
  HeadingNumbering,
  HeadingNumberingSchemeId,
  StyleProfile,
  TextStyleSpec,
  TypographySet,
} from "../types/style";

type StudioTab = "page" | "typography" | "numbering";
type TypographyRole = keyof TypographySet;
type LevelPatternKey =
  | "h1Pattern"
  | "h2Pattern"
  | "h3Pattern"
  | "h4Pattern";

const IDENTITY_OVERRIDE_POINTERS = new Set([
  "/id",
  "/name",
  "/description",
  "/category",
  "/schemaVersion",
]);

const ROLE_LABELS: {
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

const NUMBERING_LEVEL_META: {
  key: LevelPatternKey;
  level: 1 | 2 | 3 | 4;
  label: string;
  short: string;
  defaultPattern: string;
  tokens: string[];
}[] = [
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

const NUMBERING_PRESET_SCHEMES: {
  id: HeadingNumberingSchemeId;
  label: string;
  preview: string;
  apply?: Pick<
    HeadingNumbering,
    | "enabled"
    | "schemeId"
    | "h1Pattern"
    | "h2Pattern"
    | "h3Pattern"
    | "h4Pattern"
    | "suffix"
  >;
}[] = [
  {
    id: "none",
    label: "无编号",
    preview: "自由标题 · 不自动编号",
  },
  {
    id: "gov",
    label: "公文体",
    preview: "一、（一）1.（1）",
    apply: {
      enabled: true,
      schemeId: "gov",
      h1Pattern: "{zh1}、",
      h2Pattern: "（{zh2}）",
      h3Pattern: "{n3}.",
      h4Pattern: "（{n4}）",
      suffix: "none",
    },
  },
  {
    id: "academic",
    label: "学术体",
    preview: "1 / 1.1 / 1.1.1 / 1.1.1.1",
    apply: {
      enabled: true,
      schemeId: "academic",
      h1Pattern: "{n1} ",
      h2Pattern: "{n1}.{n2} ",
      h3Pattern: "{n1}.{n2}.{n3} ",
      h4Pattern: "{n1}.{n2}.{n3}.{n4} ",
      suffix: "space",
    },
  },
  {
    id: "chapter",
    label: "章节体",
    preview: "第一章 / 第一节 / 一、 / （一）",
    apply: {
      enabled: true,
      schemeId: "chapter",
      h1Pattern: "第{zh1}章 ",
      h2Pattern: "第{zh2}节 ",
      h3Pattern: "{zh3}、",
      h4Pattern: "（{zh4}）",
      suffix: "none",
    },
  },
  {
    id: "custom",
    label: "自定义",
    preview: "自由组合各级模板与间隔",
  },
];

const SAMPLE_OUTLINE_BLOCKS: DocBlock[] = [
  { type: "heading", id: "outline-abs", level: 1, text: "摘要" },
  { type: "heading", id: "outline-h1-1", level: 1, text: "项目背景与建设目标" },
  { type: "heading", id: "outline-h2-1", level: 2, text: "业务现状与痛点" },
  { type: "heading", id: "outline-h3-1", level: 3, text: "核心流程瓶颈" },
  { type: "heading", id: "outline-h4-1", level: 4, text: "人工核对耗时分析" },
  { type: "heading", id: "outline-h2-2", level: 2, text: "总体技术路线" },
  { type: "heading", id: "outline-h1-2", level: 1, text: "实施方案与进度" },
  { type: "heading", id: "outline-ref", level: 1, text: "参考文献" },
];

const SPECIMEN_HEADING_BLOCKS: DocBlock[] = [
  { type: "heading", id: "spec-h1", level: 1, text: "项目背景与目标" },
  { type: "heading", id: "spec-h2", level: 2, text: "核心技术路线" },
];

function resolveNumberingSchemeId(
  numbering: HeadingNumbering
): HeadingNumberingSchemeId {
  if (!numbering.enabled) return "none";
  if (numbering.schemeId === "custom") return "custom";
  const p1 = numbering.h1Pattern.trim();
  const p2 = numbering.h2Pattern.trim();
  const p3 = numbering.h3Pattern.trim();
  const p4 = numbering.h4Pattern.trim();
  const effSuffix = resolveNumberingSuffix(numbering);
  for (const preset of NUMBERING_PRESET_SCHEMES) {
    if (!preset.apply) continue;
    if (
      p1 === preset.apply.h1Pattern.trim() &&
      p2 === preset.apply.h2Pattern.trim() &&
      p3 === preset.apply.h3Pattern.trim() &&
      p4 === preset.apply.h4Pattern.trim() &&
      (preset.apply.suffix === undefined || effSuffix === preset.apply.suffix) &&
      (!numbering.schemeId || numbering.schemeId === preset.id)
    ) {
      return preset.id;
    }
  }
  return "custom";
}

const BARE_TOKEN_SUFFIX_RE = /\{(?:n|zh)[1-4]\}$/;

function endsWithBareNumberToken(pattern: string): boolean {
  return pattern.length > 0 && BARE_TOKEN_SUFFIX_RE.test(pattern);
}

function sanitizeBareNumberPattern(pattern: string): {
  value: string;
  padded: boolean;
} {
  if (!endsWithBareNumberToken(pattern)) {
    return { value: pattern, padded: false };
  }
  return { value: `${pattern} `, padded: true };
}

function sanitizeNumberingPatternsOnCommit(
  numbering: HeadingNumbering
): HeadingNumbering {
  if (!numbering.enabled) return numbering;
  const h1 = sanitizeBareNumberPattern(numbering.h1Pattern);
  const h2 = sanitizeBareNumberPattern(numbering.h2Pattern);
  const h3 = sanitizeBareNumberPattern(numbering.h3Pattern);
  const h4 = sanitizeBareNumberPattern(numbering.h4Pattern);
  const anyPadded = h1.padded || h2.padded || h3.padded || h4.padded;
  if (!anyPadded) return numbering;
  const hasSingleBarePadded =
    (h1.padded && /^\{(?:n|zh)[1-4]\}\s$/.test(h1.value)) ||
    (h2.padded && /^\{(?:n|zh)[1-4]\}\s$/.test(h2.value)) ||
    (h3.padded && /^\{(?:n|zh)[1-4]\}\s$/.test(h3.value)) ||
    (h4.padded && /^\{(?:n|zh)[1-4]\}\s$/.test(h4.value));
  return {
    ...numbering,
    h1Pattern: h1.value,
    h2Pattern: h2.value,
    h3Pattern: h3.value,
    h4Pattern: h4.value,
    ...(hasSingleBarePadded && numbering.suffix === "none"
      ? { suffix: "space" as const }
      : {}),
  };
}

function resolveNumberingSuffix(numbering: HeadingNumbering): "none" | "space" {
  if (numbering.suffix === "space" || numbering.suffix === "none") {
    return numbering.suffix;
  }
  const hasTrailingSpace = [
    numbering.h1Pattern,
    numbering.h2Pattern,
    numbering.h3Pattern,
    numbering.h4Pattern,
  ].some((p) => p.trim().length > 0 && /\s$/.test(p));
  return hasTrailingSpace ? "space" : "none";
}

function areStringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function parseUnnumberedTitlesText(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of raw.split(/[,，;；\r\n]+/)) {
    const clean = token.trim();
    if (!clean) continue;
    const key = clean.replace(/\s+/g, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function isUnnumberedH1Title(
  cleanText: string,
  numbering: HeadingNumbering
): boolean {
  const trimmed = cleanText.trim();
  if (!trimmed) return false;
  if (numbering.unnumberedTitles === undefined) {
    return NON_NUMBERED_HEADING_RE.test(trimmed);
  }
  const normTitle = trimmed.replace(/\s+/g, " ").toLowerCase();
  const compactTitle = trimmed.replace(/\s+/g, "").toLowerCase();
  for (const rawEntry of numbering.unnumberedTitles) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const normEntry = entry.replace(/\s+/g, " ").toLowerCase();
    const compactEntry = entry.replace(/\s+/g, "").toLowerCase();
    if (normTitle === normEntry || compactTitle === compactEntry) return true;
    if (
      compactEntry === "摘要" &&
      /^(?:中英文|中文|英文|内容)?摘\s*要$/i.test(trimmed)
    ) {
      return true;
    }
    if (
      compactEntry === "附录" &&
      /^附\s*录(?:\s*[A-Za-z\d一二三四五六七八九十]+)?(?:\s*[:：].*)?$/i.test(
        trimmed
      )
    ) {
      return true;
    }
    if (
      compactEntry === "附件" &&
      /^附\s*件(?:\s*\d+)?(?:\s*[:：].*)?$/i.test(trimmed)
    ) {
      return true;
    }
    if (
      compactEntry === "appendix" &&
      /^appendix(?:\s+[A-Za-z\d]+)?(?:\s*[:：].*)?$/i.test(trimmed)
    ) {
      return true;
    }
  }
  return false;
}

interface ManualPrefixDetectionResult {
  count: number;
  hitsById: Map<string, { prefix: string; cleanText: string }>;
  samples: { id: string; before: string; after: string }[];
}

function detectManualHeadingPrefixes(
  blocks: DocBlock[],
  targetNumbering: HeadingNumbering
): ManualPrefixDetectionResult {
  const hitsById = new Map<string, { prefix: string; cleanText: string }>();
  const samples: { id: string; before: string; after: string }[] = [];
  if (!targetNumbering.enabled) {
    return { count: 0, hitsById, samples };
  }

  let inUnnumberedH1 = false;

  for (const b of blocks) {
    if (b.type !== "heading") continue;
    if (b.numbered === false) {
      if (b.level === 1) inUnnumberedH1 = true;
      continue;
    }

    const managed = isHeadingLevelManaged(b.level, targetNumbering);
    const stripped = managed
      ? stripAutoNumberingPrefix(b.text, b.level, targetNumbering, {
          allowGenericSafe: true,
        })
      : { stripped: false, text: b.text };

    const strippedClean = stripped.stripped
      ? stripped.text.trimStart()
      : b.text;

    if (b.level === 1) {
      if (b.numbered !== true && isUnnumberedH1Title(strippedClean, targetNumbering)) {
        inUnnumberedH1 = true;
        continue;
      }
      inUnnumberedH1 = false;
    } else if (inUnnumberedH1) {
      continue;
    }

    if (!managed) continue;

    if (stripped.stripped && strippedClean.length > 0) {
      const prefix = `${b.numPrefix ?? ""}${stripped.prefix ?? ""}`;
      hitsById.set(b.id, { prefix, cleanText: strippedClean });
      if (samples.length < 3) {
        samples.push({
          id: b.id,
          before: `${b.numPrefix ?? ""}${b.text}`,
          after: strippedClean,
        });
      }
    } else if (b.numPrefix) {
      hitsById.set(b.id, { prefix: b.numPrefix, cleanText: b.text });
      if (samples.length < 3) {
        samples.push({
          id: b.id,
          before: `${b.numPrefix}${b.text}`,
          after: b.text,
        });
      }
    }
  }

  return { count: hitsById.size, hitsById, samples };
}

function applySolidifiedHeadingNumbers(
  blocks: DocBlock[],
  displayMap: Map<string, ComputedHeadingDisplay>
): { blocks: DocBlock[]; changedCount: number } {
  let changedCount = 0;
  const nextBlocks = blocks.map((b) => {
    if (b.type !== "heading") return b;
    const entry = displayMap.get(b.id);
    if (!entry || !entry.prefix) return b;
    const solidifiedText = `${entry.prefix}${entry.text}`;
    if (b.text === solidifiedText && b.numPrefix === undefined) {
      return b;
    }
    changedCount++;
    const { numPrefix: _omit, ...rest } = b;
    return {
      ...rest,
      text: solidifiedText,
    };
  });
  return { blocks: nextBlocks, changedCount };
}

function applyStrippedHeadingPrefixes(
  blocks: DocBlock[],
  hitsById: Map<string, { prefix: string; cleanText: string }>
): { blocks: DocBlock[]; changedCount: number } {
  let changedCount = 0;
  const nextBlocks = blocks.map((b) => {
    if (b.type !== "heading") return b;
    const hit = hitsById.get(b.id);
    if (!hit) return b;
    if (b.text === hit.cleanText && b.numPrefix === undefined) {
      return b;
    }
    changedCount++;
    const { numPrefix: _omit, ...rest } = b;
    return {
      ...rest,
      text: hit.cleanText,
    };
  });
  return { blocks: nextBlocks, changedCount };
}

const PAGE_SIZES: Record<string, { w: number; h: number }> = {
  A4: { w: 210, h: 297 },
  B5: { w: 176, h: 250 },
  Letter: { w: 215.9, h: 279.4 },
  A3: { w: 297, h: 420 },
};

const FIELD_INPUT =
  "w-full px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 transition-all select-text";

const FIELD_SELECT =
  "w-full px-2.5 py-1.5 text-xs text-zinc-900 bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 transition-all cursor-pointer";

function UnitNumberInput({
  value,
  step = 1,
  unit,
  onChange,
}: {
  value: number;
  step?: number | string;
  unit: string;
  onChange: (next: number) => void;
}) {
  return (
    <div className="flex items-center bg-white border border-zinc-200/90 rounded-lg focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-500/10 transition-all overflow-hidden">
      <input
        type="number"
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full min-w-0 px-2.5 py-1.5 text-xs text-zinc-900 tabular-nums outline-none bg-transparent"
      />
      <span className="px-2 py-1.5 text-[10.5px] font-medium text-zinc-400 bg-zinc-50/90 border-l border-zinc-200/60 select-none shrink-0">
        {unit}
      </span>
    </div>
  );
}

export function StyleStudioModal() {
  const open = useAppStore((s) => s.styleStudioOpen);
  const setOpen = useAppStore((s) => s.setStyleStudioOpen);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const customStyles = useAppStore((s) => s.customStyles);
  const pendingStyleAnalysis = useAppStore((s) => s.pendingStyleAnalysis);
  const activeFileKind = useAppStore((s) => s.activeFileKind);
  const activeDoc = useAppStore((s) => s.document);

  const switchDocumentTemplate = useAppStore((s) => s.switchDocumentTemplate);
  const applyStyleToCurrentDoc = useAppStore((s) => s.applyStyleToCurrentDoc);
  const saveStyleProfile = useAppStore((s) => s.saveStyleProfile);
  const deleteCustomStyle = useAppStore((s) => s.deleteCustomStyle);
  const importStyleOdsDialog = useAppStore((s) => s.importStyleOdsDialog);
  const exportStyleOdsDialog = useAppStore((s) => s.exportStyleOdsDialog);
  const startAnalyzeDocxForStyle = useAppStore(
    (s) => s.startAnalyzeDocxForStyle
  );
  const updateDocument = useAppStore((s) => s.updateDocument);
  const showToast = useAppStore((s) => s.showToast);

  // Local modal state — NEVER mutates the background document until explicit Apply/Save
  const [initialActiveStyle, setInitialActiveStyle] = useState<StyleProfile>(
    () => cloneStyleProfile(useAppStore.getState().getActiveStyle())
  );
  const [baseTemplate, setBaseTemplate] = useState<StyleProfile>(() =>
    cloneStyleProfile(useAppStore.getState().templateSnapshot)
  );
  const [draft, setDraft] = useState<StyleProfile>(() =>
    cloneStyleProfile(useAppStore.getState().getActiveStyle())
  );
  const [isNewDraft, setIsNewDraft] = useState(false);
  const [switchedTemplateId, setSwitchedTemplateId] = useState<string | null>(
    null
  );

  const [tab, setTab] = useState<StudioTab>("typography");
  const [role, setRole] = useState<TypographyRole>("body");
  const [analyzingDocx, setAnalyzingDocx] = useState(false);
  const [importingOds, setImportingOds] = useState(false);
  const [exportingOds, setExportingOds] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Numbering UI & switch-guidance state
  const [unnumberedInput, setUnnumberedInput] = useState("");
  const [unnumberedBatchMode, setUnnumberedBatchMode] = useState(false);
  const [unnumberedBatchText, setUnnumberedBatchText] = useState("");
  const [headingMigrationChoice, setHeadingMigrationChoice] = useState<
    "apply" | "skip" | null
  >(null);
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);
  const [pendingSubmitAction, setPendingSubmitAction] = useState<
    "apply_doc" | "save_ods" | null
  >(null);

  const lastActiveSchemeRef = useRef<HeadingNumberingSchemeId>("custom");
  const lastLevelPatternsRef = useRef<Partial<Record<LevelPatternKey, string>>>(
    {}
  );
  const patternInputRefs = useRef<
    Partial<Record<LevelPatternKey, HTMLInputElement | null>>
  >({});

  // Track extraction completion while modal is open so newly extracted .ods can be previewed cleanly
  const prevAnalysisModeRef = useRef<"extract" | "convert" | null>(null);
  const customIdsBeforeExtractRef = useRef<Set<string>>(new Set());

  const syncModalDraftSelection = (
    nextBase: StyleProfile,
    nextDraft: StyleProfile,
    opts: { isNew: boolean; switchedId: string | null }
  ) => {
    setBaseTemplate(cloneStyleProfile(nextBase));
    setDraft(cloneStyleProfile(nextDraft));
    setIsNewDraft(opts.isNew);
    setSwitchedTemplateId(opts.switchedId);
    setHeadingMigrationChoice(null);
    setUnnumberedBatchMode(false);
    setUnnumberedInput("");
    lastLevelPatternsRef.current = {};
    const resolved = resolveNumberingSchemeId(nextDraft.numbering);
    if (resolved !== "none") {
      lastActiveSchemeRef.current = resolved;
    }
  };

  // Initialize draft strictly when modal transitions from closed -> open
  useEffect(() => {
    if (!open) return;
    const state = useAppStore.getState();
    const active = cloneStyleProfile(state.getActiveStyle());
    setInitialActiveStyle(cloneStyleProfile(active));
    syncModalDraftSelection(state.templateSnapshot, active, {
      isNew: false,
      switchedId: null,
    });
    setConfirmModalOpen(false);
    setPendingSubmitAction(null);
  }, [open]);

  // If user ran DOCX extraction from inside StyleStudioModal and confirmed it in StyleRoleMappingModal,
  // load the newly installed .ods into the modal draft preview (still without mutating main doc).
  useEffect(() => {
    if (!open) {
      prevAnalysisModeRef.current = null;
      return;
    }
    const prevMode = prevAnalysisModeRef.current;
    const curMode = pendingStyleAnalysis?.mode ?? null;
    if (curMode === "extract" && prevMode !== "extract") {
      customIdsBeforeExtractRef.current = new Set(
        customStyles.map((s) => s.id)
      );
    } else if (prevMode === "extract" && curMode === null) {
      const added = customStyles.find(
        (s) => !customIdsBeforeExtractRef.current.has(s.id)
      );
      if (added) {
        syncModalDraftSelection(added, added, {
          isNew: false,
          switchedId: added.id,
        });
      }
    }
    prevAnalysisModeRef.current = curMode;
  }, [open, pendingStyleAnalysis, customStyles]);

  // Escape closes confirm modal first, otherwise closes StyleStudioModal ONLY when StyleRoleMappingModal is not stacked on top
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (useAppStore.getState().pendingStyleAnalysis) return;
        if (confirmModalOpen) {
          setConfirmModalOpen(false);
          setPendingSubmitAction(null);
          return;
        }
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, confirmModalOpen, setOpen]);

  // Collect & deduplicate palette colors from current draft typography + colors + table
  const templateColors = useMemo(() => {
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
  }, [draft]);

  // Live numbering computations (outline tree & specimen preview)
  const sampleOutlineNumbers = useMemo(
    () => computeHeadingNumbers(SAMPLE_OUTLINE_BLOCKS, draft.numbering),
    [draft.numbering]
  );

  const specimenHeadingNumbers = useMemo(
    () => computeHeadingNumbers(SPECIMEN_HEADING_BLOCKS, draft.numbering),
    [draft.numbering]
  );

  // Detect auto-numbering on <-> off transitions for .od documents
  const transitionDirection: "disable" | "enable" | null = useMemo(() => {
    if (activeFileKind !== "od") return null;
    const initialEnabled = initialActiveStyle.numbering.enabled;
    const draftEnabled = draft.numbering.enabled;
    if (initialEnabled && !draftEnabled) return "disable";
    if (!initialEnabled && draftEnabled) return "enable";
    return null;
  }, [activeFileKind, initialActiveStyle.numbering.enabled, draft.numbering.enabled]);

  useEffect(() => {
    setHeadingMigrationChoice(null);
    setConfirmModalOpen(false);
    setPendingSubmitAction(null);
  }, [transitionDirection]);

  const solidifyPlan = useMemo(() => {
    if (transitionDirection !== "disable") {
      return {
        count: 0,
        samples: [] as { id: string; before: string; after: string }[],
        displayMap: new Map<string, ComputedHeadingDisplay>(),
      };
    }
    const displayMap = computeHeadingDisplay(
      activeDoc.blocks,
      initialActiveStyle.numbering
    );
    const samples: { id: string; before: string; after: string }[] = [];
    let count = 0;
    for (const b of activeDoc.blocks) {
      if (b.type !== "heading") continue;
      const entry = displayMap.get(b.id);
      if (entry && entry.prefix) {
        count++;
        if (samples.length < 3) {
          samples.push({
            id: b.id,
            before: b.text,
            after: `${entry.prefix}${entry.text}`,
          });
        }
      }
    }
    return { count, samples, displayMap };
  }, [transitionDirection, activeDoc.blocks, initialActiveStyle.numbering]);

  const stripPlan = useMemo<ManualPrefixDetectionResult>(() => {
    if (transitionDirection !== "enable") {
      return { count: 0, hitsById: new Map(), samples: [] };
    }
    return detectManualHeadingPrefixes(activeDoc.blocks, draft.numbering);
  }, [transitionDirection, activeDoc.blocks, draft.numbering]);

  // Compute overrides relative to current baseTemplate (excluding identity fields)
  const effectiveOverrideEntries = useMemo(() => {
    const raw = diffStyleToOverrides(baseTemplate, draft);
    return Object.entries(raw).filter(
      ([ptr, val]) => !IDENTITY_OVERRIDE_POINTERS.has(ptr) && val !== undefined
    );
  }, [baseTemplate, draft]);

  const overrideCount = effectiveOverrideEntries.length;

  const overrideTooltip = useMemo(() => {
    if (overrideCount === 0) return "";
    const labels = effectiveOverrideEntries
      .slice(0, 6)
      .map(([ptr]) => getStylePointerLabel(ptr));
    const suffix =
      overrideCount > 6 ? ` 等共 ${overrideCount} 项` : "";
    return `相对「${baseTemplate.name}」已微调：${labels.join("、")}${suffix}`;
  }, [effectiveOverrideEntries, overrideCount, baseTemplate.name]);

  const validationError = useMemo(() => validateStyleProfile(draft), [draft]);

  const migrationPromptMeta = useMemo(() => {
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
  }, [transitionDirection, solidifyPlan, stripPlan]);

  const hasMigrationWork = migrationPromptMeta !== null;

  if (!open) return null;

  const isBuiltinBase = BUILTIN_STYLE_PRESETS.some(
    (b) => b.id === baseTemplate.id
  );
  const isInstalledCustomBase = customStyles.some(
    (s) => s.id === baseTemplate.id
  );
  const isInstalledCustomDraft =
    !isNewDraft && customStyles.some((s) => s.id === draft.id);
  const isBuiltinDraft =
    !isNewDraft && BUILTIN_STYLE_PRESETS.some((b) => b.id === draft.id);
  const hasEmbeddedSnapshotOnly =
    !BUILTIN_STYLE_PRESETS.some((b) => b.id === templateSnapshot.id) &&
    !customStyles.some((s) => s.id === templateSnapshot.id);

  const isPreviewingDifferentTemplate =
    switchedTemplateId !== null && switchedTemplateId !== templateSnapshot.id;

  const hasMetadataEdits =
    draft.name !== baseTemplate.name ||
    draft.description !== baseTemplate.description;

  const canResetToBase = overrideCount > 0 || (!isNewDraft && hasMetadataEdits);

  const activeRoleSpec = draft.typography[role];
  const activeRoleMeta = ROLE_LABELS.find((x) => x.key === role);
  const activeSchemeId = resolveNumberingSchemeId(draft.numbering);
  const activeSuffix = resolveNumberingSuffix(draft.numbering);
  const activeUnnumberedTitles =
    draft.numbering.unnumberedTitles ?? DEFAULT_UNNUMBERED_TITLES;
  const isDefaultUnnumberedList = areStringArraysEqual(
    activeUnnumberedTitles,
    DEFAULT_UNNUMBERED_TITLES
  );

  const updateSpec = (patch: Partial<TextStyleSpec>) => {
    setDraft((prev) => ({
      ...prev,
      typography: {
        ...prev.typography,
        [role]: {
          ...prev.typography[role],
          ...patch,
        },
      },
    }));
  };

  const updateNumbering = (
    updater: (prev: HeadingNumbering) => HeadingNumbering
  ) => {
    setDraft((prev) => {
      const nextNum = updater(prev.numbering);
      const nextScheme = resolveNumberingSchemeId(nextNum);
      if (nextScheme !== "none") {
        lastActiveSchemeRef.current = nextScheme;
      }
      return {
        ...prev,
        numbering: nextNum,
      };
    });
  };

  const handleToggleNumberingEnabled = (enabled: boolean) => {
    updateNumbering((prev) => {
      if (!enabled) {
        const curScheme = resolveNumberingSchemeId(prev);
        if (curScheme !== "none") {
          lastActiveSchemeRef.current = curScheme;
        }
        return {
          ...prev,
          enabled: false,
          schemeId: "none",
        };
      }
      const restoredScheme =
        lastActiveSchemeRef.current !== "none"
          ? lastActiveSchemeRef.current
          : resolveNumberingSchemeId({ ...prev, enabled: true });
      const hasAnyPattern = [
        prev.h1Pattern,
        prev.h2Pattern,
        prev.h3Pattern,
        prev.h4Pattern,
      ].some((p) => p.trim().length > 0);
      return {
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
    });
  };

  const handleSelectNumberingScheme = (schemeId: HeadingNumberingSchemeId) => {
    if (schemeId === "none") {
      handleToggleNumberingEnabled(false);
      return;
    }
    const preset = NUMBERING_PRESET_SCHEMES.find((s) => s.id === schemeId);
    if (preset?.apply) {
      const applySpec = preset.apply;
      updateNumbering((prev) => ({
        ...prev,
        ...applySpec,
      }));
      return;
    }
    // Custom scheme
    updateNumbering((prev) => {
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
    });
  };

  const handleToggleLevelParticipate = (
    meta: (typeof NUMBERING_LEVEL_META)[number],
    participate: boolean
  ) => {
    updateNumbering((prev) => {
      if (!participate) {
        if (prev[meta.key].trim()) {
          lastLevelPatternsRef.current[meta.key] = prev[meta.key];
        }
        return {
          ...prev,
          enabled: true,
          schemeId: "custom",
          [meta.key]: "",
        };
      }
      const restored =
        lastLevelPatternsRef.current[meta.key] || meta.defaultPattern;
      return {
        ...prev,
        enabled: true,
        schemeId: "custom",
        [meta.key]: restored,
      };
    });
  };

  const handleInsertLevelToken = (key: LevelPatternKey, token: string) => {
    const inputEl = patternInputRefs.current[key];
    const current = draft.numbering[key];
    let nextVal = `${current}${token}`;
    let caretPos = nextVal.length;

    if (
      inputEl &&
      typeof inputEl.selectionStart === "number" &&
      typeof inputEl.selectionEnd === "number"
    ) {
      const start = inputEl.selectionStart;
      const end = inputEl.selectionEnd;
      nextVal = current.slice(0, start) + token + current.slice(end);
      caretPos = start + token.length;
    }

    updateNumbering((prev) => ({
      ...prev,
      enabled: true,
      schemeId: "custom",
      [key]: nextVal,
    }));

    if (inputEl) {
      requestAnimationFrame(() => {
        inputEl.focus();
        inputEl.setSelectionRange(caretPos, caretPos);
      });
    }
  };

  const handleAddUnnumberedTitles = (rawText: string) => {
    const additions = parseUnnumberedTitlesText(rawText);
    if (additions.length === 0) return;
    updateNumbering((prev) => {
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
    });
    setUnnumberedInput("");
  };

  const handleRemoveUnnumberedTitle = (idxToRemove: number) => {
    updateNumbering((prev) => {
      const current = prev.unnumberedTitles ?? [...DEFAULT_UNNUMBERED_TITLES];
      return {
        ...prev,
        unnumberedTitles: current.filter((_, idx) => idx !== idxToRemove),
      };
    });
  };

  const handleResetUnnumberedTitles = () => {
    updateNumbering((prev) => ({
      ...prev,
      unnumberedTitles:
        baseTemplate.numbering.unnumberedTitles === undefined
          ? undefined
          : [...DEFAULT_UNNUMBERED_TITLES],
    }));
    if (unnumberedBatchMode) {
      setUnnumberedBatchText(DEFAULT_UNNUMBERED_TITLES.join("\n"));
    }
  };

  // ONLY switch preview inside modal — NEVER touch background document
  const handleSelectProfile = (p: StyleProfile, isLibraryTemplate: boolean) => {
    syncModalDraftSelection(p, p, {
      isNew: false,
      switchedId: isLibraryTemplate ? p.id : null,
    });
  };

  const handleCreateBlankCustom = () => {
    const next = cloneStyleProfile(draft);
    next.id = `custom-${Date.now().toString(36)}`;
    const cleanName = draft.name
      .replace(/\s*\(自定义\)$/, "")
      .replace(/\s*副本$/, "")
      .trim();
    next.name = `${cleanName || "自定义样式"} 副本`;
    next.category = "custom";
    setDraft(next);
    setIsNewDraft(true);
  };

  const handleResetToTemplateDefault = () => {
    const freshBase = cloneStyleProfile(baseTemplate);
    lastLevelPatternsRef.current = {};
    setHeadingMigrationChoice(null);
    setUnnumberedBatchMode(false);
    const resolved = resolveNumberingSchemeId(freshBase.numbering);
    if (resolved !== "none") {
      lastActiveSchemeRef.current = resolved;
    }
    if (isNewDraft) {
      setDraft({
        ...freshBase,
        id: draft.id,
        name: draft.name,
        description: draft.description,
        category: "custom",
      });
    } else {
      setDraft(freshBase);
    }
  };

  const handleImportOds = async () => {
    setImportingOds(true);
    try {
      const imported = await importStyleOdsDialog();
      if (imported) {
        syncModalDraftSelection(imported, imported, {
          isNew: false,
          switchedId: imported.id,
        });
      }
    } finally {
      setImportingOds(false);
    }
  };

  const getSanitizedDraft = (): StyleProfile => {
    const sanitizedNumbering = sanitizeNumberingPatternsOnCommit(draft.numbering);
    if (sanitizedNumbering === draft.numbering) return draft;
    const nextDraft = { ...draft, numbering: sanitizedNumbering };
    setDraft(nextDraft);
    return nextDraft;
  };

  const showCommitSuccessToast = (
    baseMsg: string,
    mig: {
      migratedCount: number;
      blockedByCorruptXml: boolean;
      actionLabel: string;
    }
  ) => {
    if (mig.blockedByCorruptXml) {
      showToast(
        "info",
        `${baseMsg}（当前 doc.xml 有语法错误，暂未自动改写标题文本）`
      );
    } else if (mig.migratedCount > 0) {
      showToast(
        "success",
        `${baseMsg}，并已${mig.actionLabel}（${mig.migratedCount} 处）`
      );
    } else {
      showToast("success", baseMsg);
    }
  };

  const handleExportOds = async () => {
    if (validationError) {
      showToast("error", `无法导出非法样式：${validationError}`);
      return;
    }
    const effectiveDraft = getSanitizedDraft();
    setExportingOds(true);
    try {
      await exportStyleOdsDialog(effectiveDraft);
    } finally {
      setExportingOds(false);
    }
  };

  const handleAnalyzeDocxForStyle = async () => {
    setAnalyzingDocx(true);
    try {
      await startAnalyzeDocxForStyle();
    } finally {
      setAnalyzingDocx(false);
    }
  };

  const handleDeleteCustomStyle = async (styleId: string) => {
    setDeletingId(styleId);
    try {
      await deleteCustomStyle(styleId);
      const latestSnap = useAppStore.getState().templateSnapshot;
      if (switchedTemplateId === styleId) {
        setSwitchedTemplateId(null);
      }
      if (!isNewDraft && draft.id === styleId) {
        if (latestSnap.id === styleId) {
          // Document still holds embedded templateSnapshot; keep editing against it
          setBaseTemplate(cloneStyleProfile(latestSnap));
        } else {
          // Previewed template was deleted from library; keep edits as a new draft based on current doc snapshot
          setBaseTemplate(cloneStyleProfile(latestSnap));
          setIsNewDraft(true);
        }
      }
    } finally {
      setDeletingId(null);
    }
  };

  const applyHeadingAstMigrationIfRequested = (
    migrationMode: "apply" | "skip"
  ): { migratedCount: number; blockedByCorruptXml: boolean; actionLabel: string } => {
    if (migrationMode !== "apply" || !hasMigrationWork) {
      return { migratedCount: 0, blockedByCorruptXml: false, actionLabel: "" };
    }
    const latestState = useAppStore.getState();
    if (latestState.odCorruptError) {
      return { migratedCount: 0, blockedByCorruptXml: true, actionLabel: "" };
    }
    if (transitionDirection === "disable" && solidifyPlan.count > 0) {
      const { blocks: nextBlocks, changedCount } = applySolidifiedHeadingNumbers(
        latestState.document.blocks,
        solidifyPlan.displayMap
      );
      if (changedCount > 0) {
        updateDocument({ ...latestState.document, blocks: nextBlocks }, true);
      }
      return {
        migratedCount: changedCount,
        blockedByCorruptXml: false,
        actionLabel: "固化标题编号",
      };
    }
    if (transitionDirection === "enable" && stripPlan.count > 0) {
      const { blocks: nextBlocks, changedCount } = applyStrippedHeadingPrefixes(
        latestState.document.blocks,
        stripPlan.hitsById
      );
      if (changedCount > 0) {
        updateDocument({ ...latestState.document, blocks: nextBlocks }, true);
      }
      return {
        migratedCount: changedCount,
        blockedByCorruptXml: false,
        actionLabel: "剥离手写编号前缀",
      };
    }
    return { migratedCount: 0, blockedByCorruptXml: false, actionLabel: "" };
  };

  // Primary action: Apply to current document ONLY (without polluting global template library)
  const executeApplyToCurrentDoc = (migrationMode: "apply" | "skip") => {
    if (validationError) {
      showToast("error", `文档样式校验失败：${validationError}`);
      return;
    }

    const effectiveDraft = getSanitizedDraft();

    if (switchedTemplateId !== null) {
      switchDocumentTemplate(switchedTemplateId, { keepOverrides: false });
    }

    const ok = applyStyleToCurrentDoc(effectiveDraft);
    if (ok) {
      const mig = applyHeadingAstMigrationIfRequested(migrationMode);
      const baseMsg =
        switchedTemplateId !== null && overrideCount > 0
          ? `已切换至「${baseTemplate.name}」并应用 ${overrideCount} 项文档微调`
          : switchedTemplateId !== null
          ? `已将模板「${baseTemplate.name}」应用到当前文档`
          : overrideCount > 0
          ? `已将 ${overrideCount} 项样式微调应用到当前文档（不影响全局模板库）`
          : "当前文档样式已恢复为模板默认";

      showCommitSuccessToast(baseMsg, mig);
      setConfirmModalOpen(false);
      setPendingSubmitAction(null);
      setOpen(false);
    }
  };

  // Secondary action: Save / update .ods template in local app data library AND apply to current doc
  const executeSaveAsOdsTemplate = async (migrationMode: "apply" | "skip") => {
    if (validationError) {
      showToast("error", `模板样式校验失败：${validationError}`);
      return;
    }

    const effectiveDraft = getSanitizedDraft();

    setSavingTemplate(true);
    try {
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

      const saved = await saveStyleProfile(prepared);
      if (!saved) {
        return;
      }

      switchDocumentTemplate(saved.id, { keepOverrides: false });
      const mig = applyHeadingAstMigrationIfRequested(migrationMode);
      const baseMsg = isUpdatingExisting
        ? `已更新 .ods 模板「${saved.name}」并应用到当前文档`
        : `已保存为 .ods 模板「${saved.name}」并应用到当前文档`;

      showCommitSuccessToast(baseMsg, mig);
      setConfirmModalOpen(false);
      setPendingSubmitAction(null);
      setOpen(false);
    } finally {
      setSavingTemplate(false);
    }
  };

  const requestSubmitAction = (action: "apply_doc" | "save_ods") => {
    if (validationError) {
      showToast(
        "error",
        action === "save_ods"
          ? `模板样式校验失败：${validationError}`
          : `文档样式校验失败：${validationError}`
      );
      return;
    }
    if (hasMigrationWork && headingMigrationChoice === null) {
      setPendingSubmitAction(action);
      setConfirmModalOpen(true);
      return;
    }
    const mode = headingMigrationChoice ?? "skip";
    if (action === "apply_doc") {
      executeApplyToCurrentDoc(mode);
    } else {
      void executeSaveAsOdsTemplate(mode);
    }
  };

  const handleConfirmDialogDecision = (mode: "apply" | "skip") => {
    const action = pendingSubmitAction ?? "apply_doc";
    setHeadingMigrationChoice(mode);
    if (action === "apply_doc") {
      executeApplyToCurrentDoc(mode);
    } else {
      void executeSaveAsOdsTemplate(mode);
    }
  };

  // Rule specimen preview powered by computeHeadingNumbers
  const h1SamplePrefix = specimenHeadingNumbers.get("spec-h1") ?? "";
  const h2SamplePrefix = specimenHeadingNumbers.get("spec-h2") ?? "";
  const h1Preview = `${h1SamplePrefix}项目背景与目标`;
  const h2Preview = `${h2SamplePrefix}核心技术路线`;

  const statusBadge = isNewDraft
    ? {
        label: "新建草稿",
        className:
          "bg-amber-50 text-amber-700 border border-amber-200/80",
      }
    : isInstalledCustomDraft
    ? {
        label: "已安装模板 (.ods)",
        className:
          "bg-emerald-50 text-emerald-700 border border-emerald-200/75",
      }
    : isBuiltinDraft
    ? {
        label: "内置预置",
        className: "bg-zinc-100 text-zinc-600 border border-zinc-200/70",
      }
    : {
        label: "文档内嵌快照",
        className: "bg-sky-50 text-sky-700 border border-sky-200/75",
      };

  const renderStyleItem = (
    st: StyleProfile,
    opts: { custom: boolean; isLibraryTemplate: boolean; subtitleOverride?: string }
  ) => {
    const selected = !isNewDraft && baseTemplate.id === st.id && (
      opts.isLibraryTemplate
        ? switchedTemplateId === st.id ||
          (switchedTemplateId === null && templateSnapshot.id === st.id)
        : switchedTemplateId === null && templateSnapshot.id === st.id
    );
    const isCurrentDocTemplate = templateSnapshot.id === st.id;
    const isDeleting = deletingId === st.id;

    return (
      <div
        key={`${opts.isLibraryTemplate ? "lib" : "snap"}-${st.id}`}
        onClick={() => handleSelectProfile(st, opts.isLibraryTemplate)}
        className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs cursor-pointer transition-all border ${
          selected
            ? "bg-white text-zinc-900 border-zinc-200/90 shadow-2xs"
            : "hover:bg-zinc-200/45 text-zinc-600 hover:text-zinc-900 border-transparent"
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-2 h-2 rounded-full shrink-0 border border-black/10"
            style={{ backgroundColor: st.colors?.primary || "#18181B" }}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="font-medium truncate text-[12px]">
                {st.name}
              </span>
              {isCurrentDocTemplate && (
                <span className="px-1 py-px rounded text-[9.5px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200/60 shrink-0">
                  当前
                </span>
              )}
            </div>
            <div className="text-[10.5px] text-zinc-400 truncate mt-0.5 tabular-nums">
              {opts.subtitleOverride ??
                `${st.typography.body.fontZh} · ${st.typography.body.sizePt}pt`}
            </div>
          </div>
        </div>
        {opts.custom && (
          <button
            type="button"
            disabled={isDeleting}
            onClick={(e) => {
              e.stopPropagation();
              void handleDeleteCustomStyle(st.id);
            }}
            title="从本机模板库删除 (.ods)"
            className="opacity-0 group-hover:opacity-100 p-1 rounded-md text-zinc-400 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-50 transition-all cursor-pointer shrink-0"
          >
            {isDeleting ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Trash2 className="w-3 h-3" />
            )}
          </button>
        )}
      </div>
    );
  };

  const knownPageSize = Object.prototype.hasOwnProperty.call(
    PAGE_SIZES,
    draft.page.size
  );

  return (
    <div
      onClick={() => setOpen(false)}
      className="fixed inset-0 z-50 bg-zinc-950/35 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-6xl h-[88vh] max-h-[850px] bg-white rounded-2xl border border-zinc-200/80 shadow-[0_24px_64px_-16px_rgba(15,23,42,0.18)] flex flex-col overflow-hidden"
      >
        {/* Clean Header */}
        <div className="px-5 py-3.5 border-b border-zinc-200/75 flex items-center justify-between gap-3 shrink-0 bg-white">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-zinc-900 text-white flex items-center justify-center shrink-0">
              <Layers className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-[14px] font-semibold tracking-tight text-zinc-900">
                  样式工作室
                </h2>
                <span
                  className={`text-[10.5px] font-medium px-1.5 py-0.5 rounded-md ${statusBadge.className}`}
                >
                  {statusBadge.label}
                </span>
                {overrideCount > 0 && (
                  <span
                    title={overrideTooltip}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200/70 tabular-nums"
                  >
                    已微调 {overrideCount} 项
                  </span>
                )}
                {isPreviewingDifferentTemplate && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium bg-zinc-100 text-zinc-600 border border-zinc-200/70">
                    预览切换 · 未应用
                  </span>
                )}
              </div>
              <p className="text-[11.5px] text-zinc-500 truncate mt-0.5">
                精确控制 Word (.docx) 版心、中西文字体、行距、自动编号与表格规范；点击取消不改动主文档
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
            <button
              type="button"
              disabled={importingOds}
              onClick={() => void handleImportOds()}
              title="导入本地 .ods 样式模板到本机模板库"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-100/80 text-zinc-700 border border-zinc-200/90 disabled:opacity-60 transition-colors cursor-pointer"
            >
              {importingOds ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500" />
              ) : (
                <FolderInput className="w-3.5 h-3.5 text-zinc-500" />
              )}
              <span>导入 .ods</span>
            </button>
            <button
              type="button"
              disabled={exportingOds}
              onClick={() => void handleExportOds()}
              title="将当前草稿样式导出为 .ods 文件"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-100/80 text-zinc-700 border border-zinc-200/90 disabled:opacity-60 transition-colors cursor-pointer"
            >
              {exportingOds ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500" />
              ) : (
                <Download className="w-3.5 h-3.5 text-zinc-500" />
              )}
              <span>导出 .ods</span>
            </button>
            <button
              type="button"
              onClick={() => void handleAnalyzeDocxForStyle()}
              disabled={analyzingDocx}
              title="选择任意外部 .docx 范文，通过统计聚类与人工角色映射提取为 .ods 模板"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-indigo-50/80 hover:bg-indigo-100/80 text-indigo-700 border border-indigo-200/70 disabled:opacity-60 transition-colors cursor-pointer"
            >
              {analyzingDocx ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileUp className="w-3.5 h-3.5" />
              )}
              <span>
                {analyzingDocx ? "正在分析范文..." : "从 .docx 范文提取"}
              </span>
            </button>
            <button
              type="button"
              onClick={handleCreateBlankCustom}
              title="以当前参数为基础创建一份全新的自定义样式草稿"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-100/80 text-zinc-700 border border-zinc-200/90 transition-colors cursor-pointer"
            >
              <CopyPlus className="w-3.5 h-3.5 text-zinc-500" />
              <span>复制新建</span>
            </button>
            <div className="w-px h-5 bg-zinc-200/80 mx-0.5" />
            <button
              type="button"
              onClick={() => setOpen(false)}
              title="关闭 (Esc)"
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Main Body */}
        <div className="flex-1 min-h-0 flex">
          {/* Left Rail: Category Nav + Templates */}
          <aside className="w-62 shrink-0 border-r border-zinc-200/75 bg-[#FAFAFB] flex flex-col overflow-hidden">
            {/* Inspector Category Switcher */}
            <div className="p-3 border-b border-zinc-200/70 space-y-1">
              <div className="px-2 pb-1 text-[10.5px] font-medium text-zinc-400 flex items-center justify-between">
                <span>规范配置分类</span>
                {overrideCount > 0 && (
                  <span className="text-[10px] font-medium text-indigo-600 tabular-nums">
                    +{overrideCount} 覆写
                  </span>
                )}
              </div>
              {(
                [
                  { id: "typography", label: "字体与段落规范", icon: Type },
                  { id: "page", label: "页面与页眉页脚", icon: FileText },
                  { id: "numbering", label: "多级编号与表格", icon: Hash },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-all cursor-pointer border ${
                      active
                        ? "bg-white text-zinc-900 border-zinc-200/80 shadow-2xs"
                        : "text-zinc-600 hover:text-zinc-900 hover:bg-zinc-200/45 border-transparent"
                    }`}
                  >
                    <Icon
                      className={`w-3.5 h-3.5 shrink-0 ${
                        active ? "text-indigo-600" : "text-zinc-400"
                      }`}
                    />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Style Profiles List */}
            <div className="flex-1 overflow-y-auto p-3 space-y-4">
              {hasEmbeddedSnapshotOnly && (
                <div className="space-y-1">
                  <div className="px-2 text-[10.5px] font-medium text-zinc-400">
                    文档内嵌样式
                  </div>
                  {renderStyleItem(templateSnapshot, {
                    custom: false,
                    isLibraryTemplate: false,
                    subtitleOverride: "仅随本文档保存 · 未安装至本机库",
                  })}
                </div>
              )}

              <div className="space-y-1">
                <div className="px-2 text-[10.5px] font-medium text-zinc-400">
                  内置预置 ({BUILTIN_STYLE_PRESETS.length})
                </div>
                {BUILTIN_STYLE_PRESETS.map((st) =>
                  renderStyleItem(st, { custom: false, isLibraryTemplate: true })
                )}
              </div>

              <div className="space-y-1">
                <div className="px-2 text-[10.5px] font-medium text-zinc-400">
                  已安装模板 (.ods) ({customStyles.length})
                </div>
                {customStyles.length > 0 ? (
                  customStyles.map((st) =>
                    renderStyleItem(st, {
                      custom: true,
                      isLibraryTemplate: true,
                    })
                  )
                ) : (
                  <div className="px-2.5 py-2.5 rounded-lg border border-dashed border-zinc-200/90 text-[11px] text-zinc-400 leading-relaxed">
                    暂无已安装的 .ods 模板，可点击顶部「导入 .ods」或「从 .docx 范文提取」添加。
                  </div>
                )}
              </div>
            </div>
          </aside>

          {/* Right Property Inspector */}
          <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-white">
            {/* Compact Profile Metadata Strip */}
            <div className="px-6 py-3.5 border-b border-zinc-200/75 bg-white shrink-0">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-5">
                  <label className="block text-[11px] font-medium text-zinc-500 mb-1">
                    样式模板名称
                  </label>
                  <input
                    type="text"
                    value={draft.name}
                    onChange={(e) =>
                      setDraft({ ...draft, name: e.target.value })
                    }
                    className={`${FIELD_INPUT} font-medium`}
                  />
                </div>
                <div className="sm:col-span-7">
                  <label className="block text-[11px] font-medium text-zinc-500 mb-1">
                    模板用途说明
                  </label>
                  <input
                    type="text"
                    value={draft.description}
                    onChange={(e) =>
                      setDraft({ ...draft, description: e.target.value })
                    }
                    className={FIELD_INPUT}
                  />
                </div>
              </div>
            </div>

            {/* Inspector Scrollable Content */}
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
              {/* TAB: TYPOGRAPHY */}
              {tab === "typography" && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                  {/* Semantic Role Selector List */}
                  <div className="lg:col-span-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] p-2 space-y-0.5">
                    <div className="px-2.5 py-1.5 text-[10.5px] font-medium text-zinc-400 flex items-center justify-between">
                      <span>语义角色</span>
                      <span className="tabular-nums">{ROLE_LABELS.length}</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-1 gap-0.5">
                      {ROLE_LABELS.map((r) => {
                        const spec = draft.typography[r.key];
                        const active = role === r.key;
                        return (
                          <button
                            key={r.key}
                            type="button"
                            onClick={() => setRole(r.key)}
                            className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition-all cursor-pointer border ${
                              active
                                ? "bg-white text-zinc-900 border-zinc-200/90 shadow-2xs"
                                : "text-zinc-600 hover:text-zinc-900 hover:bg-zinc-200/45 border-transparent"
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="w-2 h-2 rounded-full shrink-0 border border-black/10"
                                style={{ backgroundColor: spec.color }}
                              />
                              <span className="text-xs font-medium truncate">
                                {r.label}
                              </span>
                            </div>
                            <span className="text-[10.5px] text-zinc-400 font-mono tabular-nums shrink-0">
                              {spec.sizePt}pt
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Role Spec Cards */}
                  <div className="lg:col-span-8 space-y-4">
                    {/* Font & Size Card */}
                    <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900">
                          <Type className="w-3.5 h-3.5 text-indigo-600" />
                          <span>
                            {activeRoleMeta?.label}
                            <span className="ml-1.5 text-[11px] font-mono font-normal text-zinc-400">
                              {activeRoleMeta?.short}
                            </span>
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              updateSpec({ bold: !activeRoleSpec.bold })
                            }
                            className={`px-2 py-1 rounded-md text-[11px] font-bold border transition-colors cursor-pointer ${
                              activeRoleSpec.bold
                                ? "bg-zinc-900 text-white border-zinc-900"
                                : "bg-white text-zinc-600 border-zinc-200/90 hover:bg-zinc-100"
                            }`}
                            title="加粗"
                          >
                            B
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateSpec({ italic: !activeRoleSpec.italic })
                            }
                            className={`px-2 py-1 rounded-md text-[11px] italic font-serif border transition-colors cursor-pointer ${
                              activeRoleSpec.italic
                                ? "bg-zinc-900 text-white border-zinc-900"
                                : "bg-white text-zinc-600 border-zinc-200/90 hover:bg-zinc-100"
                            }`}
                            title="斜体"
                          >
                            I
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            中文字体 (w:eastAsia)
                          </label>
                          <input
                            list="zh-fonts-list"
                            value={activeRoleSpec.fontZh}
                            onChange={(e) =>
                              updateSpec({ fontZh: e.target.value })
                            }
                            className={FIELD_INPUT}
                          />
                          <datalist id="zh-fonts-list">
                            {COMMON_ZH_FONTS.map((f) => (
                              <option key={f} value={f} />
                            ))}
                          </datalist>
                        </div>
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            西文 / 数字字体 (w:ascii)
                          </label>
                          <input
                            list="en-fonts-list"
                            value={activeRoleSpec.fontEn}
                            onChange={(e) =>
                              updateSpec({ fontEn: e.target.value })
                            }
                            className={FIELD_INPUT}
                          />
                          <datalist id="en-fonts-list">
                            {COMMON_EN_FONTS.map((f) => (
                              <option key={f} value={f} />
                            ))}
                          </datalist>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            中文字号快捷选
                          </label>
                          <select
                            value={
                              CHINESE_FONT_SIZES.some(
                                (s) => s.pt === activeRoleSpec.sizePt
                              )
                                ? activeRoleSpec.sizePt
                                : ""
                            }
                            onChange={(e) => {
                              if (e.target.value) {
                                updateSpec({ sizePt: Number(e.target.value) });
                              }
                            }}
                            className={FIELD_SELECT}
                          >
                            <option value="">自定义磅值</option>
                            {CHINESE_FONT_SIZES.map((s) => (
                              <option key={s.label} value={s.pt}>
                                {s.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            字号
                          </label>
                          <UnitNumberInput
                            value={activeRoleSpec.sizePt}
                            step={0.5}
                            unit="pt"
                            onChange={(v) => updateSpec({ sizePt: v })}
                          />
                        </div>
                        <div>
                          <ColorPickerField
                            label="文字颜色"
                            value={activeRoleSpec.color}
                            templateColors={templateColors}
                            onChange={(c) => updateSpec({ color: c })}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            对齐方式
                          </label>
                          <select
                            value={activeRoleSpec.align}
                            onChange={(e) =>
                              updateSpec({ align: e.target.value })
                            }
                            className={FIELD_SELECT}
                          >
                            <option value="left">左对齐</option>
                            <option value="center">居中</option>
                            <option value="right">右对齐</option>
                            <option value="justify">两端对齐</option>
                          </select>
                        </div>
                      </div>
                    </div>

                    {/* Paragraph & Spacing Card */}
                    <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-3.5">
                      <div className="text-xs font-semibold text-zinc-900">
                        段落间距与缩进
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            行距模式
                          </label>
                          <select
                            value={activeRoleSpec.lineSpacingRule}
                            onChange={(e) =>
                              updateSpec({
                                lineSpacingRule: e.target.value,
                                lineSpacingValue:
                                  e.target.value === "exact" ? 28 : 1.5,
                              })
                            }
                            className={FIELD_SELECT}
                          >
                            <option value="multiple">多倍行距</option>
                            <option value="exact">固定磅值</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            行距值
                          </label>
                          <UnitNumberInput
                            value={activeRoleSpec.lineSpacingValue}
                            step={
                              activeRoleSpec.lineSpacingRule === "exact"
                                ? 1
                                : 0.05
                            }
                            unit={
                              activeRoleSpec.lineSpacingRule === "exact"
                                ? "pt"
                                : "倍"
                            }
                            onChange={(v) =>
                              updateSpec({ lineSpacingValue: v })
                            }
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            首行缩进
                          </label>
                          <UnitNumberInput
                            value={activeRoleSpec.firstLineIndentChars}
                            step={0.5}
                            unit="字符"
                            onChange={(v) =>
                              updateSpec({ firstLineIndentChars: v })
                            }
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            段前间距
                          </label>
                          <UnitNumberInput
                            value={activeRoleSpec.spaceBeforePt}
                            step={1}
                            unit="pt"
                            onChange={(v) => updateSpec({ spaceBeforePt: v })}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            段后间距
                          </label>
                          <UnitNumberInput
                            value={activeRoleSpec.spaceAfterPt}
                            step={1}
                            unit="pt"
                            onChange={(v) => updateSpec({ spaceAfterPt: v })}
                          />
                        </div>
                        <div className="flex items-end pb-1">
                          <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={Boolean(activeRoleSpec.borderBottom)}
                              onChange={(e) =>
                                updateSpec({ borderBottom: e.target.checked })
                              }
                              className="rounded accent-zinc-900 cursor-pointer"
                            />
                            <span>段底分隔线</span>
                          </label>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB: PAGE & HEADER/FOOTER */}
              {tab === "page" && (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-3.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold text-zinc-900">
                        纸张规格与版心页边距
                      </h3>
                      <span className="text-[11px] font-mono text-zinc-400 tabular-nums">
                        {draft.page.widthMm} × {draft.page.heightMm} mm
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                      <div className="col-span-2 sm:col-span-1">
                        <label className="block text-[11px] text-zinc-500 mb-1">
                          纸张规格
                        </label>
                        <select
                          value={knownPageSize ? draft.page.size : "Custom"}
                          onChange={(e) => {
                            const sz = e.target.value;
                            const dims = PAGE_SIZES[sz];
                            if (dims) {
                              setDraft({
                                ...draft,
                                page: {
                                  ...draft.page,
                                  size: sz,
                                  widthMm: dims.w,
                                  heightMm: dims.h,
                                },
                              });
                            } else {
                              setDraft({
                                ...draft,
                                page: { ...draft.page, size: "Custom" },
                              });
                            }
                          }}
                          className={FIELD_SELECT}
                        >
                          <option value="A4">A4</option>
                          <option value="B5">B5</option>
                          <option value="Letter">Letter</option>
                          <option value="A3">A3</option>
                          {!knownPageSize && (
                            <option value="Custom">
                              自定义 ({draft.page.widthMm}×{draft.page.heightMm})
                            </option>
                          )}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-500 mb-1">
                          上边距
                        </label>
                        <UnitNumberInput
                          value={draft.page.marginTopMm}
                          step={0.5}
                          unit="mm"
                          onChange={(v) =>
                            setDraft({
                              ...draft,
                              page: { ...draft.page, marginTopMm: v },
                            })
                          }
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-500 mb-1">
                          下边距
                        </label>
                        <UnitNumberInput
                          value={draft.page.marginBottomMm}
                          step={0.5}
                          unit="mm"
                          onChange={(v) =>
                            setDraft({
                              ...draft,
                              page: { ...draft.page, marginBottomMm: v },
                            })
                          }
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-500 mb-1">
                          左边距
                        </label>
                        <UnitNumberInput
                          value={draft.page.marginLeftMm}
                          step={0.5}
                          unit="mm"
                          onChange={(v) =>
                            setDraft({
                              ...draft,
                              page: { ...draft.page, marginLeftMm: v },
                            })
                          }
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-500 mb-1">
                          右边距
                        </label>
                        <UnitNumberInput
                          value={draft.page.marginRightMm}
                          step={0.5}
                          unit="mm"
                          onChange={(v) =>
                            setDraft({
                              ...draft,
                              page: { ...draft.page, marginRightMm: v },
                            })
                          }
                        />
                      </div>
                    </div>
                  </div>

                  <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-4">
                    <h3 className="text-xs font-semibold text-zinc-900">
                      页眉与页脚设置
                    </h3>

                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center gap-5">
                        <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={draft.headerFooter.showHeader}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                headerFooter: {
                                  ...draft.headerFooter,
                                  showHeader: e.target.checked,
                                },
                              })
                            }
                            className="rounded accent-zinc-900 cursor-pointer"
                          />
                          <span>显示页眉</span>
                        </label>
                        <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={draft.headerFooter.headerBorderBottom}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                headerFooter: {
                                  ...draft.headerFooter,
                                  headerBorderBottom: e.target.checked,
                                },
                              })
                            }
                            className="rounded accent-zinc-900 cursor-pointer"
                          />
                          <span>页眉底部分隔线</span>
                        </label>
                      </div>

                      {draft.headerFooter.showHeader && (
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            {draft.headerFooter.differentOddEven
                              ? "页眉文本（奇数页 / 默认）"
                              : "页眉文本"}
                          </label>
                          <input
                            type="text"
                            value={draft.headerFooter.headerText}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                headerFooter: {
                                  ...draft.headerFooter,
                                  headerText: e.target.value,
                                },
                              })
                            }
                            className={FIELD_INPUT}
                          />
                        </div>
                      )}

                      <div className="pt-2 border-t border-zinc-200/60 space-y-3">
                        <div className="flex flex-wrap items-center gap-5">
                          <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={Boolean(
                                draft.headerFooter.differentFirstPage
                              )}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  headerFooter: {
                                    ...draft.headerFooter,
                                    differentFirstPage: e.target.checked,
                                  },
                                })
                              }
                              className="rounded accent-zinc-900 cursor-pointer"
                            />
                            <span>首页不同（封面不显示页眉与页码）</span>
                          </label>
                          <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={Boolean(
                                draft.headerFooter.differentOddEven
                              )}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  headerFooter: {
                                    ...draft.headerFooter,
                                    differentOddEven: e.target.checked,
                                  },
                                })
                              }
                              className="rounded accent-zinc-900 cursor-pointer"
                            />
                            <span>奇偶页不同页眉</span>
                          </label>
                        </div>

                        {draft.headerFooter.differentOddEven && (
                          <div>
                            <label className="block text-[11px] text-zinc-500 mb-1">
                              偶数页眉文本
                            </label>
                            <input
                              type="text"
                              value={draft.headerFooter.evenHeaderText ?? ""}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  headerFooter: {
                                    ...draft.headerFooter,
                                    evenHeaderText:
                                      e.target.value || undefined,
                                  },
                                })
                              }
                              placeholder="如：章节标题或文档简名（留空则沿用默认页眉）"
                              className={FIELD_INPUT}
                            />
                          </div>
                        )}

                        {draft.headerFooter.differentFirstPage && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label className="block text-[11px] text-zinc-500 mb-1">
                                首页页眉文本（可选）
                              </label>
                              <input
                                type="text"
                                value={
                                  draft.headerFooter.firstPageHeaderText ?? ""
                                }
                                onChange={(e) =>
                                  setDraft({
                                    ...draft,
                                    headerFooter: {
                                      ...draft.headerFooter,
                                      firstPageHeaderText:
                                        e.target.value || undefined,
                                    },
                                  })
                                }
                                placeholder="留空则首页/封面不显示页眉"
                                className={FIELD_INPUT}
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-zinc-500 mb-1">
                                首页页脚文本（可选）
                              </label>
                              <input
                                type="text"
                                value={
                                  draft.headerFooter.firstPageFooterText ?? ""
                                }
                                onChange={(e) =>
                                  setDraft({
                                    ...draft,
                                    headerFooter: {
                                      ...draft.headerFooter,
                                      firstPageFooterText:
                                        e.target.value || undefined,
                                    },
                                  })
                                }
                                placeholder="留空则首页/封面不显示页脚"
                                className={FIELD_INPUT}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="pt-3 border-t border-zinc-200/70 space-y-3">
                      <div className="flex flex-wrap items-center gap-5">
                        <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={draft.headerFooter.showFooter}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                headerFooter: {
                                  ...draft.headerFooter,
                                  showFooter: e.target.checked,
                                },
                              })
                            }
                            className="rounded accent-zinc-900 cursor-pointer"
                          />
                          <span>启用页脚</span>
                        </label>
                        <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={draft.headerFooter.showPageNumber}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                headerFooter: {
                                  ...draft.headerFooter,
                                  showPageNumber: e.target.checked,
                                },
                              })
                            }
                            className="rounded accent-zinc-900 cursor-pointer"
                          />
                          <span>自动页码</span>
                        </label>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            页脚附注文本
                          </label>
                          <input
                            type="text"
                            value={draft.headerFooter.footerText}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                headerFooter: {
                                  ...draft.headerFooter,
                                  footerText: e.target.value,
                                },
                              })
                            }
                            className={FIELD_INPUT}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            页码格式
                          </label>
                          <select
                            value={draft.headerFooter.pageNumberFormat}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                headerFooter: {
                                  ...draft.headerFooter,
                                  pageNumberFormat: e.target.value,
                                },
                              })
                            }
                            className={FIELD_SELECT}
                          >
                            <option value="plain">纯数字 (1)</option>
                            <option value="dash">公文一字线 (— 1 —)</option>
                            <option value="of_total">共几页 (1 / N)</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            页码对齐
                          </label>
                          <select
                            value={draft.headerFooter.pageNumberAlign}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                headerFooter: {
                                  ...draft.headerFooter,
                                  pageNumberAlign: e.target.value,
                                },
                              })
                            }
                            className={FIELD_SELECT}
                          >
                            <option value="left">居左</option>
                            <option value="center">居中</option>
                            <option value="right">居右</option>
                          </select>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB: NUMBERING & TABLE */}
              {tab === "numbering" && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                    {/* Left: Numbering Scheme, Level Controls & Unnumbered Titles */}
                    <div className="lg:col-span-7 space-y-4">
                      <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-4">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900">
                            <Hash className="w-3.5 h-3.5 text-indigo-600" />
                            <span>多级标题自动编号</span>
                          </div>
                          <label className="flex items-center gap-2 text-xs font-medium text-zinc-700 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={draft.numbering.enabled}
                              onChange={(e) =>
                                handleToggleNumberingEnabled(e.target.checked)
                              }
                              className="rounded accent-zinc-900 cursor-pointer"
                            />
                            <span>启用自动编号</span>
                          </label>
                        </div>

                        <div className="flex items-start gap-2 p-2.5 rounded-lg bg-indigo-50/70 border border-indigo-200/70 text-[11.5px] text-indigo-900 leading-relaxed">
                          <Info className="w-3.5 h-3.5 text-indigo-600 shrink-0 mt-0.5" />
                          <span>
                            启用后由样式工作室统一自动计算标题编号，文档源码与 AI 均无需维护编号；关闭编号（或单级关闭参与）时对应标题保留字面文本。
                          </span>
                        </div>

                        {/* Switch Transition Guidance Banner (.od documents) */}
                        {migrationPromptMeta && (
                          <div className="p-3 rounded-xl bg-amber-50/85 border border-amber-200/80 space-y-2.5">
                            <div className="flex items-start gap-2 text-xs text-amber-950">
                              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                              <div className="space-y-1 min-w-0">
                                <div className="font-semibold">
                                  {migrationPromptMeta.title}
                                </div>
                                <p className="text-[11px] text-amber-800 leading-relaxed">
                                  {migrationPromptMeta.inlineDesc}
                                </p>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 pl-6">
                              <button
                                type="button"
                                onClick={() =>
                                  setHeadingMigrationChoice("apply")
                                }
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                                  headingMigrationChoice === "apply"
                                    ? "bg-amber-600 text-white border-amber-600"
                                    : "bg-white text-amber-900 border-amber-300 hover:bg-amber-100/70"
                                }`}
                              >
                                {migrationPromptMeta.applyInlineLabel}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setHeadingMigrationChoice("skip")
                                }
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                                  headingMigrationChoice === "skip"
                                    ? "bg-zinc-800 text-white border-zinc-800"
                                    : "bg-white text-zinc-700 border-zinc-300 hover:bg-zinc-100"
                                }`}
                              >
                                {migrationPromptMeta.skipInlineLabel}
                              </button>
                            </div>
                          </div>
                        )}

                        {/* One-Click Preset Scheme Selector */}
                        <div className="space-y-1.5">
                          <label className="block text-[11px] font-medium text-zinc-500">
                            一键方案预设
                          </label>
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                            {NUMBERING_PRESET_SCHEMES.map((scheme) => {
                              const selected = activeSchemeId === scheme.id;
                              return (
                                <button
                                  key={scheme.id}
                                  type="button"
                                  onClick={() =>
                                    handleSelectNumberingScheme(scheme.id)
                                  }
                                  className={`text-left px-2.5 py-2 rounded-lg border transition-all cursor-pointer ${
                                    selected
                                      ? "bg-white border-indigo-400 ring-2 ring-indigo-500/15 shadow-2xs"
                                      : "bg-white/75 border-zinc-200/80 hover:bg-white hover:border-zinc-300"
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-1">
                                    <span
                                      className={`text-xs font-semibold ${
                                        selected
                                          ? "text-indigo-700"
                                          : "text-zinc-800"
                                      }`}
                                    >
                                      {scheme.label}
                                    </span>
                                    {selected && (
                                      <Check className="w-3 h-3 text-indigo-600 shrink-0" />
                                    )}
                                  </div>
                                  <div className="text-[10.5px] text-zinc-400 truncate mt-0.5 font-mono">
                                    {scheme.preview}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Suffix Spacing Selector */}
                        <div className="flex items-center justify-between gap-3 pt-1 border-t border-zinc-200/70 flex-wrap">
                          <div>
                            <div className="text-[11px] font-medium text-zinc-600">
                              编号与标题间隔
                            </div>
                            <div className="text-[10.5px] text-zinc-400">
                              控制自动编号后缀与标题文字之间是否保留空格
                            </div>
                          </div>
                          <div className="inline-flex rounded-lg border border-zinc-200/90 bg-white p-0.5">
                            {(
                              [
                                { id: "none", label: "无间隔" },
                                { id: "space", label: "空格" },
                              ] as const
                            ).map((opt) => {
                              const active = activeSuffix === opt.id;
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  disabled={!draft.numbering.enabled}
                                  onClick={() =>
                                    updateNumbering((prev) => ({
                                      ...prev,
                                      schemeId: "custom",
                                      suffix: opt.id,
                                    }))
                                  }
                                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                                    active
                                      ? "bg-zinc-900 text-white"
                                      : "text-zinc-600 hover:text-zinc-900"
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Per-Level H1-H4 Controls */}
                        <div className="space-y-2.5 pt-1 border-t border-zinc-200/70">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-[11px] font-medium text-zinc-600">
                              H1–H4 分级格式配置
                            </span>
                            <span className="text-[10.5px] text-zinc-400">
                              点击下方令牌按钮可插入当前级或父级编号
                            </span>
                          </div>

                          <div className="space-y-2.5">
                            {NUMBERING_LEVEL_META.map((meta) => {
                              const patternVal = draft.numbering[meta.key];
                              const participates =
                                patternVal.trim().length > 0;
                              const levelActive =
                                draft.numbering.enabled && participates;
                              const sample = levelActive
                                ? formatHeadingNumberByPattern(
                                    meta.level,
                                    [1, 1, 1, 1],
                                    draft.numbering
                                  )
                                : "";
                              return (
                                <div
                                  key={meta.key}
                                  className={`p-2.5 rounded-lg border transition-colors space-y-2 ${
                                    levelActive
                                      ? "bg-white border-zinc-200/90"
                                      : "bg-zinc-100/60 border-zinc-200/60 opacity-80"
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2 flex-wrap">
                                    <label className="flex items-center gap-2 text-xs font-medium text-zinc-800 cursor-pointer select-none">
                                      <input
                                        type="checkbox"
                                        disabled={!draft.numbering.enabled}
                                        checked={participates}
                                        onChange={(e) =>
                                          handleToggleLevelParticipate(
                                            meta,
                                            e.target.checked
                                          )
                                        }
                                        className="rounded accent-zinc-900 cursor-pointer disabled:cursor-not-allowed"
                                      />
                                      <span>{meta.label}</span>
                                      <span className="text-[10.5px] font-normal text-zinc-400">
                                        本级参与编号
                                      </span>
                                    </label>
                                    <span className="text-[10.5px] font-mono text-zinc-500">
                                      {!draft.numbering.enabled
                                        ? "已关闭自动编号"
                                        : levelActive
                                        ? `示例：${sample}标题`
                                        : "本级不编号"}
                                    </span>
                                  </div>

                                  <div className="space-y-1">
                                    <div className="flex items-center gap-2">
                                      <input
                                        ref={(el) => {
                                          patternInputRefs.current[meta.key] = el;
                                        }}
                                        type="text"
                                        disabled={!levelActive}
                                        value={patternVal}
                                        placeholder={
                                          draft.numbering.enabled
                                            ? "留空表示该级不编号"
                                            : "启用自动编号后可编辑"
                                        }
                                        onChange={(e) =>
                                          updateNumbering((prev) => ({
                                            ...prev,
                                            schemeId: "custom",
                                            [meta.key]: e.target.value,
                                          }))
                                        }
                                        onBlur={() => {
                                          const { value: nextVal, padded } =
                                            sanitizeBareNumberPattern(
                                              draft.numbering[meta.key]
                                            );
                                          if (padded) {
                                            const isSingleBare =
                                              /^\{(?:n|zh)[1-4]\}\s$/.test(
                                                nextVal
                                              );
                                            updateNumbering((prev) => ({
                                              ...prev,
                                              schemeId: "custom",
                                              [meta.key]: nextVal,
                                              ...(isSingleBare &&
                                              prev.suffix === "none"
                                                ? { suffix: "space" as const }
                                                : {}),
                                            }));
                                          }
                                        }}
                                        className={`${FIELD_INPUT} font-mono disabled:bg-zinc-100/80 disabled:text-zinc-400 disabled:cursor-not-allowed ${
                                          levelActive &&
                                          endsWithBareNumberToken(patternVal)
                                            ? "border-amber-400 focus:border-amber-500 focus:ring-amber-500/15"
                                            : ""
                                        }`}
                                      />
                                    </div>
                                    {levelActive &&
                                      endsWithBareNumberToken(patternVal) && (
                                        <p className="text-[10.5px] text-amber-700 flex items-center gap-1">
                                          <AlertTriangle className="w-3 h-3 shrink-0 text-amber-600" />
                                          <span>
                                            格式以裸编号令牌结尾且无分隔符/空格，失焦或应用时将自动补一个空格以防误判正文数字
                                          </span>
                                        </p>
                                      )}
                                  </div>

                                  <div className="flex items-center gap-1 flex-wrap">
                                    <span className="text-[10px] text-zinc-400 mr-0.5">
                                      快捷插入：
                                    </span>
                                    {meta.tokens.map((tok) => (
                                      <button
                                        key={tok}
                                        type="button"
                                        disabled={!levelActive}
                                        onClick={() =>
                                          handleInsertLevelToken(meta.key, tok)
                                        }
                                        className="px-1.5 py-0.5 rounded bg-zinc-100 hover:bg-indigo-50 hover:text-indigo-700 border border-zinc-200/80 text-[10.5px] font-mono text-zinc-700 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                                      >
                                        {tok}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>

                      {/* Unnumbered H1 Titles Allowlist */}
                      <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-3">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div>
                            <div className="text-xs font-semibold text-zinc-900">
                              自动不编号标题名单
                            </div>
                            <div className="text-[10.5px] text-zinc-400 mt-0.5">
                              匹配的一级标题及其下级子标题自动跳过编号（如摘要、参考文献）
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                if (!unnumberedBatchMode) {
                                  setUnnumberedBatchText(
                                    activeUnnumberedTitles.join("\n")
                                  );
                                }
                                setUnnumberedBatchMode((prev) => !prev);
                              }}
                              className="px-2 py-1 rounded-md text-[11px] font-medium bg-white hover:bg-zinc-100 text-zinc-600 border border-zinc-200/80 transition-colors cursor-pointer"
                            >
                              {unnumberedBatchMode ? "标签模式" : "逗号/换行编辑"}
                            </button>
                            <button
                              type="button"
                              disabled={isDefaultUnnumberedList}
                              onClick={handleResetUnnumberedTitles}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-white hover:bg-zinc-100 text-zinc-600 border border-zinc-200/80 disabled:opacity-45 disabled:pointer-events-none transition-colors cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>恢复默认</span>
                            </button>
                          </div>
                        </div>

                        {unnumberedBatchMode ? (
                          <div className="space-y-1.5">
                            <textarea
                              rows={3}
                              value={unnumberedBatchText}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setUnnumberedBatchText(raw);
                                updateNumbering((prev) => ({
                                  ...prev,
                                  unnumberedTitles:
                                    parseUnnumberedTitlesText(raw),
                                }));
                              }}
                              placeholder="每行或用逗号分隔一个标题名称，如：摘要、目录、参考文献"
                              className={`${FIELD_INPUT} font-mono leading-relaxed`}
                            />
                            <p className="text-[10.5px] text-zinc-400">
                              支持使用中文/英文逗号、分号或换行分隔，当前共{" "}
                              {activeUnnumberedTitles.length} 项。
                            </p>
                          </div>
                        ) : (
                          <div className="space-y-2.5">
                            <div className="flex flex-wrap gap-1.5">
                              {activeUnnumberedTitles.length > 0 ? (
                                activeUnnumberedTitles.map((title, idx) => (
                                  <span
                                    key={`${title}-${idx}`}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-zinc-200/90 text-[11.5px] text-zinc-700"
                                  >
                                    <span>{title}</span>
                                    <button
                                      type="button"
                                      title={`移除「${title}」`}
                                      onClick={() =>
                                        handleRemoveUnnumberedTitle(idx)
                                      }
                                      className="text-zinc-400 hover:text-rose-600 transition-colors cursor-pointer"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </span>
                                ))
                              ) : (
                                <span className="text-[11px] text-zinc-400">
                                  名单为空（所有一级标题均参与自动编号）
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={unnumberedInput}
                                onChange={(e) =>
                                  setUnnumberedInput(e.target.value)
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    handleAddUnnumberedTitles(unnumberedInput);
                                  }
                                }}
                                onPaste={(e) => {
                                  const pasted =
                                    e.clipboardData.getData("text");
                                  if (/[,，;；\r\n]/.test(pasted)) {
                                    e.preventDefault();
                                    handleAddUnnumberedTitles(
                                      `${unnumberedInput},${pasted}`
                                    );
                                  }
                                }}
                                placeholder="输入标题（支持逗号分隔多条），回车添加"
                                className={FIELD_INPUT}
                              />
                              <button
                                type="button"
                                disabled={!unnumberedInput.trim()}
                                onClick={() =>
                                  handleAddUnnumberedTitles(unnumberedInput)
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-100 text-zinc-700 border border-zinc-200/90 disabled:opacity-45 disabled:pointer-events-none transition-colors cursor-pointer shrink-0"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span>添加</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Right: Live Hierarchical Outline Preview */}
                    <div className="lg:col-span-5 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
                          <Eye className="w-3.5 h-3.5 text-indigo-600" />
                          <span>实时层级大纲预览</span>
                        </div>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                            draft.numbering.enabled
                              ? "bg-indigo-50 text-indigo-700 border-indigo-200/70"
                              : "bg-zinc-100 text-zinc-500 border-zinc-200/80"
                          }`}
                        >
                          {draft.numbering.enabled
                            ? NUMBERING_PRESET_SCHEMES.find(
                                (s) => s.id === activeSchemeId
                              )?.label ?? "已启用"
                            : "未启用编号"}
                        </span>
                      </div>

                      <p className="text-[11px] text-zinc-400 leading-relaxed">
                        基于示例 H1→H2→H3→H4 与排除标题实时调用{" "}
                        <code className="font-mono text-[10px] text-zinc-500">
                          computeHeadingNumbers
                        </code>{" "}
                        渲染结果。
                      </p>

                      <div className="p-3 rounded-xl bg-white border border-zinc-200/80 space-y-1.5">
                        {SAMPLE_OUTLINE_BLOCKS.map((b) => {
                          if (b.type !== "heading") return null;
                          const prefix = sampleOutlineNumbers.get(b.id) ?? "";
                          const managed = isHeadingLevelManaged(
                            b.level,
                            draft.numbering
                          );
                          const isExcluded =
                            draft.numbering.enabled &&
                            b.level === 1 &&
                            managed &&
                            !prefix;
                          const indentClass =
                            b.level === 1
                              ? "pl-0"
                              : b.level === 2
                              ? "pl-3"
                              : b.level === 3
                              ? "pl-6"
                              : "pl-9";
                          return (
                            <div
                              key={b.id}
                              className={`flex items-center justify-between gap-2 py-1 px-2 rounded-md ${indentClass} ${
                                b.level === 1
                                  ? "bg-zinc-50/80 font-medium text-zinc-900"
                                  : "text-zinc-700"
                              }`}
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-[9.5px] font-mono px-1 py-px rounded bg-zinc-100 text-zinc-500 border border-zinc-200/70 shrink-0">
                                  H{b.level}
                                </span>
                                <span className="text-xs truncate">
                                  {prefix && (
                                    <span className="text-indigo-700 font-semibold whitespace-pre">
                                      {prefix}
                                    </span>
                                  )}
                                  <span>{b.text}</span>
                                </span>
                              </div>
                              {isExcluded && (
                                <span className="px-1.5 py-px rounded text-[9.5px] bg-zinc-100 text-zinc-500 border border-zinc-200/70 shrink-0">
                                  免编号
                                </span>
                              )}
                              {draft.numbering.enabled && !managed && (
                                <span className="px-1.5 py-px rounded text-[9.5px] bg-zinc-100 text-zinc-400 border border-zinc-200/70 shrink-0">
                                  未参与
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-3.5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900">
                      <LayoutGrid className="w-3.5 h-3.5 text-indigo-600" />
                      <span>表格排版样式</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] text-zinc-500 mb-1">
                          表格边框风格
                        </label>
                        <select
                          value={draft.table.style}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              table: { ...draft.table, style: e.target.value },
                            })
                          }
                          className={FIELD_SELECT}
                        >
                          <option value="three_line">标准学术三线表</option>
                          <option value="zebra">现代商务斑马纹</option>
                          <option value="grid">全边框标准网格</option>
                        </select>
                      </div>
                      <div>
                        <ColorPickerField
                          label="表头底色 (斑马纹 / 网格)"
                          value={draft.table.headerBg}
                          templateColors={templateColors}
                          allowTransparent
                          onChange={(c) =>
                            setDraft({
                              ...draft,
                              table: { ...draft.table, headerBg: c },
                            })
                          }
                        />
                      </div>
                      <div className="flex items-end pb-1">
                        <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={draft.table.repeatHeader}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                table: {
                                  ...draft.table,
                                  repeatHeader: e.target.checked,
                                },
                              })
                            }
                            className="rounded accent-zinc-900 cursor-pointer"
                          />
                          <span>跨页自动重复表头</span>
                        </label>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Live Specimen Preview */}
              <div className="rounded-xl border border-zinc-200/75 bg-[#F4F5F7] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                    <span>实时样式样张预览 · 所见即导出</span>
                  </div>
                  <span className="text-[10.5px] font-mono text-zinc-400 tabular-nums">
                    {draft.page.size} · {draft.page.marginTopMm}/
                    {draft.page.marginBottomMm}/{draft.page.marginLeftMm}/
                    {draft.page.marginRightMm} mm
                  </span>
                </div>

                <div className="p-6 rounded-xl bg-white border border-zinc-200/80 shadow-[0_6px_24px_-12px_rgba(15,23,42,0.12)] space-y-1">
                  <div style={specToCss(draft.typography.title)}>
                    文档主标题效果示例 Title
                  </div>
                  <div style={specToCss(draft.typography.h1)}>{h1Preview}</div>
                  <div style={specToCss(draft.typography.h2)}>{h2Preview}</div>
                  <p style={specToCss(draft.typography.body)}>
                    本段正文实时呈现当前设置的中文字体（
                    {draft.typography.body.fontZh}）、西文字体（
                    {draft.typography.body.fontEn}）、字号（
                    {draft.typography.body.sizePt}pt）、行距及首行缩进{" "}
                    {draft.typography.body.firstLineIndentChars} 字符的效果。
                  </p>
                  <div className="pt-2">
                    <table
                      style={{
                        width: "100%",
                        borderCollapse: "collapse",
                        borderTop:
                          draft.table.style === "three_line"
                            ? `1.5pt solid ${draft.table.borderColor}`
                            : `0.75pt solid ${draft.table.borderColor}`,
                        borderBottom:
                          draft.table.style === "three_line"
                            ? `1.5pt solid ${draft.table.borderColor}`
                            : `0.75pt solid ${draft.table.borderColor}`,
                      }}
                    >
                      <thead>
                        <tr
                          style={{
                            backgroundColor:
                              draft.table.style === "three_line" ||
                              draft.table.headerBg === "transparent"
                                ? "transparent"
                                : draft.table.headerBg,
                            borderBottom: `0.75pt solid ${draft.table.borderColor}`,
                          }}
                        >
                          <th
                            style={{
                              fontFamily: buildFontFamily(
                                draft.typography.tableHeader
                              ),
                              fontSize: `${draft.typography.tableHeader.sizePt}pt`,
                              color:
                                draft.table.style === "three_line" ||
                                draft.table.headerBg === "transparent"
                                  ? draft.typography.tableHeader.color
                                  : draft.table.headerTextColor,
                              padding: "4pt 8pt",
                              textAlign: "left",
                            }}
                          >
                            指标项
                          </th>
                          <th
                            style={{
                              fontFamily: buildFontFamily(
                                draft.typography.tableHeader
                              ),
                              fontSize: `${draft.typography.tableHeader.sizePt}pt`,
                              color:
                                draft.table.style === "three_line" ||
                                draft.table.headerBg === "transparent"
                                  ? draft.typography.tableHeader.color
                                  : draft.table.headerTextColor,
                              padding: "4pt 8pt",
                              textAlign: "left",
                            }}
                          >
                            规范说明
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td
                            style={{
                              fontFamily: buildFontFamily(
                                draft.typography.tableCell
                              ),
                              fontSize: `${draft.typography.tableCell.sizePt}pt`,
                              padding: "4pt 8pt",
                            }}
                          >
                            版心参数
                          </td>
                          <td
                            style={{
                              fontFamily: buildFontFamily(
                                draft.typography.tableCell
                              ),
                              fontSize: `${draft.typography.tableCell.sizePt}pt`,
                              padding: "4pt 8pt",
                            }}
                          >
                            {draft.page.size} · 上{draft.page.marginTopMm} / 左
                            {draft.page.marginLeftMm}mm
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Validation Warning Strip (when invalid) */}
        {validationError && (
          <div className="px-5 py-2 bg-rose-50 border-t border-rose-200/80 text-xs text-rose-700 flex items-center gap-2 shrink-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>{validationError}</span>
          </div>
        )}

        {/* Clean Bottom Action Bar */}
        <div className="px-5 py-3.5 bg-[#FAFAFB]/85 border-t border-zinc-200/75 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              disabled={!canResetToBase}
              onClick={handleResetToTemplateDefault}
              title="将当前草稿重置回基准模板的默认参数"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-200/60 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>恢复模板默认</span>
            </button>
            <span className="text-[11.5px] text-zinc-500 truncate hidden md:inline">
              {overrideCount > 0
                ? `相对「${baseTemplate.name}」已微调 ${overrideCount} 项 · 「应用到当前文档」仅写入本文档覆写`
                : isInstalledCustomBase && !isNewDraft
                ? `基准：已安装模板「${baseTemplate.name}」(.ods)`
                : isBuiltinBase && !isNewDraft
                ? `基准：内置预置「${baseTemplate.name}」（保存模板将另存为 .ods 副本）`
                : `基准：「${baseTemplate.name}」`}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={savingTemplate || validationError !== null}
              onClick={() => requestSubmitAction("save_ods")}
              title={
                isInstalledCustomDraft
                  ? "更新本机应用数据目录中的 .ods 模板文件并应用到当前文档"
                  : "另存为全新的本机 .ods 样式模板并应用到当前文档"
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-100/90 text-zinc-800 border border-zinc-300/90 disabled:opacity-45 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              {savingTemplate ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500" />
              ) : (
                <Save className="w-3.5 h-3.5 text-zinc-600" />
              )}
              <span>
                {isInstalledCustomDraft ? "更新 .ods 模板" : "保存为 .ods 模板"}
              </span>
            </button>
            <button
              type="button"
              disabled={savingTemplate || validationError !== null}
              onClick={() => requestSubmitAction("apply_doc")}
              title="将当前排版参数仅应用到当前文档（不修改本机全局模板库）"
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 disabled:opacity-45 disabled:pointer-events-none text-white shadow-xs transition-colors cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>应用到当前文档</span>
            </button>
          </div>
        </div>
      </div>

      {/* Confirmation dialog when switching auto-numbering on <-> off on an .od document */}
      {confirmModalOpen && migrationPromptMeta && (
        <div
          onClick={(e) => {
            e.stopPropagation();
            setConfirmModalOpen(false);
            setPendingSubmitAction(null);
          }}
          className="fixed inset-0 z-[60] bg-zinc-950/40 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white rounded-2xl border border-zinc-200/90 shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-amber-50 border border-amber-200/80 text-amber-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-4 h-4" />
              </div>
              <div className="space-y-1 min-w-0">
                <h3 className="text-sm font-semibold text-zinc-900">
                  {migrationPromptMeta.title}
                </h3>
                <p className="text-xs text-zinc-500 leading-relaxed">
                  {migrationPromptMeta.modalDesc}
                </p>
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-zinc-50 border border-zinc-200/75 space-y-1">
              {migrationPromptMeta.samples.map((sample) => (
                <div
                  key={sample.id}
                  className="text-[11px] text-zinc-600 flex items-center gap-1.5 truncate"
                >
                  <span className="text-zinc-400 truncate max-w-[44%]">
                    {sample.before}
                  </span>
                  <span className="text-zinc-400 shrink-0">→</span>
                  <span className="text-zinc-900 font-medium truncate max-w-[48%]">
                    {sample.after}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setConfirmModalOpen(false);
                  setPendingSubmitAction(null);
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
              >
                返回
              </button>
              <button
                type="button"
                onClick={() => handleConfirmDialogDecision("skip")}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-zinc-100 text-zinc-700 border border-zinc-300/90 transition-colors cursor-pointer"
              >
                {migrationPromptMeta.skipModalLabel}
              </button>
              <button
                type="button"
                onClick={() => handleConfirmDialogDecision("apply")}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white transition-colors cursor-pointer"
              >
                {migrationPromptMeta.applyModalLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
