import { sha256HexUtf8 } from "../../lib/crypto/canonicalHash";
import { acceptAllDiffs, createPendingDiff } from "../../lib/docDiff";
import { serializeBlocksWithLineMap } from "../../lib/odxml";
import { exceedsDocXmlLimit } from "../../lib/odxml/serializer";
import { patternFields } from "../../lib/repeatRows";
import { documentLayoutIssue } from "../../lib/style/paragraphLayouts";
import { deepEqual, isPlainObject } from "../../lib/style/pointer";
import { createStyledTable } from "../../lib/style/reusableTables";
import { validateTableLayouts } from "../../lib/style/tableLayouts";
import { areDocumentFieldsEqual, normalizeDocumentFields } from "../../lib/templateFields";
import { validSingleLine, writingFieldRows } from "../../lib/writingFields";
import {
  isMultiBodyWriting, isProjectionMaster, isWritingSnapshot, STALE_WRITING_ERROR,
  writingContextIssue, writingHistoryIssue, writingRevision,
} from "../../lib/writingPolicy";
import type { DocBlock, DocDocument, PendingDiff } from "../../types/document";
import type { AppState } from "../types";
import { changeRepeatRow } from "./repeatRowEdits";

const invalid = "[OD_PROTECTED] 目标不明确、没有填写权限或数据格式不符，请重新调用 od_tree。";
const pending = "[OD_PROTECTED] 请先审阅当前建议，再读取最新版本。";
const roles = ["title","subtitle","h1","h2","h3","h4","body","quote","caption","tableHeader","tableCell"] as const;
type Request = Record<string,unknown>;
type Proof = { request: Request; ids: string[] };
const proofs = new WeakMap<PendingDiff, Proof>();
const sessions = new WeakMap<DocDocument, string>();

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw Error(invalid);
}

function only(value: unknown, keys: string[]): asserts value is Request {
  requireValid(isPlainObject(value) && Object.keys(value).every(key => keys.includes(key)));
}

/** The revision pins private inputs without transmitting template metadata,
 * authoring sessions, snapshots, previous values or paths to the model. */
export function writingTargets(state: AppState) {
  const { document:doc, activeNativeTemplate:native, effectiveStyle:style } = state;
  const policy = native?.writingPolicy;
  const layouts = style.tableLayouts;
  if (state.activeFileKind !== "od" || state.styleStudioOpen || state.pendingOdRecoveryDraft ||
      state.odCorruptError || state.activeFileDeletedOnDisk || isProjectionMaster(native) || isMultiBodyWriting(state) ||
      (!policy && !isWritingSnapshot(native) && !layouts?.some(l => l.reuse)) ||
      writingContextIssue(state) || (policy && !deepEqual(style,state.templateSnapshot)) ||
      validateTableLayouts(layouts) || documentLayoutIssue(doc.blocks,style)) return;
  const blocks = new Map(doc.blocks.map(b => [b.id,b]));
  if (blocks.size !== doc.blocks.length || blocks.has("")) return;
  const fixed = new Set([...(policy?.prefixIds ?? []),...(policy?.suffixIds ?? [])]);
  const form = policy?.form;
  const byKey = new Map(form ? writingFieldRows(form).map(f => [f.key,f]) : []);
  const fields = (policy?.editableFieldKeys ?? []).map(fieldKey => {
    const binding = byKey.get(fieldKey);
    return { fieldKey, label:binding?.label ?? fieldKey,
      occurrences:(binding?.occurrences ?? []).map(({blockId,cell}) => ({blockId,...(cell && {cell})})) };
  });
  const rowPatterns = (form?.repeatRows ?? []).map(rule => {
    const block = blocks.get(rule.blockId);
    requireValid(form && block?.type === "table");
    const keys = patternFields(form.occurrences,rule.blockId,rule.patternRow).map(o => o.key);
    return { blockId:rule.blockId, patternRow:rule.patternRow, beforeRow:rule.beforeRow,
      fieldKeys:[...new Set(keys)], rowIds:block.grid?.repeatRows?.map(r => r.id) ?? [] };
  });
  const tableLayouts = (layouts ?? []).filter(l => l.reuse).map(l => ({
    layoutId:l.id, name:l.name, ...(l.columnTwips && {fixedColumns:l.columnTwips.length}),
  }));
  const selected = new Set(state.selectedBlockIds);
  const targets = doc.blocks.map(({id:blockId,type}) => ({
    blockId, type, selected:selected.has(blockId), writable:!fixed.has(blockId),
    canInsertAfter:tableLayouts.length > 0 && !fixed.has(blockId),
  }));
  if (!sessions.has(doc)) sessions.set(doc,crypto.randomUUID());
  const revision = "writing_" + sha256HexUtf8(JSON.stringify([
    sessions.get(doc), state.activeFilePath, state.odDiskRevision, state.editRevision, state.styleVersion,
    native?.id, native?.sourceKind, native?.shellHash, native?.templateRevision, policy, doc, style,
  ]));
  return {revision,fields,rowPatterns,tableLayouts,targets,builtInStyles:roles.filter(role => style.typography[role])};
}

function replay(state: AppState, proof: Proof, issuing: boolean) {
  const { request,ids } = proof;
  only(request,["summary","expectedRevision","edits"]);
  const view = writingTargets(state);
  if (!view || view.revision !== request.expectedRevision) throw Error(STALE_WRITING_ERROR);
  const { summary,edits } = request;
  requireValid(validSingleLine(summary,256) && summary.trim() && Array.isArray(edits) && edits.length && edits.length <= 128);
  const form = state.activeNativeTemplate?.writingPolicy?.form;
  const allowedFields = new Set(view.fields.map(f => f.fieldKey));
  const targets = new Set(view.targets.filter(t => t.canInsertAfter).map(t => t.blockId));
  const fields = { ...state.document.fields };
  const changed = new Set<string>();
  const inserted = new Map<string,DocBlock>();
  let doc = state.document;
  let serial = 0;
  let slots = 0;
  function identity(prefix: string) {
    if (issuing) ids.push(prefix + crypto.randomUUID().replaceAll("-",""));
    const id = ids[serial++];
    requireValid(id && id.startsWith(prefix));
    return id;
  }
  function fill(value: Request, row?: {blockId:string; rowId:string}) {
    const {fieldKey,newText} = value;
    requireValid(typeof fieldKey === "string" && validSingleLine(newText,4096));
    const id = JSON.stringify([row?.rowId ?? "",fieldKey]);
    requireValid(!changed.has(id));
    changed.add(id);
    if (row) {
      requireValid(form);
      doc = changeRepeatRow(doc,form,{type:"value",...row,key:fieldKey,value:newText});
    } else {
      requireValid(allowedFields.has(fieldKey));
      if (newText === "") delete fields[fieldKey];
      else fields[fieldKey] = newText;
    }
  }
  for (const edit of edits) {
    requireValid(isPlainObject(edit));
    const { action,blockId,rowId } = edit;
    switch (action) {
      case "field":
        only(edit,["action","fieldKey","newText"]);
        fill(edit);
        break;
      case "rowValue":
        only(edit,["action","blockId","rowId","fieldKey","newText"]);
        requireValid(typeof blockId === "string" && typeof rowId === "string" &&
          view.rowPatterns.some(p => p.blockId === blockId && p.rowIds.includes(rowId)));
        fill(edit,{blockId,rowId});
        break;
      case "appendRow": {
        only(edit,["action","blockId","values"]);
        const values = edit.values === undefined ? [] : edit.values;
        requireValid(form && typeof blockId === "string" && Array.isArray(values) && values.length <= 256);
        const fresh = identity("r_");
        doc = changeRepeatRow(doc,form,{type:"append",blockId},() => fresh);
        for (const item of values) {
          only(item,["fieldKey","newText"]);
          fill(item,{blockId,rowId:fresh});
        }
        break;
      }
      case "newTable": {
        only(edit,["action","afterBlockId","layoutId","headers","rows","caption"]);
        const { afterBlockId,layoutId,headers,rows,caption } = edit;
        requireValid(typeof afterBlockId === "string" && targets.delete(afterBlockId) &&
          typeof layoutId === "string" && Array.isArray(headers) && Array.isArray(rows) &&
          (caption === undefined || typeof caption === "string"));
        slots += headers.length * (rows.length + 1);
        requireValid(slots <= 65536);
        inserted.set(afterBlockId,createStyledTable(state.effectiveStyle.tableLayouts,layoutId,{
          headers,rows,...(caption !== undefined && {caption}),
        },identity("table-")));
        break;
      }
      default: throw Error(invalid);
    }
  }
  const blocks = doc.blocks.flatMap(block => {
    const next = inserted.get(block.id);
    return next ? [block,next] : [block];
  });
  const nextFields = normalizeDocumentFields(fields);
  const fieldChange = !areDocumentFieldsEqual(state.document.fields,nextFields);
  requireValid(serial === ids.length && (fieldChange || !deepEqual(blocks,state.document.blocks)));
  const issue = writingHistoryIssue(state,{...doc,blocks,fields:nextFields},true) ??
    documentLayoutIssue(blocks,state.effectiveStyle);
  if (issue) throw Error(invalid);
  const {xml} = serializeBlocksWithLineMap(blocks,{
    profile:state.effectiveStyle,includeIds:!!state.activeNativeTemplate?.writingPolicy,fields:nextFields,
  });
  if (exceedsDocXmlLimit(xml)) throw Error("[OD_PROTECTED] 文档源码超过 20 MiB，请缩短内容。");
  // Keep live document references out of the published diff.
  const diff = createPendingDiff("整批审阅 · " + summary,structuredClone(state.document.blocks),
    structuredClone(blocks),writingRevision(state),true);
  if (fieldChange) diff.proposedFields = nextFields ?? {};
  requireValid(deepEqual(acceptAllDiffs(diff),blocks));
  return diff;
}

export function prepareWritingBatch(state: AppState, args: Request): PendingDiff | string {
  if (state.pendingDiff) return pending;
  try {
    if (exceedsDocXmlLimit(JSON.stringify(args))) return invalid;
    const proof = {request:structuredClone(args),ids:[]};
    const diff = replay(state,proof,true);
    proofs.set(diff,proof);
    return diff;
  } catch (error) {
    // Do not echo rejected IDs, input, library details or parser diagnostics.
    if (error instanceof Error && error.message === STALE_WRITING_ERROR) return STALE_WRITING_ERROR;
    if (error instanceof Error && error.message.startsWith("此版式有固定列宽")) return "[OD_PROTECTED] " + error.message;
    return invalid;
  }
}

export function reviewWritingBatch(state: AppState,diff: PendingDiff) {
  const proof = proofs.get(diff);
  if (!proof || state.pendingDiff !== diff) return STALE_WRITING_ERROR;
  try {
    const checked = replay(state,proof,false);
    checked.id = diff.id;
    if (deepEqual(checked,diff)) return null;
  } catch {
    // The original command may have lost its target or permission.
  }
  return STALE_WRITING_ERROR;
}

export function finishWritingBatch(state: AppState,diff: PendingDiff) {
  proofs.delete(diff);
  sessions.delete(state.document);
}

/** An XML rewrite may keep an existing layout while editing its data. It
 * cannot instantiate the style on a new grid without the checked factory. */
export function genericLayoutIssue(state: AppState, proposed: DocBlock[]) {
  const reusable = new Set(state.effectiveStyle.tableLayouts?.filter(l => l.reuse).map(l => l.id));
  if (!reusable.size) return null;
  const previous = new Map(state.document.blocks.map(b => [b.id,b]));
  for (const block of proposed) {
    if (block.type !== "table" || !block.grid?.layoutRef || !reusable.has(block.grid.layoutRef)) continue;
    const old = previous.get(block.id);
    if (old?.type !== "table" || old.grid?.layoutRef !== block.grid.layoutRef) {
      return "[OD_PROTECTED] 请通过 od_tree 读取可用版式，再用 newTable 创建独立表格。";
    }
  }
  return null;
}
