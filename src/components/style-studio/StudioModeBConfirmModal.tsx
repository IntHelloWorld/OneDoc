import type { StudioDirectChanges } from "../../types/studioPageMap";
import { useLayoutEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Loader2,
  RefreshCw,
  Split,
  X,
} from "lucide-react";
import type { DocBlock } from "../../types/document";
import type {
  DocStyleOverrides,
  DotxRoleMap,
  DotxTemplateEntry,
  StudioTemplateSaveRequest,
  StudioTemplateSaveResult,
  StudioZoneSelection,
  StyleProfile,
  TemplateSnippet,
} from "../../types/style";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_GHOST_CLS,
  UI_BTN_SECONDARY_CLS,
  UI_INPUT_CLS,
} from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";
import { useStudioConfirmationFocus } from "./StudioUnsavedExitDialog";

export interface StudioModeBConfirmModalProps {
  open: boolean;
  directChanges?: StudioDirectChanges;
  nativeFixed?: boolean;
  exampleCount?: number;
  directAuthoring?: boolean;
  forceCopy?: boolean;
  interiorSave?: boolean;
  previewStale?: boolean;
  replacementReview?: string;
  useActiveDocumentSource?: boolean;
  documentSource?: DotxTemplateEntry;
  templateId?: string;
  expectedRevision?: string;
  initialName: string;
  description: string;
  category: string;
  baseProfile?: StyleProfile;
  effectiveProfile: StyleProfile;
  roleMap?: DotxRoleMap;
  headingNumberingMode?: "native" | "suppress" | "none";
  skeletonBlocks: readonly DocBlock[];
  snippets: readonly TemplateSnippet[];
  hasStructuralChanges: boolean;
  isBuiltinSource: boolean;
  isNewDraft: boolean;
  canUpgradeCurrentDoc: boolean;
  activeOdPath?: string | null;
  sourceNativeTemplateId?: string;
  sourceNativeShellHash?: string;
  sourceFilePath?: string;
  studioSessionId?: string;
  fieldRevision?: number;
  zoneSelection?: StudioZoneSelection;
  savePostAction?: "save_only" | "save_and_create_od";
  nextDocOverrides?: DocStyleOverrides;
  defaultApplyToLibrary: boolean;
  defaultUpgradeCurrentDoc: boolean;
  onCommitSave: (
    request: StudioTemplateSaveRequest,
    postSaveAction?: "save_only" | "save_and_create_od"
  ) => Promise<
    | { result: StudioTemplateSaveResult; error?: undefined }
    | { result: null; error: string }
  >;
  onRefreshLibrary: () => Promise<void>;
  onSaveSuccess: (result: StudioTemplateSaveResult) => void;
  onClose: () => void;
}

export function StudioModeBConfirmModal(props: StudioModeBConfirmModalProps) {
  if (!props.open) return null;
  return <StudioModeBConfirmModalBody {...props} />;
}

function StudioModeBConfirmModalBody({
  directAuthoring, directChanges, nativeFixed, exampleCount,
  forceCopy = false, interiorSave = false,
  previewStale,
  replacementReview,
  useActiveDocumentSource,
  documentSource,
  templateId,
  expectedRevision,
  initialName,
  description,
  category,
  baseProfile,
  effectiveProfile,
  roleMap,
  headingNumberingMode,
  skeletonBlocks,
  snippets,
  hasStructuralChanges,
  isBuiltinSource,
  isNewDraft,
  canUpgradeCurrentDoc,
  activeOdPath,
  sourceNativeTemplateId,
  sourceNativeShellHash,
  sourceFilePath,
  studioSessionId,
  fieldRevision,
  zoneSelection,
  savePostAction = "save_only",
  nextDocOverrides,
  defaultApplyToLibrary,
  defaultUpgradeCurrentDoc,
  onCommitSave,
  onRefreshLibrary,
  onSaveSuccess,
  onClose,
}: StudioModeBConfirmModalProps) {
  const mustCreateNew = interiorSave || forceCopy || isBuiltinSource || isNewDraft || !templateId;
  const [saveAsNew, setSaveAsNew] = useState(mustCreateNew);
  const [applyToLibrary, setApplyToLibrary] = useState(
    hasStructuralChanges || mustCreateNew || defaultApplyToLibrary
  );
  const [upgradeCurrentDocument, setUpgradeCurrentDocument] = useState(
    canUpgradeCurrentDoc && !forceCopy && defaultUpgradeCurrentDoc
  );
  const [targetName, setTargetName] = useState(() =>
    forceCopy ? `${initialName}（副本）` : isBuiltinSource && !isNewDraft ? `${initialName} (自定义)` : initialName
  );
  const [submitting, setSubmitting] = useState(false);
  const cancelRef = useStudioConfirmationFocus(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const saveError = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (nativeFixed && errorMsg && !submitting) saveError.current?.focus();
  }, [nativeFixed,errorMsg,submitting]);

  const [reviewed, setReviewed] = useState(false);
  const [retryAction, setRetryAction] = useState(savePostAction);
  const requiresReview = Boolean(replacementReview && (!saveAsNew || upgradeCurrentDocument));
  const blocked = submitting || (requiresReview && !reviewed) || (directAuthoring && !studioSessionId);
  const lockApplyToLibrary = directAuthoring || hasStructuralChanges || mustCreateNew || saveAsNew;

  const isSharedStyleConflict = !directAuthoring && Boolean(
    errorMsg?.includes("[SHARED_STYLE_CONFLICT]")
  );
  const isCasConflict = Boolean(errorMsg?.includes("[TEMPLATE_CAS_CONFLICT]"));
  const defaultConflictStrategy: "reject" | "split_derived" =
    roleMap?.primaryContentOwners &&
    Object.keys(roleMap.primaryContentOwners).length > 0
      ? "split_derived"
      : "reject";

  const executeSave = async (
    strategy: "reject" | "split_derived",
    explicitPostAction?: "save_only" | "save_and_create_od"
  ) => {
    if (blocked) return;
    if (!applyToLibrary && !upgradeCurrentDocument) return;
    const cleanName = targetName.trim();
    if (!cleanName) {
      setErrorMsg("模板名称不能为空");
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const headings = skeletonBlocks.filter((b) => b.type === "heading");
      // A document snapshot and the installed template may share an ID but
      // have different fixed text. Only an in-place library write targets disk.
      const source = saveAsNew || !applyToLibrary ? documentSource : undefined;
      const revision = source ? source.templateRevision : expectedRevision;
      const nativeId = source ? source.id : sourceNativeTemplateId;
      const shellHash = source ? source.shellHash : sourceNativeShellHash;
      const target = {
        ...(!saveAsNew && templateId ? { templateId } : {}),
        ...(!saveAsNew && revision ? { expectedRevision: revision } : {}),
        name: cleanName,
        ...(description.trim() ? { description: description.trim() } : {}),
        category: saveAsNew ? "custom" : category || "custom",
        effectiveProfile,
        ...(headingNumberingMode ? { headingNumberingMode } : {}),
        ...(studioSessionId && applyToLibrary ? { sessionId: studioSessionId, expectedFieldRevision: fieldRevision } : {}),
      };
      const req: StudioTemplateSaveRequest = directAuthoring ? {
        ...target,
        directAuthoring: true,
        ...(directChanges && { directChanges }),
        applyToLibrary: true,
        upgradeCurrentDocument: false,
      } : {
        ...target,
        ...(baseProfile ? { baseProfile } : {}),
        ...(roleMap ? { roleMap } : {}),
        ...(headings.length > 0
          ? { skeleton: { version: 1, blocks: headings } }
          : { clearSkeleton: true }),
        ...(snippets.length > 0
          ? { snippets: [...snippets] }
          : { clearSnippets: true }),
        sharedStyleConflictStrategy: strategy,
        applyToLibrary,
        upgradeCurrentDocument: canUpgradeCurrentDoc && upgradeCurrentDocument,
        ...(activeOdPath && (useActiveDocumentSource || (canUpgradeCurrentDoc && upgradeCurrentDocument))
          ? { activeOdPath } : {}),
        ...(nativeId ? { sourceNativeTemplateId: nativeId } : {}),
        ...(shellHash ? { sourceNativeShellHash: shellHash } : {}),
        ...(!studioSessionId && sourceFilePath?.trim() ? { sourceFilePath: sourceFilePath.trim() } : {}),
        ...(zoneSelection ? { zoneSelection } : {}),
        ...(nextDocOverrides ? { nextDocOverrides } : {}),
      };

      const chosenPostAction = explicitPostAction ?? savePostAction;
      setRetryAction(chosenPostAction);
      const outcome = await onCommitSave(req, chosenPostAction);
      if (outcome.result) {
        onSaveSuccess(outcome.result);
      } else {
        setErrorMsg(outcome.error);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRefreshLatest = async () => {
    setSubmitting(true);
    try {
      await onRefreshLibrary();
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      open
      onClose={onClose}
      layer="stacked"
      size="md"
      closeDisabled={submitting}
      ariaLabelledBy="mode-b-confirm-title"
      panelClassName="flex flex-col max-h-[86vh] onedoc-modal-shadow"
    >
      <div
        data-testid="studio-mode-b-confirm-modal"
        className="flex flex-col flex-1 min-h-0"
      >
        <div className="px-5 py-3.5 border-b border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex items-center justify-between gap-3 shrink-0">
          <h2
            id="mode-b-confirm-title"
            className="text-sm font-semibold text-[#0F172A]"
          >
            确认保存范围与目标
          </h2>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="关闭保存确认弹窗"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs text-[#0F172A] bg-white">
          {previewStale && (
            <p role="status" className="rounded-lg bg-blue-50 px-3 py-2 text-blue-800">
              预览尚未更新。将保存当前设置，取消后可先刷新预览。
            </p>
          )}
          {requiresReview && (
            <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-amber-950">
              <p>{replacementReview}</p>
              <label className="flex items-start gap-2 cursor-pointer">
                <input type="checkbox" checked={reviewed} disabled={submitting}
                  data-testid="studio-replace-confirm"
                  onChange={event => setReviewed(event.target.checked)} />
                已核对差异，确认替换原版面和填写项
              </label>
            </div>
          )}
          {isBuiltinSource && (
            <div className="p-3 rounded-xl bg-[#EFF6FF] border border-[#BFDBFE] text-[#1E3A8A] text-[11.5px] leading-relaxed">
              内置预设模板保持只读，本次保存将另存为新模板并写入本机模板库。
            </div>
          )}

          {directAuthoring && !studioSessionId && <p role="alert" className="text-rose-700">
            模板草稿已失效，请取消并重新加载。
          </p>}
          {interiorSave && <p data-testid="studio-interior-save" className="rounded-lg bg-amber-50 px-3 py-2 leading-5 text-amber-950">
            本次固定范围和正文归属将另存为新模板。原模板及已创建的文档保持不变。
          </p>}
          {directAuthoring && nativeFixed && (
            <p data-testid="studio-native-fixed-save" className="rounded-lg bg-blue-50 px-3 py-2 text-blue-900 leading-5">
              模板保留示例和初始内容，分享前请核对个人信息。新建文档保留固定内容和可写区的初始内容，填写项只带入设定的初始值。
              {!!exampleCount && <strong className="mt-2 block text-amber-900" data-testid="studio-save-examples">
                {exampleCount} 项仅作示例的内容会随模板保存和导出，新建文档不含这些示例。可在「新建文档效果」中核对。
              </strong>}
            </p>
          )}
          {directAuthoring && !nativeFixed && (
            <p className="rounded-lg bg-blue-50 px-3 py-2 text-blue-900 leading-5">
              模板将保留全部文字、表格和图片，包括填写项的示例原文和初始值。保存前请核对个人信息。
              新文档的填写项只带入明确设置的初始值，未设置时留空。固定范围内也可填写，其他固定内容受保护。
              {!!exampleCount && <strong className="mt-2 block text-amber-900" data-testid="studio-save-examples">
                {exampleCount} 项仅作示例的内容会随模板保存和导出，新建文档不含这些示例。
                分享前可取消保存，在页边选择示例，删除或替换为通用示例。
              </strong>}
            </p>
          )}
          {!directAuthoring && hasStructuralChanges && !saveAsNew && (
            <div className="p-3 rounded-xl bg-[#FEF3C7]/75 border border-[#FDE68A] text-[#92400E] text-[11.5px] leading-relaxed">
              检测到结构性修改（填写项、正文范围、初始大纲、常用内容、模板名称或跨模板切换），已锁定勾选「更新本机模板库」，您可独立决定是否同步升级当前文档。
            </div>
          )}

          {!mustCreateNew && (
            <label className="flex items-center gap-2 text-xs text-[#475569] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={saveAsNew}
                disabled={submitting}
                onChange={(e) => {
                  const next = e.target.checked;
                  setSaveAsNew(next);
                  if (next || hasStructuralChanges) {
                    setApplyToLibrary(true);
                  }
                }}
                className="rounded accent-[#2563EB] cursor-pointer"
              />
              <span>另存为全新模板（不覆盖模板库中原有版本）</span>
            </label>
          )}

          <div>
            <label className="block text-[11px] font-medium text-[#475569] mb-1">
              {saveAsNew ? "新模板名称" : "模板名称"}
            </label>
            <input
              type="text"
              aria-label={saveAsNew ? "新模板名称" : "模板名称"}
              disabled={submitting}
              value={targetName}
              onChange={(e) => setTargetName(e.target.value)}
              placeholder="输入模板名称..."
              className={UI_INPUT_CLS}
            />
          </div>

          <div className="space-y-2.5">
            <label
              className={`flex items-start gap-2.5 p-3 rounded-xl border ${
                applyToLibrary
                  ? "bg-[#EFF6FF]/60 border-[#93C5FD]"
                  : "bg-[#FAFBFC] border-[rgba(15,23,42,0.08)]"
              } ${lockApplyToLibrary ? "cursor-not-allowed" : "cursor-pointer"}`}
            >
              <input
                type="checkbox"
                checked={applyToLibrary}
                disabled={submitting || lockApplyToLibrary}
                onChange={(e) => setApplyToLibrary(e.target.checked)}
                className="mt-0.5 rounded accent-[#2563EB]"
              />
              <div className="space-y-0.5">
                <div className="font-semibold text-[#0F172A]">更新本机模板库</div>
                <p className="text-[11px] text-[#64748B]">
                  保存版式与内容规范至本机 `.odtpl` 模板库，供后续新建或复用。
                </p>
              </div>
            </label>

            {!directAuthoring && <label
              className={`flex items-start gap-2.5 p-3 rounded-xl border ${
                !canUpgradeCurrentDoc
                  ? "bg-[#FAFBFC] border-[rgba(15,23,42,0.06)] opacity-55 cursor-not-allowed"
                  : upgradeCurrentDocument
                  ? "bg-[#EFF6FF]/60 border-[#93C5FD] cursor-pointer"
                  : "bg-[#FAFBFC] border-[rgba(15,23,42,0.08)] cursor-pointer"
              }`}
            >
              <input
                type="checkbox"
                checked={upgradeCurrentDocument}
                disabled={submitting || !canUpgradeCurrentDoc}
                onChange={(e) => setUpgradeCurrentDocument(e.target.checked)}
                className="mt-0.5 rounded accent-[#2563EB]"
              />
              <div className="space-y-0.5">
                <div className="font-semibold text-[#0F172A]">同时升级当前文档</div>
                <p className="text-[11px] text-[#64748B]">
                  {canUpgradeCurrentDoc
                    ? "将当前打开的 .od 文档绑定至此版本模板（保留全部正文与已填字段值）。"
                    : "当前工作区未打开可升级的 .od 文档，仅保存到本机模板库。"}
                </p>
              </div>
            </label>}
          </div>

          {errorMsg && (
            <div role="alert" ref={saveError} tabIndex={-1}
              className="p-3.5 rounded-xl bg-[#FDECEE] border border-[#F5C2C8] text-[#C2253A] space-y-2.5">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
                <span className="text-[11.5px] leading-relaxed break-all">
                  {errorMsg}
                </span>
              </div>

              {isSharedStyleConflict && (
                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    disabled={blocked}
                    onClick={() => void executeSave("split_derived", retryAction)}
                    className={`${UI_BTN_COBALT_CLS} px-3 py-1.5`}
                  >
                    <Split className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>拆分派生正文样式并保存</span>
                  </button>
                </div>
              )}

              {isCasConflict && (
                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleRefreshLatest()}
                    className={`${UI_BTN_SECONDARY_CLS} px-3 py-1.5`}
                  >
                    <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>刷新模板最新版本</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex flex-wrap items-center justify-end gap-2 shrink-0">
          <button
            ref={cancelRef}
            type="button"
            disabled={submitting}
            onClick={onClose}
            className={UI_BTN_GHOST_CLS}
          >
            {nativeFixed && errorMsg ? "返回草稿" : "取消"}
          </button>
          {savePostAction === "save_and_create_od" ? (
            <>
              <button
                type="button"
                disabled={
                  blocked ||
                  (!applyToLibrary && !upgradeCurrentDocument) ||
                  !targetName.trim()
                }
                onClick={() =>
                  void executeSave(defaultConflictStrategy, "save_only")
                }
                className={`${UI_BTN_SECONDARY_CLS} px-3`}
              >
                <span>仅保存模板</span>
              </button>
              <button
                type="button"
                disabled={
                  blocked ||
                  !applyToLibrary ||
                  !targetName.trim()
                }
                onClick={() =>
                  void executeSave(
                    defaultConflictStrategy,
                    "save_and_create_od"
                  )
                }
                className={`${UI_BTN_COBALT_CLS} px-4`}
              >
                {submitting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                ) : (
                  <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
                )}
                <span>保存模板并新建文档</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={
                blocked ||
                (!applyToLibrary && !upgradeCurrentDocument) ||
                !targetName.trim()
              }
              onClick={() =>
                void executeSave(defaultConflictStrategy, "save_only")
              }
              className={`${UI_BTN_COBALT_CLS} px-4`}
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
              ) : (
                <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
              )}
              <span>确认保存</span>
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
