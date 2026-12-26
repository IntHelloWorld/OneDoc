import type { DocDocument, MultiBodyOperation } from "../../../types/document";
import type { MultiBodyPolicy } from "../../../types/style";
import { multiBodyOwnerId, multiBodySourceIssue } from "../../multiBodyPolicy";
import { multiBodyFromXml } from "../../odxml/multiBody";
import { serializeBlock } from "../../odxml/serializer";
import { deepEqual } from "../../style/pointer";

type Args = Record<string, unknown>;

export interface WritingScope {
  policy: MultiBodyPolicy;
  doc: DocDocument;
  xml: string;
  lineMap: Map<string, [number, number]>;
  startLine: number;
  endLine: number;
  sectionId?: string;
}

export function requireInput(valid: unknown, message: string): asserts valid {
  if (!valid) throw new Error(message);
}

export function only(args: Args, allowed: string[]) {
  requireInput(Object.keys(args).every(k => allowed.includes(k)), "多正文请求包含不支持的参数。");
}

function writable(scope: WritingScope, owner: unknown): asserts owner is string {
  requireInput(scope.policy.owners.some(o => o.kind === "writable" && o.id === owner), "目标区域不可写或已失效。");
}

export function sourceWrite(scope: WritingScope, args: Args): MultiBodyOperation[] {
  only(args, ["xml", "summary", "sectionId", "expectedRevision", "ownerId"]);
  const { xml, ownerId } = args;
  writable(scope, ownerId);
  requireInput(typeof xml === "string" && xml, "缺少规范源码。");
  const lines = scope.xml.split("\n");
  const source = scope.sectionId
    ? [...lines.slice(0, scope.startLine - 1), xml, ...lines.slice(scope.endLine)].join("\n")
    : xml;
  const after = multiBodyFromXml(scope.policy, scope.doc, source);
  const issue = multiBodySourceIssue(scope.policy, scope.doc, after, { ownerId });
  if (issue) throw new Error(issue);
  requireInput(source !== scope.xml, "本次修改未改变正文。");
  return [{ kind: "source", ownerId, xml: source }];
}

interface Patch {
  start: number;
  end: number;
  text: string;
}

/** All offsets refer to the same unmodified block. No match may reach a
 * neighboring block, even one with the same owner and identical text. */
function locate(text: string, edit: Args, first: number, last: number): Patch {
  const { startLine, endLine = startLine, oldText, newText } = edit;
  requireInput(typeof newText === "string", "每处修改都需要字符串 newText。");
  let start: number;
  let end: number;
  if (startLine === undefined) {
    requireInput(endLine === undefined && typeof oldText === "string" && oldText, "请指定要替换的原文或行号。");
    start = text.indexOf(oldText);
    requireInput(start >= 0 && text.indexOf(oldText, start + 1) < 0, "原文在目标块内不存在或不唯一。");
    end = start + oldText.length;
  } else {
    requireInput(typeof startLine === "number" && Number.isSafeInteger(startLine) &&
      typeof endLine === "number" && Number.isSafeInteger(endLine) &&
      startLine >= first && endLine >= startLine && endLine <= last, "行号超出目标块。");
    const lines = text.split("\n");
    start = lines.slice(0, startLine - first).reduce((n, l) => n + l.length + 1, 0);
    end = start + lines.slice(startLine - first, endLine - first + 1).join("\n").length;
    requireInput(oldText === undefined || text.slice(start, end) === oldText, "目标行与原文不符。");
  }
  requireInput(text.slice(start, end) !== newText, "替换内容与原文相同。");
  return { start, end, text: newText };
}

function applyPatches(source: string, patches: Patch[]): string {
  const pieces: string[] = [];
  let cursor = 0;
  let previous = -1;
  for (const { start, end, text } of patches.sort((a, b) => a.start - b.start)) {
    requireInput(start >= cursor && start !== previous, "同一批修改不能重叠。");
    previous = start;
    pieces.push(source.slice(cursor, start), text);
    cursor = end;
  }
  return pieces.join("") + source.slice(cursor);
}

export function batchEdits(scope: WritingScope, args: Args): MultiBodyOperation[] {
  only(args, ["edits", "summary", "sectionId", "expectedRevision"]);
  requireInput(Array.isArray(args.edits) && args.edits.length > 0, "请提供非空修改列表。");
  const fields = new Set<string>();
  const ops: MultiBodyOperation[] = [];
  const patches = new Map<string, { original: string; changes: Patch[] }>();
  const lines = scope.xml.split("\n");
  for (const raw of args.edits) {
    requireInput(raw && typeof raw === "object" && !Array.isArray(raw), "每一项修改都应为对象。");
    const edit: Args = raw;
    if ("fieldKey" in edit) {
      only(edit, ["fieldKey", "newText"]);
      const { fieldKey, newText } = edit;
      requireInput(!scope.sectionId && typeof fieldKey === "string" &&
        scope.policy.editableFieldKeys.includes(fieldKey) && !fields.has(fieldKey) &&
        typeof newText === "string", "请按整篇版本对已声明的填写项各修改一次。");
      const before = scope.doc.fields?.[fieldKey];
      requireInput(before !== newText, "填写值未改变。");
      fields.add(fieldKey);
      ops.push({ kind: "field", fieldKey, ...(before !== undefined && { before }), after: newText });
      continue;
    }
    only(edit, ["ownerId", "blockId", "newText", "oldText", "startLine", "endLine"]);
    const { ownerId, blockId } = edit;
    writable(scope, ownerId);
    requireInput(typeof blockId === "string" && multiBodyOwnerId(blockId) === ownerId, "块与指定区域不匹配。");
    const span = scope.lineMap.get(blockId);
    requireInput(span && span[0] >= scope.startLine && span[1] <= scope.endLine, "目标块不在读取范围内。");
    const [first, last] = span;
    const group = patches.get(blockId) ?? { original: lines.slice(first - 1, last).join("\n"), changes: [] as Patch[] };
    group.changes.push(locate(group.original, edit, first, last));
    patches.set(blockId, group);
  }
  if (!patches.size) return ops;

  const changed = new Map<string, string>();
  const pieces: string[] = [];
  let cursor = 0;
  for (const [id, [start, end]] of scope.lineMap) {
    const group = patches.get(id);
    if (!group) continue;
    const text = applyPatches(group.original, group.changes);
    changed.set(id, text);
    if (cursor < start - 1) pieces.push(lines.slice(cursor, start - 1).join("\n"));
    pieces.push(text);
    cursor = end;
  }
  pieces.push(lines.slice(cursor).join("\n"));
  const proposed = multiBodyFromXml(scope.policy, scope.doc, pieces.join("\n"));
  requireInput(proposed.blocks.length === scope.doc.blocks.length && deepEqual(proposed.fields, scope.doc.fields),
    "块编辑不能增删块或修改填写值。");
  for (const [i, before] of scope.doc.blocks.entries()) {
    const after = proposed.blocks[i];
    const exact = changed.get(before.id);
    if (exact === undefined) {
      requireInput(deepEqual(before, after), "编辑超出授权范围。");
      continue;
    }
    // Reject a split/join disguised as XML even across two targeted blocks.
    const ownerId = multiBodyOwnerId(before.id);
    requireInput(ownerId && before.type !== "section_break" && before.type === after.type &&
      before.id === after.id && serializeBlock(after, { includeIds: true }, "    ") === exact &&
      !deepEqual(before, after), "必须保留原有块的标识、类型和边界。");
    ops.push({ kind: "replace", ownerId, before, after });
  }
  return ops;
}
