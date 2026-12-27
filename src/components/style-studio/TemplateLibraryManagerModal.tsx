import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Copy,
  Download,
  Edit3,
  Lock,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type {
  DotxTemplateEntry,
  StyleProfile,
  TemplateEditCopySessionInfo,
} from "../../types/style";
import type { StudioEntryIntent } from "../../store/types";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { ModalDialog } from "../common/ModalDialog";
import { isNativeShellTemplateEntry, isReviewedTemplate } from "./styleStudioHelpers";
import { useStudioConfirmationFocus } from "./StudioUnsavedExitDialog";

export interface TemplateLibraryManagerModalProps {
  open: boolean;
  onClose: () => void;
  stylesLoaded: boolean;
  customTemplates: readonly DotxTemplateEntry[];
  builtinProfiles?: readonly StyleProfile[];
  activeTemplateId: string;
  entryIntent: StudioEntryIntent;
  isDirtyDraft: boolean;
  activeEditCopySession: TemplateEditCopySessionInfo | null;
  busyAction?: boolean;
  onEditCustomTemplate: (entry: DotxTemplateEntry) => void;
  onEditBuiltinProfile: (profile: StyleProfile) => void;
  onDuplicateCustomTemplate: (entry: DotxTemplateEntry) => Promise<void> | void;
  onDuplicateBuiltinProfile: (profile: StyleProfile) => Promise<void> | void;
  onRenameCustomTemplate: (
    entry: DotxTemplateEntry,
    nextName: string
  ) => Promise<void> | void;
  onDeleteCustomTemplate: (entry: DotxTemplateEntry) => Promise<void> | void;
  onImportTemplate: () => Promise<void> | void;
  onExportOdtpl: (entry: DotxTemplateEntry) => Promise<void> | void;
  onReloadUpgradeDiff: (entry: DotxTemplateEntry) => Promise<void> | void;
}

type PendingEditTarget =
  | { kind: "custom"; entry: DotxTemplateEntry }
  | { kind: "builtin"; profile: StyleProfile };

export function TemplateLibraryManagerModal(props: TemplateLibraryManagerModalProps) {
  return props.open ? <LibraryManagerBody {...props} /> : null;
}

function LibraryManagerBody({
  open,
  onClose,
  stylesLoaded,
  customTemplates,
  builtinProfiles = BUILTIN_STYLE_PRESETS,
  activeTemplateId,
  entryIntent,
  isDirtyDraft,
  activeEditCopySession,
  busyAction = false,
  onEditCustomTemplate,
  onEditBuiltinProfile,
  onDuplicateCustomTemplate,
  onDuplicateBuiltinProfile,
  onRenameCustomTemplate,
  onDeleteCustomTemplate,
  onImportTemplate,
  onExportOdtpl,
  onReloadUpgradeDiff,
}: TemplateLibraryManagerModalProps) {
  const [query, setQuery] = useState("");
  const closeRef = useStudioConfirmationFocus(open);
  const [pendingWrite, setPendingWrite] = useState<{
    kind: "rename" | "delete";
    entry: DotxTemplateEntry;
  } | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [pendingEditTarget, setPendingEditTarget] =
    useState<PendingEditTarget | null>(null);
  const cancelRef = useStudioConfirmationFocus(Boolean(pendingEditTarget), closeRef);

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
        matchesQuery(entry.name || entry.profile.name, entry.category)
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

  const executePendingEdit = (target: PendingEditTarget) => {
    if (target.kind === "custom") {
      onEditCustomTemplate(target.entry);
    } else {
      onEditBuiltinProfile(target.profile);
    }
    onClose();
  };

  const requestEditCustom = (entry: DotxTemplateEntry) => {
    const alreadyActive =
      entryIntent !== "tune_active_doc" && activeTemplateId === entry.id;
    const target: PendingEditTarget = { kind: "custom", entry };
    if (!alreadyActive && isDirtyDraft) {
      setPendingEditTarget(target);
      return;
    }
    executePendingEdit(target);
  };

  const requestEditBuiltin = (profile: StyleProfile) => {
    const alreadyActive =
      entryIntent !== "tune_active_doc" && activeTemplateId === profile.id;
    const target: PendingEditTarget = { kind: "builtin", profile };
    if (!alreadyActive && isDirtyDraft) {
      setPendingEditTarget(target);
      return;
    }
    executePendingEdit(target);
  };

  const handleStartRename = (entry: DotxTemplateEntry) => {
    setPendingWrite({ kind: "rename", entry });
    setRenameDraft(entry.name || entry.profile.name);
  };

  const handleCommitRename = async (entry: DotxTemplateEntry) => {
    if (busyAction) return;
    const trimmed = renameDraft.trim();
    const currentName = entry.name || entry.profile.name;
    if (!trimmed || trimmed === currentName) {
      setPendingWrite(null);
      return;
    }
    await onRenameCustomTemplate(entry, trimmed);
    setPendingWrite(null);
  };

  const handleConfirmDelete = async (entry: DotxTemplateEntry) => {
    await onDeleteCustomTemplate(entry);
    setPendingWrite(null);
  };

  const pendingTargetName = pendingEditTarget
    ? pendingEditTarget.kind === "custom"
      ? pendingEditTarget.entry.name || pendingEditTarget.entry.profile.name
      : pendingEditTarget.profile.name
    : "";
  const targetChanged = pendingEditTarget?.kind === "custom" &&
    !isReviewedTemplate(customTemplates, pendingEditTarget.entry);

  return (
    <ModalDialog
      open={open}
      onClose={pendingEditTarget ? () => setPendingEditTarget(null) : onClose}
      layer="stacked"
      size="lg"
      ariaLabel="管理模板库"
      panelClassName="max-h-[82vh] flex flex-col"
    >
      <div
        data-testid="template-library-manager-modal"
        className="flex flex-col max-h-[82vh]"
      >
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-slate-900">管理模板库</h2>
            <p className="text-[12px] text-slate-500 mt-0.5">
              编辑、复制、重命名、导出或删除本机模板，也可从内置预设复制派生
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void onImportTemplate()}
              data-testid="studio-library-import-btn"
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-200 bg-white text-[12px] font-medium text-slate-700 hover:bg-slate-50 hover:border-slate-300 disabled:opacity-50 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-slate-500" />
              <span>导入模板</span>
            </button>
            <button
              type="button"
              ref={closeRef}
              onClick={onClose}
              aria-label="关闭模板库管理"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/60 space-y-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索模板名称或分类..."
              aria-label="搜索模板库"
              data-testid="studio-library-search-input"
              className="w-full h-8 pl-8 pr-3 rounded-lg border border-slate-200 bg-white text-[12px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
            />
          </div>

          {pendingEditTarget ? (
            <div
              data-testid="studio-library-dirty-guard"
              className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2 text-[12px] text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                {targetChanged ? <span role="alert">「{pendingTargetName}」已更改或移除，请重新选择模板。</span>
                  : <span>当前草稿有未保存修改，切换到「{pendingTargetName}」将放弃未保存更改</span>}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  ref={cancelRef}
                  onClick={() => setPendingEditTarget(null)}
                  className="h-7 px-2.5 rounded-md border border-slate-200 bg-white text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={busyAction || targetChanged}
                  onClick={() => {
                    const target = pendingEditTarget;
                    setPendingEditTarget(null);
                    executePendingEdit(target);
                  }}
                  data-testid="studio-library-dirty-confirm"
                  className="h-7 px-2.5 rounded-md bg-amber-600 text-[11px] font-medium text-white hover:bg-amber-700 cursor-pointer"
                >
                  放弃并切换
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          <section className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              本机模板库{stylesLoaded && ` (${filteredCustom.length})`}
            </h3>

            {!stylesLoaded && (
              <p role="status" className="rounded-lg bg-blue-50 py-5 text-center text-[12px] text-blue-800">
                正在读取本机模板库…
              </p>
            )}
            {stylesLoaded && filteredCustom.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 py-5 text-center text-[12px] text-slate-400">
                {normalizedQuery ? "暂无匹配的本机自定义模板" : "暂无本机自定义模板"}
              </div>
            ) : (
              <div className="space-y-2">
                {filteredCustom.map((entry) => {
                  const displayName = entry.name || entry.profile.name;
                  const multiBody = entry.sourceKind === "multibody_master";
                  const isActive =
                    entryIntent !== "tune_active_doc" && activeTemplateId === entry.id;
                  const isNative = isNativeShellTemplateEntry(entry);
                  const hasUpgradeSession =
                    activeEditCopySession?.templateId === entry.id;
                  const dirty = isDirtyDraft && activeTemplateId === entry.id;
                  const pending = pendingWrite?.entry.id === entry.id ? pendingWrite : null;
                  const stale = pending && pending.entry.templateRevision !== entry.templateRevision;
                  const isRenaming = !multiBody && !dirty && !stale && pending?.kind === "rename";
                  const confirmedEntry = !dirty && !stale && pending?.kind === "delete" ? pending.entry : null;

                  return (
                    <div
                      key={entry.id}
                      data-testid={`studio-library-row-${entry.id}`}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1">
                        {isRenaming ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={renameDraft}
                              disabled={busyAction}
                              aria-label="输入新模板名称"
                              data-testid={`studio-library-rename-input-${entry.id}`}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  void handleCommitRename(entry);
                                } else if (e.key === "Escape") {
                                  setPendingWrite(null);
                                }
                              }}
                              className="h-7 px-2 rounded border border-blue-400 text-[12px] text-slate-800 focus:outline-none min-w-[180px]"
                            />
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => void handleCommitRename(entry)}
                              data-testid={`studio-library-rename-save-${entry.id}`}
                              className="h-7 px-2.5 rounded bg-blue-600 text-[11px] font-medium text-white hover:bg-blue-700 cursor-pointer"
                            >
                              确认
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingWrite(null)}
                              className="h-7 px-2 rounded border border-slate-200 text-[11px] text-slate-600 hover:bg-slate-50 cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 min-w-0">
                            {isNative ? (
                              <Lock
                                className="w-3.5 h-3.5 text-amber-600 shrink-0"
                                aria-label="Word 原生母版壳体"
                              />
                            ) : null}
                            <span className="text-[13px] font-medium text-slate-800 truncate">
                              {displayName}
                            </span>
                            {entry.category ? (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] text-slate-600 shrink-0">
                                {entry.category}
                              </span>
                            ) : null}
                            {isActive ? (
                              <span className="px-1.5 py-0.5 rounded bg-blue-50 text-[10px] font-medium text-blue-700 shrink-0">
                                当前编辑
                              </span>
                            ) : null}
                          </div>
                        )}
                        {multiBody && <p className="mt-1 text-[11px] text-slate-600">
                          可调整中间固定范围。修改后另存为新模板，保留原版本。
                        </p>}
                        {dirty || stale ? (
                          <p role="status" className="mt-1 text-[11px] text-amber-800">
                            {dirty
                              ? "当前草稿有未保存修改，保存或放弃后才能重命名或删除。复制和导出使用已保存版本。"
                              : "模板版本已变化，请核对后重新操作。"}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-1 shrink-0">
                        {!multiBody && hasUpgradeSession ? (
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void onReloadUpgradeDiff(entry)}
                            data-testid={`studio-library-reload-diff-${entry.id}`}
                            className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-amber-200 bg-amber-50 text-[11px] font-medium text-amber-800 hover:bg-amber-100 cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>重新读取升级差异</span>
                          </button>
                        ) : null}

                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={event => { event.currentTarget.focus(); requestEditCustom(entry); }}
                          data-testid={`studio-library-edit-${entry.id}`}
                          className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-200 bg-white text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3 text-slate-500" />
                          <span>编辑</span>
                        </button>

                        {!multiBody && <><button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void onDuplicateCustomTemplate(entry)}
                          data-testid={`studio-library-duplicate-${entry.id}`}
                          className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-200 bg-white text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <Copy className="w-3 h-3 text-slate-500" />
                          <span>复制</span>
                        </button>

                        <button
                          type="button"
                          disabled={busyAction || dirty}
                          onClick={() => handleStartRename(entry)}
                          data-testid={`studio-library-rename-${entry.id}`}
                          className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-200 bg-white text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3 text-slate-500" />
                          <span>重命名</span>
                        </button>
                        </>}

                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void onExportOdtpl(entry)}
                          data-testid={`studio-library-export-${entry.id}`}
                          className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-200 bg-white text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <Download className="w-3 h-3 text-slate-500" />
                          <span>导出 .odtpl</span>
                        </button>

                        {confirmedEntry ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busyAction}
                              onClick={() => void handleConfirmDelete(confirmedEntry)}
                              data-testid={`studio-library-delete-confirm-${entry.id}`}
                              className="h-7 px-2 rounded-md bg-rose-600 text-[11px] font-medium text-white hover:bg-rose-700 cursor-pointer"
                            >
                              确认删除
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingWrite(null)}
                              className="h-7 px-2 rounded-md border border-slate-200 text-[11px] text-slate-600 hover:bg-slate-50 cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={busyAction || dirty || !entry.templateRevision?.trim()}
                            title={!entry.templateRevision?.trim() ? "缺少模板版本，请重新加载模板库。" : undefined}
                            onClick={() => setPendingWrite({ kind: "delete", entry })}
                            data-testid={`studio-library-delete-${entry.id}`}
                            className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-200 bg-white text-[11px] font-medium text-rose-600 hover:bg-rose-50 hover:border-rose-200 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>删除</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              内置模板 ({filteredBuiltin.length})
            </h3>
            {filteredBuiltin.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 py-5 text-center text-[12px] text-slate-400">
                暂无匹配的内置预设
              </div>
            ) : (
              <div className="space-y-2">
                {filteredBuiltin.map((profile) => {
                  const isActive =
                    entryIntent !== "tune_active_doc" && activeTemplateId === profile.id;
                  return (
                    <div
                      key={profile.id}
                      data-testid={`studio-library-row-${profile.id}`}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[13px] font-medium text-slate-800 truncate">
                          {profile.name}
                        </span>
                        {profile.category ? (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] text-slate-600 shrink-0">
                            {profile.category}
                          </span>
                        ) : null}
                        {isActive ? (
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 text-[10px] font-medium text-blue-700 shrink-0">
                            当前预览
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={event => { event.currentTarget.focus(); requestEditBuiltin(profile); }}
                          data-testid={`studio-library-edit-${profile.id}`}
                          className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-200 bg-white text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3 text-slate-500" />
                          <span>编辑</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void onDuplicateBuiltinProfile(profile)}
                          data-testid={`studio-library-duplicate-${profile.id}`}
                          className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-200 bg-white text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          <Copy className="w-3 h-3 text-slate-500" />
                          <span>复制</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </ModalDialog>
  );
}
