import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyFixedZoneFieldRewrites,
  inspectFixedZoneTextView,
} from "../../lib/tauri";
import type { StudioZoneSelection } from "../../types/studioCompare";
import type {
  ApplyFixedZoneFieldRewritesRequest,
  FixedZoneFieldRewriteOp,
  FixedZoneTextView,
  FixedZoneTextViewRequest,
  HfKind,
} from "../../types/style";
import type { TemplateStudioMode } from "../../store/types";
import {
  buildGlobalFieldsInventory,
  paraKeyOf,
  resolvePaneATargetAnchor,
} from "./fixedZoneSelectorModel";
import type { PdfTargetAnchorMeta } from "../pdf/PdfJsSurface";
import type { StudioHeaderFooterSectionSummary } from "./studioTrackModel";
import { clipToActiveSegment } from "./studioTrackModel";
import type { ZoningSegment } from "./studioZoningModel";
import type { StudioActiveSegment } from "../../lib/pdf/dualCompareSync";

export interface TargetHighlightState {
  part?: string;
  paraIndex?: number;
  tableId?: string;
  fieldKey?: string;
  nonce: number;
}

export interface HfScopeFilterState {
  sectionIndex?: number;
  part?: string;
  zone?: "header" | "footer";
  kind?: HfKind;
}

export const ASCII_FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]*$/;

export function validateAsciiFieldKey(raw: string): string | null {
  const key = raw.trim();
  if (!key) return "请输入字段键名";
  if (key === "body") return "保留字段键 `body` 不可作为模板变量";
  if (!ASCII_FIELD_KEY_RE.test(key)) {
    return "字段键仅支持 [A-Za-z][A-Za-z0-9_.-]*（需以英文字母开头）";
  }
  return null;
}

export interface UseStudioFixedZoneFieldsParams {
  active: boolean;
  studioMode: TemplateStudioMode;
  sessionId?: string;
  sourceFilePath?: string | null;
  zoneSelection?: StudioZoneSelection;
  templateId?: string;
  templateName?: string;
  expectedRevision?: string;
  sourceOdPath?: string | null;
  hasLibraryOwnership: boolean;
  isBuiltin: boolean;
  onSessionShellRewritten?: () => void;
  onLibraryEntryUpdated?: () => Promise<void>;
}

export function useStudioFixedZoneFields({
  active,
  studioMode,
  sessionId,
  sourceFilePath,
  zoneSelection,
  templateId,
  templateName,
  expectedRevision,
  sourceOdPath,
  hasLibraryOwnership,
  isBuiltin,
  onSessionShellRewritten,
  onLibraryEntryUpdated,
}: UseStudioFixedZoneFieldsParams) {
  const [view, setView] = useState<FixedZoneTextView | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [altUnpairedMsg, setAltUnpairedMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [checkedCandidateIds, setCheckedCandidateIds] = useState<Set<string>>(
    () => new Set()
  );
  const [candidateKeys, setCandidateKeys] = useState<Record<string, string>>(
    () => ({})
  );
  const [dismissedCandidateIds, setDismissedCandidateIds] = useState<
    Set<string>
  >(() => new Set());
  const [confirmedFixedParaKeys, setConfirmedFixedParaKeys] = useState<
    Set<string>
  >(() => new Set());
  const [activeTargetHighlight, setActiveTargetHighlight] =
    useState<TargetHighlightState | null>(null);
  const [activeHfScopeFilter, setActiveHfScopeFilter] =
    useState<HfScopeFilterState | null>(null);
  const [globalInventoryOpen, setGlobalInventoryOpen] = useState(false);

  const reqSeqRef = useRef(0);
  const highlightNonceRef = useRef(0);

  const targetDescriptor = useMemo(() => {
    const trimmedSession = sessionId?.trim() || undefined;
    const trimmedSource = sourceFilePath?.trim() || undefined;
    const trimmedTpl = templateId?.trim() || undefined;
    const trimmedOd = sourceOdPath?.trim() || undefined;

    if (studioMode === "create_from_word" || Boolean(trimmedSession)) {
      if (trimmedSession) {
        return {
          mode: "session" as const,
          hasLibraryNotice: false,
          inspectReq: {
            sessionId: trimmedSession,
            ...(trimmedSource ? { sourceFilePath: trimmedSource } : {}),
            ...(zoneSelection ? { zoneSelection } : {}),
          } satisfies FixedZoneTextViewRequest,
        };
      }
      if (trimmedSource) {
        return {
          mode: "source_wait" as const,
          hasLibraryNotice: false,
          inspectReq: {
            sourceFilePath: trimmedSource,
            ...(zoneSelection ? { zoneSelection } : {}),
          } satisfies FixedZoneTextViewRequest,
        };
      }
      return {
        mode: "none" as const,
        hasLibraryNotice: false,
        inspectReq: null,
      };
    }

    if (
      (studioMode === "edit_library" ||
        (studioMode === "tune_active_doc" && hasLibraryOwnership)) &&
      trimmedTpl &&
      !isBuiltin
    ) {
      return {
        mode: "library" as const,
        hasLibraryNotice: studioMode === "tune_active_doc",
        inspectReq: {
          templateId: trimmedTpl,
          ...(expectedRevision ? { expectedRevision } : {}),
        } satisfies FixedZoneTextViewRequest,
      };
    }

    if (trimmedOd || trimmedTpl) {
      return {
        mode: "od_readonly" as const,
        hasLibraryNotice: false,
        inspectReq: {
          ...(trimmedTpl ? { templateId: trimmedTpl } : {}),
          ...(trimmedOd ? { sourceOdPath: trimmedOd } : {}),
        } satisfies FixedZoneTextViewRequest,
      };
    }

    return {
      mode: "none" as const,
      hasLibraryNotice: false,
      inspectReq: null,
    };
  }, [
    studioMode,
    sessionId,
    sourceFilePath,
    zoneSelection,
    templateId,
    expectedRevision,
    sourceOdPath,
    hasLibraryOwnership,
    isBuiltin,
  ]);

  const seedFromView = useCallback((nextView: FixedZoneTextView) => {
    setView(nextView);
    // Candidates MUST always default unchecked (`defaultSelected: false`).
    setCheckedCandidateIds(new Set());
    const nextKeys: Record<string, string> = {};
    const validCandIds = new Set<string>();
    for (const cand of nextView.candidates) {
      nextKeys[cand.candidateId] = cand.suggestedKey;
      validCandIds.add(cand.candidateId);
    }
    setCandidateKeys(nextKeys);
    setDismissedCandidateIds((prev) => {
      if (prev.size === 0) return prev;
      const retained = new Set<string>();
      for (const id of prev) {
        if (validCandIds.has(id)) retained.add(id);
      }
      return retained;
    });
  }, []);

  const targetResetKey = useMemo(() => {
    const req: FixedZoneTextViewRequest | null = targetDescriptor.inspectReq;
    if (!req) return targetDescriptor.mode;
    return JSON.stringify({
      mode: targetDescriptor.mode,
      sessionId: req.sessionId ?? null,
      sourceFilePath: req.sourceFilePath ?? null,
      templateId: req.templateId ?? null,
      sourceOdPath: req.sourceOdPath ?? null,
      zoneSelection: req.zoneSelection ?? null,
    });
  }, [targetDescriptor.mode, targetDescriptor.inspectReq]);

  const prevTargetResetKeyRef = useRef(targetResetKey);
  useEffect(() => {
    if (prevTargetResetKeyRef.current === targetResetKey) return;
    prevTargetResetKeyRef.current = targetResetKey;
    reqSeqRef.current += 1;
    setLoading(false);
    setView(null);
    setErrorMsg(null);
    setAltUnpairedMsg(null);
    setStatusMsg(null);
    setCheckedCandidateIds(new Set());
    setCandidateKeys({});
    setDismissedCandidateIds(new Set());
    setConfirmedFixedParaKeys(new Set());
    setActiveTargetHighlight(null);
    setActiveHfScopeFilter(null);
    setGlobalInventoryOpen(false);
  }, [targetResetKey]);

  const reloadView = useCallback(async () => {
    if (!targetDescriptor.inspectReq) {
      reqSeqRef.current += 1;
      setLoading(false);
      setView(null);
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setErrorMsg(null);
    try {
      const next = await inspectFixedZoneTextView(targetDescriptor.inspectReq);
      if (seq !== reqSeqRef.current) return;
      seedFromView(next);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [targetDescriptor.inspectReq, seedFromView]);

  const inspectKey = useMemo(
    () =>
      targetDescriptor.inspectReq
        ? JSON.stringify(targetDescriptor.inspectReq)
        : "",
    [targetDescriptor.inspectReq]
  );

  useEffect(() => {
    if (!active) return;
    void reloadView();
  }, [active, inspectKey, reloadView]);

  const toggleCandidate = useCallback((candidateId: string) => {
    setCheckedCandidateIds((prev) => {
      const next = new Set(prev);
      if (next.has(candidateId)) next.delete(candidateId);
      else next.add(candidateId);
      return next;
    });
  }, []);

  const setCandidateKey = useCallback((candidateId: string, nextKey: string) => {
    setCandidateKeys((prev) => ({ ...prev, [candidateId]: nextKey }));
  }, []);

  const submitRewriteOps = useCallback(
    async (ops: FixedZoneFieldRewriteOp[]): Promise<boolean> => {
      if (ops.length === 0) return false;
      for (const op of ops) {
        const keyErr = validateAsciiFieldKey(op.fieldKey);
        if (keyErr) {
          setErrorMsg(keyErr);
          return false;
        }
      }

      const trimmedSession = sessionId?.trim() || undefined;
      const trimmedTpl = templateId?.trim() || undefined;
      const trimmedSource = sourceFilePath?.trim() || undefined;

      let req: ApplyFixedZoneFieldRewritesRequest;
      if (targetDescriptor.mode === "session" && trimmedSession) {
        req = {
          sessionId: trimmedSession,
          ...(trimmedSource ? { sourceFilePath: trimmedSource } : {}),
          ...(zoneSelection ? { zoneSelection } : {}),
          ops,
        };
      } else if (targetDescriptor.mode === "library" && trimmedTpl) {
        const activeRev = view?.templateRevision ?? expectedRevision;
        if (!activeRev) {
          setErrorMsg("缺少模板乐观锁版本，请刷新固定区视图后再试");
          return false;
        }
        req = {
          templateId: trimmedTpl,
          expectedRevision: activeRev,
          ops,
        };
      } else {
        setErrorMsg(
          view?.readOnlyReason ??
            "当前视图为只读，无法直接写入固定区；请编辑模板库母版或使用「在 Word 中微调固定区」"
        );
        return false;
      }

      setApplying(true);
      setErrorMsg(null);
      setAltUnpairedMsg(null);
      setStatusMsg(null);
      try {
        const report = await applyFixedZoneFieldRewrites(req);
        seedFromView(report.view);
        setStatusMsg(`已将 ${report.rewrittenCount} 处固定区空白改写为字段占位符`);
        if (report.targetKind === "studio_session") {
          onSessionShellRewritten?.();
        } else if (report.targetKind === "library_template") {
          await onLibraryEntryUpdated?.();
        }
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("[ALT_CONTENT_UNPAIRED]")) {
          setAltUnpairedMsg(msg.replace("[ALT_CONTENT_UNPAIRED]", "").trim());
        } else if (msg.includes("[HEADER_FOOTER_LOCKED]")) {
          setErrorMsg(msg.replace("[HEADER_FOOTER_LOCKED]", "").trim());
        } else {
          setErrorMsg(msg);
        }
        return false;
      } finally {
        setApplying(false);
      }
    },
    [
      sessionId,
      templateId,
      sourceFilePath,
      zoneSelection,
      targetDescriptor.mode,
      view?.templateRevision,
      view?.readOnlyReason,
      expectedRevision,
      seedFromView,
      onSessionShellRewritten,
      onLibraryEntryUpdated,
    ]
  );

  const activeCandidates = useMemo(
    () =>
      (view?.candidates ?? []).filter(
        (c) => !dismissedCandidateIds.has(c.candidateId)
      ),
    [view, dismissedCandidateIds]
  );

  const globalFields = useMemo(
    () => buildGlobalFieldsInventory(view),
    [view]
  );

  const dismissCandidate = useCallback((candidateId: string) => {
    setDismissedCandidateIds((prev) => {
      const next = new Set(prev);
      next.add(candidateId);
      return next;
    });
    setCheckedCandidateIds((prev) => {
      if (!prev.has(candidateId)) return prev;
      const next = new Set(prev);
      next.delete(candidateId);
      return next;
    });
  }, []);

  const confirmParagraphFixed = useCallback(
    (part: string, paraIndex: number) => {
      const matchingIds = (view?.candidates ?? [])
        .filter((c) => c.part === part && c.paraIndex === paraIndex)
        .map((c) => c.candidateId);
      if (matchingIds.length > 0) {
        setDismissedCandidateIds((prev) => {
          const next = new Set(prev);
          for (const id of matchingIds) next.add(id);
          return next;
        });
        setCheckedCandidateIds((prev) => {
          const next = new Set(prev);
          for (const id of matchingIds) next.delete(id);
          return next;
        });
      }
      setConfirmedFixedParaKeys((prev) => {
        const next = new Set(prev);
        next.add(paraKeyOf(part, paraIndex));
        return next;
      });
    },
    [view]
  );

  const applySingleCandidate = useCallback(
    async (candidateId: string, overrideKey?: string) => {
      if (!view) return false;
      const cand = view.candidates.find((c) => c.candidateId === candidateId);
      if (!cand || !cand.canAutoRewrite) return false;
      const keyToUse = (
        overrideKey ??
        candidateKeys[cand.candidateId] ??
        cand.suggestedKey
      ).trim();
      return submitRewriteOps([
        {
          part: cand.part,
          paraIndex: cand.paraIndex,
          charStart: cand.charStart,
          charEnd: cand.charEnd,
          occurrenceIndex: cand.occurrenceIndex,
          expectedSelectedText: cand.matchedText,
          fieldKey: keyToUse,
        },
      ]);
    },
    [view, candidateKeys, submitRewriteOps]
  );

  const focusTargetParagraph = useCallback(
    (target: Omit<TargetHighlightState, "nonce">) => {
      const nextNonce = ++highlightNonceRef.current;
      setGlobalInventoryOpen(false);
      setActiveTargetHighlight({ ...target, nonce: nextNonce });
    },
    []
  );

  const focusHfScope = useCallback((scope: HfScopeFilterState | null) => {
    setGlobalInventoryOpen(false);
    setActiveHfScopeFilter(scope);
    setActiveTargetHighlight(null);
  }, []);

  const handlePaneATargetClick = useCallback(
    (
      anchorId: string,
      meta: PdfTargetAnchorMeta,
      ctx: {
        segments: readonly ZoningSegment[];
        selectSegment: (seg: StudioActiveSegment) => void;
        onFocusHeaderSection: (sec: StudioHeaderFooterSectionSummary | null) => void;
      }
    ) => {
      const res = resolvePaneATargetAnchor(anchorId, meta, view);
      if (res.kind === "hf") {
        focusHfScope({
          sectionIndex: res.sectionIndex,
          part: res.scope?.part,
          zone: res.zone,
          kind: res.scope?.headerFooterKind,
        });
        ctx.onFocusHeaderSection({
          sectionIndex: res.sectionIndex,
          label: `第 ${res.sectionIndex} 节`,
          statusLabel:
            res.scope?.scopeLabel ??
            `第 ${res.sectionIndex} 节 ${res.zone === "footer" ? "页脚" : "页眉"}`,
          hasHeader: res.zone === "header",
          hasFooter: res.zone === "footer",
          markedCount: 0,
          pendingCount: 0,
          locked: res.scope?.locked ?? false,
          anchorBlockId: res.scope?.anchorBlockId,
          hfScopes: res.scope ? [res.scope] : undefined,
        });
        return;
      }
      if (res.kind === "table_fallback") {
        ctx.onFocusHeaderSection(null);
        focusHfScope(null);
        focusTargetParagraph({ part: res.part, tableId: res.tableId });
        return;
      }
      if (res.kind === "paragraph") {
        ctx.onFocusHeaderSection(null);
        focusHfScope(null);
        focusTargetParagraph({
          part: res.para.part,
          paraIndex: res.para.paraIndex,
        });
        return;
      }
      const seg = ctx.segments.find((s) => s.anchorBlockId === res.anchorId);
      if (seg) {
        ctx.onFocusHeaderSection(null);
        focusHfScope(null);
        ctx.selectSegment(
          clipToActiveSegment({
            id: seg.id,
            title: seg.title,
            previewText: seg.previewText,
            kind: seg.kind,
            zoneState: seg.zoneState,
            sectionIndex: seg.sectionIndex,
            startPage: 1,
            endPage: 1,
            pageSpan: 1,
            heightPx: 60,
            range: seg.range,
            anchorBlockId: seg.anchorBlockId,
            markedCount: 0,
            pendingCount: 0,
            subHeadings: [],
          })
        );
      }
    },
    [view, focusHfScope, focusTargetParagraph]
  );

  const applyCheckedCandidates = useCallback(async () => {
    if (!view) return false;
    const ops: FixedZoneFieldRewriteOp[] = [];
    for (const cand of activeCandidates) {
      if (!checkedCandidateIds.has(cand.candidateId)) continue;
      if (!cand.canAutoRewrite) continue;
      const chosenKey = (candidateKeys[cand.candidateId] ?? cand.suggestedKey).trim();
      ops.push({
        part: cand.part,
        paraIndex: cand.paraIndex,
        charStart: cand.charStart,
        charEnd: cand.charEnd,
        occurrenceIndex: cand.occurrenceIndex,
        expectedSelectedText: cand.matchedText,
        fieldKey: chosenKey,
      });
    }
    if (ops.length === 0) {
      setErrorMsg("请先勾选至少一条可自动改写的候选空白");
      return false;
    }
    return submitRewriteOps(ops);
  }, [view, activeCandidates, checkedCandidateIds, candidateKeys, submitRewriteOps]);

  return {
    view,
    loading,
    applying,
    errorMsg,
    altUnpairedMsg,
    statusMsg,
    checkedCandidateIds,
    candidateKeys,
    activeCandidates,
    dismissedCandidateIds,
    confirmedFixedParaKeys,
    globalFields,
    markedCount: view?.fields.length ?? 0,
    pendingCount: activeCandidates.length,
    activeTargetHighlight,
    activeHfScopeFilter,
    globalInventoryOpen,
    setGlobalInventoryOpen,
    targetMode: targetDescriptor.mode,
    showOwnedLibraryHint: targetDescriptor.hasLibraryNotice,
    ownedLibraryTemplateName: templateName,
    reloadView,
    toggleCandidate,
    setCandidateKey,
    dismissCandidate,
    confirmParagraphFixed,
    applySingleCandidate,
    applyCheckedCandidates,
    applyManualSelection: submitRewriteOps,
    focusTargetParagraph,
    focusHfScope,
    handlePaneATargetClick,
    clearTargetHighlight: () => setActiveTargetHighlight(null),
    clearMessages: () => {
      setErrorMsg(null);
      setAltUnpairedMsg(null);
      setStatusMsg(null);
    },
  };
}
