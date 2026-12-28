import { useRef, useState } from "react";
import { ArrowLeft, Check, ClipboardCopy, FileDown, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { copyProblem, copyWord, exportDocx, type BlockRange, type WordPrint } from "./desktop";
import { Dialog, reasonText } from "./dialogs";
import { assertNever, type DocBlock, type Document } from "./model";
import { numberBlocks } from "./numbering";
import { blockName } from "./writer/changes";

export type DeliveryTarget = {
  document: Document;
  selected?: BlockRange;
  back: () => void;
  onActivity: (busy: boolean) => void;
};

type Printed = { source: Document; print: WordPrint; serial: number };
type Output = { kind: "export" } | { kind: "copy"; range: BlockRange };
type CopyPlan = { snapshot: Printed; range?: BlockRange };
type Notice = { snapshot: Printed; text: string; error?: boolean };

function excerpt(block: DocBlock) {
  switch (block.type) {
    case "title":
    case "heading":
    case "paragraph": return block.text;
    case "list": return block.items.length + " 项 · " + block.items[0];
    case "table": return block.rows.length + " 行 × " + block.rows[0].length + " 列 " + block.caption;
    case "image": return block.caption;
    default: return assertNever(block);
  }
}

function RangeSummary({ document, range }: { document: Document; range: BlockRange }) {
  const labels = numberBlocks(document.blocks, document.template.numbering);
  const count = range.last - range.first + 1;
  return <>
    <p>第 {range.first + 1} 至 {range.last + 1} 块，共 {count} 块。使用「{document.template.name}」的格式。</p>
    <ol className="range-summary" start={range.first + 1}>
      {document.blocks.slice(range.first, range.last + 1).map(item =>
        <li key={item.id}>
          <span className="tag">{blockName(item)}</span>
          <span>{labels.get(item.id)} {excerpt(item).slice(0, 120)}</span>
        </li>,
      )}
    </ol>
    <p>在 Word 的空白段落中选择<strong>「保留源格式」</strong>粘贴。可见编号会作为文字保留，目标文档的页宽、分栏和粘贴设置可能影响换行或样式。需要完整页面时请导出 DOCX。</p>
  </>;
}

export function useDelivery(target: DeliveryTarget | undefined, snapshot: Printed | undefined, ready: boolean) {
  const [plan, setPlan] = useState<CopyPlan>();
  const [notice, setNotice] = useState<Notice>();
  const [working, setWorking] = useState<Output["kind"]>();
  const lock = useRef(false);
  const allowed = !!target && ready && snapshot && target.document === snapshot.source && !working;
  if (!target) return {};

  const { selected, back, onActivity } = target;
  const currentPlan = plan && allowed && plan.snapshot === snapshot &&
    plan.range?.first === selected?.first && plan.range?.last === selected?.last;
  const problem = plan && (currentPlan ? copyProblem(plan.snapshot.source, plan.range)
    : "文档或选区已变化，请刷新预览后重新选择。");

  async function deliver(job: Output) {
    if (!allowed || !snapshot || lock.current) return;
    if (job.kind === "copy" && (!currentPlan || problem || job.range !== plan?.range)) return;
    lock.current = true;
    onActivity(true);
    setNotice(undefined);
    setWorking(job.kind);
    setPlan(undefined);
    try {
      if (job.kind === "copy") {
        const done = await copyWord(snapshot.source, snapshot.print, job.range);
        setNotice({ snapshot, text: "已复制 " + done.blocks + " 个内容块。请在 Word 中选择「保留源格式」粘贴。" });
      } else {
        const done = await exportDocx(snapshot.source, snapshot.print);
        setNotice({ snapshot, text: done.status === "saved" ? "已导出至 " + done.path : "已取消导出。" });
      }
    } catch (error) {
      setNotice({ snapshot, error: true, text: reasonText(error) });
    } finally {
      setWorking(undefined);
      onActivity(false);
      lock.current = false;
    }
  }

  const hint = allowed ? undefined : "请先刷新当前文档的 Word 预览";
  const buttons = <div className="delivery-buttons">
    <button className="secondary" data-action="review-copy" disabled={!allowed} title={hint ?? "查看所选内容和粘贴方式"}
      onClick={() => { if (snapshot && allowed) setPlan({ snapshot, range: selected }); }}>
      <ClipboardCopy size={15} />带格式复制
      {selected && <b>{selected.last - selected.first + 1}</b>}
    </button>
    <button className="primary" data-action="export-docx" disabled={!allowed} title={hint ?? "选择文件位置，导出当前预览的可编辑 DOCX"}
      onClick={() => void deliver({ kind: "export" })}><FileDown size={16} />导出 DOCX</button>
  </div>;

  const feedback = <>
    {notice && ready && notice.snapshot === snapshot && <div data-delivery={notice.error ? "failed" : "finished"}
      className="delivery-feedback" role={notice.error ? "alert" : "status"}>
      {notice.error ? <TriangleAlert size={16} /> : <Check size={16} />}
      <span>{notice.text}</span>
      <button aria-label="关闭交付提示" data-action="dismiss-delivery" onClick={() => setNotice(undefined)}><X size={15} /></button>
    </div>}
    {working && <Dialog title={working === "copy" ? "Word 正在复制选区" : "正在导出 Word 文档"} busy onCancel={() => setPlan(undefined)}>
      <p className="delivery-progress" role="status"><LoaderCircle className="spin" size={17} />
        {working === "copy" ? "完成前请勿使用剪贴板。" : "请在另存为窗口选择文件位置。"}
      </p>
    </Dialog>}
    {plan && <Dialog title="带格式复制" onCancel={() => setPlan(undefined)}>
      {problem ? <p role="alert">{problem}</p> :
        plan.range && <RangeSummary document={plan.snapshot.source} range={plan.range} />}
      <div className="dialog-actions">
        <button className="secondary" onClick={() => setPlan(undefined)}>取消</button>
        {problem
          ? <button className="primary" data-action="back-to-selection" onClick={back}>
            <ArrowLeft size={15} />返回正文选择
          </button>
          : <button className="primary" data-action="copy-word" onClick={() => { if (plan.range) void deliver({ kind: "copy", range: plan.range }); }}>
            <ClipboardCopy size={15} />复制到剪贴板
          </button>}
      </div>
    </Dialog>}
  </>;
  return { buttons, feedback };
}
