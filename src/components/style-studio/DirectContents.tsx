import { useState } from "react";
import type { DocBlock } from "../../types/document";
import type { HeadingNumbering, StyleProfile } from "../../types/style";
import type { StudioDirectContent } from "../../types/studioPageMap";
import { computeHeadingDisplay, isHeadingLevelManaged } from "../../lib/numbering";
import { UI_BTN_SECONDARY_CLS, UI_INPUT_CLS, UI_SELECT_CLS } from "../common/FormControls";
import { Location, locations, markerId, type StageMarker } from "./DirectStructure";

export function contentsRows(
  blocks: DocBlock[], numbering: HeadingNumbering, depth = 4, settings?: StudioDirectContent["settings"],
) {
  const display = computeHeadingDisplay(blocks, numbering);
  return blocks.flatMap(block => {
    if (block.type !== "heading" || block.level > depth) return [];
    if (settings?.nativeLevels?.includes(block.level)) {
      return [{ id: block.id, level: block.level, text: block.text, prefix: settings.nativePrefixes?.[block.id] ?? "" }];
    }
    const label = numbering.enabled && isHeadingLevelManaged(block.level, numbering) ? display.get(block.id) : undefined;
    return [{ id: block.id, level: block.level, text: label?.text ?? block.text, prefix: label?.prefix ?? block.numPrefix ?? "" }];
  });
}

interface Props {
  library?: { blocks: DocBlock[]; profile: StyleProfile };
  content: StudioDirectContent;
  blocks: DocBlock[];
  numbering: HeadingNumbering;
  stage: StageMarker;
  layoutChanged: boolean;
}

const normalize = (value: string) => value.replace(/\s+/g, "");

export function DirectContents({ content, blocks, library, numbering, stage, layoutChanged }: Props) {
  const [target, setTarget] = useState("");
  const [selected, setSelected] = useState("");
  const [requested, setRequested] = useState("");
  const fixed = new Set(content.owners?.flatMap(o => o.fixed ? o.blockIds : []));
  const items = blocks.filter(b => b.type === "toc");
  const toc = items.find(b => b.id === selected) ?? items[0];
  const anchors = locations(content, blocks);
  const id = anchors.some(b => b.id === target) ? target : anchors[0]?.id;
  const settings = content.settings!;
  const previous = library?.blocks.find(b => b.id === toc?.id);
  const prior = previous?.type === "toc" && library
    ? contentsRows(library.blocks, library.profile.numbering, previous.maxLevel ?? 3, settings).map(row => row.prefix + row.text)
    : settings.priorContents[toc?.id] ?? [];
  const rows = contentsRows(blocks, numbering, toc?.maxLevel ?? 3, settings);
  const changes = Array.from({ length: Math.max(rows.length, prior.length) }, (_, i) => {
    const row = rows[i];
    const original = prior[i];
    const old = original?.replace(/\t(?:[0-9]+|[IVXLCDMivxlcdm]+)\s*$/, "");
    const oldPage = old !== undefined && old !== original ? original.slice(old.length + 1).trim() : undefined;
    const page = row && !layoutChanged ? settings.printedLabels[row.id] : undefined;
    const changed = !row || old === undefined || normalize(old) !== normalize(row.prefix + row.text)
      || (oldPage && page && oldPage !== page);
    return { row, original, changed, page };
  });
  const count = changes.filter(item => item.changed).length;

  return <div className="space-y-4 text-xs">
    <p className="leading-5 text-slate-600">目录取自当前模板的实际标题。蓝色编号单独生成，页码由 Word 排版后确定。</p>
    {settings.nativeLevels && <p className="text-slate-600">第 {settings.nativeLevels.join("、")} 级标题使用 Word 编号，以重新排版后的目录为准。</p>}
    {items.length > 1 && <select aria-label="选择目录" className={UI_SELECT_CLS} value={toc.id}
      onChange={e => setSelected(e.target.value)}>
      {items.map((item, i) => <option key={item.id} value={item.id}>{i + 1}. {item.title ?? "目录"}</option>)}
    </select>}
    {toc && fixed.has(toc.id) && <p className="text-amber-800">此目录位于固定范围内。请先调整固定范围。</p>}
    {toc ? <fieldset disabled={fixed.has(toc.id)} className="grid grid-cols-[1fr_8rem] gap-3">
      <label className="space-y-1">目录标题
        <input aria-label="目录标题" value={toc.title ?? ""} className={UI_INPUT_CLS} placeholder="目录"
          onChange={e => stage(toc.id, false, { ...toc, title: e.target.value || undefined })} />
      </label>
      <label className="space-y-1">收录级别
        <select aria-label="收录级别" value={toc.maxLevel ?? 3} className={UI_SELECT_CLS}
          onChange={e => stage(toc.id, false, { ...toc, maxLevel: Number(e.target.value) as typeof toc.maxLevel })}>
          {[1, 2, 3, 4].map(n => <option key={n} value={n}>至 {n} 级</option>)}
        </select>
      </label>
    </fieldset> : <Location {...{ content, blocks }} value={id ?? ""} onChange={setTarget} />}
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={UI_BTN_SECONDARY_CLS} disabled={toc ? fixed.has(toc.id) : !id} onClick={() => {
        if (toc) {
          stage(toc.id, false, toc);
          setRequested(toc.id);
        } else {
          const key = markerId();
          stage(id, true, { type: "toc", id: key, maxLevel: 3 });
          setRequested(key);
        }
      }}>{toc ? "重建链接目录" : "在此之前插入目录"}</button>
      {toc && <button type="button" disabled={fixed.has(toc.id)} className="px-2 text-slate-600 hover:text-red-700"
        onClick={() => stage(toc.id, false)}>移除目录</button>}
      {requested && requested === toc?.id && <span role="status" className="text-blue-700">已安排重建，应用后重新排版</span>}
    </div>
    <div className="rounded-xl border border-slate-200">
      <div className="flex justify-between gap-2 border-b border-slate-200 bg-slate-50 p-3 font-medium">
        <span>{toc ? toc.title || "目录" : "标题预览"} · {rows.length} 项</span>
        {toc && <span>{count} 项有变化</span>}
      </div>
      {!rows.length && <p className="p-3 text-slate-600">此范围内没有标题。添加标题或提高收录级别后即可生成链接。</p>}
      <ol className="divide-y divide-slate-100">
        {changes.map(({ row, changed, original, page }, i) => <li key={row?.id ?? i}
          className="break-words px-3 py-2.5 leading-5" style={{ paddingLeft: 12 + ((row?.level ?? 1) - 1) * 14 }}>
          {toc && changed && original && <div className="text-amber-800">
            <span className="mr-2">{row ? "原条目" : "移除"}</span><s>{original}</s>
          </div>}
          {row && <div className="flex items-baseline gap-2">
            {toc && changed && <span className="shrink-0 text-blue-700">{original ? "更新" : "新增"}</span>}
            <span className="min-w-0 whitespace-pre-wrap"><span className="text-blue-700">{row.prefix}</span>{row.text}</span>
            {page && <><span className="min-w-4 flex-1 border-b border-dotted border-slate-300" /><span>{page}</span></>}
          </div>}
        </li>)}
      </ol>
    </div>
  </div>;
}
