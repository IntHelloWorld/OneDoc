import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CopyPlus,
  Download,
  FileText,
  FileUp,
  FolderInput,
  Hash,
  Info,
  Layers,
  LayoutGrid,
  Loader2,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Type,
  X,
} from "lucide-react";
import {
  BUILTIN_STYLE_PRESETS,
  CHINESE_FONT_SIZES,
  COMMON_EN_FONTS,
  COMMON_ZH_FONTS,
  cloneStyleProfile,
} from "../presets/stylePresets";
import {
  buildFontFamily,
  formatHeadingNumber,
  specToCss,
} from "../lib/styleCssMapper";
import {
  diffStyleToOverrides,
  getStylePointerLabel,
  validateStyleProfile,
} from "../lib/styleOverrides";
import { useAppStore } from "../store/useAppStore";
import type {
  StyleProfile,
  TextStyleSpec,
  TypographySet,
} from "../types/style";

type StudioTab = "page" | "typography" | "numbering";
type TypographyRole = keyof TypographySet;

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

function ColorSwatchInput({
  value,
  onChange,
  allowTransparent = false,
}: {
  value: string;
  onChange: (next: string) => void;
  allowTransparent?: boolean;
}) {
  const isValidHex = /^#[0-9a-fA-F]{6}$/.test(value);
  const pickerColor = isValidHex ? value : "#18181B";

  return (
    <div className="flex items-center gap-1.5 bg-white border border-zinc-200/90 rounded-lg px-1.5 py-1 focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-500/10 transition-all">
      <label className="relative w-5 h-5 rounded-md border border-zinc-200/90 overflow-hidden shrink-0 cursor-pointer shadow-2xs">
        <span
          className="absolute inset-0"
          style={{
            background:
              value === "transparent"
                ? "repeating-conic-gradient(#e4e4e7 0% 25%, #ffffff 0% 50%) 50% / 8px 8px"
                : value,
          }}
        />
        <input
          type="color"
          value={pickerColor}
          onChange={(e) => onChange(e.target.value)}
          className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
        />
      </label>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={allowTransparent ? "#1E3A8A / transparent" : "#1E293B"}
        className="w-full min-w-0 text-xs font-mono text-zinc-800 bg-transparent outline-none tabular-nums select-text"
      />
    </div>
  );
}

export function StyleStudioModal() {
  const open = useAppStore((s) => s.styleStudioOpen);
  const setOpen = useAppStore((s) => s.setStyleStudioOpen);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const customStyles = useAppStore((s) => s.customStyles);
  const pendingStyleAnalysis = useAppStore((s) => s.pendingStyleAnalysis);

  const switchDocumentTemplate = useAppStore((s) => s.switchDocumentTemplate);
  const applyStyleToCurrentDoc = useAppStore((s) => s.applyStyleToCurrentDoc);
  const saveStyleProfile = useAppStore((s) => s.saveStyleProfile);
  const deleteCustomStyle = useAppStore((s) => s.deleteCustomStyle);
  const importStyleOdsDialog = useAppStore((s) => s.importStyleOdsDialog);
  const exportStyleOdsDialog = useAppStore((s) => s.exportStyleOdsDialog);
  const startAnalyzeDocxForStyle = useAppStore(
    (s) => s.startAnalyzeDocxForStyle
  );
  const showToast = useAppStore((s) => s.showToast);

  // Local modal state — NEVER mutates the background document until explicit Apply/Save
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

  // Track extraction completion while modal is open so newly extracted .ods can be previewed cleanly
  const prevAnalysisModeRef = useRef<"extract" | "convert" | null>(null);
  const customIdsBeforeExtractRef = useRef<Set<string>>(new Set());

  // Initialize draft strictly when modal transitions from closed -> open
  useEffect(() => {
    if (!open) return;
    const state = useAppStore.getState();
    setBaseTemplate(cloneStyleProfile(state.templateSnapshot));
    setDraft(cloneStyleProfile(state.getActiveStyle()));
    setIsNewDraft(false);
    setSwitchedTemplateId(null);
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
        setBaseTemplate(cloneStyleProfile(added));
        setDraft(cloneStyleProfile(added));
        setIsNewDraft(false);
        setSwitchedTemplateId(added.id);
      }
    }
    prevAnalysisModeRef.current = curMode;
  }, [open, pendingStyleAnalysis, customStyles]);

  // Escape closes StyleStudioModal ONLY when StyleRoleMappingModal is not stacked on top
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (useAppStore.getState().pendingStyleAnalysis) return;
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, setOpen]);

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

  // ONLY switch preview inside modal — NEVER touch background document
  const handleSelectProfile = (p: StyleProfile, isLibraryTemplate: boolean) => {
    setBaseTemplate(cloneStyleProfile(p));
    setDraft(cloneStyleProfile(p));
    setIsNewDraft(false);
    setSwitchedTemplateId(isLibraryTemplate ? p.id : null);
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
        setBaseTemplate(cloneStyleProfile(imported));
        setDraft(cloneStyleProfile(imported));
        setIsNewDraft(false);
        setSwitchedTemplateId(imported.id);
      }
    } finally {
      setImportingOds(false);
    }
  };

  const handleExportOds = async () => {
    if (validationError) {
      showToast("error", `无法导出非法样式：${validationError}`);
      return;
    }
    setExportingOds(true);
    try {
      await exportStyleOdsDialog(draft);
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

  // Primary action: Apply to current document ONLY (without polluting global template library)
  const handleApplyToCurrentDoc = () => {
    if (validationError) {
      showToast("error", `文档样式校验失败：${validationError}`);
      return;
    }

    if (switchedTemplateId !== null) {
      switchDocumentTemplate(switchedTemplateId, { keepOverrides: false });
    }

    const ok = applyStyleToCurrentDoc(draft);
    if (ok) {
      if (switchedTemplateId !== null && overrideCount > 0) {
        showToast(
          "success",
          `已切换至「${baseTemplate.name}」并应用 ${overrideCount} 项文档微调`
        );
      } else if (switchedTemplateId !== null) {
        showToast("success", `已将模板「${baseTemplate.name}」应用到当前文档`);
      } else if (overrideCount > 0) {
        showToast(
          "success",
          `已将 ${overrideCount} 项样式微调应用到当前文档（不影响全局模板库）`
        );
      } else {
        showToast("success", "当前文档样式已恢复为模板默认");
      }
      setOpen(false);
    }
  };

  // Secondary action: Save / update .ods template in local app data library AND apply to current doc
  const handleSaveAsOdsTemplate = async () => {
    if (validationError) {
      showToast("error", `模板样式校验失败：${validationError}`);
      return;
    }

    setSavingTemplate(true);
    try {
      const builtinMatch = BUILTIN_STYLE_PRESETS.find((b) => b.id === draft.id);
      const isBuiltinId = Boolean(builtinMatch);
      const isUpdatingExisting = isInstalledCustomDraft && !isBuiltinId;
      const trimmedName = draft.name.trim() || "自定义样式模板";
      const sanitizedCustomId =
        draft.id
          .trim()
          .replace(/[^A-Za-z0-9_-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 96) || `custom-${Date.now().toString(36)}`;
      const prepared: StyleProfile = isBuiltinId
        ? {
            ...cloneStyleProfile(draft),
            id: `custom-${Date.now().toString(36)}`,
            name:
              trimmedName === builtinMatch?.name && !trimmedName.endsWith("(自定义)")
                ? `${trimmedName} (自定义)`
                : trimmedName,
            category: "custom",
          }
        : {
            ...cloneStyleProfile(draft),
            id: sanitizedCustomId,
            name: trimmedName,
            category: draft.category || "custom",
          };

      const prevToastId = useAppStore.getState().toast?.id;
      await saveStyleProfile(prepared);

      const afterState = useAppStore.getState();
      if (
        afterState.toast?.id !== prevToastId &&
        afterState.toast?.type === "error"
      ) {
        return;
      }

      const saved =
        afterState.customStyles.find((s) => s.id === prepared.id) ??
        afterState.customStyles.find((s) => s.name === prepared.name) ??
        null;

      if (saved) {
        switchDocumentTemplate(saved.id, { keepOverrides: false });
        showToast(
          "success",
          isUpdatingExisting
            ? `已更新 .ods 模板「${saved.name}」并应用到当前文档`
            : `已保存为 .ods 模板「${saved.name}」并应用到当前文档`
        );
      }
      setOpen(false);
    } finally {
      setSavingTemplate(false);
    }
  };

  // Rule specimen preview: evaluate pattern explicitly with force=true when numbering.enabled is true
  const h1SamplePrefix = draft.numbering.enabled
    ? formatHeadingNumber(1, [1, 0, 0, 0], draft.numbering, true)
    : "";
  const h2SamplePrefix = draft.numbering.enabled
    ? formatHeadingNumber(2, [1, 1, 0, 0], draft.numbering, true)
    : "";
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
                  样式契约工作室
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
                精确控制 Word (.docx) 版心、中西文字体、行距、编号契约与表格规范；点击取消不改动主文档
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
                          <label className="block text-[11px] text-zinc-500 mb-1">
                            文字颜色
                          </label>
                          <ColorSwatchInput
                            value={activeRoleSpec.color}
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
                  <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-3.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900">
                        <Hash className="w-3.5 h-3.5 text-indigo-600" />
                        <span>多级编号规范契约</span>
                      </div>
                      <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={draft.numbering.enabled}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              numbering: {
                                ...draft.numbering,
                                enabled: e.target.checked,
                              },
                            })
                          }
                          className="rounded accent-zinc-900 cursor-pointer"
                        />
                        <span>启用编号规范管理</span>
                      </label>
                    </div>

                    <div className="flex items-start gap-2 p-2.5 rounded-lg bg-indigo-50/70 border border-indigo-200/70 text-[11.5px] text-indigo-900 leading-relaxed">
                      <Info className="w-3.5 h-3.5 text-indigo-600 shrink-0 mt-0.5" />
                      <span>
                        多级编号规范契约（供 AI 写作参考、合规定检与一键重排；编译与预览永不自动注入编号，留空层级不受管）。
                      </span>
                    </div>

                    <p className="text-[11px] text-zinc-500">
                      支持占位符：
                      <code className="mx-1 px-1.5 py-0.5 rounded bg-white border border-zinc-200/80 font-mono text-[10.5px] text-zinc-700">
                        {"{zh1}"}~{"{zh4}"}
                      </code>
                      中文数字（一、二），
                      <code className="mx-1 px-1.5 py-0.5 rounded bg-white border border-zinc-200/80 font-mono text-[10.5px] text-zinc-700">
                        {"{n1}"}~{"{n4}"}
                      </code>
                      阿拉伯数字（1, 2）；任意层级留空则不校验、重排时保留原文前缀。
                    </p>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {(
                        [
                          {
                            key: "h1Pattern",
                            level: 1 as const,
                            label: "一级标题格式 (H1)",
                          },
                          {
                            key: "h2Pattern",
                            level: 2 as const,
                            label: "二级标题格式 (H2)",
                          },
                          {
                            key: "h3Pattern",
                            level: 3 as const,
                            label: "三级标题格式 (H3)",
                          },
                          {
                            key: "h4Pattern",
                            level: 4 as const,
                            label: "四级标题格式 (H4)",
                          },
                        ] as const
                      ).map((item) => {
                        const patternVal = draft.numbering[item.key];
                        const sample = patternVal.trim()
                          ? formatHeadingNumber(
                              item.level,
                              [1, 1, 1, 1],
                              draft.numbering,
                              true
                            )
                          : "";
                        return (
                          <div key={item.key}>
                            <div className="flex items-center justify-between mb-1">
                              <label className="text-[11px] text-zinc-500">
                                {item.label}
                              </label>
                              <span className="text-[10.5px] font-mono text-zinc-400">
                                {sample ? `样例：${sample}标题` : "不受管"}
                              </span>
                            </div>
                            <input
                              type="text"
                              value={patternVal}
                              placeholder="留空表示该级不受管"
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  numbering: {
                                    ...draft.numbering,
                                    [item.key]: e.target.value,
                                  },
                                })
                              }
                              className={`${FIELD_INPUT} font-mono`}
                            />
                          </div>
                        );
                      })}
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
                        <label className="block text-[11px] text-zinc-500 mb-1">
                          表头底色 (斑马纹 / 网格)
                        </label>
                        <ColorSwatchInput
                          value={draft.table.headerBg}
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
              onClick={() => void handleSaveAsOdsTemplate()}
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
              onClick={handleApplyToCurrentDoc}
              title="将当前排版参数仅应用到当前文档（不修改本机全局模板库）"
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 disabled:opacity-45 disabled:pointer-events-none text-white shadow-xs transition-colors cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>应用到当前文档</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
