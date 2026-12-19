import { labelsAfterEdit, reservedFieldKeys } from "./studioRangeFields";
import type { DocxBodyChild } from "../../types/studioCompare";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  inspectFixedZoneTextView,
} from "../../lib/tauri";
import type { StudioZoneSelection } from "../../types/studioCompare";
import type {
  StudioFieldPlan,
  FixedZoneTextView,
  FixedZoneTextViewRequest,
  HfKind,
  HfSectionScope,
} from "../../types/style";
import type { useStudioFieldSessions } from "./useStudioFieldSessions";
import { EMPTY_FIELD_PLAN } from "./useStudioFieldSessions";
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
  charStart?: number;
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
  sessions: ReturnType<typeof useStudioFieldSessions>;
  sessionId?: string;
  sourceFilePath?: string | null;
  zoneSelection?: StudioZoneSelection;
  templateId?: string;
  expectedRevision?: string;
  sourceOdPath?: string | null;
}

export function useStudioFixedZoneFields({
  active, sessions, sessionId, sourceFilePath, zoneSelection, templateId, expectedRevision, sourceOdPath,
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

  const expectedFieldRevision = sessions.revision(sessionId);
  const marks = sessions.marks?.sessionId === sessionId ? sessions.marks : undefined;
  const fieldPlan = useMemo<StudioFieldPlan>(() =>
    marks ? { ops: marks.ops, labels: marks.labels, reservedKeys: reservedFieldKeys(marks) } : EMPTY_FIELD_PLAN, [marks]);
  const targetDescriptor = useMemo(() => {
    if (sourceFilePath && !zoneSelection) return { mode: "none", inspectReq: null };
    if (sessionId) {
      return {
        mode: "session",
        inspectReq: { sessionId, expectedFieldRevision, ...(zoneSelection ? { zoneSelection } : {}) },
      };
    }
    if (sourceFilePath || sessions.library.waiting) return { mode: "none", inspectReq: null };
    if (sourceOdPath) return { mode: "od_readonly", inspectReq: { sourceOdPath } };
    if (templateId) return { mode: "library", inspectReq: { templateId, expectedRevision } };
    return { mode: "none", inspectReq: null };
  }, [sessionId, expectedFieldRevision, sourceFilePath, zoneSelection, sessions.library.waiting,
      templateId, expectedRevision, sourceOdPath]);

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

  const lastViewTarget = useRef<string | undefined>(undefined);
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
      if (sessionId && (next.sessionId !== sessionId || next.fieldRevision !== expectedFieldRevision)) {
        throw Error("填写项版本已变化，请刷新后重新选择。");
      }
      lastViewTarget.current = targetResetKey;
      setView(next);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [targetDescriptor.inspectReq, sessionId, expectedFieldRevision, targetResetKey]);

  useEffect(() => {
    if (!active || (sessionId && view?.sessionId === sessionId &&
        view.fieldRevision === expectedFieldRevision && prevTargetResetKeyRef.current === targetResetKey &&
        lastViewTarget.current === targetResetKey)) return;
    void reloadView();
  // A read-only view has no revision to observe. Do not refetch on setView.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, reloadView, sessionId, expectedFieldRevision, targetResetKey]);

  const inFlight = useRef(false);
  async function applyFieldPlan(plan: StudioFieldPlan): Promise<boolean> {
    if (inFlight.current) return false;
    if (!sessionId || !view?.canEdit || view.sessionId !== sessionId ||
        view.fieldRevision !== expectedFieldRevision || prevTargetResetKeyRef.current !== targetResetKey) {
      setErrorMsg(view?.readOnlyReason ?? "当前填写项为只读或版本已变化，请重新选择。");
      return false;
    }
    for (const item of [...plan.ops, ...plan.labels]) {
      const keyErr = validateAsciiFieldKey(item.fieldKey);
      if (keyErr) {
        setErrorMsg(keyErr);
        return false;
      }
    }
    inFlight.current = true;
    const target = prevTargetResetKeyRef.current;
    setApplying(true);
    setErrorMsg(null);
    setAltUnpairedMsg(null);
    setStatusMsg(null);
    try {
      const next = await sessions.apply(sessionId, zoneSelection, plan);
      if (target !== prevTargetResetKeyRef.current) return false;
      reqSeqRef.current++;
      setLoading(false);
      lastViewTarget.current = targetResetKey;
      setView(next);
      const inactiveLabels = labelsAfterEdit(marks, plan);
      sessions.setMarks(plan.ops.length || plan.labels.length || marks?.suspended?.length ||
        inactiveLabels?.length || marks?.library || marks?.inactiveWord
        ? { ...marks, ...plan, sessionId, zone: zoneSelection, inactiveLabels } : undefined);
      setStatusMsg("填写项已更新到草稿，保存后生效。");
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
      inFlight.current = false;
      setApplying(false);
    }
  }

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
    reloadView,
    applyFieldPlan, fieldPlan,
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
