import { useMemo, useState, type ReactNode } from "react";
import { CodeXml, FilePlus2, FileSearch, LockKeyhole, Pencil, Plus, Printer, RotateCcw, Search } from "lucide-react";
import { useJumpToBlock } from "../../hooks/useJumpToBlock";
import { multiBodyText } from "../../lib/multiBodyText";
import { multiBodyOutline } from "../../lib/numbering";
import { useAppStore } from "../../store/useAppStore";
import type { DocDocument } from "../../types/document";
import type { MultiBodySession, WritingFieldForm } from "../../types/style";
import { BlockContent } from "./BlockContent";
import { draftError, MultiBodyEditor, type MultiBodyDraft } from "./MultiBodyEditor";
import { MultiBodyFind } from "./MultiBodyFind";
import { MultiBodyInline } from "./MultiBodyInline";
import { MultiBodyReview } from "./MultiBodyReview";
import { MultiBodyUpgrade } from "./MultiBodyUpgrade";
import { useMultiBodySelection } from "./useMultiBodySelection";
import { WritingValues } from "./WritingFields";

export type RenderMultiBodyFields = (
  form: WritingFieldForm, fields: DocDocument["fields"], edit: (fieldKey: string, label: string) => void,
) => ReactNode;

/** A new native instance remounts the complete selection and draft surface. */
export function MultiBodyReader({ renderFields }: { renderFields: RenderMultiBodyFields }) {
  const instance = useAppStore(s => s.activeNativeTemplate?.multiBody);
  if (!instance) return <div role="alert" className="p-5">文档会话已失效，请重新打开文件。</div>;
  return <ContinuousDocument key={instance.key.sessionId} instance={instance} renderFields={renderFields} />;
}

function ContinuousDocument({ instance, renderFields }: {
  instance: MultiBodySession;
  renderFields: RenderMultiBodyFields;
}) {
  const doc = useAppStore(s => s.document);
  const nativeRegions = useAppStore(s => s.activeNativeTemplate?.slotMeta?.kind === "bodyTag");
  const [draft, setDraft] = useState<MultiBodyDraft>();
  function beginDraft(next: MultiBodyDraft) {
    useAppStore.getState().invalidatePendingFileSwitch();
    setDraft(next);
  }
  const style = useAppStore(s => s.templateSnapshot);
  const assets = useAppStore(s => s.odAssets);
  const save = useAppStore(s => s.saveActiveFile);
  const output = useAppStore(s => s.requestMultiBodyOutput);
  const restore = useAppStore(s => s.restoreOdRecoveryDraft);
  const discard = useAppStore(s => s.discardOdRecoveryDraft);
  const jump = useJumpToBlock();
  const finding = useAppStore(s => s.findReplaceOpen);
  const openFind = useAppStore(s => s.setFindReplaceOpen);
  const { policy, recovery, recoveryIssue, key } = instance;
  const fieldHosts = useMemo(() => new Set(policy.form?.occurrences.map(o => o.blockId)), [policy.form]);
  const projected = useMemo(() => multiBodyText(doc, policy, style.numbering), [doc, policy, style]);
  const headings = useMemo(() => doc.blocks.filter(b => b.type === "heading"), [doc.blocks]);
  const labels = useMemo(() => new Map(multiBodyOutline(policy, doc, style.numbering)
    .map(heading => [heading.blockId, heading])), [doc, policy, style]);
  const writer = useMultiBodySelection(projected, instance);
  const { root, actions, inline, selected, feedback, message } = writer;
  const editable = actions.writable && !inline;
  let writableNumber = 0;
  let fixedNumber = 0;
  return (
    <main data-testid="multi-body-reader" className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--surface-canvas)]">
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 bg-white px-3 py-2">
        <span className="hidden min-w-0 flex-1 truncate lg:block text-xs text-slate-600">{style.name}</span>
        <span data-testid="multi-body-count" className="mr-auto px-1 text-xs text-slate-600"
          title="只计可写文字和每处显示的填写值">可写 {projected.editableCount} 字</span>
        <button type="button" aria-label="查找文档" title="查找文档 · Ctrl+F" disabled={!!inline}
          onClick={() => openFind(!finding, "find")} className="rounded-md p-1.5 text-slate-700 hover:bg-slate-100">
          <Search size={15} />
        </button>
        <button type="button" data-testid="multi-body-preview-open" disabled={!editable} onClick={() => output("preview")}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:text-slate-400">
          <FileSearch size={15} />Word 预览
        </button>
        <button type="button" data-testid="multi-body-print" disabled={!editable} onClick={() => output("print")}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:text-slate-400">
          <Printer size={15} />打印
        </button>
        {!nativeRegions && <MultiBodyUpgrade disabled={!editable || !!draft || instance.dirty} />}
        <button type="button" disabled={!editable} onClick={() => void save({ saveAs: true })}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:text-slate-400">
          <FilePlus2 size={15} />另存为…
        </button>
      </div>
      {recovery && (
        <div role="status" className="flex flex-wrap items-center gap-3 border-b border-blue-100 bg-blue-50 px-6 py-3 text-sm text-blue-950">
          <RotateCcw size={16} />
          <span className="mr-auto">发现未保存的草稿 · {new Date(recovery.savedAt).toLocaleString("zh-CN")}</span>
          <button type="button" onClick={discard} className="rounded px-3 py-1.5 text-slate-700 hover:bg-white">丢弃草稿</button>
          <button type="button" onClick={() => void restore()}
            className="rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700">恢复草稿</button>
        </div>
      )}
      {recoveryIssue && <div role="alert" className="bg-amber-50 px-6 py-3 text-sm text-amber-900">
        恢复草稿校验失败，已保留草稿并显示磁盘版本。为避免覆盖草稿，暂时无法保存或另存为。{recoveryIssue}
      </div>}
      <MultiBodyReview />
      {finding && !inline && <MultiBodyFind root={root} projected={projected} session={instance} feedback={message} />}
      <div aria-live="polite" id="writer-guide" data-testid="multi-body-feedback"
        className={feedback ? "bg-amber-50 px-4 py-1.5 text-xs text-amber-950" : "px-4 py-1.5 text-xs text-slate-600"}>
        {feedback ? draftError(feedback) : (inline ? "Enter 分段 · Ctrl+Enter 应用 · Esc 取消" :
          "方向键移动 · 双击或 Enter 编辑段落 · 固定文字可查找、复制，不能改写")}
      </div>
      <div data-writer-scroll="" className="min-h-0 flex-1 overflow-auto p-2 sm:p-5">
        <div className="onedoc-sheet-shadow mx-auto max-w-[820px] rounded-sm bg-white px-[5%] py-6 sm:py-9">
          {policy.form && actions.writable && renderFields(policy.form, doc.fields, (fieldKey, label) =>
            beginDraft({ mode: "field", key, fieldKey, label, before: doc.fields?.[fieldKey] }))}
          <WritingValues form={policy.form} fields={doc.fields} readOnly={!editable}>
            <article ref={root} data-testid="multi-body-document" tabIndex={0} aria-label="连续文档"
              aria-describedby="writer-guide" className="select-text focus-visible:outline-blue-300"
              onDragStart={e => e.preventDefault()}
              onDrop={e => { e.preventDefault(); message("请粘贴纯文本，不能拖放修改文档。"); }}>
              {projected.spans.map(({ ownerId, fixed, blockStart, blockEnd }, spanIndex) => {
                const label = fixed ? "固定内容 " + ++fixedNumber : "正文 " + ++writableNumber;
                const hasFields = fixed && actions.writable && fieldHosts.size > 0 &&
                  projected.blocks.slice(blockStart, blockEnd).some(block => fieldHosts.has(block.id));
                const afterLock = projected.spans[spanIndex - 1]?.fixed;
                const beforeLock = projected.spans[spanIndex + 1]?.fixed;
                const insert = (side: "before" | "after") => {
                  void actions.insert(projected.blocks[side === "before" ? blockStart : blockEnd - 1], side);
                };
                return (
                  <section key={ownerId} data-owner-id={ownerId} data-owner-kind={fixed ? "fixed" : "writable"}
                    aria-label={label}
                    className={fixed ? "my-2 border-l-2 border-slate-300 bg-slate-50 px-3 py-4" : "py-2"}>
                    <div className="mb-2 flex select-none flex-wrap items-center gap-1 text-xs text-slate-600">
                      {fixed && <LockKeyhole size={12} />}
                      <span className="mr-auto">{label}{fixed && (hasFields ? " · 在文档上方修改填写项" : " · 仅可复制文字")}</span>
                      {!fixed && editable && <>
                        <button type="button" data-testid={afterLock ? "insert-after-lock" : undefined}
                          className="flex items-center gap-1 rounded p-1 text-blue-700 hover:bg-blue-50"
                          onClick={() => insert("before")}>
                          <Plus size={13} />{afterLock ? "在固定内容后插入" : "开头插入"}
                        </button>
                        <button type="button" aria-label="编辑区域源码"
                          className="flex items-center gap-1 rounded p-1 hover:bg-blue-50 hover:text-blue-700"
                          onClick={() => beginDraft({ mode: "source", key, label: label + " · 源码",
                            ownerId, xml: useAppStore.getState().odDocXml })}>
                          <CodeXml size={14} />源码
                        </button>
                      </>}
                    </div>
                    {doc.blocks.slice(blockStart, blockEnd).map((block, index) => {
                      const entry = projected.blocks[blockStart + index];
                      const editing = inline?.before.id === block.id;
                      return (
                        <div key={block.id} data-block-id={block.id} data-selected={selected.has(block.id)}
                          tabIndex={0} aria-describedby="writer-guide"
                          className="group relative min-h-7 min-w-0 break-words rounded focus-visible:outline-blue-500 data-[selected=true]:ring-2 data-[selected=true]:ring-blue-200 data-[find-start]:bg-amber-100">
                          <div data-writer-content="" className={"min-h-7 overflow-x-auto" + (!fixed && editable ? " mr-14" : "")}
                            onClick={e => {
                              if (!inline && !(e.target as HTMLElement).closest("button,a")) writer.click(entry);
                            }}
                            onDoubleClick={e => {
                              if (!inline && !(e.target as HTMLElement).closest("button,a")) writer.start(entry);
                            }}>
                            {editing ? <MultiBodyInline draft={inline} feedback={message} finish={writer.finish} /> :
                              <BlockContent block={block} style={style} odAssets={assets} allHeadings={headings}
                                onJumpToHeading={jump} headingDisplayMap={labels} />}
                          </div>
                          {!fixed && editable && (
                            <div className="absolute right-0 top-0 flex select-none rounded-md bg-white/95 text-slate-600 shadow-sm opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 group-focus:opacity-100">
                              {block.type === "paragraph" &&
                                <button type="button" aria-label="编辑段落" title="编辑段落"
                                  className="rounded p-1.5 hover:bg-blue-50 hover:text-blue-700"
                                  onClick={() => beginDraft({ mode: "paragraph", key, before: block, ownerId,
                                    label: label + " · 第 " + (index + 1) + " 块" })}>
                                  <Pencil size={14} />
                                </button>}
                              <button type="button" aria-label="新增段落" title="在此块后新增段落"
                                className="rounded p-1.5 hover:bg-blue-50 hover:text-blue-700"
                                onClick={() => void actions.insert(entry, "after")}>
                                <Plus size={15} />
                              </button>
                            </div>)}
                        </div>
                      );
                    })}
                    {!fixed && editable && beforeLock && <button type="button" data-testid="insert-before-lock"
                      className="ml-auto mt-2 flex select-none items-center gap-1 rounded p-1 text-xs text-blue-700 hover:bg-blue-50"
                      onClick={() => insert("after")}>
                      <Plus size={13} />在固定内容前插入
                    </button>}
                  </section>
                );
              })}
            </article>
            {draft && <MultiBodyEditor draft={draft} onClose={() => setDraft(undefined)} />}
          </WritingValues>
        </div>
      </div>
    </main>
  );
}
