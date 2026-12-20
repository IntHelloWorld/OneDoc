import { ArrowRight, Pipette, RefreshCw } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { deepEqual } from "../../lib/style/pointer";
import type { SourceFormatReport } from "../../types/sourceFormat";
import { UI_BTN_COBALT_CLS, UI_BTN_SECONDARY_CLS, UI_SELECT_CLS } from "../common/FormControls";
import { getModalStackDepth, ModalDialog } from "../common/ModalDialog";
import type { DirectEditorContext } from "./DirectContentEditor";
import { DirectStyleDetails, StyleLocalDetails } from "./DirectStyleDetails";
import { Field } from "./LayoutFields";
import { STALE_TARGET, type EditTarget } from "./directEditTarget";
import type { DirectStyleContext } from "./directStyleCapture";
import { currentRole, labelFor, reviewStyle, type Scope, type StyleBlock, type StyleReview } from "./directStyleReview";
import { ROLE_LABELS, type TypographyRole } from "./styleStudioHelpers";
import type { RailFeedback } from "./useWordRailGesture";

interface Request {
  editor: DirectEditorContext;
  style: DirectStyleContext;
  block: StyleBlock;
  index: number;
  child: number;
  trigger: HTMLButtonElement;
  current(): boolean;
}

function message(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason);
}

export function DirectStyleActions({ editor, target, feedback }: {
  editor: DirectEditorContext;
  target?: EditTarget;
  feedback: RailFeedback;
}) {
  const [request,setRequest] = useState<Request>();
  const [miss,setMiss] = useState<RailFeedback["selection"]>();
  const { selection,canEdit } = feedback;
  const block = target?.block;
  const supported = block && (block.type === "paragraph" || block.type === "heading" || block.type === "image");

  function open(trigger: HTMLButtonElement) {
    if (request || getModalStackDepth() || !editor.style || editor.disabled || !target || !supported) return;
    const { index } = target;
    const owner = selection?.units[0]?.owner;
    if (!selection || !owner || owner.blockId !== block.id || owner.unit?.ordinal !== index || selection.units.length !== 1 ||
        editor.content.blocks[index] !== block || !canEdit?.()) {
      setMiss(selection);
      return;
    }
    setRequest({
      editor, trigger, block, index, current:canEdit,
      style:editor.style, child:owner.childIndex,
    });
  }
  function close() {
    setRequest(undefined);
    request?.trigger.focus({ preventScroll:true });
  }

  return <>
    {supported && <button type="button" data-testid="studio-style-open" disabled={editor.disabled}
      className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-40"
      onClick={e => open(e.currentTarget)}>
      <Pipette size={14} />{block.type === "image" ? "图片版式" : "提取样式"}
    </button>}
    {miss && miss === selection && <span role="alert" className="text-red-700">{STALE_TARGET}</span>}
    {request && <StyleDialog request={request} editor={editor} close={close} />}
  </>;
}

function StyleDialog({ request, editor, close }: {
  request: Request;
  editor: DirectEditorContext;
  close(): void;
}) {
  const { index, block, child, style } = request;
  const { content } = request.editor;
  const { disabled,onOpenChange } = editor;
  const [scope,setScope] = useState<Scope>();
  const [role,setRole] = useState<TypographyRole | "">("");
  const [raw,setRaw] = useState(false);
  const [report,setReport] = useState<SourceFormatReport>();
  const [run,setRun] = useState<number>();
  const [attempt,setAttempt] = useState(0);
  const [failure,setFailure] = useState("");
  const [error,setError] = useState("");
  const [stale,setStale] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const invalid = useRef(false);

  useLayoutEffect(() => {
    cancel.current?.focus();
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [onOpenChange]);
  useLayoutEffect(() => {
    if (disabled || !editor.style || editor.content !== content ||
        editor.style.headingMode !== style.headingMode || !deepEqual(editor.style.profile,style.profile)) {
      invalid.current = true;
      setStale(true);
    }
  }, [editor.style,style,disabled,editor.content,content]);

  function check() {
    if (invalid.current || getModalStackDepth() !== 1 || content.blocks[index] !== block || !request.current()) {
      throw Error(STALE_TARGET);
    }
  }

  // No old report, even a whole-paragraph report, can authorize a commit
  // while a run-specific inspection or retry is pending.
  useEffect(() => {
    let retired = false;
    async function read() {
      try {
        check();
        const result = await style.inspect(index,block.id,child,run);
        if (retired) return;
        check();
        if (!result.effectiveProfile || result.runIndex !== run || result.childIdx !== child ||
            (run !== undefined && !result.runs.some(part => part.index === run))) throw Error(STALE_TARGET);
        setReport(result);
      } catch (reason) {
        if (!retired) setFailure(message(reason));
      }
    }
    void read();
    return () => { retired = true; };
  }, [request,run,attempt]);

  function reload(index?: number) {
    setError("");
    setFailure("");
    setReport(undefined);
    setRun(index);
    setAttempt(n => n+1);
  }

  const review = useMemo<StyleReview>(() => {
    if (!report) return {};
    try {
      return reviewStyle(style,content,index,block,report,scope,role);
    } catch (reason) {
      return { issue:message(reason) };
    }
  }, [style,content,index,block,report,scope,role]);

  function confirm() {
    if (!report || review.issue) return;
    try {
      check();
      if (review.reusable) style.apply(index,block.id,review.reusable);
      else if (review.single) request.editor.commit(review.single);
      else return;
      invalid.current = true;
      close();
    } catch (reason) {
      setError(message(reason));
    }
  }

  const picture = block.type === "image";
  const source = picture ? "图片版式" : labelFor(currentRole(block));
  const title = picture ? "图片版式" : "提取与应用样式";
  const text = block.type === "image" ? block.alt : block.type === "heading"
    ? block.text : block.runs.map(r => r.text).join("");
  const fixed = content.protection?.prefixIds.includes(block.id) || content.protection?.suffixIds.includes(block.id);
  const target = picture ? "图片版式" : role && labelFor(role);
  const ready = report && !stale && !failure && !error && !disabled && (review.single || review.reusable);
  const once = scope === "once";
  const issue = stale ? STALE_TARGET : error || failure || review.issue;

  return <ModalDialog open ariaLabel={title} layer="stacked" size="xl" closeOnBackdropClick={false} onClose={close}>
    <div className="flex max-h-[88vh] flex-col whitespace-normal text-sm text-slate-800" data-testid="studio-style-dialog">
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-slate-200 px-5 py-4">
        <h2 className="text-base font-semibold text-slate-950">{title}</h2>
        <span className="min-w-24 flex-1 truncate text-xs text-slate-500">
          {fixed && "固定范围 · "}{source}{text && "　"+text}
        </span>
        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-600">
          <input type="checkbox" className="accent-blue-600" checked={raw} data-testid="studio-style-raw"
            onChange={e => setRaw(e.target.checked)} />原始值
        </label>
      </header>
      <div className="grid min-h-0 overflow-y-auto md:h-[60vh] md:grid-cols-[19rem_1fr] md:grid-rows-[minmax(0,1fr)] md:overflow-hidden">
        <section aria-label="样式与应用范围" className="min-h-0 space-y-4 border-slate-200 p-5 md:overflow-y-auto md:border-r">
          <div role="group" aria-label="选择应用范围" className="space-y-2">
            {(["reusable","once"] as const).map(option => {
              const selected = option === scope;
              const extract = option === "reusable";
              return <button key={option} type="button" aria-pressed={selected}
                data-testid={"studio-style-scope-"+option} onClick={() => { setScope(option); setError(""); }}
                className={"block w-full rounded-lg border px-3 py-2.5 text-left "+
                  (selected ? "border-blue-500 bg-blue-50 text-blue-800" : "border-slate-200 hover:bg-slate-50")}>
                <span className="flex items-center justify-between font-medium">
                  {extract ? picture ? "更新模板图片版式" : "更新模板样式" : "仅更改此处"}
                  {selected && <ArrowRight size={15} />}
                </span>
                <span className="mt-1 block text-xs text-slate-600">
                  {extract ? picture ? "提取所选图片的版式，供其他图片复用" : "把所选内容的格式用于内置样式"
                    : picture ? "把模板图片版式应用到这张图片" : "只调整当前段落的正文或标题级别"}
                </span>
              </button>;
            })}
          </div>

          {!picture && <Field label={once ? "本段改为" : "目标样式"}>
            <select value={role} className={UI_SELECT_CLS} data-testid="studio-style-role"
              onChange={e => { setRole(e.target.value as TypographyRole | ""); setError(""); }}>
              <option value="">选择内置样式</option>
              {ROLE_LABELS.map(({key,label}) => <option key={key} value={key}>{label}</option>)}
            </select>
          </Field>}
          {!picture && report && report.runs.length > 1 && <Field label="检查文字片段">
            <select data-testid="studio-style-run" className={UI_SELECT_CLS+" truncate"} value={run ?? ""}
              onChange={e => reload(e.target.value ? Number(e.target.value) : undefined)}>
              <option value="">整段（跳过混合属性）</option>
              {report.runs.map(item => <option key={item.index} value={item.index}>
                {item.index+1} · {item.excerpt || "空白"}
              </option>)}
            </select>
          </Field>}
          {report?.effectiveProfile && <StyleLocalDetails block={block} role={role}
            profile={report.effectiveProfile} mode={style.headingMode} />}
          {report && <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-600">
            {picture ? <p>要提取图表题注样式，请选中题注所在的段落。</p>
              : once ? <p>只更改正文或标题级别。段落版式和局部格式会优先于样式设置。</p>
              : <p>仅提取可转换的字体和段落设置。编号、网格和局部格式保持原有设置。</p>}
            {role === "caption" && !once && <p>应用于图片和表格的题注。所选段落仍保留在原处。</p>}
            {!!review.skipped?.length && <ul className="list-inside list-disc text-amber-900">
              {review.skipped.map((line,i) => <li key={i}>{line}</li>)}
            </ul>}
            {!!report.warnings.length && <details>
              <summary className="cursor-pointer text-amber-800">格式说明 · {report.warnings.length} 项</summary>
              {report.warnings.map((line,i) => <p key={i}>{line}</p>)}
            </details>}
          </div>}
        </section>
        <section aria-label="格式对照" className="min-h-0 min-w-0 px-3 pb-3 md:overflow-y-auto">
          {report ? <DirectStyleDetails block={block} profile={style.profile} report={report}
            scope={scope} role={role} review={review} raw={raw} /> :
            <div role="status" className="grid h-full min-h-24 place-items-center text-sm text-slate-500">
              {failure ? "未能检查所选内容" : "正在检查当前 Word 排版…"}
            </div>}
        </section>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-3">
        <div className="min-w-48 flex-1 text-xs leading-5" aria-live="polite">
          {issue ? <p role="alert" className="break-words text-amber-900" data-testid="studio-style-issue">{issue}</p>
            : <p data-testid="studio-style-impact" className="text-slate-600">
              {review.impact ?? (scope ? target ? "请先核对当前排版。" : "请选择目标样式。" : "请选择应用范围。")}
            </p>}
        </div>
        {failure && <button type="button" className={UI_BTN_SECONDARY_CLS} data-testid="studio-style-retry" onClick={() => reload(run)}>
          <RefreshCw size={13} />重试
        </button>}
        <button type="button" className={UI_BTN_SECONDARY_CLS} data-testid="studio-style-cancel" ref={cancel}
          onClick={close}>取消</button>
        <button type="button" data-testid="studio-style-confirm" className={UI_BTN_COBALT_CLS}
          disabled={!ready} onClick={confirm}>{once ? "仅应用到此处" : "确认提取"}</button>
      </footer>
    </div>
  </ModalDialog>;
}
