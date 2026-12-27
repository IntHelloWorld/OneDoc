import { sessionFor } from "../../../store/services/multiBodySession";
import { useAppStore } from "../../../store/useAppStore";
import { escapeRegExp } from "../../docSearch";
import { writingFieldRows } from "../../writingFields";
import { multiBodyText } from "../../multiBodyText";
import { multiBodyOwnerId } from "../../multiBodyPolicy";
import {
  buildVirtualOutlineFromAst, extractSearchSnippet, formatNumberedXml, readOdXmlSliceFromAst,
} from "../../odxml";
import { multiBodyToXml } from "../../odxml/multiBody";
import { isMultiBodyWriting, STALE_WRITING_ERROR } from "../../writingPolicy";
import { batchEdits, only, requireInput, sourceWrite } from "./multiBodyEdits";
import { toolErr, toolOk, type AgentStoreState, type ToolExecutor } from "./shared";

type OdName = "od_tree" | "od_read" | "od_search" | "od_edit" | "od_write";
type Args = Record<string, unknown>;

function snapshot(store: AgentStoreState, sectionId?: string) {
  const { key, pending, policy, recovery, recoveryIssue } = sessionFor(store);
  requireInput(!recovery && !recoveryIssue && !store.styleStudioOpen, "请先完成恢复或关闭样式工作室。");
  const doc = pending?.document ?? store.document;
  const lineMap = new Map<string, [number, number]>();
  const xml = multiBodyToXml(policy, doc, lineMap);
  const numbering = store.effectiveStyle.numbering;
  // Only the opaque revision leaves the executor. Reopening, undo and even
  // equal-text review decisions invalidate old document and section reads.
  const writingRevision = JSON.stringify([key.docId, key.sessionId, key.diskRevision, key.writingRevision,
    key.generation, pending?.token ?? ""]);
  const slice = readOdXmlSliceFromAst(xml, doc.blocks, lineMap, { sectionId, writingRevision }, numbering);
  if (slice.error) throw new Error(slice.error);
  return {
    key, pending, doc, policy, numbering, lineMap, xml, sectionId, selected: new Set(store.selectedBlockIds),
    startLine: slice.startLine, endLine: slice.endLine, totalLines: slice.totalLines,
    revision: "multi_" + slice.revision, docRevision: "multi_" + slice.docRevision,
  };
}

type Snapshot = ReturnType<typeof snapshot>;

function targetsFor(view: Snapshot) {
  const owners = new Map(view.policy.owners.map(o => [o.id, o.kind]));
  return view.doc.blocks.map(({ id: blockId, type }) => {
    const ownerId = multiBodyOwnerId(blockId);
    const range = view.lineMap.get(blockId);
    requireInput(ownerId && owners.has(ownerId) && range, "正文块定位失效。");
    const writable = owners.get(ownerId) === "writable" && type !== "section_break";
    return {
      blockId, ownerId, startLine: range[0], endLine: range[1], writable, selected: view.selected.has(blockId),
      operations: writable ? ["read", "replace", "source"] : ["read"],
    };
  });
}

function search(view: Snapshot, args: Args) {
  only(args, ["query", "maxResults", "caseSensitive", "regex"]);
  const { query, maxResults = 30, regex = false, caseSensitive = false } = args;
  requireInput(typeof query === "string" && query.trim() && typeof regex === "boolean" &&
    typeof caseSensitive === "boolean" && typeof maxResults === "number" && Number.isSafeInteger(maxResults) &&
    maxResults > 0, "查询内容或搜索选项无效。");
  const matcher = new RegExp(regex ? query : escapeRegExp(query), caseSensitive ? "u" : "iu");
  const targets = targetsFor(view);
  const visible = multiBodyText(view.doc, view.policy, view.numbering);
  const hits = [];
  let truncated = false;
  let sectionId = "__preamble__";
  for (const [index, block] of visible.blocks.entries()) {
    if (view.doc.blocks[index].type === "heading") sectionId = block.id;
    const match = matcher.exec(block.text);
    if (!match) continue;
    if (hits.length === Math.min(100, maxResults)) {
      truncated = true;
      break;
    }
    hits.push({
      ...targets[index], sectionId, line: targets[index].startLine,
      snippet: extractSearchSnippet(block.text, match.index, match[0].length),
    });
  }
  return toolOk({ query, regex, caseSensitive, docRevision: view.docRevision, totalLines: view.totalLines,
    totalHits: hits.length, truncated, hits });
}

function read(view: Snapshot, args: Args, tree: boolean) {
  only(args, tree ? [] : ["sectionId", "startLine", "endLine"]);
  const { startLine = view.startLine, endLine = view.endLine } = args;
  requireInput(typeof startLine === "number" && Number.isSafeInteger(startLine) &&
    typeof endLine === "number" && Number.isSafeInteger(endLine) &&
    startLine >= view.startLine && endLine <= view.endLine && startLine <= endLine, "读取行号超出范围。");
  const targets = targetsFor(view).filter(t => t.endLine >= startLine && t.startLine <= endLine);
  // Use the same disambiguated names as the writing form. A block alone
  // cannot distinguish two independent blank cells in the same table.
  const rows = view.policy.form ? writingFieldRows(view.policy.form) : [];
  const fields = rows.map(({ key: fieldKey, label, occurrences }) => ({
    fieldKey, label, value: view.doc.fields?.[fieldKey], operations: ["field"],
    blockIds: occurrences.map(o => o.blockId),
    locations: occurrences.map(({ blockId, cell }) => cell ? { blockId, cell } : { blockId }),
  }));
  const common = {
    multiBody: true, targets, fields, hasPendingDiff: !!view.pending,
    docRevision: view.docRevision, revision: view.revision, totalLines: view.totalLines,
  };
  if (tree) {
    const sections = buildVirtualOutlineFromAst(view.doc.blocks, view.lineMap, view.numbering);
    return toolOk({ ...common, title: view.doc.title, blockCount: view.doc.blocks.length, sections });
  }
  const content = view.xml.split("\n").slice(startLine - 1, endLine).join("\n");
  return toolOk({ ...common, sectionId: view.sectionId, startLine, endLine, content: formatNumberedXml(content, startLine) });
}

function stale() {
  return toolErr({ code: "OD_REVISION_CONFLICT", ok: false, conflict: true,
    error: "文档、区域或待审版本已变更，请重新读取目标和版本。" });
}

async function execute(name: OdName, args: Args, store: AgentStoreState) {
  try {
    const { sectionId } = args;
    requireInput(sectionId === undefined || (typeof sectionId === "string" && sectionId.trim()), "章节标识无效。");
    const view = snapshot(store, sectionId);
    if (name === "od_tree" || name === "od_read") return read(view, args, name === "od_tree");
    if (name === "od_search") return search(view, args);
    if (args.expectedRevision !== view.revision) return stale();
    requireInput(typeof args.summary === "string" && args.summary.trim(), "请提供修改摘要。");
    const operations = name === "od_write" ? sourceWrite(view, args) : batchEdits(view, args);
    const issue = await store.applyAgentProposal(args.summary, {
      key: view.key, operations, ...(view.pending && { parentToken: view.pending.token }),
    });
    if (issue) throw new Error(issue);
    const current = useAppStore.getState();
    const live = current.activeNativeTemplate?.multiBody;
    if (!live?.pending || live.key.sessionId !== view.key.sessionId ||
        live.key.generation !== view.key.generation + 1 || live.pending.token === view.pending?.token) return stale();
    const next = snapshot(current, sectionId);
    return toolOk({
      ok: true, docRevision: next.docRevision, ...(sectionId && { sectionRevision: next.revision }),
      blockCount: next.doc.blocks.length, hasPendingDiff: true, note: "已提交至多正文审阅区，请审阅后再导出。",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith("[OD_REVISION_CONFLICT]")) return stale();
    return toolErr({ ok: false, code: "OD_PROTECTED", error: message });
  }
}

function scoped(args: Args): boolean {
  return ["ownerId","blockId","fieldKey","rowId","afterBlockId","layoutId","values","headers","rows","caption"]
    .some(k => Object.hasOwn(args,k));
}

/** Both runtime channels use this entry. Never reinterpret a retired target
 * as an ordinary XML edit after switching documents. */
export function writingTool(name: OdName, ordinary: ToolExecutor): ToolExecutor {
  return (args, store) => {
    if (isMultiBodyWriting(store)) return execute(name, args, store);
    if (name === "od_edit" && Array.isArray(args.edits) &&
        args.edits.some(e => e && typeof e === "object" && Object.hasOwn(e,"action"))) {
      const issue = store.proposeWritingBatch(args);
      if (issue === STALE_WRITING_ERROR) return stale();
      if (issue) return toolErr({ ok:false, code:"OD_PROTECTED", error:issue });
      return toolOk({ ok:true, hasPendingDiff:true, appliedEdits:args.edits.length,
        note:"已整批提交至画布，等待用户接受或拒绝。审阅后请重新调用 od_tree。" });
    }
    if ((name === "od_write" || name === "od_edit") &&
        (store.pendingDiff?.writingBatch || (typeof args.expectedRevision === "string" &&
          args.expectedRevision.startsWith("writing_")) || Object.hasOwn(args,"action"))) return stale();
    if (scoped(args) || (typeof args.expectedRevision === "string" && args.expectedRevision.startsWith("multi_")) ||
        (Array.isArray(args.edits) && args.edits.some(e => e && typeof e === "object" && scoped(e)))) return stale();
    return ordinary(args, store);
  };
}
