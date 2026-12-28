import { useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowDown, ArrowUp, Check, Columns3, ImagePlus, ListPlus, Minus, Rows3, Trash2,
} from "lucide-react";
import { assertNever, type DocBlock } from "../model";
import { asText, blockName, textRole, textRoles, type TextRole } from "./changes";
import type { Writer } from "./useWriter";

type Props = { writer: Writer; block: DocBlock; index: number };
type TableBlock = Extract<DocBlock, { type: "table" }>;
type ListBlock = Extract<DocBlock, { type: "list" }>;

function enter(event: KeyboardEvent<HTMLTextAreaElement>) {
  return event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.altKey
    && !event.metaKey && !event.nativeEvent.isComposing && event.keyCode !== 229;
}

function Caption({ writer, block }: { writer: Writer; block: TableBlock | Extract<DocBlock, { type: "image" }> }) {
  const label = writer.labels.get(block.id);
  const name = block.type === "table" ? "表题" : "图题";
  return <div className="edit-caption">
    {label && <span className="block-label">{label}</span>}
    <textarea rows={1} aria-label={name} placeholder={"添加" + name + "（可选）"} value={block.caption}
      onChange={e => writer.edit({ ...block, caption: e.currentTarget.value }, "caption")} />
  </div>;
}

function TableEditor({ writer, block }: { writer: Writer; block: TableBlock }) {
  const { rows } = block;
  const width = rows[0].length;
  const [cell, focus] = useState([1, 0]);
  const row = Math.min(cell[0], rows.length - 1);
  const col = Math.min(cell[1], width - 1);
  const apply = (next: string[][], field?: string) => writer.edit({ ...block, rows: next }, field);
  function edit(i: number, j: number, text: string) {
    const next = rows.slice();
    next[i] = rows[i].slice();
    next[i][j] = text;
    apply(next, "cell-" + i + "-" + j);
  }
  return <>
    <Caption writer={writer} block={block} />
    <div className="edit-grid">
      <table style={{ minWidth: width * 116 }}>
        <tbody>{rows.map((values, i) => {
          const Cell = i === 0 ? "th" : "td";
          return <tr key={i}>{values.map((value, j) =>
            <Cell key={j}>
              <textarea data-editor rows={1} aria-label={"第 " + (i + 1) + " 行第 " + (j + 1) + " 列"}
                placeholder={i === 0 ? "表头" : "输入内容"} value={value} onFocus={() => focus([i, j])}
                onChange={e => edit(i, j, e.currentTarget.value)} />
            </Cell>,
          )}</tr>;
        })}</tbody>
      </table>
    </div>
    <div className="inner-actions">
      <button data-action="add-row" disabled={rows.length >= 1000}
        onClick={() => apply([...rows, Array<string>(width).fill("")])}><Rows3 size={14} />加行</button>
      <button data-action="add-column" disabled={width >= 63}
        onClick={() => apply(rows.map(r => [...r, ""]))}><Columns3 size={14} />加列</button>
      <button data-action="drop-row" disabled={row === 0 || rows.length === 2}
        onClick={() => apply(rows.filter((_, i) => i !== row))}><Minus size={13} />删第 {row + 1} 行</button>
      <button data-action="drop-column" disabled={width === 1}
        onClick={() => apply(rows.map(r => r.filter((_, j) => j !== col)))}><Minus size={13} />删第 {col + 1} 列</button>
    </div>
  </>;
}

function ListEditor({ writer, block }: { writer: Writer; block: ListBlock }) {
  const list = useRef<HTMLDivElement>(null);
  const { items, ordered } = block;
  const apply = (next: string[], field?: string) => writer.edit({ ...block, items: next }, field);
  function add(i: number, start: number, end: number) {
    if (items.length >= 1000) {
      writer.setProblem("一个列表最多包含 1000 项。");
      return;
    }
    const next = items.slice();
    const value = items[i].replace(/\r\n?/g, "\n");
    next.splice(i, 1, value.slice(0, start), value.slice(end));
    apply(next);
    requestAnimationFrame(() => {
      const field = list.current?.querySelectorAll("textarea")[i + 1];
      field?.focus();
      field?.setSelectionRange(0, 0);
    });
  }
  return <div ref={list}>
    {items.map((item, i) => <div className="edit-item" key={i}>
      <span className="block-label">{ordered ? (i + 1) + "." : "•"}</span>
      <textarea rows={1} aria-label={"列表项 " + (i + 1)} data-editor value={item} placeholder="列表内容"
        onKeyDown={event => {
          if (!enter(event)) return;
          event.preventDefault();
          add(i, event.currentTarget.selectionStart, event.currentTarget.selectionEnd);
        }}
        onChange={event => {
          const result = items.slice();
          result[i] = event.currentTarget.value;
          apply(result, "item-" + i);
        }} />
      <button aria-label={"移除列表项 " + (i + 1)} disabled={items.length === 1}
        onClick={() => apply(items.filter((_, j) => j !== i))}><Minus size={15} /></button>
    </div>)}
    <div className="inner-actions">
      <button data-action="add-item" disabled={items.length >= 1000}
        onClick={() => add(items.length - 1, items.at(-1)!.length, items.at(-1)!.length)}>
        <ListPlus size={15} />添加列表项
      </button>
      <button onClick={() => writer.edit({ ...block, ordered: !ordered })}>改为{ordered ? "无序" : "有序"}列表</button>
    </div>
  </div>;
}

export function LocalImage({ writer, replaceId }: { writer: Writer; replaceId?: string }) {
  const file = useRef<HTMLInputElement>(null);
  return <>
    <button onClick={() => file.current!.click()} data-action={replaceId ? "replace-image" : "insert-image"}>
      <ImagePlus size={16} />{replaceId ? "替换图片" : "图片"}
    </button>
    <input ref={file} hidden type="file" accept="image/png,image/jpeg" onChange={e => {
      const chosen = e.currentTarget.files?.[0];
      e.currentTarget.value = "";
      if (chosen) void writer.image(chosen, replaceId);
    }} />
  </>;
}

function Contents({ writer, block, index }: Props) {
  switch (block.type) {
    case "paragraph":
    case "title":
    case "heading": {
      const label = writer.labels.get(block.id);
      return <div className={"text-content role-" + textRole(block)}>
        {label && <span className="block-label">{label}</span>}
        <textarea data-editor rows={1} value={block.text} aria-label={blockName(block) + " " + (index + 1)}
          placeholder={"输入" + blockName(block)} onChange={e => writer.edit({ ...block, text: e.currentTarget.value }, "text")}
          onKeyDown={event => {
            if (!enter(event)) return;
            event.preventDefault();
            writer.split(block.id, event.currentTarget.selectionStart, event.currentTarget.selectionEnd);
          }} />
      </div>;
    }
    case "list": return <ListEditor writer={writer} block={block} />;
    case "table": return <TableEditor writer={writer} block={block} />;
    case "image": return <>
      <img className="embedded" tabIndex={0} data-editor alt={block.caption || "本地图片"}
        src={"data:" + block.mime + ";base64," + block.data} />
      <Caption writer={writer} block={block} />
      <div className="inner-actions"><LocalImage writer={writer} replaceId={block.id} /></div>
    </>;
    default: return assertNever(block);
  }
}

export function EditableBlock({ writer, block, index }: Props) {
  const { selected } = writer;
  const checked = !!selected && index >= selected.first && index <= selected.last;
  return <div id={"block-" + block.id} data-block-id={block.id} data-type={block.type} className="editable-block"
    data-active={writer.active === index} data-selected={checked} onFocus={() => writer.activate(block.id)}
    onClick={() => writer.activate(block.id)}>
    <button className="range-toggle" aria-pressed={checked} aria-label={"选择第 " + (index + 1) + " 个内容块"}
      title="点击选中一块，再点另一块选择整段" onClick={() => writer.select(block.id)}>
      {checked ? <Check size={14} /> : index + 1}
    </button>
    <div className="block-commands">
      {"text" in block ? <select aria-label={"第 " + (index + 1) + " 块类型"} value={textRole(block)}
        onChange={e => {
          const role = e.currentTarget.value;
          if (!Object.hasOwn(textRoles, role)) throw new Error("未知段落类型");
          writer.edit(asText(role as TextRole, block));
        }}>
        {Object.entries(textRoles).map(([key, name]) => <option value={key} key={key}>{name}</option>)}
      </select> : <strong>{blockName(block)}</strong>}
      <button data-action="up" title="上移" aria-label="上移" disabled={index === 0}
        onClick={() => writer.reorder(block.id, -1)}><ArrowUp size={15} /></button>
      <button data-action="down" title="下移" aria-label="下移" disabled={index + 1 === writer.doc.blocks.length}
        onClick={() => writer.reorder(block.id, 1)}><ArrowDown size={15} /></button>
      <button data-action="remove" title="移除内容块" aria-label="移除内容块"
        onClick={e => { e.stopPropagation(); writer.remove(block.id); }}><Trash2 size={15} /></button>
    </div>
    <Contents writer={writer} block={block} index={index} />
  </div>;
}
