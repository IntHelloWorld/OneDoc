import type { DocBlock } from "../../../types/document";
import { writingTargets } from "../../../store/services/writingActions";
import { collectReferencedAssetPaths } from "../../../store/services/assetManager";
import { isWritingSnapshot } from "../../writingPolicy";
import {
  applyAtomicBatchXmlEdits,
  buildChangedReferenceSummary,
  buildVirtualOutlineFromAst,
  computeOdXmlRevision,
  formatNumberedXml,
  normalizeBlocksAgainstProfile,
  odXmlToBlocks,
  readOdXmlSlice,
  readOdXmlSliceFromAst,
  reconcileBlockIds,
  searchCurrentDocument,
  serializeBlocksWithLineMap,
  unwrapOdDocBodyIfPresent,
} from "../../odxml/index";
import {
  areDocumentFieldsEqual,
  normalizeDocumentFields,
} from "../../templateFields";
import {
  checkEditableDocumentOwnership,
  collectBaselineBlockIds,
  getCanonicalCurrentOdXml,
  toolErr,
  toolOk,
  type AgentStoreState,
  type ToolExecutionOutcome,
} from "./shared";

export function executeOdTree(
  _args: Record<string, unknown>,
  store: AgentStoreState
): ToolExecutionOutcome {
  const ownershipErr = checkEditableDocumentOwnership();
  if (ownershipErr) {
    return toolErr({ error: ownershipErr });
  }
  const snapshot = getCanonicalCurrentOdXml();
  const activeStyle = store.getActiveStyle();
  const docRevision = computeOdXmlRevision(snapshot.xml, snapshot.writingRevision);
  const totalLines = snapshot.xml ? snapshot.xml.split("\n").length : 0;
  const sections = snapshot.corruptError
    ? []
    : buildVirtualOutlineFromAst(
        snapshot.blocks,
        snapshot.lineMap,
        activeStyle.numbering
      ).map((s) => ({
        sectionId: s.sectionId,
        level: s.level,
        displayNumber: s.displayNumber,
        title: s.title,
        displayTitle: s.displayTitle,
        startLine: s.startLine,
        endLine: s.endLine,
        blockCount: s.blockCount,
        charCount: s.charCount,
      }));
  // Asset filenames ONLY — NEVER expose base64 data URIs!
  const live = isWritingSnapshot(store.activeNativeTemplate)
    ? collectReferencedAssetPaths([snapshot.blocks])
    : undefined;
  const assets = Object.keys(store.odAssets).filter(path => !live || live.has(path)).sort();
  // Slim template metadata ONLY — NEVER dump font/size/margin/color noise!
  const template = {
    id: activeStyle.id,
    name: activeStyle.name,
    category: activeStyle.category,
    numberingEnabled: activeStyle.numbering.enabled,
    numbering: {
      enabled: activeStyle.numbering.enabled,
      ...(activeStyle.numbering.schemeId
        ? { schemeId: activeStyle.numbering.schemeId }
        : {}),
      ...(activeStyle.numbering.suffix
        ? { suffix: activeStyle.numbering.suffix }
        : {}),
      h1Pattern: activeStyle.numbering.h1Pattern,
      h2Pattern: activeStyle.numbering.h2Pattern,
      h3Pattern: activeStyle.numbering.h3Pattern,
      h4Pattern: activeStyle.numbering.h4Pattern,
    },
  };
  return toolOk({
    title: store.document.title,
    fileName: store.activeFileName,
    fileKind: store.activeFileKind,
    docRevision,
    totalLines,
    blockCount: snapshot.blocks.length,
    hasPendingDiff: Boolean(store.pendingDiff),
    ...(!store.pendingDiff && { writing:writingTargets(store) }),
    ...(snapshot.protectedSource ? {
      protectedWriting: {
        prefixIds: snapshot.protectedSource.policy.prefixIds,
        suffixIds: snapshot.protectedSource.policy.suffixIds,
        editableFieldKeys: snapshot.protectedSource.policy.editableFieldKeys,
        ...(snapshot.protectedSource.policy.form && {
          form: snapshot.protectedSource.policy.form,
          instructions: "用 writing.revision 和 od_edit 的 action 按 fieldKey 填写。同名项必须区分目标。保留原有标记、顺序、位置和格式。",
        }),
        requiresExpectedRevision: true,
      },
    } : {}),
    numberingEnabled: activeStyle.numbering.enabled,
    sections,
    assets,
    template,
    ...(snapshot.corruptError ? { corruptError: snapshot.corruptError } : {}),
  });
}

export function executeOdRead(
  args: Record<string, unknown>,
  store: AgentStoreState
): ToolExecutionOutcome {
  const ownershipErr = checkEditableDocumentOwnership();
  if (ownershipErr) {
    return toolErr({ error: ownershipErr });
  }
  const snapshot = getCanonicalCurrentOdXml();
  const activeStyle = store.getActiveStyle();
  const sectionId =
    typeof args.sectionId === "string" && args.sectionId.trim()
      ? args.sectionId.trim()
      : undefined;
  const startLine =
    args.startLine !== undefined && Number.isFinite(Number(args.startLine))
      ? Number(args.startLine)
      : undefined;
  const endLine =
    args.endLine !== undefined && Number.isFinite(Number(args.endLine))
      ? Number(args.endLine)
      : undefined;

  const slice = readOdXmlSliceFromAst(
    snapshot.xml,
    snapshot.blocks,
    snapshot.lineMap,
    { sectionId, startLine, endLine, writingRevision: snapshot.writingRevision },
    activeStyle.numbering
  );
  if (slice.error) {
    return toolErr({
      error: slice.error,
      totalLines: slice.totalLines,
      docRevision: slice.docRevision,
    });
  }

  return toolOk({
    sectionId: sectionId ?? null,
    startLine: slice.startLine,
    endLine: slice.endLine,
    totalLines: slice.totalLines,
    revision: slice.revision,
    docRevision: slice.docRevision,
    content: formatNumberedXml(slice.content, slice.startLine),
    ...(snapshot.corruptError ? { corruptError: snapshot.corruptError } : {}),
  });
}

export function executeOdSearch(
  args: Record<string, unknown>,
  store: AgentStoreState
): ToolExecutionOutcome {
  const ownershipErr = checkEditableDocumentOwnership();
  if (ownershipErr) {
    return toolErr({ error: ownershipErr });
  }
  const query =
    typeof args.query === "string" ? args.query : String(args.query ?? "");
  if (!query.trim()) {
    return toolErr({ error: "搜索关键词 query 不能为空" });
  }
  const snapshot = getCanonicalCurrentOdXml();
  const activeStyle = store.getActiveStyle();
  const useRegex = Boolean(args.regex);
  const caseSensitive = Boolean(args.caseSensitive);
  const maxRaw =
    args.maxResults !== undefined && Number.isFinite(Number(args.maxResults))
      ? Math.floor(Number(args.maxResults))
      : 30;
  const maxResults = Math.min(100, Math.max(1, maxRaw));

  const searchRes = searchCurrentDocument({
    xml: snapshot.xml,
    blocks: snapshot.blocks,
    lineMap: snapshot.lineMap,
    numbering: activeStyle.numbering,
    corruptError: snapshot.corruptError,
    query,
    regex: useRegex,
    caseSensitive,
    maxResults,
  });
  if (searchRes.error) {
    return toolErr({ error: searchRes.error });
  }

  const normXml = snapshot.xml.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return toolOk({
    query,
    regex: useRegex,
    caseSensitive,
    totalHits: searchRes.hits.length,
    truncated: searchRes.truncated,
    totalLines: normXml ? normXml.split("\n").length : 0,
    docRevision: computeOdXmlRevision(normXml, snapshot.writingRevision),
    hits: searchRes.hits,
    ...(snapshot.corruptError ? { corruptError: snapshot.corruptError } : {}),
  });
}

export function executeOdEdit(
  args: Record<string, unknown>,
  store: AgentStoreState
): ToolExecutionOutcome {
  const ownershipErr = checkEditableDocumentOwnership();
  if (ownershipErr) {
    return toolErr({ error: ownershipErr });
  }
  const { summary, edits, sectionId, expectedRevision } = args;
  if (!Array.isArray(edits) || edits.length === 0) {
    return toolErr({
      ok: false,
      error: "请提供非空 edits 数组，每项必须包含字符串 newText（删除请显式传空字符串）",
    });
  }
  if (typeof summary !== "string") {
    return toolErr({ ok: false, error: "请提供字符串 summary" });
  }
  if (sectionId !== undefined && (typeof sectionId !== "string" || !sectionId.trim())) {
    return toolErr({ ok: false, error: "sectionId 必须为非空字符串" });
  }
  if (
    expectedRevision !== undefined &&
    (typeof expectedRevision !== "string" || !expectedRevision.trim())
  ) {
    return toolErr({ ok: false, error: "expectedRevision 必须为非空字符串" });
  }

  const snapshot = getCanonicalCurrentOdXml();
  const activeStyle = store.getActiveStyle();
  const existingIds = collectBaselineBlockIds();

  const docRevision = computeOdXmlRevision(snapshot.xml, snapshot.writingRevision);
  if (snapshot.protectedSource && !expectedRevision) {
    return toolErr({ error: "[OD_PROTECTED] 请先调用 od_read，并提供当前 expectedRevision。", docRevision });
  }
  const batchRes = applyAtomicBatchXmlEdits({
    snapshot,
    rawEdits: edits,
    sectionId: sectionId?.trim(),
    expectedRevision: expectedRevision?.trim(),
    activeStyle,
    existingIds,
  });

  if (!batchRes.ok) {
    return toolErr(batchRes);
  }

  // A document's metadata title can differ from the visible title block.
  const previousTitle = snapshot.blocks.find((b) => b.type === "title")?.text;
  const nextTitle = batchRes.proposedBlocks.find((b) => b.type === "title")?.text;
  const newTitle = nextTitle?.trim() && nextTitle !== previousTitle ? nextTitle : undefined;
  const issue = store.applyAgentProposal(
    summary,
    batchRes.proposedBlocks,
    newTitle,
    batchRes.fieldsChanged ? batchRes.proposedFields : undefined
  );
  if (issue) {
    return toolErr({ ok: false, error: issue, docRevision });
  }

  return toolOk({
    ok: true,
    appliedEdits: batchRes.appliedEdits,
    blockCount: batchRes.proposedBlocks.length,
    docRevision: batchRes.docRevision,
    ...(batchRes.sectionRevision
      ? { sectionRevision: batchRes.sectionRevision }
      : {}),
    warnings: batchRes.warnings,
    ...(batchRes.headingNumberChanges > 0
      ? { headingNumberChanges: batchRes.headingNumberChanges }
      : {}),
    ...(batchRes.staleReferences.length > 0
      ? { staleReferences: batchRes.staleReferences }
      : {}),
    note: "已提交至画布可视化 Diff 审阅区（若原文档为空已自动生效）",
  });
}

export function executeOdWrite(
  args: Record<string, unknown>,
  store: AgentStoreState
): ToolExecutionOutcome {
  const ownershipErr = checkEditableDocumentOwnership();
  if (ownershipErr) {
    return toolErr({ error: ownershipErr });
  }
  const rawXml = String(args.xml ?? "").trim();
  if (!rawXml) {
    return toolErr({ error: "xml 内容不能为空" });
  }
  const snapshot = getCanonicalCurrentOdXml();
  const normCurrentXml = snapshot.xml
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const currentDocRevision = computeOdXmlRevision(normCurrentXml, snapshot.writingRevision);
  const activeStyle = store.getActiveStyle();
  const existingIds = collectBaselineBlockIds();
  const sectionId =
    typeof args.sectionId === "string" && args.sectionId.trim()
      ? args.sectionId.trim()
      : undefined;
  const expectedRevision =
    typeof args.expectedRevision === "string" && args.expectedRevision.trim()
      ? args.expectedRevision.trim()
      : undefined;

  if (snapshot.protectedSource && !expectedRevision) {
    return toolErr({ error: "[OD_PROTECTED] 请先调用 od_read，并提供当前 expectedRevision。", docRevision: currentDocRevision });
  }
  let proposedBlocks: DocBlock[];
  let warnings: unknown[];
  let effectiveFields = normalizeDocumentFields(snapshot.fields);
  let proposedFields: Record<string, string> | undefined;

  if (sectionId) {
    const slice = snapshot.corruptError
      ? readOdXmlSlice(normCurrentXml, { sectionId })
      : readOdXmlSliceFromAst(
          normCurrentXml,
          snapshot.blocks,
          snapshot.lineMap,
          { sectionId, writingRevision: snapshot.writingRevision },
          activeStyle.numbering
        );
    if (slice.error) {
      return toolErr({
        ok: false,
        error: slice.error,
        docRevision: slice.docRevision,
      });
    }
    if (expectedRevision && expectedRevision !== slice.revision) {
      return toolErr({
        ok: false,
        conflict: true,
        docRevision: currentDocRevision,
        sectionRevision: slice.revision,
        error: `章节 "${sectionId}" 内容已变更（节级乐观锁拒绝）：期望版本 ${expectedRevision}，当前节版本 ${slice.revision}，请重新读取该节后再编辑`,
      });
    }

    let replacementBody = unwrapOdDocBodyIfPresent(rawXml);
    const extraWarnings: { kind: string; blockId?: string; message: string }[] = [];

    // Preserve section heading if target section begins with a heading block
    // and the incoming replacement does not begin with a same-level heading.
    const targetHeadingBlock =
      sectionId !== "__preamble__"
        ? snapshot.blocks.find((b) => b.id === sectionId && b.type === "heading")
        : undefined;
    if (targetHeadingBlock && targetHeadingBlock.type === "heading") {
      const origHeadingMatch = slice.content.match(
        /^[ \t]*<h([1-4])\b[^>]*>[\s\S]*?<\/h\1>/i
      );
      if (origHeadingMatch) {
        const probeXml = `<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n${replacementBody}\n</od-doc>\n`;
        const probeParsed = odXmlToBlocks(probeXml, {
          numbering: activeStyle.numbering,
          profile: activeStyle,
          allowGenericSafe: true,
          existingIds,
        });
        if (!probeParsed.error) {
          const firstBlock = probeParsed.blocks[0];
          const keepsSameLevelHeading =
            firstBlock?.type === "heading" &&
            firstBlock.level === targetHeadingBlock.level;
          if (!keepsSameLevelHeading) {
            replacementBody = `${origHeadingMatch[0]}\n${replacementBody}`;
            extraWarnings.push({
              kind: "preserved-section-heading",
              blockId: sectionId,
              message: `od_write 重写章节 "${sectionId}" 时首块未包含同级标题（<h${targetHeadingBlock.level}>），已自动保留原标题行以防误删`,
            });
          }
        }
      }
    }

    const lines = normCurrentXml.split("\n");
    const beforeLines = lines.slice(0, slice.startLine - 1);
    const afterLines = lines.slice(slice.endLine);
    const candidateXml = [...beforeLines, replacementBody, ...afterLines].join("\n");

    const parsed = odXmlToBlocks(candidateXml, {
      protectedSource: snapshot.protectedSource,
      numbering: activeStyle.numbering,
      profile: activeStyle,
      allowGenericSafe: true,
      existingIds,
    });
    if (parsed.error) {
      return toolErr({
        ok: false,
        error: parsed.error,
        ...(parsed.errorLine !== undefined ? { errorLine: parsed.errorLine } : {}),
        docRevision: currentDocRevision,
        sectionRevision: slice.revision,
        warnings: [...extraWarnings, ...parsed.warnings],
      });
    }

    if (snapshot.protectedSource && !areDocumentFieldsEqual(snapshot.fields, parsed.fields)) {
      return toolErr({ error: "[OD_PROTECTED] 章节修改不能更改字段绑定或字段值。", docRevision: currentDocRevision });
    }
    const normalized = normalizeBlocksAgainstProfile(parsed.blocks, activeStyle, {
      writingPolicy: snapshot.protectedSource?.policy,
      migrateLegacyNum: true,
    });
    const nextBlocks = [...normalized.blocks];
    if (targetHeadingBlock && targetHeadingBlock.type === "heading") {
      const targetIdx = snapshot.blocks.findIndex((b) => b.id === sectionId);
      const canInheritSectionId =
        targetIdx >= 0 &&
        targetIdx < nextBlocks.length &&
        nextBlocks[targetIdx]?.type === "heading" &&
        nextBlocks[targetIdx].level === targetHeadingBlock.level &&
        nextBlocks
          .slice(0, targetIdx)
          .every((b, idx) => b.type === snapshot.blocks[idx]?.type) &&
        !nextBlocks.some((b, idx) => idx !== targetIdx && b.id === sectionId);
      if (canInheritSectionId) {
        nextBlocks[targetIdx] = { ...nextBlocks[targetIdx], id: sectionId };
      }
    }
    proposedBlocks = snapshot.protectedSource ? nextBlocks : reconcileBlockIds(snapshot.blocks, nextBlocks);
    warnings = [...extraWarnings, ...parsed.warnings];
  } else {
    if (expectedRevision && expectedRevision !== currentDocRevision) {
      return toolErr({
        ok: false,
        conflict: true,
        docRevision: currentDocRevision,
        error: `文档版本已变更（乐观锁拒绝）：期望版本 ${expectedRevision}，当前版本 ${currentDocRevision}，请重新读取后再写入`,
      });
    }

    const candidateXml = /<od-doc\b/i.test(rawXml)
      ? rawXml
      : `<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n${rawXml}\n</od-doc>\n`;
    const parsed = odXmlToBlocks(candidateXml, {
      protectedSource: snapshot.protectedSource,
      numbering: activeStyle.numbering,
      profile: activeStyle,
      allowGenericSafe: true,
      existingIds,
    });
    if (parsed.error) {
      return toolErr({
        ok: false,
        error: parsed.error,
        ...(parsed.errorLine !== undefined ? { errorLine: parsed.errorLine } : {}),
        docRevision: currentDocRevision,
        warnings: parsed.warnings,
      });
    }
    const normalized = normalizeBlocksAgainstProfile(parsed.blocks, activeStyle, {
      writingPolicy: snapshot.protectedSource?.policy,
      migrateLegacyNum: true,
    });
    proposedBlocks = snapshot.protectedSource ? normalized.blocks : reconcileBlockIds(snapshot.blocks, normalized.blocks);
    warnings = parsed.warnings;
    if (parsed.hasFieldsElement) {
      const nextFields = normalizeDocumentFields(parsed.fields);
      effectiveFields = nextFields;
      if (!areDocumentFieldsEqual(snapshot.fields, nextFields)) {
        proposedFields = nextFields ?? {};
      }
    }
  }

  const { headingNumberChanges, staleReferences } = buildChangedReferenceSummary(
    snapshot.blocks,
    proposedBlocks,
    activeStyle.numbering
  );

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

  const titleBlock = proposedBlocks.find((b) => b.type === "title");
  const newTitle =
    titleBlock && titleBlock.type === "title" && titleBlock.text.trim()
      ? titleBlock.text
      : undefined;
  const summary = String(
    args.summary ?? (sectionId ? `整章重写 ${sectionId}` : "起草/重写整篇文档")
  );
  const issue = store.applyAgentProposal(summary, proposedBlocks, newTitle, proposedFields);
  if (issue) {
    return toolErr({ ok: false, error: issue, docRevision: currentDocRevision });
  }

  return toolOk({
    ok: true,
    blockCount: proposedBlocks.length,
    docRevision: finalDocRevision,
    ...(finalSectionRevision ? { sectionRevision: finalSectionRevision } : {}),
    warnings,
    ...(headingNumberChanges > 0 ? { headingNumberChanges } : {}),
    ...(staleReferences.length > 0 ? { staleReferences } : {}),
    note: "已提交至画布可视化 Diff 审阅区（若原文档为空已自动生效）",
  });
}
