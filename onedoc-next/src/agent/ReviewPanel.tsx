import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, MoveRight } from "lucide-react";
import { blockName } from "../writer/changes";
import { ProposalBody } from "../writer/ProposalBody";
import type { Change, Located, Review } from "./review";

function Version({ value, original }: { value: Located; original?: boolean }) {
  return <div className={original ? "proposal-before" : "proposal-after"}>
    <strong>{original ? "原文" : "建议"}{value.label && " · " + value.label}</strong>
    <ProposalBody block={value.block} />
  </div>;
}

function Difference({ change }: { change: Change }) {
  const { after } = change;
  if (change.kind === "renumber") return <p className="pi-number">
    {change.before.label || "无编号"} <MoveRight size={14} /> {after.label || "无编号"}
  </p>;
  if (change.kind === "insert") return <div className="proposal-after">
    {after.label && <strong>{after.label}</strong>}
    <ProposalBody block={after.block} />
  </div>;
  return <>
    <Version value={change.before} original />
    <Version value={after} />
  </>;
}

const actions = { insert: "新增", edit: "修改", renumber: "编号更新" };

export function ReviewPanel({ review }: { review: Review }) {
  const { changes, after } = review;
  const [current, setCurrent] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const added = changes.filter(c => c.kind === "insert").length;
  const edits = changes.filter(c => c.kind === "edit").length;
  const labels = changes.length - added - edits;
  const last = changes.at(-1)!.after.index;
  function jump(index: number) {
    const target = list.current?.querySelectorAll("section")[index];
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start" });
    }
    setCurrent(index);
  }
  return <div className="pi-review" aria-label="审阅全部更改" ref={list}>
    <div className="proposal-lead">
      <strong>审阅更改</strong>
      <span>新增 {added} 块 · 修改 {edits} 块{labels > 0 && " · 更新 " + labels + " 处编号"}</span>
      <span>尚未写入正文。应用后可一次撤销。</span>
    </div>
    <nav aria-label="定位更改">
      <button type="button" aria-label="上一处更改" disabled={!current} onClick={() => jump(current - 1)}>
        <ArrowUp size={15} />
      </button>
      <select aria-label="跳至更改" value={current} onChange={e => jump(Number(e.target.value))}>
        {changes.map(({ after, kind }, index) => <option key={after.block.id} value={index}>
          第 {after.index + 1} 块 · {actions[kind]}{blockName(after.block)}
        </option>)}
      </select>
      <button type="button" aria-label="下一处更改" disabled={current === changes.length - 1}
        onClick={() => jump(current + 1)}>
        <ArrowDown size={15} />
      </button>
    </nav>
    {changes.map((change, i) => {
      const { kind, after: item } = change;
      const gap = item.index - (i ? changes[i - 1].after.index : -1) - 1;
      return <div key={item.block.id}>
        {gap > 0 && <p className="pi-gap">{gap} 个内容块未变</p>}
        <section className="proposal-part" data-role={item.block.type} tabIndex={-1}
          data-change={kind} onFocus={() => setCurrent(i)}>
          <div><span>{actions[kind]} · 第 {item.index + 1} 块</span>{blockName(item.block)}</div>
          <Difference change={change} />
        </section>
      </div>;
    })}
    {after.blocks.length > last + 1 && <p className="pi-gap">{after.blocks.length - last - 1} 个内容块未变</p>}
  </div>;
}
