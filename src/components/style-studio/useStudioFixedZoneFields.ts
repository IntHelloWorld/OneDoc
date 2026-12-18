import type { DocxBodyChild } from "../../types/studioCompare";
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
  HfSectionScope,
} from "../../types/style";
import type { TemplateStudioMode } from "../../store/types";
import {
  buildGlobalFieldsInventory,
  resolvePaneATargetAnchor,
} from "./fixedZoneSelectorModel";
import type { PdfTargetAnchorMeta } from "../pdf/PdfJsSurface";
import type { StudioHeaderFooterSectionSummary } from "./studioTrackModel";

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
  onSessionShellRewritten?: (ops: FixedZoneFieldRewriteOp[]) => void;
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

    if ((trimmedSource || trimmedSession) && !zoneSelection) {
      return { mode: "none" as const, hasLibraryNotice: false, inspectReq: null };
    }
    if (studioMode === "create_from_word" || trimmedSource || trimmedSession) {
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
      setView(next);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [targetDescriptor.inspectReq, setView]);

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

      const target = prevTargetResetKeyRef.current;
      setApplying(true);
      setErrorMsg(null);
      setAltUnpairedMsg(null);
      setStatusMsg(null);
      try {
        const report = await applyFixedZoneFieldRewrites(req);
        if (target !== prevTargetResetKeyRef.current) return false;
        setView(report.view);
        setStatusMsg(`已将 ${report.rewrittenCount} 处固定区空白改写为字段占位符`);
        if (report.targetKind === "studio_session") {
          onSessionShellRewritten?.(ops);
        } else if (report.targetKind === "library_template") {
          await onLibraryEntryUpdated?.();
        }
        return true;
      } catch (err) {
        if (target !== prevTargetResetKeyRef.current) return false;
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
      setView,
      onSessionShellRewritten,
      onLibraryEntryUpdated,
    ]
  );


  const globalFields = useMemo(
    () => buildGlobalFieldsInventory(view),
    [view]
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
      children: readonly DocxBodyChild[],
      onFocusHeaderSection: (sec: StudioHeaderFooterSectionSummary | null) => void,
      sourceScopes?: HfSectionScope[],
    ) => {
      const res = resolvePaneATargetAnchor(anchorId, meta, view, children);
      setStatusMsg(null);
      if (meta.zoneHint && sourceScopes) {
        // Source numbering can differ from the sanitized fixed-zone view.
        const anchors = children.filter(child => child.anchorBlockId === (meta.nearestBlockId ?? anchorId));
        if (anchors.length === 1) {
          const sectionIndex = anchors[0].sectionIndex;
          const scopes = sourceScopes.filter(s => s.sectionIndex === sectionIndex && s.zone === meta.zoneHint);
          const single = scopes.length === 1 ? scopes[0] : undefined;
          const part = single && view?.hfScopes?.find(s => s.part === single.part &&
            s.headerFooterKind === single.headerFooterKind && s.zone === single.zone);
          focusHfScope(part ? {
            sectionIndex: part.sectionIndex, part: part.part, zone: meta.zoneHint, kind: part.headerFooterKind,
          } : null);
          onFocusHeaderSection({
            sectionIndex, label: "第 " + sectionIndex + " 节", sourceZoneHint: meta.zoneHint,
            statusLabel: single?.scopeLabel ?? (scopes.length ? "选择原文类型" : "无可用原文"),
            hasHeader: meta.zoneHint === "header", hasFooter: meta.zoneHint === "footer",
            markedCount: 0, locked: scopes.some(scope => scope.locked), hfScopes: scopes,
          });
          return;
        }
      }
      if (res.kind === "choose_scope") {
        focusHfScope(null);
        onFocusHeaderSection(null);
        setStatusMsg("请在文档结构中选择对应节，再确认首页、奇偶页或常规页的页眉页脚。");
        return;
      }
      if (res.kind === "hf") {
        focusHfScope({
          sectionIndex: res.sectionIndex,
          part: res.scope.part,
          zone: res.zone,
          kind: res.scope.headerFooterKind,
        });
        onFocusHeaderSection({
          sectionIndex: res.sectionIndex,
          label: `第 ${res.sectionIndex} 节`,
          statusLabel: res.scope.scopeLabel,
          hasHeader: res.zone === "header",
          hasFooter: res.zone === "footer",
          markedCount: 0,
          locked: res.scope.locked,
          anchorBlockId: res.scope.anchorBlockId,
          hfScopes: [res.scope],
        });
        return;
      }
      if (res.kind === "table_fallback") {
        onFocusHeaderSection(null);
        focusHfScope(null);
        focusTargetParagraph({ part: res.part, tableId: res.tableId });
        return;
      }
      if (res.kind === "paragraph") {
        onFocusHeaderSection(null);
        focusHfScope(null);
        focusTargetParagraph({
          part: res.para.part,
          paraIndex: res.para.paraIndex,
        });
        return;
      }
      // The viewer already focused the exact tree child. Do not navigate B.
      onFocusHeaderSection(null);
      focusHfScope(null);
    },
    [view, focusHfScope, focusTargetParagraph]
  );

  return {
    view,
    loading,
    applying,
    errorMsg,
    altUnpairedMsg,
    statusMsg,
    globalFields,
    markedCount: view?.fields.length ?? 0,
    activeTargetHighlight,
    activeHfScopeFilter,
    globalInventoryOpen,
    setGlobalInventoryOpen,
    targetMode: targetDescriptor.mode,
    showOwnedLibraryHint: targetDescriptor.hasLibraryNotice,
    ownedLibraryTemplateName: templateName,
    reloadView,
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
