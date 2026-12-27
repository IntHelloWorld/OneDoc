import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle, ArrowLeft, Check, ChevronRight, Download, FilePlus2,
  FileText, Files, FolderOpen, Library, PanelRight, Redo2, RefreshCw, ScanLine,
  RotateCcw, Save, Settings2, Undo2, X,
} from "lucide-react";
import type { DotxTemplateEntry } from "../../types/style";
import { UI_BTN_COBALT_CLS, UI_BTN_SECONDARY_CLS, UI_INPUT_CLS } from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";
import { retainedExamples } from "./directExamplePlan";
import { DirectStudioCanvas, type DirectPageSource } from "./DirectStudioCanvas";
import { DirectPageSettings } from "./DirectPageSettings";
import { StudioOverlayModals } from "./StudioOverlayModals";
import { useStudioConfirmationFocus } from "./StudioUnsavedExitDialog";
import { directDraftProfile } from "./studioDraftDerived";
import { isReviewedTemplate } from "./styleStudioHelpers";
import { useDirectStudioControls, type Studio } from "./useDirectStudioControls";
import { isImportedDraft, useDirectStudioSession } from "./useDirectStudioSession";

interface Props {
  studio: Studio;
  master?: DotxTemplateEntry;
  onLegacy(): void;
}

const tool = "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg p-2 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-950 aria-pressed:bg-blue-50 aria-pressed:text-blue-700 disabled:cursor-default disabled:opacity-35";
const row = "flex w-full items-center gap-2.5 rounded-lg p-2.5 text-left text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer";

const views = [
  ["authoring", "编辑", "编辑模板内容和样式"],
  ["complete", "完整示例", "查看含示例和填写样例的 Word 排版"],
  ["starting", "新建文档效果", "查看新建文档的 Word 排版，不含仅作示例的内容"],
] as const;

export function DirectStudioWorkspace({ studio, master, onLegacy }: Props) {
  const path = master ? undefined : studio.sourceDocxPath?.trim();
  const [ready, setReady] = useState(false);
  const [page, setPage] = useState<DirectPageSource>();
  const [editingPage, setEditingPage] = useState<DirectPageSource>();
  const settingsButton = useRef<HTMLButtonElement>(null);
  const empty = !master && !path;
  const changed = !!master && !isReviewedTemplate(studio.dotxTemplates, master);
  const { session, error, retry } = useDirectStudioSession({
    sourceFilePath: path, sourceFirst: studio.sourceFirst, libraryEntry: master, baseProfile: studio.baseTemplate,
    resetKey: String(studio.draftResetSeq),
  });
  const source = session && "sourceDocKey" in session ? session : null;
  const register = studio.setExemplarSession;
  useLayoutEffect(() => {
    register(isImportedDraft(session) ? session : null);
    return () => register(null);
  }, [session, register]);

  const invalid = session && session.fieldRevision !== 0 ? "模板填写项已更改，请重新打开模板。" : undefined;
  const sourceBody = source?.sourceBody;
  const controls = useDirectStudioControls(studio, master, Boolean(session && !invalid && !changed), !!sourceBody);
  const {
    busy, dirty, view, setView, reviewing, enterReview, exitReview, history, properties, setProperties, closeProperties,
    resetting, setResetting, save, saveBlocked, pick, create,
  } = controls;
  const profile = useMemo(() => master ? studio.draft : directDraftProfile(
    studio.draft, studio.baseTemplate, history.bodyEdited ? undefined : sourceBody,
  ), [studio.draft, studio.baseTemplate, master, history.bodyEdited, sourceBody]);
  const saveCopy = master?.sourceKind === "multibody_master" || history.changes?.sourceRegionCount !== undefined || !!history.changes?.operations.some(o => o.type === "applyRange");
  const exampleIds = session && "exampleIds" in session ? session.exampleIds : undefined;
  const nativeLibrary = master?.slotMeta?.kind === "bodyTag" && (master.sourceKind === "multibody_master" ||
    (master.sourceKind === "direct_master" && (master.slotMeta.hasPrefix || master.slotMeta.hasSuffix)))
    ? { multiBody:master.sourceKind === "multibody_master", exampleIds } : undefined;
  const nativeFixed = !!history.changes?.sourceRange || !!page?.content.nativeFixed || !!nativeLibrary;
  const closeReset = useStudioConfirmationFocus(resetting);
  const closeSettings = () => {
    setEditingPage(undefined);
    controls.setEditing(false);
    settingsButton.current?.focus();
  };
  useLayoutEffect(() => {
    if (editingPage && editingPage !== page) {
      setEditingPage(undefined);
      controls.setEditing(false);
    }
  }, [editingPage, page, controls.setEditing]);
  const message = controls.error || invalid || studio.validationError;
  const status = studio.savingTemplate ? "正在保存" : changed ? "版本已更改" : dirty ? "未保存"
    : master ? "已保存" : "新草稿";
  const label = path?.split(/[\\/]/).pop();

  function legacy() {
    studio.requestSwitch(() => {
      studio.setDraft(history.opened);
      studio.clearNumberingDecision();
      studio.setTab("segment");
      onLegacy();
    });
  }

  return (
    <>
      <section data-testid="studio-direct-workspace" aria-label="制作模板" data-source-range={reviewing}
        onClickCapture={event => {
          if (event.target instanceof Element) event.target.closest("button")?.focus();
        }}
        className="fixed inset-0 z-40 flex min-w-0 flex-col overflow-hidden bg-slate-100 text-slate-900">
        <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-slate-200 bg-white px-3 py-2.5 lg:px-5">
          <button type="button" disabled={busy} ref={controls.first} aria-label="返回工作区"
            title="返回工作区" data-testid="studio-return-btn" className={tool}
            onClick={studio.requestReturnToWorkspace}><ArrowLeft size={17} /></button>
          <div className="mr-auto flex min-w-36 flex-1 items-center gap-2.5">
            <div className="hidden size-8 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-700 md:flex">
              <FileText size={18} aria-hidden />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="shrink-0 text-sm font-semibold tracking-tight">制作模板</h1>
                {reviewing ? <span className="truncate rounded bg-blue-50 px-1.5 py-0.5 text-xs text-blue-800">选择可写区</span>
                  : !empty && <div role="status" data-testid={dirty ? "studio-dirty-badge" : "studio-direct-status"}
                  className="flex items-center gap-1 whitespace-nowrap text-[11px] text-slate-500">
                  {dirty ? <span className="size-1.5 rounded-full bg-amber-500" />
                    : master ? <Check size={12} className="text-emerald-600" /> : null}
                  {status}
                </div>}
                {nativeFixed && !reviewing && <span className="truncate rounded bg-blue-50 px-1.5 py-0.5 text-xs text-blue-800"
                  data-testid="studio-native-fixed">原稿划区 · 保留固定版式</span>}
              </div>
              {reviewing ? <div className="truncate text-xs text-slate-600" title={label}>{label}</div>
                : !empty && <input aria-label="模板名称" data-testid="studio-direct-name" value={studio.draft.name}
                title={studio.draft.name} disabled={busy || changed} placeholder="输入模板名称"
                onChange={e => history.change("name", e.target.value)} onBlur={history.finish}
                className="-ml-1 block h-5 w-full max-w-72 truncate rounded border border-transparent px-1 text-xs text-slate-600 outline-none hover:bg-slate-50 focus:border-blue-400 focus:bg-white focus:text-slate-900" />}
            </div>
          </div>
          {reviewing ? <div className="flex items-center gap-1">
            {history.undoSource && <button type="button" className={tool} onClick={history.undo}
              disabled={busy || !session || !!invalid} aria-label="撤销" title="撤销重置 (Ctrl+Z)">
              <Undo2 size={16} />撤销重置</button>}
            {history.redoSource && <button type="button" className={tool} onClick={history.redo}
              disabled={busy || !session || !!invalid} aria-label="重做" title="重做划区 (Ctrl+Y)">
              <Redo2 size={16} />重做划区</button>}
            <button type="button" data-testid="studio-source-range-pick" className={tool} disabled={busy}
              onClick={() => void pick(true)}><FolderOpen size={15} />更换原稿</button>
            <button type="button" data-testid="studio-source-range-exit" className={UI_BTN_SECONDARY_CLS}
              disabled={busy} onClick={exitReview}>退出划区</button>
          </div> : !empty && <div className="flex items-center gap-0.5">
            <button type="button" className={tool} onClick={history.undo} disabled={!history.canUndo || busy || changed}
              title="撤销 (Ctrl+Z)" aria-label="撤销"><Undo2 size={16} /></button>
            <button type="button" className={tool} onClick={history.redo} disabled={!history.canRedo || busy || changed}
              title="重做 (Ctrl+Y)" aria-label="重做"><Redo2 size={16} /></button>
            <span className="mx-1.5 h-5 w-px bg-slate-200" />
            <div role="group" aria-label="模板视图" className="flex gap-0.5 rounded-lg bg-slate-100 p-0.5">
              {views.map(([mode, title, hint]) =>
                <button type="button" key={mode} aria-pressed={view === mode} disabled={!session || busy}
                  data-testid={"studio-direct-" + mode} title={hint} onClick={() => setView(mode)}
                  className="cursor-pointer whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-blue-700 aria-pressed:bg-white aria-pressed:text-blue-700 aria-pressed:shadow-sm disabled:opacity-50">
                  {title}
                </button>)}
            </div>
            {path && <button type="button" className={tool + " ml-1"} aria-pressed={view === "reference"}
              aria-label="对照原稿" title="对照原稿" disabled={!session || busy} data-testid="studio-direct-reference"
              onClick={() => setView(view === "reference" ? "authoring" : "reference")}>
              <Files size={15} />原稿
            </button>}
          </div>}
          <div className="flex items-center gap-1">
            <button type="button" className={tool} disabled={busy} title="模板库" aria-label="模板库"
              data-testid="studio-direct-library" onClick={() => studio.setLibraryManagerOpen(true)}>
              <Library size={16} /><span className="hidden lg:inline">模板库</span>
            </button>
            {!empty && !reviewing && <button type="button" ref={controls.trigger} className={tool} aria-pressed={properties}
              disabled={busy} aria-label="模板属性" title="模板属性" data-testid="studio-direct-properties"
              onClick={() => setProperties(!properties)}>
              <PanelRight size={16} /><span className="hidden xl:inline">属性</span>
            </button>}
          </div>
          {master && !dirty && !changed && <button type="button" data-testid="studio-direct-create" onClick={() => void create()}
            disabled={busy || !session || Boolean(invalid)} className={UI_BTN_SECONDARY_CLS}>
            <FilePlus2 size={15} />新建文档
          </button>}
          {!empty && !reviewing && <button type="button" className={UI_BTN_COBALT_CLS} disabled={saveBlocked}
            title={saveCopy ? "另存为新模板 (Ctrl+S)" : "保存模板 (Ctrl+S)"} onClick={save} data-testid="studio-primary-save-btn">
            <Save size={15} />{saveCopy ? "另存为新模板" : "保存模板"}
          </button>}
        </header>

        {message && <p role="alert" className="bg-amber-50 px-5 py-2 text-xs text-amber-900">{message}</p>}
        <div className="relative flex min-h-0 flex-1">
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            {changed && <div role="alert" className="flex items-center gap-3 bg-amber-50 px-5 py-2 text-xs text-amber-900">
              <span>模板已更改或移除。草稿暂时只读，请重新加载或在模板库中选择其他模板。</span>
              <button type="button" data-testid="studio-direct-retry" className={UI_BTN_SECONDARY_CLS}
                disabled={busy} onClick={() => void studio.refreshDotxLibrary()}>重新加载模板</button>
            </div>}
            {empty ? (
              <div className="m-auto flex max-h-full max-w-md flex-col items-center overflow-y-auto p-8 text-center">
                <div className="mb-6 flex size-20 items-center justify-center rounded-2xl border border-slate-200 bg-white shadow-sm">
                  <FileText size={36} strokeWidth={1.4} className="text-blue-600" />
                </div>
                <h2 className="text-xl font-semibold tracking-tight">从 Word 文档制作模板</h2>
                <p className="mb-6 mt-2 text-sm leading-6 text-slate-500">保留原文、表格和图片。用模板新建的文档可以独立编辑，原稿保持不变。</p>
                <div className="flex flex-wrap justify-center gap-2">
                  <button type="button" className={UI_BTN_COBALT_CLS} data-testid="studio-direct-pick"
                    disabled={busy} onClick={() => void pick()}><FolderOpen size={16} />选择 Word 文档</button>
                  <button type="button" className={UI_BTN_SECONDARY_CLS} data-testid="studio-source-range-pick"
                    disabled={busy} onClick={() => void pick(true)}><ScanLine size={16} />从原稿划区</button>
                </div>
                <p className="mt-3 text-xs leading-5 text-slate-600">选择「从原稿划区」可指定正文，其余内容固定。只选一处时仅能编辑正文。要填写固定文字或表格，请选至少两处不相邻的正文。</p>
                <button type="button" className="mt-5 text-xs text-slate-500 hover:text-slate-900"
                  data-testid="studio-legacy-mode" disabled={busy} onClick={legacy}>传统划区制模</button>
              </div>
            ) : changed && !session ? null : error ? (
              <div role="alert" className="m-auto flex max-w-lg flex-col items-center gap-4 p-8 text-center text-sm">
                <AlertCircle size={24} className="text-amber-600" />
                <p className="break-all leading-6">{error}</p>
                <button type="button" data-testid="studio-direct-retry" className={UI_BTN_SECONDARY_CLS}
                  onClick={retry}
                  disabled={busy}><RefreshCw size={14} />重试</button>
              </div>
            ) : (
              <DirectStudioCanvas onPageSource={setPage} session={session} profile={profile} view={view} onReadyChange={setReady}
                nativeLibrary={nativeLibrary}
                reviewSource={reviewing && !invalid ? history.acceptSource : undefined}
                onReviewSource={!reviewing && source && !invalid && !history.changes ? enterReview : undefined}
                changes={history.changes} restoreId={history.restoreId} restoreRange={history.restoreRange}
                onCommitCells={history.commitCells}
                onCommit={history.commit} onApplyStyle={history.applyStyle} disabled={busy || changed}
                onOpenChange={controls.setEditing}
                headingNumberingMode={studio.effectiveHeadingNumberingMode} />
            )}
          </main>
          {properties && <aside aria-label="模板属性"
            className="absolute inset-y-0 right-0 z-10 w-72 max-w-full overflow-y-auto border-l border-slate-200 bg-white p-4 shadow-lg lg:static lg:shadow-none">
            <div className="mb-5 flex items-center justify-between">
              <h2 className="text-sm font-semibold">模板属性</h2>
              <button type="button" className={tool} aria-label="收起模板属性" onClick={closeProperties}><X size={15} /></button>
            </div>
            <button type="button" ref={settingsButton} className={row + " mb-4 bg-blue-50 text-blue-800"}
              data-testid="studio-page-settings" disabled={nativeFixed || busy || changed || !page}
              title={nativeFixed ? "原稿划区模板保留原有版式" : page ? "调整整份模板或单节版式、标题编号和目录" : "请在当前模板页面完成排版后设置"}
              onClick={() => {
                if (nativeFixed || !page?.current()) return;
                setEditingPage(page);
                controls.setEditing(true);
              }}>
              <Settings2 size={15} />页面与目录<ChevronRight size={14} className="ml-auto" />
            </button>
            {label && <div className="mb-5 text-xs text-slate-500">
              <p className="mb-1.5 font-medium text-slate-800">原稿</p>
              <p className="break-all">{label}</p>
            </div>}
            <label className="block text-xs font-medium text-slate-800">
              模板说明
              <textarea rows={4} disabled={busy || changed} value={profile.description} data-testid="studio-direct-description"
                placeholder="简要说明模板的用途" className={UI_INPUT_CLS + " mt-2 resize-y font-normal"}
                onChange={e => history.change("description", e.target.value)} onBlur={history.finish} />
            </label>
            <div className="mt-5 space-y-1 border-t border-slate-100 pt-3">
              <button type="button" disabled={busy || !dirty || changed} className={row}
                data-testid="studio-direct-reset" onClick={() => setResetting(true)}>
                <RotateCcw size={15} />重置修改
              </button>
              {master && !changed && <button type="button" className={row} disabled={busy} data-testid="studio-more-export-odtpl"
                onClick={() => void studio.handleExportLibraryEntryOdtpl(master)}><Download size={15} />导出已保存的模板</button>}
              <button type="button" disabled={busy} onClick={() => void pick()} data-testid="studio-direct-pick" className={row}>
                <FolderOpen size={15} />从其他 Word 文档制作模板
              </button>
              {path && !nativeFixed && <button type="button" className={row} onClick={legacy} disabled={busy} data-testid="studio-legacy-mode">
                <ChevronRight size={15} />传统划区制模
              </button>}
            </div>
          </aside>}
        </div>
      </section>

      {!nativeFixed && editingPage && page === editingPage && <DirectPageSettings content={page.content} profile={profile}
        library={master && session && "ordinaryBlocks" in session && session.ordinaryBlocks
          ? { blocks: session.ordinaryBlocks, profile: master.profile } : undefined}
        onCancel={closeSettings} onApply={(next, operations) => {
          if (!page.current()) throw Error("页面已更新，请重新打开设置。");
          history.applyPage(page.content, next, operations);
          closeSettings();
        }} />}

      <ModalDialog open={resetting} onClose={() => setResetting(false)} layer="confirm" size="sm"
        ariaLabelledBy="studio-direct-reset-title" panelClassName="p-6">
        <h2 id="studio-direct-reset-title" className="text-sm font-semibold">重置模板修改？</h2>
        <p className="mb-5 mt-2 text-sm leading-6 text-slate-600">{history.changes?.sourceRange
          ? "将撤回划区和全部草稿修改，返回只读原稿。重置后仍可撤销。"
          : "模板内容、固定范围、填写项、样式、名称和说明将恢复到打开时的状态。重置后仍可撤销。"}</p>
        <div className="flex justify-end gap-2">
          <button type="button" ref={closeReset} className={UI_BTN_SECONDARY_CLS} onClick={() => setResetting(false)}>取消</button>
          <button type="button" className={UI_BTN_COBALT_CLS} onClick={() => {
            history.reset();
            setResetting(false);
            controls.trigger.current?.focus();
          }}>确认重置</button>
        </div>
      </ModalDialog>
      <StudioOverlayModals
        nativeFixed={nativeFixed}
        exampleCount={retainedExamples(exampleIds,history.changes)}
        studio={studio} profile={profile} directAuthoring directChanges={history.changes} studioSessionId={changed || reviewing ? undefined : session?.sessionId}
        reviewedRevision={master?.templateRevision}
        fieldRevision={session?.fieldRevision ?? 0} fieldEdits={false} pendingDraft={dirty}
        previewStale={!ready || view === "reference"} extractionSourcePath={path ?? null} previewOdPath={null}
        sourceFileName={label} pendingReloadDiff={null} reloadModalOpen={false}
        locatedFieldKey={null} onLocateReloadItem={studio.setLocatedReloadTarget}
        onConfirmReload={studio.handleConfirmStudioReloadDiff} onCancelReload={studio.handleCancelStudioReloadDiff}
      />
    </>
  );
}
