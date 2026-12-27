import { useState } from "react";
import { createPortal } from "react-dom";
import { Plus, Trash2, Pencil } from "lucide-react";
import type { DocBlock } from "../../types/document";
import type { HeadingLayout, ParagraphLayout } from "../../types/layouts";
import { MAX_PARAGRAPH_LAYOUTS, paragraphLayoutRef, validateParagraphLayouts } from "../../lib/style/paragraphLayouts";
import { ModalDialog } from "../common/ModalDialog";
import { setField } from "./LayoutFields";
import { ParagraphFields } from "./ParagraphLayoutFields";

interface Props {
  layouts: ParagraphLayout[];
  headings: HeadingLayout[];
  blocks: readonly DocBlock[];
  onChange: (next: ParagraphLayout[]) => void;
}

const action = "inline-flex items-center gap-1 rounded-md px-1.5 py-1.5 text-xs text-blue-700 hover:bg-blue-50 disabled:opacity-40";
const confirm = "rounded-md bg-blue-600 px-3 py-2 text-xs text-white hover:bg-blue-700 disabled:opacity-40";

function referencedLayouts({ blocks, headings }: Props) {
  const refs = new Set(headings.map(heading => heading.paragraphLayoutRef));
  for (const block of blocks) refs.add(paragraphLayoutRef(block));
  return refs;
}

function LayoutForm({ initial, layouts, onChange, onClose }: Pick<Props, "layouts" | "onChange"> & {
  initial: ParagraphLayout; onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [tabs, setTabs] = useState(initial.tabStopsTwips?.join(", ") ?? "");
  const editing = layouts.some(layout => layout.id === initial.id);
  const next = editing ? layouts.map(layout => layout.id === initial.id ? draft : layout) : [...layouts, draft];
  const error = validateParagraphLayouts(next);

  function setStops(raw: string) {
    setTabs(raw);
    const stops = !raw.trim() ? undefined :
      raw.split(/[,，]/).map(s => /^\d+$/.test(s.trim()) ? Number(s) : Number.NaN);
    setDraft(setField(draft, "tabStopsTwips", stops));
  }

  return createPortal(
    <ModalDialog open onClose={onClose} closeOnBackdropClick={false} size="lg" layer="stacked" ariaLabel="编辑段落版式">
      <div className="flex max-h-[88vh] flex-col text-xs text-slate-700">
        <div className="border-b border-slate-200 px-5 py-3">
          <h3 className="text-sm font-semibold text-slate-900">{editing ? "编辑" : "新建"}段落版式</h3>
          <p className="mt-1 text-slate-500">20 缇 = 1 磅。留空沿用原格式，0 表示显式设置为零。</p>
        </div>
        <div className="min-h-0 space-y-3 overflow-y-auto px-5 py-4">
          <ParagraphFields value={draft} onChange={setDraft} tabs={tabs} onTabs={setStops} />
        </div>
        <div className="flex items-center gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <span role="status" className="flex-1 text-amber-800">{error}</span>
          <button type="button" className={action} onClick={onClose}>取消</button>
          <button type="button" className={confirm} disabled={!!error}
            onClick={() => onChange(next)}>保存段落版式</button>
        </div>
      </div>
    </ModalDialog>, document.body
  );
}

function checkCollection(source: string, props: Props): { layouts?: ParagraphLayout[]; error?: string } {
  let input: unknown;
  try { input = JSON.parse(source); }
  catch { return { error: "请输入完整的段落版式 JSON 数组" }; }
  const error = validateParagraphLayouts(input);
  if (error) return { error };
  const layouts = input as ParagraphLayout[];
  const refs = referencedLayouts(props);
  const ids = new Set(layouts.map(layout => layout.id));
  const removed = props.layouts.find(item => refs.has(item.id) && !ids.has(item.id));
  if (removed) return { error: `「${removed.name}」正在使用，无法移除或更改标识` };
  return { layouts };
}

function CollectionForm({ onClose, ...props }: Props & { onClose: () => void }) {
  const [source, setSource] = useState(() => JSON.stringify(props.layouts, null, 2));
  const { layouts, error } = checkCollection(source, props);
  return createPortal(
    <ModalDialog open onClose={onClose} closeOnBackdropClick={false} size="lg" layer="stacked" ariaLabel="批量编辑段落版式">
      <div className="space-y-3 p-5 text-xs text-slate-700">
        <h3 className="text-sm font-semibold text-slate-900">批量编辑段落版式</h3>
        <p>保存会替换全部段落版式。请保留正文、分页符、图片和标题已使用的版式标识。</p>
        <textarea aria-label="段落版式 JSON 数组" className="h-[45vh] w-full rounded-lg border border-slate-200 p-3 font-mono"
          spellCheck={false} value={source} onChange={e => setSource(e.target.value)} />
        <div className="flex items-center gap-2">
          <span role="status" className="flex-1 text-amber-800">{error}</span>
          <button type="button" className={action} onClick={onClose}>取消</button>
          <button type="button" className={confirm} disabled={!layouts}
            onClick={() => layouts && props.onChange(layouts)}>保存全部段落版式</button>
        </div>
      </div>
    </ModalDialog>, document.body
  );
}

export function ParagraphLayoutsEditor(props: Props) {
  const { layouts, onChange } = props;
  const refs = referencedLayouts(props);
  const [editing, setEditing] = useState<ParagraphLayout | "collection">();
  const close = () => setEditing(undefined);
  function save(next: ParagraphLayout[]) {
    onChange(next);
    close();
  }
  return <section aria-label="段落版式库" className="space-y-2 rounded-lg border border-slate-200 bg-white p-2 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <h4 className="font-medium text-slate-800">段落版式</h4>
      <button type="button" className={action} disabled={layouts.length >= MAX_PARAGRAPH_LAYOUTS}
        onClick={() => setEditing({ id: crypto.randomUUID(), name: "" })}>
        <Plus className="size-3.5" />新建段落版式
      </button>
    </div>
    <p className="text-[11px] leading-4 text-slate-500">双击正文段落或分页符选择版式，也可用作标题版式的基础。</p>
    <div className="max-h-64 overflow-y-auto">
      {layouts.map(layout => {
        const used = refs.has(layout.id);
        return <div key={layout.id} className="flex items-center gap-1 border-t border-slate-100 py-1">
          <button type="button" className="min-w-0 flex-1 rounded text-left hover:bg-slate-50"
            aria-label={`编辑段落版式 ${layout.name}`} onClick={() => setEditing(layout)}>
            <span className="flex items-center gap-1">
              <span className="truncate">{layout.name}</span><Pencil className="size-3 shrink-0 text-slate-400" />
            </span>
            <span className="block truncate text-[10px] text-slate-500">{layout.id}</span>
          </button>
          <button type="button" className="rounded p-1.5 text-slate-500 hover:text-rose-700 disabled:opacity-40"
            aria-label={`删除段落版式 ${layout.name}`} disabled={used}
            title={used ? "请先解除正文、分页符、图片、常用内容或标题中的引用" : "删除版式"}
            onClick={() => onChange(layouts.filter(entry => entry.id !== layout.id))}>
            <Trash2 className="size-3.5" />
          </button>
        </div>;
      })}
    </div>
    <button type="button" className={action} onClick={() => setEditing("collection")}>批量编辑段落版式</button>
    {editing === "collection"
      ? <CollectionForm {...props} onChange={save} onClose={close} />
      : editing && <LayoutForm initial={editing} layouts={layouts} onChange={save} onClose={close} />}
  </section>;
}
