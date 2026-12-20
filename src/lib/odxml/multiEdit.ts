import type { DocBlock } from "../../types/document";
import type { HeadingNumbering, StyleProfile } from "../../types/style";
import {
  computeHeadingNumbers,
  diffHeadingNumbers,
  findReferencesToChangedNumbers,
} from "../numbering/index";
import {
  areDocumentFieldsEqual,
  normalizeDocumentFields,
} from "../templateFields";
import { odXmlToBlocks, type OdXmlParseOptions } from "./converter";
import { normalizeBlocksAgainstProfile } from "./normalizer";
import {
  computeOdXmlRevision,
  readOdXmlSlice,
  readOdXmlSliceFromAst,
} from "./outlineSlice";
import { reconcileBlockIds } from "./reconcile";
import { serializeBlocksWithLineMap } from "./serializer";

export interface CanonicalOdXmlState {
  xml: string;
  protectedSource?: OdXmlParseOptions["protectedSource"];
  writingRevision?: string;
  lineMap: Map<string, [number, number]>;
  blocks: DocBlock[];
  fields?: Record<string, string>;
  corruptError: string | null;
}

export function unwrapOdDocBodyIfPresent(raw: string): string {
  const trimmed = raw
    .replace(/^\s*<\?xml[\s\S]*?\?>\s*/i, "")
    .trim();
  const match = trimmed.match(/^<od-doc\b[^>]*>([\s\S]*)<\/od-doc>$/i);
  return match ? match[1].trim() : trimmed;
}

export function formatNumberedXml(content: string, startLine: number): string {
  const lines = content.split("\n");
  return lines.map((line, idx) => `${startLine + idx}: ${line}`).join("\n");
}

export function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count++;
    idx += needle.length;
  }
  return count;
}

export function computeLineOffsets(normXml: string): {
  lines: string[];
  lineStartOffsets: number[];
  lineEndOffsets: number[];
} {
  const lines = normXml.split("\n");
  const lineStartOffsets: number[] = [];
  const lineEndOffsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStartOffsets.push(offset);
    lineEndOffsets.push(offset + line.length);
    offset += line.length + 1;
  }
  return { lines, lineStartOffsets, lineEndOffsets };
}

interface RawBatchEditInput {
  oldText?: unknown;
  startLine?: unknown;
  endLine?: unknown;
  newText?: unknown;
}

interface ResolvedBatchEdit {
  index: number;
  start: number;
  end: number;
  newText: string;
  lineSpan?: [number, number];
}

export interface BatchEditValidationError {
  index: number;
  itemNumber: number;
  reason: string;
}

export function buildChangedReferenceSummary(
  prevBlocks: DocBlock[],
  nextBlocks: DocBlock[],
  numbering: HeadingNumbering
): {
  headingNumberChanges: number;
  staleReferences: {
    blockId: string;
    referenceText: string;
    headingText: string;
    oldPrefix: string;
    newPrefix: string;
    message: string;
    suggestion: string;
  }[];
} {
  if (!numbering.enabled) {
    return { headingNumberChanges: 0, staleReferences: [] };
  }
  const prevNumbers = computeHeadingNumbers(prevBlocks, numbering);
  const nextNumbers = computeHeadingNumbers(nextBlocks, numbering);
  const changes = diffHeadingNumbers(prevNumbers, nextNumbers, nextBlocks);
  const staleReferences =
    changes.length > 0
      ? findReferencesToChangedNumbers(nextBlocks, prevNumbers, nextNumbers).map(
          (h) => ({
            blockId: h.blockId,
            referenceText: h.referenceText,
            headingText: h.headingText,
            oldPrefix: h.oldPrefix,
            newPrefix: h.newPrefix,
            message: h.message,
            suggestion: h.suggestion,
          })
        )
      : [];
  return { headingNumberChanges: changes.length, staleReferences };
}

export function applyAtomicBatchXmlEdits(params: {
  snapshot: CanonicalOdXmlState;
  rawEdits: RawBatchEditInput[];
  sectionId?: string;
  expectedRevision?: string;
  activeStyle: StyleProfile;
  existingIds: Set<string>;
}):
  | {
      ok: true;
      appliedEdits: number;
      proposedBlocks: DocBlock[];
      fieldsChanged: boolean;
      proposedFields?: Record<string, string>;
      warnings: unknown[];
      docRevision: string;
      sectionRevision?: string;
      headingNumberChanges: number;
      staleReferences: ReturnType<typeof buildChangedReferenceSummary>["staleReferences"];
    }
  | {
      ok: false;
      error: string;
      failedIndex?: number;
      failedItemNumber?: number;
      errors?: BatchEditValidationError[];
      errorLine?: number;
      conflict?: boolean;
      docRevision: string;
      sectionRevision?: string;
      warnings: unknown[];
    } {
  const { snapshot, rawEdits, sectionId, expectedRevision, activeStyle, existingIds } =
    params;
  const normXml = snapshot.xml.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const currentDocRevision = computeOdXmlRevision(normXml, snapshot.writingRevision);
  const { lines, lineStartOffsets, lineEndOffsets } = computeLineOffsets(normXml);
  const totalLines = lines.length;

  let scopeStartLine = 1;
  let scopeEndLine = totalLines;
  let scopeStartChar = 0;
  let scopeEndChar = normXml.length;
  let scopeText = normXml;
  let currentScopeRevision = currentDocRevision;

  if (sectionId) {
    const scopeSlice = snapshot.corruptError
      ? readOdXmlSlice(normXml, { sectionId })
      : readOdXmlSliceFromAst(
          normXml,
          snapshot.blocks,
          snapshot.lineMap,
          { sectionId, writingRevision: snapshot.writingRevision },
          activeStyle.numbering
        );
    if (scopeSlice.error) {
      return {
        ok: false,
        error: scopeSlice.error,
        docRevision: currentDocRevision,
        warnings: [],
      };
    }
    scopeStartLine = scopeSlice.startLine;
    scopeEndLine = scopeSlice.endLine;
    scopeStartChar = lineStartOffsets[scopeStartLine - 1];
    scopeEndChar = lineEndOffsets[scopeEndLine - 1];
    scopeText = normXml.slice(scopeStartChar, scopeEndChar);
    currentScopeRevision = scopeSlice.revision;
  }

  const hasLineBasedEdit = rawEdits.some(
    (item) =>
      item &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      (item.startLine !== undefined || item.endLine !== undefined)
  );
  if (hasLineBasedEdit && !expectedRevision) {
    return {
      ok: false,
      error:
        "edits 中包含按行号定位（startLine/endLine）的编辑项，必须在顶层传入 expectedRevision（来自 od_read 的节级 revision 或整篇 docRevision）以防行号漂移误改",
      docRevision: currentDocRevision,
      ...(sectionId ? { sectionRevision: currentScopeRevision } : {}),
      warnings: [],
    };
  }

  if (expectedRevision && expectedRevision !== currentScopeRevision) {
    return {
      ok: false,
      conflict: true,
      docRevision: currentDocRevision,
      ...(sectionId ? { sectionRevision: currentScopeRevision } : {}),
      warnings: [],
      error: sectionId
        ? `章节 "${sectionId}" 内容已变更（节级乐观锁拒绝）：期望版本 ${expectedRevision}，当前节版本 ${currentScopeRevision}，请重新读取该节后再编辑`
        : `文档版本已变更（乐观锁拒绝）：期望版本 ${expectedRevision}，当前版本 ${currentDocRevision}，请重新读取后再编辑`,
    };
  }

  const resolved: ResolvedBatchEdit[] = [];
  const itemErrors: BatchEditValidationError[] = [];

  for (let i = 0; i < rawEdits.length; i++) {
    const item = rawEdits[i];
    const itemNumber = i + 1;
    const fail = (reason: string) => {
      itemErrors.push({ index: i, itemNumber, reason });
    };

    if (!item || typeof item !== "object" || Array.isArray(item)) {
      fail("必须为包含 newText 与定位条件的编辑对象");
      continue;
    }
    if (typeof item.newText !== "string") {
      fail("缺少合法的字符串字段 newText（删除内容请传空字符串 \"\"）");
      continue;
    }
    if (item.oldText !== undefined && typeof item.oldText !== "string") {
      fail("oldText 必须为字符串");
      continue;
    }

    const normNewText = item.newText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const hasStartLine = item.startLine !== undefined;
    const hasEndLine = item.endLine !== undefined;
    const hasOldText = typeof item.oldText === "string" && item.oldText.length > 0;

    if (!hasStartLine && hasEndLine) {
      fail("提供了 endLine 但缺少 startLine");
      continue;
    }
    if (!hasStartLine && !hasOldText) {
      fail(
        item.oldText === ""
          ? "oldText 不能为空（若需按行替换请提供 startLine/endLine）"
          : "缺少定位条件，必须提供 oldText 或 startLine/endLine"
      );
      continue;
    }

    if (hasStartLine) {
      const sLine = item.startLine;
      const eLine = hasEndLine ? item.endLine : sLine;
      if (
        typeof sLine !== "number" ||
        typeof eLine !== "number" ||
        !Number.isInteger(sLine) ||
        !Number.isInteger(eLine)
      ) {
        fail("startLine 与 endLine 必须为正整数行号");
        continue;
      }
      if (sLine < 1 || sLine > eLine) {
        fail(`无效行号区间 ${sLine}..${eLine}（要求 1 <= startLine <= endLine）`);
        continue;
      }
      if (sLine < scopeStartLine || eLine > scopeEndLine) {
        fail(
          sectionId
            ? `行号区间 ${sLine}-${eLine} 超出章节 "${sectionId}" 范围（第 ${scopeStartLine}-${scopeEndLine} 行）`
            : `行号区间 ${sLine}-${eLine} 超出文档有效范围（第 1-${totalLines} 行）`
        );
        continue;
      }

      let spanStart = lineStartOffsets[sLine - 1];
      let spanEnd = lineEndOffsets[eLine - 1];
      let lineSpan: [number, number] | undefined = [sLine, eLine];

      if (hasOldText) {
        const normOld = (item.oldText as string)
          .replace(/\r\n/g, "\n")
          .replace(/\r/g, "\n");
        const lineSlice = normXml.slice(spanStart, spanEnd);
        const hits = countOccurrences(lineSlice, normOld);
        if (hits === 0) {
          fail(`在第 ${sLine}-${eLine} 行切片中未找到匹配的 oldText`);
          continue;
        }
        if (hits > 1) {
          fail(
            `oldText 在第 ${sLine}-${eLine} 行切片中命中了 ${hits} 处（不唯一），请扩大上下文`
          );
          continue;
        }
        const localIdx = lineSlice.indexOf(normOld);
        spanStart += localIdx;
        spanEnd = spanStart + normOld.length;
        lineSpan = undefined;
      }

      resolved.push({
        index: i,
        start: spanStart,
        end: spanEnd,
        newText: normNewText,
        ...(lineSpan ? { lineSpan } : {}),
      });
    } else {
      const normOld = (item.oldText as string)
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n");
      const hits = countOccurrences(scopeText, normOld);
      if (hits === 0) {
        fail(
          sectionId
            ? `在章节 "${sectionId}"（第 ${scopeStartLine}-${scopeEndLine} 行）中未找到匹配的 oldText`
            : "未在当前文档 XML 中找到匹配的 oldText"
        );
        continue;
      }
      if (hits > 1) {
        fail(
          `oldText 在${
            sectionId ? `章节 "${sectionId}"` : "当前文档"
          }中命中了 ${hits} 处（不唯一），请扩大上下文或改用行号/sectionId`
        );
        continue;
      }
      const localIdx = scopeText.indexOf(normOld);
      const spanStart = scopeStartChar + localIdx;
      resolved.push({
        index: i,
        start: spanStart,
        end: spanStart + normOld.length,
        newText: normNewText,
      });
    }
  }

  if (itemErrors.length > 0) {
    const first = itemErrors[0];
    const summaryLines = itemErrors
      .map((e) => `第 ${e.itemNumber} 条（index=${e.index}）：${e.reason}`)
      .join("；");
    return {
      ok: false,
      error: `批量编辑校验失败，整批已拒绝：${summaryLines}`,
      failedIndex: first.index,
      failedItemNumber: first.itemNumber,
      errors: itemErrors,
      docRevision: currentDocRevision,
      ...(sectionId ? { sectionRevision: currentScopeRevision } : {}),
      warnings: [],
    };
  }

  // Verify all matched spans are pairwise non-overlapping
  const asc = [...resolved].sort(
    (a, b) => a.start - b.start || a.end - b.end || a.index - b.index
  );
  for (let k = 0; k < asc.length - 1; k++) {
    const a = asc[k];
    const b = asc[k + 1];
    const charOverlap =
      b.start < a.end ||
      (a.start === b.start && (a.start === a.end || b.start === b.end));
    const lineOverlap =
      Boolean(a.lineSpan && b.lineSpan) && b.lineSpan![0] <= a.lineSpan![1];
    if (charOverlap || lineOverlap) {
      return {
        ok: false,
        error: `批量编辑区间重叠，整批已拒绝：第 ${b.index + 1} 条（index=${
          b.index
        }）与第 ${a.index + 1} 条（index=${a.index}）命中了重叠区域`,
        failedIndex: b.index,
        failedItemNumber: b.index + 1,
        docRevision: currentDocRevision,
        ...(sectionId ? { sectionRevision: currentScopeRevision } : {}),
        warnings: [],
      };
    }
  }

  // Apply replacements from back to front on the single snapshot
  let candidateXml = normXml;
  for (const op of [...resolved].sort((a, b) => b.start - a.start)) {
    candidateXml =
      candidateXml.slice(0, op.start) +
      op.newText +
      candidateXml.slice(op.end);
  }

  const parsed = odXmlToBlocks(candidateXml, {
    protectedSource: snapshot.protectedSource,
    numbering: activeStyle.numbering,
    profile: activeStyle,
    allowGenericSafe: true,
    existingIds,
  });
  if (parsed.error) {
    return {
      ok: false,
      error: parsed.error,
      ...(parsed.errorLine !== undefined ? { errorLine: parsed.errorLine } : {}),
      docRevision: currentDocRevision,
      ...(sectionId ? { sectionRevision: currentScopeRevision } : {}),
      warnings: parsed.warnings,
    };
  }
  if (sectionId && snapshot.protectedSource && !areDocumentFieldsEqual(snapshot.fields, parsed.fields)) {
    return { ok: false, error: "[OD_PROTECTED] 章节修改不能更改字段绑定或字段值。", docRevision: currentDocRevision, warnings: [] };
  }

  const normalized = normalizeBlocksAgainstProfile(parsed.blocks, activeStyle, {
    writingPolicy: snapshot.protectedSource?.policy,
    migrateLegacyNum: true,
  });
  const proposedBlocks = snapshot.protectedSource ? normalized.blocks : reconcileBlockIds(snapshot.blocks, normalized.blocks);
  const { headingNumberChanges, staleReferences } = buildChangedReferenceSummary(
    snapshot.blocks,
    proposedBlocks,
    activeStyle.numbering
  );

  const snapshotFields = normalizeDocumentFields(snapshot.fields);
  const parsedFields = normalizeDocumentFields(parsed.fields);
  const effectiveFields = sectionId ? snapshotFields : parsedFields;
  const fieldsChanged = sectionId
    ? false
    : !areDocumentFieldsEqual(snapshotFields, parsedFields);
  const proposedFields = fieldsChanged ? (parsedFields ?? {}) : undefined;

  const finalSerialized = serializeBlocksWithLineMap(proposedBlocks, {
    includeIds: Boolean(snapshot.protectedSource),
    profile: activeStyle,
    ...(effectiveFields ? { fields: effectiveFields } : {}),
  });
  const finalDocRevision = computeOdXmlRevision(finalSerialized.xml, snapshot.writingRevision);
  let finalSectionRevision: string | undefined;
  if (sectionId) {
    const updatedSlice = readOdXmlSliceFromAst(
      finalSerialized.xml,
      proposedBlocks,
      finalSerialized.lineMap,
      { sectionId, writingRevision: snapshot.writingRevision },
      activeStyle.numbering
    );
    if (!updatedSlice.error) {
      finalSectionRevision = updatedSlice.revision;
    }
  }

  return {
    ok: true,
    appliedEdits: resolved.length,
    proposedBlocks,
    fieldsChanged,
    ...(proposedFields !== undefined ? { proposedFields } : {}),
    warnings: parsed.warnings,
    docRevision: finalDocRevision,
    ...(finalSectionRevision ? { sectionRevision: finalSectionRevision } : {}),
    headingNumberChanges,
    staleReferences,
  };
}
