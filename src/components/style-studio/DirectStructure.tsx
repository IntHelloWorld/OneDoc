import { useState } from "react";
import type { DocBlock } from "../../types/document";
import type { StudioDirectContent, StudioDirectOperation } from "../../types/studioPageMap";
import { UI_BTN_SECONDARY_CLS, UI_INPUT_CLS, UI_SELECT_CLS } from "../common/FormControls";

type Section = Extract<DocBlock, { type: "section_break" }>;
type Marker = Extract<DocBlock, { type: "section_break" | "page_break" | "toc" }>;
type Operation = Extract<StudioDirectOperation, { type: "layout" }>;
export interface LayoutDraft {
  blocks: DocBlock[];
  operations: Operation[];
}
export type StageMarker = (id: string, insert: boolean, next?: Marker) => void;

export function stageMarker(previous: LayoutDraft, id: string, insert: boolean, block?: Marker): LayoutDraft {
  const index = previous.blocks.findIndex(item => item.id === id);
  if (index < 0 || (insert && !block)) throw Error("起始位置已变化，请重新选择。");
  const blocks = [...previous.blocks];
  blocks.splice(index, insert ? 0 : 1, ...block ? [block] : []);
  // Typing into a staged field updates that edit, including a marker that
  // was just inserted. Keep every other ordinal relative to its replay step.
  const operations = [...previous.operations];
  const prior = operations.at(-1);
  if (prior?.block?.id === id && !insert && block) {
    operations[operations.length - 1] = { ...prior, block };
  } else if (prior?.insert && prior.block?.id === id && !insert && !block) {
    operations.pop();
  } else {
    operations.push({ type: "layout", id, index, insert, ...(block && { block }) });
  }
  return { blocks, operations };
}

export function markerId() {
  return "b-" + crypto.randomUUID().replaceAll("-", "");
}

function summary(block: DocBlock) {
  if (block.type === "paragraph") return block.runs.map(run => run.text).join("").trim() || "空段落";
  if (block.type === "table") return "表格 · " + block.headers.join(" ");
  if (block.type === "image") return block.alt || "图片";
  if (block.type === "toc") return block.title || "目录";
  if ("text" in block) return block.text;
  return "段落";
}

interface LocationProps {
  content: StudioDirectContent;
  blocks: DocBlock[];
  value: string;
  onChange(id: string): void;
}

export function locations(content: StudioDirectContent, blocks: DocBlock[]): DocBlock[] {
  const start = content.protection?.prefixIds.length ?? 0;
  const end = blocks.length - (content.protection?.suffixIds.length ?? 0);
  const fixed = new Set(content.owners?.flatMap(o => o.fixed ? o.blockIds : []));
  return blocks.slice(start, end).filter(b => b.type !== "section_break" && b.type !== "page_break" && !fixed.has(b.id));
}

export function Location({ content, blocks, value, onChange }: LocationProps) {
  const choices = locations(content, blocks);
  return <label className="block space-y-1.5">
    <span>起始内容</span>
    <select className={UI_SELECT_CLS} aria-label="起始内容" value={value} onChange={e => onChange(e.target.value)}>
      {choices.map((b, i) => <option key={b.id} value={b.id}>{i + 1}. {summary(b).slice(0, 46)}</option>)}
    </select>
  </label>;
}

interface Props {
  blocks: DocBlock[];
  content: StudioDirectContent;
  stage: StageMarker;
}

function Story({ label, value, change }: { label: string; value?: string; change(value?: string): void }) {
  const [typing, setTyping] = useState(Boolean(value));
  return <div className="space-y-2">
    <label className="block space-y-1">
      <span>{label}</span>
      <select aria-label={label} className={UI_SELECT_CLS}
        value={value === undefined ? "inherit" : typing || value ? "custom" : "empty"}
        onChange={e => {
          setTyping(e.target.value === "custom");
          change(e.target.value === "inherit" ? undefined : "");
        }}>
        <option value="inherit">沿用上节或模板</option>
        <option value="empty">文字留空</option>
        <option value="custom">指定文字</option>
      </select>
    </label>
    {typing && <input className={UI_INPUT_CLS} value={value ?? ""} aria-label={label + "文字"}
      onChange={e => change(e.target.value)} />}
  </div>;
}

export function DirectStructure({ content, blocks, stage }: Props) {
  const [target, setTarget] = useState("");
  const choices = locations(content, blocks);
  const id = choices.some(b => b.id === target) ? target : choices[0]?.id;
  const index = blocks.findIndex(b => b.id === id);
  const prior = blocks[index - 1];
  const previous = prior && content.owners?.some(o => o.fixed && o.blockIds.includes(prior.id)) ? undefined : prior;
  const section = previous?.type === "section_break" ? previous : undefined;
  const pageBreak = previous?.type === "page_break";
  const guarded = !content.owners && (!!content.protection || !!content.form);
  const locked = content.settings!.headerFooterLock.locked;
  const markers = blocks.filter(b => b.type === "section_break" || b.type === "page_break");
  const change = (patch: Partial<Section>) => {
    if (section) stage(section.id, false, { ...section, ...patch });
  };
  return <div className="space-y-4 text-xs">
    <p className="leading-relaxed text-slate-600">选择从哪一段开始使用新版式。分节设置延续到下一处明确指定的设置。分页符只换页。</p>
    {guarded && <p className="rounded-lg bg-amber-50 p-3 leading-5 text-amber-900">
      此模板有固定范围或填写项，须保留连续正文。仍可在正文中分页。
    </p>}
    {content.owners && <p className="rounded-lg bg-blue-50 p-3 leading-5 text-blue-900">
      只调整正文中的版式。分节和分页不会改变固定范围或新增正文区。
    </p>}
    {markers.length > 0 && <div className="flex flex-wrap gap-2">
      {markers.map(marker => {
        const at = blocks.indexOf(marker);
        const next = blocks[at + 1];
        const name = marker.type === "section_break" ? "分节" : "分页";
        const active = choices.includes(next);
        return <button type="button" key={marker.id} className="rounded-md bg-slate-100 px-2 py-1.5 text-slate-700 hover:bg-blue-50 disabled:text-slate-400"
          disabled={!active} onClick={() => setTarget(next.id)}>
          {name} · {active ? summary(next).slice(0, 14) : "其他分页位置"}
        </button>;
      })}
    </div>}
    <Location {...{ content, blocks }} value={id ?? ""} onChange={setTarget} />
    {previous && (section || pageBreak)
      ? <button type="button" className={UI_BTN_SECONDARY_CLS} onClick={() => stage(previous.id, false)}>
        {section ? (index === 1 ? "移除首节设置" : "移除分节符") : "移除分页符"}</button>
      : <div className="flex flex-wrap gap-2">
        <button type="button" className={UI_BTN_SECONDARY_CLS} disabled={!id || guarded}
          onClick={() => stage(id, true, { type: "section_break", id: markerId(), ...(index > 0 && { breakType: "nextPage" }) })}>
          {index === 0 ? "设置首节" : "插入分节符"}
        </button>
        <button type="button" className={UI_BTN_SECONDARY_CLS} disabled={!id}
          onClick={() => stage(id, true, { type: "page_break", id: markerId() })}>插入分页符</button>
      </div>}
    {section && <div key={section.id} className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
      <h3 className="font-semibold">{index === 1 ? "首节" : "本节"}设置</h3>
      <div className="grid grid-cols-2 gap-3">
        {index > 1 && <label className="space-y-1">节的起始位置
          <select className={UI_SELECT_CLS} value={section.breakType ?? "nextPage"}
            onChange={e => change({ breakType: e.target.value as Section["breakType"] })}>
            <option value="nextPage">下一页</option><option value="continuous">连续</option>
            <option value="oddPage">奇数页</option><option value="evenPage">偶数页</option>
          </select>
        </label>}
        <label className="space-y-1">纸张方向
          <select aria-label="纸张方向" value={section.orientation ?? ""} className={UI_SELECT_CLS}
            onChange={e => change({ orientation: (e.target.value || undefined) as Section["orientation"] })}>
            <option value="">沿用上节或模板</option><option value="portrait">纵向</option><option value="landscape">横向</option>
          </select>
        </label>
        <label className="space-y-1">页码样式
          <select aria-label="页码样式" disabled={locked} className={UI_SELECT_CLS} value={section.pageNumberStyle ?? ""}
            onChange={e => change({ pageNumberStyle: (e.target.value || undefined) as Section["pageNumberStyle"] })}>
            <option value="">沿用上节或模板</option><option value="decimal">1, 2, 3</option>
            <option value="lowerRoman">i, ii, iii</option><option value="upperRoman">I, II, III</option>
            <option value="none">隐藏默认页脚页码</option>
          </select>
        </label>
        <label className="space-y-1">起始页码
          <input aria-label="起始页码" className={UI_INPUT_CLS} type="number" min={1} max={32767} placeholder="续前节"
            value={section.pageNumberStart ?? ""}
            onChange={e => change({ pageNumberStart: e.target.value ? Number(e.target.value) : undefined })} />
        </label>
      </div>
      <fieldset disabled={locked} className="grid grid-cols-2 gap-3 disabled:opacity-60">
        <Story label="本节页眉" value={section.headerText} change={headerText => change({ headerText })} />
        <Story label="本节页脚" value={section.footerText} change={footerText => change({ footerText })} />
        <label className="space-y-1">首页版式
          <select aria-label="首页版式" value={section.differentFirstPage?.toString() ?? ""} className={UI_SELECT_CLS}
            onChange={e => change({ differentFirstPage: e.target.value === "" ? undefined : e.target.value === "true" })}>
            <option value="">沿用上节或模板</option><option value="true">首页不同</option><option value="false">首页相同</option>
          </select>
        </label>
      </fieldset>
      <p className="text-[11px] leading-5 text-slate-500">{locked ? "复杂页眉和页脚已锁定。" :
        "本节文字只替换默认页眉或页脚。首页与偶数页的独立文字可在「整份模板」中调整。"}</p>
    </div>}
  </div>;
}
