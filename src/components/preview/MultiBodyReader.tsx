import { useEffect, useMemo, useRef, useState } from "react";
import { CodeXml, FilePlus2, FileSearch, LockKeyhole, Pencil, Plus, Printer, RotateCcw } from "lucide-react";
import { multiBodyOwnerId } from "../../lib/multiBodyPolicy";
import { computeHeadingDisplay } from "../../lib/numbering";
import { writingFieldRows } from "../../lib/writingFields";
import { useAppStore } from "../../store/useAppStore";
import type { DocBlock } from "../../types/document";
import { BlockContent } from "./BlockContent";
import { MultiBodyEditor, type MultiBodyDraft } from "./MultiBodyEditor";
import { MultiBodyReview } from "./MultiBodyReview";
import { WritingValues } from "./WritingFields";

/** A checked instance only exposes explicitly targeted editing tools. */
export function MultiBodyReader() {
  const instance = useAppStore(s => s.activeNativeTemplate?.multiBody);
  const doc = useAppStore(s => s.document);
  const selected = useAppStore(s => s.selectedBlockIds);
  const edit = useAppStore(s => s.editMultiBody);
  const [draft, setDraft] = useState<MultiBodyDraft>();
  const style = useAppStore(s => s.templateSnapshot);
  const assets = useAppStore(s => s.odAssets);
  const save = useAppStore(s => s.saveActiveFile);
  const output = useAppStore(s => s.requestMultiBodyOutput);
  const restore = useAppStore(s => s.restoreOdRecoveryDraft);
  const discard = useAppStore(s => s.discardOdRecoveryDraft);
  const scroll = useAppStore(s => s.scrollToBlockId);
  const jump = useAppStore(s => s.requestScrollToBlock);
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!scroll) return;
    const target = Array.from(surface.current?.querySelectorAll<HTMLElement>("[data-block-id]") ?? [])
      .find(el => el.dataset.blockId === scroll.id);
    target?.scrollIntoView({ block: "center" });
  }, [scroll]);

  const headings = useMemo(() => doc.blocks.filter(b => b.type === "heading"), [doc.blocks]);
  const labels = useMemo(() => computeHeadingDisplay(doc.blocks, style.numbering), [doc.blocks, style]);
  const groups = useMemo(() => {
    const byOwner = new Map<string, DocBlock[]>();
    for (const block of doc.blocks) {
      const id = multiBodyOwnerId(block.id);
      if (!id) throw new Error("多正文文档缺少区域标识");
      const members = byOwner.get(id);
      if (members) members.push(block);
      else byOwner.set(id, [block]);
    }
    return byOwner;
  }, [doc.blocks]);
  if (!instance) return <div role="alert" className="p-5">文档会话已失效，请重新打开文件。</div>;

  const { policy, recovery, recoveryIssue, key, pending } = instance;
  const editable = !recovery && !recoveryIssue && !pending;
  const fields = policy.form ? writingFieldRows(policy.form) : [];
  function insert(ownerId: string, anchorId: string, side: "before" | "after") {
    void edit(key, [{ kind: "insert", ownerId, anchorId, side, block: { type: "paragraph", id: "", runs: [] } }]);
  }
  let writableNumber = 0;
  let fixedNumber = 0;
  return (
    <main data-testid="multi-body-reader" className="flex min-w-0 flex-1 flex-col bg-[var(--surface-canvas)]">
      <div className="flex items-center gap-2 border-b border-slate-200 bg-white px-6 py-2">
        <span className="mr-auto truncate text-xs text-slate-600">{style.name}</span>
        <button type="button" data-testid="multi-body-preview-open" disabled={!editable} onClick={() => output("preview")}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:text-slate-400">
          <FileSearch size={15} />Word 预览
        </button>
        <button type="button" data-testid="multi-body-print" disabled={!editable} onClick={() => output("print")}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:text-slate-400">
          <Printer size={15} />打印
        </button>
        <button type="button" disabled={!editable} onClick={() => void save({ saveAs: true })}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:text-slate-400">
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
      <div ref={surface} className="min-h-0 flex-1 overflow-auto px-6 py-7" key={instance.key.sessionId}>
        <article className="onedoc-sheet-shadow mx-auto max-w-[820px] select-text rounded-sm bg-white px-[8%] py-10">
          {editable && fields.length > 0 &&
            <div className="mb-5 flex flex-wrap items-center gap-2 border-b border-slate-100 pb-4 text-xs">
              <span className="mr-1 text-slate-500">填写项</span>
              {fields.map(field => (
                <button type="button" key={field.key} data-field-key={field.key}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-sky-50 px-2 py-1.5 text-sky-900 hover:bg-sky-100"
                  onClick={() => setDraft({ mode: "field", key, fieldKey: field.key, label: field.label,
                    before: doc.fields?.[field.key] })}>
                  <Pencil size={12} /><span className="truncate">{field.label} · {doc.fields?.[field.key] ?? "待填写"}</span>
                </button>
              ))}
            </div>}
          <WritingValues form={policy.form} fields={doc.fields} readOnly={!editable}>
            {policy.owners.map(owner => {
              const fixed = owner.kind === "fixed";
              const label = fixed ? "固定内容 " + ++fixedNumber : "正文 " + ++writableNumber;
              const members = groups.get(owner.id)!;
              return (
                <section key={owner.id} data-owner-id={owner.id} data-owner-kind={owner.kind}
                  aria-label={label}
                  className={fixed ? "my-4 border-l-2 border-slate-300 bg-slate-50 px-5 py-4" : "py-3"}>
                  <div className="mb-2 flex select-none items-center gap-1 text-xs text-slate-500">
                    {fixed && <LockKeyhole size={12} />}
                    <span className="mr-auto">{label}</span>
                    {!fixed && editable && <>
                      <button type="button" className="flex items-center gap-1 rounded p-1 hover:bg-blue-50 hover:text-blue-700"
                        onClick={() => insert(owner.id, members[0].id, "before")}>
                        <Plus size={13} />开头插入
                      </button>
                      <button type="button" aria-label="编辑区域源码"
                        className="flex items-center gap-1 rounded p-1 hover:bg-blue-50 hover:text-blue-700"
                        onClick={() => setDraft({ mode: "source", key, label: label + " · 源码",
                          ownerId: owner.id, xml: useAppStore.getState().odDocXml })}>
                        <CodeXml size={14} />源码
                      </button>
                    </>}
                  </div>
                  {members.map((block, index) => (
                    <div key={block.id} data-block-id={block.id} data-selected={selected.includes(block.id)}
                      className="group relative min-h-7 break-words rounded data-[selected=true]:ring-2 data-[selected=true]:ring-blue-200">
                      <BlockContent block={block} style={style} odAssets={assets} allHeadings={headings}
                        onJumpToHeading={jump} headingDisplayMap={labels} />
                      {!fixed && editable && (
                        <div className="absolute -right-14 top-0 flex select-none text-slate-500">
                          {block.type === "paragraph" &&
                            <button type="button" aria-label="编辑段落" title="编辑段落"
                              className="rounded p-1.5 hover:bg-blue-50 hover:text-blue-700"
                              onClick={() => setDraft({ mode: "paragraph", key, before: block, ownerId: owner.id,
                                label: label + " · 第 " + (index + 1) + " 块" })}>
                              <Pencil size={14} />
                            </button>}
                          <button type="button" aria-label="新增段落" title="在此块后新增段落"
                            className="rounded p-1.5 hover:bg-blue-50 hover:text-blue-700"
                            onClick={() => insert(owner.id, block.id, "after")}>
                            <Plus size={15} />
                          </button>
                        </div>)}
                    </div>
                  ))}
                </section>
              );
            })}
            {draft && draft.key.sessionId === key.sessionId &&
              <MultiBodyEditor draft={draft} onClose={() => setDraft(undefined)} />}
          </WritingValues>
        </article>
      </div>
    </main>
  );
}
