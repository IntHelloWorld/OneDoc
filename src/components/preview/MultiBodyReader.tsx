import { useEffect, useMemo, useRef } from "react";
import { FilePlus2, LockKeyhole, RotateCcw } from "lucide-react";
import { multiBodyOwnerId } from "../../lib/multiBodyPolicy";
import { computeHeadingDisplay } from "../../lib/numbering";
import { useAppStore } from "../../store/useAppStore";
import type { DocBlock } from "../../types/document";
import { BlockContent } from "./BlockContent";
import { WritingValues } from "./WritingFields";

/** A checked reading view never mounts ordinary editors, preview jobs or drop targets. */
export function MultiBodyReader() {
  const instance = useAppStore(s => s.activeNativeTemplate?.multiBody);
  const doc = useAppStore(s => s.document);
  const style = useAppStore(s => s.templateSnapshot);
  const assets = useAppStore(s => s.odAssets);
  const save = useAppStore(s => s.saveActiveFile);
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

  const { policy, recovery, recoveryIssue } = instance;
  return (
    <main data-testid="multi-body-reader" className="flex min-w-0 flex-1 flex-col bg-[var(--surface-canvas)]">
      <div className="flex items-center justify-between gap-4 border-b border-slate-200 bg-white px-6 py-2">
        <span className="truncate text-xs text-slate-600">{style.name}</span>
        <button type="button" disabled={Boolean(recovery || recoveryIssue)} onClick={() => void save({ saveAs: true })}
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
      <div ref={surface} className="min-h-0 flex-1 overflow-auto px-6 py-7" key={instance.key.sessionId}>
        <article className="onedoc-sheet-shadow mx-auto max-w-[820px] select-text rounded-sm bg-white px-[8%] py-14">
          <WritingValues form={policy.form} fields={doc.fields} readOnly>
            {policy.owners.map(owner => {
              const fixed = owner.kind === "fixed";
              return (
                <section key={owner.id} data-owner-id={owner.id} data-owner-kind={owner.kind}
                  aria-label={fixed ? "固定内容" : "正文"}
                  className={fixed ? "my-4 border-l-2 border-slate-300 bg-slate-50 px-5 py-4" : "py-3"}>
                  {fixed && <div className="mb-2 flex items-center gap-1 text-xs text-slate-500">
                    <LockKeyhole size={12} />固定内容
                  </div>}
                  {groups.get(owner.id)!.map(block => (
                    <div key={block.id} data-block-id={block.id} className="min-h-6 break-words">
                      <BlockContent block={block} style={style} odAssets={assets} allHeadings={headings}
                        onJumpToHeading={jump} headingDisplayMap={labels} />
                    </div>
                  ))}
                </section>
              );
            })}
          </WritingValues>
        </article>
      </div>
    </main>
  );
}
