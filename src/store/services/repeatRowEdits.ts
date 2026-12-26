import { exceedsDocXmlLimit } from "../../lib/odxml/serializer";
import { patternFields } from "../../lib/repeatRows";
import { validSingleLine } from "../../lib/writingFields";
import {
  STALE_WRITING_ERROR, writingContextIssue, writingHistoryIssue, writingRevision,
} from "../../lib/writingPolicy";
import type { DocDocument, RepeatRowChange, RepeatRowRule } from "../../types/document";
import type { WritingFieldForm } from "../../types/style";
import type { StoreGet, StoreSet, WorkspaceRuntimeContext } from "../types";
import { scheduleAutoSaveIfNeeded } from "./autoSaveController";
import { deriveDocumentRepresentations } from "./documentHelpers";

const invalid = "[OD_PROTECTED] 当前表格没有可用的新增行权限。";

function ruleFor(form: WritingFieldForm, blockId: string): RepeatRowRule {
  const rule = form.repeatRows?.find(rule => rule.blockId === blockId);
  if (!rule) throw Error(invalid);
  return rule;
}

/** The caller checks the live revision. Only the host can issue the identity,
 * which the review service retains privately for deterministic replay. */
export function changeRepeatRow(
  doc: DocDocument, form: WritingFieldForm, change: RepeatRowChange,
  issueId = () => "r_"+crypto.randomUUID().replaceAll("-",""),
): DocDocument {
  const rule = ruleFor(form, change.blockId);
  const index = doc.blocks.findIndex(block => block.id === rule.blockId);
  const table = doc.blocks[index];
  if (table?.type !== "table" || !table.grid) throw Error(invalid);
  const rows = [...(table.grid.repeatRows ?? [])];
  if (change.type === "append" && Object.keys(change).length === 2) {
    rows.push({ id:issueId(), values:{} });
  } else if (change.type === "value" && Object.keys(change).length === 5) {
    const { rowId,key,value } = change;
    const at = rows.findIndex(row => row.id === rowId);
    if (at < 0 || !patternFields(form.occurrences,table.id,rule.patternRow).some(o => o.key === key)) {
      throw Error("[OD_PROTECTED] 行或单元格已改变，请重新选择。");
    }
    if (!validSingleLine(value,4096)) throw Error("[OD_PROTECTED] 请在单元格内填写，不能跨格粘贴或插入换行。");
    const original = rows[at];
    if ((original.values[key] ?? "") === value) return doc;
    const values = { ...original.values };
    if (value) values[key] = value;
    else delete values[key];
    rows[at] = { id:rowId,values };
  } else throw Error(invalid);
  const blocks = doc.blocks.slice();
  blocks[index] = { ...table, grid:{ ...table.grid, repeatRows:rows } };
  return { ...doc, blocks, updatedAt:new Date().toISOString() };
}

export function commitRepeatRow(
  set: StoreSet, get: StoreGet, ctx: WorkspaceRuntimeContext, revision: string, change: RepeatRowChange,
): boolean {
  const state = get();
  const form = state.activeNativeTemplate?.writingPolicy?.form;
  if (!revision || revision !== writingRevision(state) || state.pendingDiff || state.odCorruptError || !form?.repeatRows) {
    state.showToast("error",STALE_WRITING_ERROR);
    return false;
  }
  const issue = writingContextIssue(state);
  if (issue) {
    state.showToast("error",issue);
    return false;
  }
  const current = state.document;
  let document: DocDocument;
  try {
    document = changeRepeatRow(current,form,change);
  } catch (error) {
    state.showToast("error",error instanceof Error ? error.message : String(error));
    return false;
  }
  if (document === current) return true;
  const invalid = writingHistoryIssue(state,document);
  if (invalid) {
    state.showToast("error",invalid);
    return false;
  }
  // Serialize before touching either history stack. Rapid input coalesces
  // only inside the same row and the same independent value.
  const { odDocXml } = deriveDocumentRepresentations({
    doc:document, includeIds:true, kind:"od", fileName:state.activeFileName,
    activeStyle:state.getActiveStyle(), prevRawText:state.rawText,
  });
  if (exceedsDocXmlLimit(odDocXml)) {
    state.showToast("error","[OD_PROTECTED] 此次修改会使文档源码超过 20 MiB，请缩短填写内容。");
    return false;
  }
  const history = ctx.historyManager.record(current,{
    kind:change.type === "append" ? "discrete" : `typing-row:${change.rowId}:${change.key}`,
  });
  set({
    document, odDocXml, ...history, docContentVersion:state.docContentVersion+1,
    editRevision:state.editRevision+1, isDirty:true,
  });
  scheduleAutoSaveIfNeeded(get);
  return true;
}
