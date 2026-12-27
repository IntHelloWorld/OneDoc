import { ImagePlus, Pencil, Plus, Trash2 } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { isSafeRasterDataUri } from "../../lib/imagePolicy";
import { readLocalImageDataUri } from "../../lib/tauri/documentApi";
import { pickImageFile } from "../../lib/tauri/runtime";
import type { StudioRangeRequest } from "../../types/studioCompare";
import type { DocBlock } from "../../types/document";
import type { StudioDirectContent, StudioDirectOperation, StudioFieldOccurrence } from "../../types/studioPageMap";
import { getModalStackDepth, ModalDialog } from "../common/ModalDialog";
import { DirectExampleActions } from "./DirectExampleActions";
import { InteriorRangeActions } from "./InteriorRangeActions";
import type { CellOperation } from "./directCellPlan";
import { DirectRepeatRow } from "./DirectRepeatRow";
import { DirectFormCells } from "./DirectFormCells";
import type { RailWindow } from "./studioWordPages";
import { DirectFieldActions } from "./DirectFieldActions";
import { DirectStyleActions } from "./DirectStyleActions";
import { DirectTableCapture } from "./DirectTableCapture";
import type { DirectStyleContext } from "./directStyleCapture";
import { onTarget } from "./directFieldPlan";
import { DirectTableField, DirectTextField, type ReadBlock } from "./DirectEditorFields";
import { isFixed, isNativeFieldHost, isNativeText, resolveDirectTarget, STALE_TARGET, type EditTarget } from "./directEditTarget";
import type { RailFeedback } from "./useWordRailGesture";

export interface DirectEditorContext {
  rangeSource?: Omit<StudioRangeRequest,"action">;
  content: StudioDirectContent;
  style?: DirectStyleContext;
  commit(operation: StudioDirectOperation, range?: readonly [string, string]): void;
  commitCells?(operations: CellOperation[]): void;
  locate?(occurrence: StudioFieldOccurrence): void;
  disabled: boolean;
  restoreId?: string;
  restoreRange?: readonly [string, string];
  onOpenChange?(open: boolean): void;
}

interface Props {
  editor: DirectEditorContext;
  purposes?: boolean;
  feedback: RailFeedback;
  sheet?: RailWindow;
  editTrigger: RefObject<HTMLButtonElement | null>;
  emptyCurrent(): boolean;
}

const actionButton = "inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-40";
const select = "rounded-md border border-slate-300 bg-white px-2 py-1.5";
type Action = "update" | "insert" | "remove";

interface Request {
  action: Action;
  content: StudioDirectContent;
  target?: EditTarget;
  before: boolean;
  after: boolean;
  current(): boolean;
  trigger: HTMLButtonElement;
  commit(operation: StudioDirectOperation): void;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function checkImage(uri: string) {
  if (!isSafeRasterDataUri(uri) || !/^data:image\/(png|jpeg);base64,/.test(uri) || /\s/.test(uri)) {
    throw Error("仅支持 PNG 或 JPEG 图片，请重新选择。");
  }
  const payload = uri.length - uri.indexOf(",") - 1;
  const bytes = payload/4*3 - (uri.endsWith("==") ? 2 : uri.endsWith("=") ? 1 : 0);
  if (bytes > 8*1024*1024) throw Error("单张图片不能超过 8 MiB。");
  const image = new Image();
  image.src = uri;
  try {
    await image.decode();
  } catch {
    throw Error("无法解码图片，请重新选择完整的 PNG 或 JPEG 文件。");
  }
  const pixels = image.naturalWidth * image.naturalHeight;
  if (!Number.isSafeInteger(pixels) || pixels <= 0 || pixels > 16_777_216) {
    throw Error("请选用有效尺寸的图片，总像素不能超过 16,777,216。");
  }
}

function actions(content: StudioDirectContent, feedback: RailFeedback) {
  const range = feedback.selection;
  if (content.nativeFixed && (!range || range.units.length !== 1 || (!feedback.editable && !feedback.canBind))) {
    if (range && range.units.length > 1) return { hint: "设置示例时，请在同一个可写区内选择完整内容。" };
    const owner = range?.units[0]?.owner;
    if (owner && (owner.zone !== "editable" || isFixed(content,owner.blockId))) {
      return { hint: content.owners ? "此处固定，暂不支持填写。请选普通段落里的短文字或单个单元格。"
        : "此处固定。只选一处可写区时仅能编辑正文。" };
    }
    return { hint: content.owners ? "点正文编辑，选固定短文字设置填写项。填表请把「定位」切到「单元格」。"
      : "点击可写区内的段落或标题编辑正文。只有一处可写区时不能设置填写项。" };
  }
  if (!content.blocks.length) return { first: true, hint: "模板为空，插入第一项内容。" };
  if (!range) {
    if (feedback.reason === "miss") return { hint: "请从页边选整段，再在编辑框内放置光标。选择图片时请点图像本身。" };
    if (feedback.reason === "incomplete") return { hint: "段落或对象不完整，请重新定位。含题注或复杂结构的对象暂不支持。" };
    return { hint: "点文字或从页边选整段 · 切换定位内容可选图片或单元格" };
  }
  if (range.units.length !== 1) return { hint: "每次可编辑一个段落、单元格或对象。" };
  if (!feedback.editable && !feedback.canBind) return { hint: "无法确认文字位置或结构，请从页边选择可编辑的段落。" };
  try {
    const target = resolveDirectTarget(content,range);
    if (feedback.canBind && isNativeFieldHost(content,target.block)) {
      if (target.wholeTable || (target.cell && range.anchor.fragment?.kind !== "cell")) {
        return { hint: "请切换到「单元格」，选中一个已有单元格。" };
      }
      if (!target.text || target.paragraphCell) return { hint: "此处暂不支持设置填写项。" };
      return { fieldTarget:target, hint: target.cell ? "可将此单元格设为填写项。" : "可将固定段落中的一处短文字设为填写项。" };
    }
    if (content.nativeFixed) return isNativeText(content, target.block) && target.text
      ? { target, hint: "按 Enter 编辑文字。完成后用「新建文档效果」核对内容。" }
      : { hint: "原稿划区模板只支持编辑段落和标题文字。" };
    const policy = content.protection;
    const start = policy?.prefixIds.length ?? 0;
    const end = content.blocks.length - (policy?.suffixIds.length ?? 0);
    const index = target.index;
    const owner = content.owners?.find(o => o.blockIds.includes(target.block.id));
    const before = owner ? !owner.fixed : index >= start && index <= end;
    const after = owner ? !owner.fixed : index+1 >= start && index+1 <= end;
    const remove = target.removable && (owner ? !owner.fixed && content.blocks.some(b =>
      b.id !== target.block.id && b.type !== "page_break" && b.type !== "section_break" && owner.blockIds.includes(b.id))
      : !policy || (index >= start && index < end && end-start > 1));
    return {
      target, before, after, remove,
      hint: target.wholeTable ? "编辑单元格，请切换到「单元格」并点击格内。"
        : target.paragraphCell ? "多段单元格可按段设置填写权限。"
        : target.text ? "按 Enter 编辑" : "替换时保留原有位置和版式",
    };
  } catch (error) {
    return { hint: errorText(error) };
  }
}

export function DirectContentEditor({ editor, feedback, sheet, editTrigger, emptyCurrent, purposes }: Props) {
  const { content, disabled } = editor;
  const [request,setRequest] = useState<Request>();
  const [miss,setMiss] = useState<RailFeedback["selection"]>();
  const view = useMemo(() => actions(content,feedback),
    [content,feedback.selection,feedback.reason,feedback.editable,feedback.canBind]);
  const { target, fieldTarget, first, remove, before, after } = view;
  const bound = target?.text && content.form?.occurrences.some(at => onTarget(target,at));
  const nativeBound = fieldTarget && content.form?.occurrences.some(at => onTarget(fieldTarget,at));
  const stale = !!miss && miss === feedback.selection;
  const hint = stale ? STALE_TARGET : nativeBound ? "在「填写项」中修改或解除此处的填写权限。"
    : bound ? "此处含填写项。要编辑原文，请先在「填写项」中解除关联。" : view.hint;

  function open(action: Action, trigger: HTMLButtonElement) {
    if (disabled || getModalStackDepth() || request || (bound && action === "update")) return;
    const current = first ? emptyCurrent : feedback.canEdit;
    if (!current?.() || (!first && (!target || content.blocks[target.index] !== target.block))) {
      setMiss(feedback.selection);
      return;
    }
    setRequest({
      action, target, trigger, current, content, before: !!before, after: !!after,
      commit: editor.commit,
    });
  }

  function close() {
    setRequest(undefined);
    request?.trigger.focus({ preventScroll: true });
  }

  return <>
    <div data-testid="studio-edit-toolbar" role="group" aria-label="编辑所选内容"
      className="flex h-10 shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-slate-200 bg-white px-4 text-xs">
      {content.nativeFixed && sheet && purposes && !feedback.selection && <span className="mr-2 hidden shrink-0 gap-2 font-medium md:flex">
        <span className="text-blue-700">蓝色页边条 · 可写</span><span className="text-amber-800">金色锁 · 固定</span>
      </span>}
      {!content.nativeFixed && target && sheet && feedback.canEdit && <DirectFormCells editor={editor} target={target}
        key={target.block.id + "-" + target.cell?.row + "-" + target.cell?.col}
        sheet={sheet} canEdit={feedback.canEdit} pageCurrent={emptyCurrent} />}
      {!content.nativeFixed && target && sheet && feedback.canEdit && <DirectRepeatRow editor={editor} target={target}
        key={"repeat-" + target.block.id + "-" + target.cell?.row + "-" + target.cell?.col}
        sheet={sheet} canEdit={feedback.canEdit} pageCurrent={emptyCurrent} />}
      {target && !bound && !target.wholeTable && !target.paragraphCell && <button ref={editTrigger} type="button" disabled={disabled || stale}
        data-testid="studio-edit-open" className={actionButton} onClick={e => open("update",e.currentTarget)}>
        <Pencil size={14} />{target.text ? "编辑"+target.label : "替换图片"}
      </button>}
      {!content.nativeFixed && editor.style && <DirectStyleActions editor={editor} target={target} feedback={feedback} />}
      {(!content.nativeFixed || fieldTarget || content.form) && <DirectFieldActions editor={editor}
        target={content.nativeFixed ? fieldTarget : target} canEdit={content.nativeFixed ? feedback.canBind : feedback.canEdit}
        pageCurrent={emptyCurrent} listTrigger={bound || nativeBound ? editTrigger : undefined} />}
      {(first || after || before) && <button type="button" data-testid="studio-edit-insert"
        disabled={disabled || stale} className={actionButton} onClick={e => open("insert",e.currentTarget)}>
        <Plus size={15} />插入内容
      </button>}
      {remove && target && <button type="button" className={actionButton+" text-red-700 hover:bg-red-50"}
        disabled={disabled || stale} data-testid="studio-edit-remove" onClick={e => open("remove",e.currentTarget)}>
        <Trash2 size={14} />删除{target.label}
      </button>}
      <DirectExampleActions editor={editor} feedback={feedback} />
      {!content.nativeFixed && <>
        <DirectTableCapture editor={editor} feedback={feedback} />
        <InteriorRangeActions editor={editor} feedback={feedback} />
      </>}
      {(!feedback.selection || target || !feedback.assignable) &&
        <span role="status" title={hint} className={content.nativeFixed
          ? "min-w-[17rem] whitespace-normal text-slate-600" : "truncate text-slate-600"}>{hint}</span>}
    </div>
    {request && <FocusedEditor request={request} disabled={disabled || request.content !== content}
      close={close} onOpenChange={editor.onOpenChange} />}
  </>;
}

function FocusedEditor({ request, close, disabled, onOpenChange }: {
  request: Request;
  close(): void;
  disabled: boolean;
  onOpenChange?: DirectEditorContext["onOpenChange"];
}) {
  const { target, action, content } = request;
  const insert = action === "insert";
  const remove = action === "remove";
  const bindings = remove && target ? content.form?.occurrences.filter(at => onTarget(target,at)) : undefined;
  const [unbind,setUnbind] = useState(false);
  const [kind,setKind] = useState(insert || target?.text ? "paragraph" : "image");
  const [side,setSide] = useState<"before" | "after">(request.after ? "after" : "before");
  const [src,setSrc] = useState("");
  const [issue,setIssue] = useState("");
  const [busy,setBusy] = useState(false);
  const live = useRef(false);
  const composed = useRef(false);
  const invalid = useRef(false);
  const reader = useRef<ReadBlock>(null);
  const picker = useRef<HTMLButtonElement>(null);
  const title = insert ? "插入内容" : remove ? "删除"+target!.label
    : target?.text ? "编辑"+target.label : "替换图片";

  useLayoutEffect(() => {
    live.current = true;
    onOpenChange?.(true);
    return () => { live.current = false; onOpenChange?.(false); };
  }, [onOpenChange]);
  useLayoutEffect(() => {
    if (disabled) invalid.current = true;
  }, [disabled]);

  function guard() {
    if (!live.current || invalid.current || getModalStackDepth() !== 1 || !request.current()) throw Error(STALE_TARGET);
  }

  async function pick() {
    if (busy) return;
    setIssue("");
    setBusy(true);
    try {
      guard();
      const path = await pickImageFile();
      guard();
      if (!path) return;
      setSrc("");
      const uri = await readLocalImageDataUri(path, undefined, { directAuthoring: true });
      guard();
      await checkImage(uri);
      guard();
      setSrc(uri);
    } catch (error) {
      if (live.current) setIssue(errorText(error));
    } finally {
      if (live.current) {
        setBusy(false);
        requestAnimationFrame(() => picker.current?.focus());
      }
    }
  }

  function block(id: string): DocBlock {
    if (kind === "image") {
      if (!src) throw Error("请先选择 PNG 或 JPEG 图片。");
      if (target && !insert && target.block.type === "image") {
        if (src === target.block.src) throw Error("图片没有变化。");
        return { ...target.block, src };
      }
      return { type: "image", id, src };
    }
    if (!reader.current) throw Error(STALE_TARGET);
    return reader.current.read(id);
  }

  function apply() {
    if (busy || composed.current || !live.current) return;
    try {
      guard();
      let operation: StudioDirectOperation;
      if (insert) {
        const item = block("b-"+crypto.randomUUID().replaceAll("-",""));
        operation = target
          ? { type: "insert", index: target.index, id: target.block.id, side, block: item }
          : { type: "first", block: item };
      } else {
        if (!target) throw Error(STALE_TARGET);
        const { index,block: { id } } = target;
        if (remove && bindings?.length && !unbind) throw Error("请确认同时移除这些填写位置后再删除。");
        operation = remove ? {
          type: "remove", index, id,
          ...(bindings?.length && { unbindIds:bindings.map(at => at.occurrenceId) }),
        } : { type: "update", index,id, block: block(id) };
      }
      request.commit(operation);
      live.current = false;
      close();
    } catch (error) {
      setIssue(errorText(error));
    }
  }

  return <ModalDialog open onClose={close} closeDisabled={busy} closeOnBackdropClick={false}
    layer="stacked" ariaLabel={title} size={remove ? "sm" : "md"}>
    <div data-testid="studio-edit-dialog" className="max-h-[85vh] space-y-4 overflow-y-auto p-5 text-sm text-slate-800"
      onCompositionStartCapture={() => { composed.current = true; }}
      onCompositionEndCapture={() => { composed.current = false; }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || composed.current) {
          if (event.key === "Escape") event.stopPropagation();
          return;
        }
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          apply();
        }
      }}>
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      {remove ? <>
        <p>将删除选中的整个{target!.label}。可在模板中撤销此操作。</p>
        {!!bindings?.length && <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-xs leading-5 text-amber-950">
          <p>将同时移除以下 {bindings.length} 处填写位置。仅在此处使用的填写项也会删除。</p>
          <ul className="list-inside list-disc break-words">
            {bindings.map(at => <li key={at.occurrenceId}>
              {content.form!.definitions.find(d => d.key === at.key)!.label}
              {at.cell && " · 第 "+(at.cell.row+1)+" 行第 "+(at.cell.col+1)+" 列"}
            </li>)}
          </ul>
          <label className="flex items-center gap-2">
            <input type="checkbox" data-testid="studio-edit-unbind" checked={unbind}
              onChange={e => { setUnbind(e.target.checked); setIssue(""); }} />
            同时移除这些填写位置
          </label>
        </div>}
      </> : <>
        {insert && <div className="flex flex-wrap items-center gap-3">
          <label>类型 <select data-testid="studio-edit-kind" className={select} disabled={busy} value={kind}
            onChange={e => { setKind(e.target.value); setIssue(""); }}>
            <option value="paragraph">段落</option><option value="image">图片</option><option value="table">表格</option>
          </select></label>
          {target && <label>位置 <select data-testid="studio-edit-side" className={select} disabled={busy} value={side}
            onChange={e => setSide(e.target.value as "before" | "after")}>
            {request.before && <option value="before">所选内容之前</option>}
            {request.after && <option value="after">所选内容之后</option>}
          </select></label>}
        </div>}
        {kind === "paragraph" && <DirectTextField ref={reader} target={insert ? undefined : target} />}
        {kind === "table" && <DirectTableField ref={reader} />}
        {kind === "image" && <div className="space-y-3">
          <button type="button" ref={picker} data-testid="studio-edit-pick" autoFocus={!insert}
            className={actionButton+" bg-blue-50"} onClick={() => void pick()} disabled={busy}>
            <ImagePlus size={16} />{busy ? "正在读取…" : "选择 PNG 或 JPEG 图片"}
          </button>
          {src && <img alt="所选图片预览" className="mx-auto max-h-48 max-w-full object-contain" src={src} />}
        </div>}
      </>}
      {issue && <p role="alert" data-testid="studio-edit-issue" className="break-words text-sm text-red-700">{issue}</p>}
      <div className="flex items-center justify-end gap-2">
        {!remove && <span className="mr-auto text-xs text-slate-500">Ctrl + Enter 确认</span>}
        <button type="button" autoFocus={remove} disabled={busy} data-testid="studio-edit-cancel"
          className="rounded-md px-3 py-1.5 hover:bg-slate-100" onClick={close}>取消</button>
        <button type="button" data-testid="studio-edit-confirm"
          disabled={busy || disabled || (!!bindings?.length && !unbind) || (!remove && kind === "image" && !src)}
          className={"rounded-md px-3 py-1.5 font-medium text-white disabled:opacity-40 "+
            (remove ? "bg-red-600 hover:bg-red-700" : "bg-blue-600 hover:bg-blue-700")}
          onClick={apply}>{remove ? "确认删除" : insert ? "插入" : "应用修改"}</button>
      </div>
    </div>
  </ModalDialog>;
}
