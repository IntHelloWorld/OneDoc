import { ListChecks, TextCursorInput } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { StudioDirectContent, StudioDirectOperation, StudioFieldOccurrence } from "../../types/studioPageMap";
import {
  UI_BTN_COBALT_CLS, UI_BTN_DANGER_CLS, UI_BTN_GHOST_CLS, UI_BTN_SECONDARY_CLS, UI_INPUT_CLS, UI_SELECT_CLS,
} from "../common/FormControls";
import { getModalStackDepth, ModalDialog } from "../common/ModalDialog";
import type { DirectEditorContext } from "./DirectContentEditor";
import { isFixed, STALE_TARGET, type EditTarget, type TextPosition } from "./directEditTarget";
import { bindField, fieldInput, fieldLocations, onTarget, type FieldGroup } from "./directFieldPlan";

interface Props {
  editor: DirectEditorContext;
  target?: EditTarget;
  pageCurrent(): boolean;
  canEdit?(): boolean;
  listTrigger?: RefObject<HTMLButtonElement | null>;
}

interface Session {
  editor: DirectEditorContext;
  target?: EditTarget;
  current(): boolean;
  pageCurrent(): boolean;
  trigger: HTMLButtonElement;
  add: boolean;
}

const button = "inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 font-medium hover:bg-blue-50 disabled:opacity-40";

export function DirectFieldActions({ editor, target, pageCurrent, canEdit, listTrigger }: Props) {
  const [session, setSession] = useState<Session>();
  const [miss, setMiss] = useState<StudioDirectContent>();
  const fixedHeader = target?.block.type === "table" && !!target.block.headers.length &&
    target.cell?.row === 0 && isFixed(editor.content,target.block.id);
  const pattern = editor.content.form?.repeatRows?.find(r => r.blockId === target?.block.id);
  const addable = !fixedHeader && !(pattern && pattern.patternRow === target?.cell?.row) && target?.text && !editor.content.exampleIds?.includes(target.block.id)
    && !(editor.content.nativeFixed && editor.content.form?.occurrences.some(at => onTarget(target,at)))
    && (target.block.type === "paragraph" || target.cell);
  const count = editor.content.form?.definitions.length;
  function open(trigger: HTMLButtonElement, add: boolean) {
    if (session || editor.disabled || getModalStackDepth()) return;
    if (!pageCurrent() || (add && (!addable || !canEdit?.()))) {
      setMiss(editor.content);
      return;
    }
    setMiss(undefined);
    setSession({
      editor, target, add, trigger, pageCurrent,
      current: () => !!target && editor.content.blocks[target.index] === target.block && canEdit?.() === true,
    });
  }
  function close() {
    setSession(undefined);
    session?.trigger.focus({ preventScroll:true });
  }
  return <>
    {addable && <button type="button" className={button+" text-blue-700"} data-testid="studio-field-open"
      disabled={editor.disabled} onClick={e => open(e.currentTarget,true)}>
      <TextCursorInput size={14} />设为填写项
    </button>}
    <button type="button" className={button+" text-slate-700"} data-testid="studio-field-list"
      disabled={editor.disabled} ref={listTrigger} onClick={e => open(e.currentTarget,false)}>
      <ListChecks size={15} />填写项{count ? " · "+count : ""}
    </button>
    {miss === editor.content && <span role="alert" className="text-red-700">{STALE_TARGET}</span>}
    {session && <FieldDialog session={session} close={close} editor={editor} />}
  </>;
}

type Screen = { mode: "list" | "add" } | {
  mode: "edit" | "unbind"; group: FieldGroup; row: FieldGroup["rows"][number];
};

function formPattern(content: StudioDirectContent, at: StudioFieldOccurrence) {
  return content.form?.repeatRows?.some(r => r.blockId === at.blockId && r.patternRow === at.cell?.row);
}

function proof(value: string) {
  return value ? "「"+value+"」" : "空白位置";
}

function selectedText(target?: EditTarget) {
  if (!target?.text) return;
  const text = target.text.runs.map(r => r.text).join("");
  // The cell tool explicitly selects a complete origin. A rail click only
  // identifies the paragraph. Never guess a character at its nearest edge.
  const position = target.text.selection ?? ((target.cell && !target.paragraphCell) || !text ? { start:0, end:text.length } : undefined);
  return { text, position };
}

function FieldDialog({ session, editor, close }: {
  session: Session;
  editor: DirectEditorContext;
  close(): void;
}) {
  const { target, editor: original } = session;
  const { content } = original;
  const groups = useMemo(() => fieldLocations(content), [content]);
  const source = useMemo(() => selectedText(target), [target]);
  const nativeCell = content.nativeFixed && target?.cell;
  const [screen,setScreen] = useState<Screen>({ mode: session.add ? "add" : "list" });
  const [position,setPosition] = useState<TextPosition | undefined>(source?.position);
  const [link,setLink] = useState("");
  const [name,setName] = useState("");
  const [initial,setInitial] = useState("");
  const [error,setError] = useState("");
  const invalid = useRef(false);
  const composing = useRef(false);
  const text = useRef<HTMLTextAreaElement>(null);
  const label = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const { disabled, onOpenChange } = editor;
  const title = { list:"模板填写项", add:"设为填写项", edit:"修改填写项", unbind:"解除此处关联" }[screen.mode];
  const linked = groups.find(g => g.definition.key === link);
  const affected = "group" in screen ? screen.group.rows.length : 0;

  useLayoutEffect(() => {
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [onOpenChange]);
  useLayoutEffect(() => {
    if (disabled || editor.content !== content) invalid.current = true;
  }, [disabled, editor.content, content]);
  useLayoutEffect(() => {
    if (screen.mode === "add" && text.current) {
      text.current.focus();
      if (source?.position) text.current.setSelectionRange(source.position.start,source.position.end);
    } else if (screen.mode === "edit" || screen.mode === "add") label.current?.focus();
    else cancel.current?.focus();
  }, [screen.mode,source]);

  function attempt(action: () => void, change = true) {
    try {
      if (invalid.current || disabled || getModalStackDepth() !== 1 ||
          !session.pageCurrent() || (change && !session.current())) throw Error(STALE_TARGET);
      setError("");
      action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  function locate(at: StudioFieldOccurrence) {
    attempt(() => {
      if (!original.locate) throw Error(STALE_TARGET);
      original.locate(at);
      close();
    },false);
  }

  function manage(mode: "edit" | "unbind", group: FieldGroup, row: FieldGroup["rows"][number]) {
    attempt(() => {
      if (!target || !onTarget(target,row.at)) throw Error(STALE_TARGET);
      setScreen({ mode, group, row });
      setName(group.definition.label);
      setInitial(group.definition.initial ?? "");
    });
  }

  function confirm() {
    if (composing.current || screen.mode === "list") return;
    attempt(() => {
      if (!target) throw Error(STALE_TARGET);
      let operation: StudioDirectOperation;
      if (screen.mode === "add") {
        const el = text.current;
        if (!nativeCell && (!el || el.value !== source?.text || (position && (position.start !== el.selectionStart ||
            position.end !== el.selectionEnd)))) throw Error("原文选区已改变，请重新选择。");
        operation = bindField(content,target,position,link,name,initial);
      } else if ("group" in screen) {
        const { group, row: { at } } = screen;
        if (!onTarget(target,at)) throw Error(STALE_TARGET);
        const anchor = { index: target.index, id: target.block.id, occurrenceId: at.occurrenceId };
        if (screen.mode === "unbind") operation = { type:"unbind", ...anchor };
        else {
          const definition = fieldInput(at.key,name,initial);
          if (definition.label === group.definition.label && definition.initial === group.definition.initial) {
            throw Error("名称和初始值没有变化。");
          }
          operation = { type:"editField", ...anchor, definition };
        }
      } else throw Error(STALE_TARGET);
      original.commit(operation);
      invalid.current = true;
      close();
    });
  }

  function select(el: HTMLTextAreaElement) {
    setPosition({ start:el.selectionStart, end:el.selectionEnd });
    setError("");
  }

  return <ModalDialog open layer="stacked" size="lg" ariaLabel={title} onClose={close} closeOnBackdropClick={false}>
    <div className="flex max-h-[85vh] flex-col gap-3 whitespace-normal p-5 text-sm text-slate-800"
      data-testid="studio-field-dialog" onCompositionStartCapture={() => { composing.current = true; }}
      onCompositionEndCapture={() => { composing.current = false; }} onKeyDown={event => {
        if (event.nativeEvent.isComposing || composing.current) {
          if (event.key === "Escape") event.stopPropagation();
          return;
        }
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          confirm();
        }
      }}>
      <h2 className="text-base font-semibold">{title}</h2>
      <div className="min-h-0 space-y-3 overflow-y-auto break-words px-0.5 py-1">
        {screen.mode === "list" && <>
          <p className="text-xs leading-5 text-slate-600">
            {groups.length ? "定位到原文后，可在此修改名称、初始值或解除关联。" : "选择段落或单元格，点击「设为填写项」。"}
            新文档只会带入初始值，未设置时留空。
          </p>
          {groups.map(group => <section key={group.definition.key} className="rounded-lg border border-slate-200">
            <h3 className="flex gap-2 rounded-t-lg bg-slate-50 px-3 py-2 text-sm font-medium">
              <span className="shrink-0 tabular-nums text-slate-500">{group.number}</span>
              <span className="min-w-0 flex-1">{group.definition.label}</span>
              <span className="shrink-0 text-xs font-normal text-slate-600">{group.rows.length} 处</span>
            </h3>
            <div className="px-3 py-2 text-xs text-slate-600">新文档初始值　{group.definition.initial ?? "留空"}</div>
            {group.rows.map(row => {
              const here = target && onTarget(target,row.at);
              return <div key={row.at.occurrenceId} data-testid="studio-field-occurrence"
                className="flex flex-wrap items-center gap-1 border-t border-slate-100 px-3 py-2">
                <div className="min-w-36 flex-1">
                  <div className="text-xs text-slate-500">{row.location}</div>
                  <div className="line-clamp-3 whitespace-pre-wrap">
                    {row.before}
                    <mark className="bg-blue-100 text-blue-900">{row.proof || "〔空白位置〕"}</mark>
                    {row.after}
                  </div>
                </div>
                <button type="button" data-testid="studio-field-locate" className={UI_BTN_GHOST_CLS}
                  disabled={!original.locate} onClick={() => locate(row.at)}>定位</button>
                {here && <>
                  <button type="button" data-testid="studio-field-edit" className={UI_BTN_SECONDARY_CLS}
                    onClick={() => manage("edit",group,row)}>修改</button>
                  {formPattern(content,row.at) ? <span className="text-indigo-700">请先取消重复行设置</span>
                    : <button type="button" data-testid="studio-field-unbind" className={UI_BTN_DANGER_CLS}
                        onClick={() => manage("unbind",group,row)}>解除关联</button>}
                </>}
              </div>;
            })}
          </section>)}
        </>}
        {screen.mode === "add" && source && <>
          {nativeCell ? <p>{target.label} · 填写时只替换本单元格的全部文字。</p> : <>
          <div className="flex items-baseline gap-2">
            <label htmlFor="studio-field-text" className="flex-1">{content.nativeFixed
              ? "选中要填写的一处短文字，保留两侧标签。"
              : "在"+target?.label+"中选择原文，或点击要插入的位置。"}</label>
            <button type="button" className={UI_BTN_GHOST_CLS} onClick={() => {
              const el = text.current!;
              el.focus();
              el.setSelectionRange(0,el.value.length);
              select(el);
            }}>选中全部</button>
          </div>
          <textarea ref={text} className={UI_INPUT_CLS+" resize-y leading-6"} readOnly value={source.text} rows={3}
            id="studio-field-text" data-testid="studio-field-text" placeholder="空白位置"
            onSelect={e => select(e.currentTarget)} onClick={e => select(e.currentTarget)}
            onKeyUp={e => { if (["Home","End","ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(e.key)) select(e.currentTarget); }} />
          </>}
          <p className="rounded-md bg-blue-50 px-3 py-2 text-xs leading-5 text-blue-900">
            {position ? <>模板示例　<span className="whitespace-pre-wrap">{proof(source.text.slice(position.start,position.end))}</span></>
              : content.nativeFixed ? "尚未选择原文。" : "尚未选择原文或插入位置。"}　示例只保存在模板中。
          </p>
          {!content.nativeFixed && !!groups.length && <label className="block">填写方式
            <select data-testid="studio-field-link" className={UI_SELECT_CLS+" mt-1"} value={link}
              onChange={e => { setLink(e.target.value); setError(""); }}>
              <option value="">新建独立填写项（同名也可分别填写）</option>
              {groups.map(g => <option key={g.definition.key} value={g.definition.key}>
                关联 {g.number} · {g.definition.label}（{g.rows[0].location}，共 {g.rows.length} 处）
              </option>)}
            </select>
          </label>}
          {linked && <div className="space-y-1 text-xs text-slate-600">
            <p className="line-clamp-2 whitespace-pre-wrap">已关联的示例　{proof(linked.rows[0].proof)}</p>
            <p>与已有的 {linked.rows.length} 处同步填写。新文档初始值　{linked.definition.initial ?? "留空"}</p>
          </div>}
        </>}
        {"row" in screen && <p className="rounded-md bg-slate-50 px-3 py-2 leading-6">
          {screen.row.location} · {screen.group.definition.label} · 示例 {proof(screen.row.proof)}<br />
          {screen.mode === "edit" ? (content.nativeFixed ? "修改只影响此处的名称和新文档初始值。"
            : "修改将同步到此填写项的全部 "+affected+" 处位置。")
            : "解除后原文会保留，并随模板带入新文档。"+(affected === 1
              ? "这是最后一处，将同时移除该填写项。" : "其他 "+(affected-1)+" 处仍可填写。")}
        </p>}
        {(screen.mode === "edit" || (screen.mode === "add" && !linked)) && <div className="grid gap-3 sm:grid-cols-2">
          <label>填写项名称
            <input ref={label} type="text" className={UI_INPUT_CLS+" mt-1"} value={name}
              data-testid="studio-field-label" placeholder="例如，姓名" onChange={e => setName(e.target.value)} />
          </label>
          <label>新文档初始值（可选）
            <input type="text" className={UI_INPUT_CLS+" mt-1"} value={initial}
              data-testid="studio-field-initial" placeholder="留空时由使用者填写" onChange={e => setInitial(e.target.value)} />
          </label>
        </div>}
      </div>
      {error && <span role="alert" className="text-rose-700" data-testid="studio-field-issue">{error}</span>}
      <div className="flex justify-end gap-2">
        <button type="button" className={UI_BTN_SECONDARY_CLS} ref={cancel} onClick={close}
          data-testid="studio-field-cancel">{screen.mode === "list" ? "关闭" : "取消"}</button>
        {screen.mode !== "list" && <button type="button" onClick={confirm} disabled={disabled}
          className={screen.mode === "unbind" ? UI_BTN_DANGER_CLS : UI_BTN_COBALT_CLS}
          data-testid="studio-field-confirm">
          {screen.mode === "edit" ? "应用修改" : screen.mode === "unbind" ? "确认解除" : link ? "确认关联" : "创建填写项"}
        </button>}
      </div>
    </div>
  </ModalDialog>;
}
