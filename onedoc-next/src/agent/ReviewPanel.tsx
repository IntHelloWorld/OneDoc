import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, MoveRight } from "lucide-react";
import { blockName } from "../writer/changes";
import { ProposalBody } from "../writer/ProposalBody";
import type { DocBlock } from "../model";
import { end, location, start, type Change, type Located, type Review } from "./review";
import type { TableDifference } from "./table";

function Version({ value, original }: { value: Located; original?: boolean }) {
  return <div className={original ? "proposal-before" : "proposal-after"}>
    <strong>{original ? "原文" : "建议"}{value.label && " · " + value.label}</strong>
    <ProposalBody block={value.block} />
  </div>;
}

function literal(text: string) {
  if (text === "") return <i>空值</i>;
  if (!/^\s|\s$|\s{2}|[^\S ]/u.test(text)) return text;
  // The raw string remains intact. Show the code points of spaces that
  // otherwise look identical or disappear at the edge of a cell.
  const marked = text.replace(/(\s)\1*/gu, run => {
    const point = run.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
    return "⟦U+" + point + (run.length > 1 ? " × " + run.length : "") + "⟧";
  });
  return <><span>{text}</span><code>空白标记　{marked}</code></>;
}

function Replacement({ prior, next }: { prior: string; next: string }) {
  return <div className="pi-replacement">
    <del aria-label="原值">{literal(prior)}</del>
    <MoveRight size={15} aria-label="改为" />
    <ins aria-label="新值">{literal(next)}</ins>
  </div>;
}

function TableItem({ item, rows }: { item: TableDifference; rows: string[][] }) {
  if (item.kind === "cell") {
    const { row, column, oldColumn, oldRow } = item;
    const name = [row > 1 && column > 1 && rows[row - 1][0], row > 1 && rows[0][column - 1]]
      .filter(Boolean).join(" · ");
    return <div className="pi-table-item" data-diff="cell" data-row={row} data-column={column}>
      <div>第 {row} 行 · 第 {column} 列{name && <b>{name}</b>}</div>
      {(row !== oldRow || column !== oldColumn) && <small>原第 {oldRow} 行 · 第 {oldColumn} 列</small>}
      <Replacement prior={item.oldValue} next={item.newValue} />
    </div>;
  }
  const removal = item.kind === "delete_column" || item.kind === "delete_row";
  const row = item.kind === "delete_row" || item.kind === "insert_row";
  return <div className="pi-table-item" data-diff={item.kind}>
    <b>{removal ? "删除原表" : "新增"}第 {item.index} {row ? "行" : "列"}</b>
    <div className="pi-axis" aria-label={row ? "整行内容" : "整列内容"}>
      {item.values.map((value, i) => <div key={i}>
        <small>{i + 1} {row ? "列" : "行"}</small>
        {removal ? <del>{literal(value)}</del> : <ins>{literal(value)}</ins>}
      </div>)}
    </div>
  </div>;
}

function TableReview({ before, after, items }: { before: Located; after: Located; items: TableDifference[] }) {
  const [expanded, setExpanded] = useState(false);
  if (before.block.type !== "table" || after.block.type !== "table") throw new Error("表格类型不一致。");
  const { caption, rows } = after.block;
  return <div className="pi-table-review">
    {before.label !== after.label && <p>{before.label} → {after.label}</p>}
    {before.block.caption !== caption
      ? <><strong>表题</strong><Replacement prior={before.block.caption} next={caption} /></>
      : <strong>{[after.label, caption].filter(Boolean).join(" · ")}</strong>}
    {items.map((item, i) => <TableItem item={item} rows={rows} key={i} />)}
    <details onToggle={e => setExpanded(e.currentTarget.open)}>
      <summary>对照完整表格</summary>
      {expanded && <><Version value={before} original /><Version value={after} /></>}
    </details>
  </div>;
}

function neighbor(blocks: DocBlock[], index: number) {
  if (index < 0) return "文档开头";
  if (index === blocks.length) return "文档末尾";
  const block = blocks[index];
  const text = "text" in block ? block.text : block.type === "table" ? block.caption : "";
  // At most two UTF-16 units per code point, even for a very long neighbor.
  const title = Array.from(text.slice(0, 48)).slice(0, 24).join("");
  return "第 " + (index + 1) + " 块 · " + blockName(block) + (title ? "「" + title +
    (title.length < text.length ? "…" : "") + "」" : "");
}

function Difference({ change, blocks }: { change: Change; blocks: DocBlock[] }) {
  if (change.kind === "delete") return <>
    <div className="proposal-before pi-removal">
      <strong>将删除以下全部内容{change.before.label && " · " + change.before.label}</strong>
      <ProposalBody block={change.before.block} />
    </div>
    <div className="pi-neighbors">
      {blocks.length ? <>
        <span>删除后上方　{neighbor(blocks, change.at - 1)}</span>
        <span>删除后下方　{neighbor(blocks, change.at)}</span>
      </> : "删除后文档将为空白"}
    </div>
  </>;
  const { after } = change;
  if (change.kind === "renumber") return <p className="pi-number">
    {change.before.label || "无编号"} <MoveRight size={14} /> {after.label || "无编号"}
  </p>;
  if (change.kind === "insert") return <div className="proposal-after">
    {after.label && <strong>{after.label}</strong>}
    <ProposalBody block={after.block} />
  </div>;
  if (change.table) return <TableReview before={change.before} after={after} items={change.table} />;
  return <>
    <Version value={change.before} original />
    <Version value={after} />
  </>;
}

const actions = { insert: "新增", edit: "修改", renumber: "编号更新", delete: "删除" };

export function ReviewPanel({ review }: { review: Review }) {
  const { changes, after } = review;
  const [current, setCurrent] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const added = changes.filter(c => c.kind === "insert").length;
  const edits = changes.filter(c => c.kind === "edit").length;
  const deleted = changes.filter(c => c.kind === "delete").length;
  const labels = changes.length - added - edits - deleted;
  const last = end(changes.at(-1)!);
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
      <span>新增 {added} 块 · 修改 {edits} 块{deleted > 0 && <b> · 删除 {deleted} 块</b>}
        {labels > 0 && " · 更新 " + labels + " 处编号"}</span>
      <span>尚未写入正文。应用后可一次撤销。</span>
    </div>
    <nav aria-label="定位更改">
      <button type="button" aria-label="上一处更改" disabled={!current} onClick={() => jump(current - 1)}>
        <ArrowUp size={15} />
      </button>
      <select aria-label="跳至更改" value={current} onChange={e => jump(Number(e.target.value))}>
        {changes.map((change, index) => {
          const item = location(change);
          return <option key={item.block.id} value={index}>
            {change.kind === "delete" && "原"}第 {item.index + 1} 块 · {actions[change.kind]}{blockName(item.block)}
          </option>;
        })}
      </select>
      <button type="button" aria-label="下一处更改" disabled={current === changes.length - 1}
        onClick={() => jump(current + 1)}>
        <ArrowDown size={15} />
      </button>
    </nav>
    {changes.map((change, i) => {
      const item = location(change);
      const gap = start(change) - (i ? end(changes[i - 1]) : 0);
      return <div key={item.block.id}>
        {gap > 0 && <p className="pi-gap">{gap} 个内容块未变</p>}
        <section className="proposal-part" data-role={item.block.type} tabIndex={-1}
          data-change={change.kind} onFocus={() => setCurrent(i)}>
          <div><span>{actions[change.kind]} · {change.kind === "delete" && "原"}第 {item.index + 1} 块</span>
            {blockName(item.block)}</div>
          <Difference change={change} blocks={after.blocks} />
        </section>
      </div>;
    })}
    {after.blocks.length > last && <p className="pi-gap">{after.blocks.length - last} 个内容块未变</p>}
  </div>;
}
