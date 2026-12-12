import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { cloneStyleProfile } from "../../presets/stylePresets";
import {
  CANONICAL_CLAIM_ROLES,
  applyStyleClaim,
  diffStyleToOverrides,
  validateStyleClaimSubmission,
  type CanonicalClaimRole,
} from "../../lib/style";
import type { StudioEntryIntent } from "../../store/types";
import type { StudioDraftSessionInfo } from "../../types/studioCompare";
import type {
  DotxRoleMap,
  DotxTemplateEntry,
  ExemplarStylePool,
  StyleClaimPlan,
  StyleClaimSubmission,
  StyleProfile,
} from "../../types/style";
import {
  buildSubmissionFromPool,
  computeClaimSummaryStats,
  computeManualOverridePointers,
  mergeSubmissionIntoPool,
  removeRolePointersFromManualSet,
  resolveDoubleNumberingState,
  restoreUnlinkedRolesFromBase,
} from "./studioClaimModel";
import { IDENTITY_OVERRIDE_POINTERS } from "./styleStudioHelpers";

export interface ClaimUndoSnapshot {
  draft: StyleProfile;
  roleMap: DotxRoleMap | undefined;
  submission: StyleClaimSubmission | null;
  confirmedRoles: string[];
  manualOverridePointers: string[];
  sourceLabel: string;
}

export interface UseStudioStyleClaimParams {
  draft: StyleProfile;
  draftRef: MutableRefObject<StyleProfile>;
  setDraft: Dispatch<SetStateAction<StyleProfile>>;
  baseTemplate: StyleProfile;
  draftRoleMap: DotxRoleMap | undefined;
  setDraftRoleMap: Dispatch<SetStateAction<DotxRoleMap | undefined>>;
  initialBase: StyleProfile;
  initialDraft: StyleProfile;
  matchedDraftNativeTemplate: DotxTemplateEntry | null;
  resolvedDoubleNumberingKeys: Record<string, "native" | "suppress">;
  resolveDoubleNumberingChoice: (
    templateId: string,
    mode: "native" | "suppress"
  ) => Promise<void>;
  entryIntent: StudioEntryIntent;
  attachAlignStatus?: "aligned" | "partial" | "divergent" | null;
  showToast?: (type: "success" | "info" | "error", text: string) => void;
}

export function useStudioStyleClaim({
  draft,
  draftRef,
  setDraft,
  baseTemplate,
  draftRoleMap,
  setDraftRoleMap,
  initialBase,
  initialDraft,
  matchedDraftNativeTemplate,
  resolvedDoubleNumberingKeys,
  resolveDoubleNumberingChoice,
  entryIntent,
  attachAlignStatus = null,
  showToast,
}: UseStudioStyleClaimParams) {
  const [exemplarSession, setExemplarSession] =
    useState<StudioDraftSessionInfo | null>(null);
  const [batchClaimModalOpen, setBatchClaimModalOpen] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [appliedSubmission, setAppliedSubmission] =
    useState<StyleClaimSubmission | null>(null);
  const [confirmedRoles, setConfirmedRoles] = useState<string[]>([]);
  const [manualOverridePointers, setManualOverridePointers] = useState<string[]>(
    () => computeManualOverridePointers(initialBase, initialDraft)
  );
  const [undoSnapshot, setUndoSnapshot] = useState<ClaimUndoSnapshot | null>(
    null
  );
  const [lastPlan, setLastPlan] = useState<StyleClaimPlan | null>(null);
  const [resolvedConflict, setResolvedConflict] = useState<{
    key: string;
    mode: "native" | "suppress";
    numberingEnabled: boolean;
  } | null>(null);

  const autoAppliedSessionIdRef = useRef<string | null>(null);
  const manualPointersRef = useRef(manualOverridePointers);
  manualPointersRef.current = manualOverridePointers;
  const draftRoleMapRef = useRef(draftRoleMap);
  draftRoleMapRef.current = draftRoleMap;
  const appliedSubmissionRef = useRef(appliedSubmission);
  appliedSubmissionRef.current = appliedSubmission;
  const confirmedRolesRef = useRef(confirmedRoles);
  confirmedRolesRef.current = confirmedRoles;
  const attachAlignStatusRef = useRef(attachAlignStatus);
  attachAlignStatusRef.current = attachAlignStatus;
  const entryIntentRef = useRef(entryIntent);
  entryIntentRef.current = entryIntent;

  const rawPool = exemplarSession?.exemplarStylePool;

  const recordManualDraftDiff = useCallback(
    (prev: StyleProfile, next: StyleProfile) => {
      const changed = Object.entries(diffStyleToOverrides(prev, next))
        .filter(([ptr, val]) => !IDENTITY_OVERRIDE_POINTERS.has(ptr) && val !== undefined)
        .map(([ptr]) => ptr);
      if (changed.length === 0) return;
      setManualOverridePointers((cur) => {
        const merged = new Set(cur);
        for (const ptr of changed) merged.add(ptr);
        return [...merged].sort();
      });
    },
    []
  );

  // Auto-apply exemplar style pool on import/session load with atomic pre-claim undo snapshot.
  useEffect(() => {
    if (!exemplarSession) {
      autoAppliedSessionIdRef.current = null;
      setAppliedSubmission(null);
      setConfirmedRoles([]);
      setLastPlan(null);
      setUndoSnapshot(null);
      return;
    }

    const pool = exemplarSession.exemplarStylePool;
    if (!pool || pool.cards.length === 0) {
      autoAppliedSessionIdRef.current = exemplarSession.sessionId;
      setAppliedSubmission(null);
      setConfirmedRoles([]);
      setLastPlan(null);
      setUndoSnapshot(null);
      return;
    }

    if (autoAppliedSessionIdRef.current === exemplarSession.sessionId) return;
    autoAppliedSessionIdRef.current = exemplarSession.sessionId;

    if (
      entryIntentRef.current === "attach_exemplar" &&
      attachAlignStatusRef.current === "divergent"
    ) {
      setAppliedSubmission(null);
      setConfirmedRoles([]);
      setLastPlan(null);
      setUndoSnapshot(null);
      setBannerDismissed(false);
      return;
    }

    const currentDraft = draftRef.current;
    const currentRoleMap = draftRoleMapRef.current;
    const currentManual = manualPointersRef.current;
    const initialSub = buildSubmissionFromPool(
      pool,
      "preserveManual",
      currentRoleMap
    );
    const hasAnyAssigned = initialSub.assignments.some(
      (a) => a.sourceStyleIds.length > 0
    );

    const snapshot: ClaimUndoSnapshot = {
      draft: cloneStyleProfile(currentDraft),
      roleMap: currentRoleMap ? structuredClone(currentRoleMap) : undefined,
      submission: appliedSubmissionRef.current
        ? structuredClone(appliedSubmissionRef.current)
        : null,
      confirmedRoles: [...confirmedRolesRef.current],
      manualOverridePointers: [...currentManual],
      sourceLabel: "导入自动识别",
    };

    try {
      const res = applyStyleClaim({
        currentDraft,
        pool,
        submission: initialSub,
        manualOverridePointers: currentManual,
        existingRoleMap: currentRoleMap,
      });
      draftRef.current = res.profile;
      setDraft(res.profile);
      setDraftRoleMap(res.roleMap);
      setAppliedSubmission(initialSub);
      setConfirmedRoles([]);
      setLastPlan(res.plan);
      setBannerDismissed(false);
      setUndoSnapshot(
        hasAnyAssigned || res.plan.willUpdateCount > 0 ? snapshot : null
      );
    } catch {
      setAppliedSubmission(initialSub);
      setConfirmedRoles([]);
      setLastPlan(null);
      setBannerDismissed(false);
      setUndoSnapshot(null);
    }
  }, [exemplarSession, draftRef, setDraft, setDraftRoleMap]);

  const confirmedRoleSet = useMemo(
    () => new Set(confirmedRoles),
    [confirmedRoles]
  );

  const effectiveExemplarPool = useMemo(() => {
    if (!rawPool) return undefined;
    if (!appliedSubmission) return rawPool;
    return mergeSubmissionIntoPool(rawPool, appliedSubmission, confirmedRoleSet);
  }, [rawPool, appliedSubmission, confirmedRoleSet]);

  const activeDoubleNumbering = useMemo(() => {
    const sessDn = exemplarSession?.doubleNumbering;
    const tplDn = matchedDraftNativeTemplate?.doubleNumbering;
    if (sessDn?.hasNativeHeadingNumbering) {
      return {
        report: sessDn,
        key: `session:${exemplarSession!.sessionId}:${exemplarSession!.sourceFilePath}`,
        templateId: null as string | null,
      };
    }
    if (tplDn?.hasNativeHeadingNumbering && matchedDraftNativeTemplate) {
      return {
        report: tplDn,
        key: `tpl:${matchedDraftNativeTemplate.id}:${matchedDraftNativeTemplate.shellHash}`,
        templateId: matchedDraftNativeTemplate.id,
      };
    }
    return { report: null, key: null, templateId: null as string | null };
  }, [exemplarSession, matchedDraftNativeTemplate]);

  const resolvedChoiceForActiveConflict = useMemo(() => {
    const { report, key } = activeDoubleNumbering;
    if (!report || !key) return null;
    if (resolvedConflict && resolvedConflict.key === key) {
      if (
        !resolvedConflict.numberingEnabled &&
        draft.numbering.enabled &&
        report.severity === "confirmed"
      ) {
        return null;
      }
      return resolvedConflict.mode;
    }
    if (
      matchedDraftNativeTemplate &&
      !exemplarSession?.doubleNumbering?.hasNativeHeadingNumbering
    ) {
      const storeKey = `${matchedDraftNativeTemplate.id}:${matchedDraftNativeTemplate.shellHash}`;
      return resolvedDoubleNumberingKeys[storeKey] ?? null;
    }
    return null;
  }, [
    activeDoubleNumbering,
    resolvedConflict,
    draft.numbering.enabled,
    matchedDraftNativeTemplate,
    exemplarSession,
    resolvedDoubleNumberingKeys,
  ]);

  const doubleNumberingState = useMemo(
    () =>
      resolveDoubleNumberingState({
        report: activeDoubleNumbering.report,
        conflictKey: activeDoubleNumbering.key,
        resolvedChoice: resolvedChoiceForActiveConflict,
      }),
    [activeDoubleNumbering, resolvedChoiceForActiveConflict]
  );

  const markDoubleNumberingResolved = useCallback(
    async (mode: "native" | "suppress", explicitTemplateId?: string) => {
      if (
        activeDoubleNumbering.key &&
        (!explicitTemplateId ||
          explicitTemplateId === activeDoubleNumbering.templateId)
      ) {
        setResolvedConflict({
          key: activeDoubleNumbering.key,
          mode,
          numberingEnabled: draftRef.current.numbering.enabled,
        });
      }
      const targetTplId =
        explicitTemplateId ??
        activeDoubleNumbering.templateId ??
        matchedDraftNativeTemplate?.id;
      if (targetTplId) {
        await resolveDoubleNumberingChoice(targetTplId, mode);
      }
    },
    [
      activeDoubleNumbering,
      draftRef,
      matchedDraftNativeTemplate?.id,
      resolveDoubleNumberingChoice,
    ]
  );

  const applyBatchSubmission = useCallback(
    (
      submission: StyleClaimSubmission,
      options?: {
        headingNumberingChoice?: "native" | "suppress";
        confirmDoubleNumbering?: boolean;
      }
    ) => {
      const pool = rawPool;
      if (!pool) return;
      validateStyleClaimSubmission(pool, submission);

      const currentDraft = draftRef.current;
      const currentRoleMap = draftRoleMapRef.current;
      const currentManual = manualPointersRef.current;
      const prevSub =
        appliedSubmissionRef.current ??
        buildSubmissionFromPool(pool, "preserveManual", currentRoleMap);

      const snapshot: ClaimUndoSnapshot = {
        draft: cloneStyleProfile(currentDraft),
        roleMap: currentRoleMap ? structuredClone(currentRoleMap) : undefined,
        submission: structuredClone(prevSub),
        confirmedRoles: [...confirmedRolesRef.current],
        manualOverridePointers: [...currentManual],
        sourceLabel: "批量样式认领",
      };

      const res = applyStyleClaim({
        currentDraft,
        pool,
        submission,
        manualOverridePointers: currentManual,
        existingRoleMap: currentRoleMap,
      });

      const unlinkedRoles = submission.assignments
        .filter((a) => {
          if (a.sourceStyleIds.length > 0) return false;
          const prevAssign = prevSub.assignments.find((p) => p.role === a.role);
          return Boolean(prevAssign && prevAssign.sourceStyleIds.length > 0);
        })
        .map((a) => a.role as CanonicalClaimRole);

      const nextProfile = restoreUnlinkedRolesFromBase(
        res.profile,
        baseTemplate,
        unlinkedRoles,
        submission.mode,
        currentManual
      );

      if (submission.mode === "overwriteAll") {
        setManualOverridePointers((cur) =>
          removeRolePointersFromManualSet(
            cur,
            submission.assignments
              .filter((a) => a.sourceStyleIds.length > 0)
              .map((a) => a.role)
          )
        );
      }

      draftRef.current = nextProfile;
      setDraft(nextProfile);
      setDraftRoleMap(res.roleMap);
      setAppliedSubmission(structuredClone(submission));
      setConfirmedRoles([...CANONICAL_CLAIM_ROLES]);
      setLastPlan(res.plan);
      setUndoSnapshot(snapshot);
      setBannerDismissed(false);
      setBatchClaimModalOpen(false);

      if (options?.confirmDoubleNumbering && options.headingNumberingChoice) {
        void markDoubleNumberingResolved(options.headingNumberingChoice);
      }
    },
    [rawPool, draftRef, baseTemplate, setDraft, setDraftRoleMap, markDoubleNumberingResolved]
  );

  const quickClaimRoleSource = useCallback(
    (
      claimRole: string,
      sourceStyleId: string | null,
      poolOverride?: ExemplarStylePool
    ) => {
      const pool = rawPool ?? poolOverride;
      if (!pool) return;

      const currentDraft = draftRef.current;
      const currentRoleMap = draftRoleMapRef.current;
      const baseSubmission =
        appliedSubmissionRef.current ??
        buildSubmissionFromPool(pool, "preserveManual", currentRoleMap);

      const nextAssignment =
        sourceStyleId === null
          ? { role: claimRole, sourceStyleIds: [] }
          : {
              role: claimRole,
              sourceStyleIds: [sourceStyleId],
              primarySourceStyleId: sourceStyleId,
            };

      const nextAssignments = baseSubmission.assignments.some(
        (a) => a.role === claimRole
      )
        ? baseSubmission.assignments.map((a) =>
            a.role === claimRole ? nextAssignment : a
          )
        : [...baseSubmission.assignments, nextAssignment];

      const rawOwners =
        baseSubmission.primaryContentOwnerBySource ??
        currentRoleMap?.primaryContentOwners;
      const validOwners: Record<string, string> = {};
      if (rawOwners) {
        for (const [sid, ownerRole] of Object.entries(rawOwners)) {
          const ownerAssign = nextAssignments.find((a) => a.role === ownerRole);
          if (ownerAssign && ownerAssign.sourceStyleIds.includes(sid)) {
            validOwners[sid] = ownerRole;
          }
        }
      }

      const nextFullSubmission: StyleClaimSubmission = {
        ...baseSubmission,
        assignments: nextAssignments,
        ...(Object.keys(validOwners).length > 0
          ? { primaryContentOwnerBySource: validOwners }
          : { primaryContentOwnerBySource: undefined }),
      };

      const singleRoleSub: StyleClaimSubmission = {
        assignments: [nextAssignment],
        mode: "overwriteAll",
      };
      const res = applyStyleClaim({
        currentDraft,
        pool,
        submission: singleRoleSub,
        manualOverridePointers: [],
        existingRoleMap: currentRoleMap,
      });

      const roleMapRes = applyStyleClaim({
        currentDraft,
        pool,
        submission: nextFullSubmission,
        manualOverridePointers: manualPointersRef.current,
        existingRoleMap: currentRoleMap,
      });

      const nextProfile =
        sourceStyleId === null
          ? restoreUnlinkedRolesFromBase(
              res.profile,
              baseTemplate,
              [claimRole as CanonicalClaimRole],
              "overwriteAll",
              []
            )
          : res.profile;

      setManualOverridePointers((cur) =>
        removeRolePointersFromManualSet(cur, [claimRole])
      );
      draftRef.current = nextProfile;
      setDraft(nextProfile);
      setDraftRoleMap(roleMapRes.roleMap);
      setAppliedSubmission(nextFullSubmission);
      setConfirmedRoles((cur) =>
        cur.includes(claimRole) ? cur : [...cur, claimRole]
      );
      setLastPlan(roleMapRes.plan);
    },
    [rawPool, draftRef, baseTemplate, setDraft, setDraftRoleMap]
  );

  const undoBatchClaim = useCallback((): boolean => {
    if (!undoSnapshot) return false;
    const restoredDraft = cloneStyleProfile(undoSnapshot.draft);
    draftRef.current = restoredDraft;
    setDraft(restoredDraft);
    setDraftRoleMap(
      undoSnapshot.roleMap ? structuredClone(undoSnapshot.roleMap) : undefined
    );
    setAppliedSubmission(
      undoSnapshot.submission ? structuredClone(undoSnapshot.submission) : null
    );
    setConfirmedRoles([...undoSnapshot.confirmedRoles]);
    setManualOverridePointers([...undoSnapshot.manualOverridePointers]);
    setLastPlan(null);
    setUndoSnapshot(null);
    showToast?.("info", "已撤销本次样式认领套用");
    return true;
  }, [undoSnapshot, draftRef, setDraft, setDraftRoleMap, showToast]);

  const resetClaimForSwitch = useCallback(
    (nextBase: StyleProfile, nextDraft: StyleProfile) => {
      autoAppliedSessionIdRef.current = null;
      setBatchClaimModalOpen(false);
      setBannerDismissed(false);
      setAppliedSubmission(null);
      setConfirmedRoles([]);
      setManualOverridePointers(
        computeManualOverridePointers(nextBase, nextDraft)
      );
      setUndoSnapshot(null);
      setLastPlan(null);
      setResolvedConflict(null);
    },
    []
  );

  const rebaseAfterTemplateSave = useCallback(
    (nextBase: StyleProfile, nextDraft: StyleProfile) => {
      setManualOverridePointers(
        computeManualOverridePointers(nextBase, nextDraft)
      );
      setUndoSnapshot(null);
      setLastPlan(null);
    },
    []
  );

  const resetClaimToDefault = useCallback(() => {
    setManualOverridePointers([]);
    setUndoSnapshot(null);
    setLastPlan(null);
    if (rawPool) {
      setAppliedSubmission({
        mode: "preserveManual",
        assignments: CANONICAL_CLAIM_ROLES.map((role) => ({
          role,
          sourceStyleIds: [],
        })),
      });
      setConfirmedRoles([...CANONICAL_CLAIM_ROLES]);
    } else {
      setAppliedSubmission(null);
      setConfirmedRoles([]);
    }
  }, [rawPool]);

  const summaryStats = useMemo(
    () =>
      computeClaimSummaryStats(
        effectiveExemplarPool,
        appliedSubmission,
        lastPlan,
        manualOverridePointers
      ),
    [effectiveExemplarPool, appliedSubmission, lastPlan, manualOverridePointers]
  );

  const hasWordPool = Boolean(
    effectiveExemplarPool && effectiveExemplarPool.cards.length > 0
  );
  const showClaimBanner =
    !bannerDismissed &&
    (hasWordPool ||
      (entryIntent !== "tune_active_doc" &&
        doubleNumberingState.status === "confirm_needed"));

  const effectiveHeadingNumberingMode: "native" | "suppress" | undefined =
    doubleNumberingState.report
      ? doubleNumberingState.choice
      : matchedDraftNativeTemplate?.doubleNumbering?.recommendedChoice ===
            "suppress" ||
          matchedDraftNativeTemplate?.doubleNumbering?.recommendedChoice ===
            "native"
        ? matchedDraftNativeTemplate.doubleNumbering.recommendedChoice
        : undefined;

  return {
    exemplarSession,
    setExemplarSession,
    rawPool,
    effectiveExemplarPool,
    appliedSubmission,
    manualOverridePointers,
    batchClaimModalOpen,
    setBatchClaimModalOpen,
    showClaimBanner,
    dismissClaimBanner: () => setBannerDismissed(true),
    summaryStats,
    canUndoBatchClaim: undoSnapshot !== null,
    doubleNumberingState,
    effectiveHeadingNumberingMode,
    recordManualDraftDiff,
    applyBatchSubmission,
    quickClaimRoleSource,
    undoBatchClaim,
    markDoubleNumberingResolved,
    resetClaimForSwitch,
    rebaseAfterTemplateSave,
    resetClaimToDefault,
  };
}
