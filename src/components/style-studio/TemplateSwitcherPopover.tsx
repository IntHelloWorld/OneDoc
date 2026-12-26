import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  FileText,
  FolderCog,
  Lock,
  Search,
} from "lucide-react";
import type { DotxTemplateEntry, StyleProfile } from "../../types/style";
import type { StudioEntryIntent } from "../../store/types";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { isNativeShellTemplateEntry, isReviewedTemplate } from "./styleStudioHelpers";

export interface SwitcherProfileOptions {
  intent?: StudioEntryIntent;
}

export interface TemplateSwitcherPopoverProps {
  currentLabel: string;
  customTemplates: readonly DotxTemplateEntry[];
  builtinProfiles?: readonly StyleProfile[];
  activeTemplateId: string;
  entryIntent: StudioEntryIntent;
  canSelectCurrentDoc: boolean;
  currentDocTitle?: string;
  hasEmbeddedSnapshotOnly: boolean;
  embeddedSnapshotProfile?: StyleProfile | null;
  isDirtyDraft: boolean;
  onSelectCurrentDoc: () => void;
  onSelectProfile: (profile: StyleProfile, options?: SwitcherProfileOptions) => void;
  onOpenLibraryManager: () => void;
}

type PendingSwitchAction =
  | { kind: "current_doc" }
  | { kind: "embedded" }
  | { kind: "custom"; entry: DotxTemplateEntry }
  | { kind: "builtin"; profile: StyleProfile };

export function TemplateSwitcherPopover({
  currentLabel,
  customTemplates,
  builtinProfiles = BUILTIN_STYLE_PRESETS,
  activeTemplateId,
  entryIntent,
  canSelectCurrentDoc,
  currentDocTitle,
  hasEmbeddedSnapshotOnly,
  embeddedSnapshotProfile,
  isDirtyDraft,
  onSelectCurrentDoc,
  onSelectProfile,
  onOpenLibraryManager,
}: TemplateSwitcherPopoverProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitchAction | null>(null);
  const changed = pendingSwitch?.kind === "custom" &&
    !isReviewedTemplate(customTemplates, pendingSwitch.entry);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const normalizedQuery = query.trim().toLowerCase();
  const matchesQuery = (name: string, category?: string) => {
    if (!normalizedQuery) return true;
    return (
      name.toLowerCase().includes(normalizedQuery) ||
      (category ?? "").toLowerCase().includes(normalizedQuery)
    );
  };

  const filteredCustom = useMemo(
    () =>
      customTemplates.filter((entry) =>
        entry.sourceKind !== "multibody_master" && matchesQuery(entry.name || entry.profile.name, entry.category)
      ),
    [customTemplates, normalizedQuery]
  );
  const filteredBuiltin = useMemo(
    () =>
      builtinProfiles.filter((profile) =>
        matchesQuery(profile.name, profile.category)
      ),
    [builtinProfiles, normalizedQuery]
  );

  const showCurrentDoc =
    canSelectCurrentDoc && matchesQuery(currentDocTitle || "当前文档");
  const showEmbedded =
    hasEmbeddedSnapshotOnly &&
    Boolean(embeddedSnapshotProfile) &&
    matchesQuery(
      embeddedSnapshotProfile?.name || "文档内嵌样式",
      embeddedSnapshotProfile?.category
    );

  const closePopover = () => {
    setOpen(false);
    setPendingSwitch(null);
    setQuery("");
  };

  useEffect(() => {
    if (!open || typeof document === "undefined" || typeof window === "undefined") {
      return;
    }
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target || containerRef.current?.contains(target)) return;
      closePopover();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closePopover();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  const executeSwitch = (action: PendingSwitchAction) => {
    if (action.kind === "current_doc") {
      onSelectCurrentDoc();
    } else if (action.kind === "embedded" && embeddedSnapshotProfile) {
      onSelectProfile(embeddedSnapshotProfile, {
        intent: "edit_saved_template",
      });
    } else if (action.kind === "custom") {
      onSelectProfile(action.entry.profile, {
        intent: "edit_saved_template",
      });
    } else if (action.kind === "builtin") {
      onSelectProfile(action.profile, {
        intent: "browse_builtin",
      });
    }
    closePopover();
  };

  const requestSwitch = (action: PendingSwitchAction) => {
    const alreadyActive =
      (action.kind === "current_doc" && entryIntent === "tune_active_doc") ||
      (action.kind === "embedded" &&
        entryIntent !== "tune_active_doc" &&
        activeTemplateId === embeddedSnapshotProfile?.id) ||
      (action.kind === "custom" &&
        entryIntent !== "tune_active_doc" &&
        activeTemplateId === action.entry.id) ||
      (action.kind === "builtin" &&
        entryIntent !== "tune_active_doc" &&
        activeTemplateId === action.profile.id);

    if (alreadyActive) {
      closePopover();
      return;
    }

    if (isDirtyDraft) {
      setPendingSwitch(action);
      return;
    }
    executeSwitch(action);
  };

  const hasAnyMatches =
    showCurrentDoc ||
    showEmbedded ||
    filteredCustom.length > 0 ||
    filteredBuiltin.length > 0;

  return (
    <div ref={containerRef} className="relative flex items-center">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (open) {
            closePopover();
          } else {
            setOpen(true);
          }
        }}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="studio-template-switcher-btn"
        className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-[12px] font-medium text-slate-800 hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer max-w-[220px]"
      >
        <span className="truncate">{currentLabel}</span>
        <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="切换编辑对象或模板"
          data-testid="studio-template-switcher-popover"
          className="absolute left-0 top-full mt-1.5 z-[70] w-[340px] max-w-[90vw] rounded-xl border border-slate-200/90 bg-white shadow-[0_18px_40px_-10px_rgba(15,23,42,0.22)] flex flex-col overflow-hidden"
        >
            <div className="p-2.5 border-b border-slate-100">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索模板名称..."
                  aria-label="搜索模板名称"
                  data-testid="studio-switcher-search-input"
                  className="w-full h-8 pl-8 pr-2.5 rounded-lg border border-slate-200 bg-slate-50/70 text-[12px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-blue-500"
                />
              </div>
            </div>

            {pendingSwitch ? (
              <div
                data-testid="studio-switcher-dirty-guard"
                className="m-2.5 rounded-lg border border-amber-200 bg-amber-50 p-2.5 space-y-2"
              >
                <div className="flex items-start gap-2 text-[12px] text-amber-900">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  {changed ? <span role="alert">目标模板已更改或移除，请重新选择模板。</span>
                    : <span>当前草稿有未保存修改，切换将放弃未保存更改</span>}
                </div>
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPendingSwitch(null)}
                    data-testid="studio-switcher-dirty-cancel"
                    className="h-7 px-2.5 rounded-md border border-slate-200 bg-white text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={changed}
                    onClick={() => executeSwitch(pendingSwitch)}
                    data-testid="studio-switcher-dirty-confirm"
                    className="h-7 px-2.5 rounded-md bg-amber-600 text-[11px] font-medium text-white hover:bg-amber-700 cursor-pointer"
                  >
                    放弃并切换
                  </button>
                </div>
              </div>
            ) : null}

            <div className="max-h-[290px] overflow-y-auto p-1.5 space-y-2">
              {showCurrentDoc ? (
                <div>
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    当前打开文档
                  </div>
                  <button
                    type="button"
                    onClick={() => requestSwitch({ kind: "current_doc" })}
                    data-testid="studio-switcher-current-doc-item"
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-[12px] transition-colors cursor-pointer ${
                      entryIntent === "tune_active_doc"
                        ? "bg-blue-50 text-blue-800 font-medium"
                        : "text-slate-700 hover:bg-slate-100/80"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <span className="truncate">
                        {currentDocTitle ? `当前文档 (${currentDocTitle})` : "当前文档"}
                      </span>
                    </span>
                    {entryIntent === "tune_active_doc" ? (
                      <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    ) : null}
                  </button>
                </div>
              ) : null}

              {showEmbedded && embeddedSnapshotProfile ? (
                <div>
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    文档内嵌样式
                  </div>
                  <button
                    type="button"
                    onClick={() => requestSwitch({ kind: "embedded" })}
                    data-testid="studio-switcher-embedded-item"
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-[12px] transition-colors cursor-pointer ${
                      entryIntent !== "tune_active_doc" &&
                      activeTemplateId === embeddedSnapshotProfile.id
                        ? "bg-blue-50 text-blue-800 font-medium"
                        : "text-slate-700 hover:bg-slate-100/80"
                    }`}
                  >
                    <span className="truncate">
                      {embeddedSnapshotProfile.name || "文档内嵌样式"}
                    </span>
                    {entryIntent !== "tune_active_doc" &&
                    activeTemplateId === embeddedSnapshotProfile.id ? (
                      <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    ) : null}
                  </button>
                </div>
              ) : null}

              {filteredCustom.length > 0 ? (
                <div>
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    本机模板库
                  </div>
                  <div className="space-y-0.5">
                    {filteredCustom.map((entry) => {
                      const active =
                        entryIntent !== "tune_active_doc" && activeTemplateId === entry.id;
                      const isNative = isNativeShellTemplateEntry(entry);
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => requestSwitch({ kind: "custom", entry })}
                          data-testid={`studio-switcher-item-${entry.id}`}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-[12px] transition-colors cursor-pointer ${
                            active
                              ? "bg-blue-50 text-blue-800 font-medium"
                              : "text-slate-700 hover:bg-slate-100/80"
                          }`}
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            {isNative ? (
                              <Lock
                                className="w-3.5 h-3.5 text-amber-600 shrink-0"
                                aria-label="Word 原生母版壳体"
                              />
                            ) : null}
                            <span className="truncate">
                              {entry.name || entry.profile.name}
                            </span>
                          </span>
                          {active ? (
                            <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {filteredBuiltin.length > 0 ? (
                <div>
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    内置模板
                  </div>
                  <div className="space-y-0.5">
                    {filteredBuiltin.map((profile) => {
                      const active =
                        entryIntent !== "tune_active_doc" && activeTemplateId === profile.id;
                      return (
                        <button
                          key={profile.id}
                          type="button"
                          onClick={() => requestSwitch({ kind: "builtin", profile })}
                          data-testid={`studio-switcher-item-${profile.id}`}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-[12px] transition-colors cursor-pointer ${
                            active
                              ? "bg-blue-50 text-blue-800 font-medium"
                              : "text-slate-700 hover:bg-slate-100/80"
                          }`}
                        >
                          <span className="truncate">{profile.name}</span>
                          {active ? (
                            <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {!hasAnyMatches ? (
                <div className="py-6 text-center text-[12px] text-slate-400">
                  未找到匹配的模板
                </div>
              ) : null}
            </div>

            <div className="p-2 border-t border-slate-100 bg-slate-50/70">
              <button
                type="button"
                onClick={() => {
                  closePopover();
                  onOpenLibraryManager();
                }}
                data-testid="studio-open-library-manager-btn"
                className="w-full h-8 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white text-[12px] font-medium text-slate-700 hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer"
              >
                <FolderCog className="w-3.5 h-3.5 text-slate-500" />
                <span>管理模板库</span>
              </button>
            </div>
          </div>
      ) : null}
    </div>
  );
}
