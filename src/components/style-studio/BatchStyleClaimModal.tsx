import { useMemo, useState } from "react";
import { AlertTriangle, Check, FileText, RotateCcw, X } from "lucide-react";
import {
  CANONICAL_CLAIM_ROLES,
  planStyleClaim,
  validateStyleClaimSubmission,
  type CanonicalClaimRole,
} from "../../lib/style";
import type {
  ExemplarStylePool,
  RoleStyleClaimAssignment,
  StyleClaimApplyMode,
  StyleClaimSubmission,
  StyleProfile,
} from "../../types/style";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_GHOST_CLS,
} from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";
import { StyleClaimPoolCard } from "./StyleClaimPoolCard";
import { StyleClaimRoleSlot } from "./StyleClaimRoleSlot";
import {
  buildDoubleNumberingComparisonTokens,
  buildSubmissionFromPool,
  computeAssignedRolesBySource,
  roleHasManualOverride,
  type ResolvedDoubleNumberingState,
} from "./studioClaimModel";

export interface BatchStyleClaimModalProps {
  open: boolean;
  sourceFileName?: string;
  rawPool?: ExemplarStylePool;
  currentDraft: StyleProfile;
  initialSubmission: StyleClaimSubmission | null;
  manualOverridePointers: readonly string[];
  doubleNumberingState: ResolvedDoubleNumberingState;
  onApply: (
    submission: StyleClaimSubmission,
    options?: {
      headingNumberingChoice?: "native" | "suppress";
      confirmDoubleNumbering?: boolean;
    }
  ) => void;
  onConfirmDoubleNumberingOnly?: (mode: "native" | "suppress") => void;
  onClose: () => void;
}

export function BatchStyleClaimModal(props: BatchStyleClaimModalProps) {
  if (!props.open) return null;
  return <BatchStyleClaimModalBody {...props} />;
}

function BatchStyleClaimModalBody({
  sourceFileName,
  rawPool,
  currentDraft,
  initialSubmission,
  manualOverridePointers,
  doubleNumberingState,
  onApply,
  onConfirmDoubleNumberingOnly,
  onClose,
}: BatchStyleClaimModalProps) {
  const effectivePool: ExemplarStylePool = useMemo(
    () =>
      rawPool ?? {
        cards: [],
        roleSlots: [],
        matchedRoleCount: 0,
        pendingConfirmCount: 0,
      },
    [rawPool]
  );

  const initialComputed = useMemo(
    () =>
      initialSubmission
        ? structuredClone(initialSubmission)
        : buildSubmissionFromPool(effectivePool, "preserveManual"),
    [initialSubmission, effectivePool]
  );

  const [assignments, setAssignments] = useState<RoleStyleClaimAssignment[]>(
    () => initialComputed.assignments
  );
  const [mode, setMode] = useState<StyleClaimApplyMode>(
    () => initialComputed.mode
  );
  const [poolFilter, setPoolFilter] = useState<"all" | "unassigned">("all");
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [draggingSourceId, setDraggingSourceId] = useState<string | null>(null);
  const [stagedDnChoice, setStagedDnChoice] = useState<"native" | "suppress">(
    () => doubleNumberingState.choice
  );
  const [dnUserConfirmed, setDnUserConfirmed] = useState<boolean>(
    () => doubleNumberingState.status === "resolved"
  );
  const [submitError, setSubmitError] = useState<string | null>(null);

  const cardMap = useMemo(
    () => new Map(effectivePool.cards.map((c) => [c.sourceStyleId, c])),
    [effectivePool.cards]
  );

  const assignedRolesBySource = useMemo(
    () => computeAssignedRolesBySource(assignments),
    [assignments]
  );

  const primaryInMergedBySource = useMemo(() => {
    const set = new Set<string>();
    for (const a of assignments) {
      if (a.sourceStyleIds.length >= 2 && a.primarySourceStyleId) {
        set.add(a.primarySourceStyleId);
      }
    }
    return set;
  }, [assignments]);

  const assignmentByRole = useMemo(
    () => new Map(assignments.map((a) => [a.role, a])),
    [assignments]
  );

  const unassignedCards = useMemo(
    () =>
      effectivePool.cards.filter(
        (c) => (assignedRolesBySource.get(c.sourceStyleId)?.length ?? 0) === 0
      ),
    [effectivePool.cards, assignedRolesBySource]
  );

  const visibleCards =
    poolFilter === "unassigned" ? unassignedCards : effectivePool.cards;

  const stagedSubmission: StyleClaimSubmission = useMemo(
    () => ({
      mode,
      assignments: CANONICAL_CLAIM_ROLES.map(
        (role) =>
          assignmentByRole.get(role) ?? { role, sourceStyleIds: [] }
      ),
    }),
    [mode, assignmentByRole]
  );

  const livePlan = useMemo(() => {
    if (effectivePool.cards.length === 0) return null;
    try {
      return planStyleClaim({
        currentDraft,
        pool: effectivePool,
        submission: stagedSubmission,
        manualOverridePointers: [...manualOverridePointers],
      });
    } catch {
      return null;
    }
  }, [currentDraft, effectivePool, stagedSubmission, manualOverridePointers]);

  const matchedSlotCount = assignments.filter(
    (a) => a.sourceStyleIds.length > 0
  ).length;
  const pendingSlotCount = Math.max(
    0,
    unassignedCards.length +
      (doubleNumberingState.status === "confirm_needed" && !dnUserConfirmed
        ? 1
        : 0)
  );

  const updateRoleAssignment = (
    role: CanonicalClaimRole,
    updater: (prev: RoleStyleClaimAssignment) => RoleStyleClaimAssignment
  ) => {
    setSubmitError(null);
    setAssignments((prev) => {
      const existing = prev.find((a) => a.role === role) ?? {
        role,
        sourceStyleIds: [],
      };
      const updated = updater(existing);
      return prev.some((a) => a.role === role)
        ? prev.map((a) => (a.role === role ? updated : a))
        : [...prev, updated];
    });
  };

  const handleAssignSourceToRole = (
    role: CanonicalClaimRole,
    sourceStyleId: string
  ) => {
    if (!cardMap.has(sourceStyleId)) return;
    updateRoleAssignment(role, (prev) => {
      if (prev.sourceStyleIds.includes(sourceStyleId)) {
        return prev;
      }
      const nextIds = [...prev.sourceStyleIds, sourceStyleId];
      return {
        role,
        sourceStyleIds: nextIds,
        primarySourceStyleId: prev.primarySourceStyleId ?? sourceStyleId,
      };
    });
  };

  const handleToggleRoleAssignment = (
    sourceStyleId: string,
    role: CanonicalClaimRole
  ) => {
    updateRoleAssignment(role, (prev) => {
      if (prev.sourceStyleIds.includes(sourceStyleId)) {
        const nextIds = prev.sourceStyleIds.filter((id) => id !== sourceStyleId);
        return {
          role,
          sourceStyleIds: nextIds,
          ...(nextIds.length > 0
            ? {
                primarySourceStyleId:
                  prev.primarySourceStyleId &&
                  nextIds.includes(prev.primarySourceStyleId)
                    ? prev.primarySourceStyleId
                    : nextIds[0],
              }
            : {}),
        };
      }
      const nextIds = [...prev.sourceStyleIds, sourceStyleId];
      return {
        role,
        sourceStyleIds: nextIds,
        primarySourceStyleId: prev.primarySourceStyleId ?? sourceStyleId,
      };
    });
  };

  const handleSetPrimarySource = (
    role: CanonicalClaimRole,
    sourceStyleId: string
  ) => {
    updateRoleAssignment(role, (prev) => ({
      ...prev,
      primarySourceStyleId: sourceStyleId,
    }));
  };

  const handleUnlinkSource = (
    role: CanonicalClaimRole,
    sourceStyleId: string
  ) => {
    updateRoleAssignment(role, (prev) => {
      const nextIds = prev.sourceStyleIds.filter((id) => id !== sourceStyleId);
      if (nextIds.length === 0) {
        return { role, sourceStyleIds: [] };
      }
      const nextPrimary =
        prev.primarySourceStyleId &&
        nextIds.includes(prev.primarySourceStyleId)
          ? prev.primarySourceStyleId
          : nextIds[0];
      return {
        role,
        sourceStyleIds: nextIds,
        primarySourceStyleId: nextPrimary,
      };
    });
  };

  const handleResetAuto = () => {
    const auto = buildSubmissionFromPool(effectivePool, mode);
    setAssignments(auto.assignments);
    setSelectedSourceId(null);
    setSubmitError(null);
  };

  const handleSubmit = () => {
    if (effectivePool.cards.length === 0) {
      if (dnUserConfirmed && doubleNumberingState.report) {
        onConfirmDoubleNumberingOnly?.(stagedDnChoice);
      }
      onClose();
      return;
    }
    try {
      validateStyleClaimSubmission(effectivePool, stagedSubmission);
      onApply(stagedSubmission, {
        headingNumberingChoice: stagedDnChoice,
        confirmDoubleNumbering: dnUserConfirmed,
      });
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    }
  };

  const selectedSourceCard = selectedSourceId
    ? cardMap.get(selectedSourceId) ?? null
    : null;

  const dnReport = doubleNumberingState.report;
  const dnTokens = dnReport
    ? buildDoubleNumberingComparisonTokens(dnReport)
    : null;
  const dnIsRedTinted = doubleNumberingState.status === "confirm_needed";
  const showActiveDnChoice =
    dnUserConfirmed || doubleNumberingState.status !== "confirm_needed";
  const activeNativeSelected = showActiveDnChoice && stagedDnChoice === "native";
  const activeSuppressSelected =
    showActiveDnChoice && stagedDnChoice === "suppress";

  return (
    <ModalDialog
      open
      onClose={onClose}
      layer="base"
      size="full"
      ariaLabelledBy="batch-style-claim-title"
      panelClassName="max-w-[1180px]! w-full h-[86vh] max-h-[820px] flex flex-col onedoc-modal-shadow"
    >
      <div
        data-testid="batch-style-claim-modal"
        data-dragging-source={draggingSourceId ?? undefined}
        className="flex flex-col flex-1 min-h-0 bg-white"
      >
        {/* Header */}
        <header className="px-5 py-3.5 border-b border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] flex items-center justify-between gap-3 shrink-0 flex-wrap">
          <div className="flex items-center gap-3 min-w-0 flex-wrap">
            <h2
              id="batch-style-claim-title"
              className="text-[15px] font-semibold text-[#0F172A] shrink-0"
            >
              批量样式认领
            </h2>
            {sourceFileName ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-white border border-[#E2E8F0] text-[11.5px] font-medium text-[#334155] max-w-[260px] truncate">
                <FileText className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.5} />
                <span className="truncate">{sourceFileName}</span>
              </span>
            ) : null}
            <span
              data-testid="batch-claim-header-stats"
              className="text-[12px] text-[#64748B] tabular-nums"
            >
              {`已匹配 ${matchedSlotCount} 项 | 待确认 ${pendingSlotCount} 项`}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="batch-claim-reset-auto-btn"
              onClick={handleResetAuto}
              className={`${UI_BTN_GHOST_CLS} px-2.5 py-1.5 text-[12px]`}
            >
              <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>恢复自动识别</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭批量样式认领"
              className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] cursor-pointer"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        </header>

        {/* Inline Double-Numbering Comparison Banner */}
        {dnReport?.hasNativeHeadingNumbering && dnTokens ? (
          <div
            data-testid="batch-claim-double-numbering-banner"
            className={`px-5 py-2.5 border-b flex items-center justify-between gap-3 flex-wrap shrink-0 ${
              dnIsRedTinted && !dnUserConfirmed
                ? "bg-[#FEF2F2] border-[#FECACA]"
                : "bg-[#FFFBEB] border-[#FDE68A]"
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
              <AlertTriangle
                className={`w-4 h-4 shrink-0 ${
                  dnIsRedTinted && !dnUserConfirmed
                    ? "text-[#DC2626]"
                    : "text-[#B45309]"
                }`}
                strokeWidth={1.5}
              />
              <span
                className={`text-[12px] font-medium ${
                  dnIsRedTinted && !dnUserConfirmed
                    ? "text-[#B91C1C]"
                    : "text-[#92400E]"
                }`}
              >
                {dnUserConfirmed
                  ? "已选择双编号处理策略"
                  : doubleNumberingState.status === "confirm_needed"
                    ? "确认存在双编号冲突"
                    : "一级标题可能双编号"}
              </span>

              {dnTokens.prefixToStrike ? (
                <span
                  data-testid="batch-claim-dn-comparison"
                  className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-white border border-[#FECACA] text-[12px] text-[#0F172A]"
                >
                  <del className="text-[#DC2626] line-through mr-1.5">
                    {dnTokens.prefixToStrike}
                  </del>
                  <span>{dnTokens.cleanHeading}</span>
                </span>
              ) : dnTokens.actualCombinedPreview || dnTokens.expectedHeading ? (
                <span
                  data-testid="batch-claim-dn-comparison"
                  className="inline-flex items-center gap-2 px-2.5 py-0.5 rounded-md bg-white border border-[#FECACA] text-[11.5px] text-[#0F172A]"
                >
                  {dnTokens.actualCombinedPreview ? (
                    <del className="text-[#DC2626] line-through">
                      {dnTokens.actualCombinedPreview}
                    </del>
                  ) : null}
                  {dnTokens.expectedHeading ? (
                    <span className="font-medium text-[#047857]">
                      {`去重预览：${dnTokens.expectedHeading}`}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </div>

            <div
              role="group"
              aria-label="双编号策略选择"
              className="inline-flex rounded-lg border border-[rgba(15,23,42,0.12)] bg-white p-0.5 shrink-0"
            >
              <button
                type="button"
                data-testid="batch-claim-dn-native-btn"
                aria-pressed={activeNativeSelected}
                onClick={() => {
                  setStagedDnChoice("native");
                  setDnUserConfirmed(true);
                }}
                className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium cursor-pointer transition-colors ${
                  activeNativeSelected
                    ? "bg-[#2563EB] text-white"
                    : "text-[#475569] hover:text-[#0F172A]"
                }`}
              >
                用模板编号
              </button>
              <button
                type="button"
                data-testid="batch-claim-dn-suppress-btn"
                aria-pressed={activeSuppressSelected}
                onClick={() => {
                  setStagedDnChoice("suppress");
                  setDnUserConfirmed(true);
                }}
                className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium cursor-pointer transition-colors ${
                  activeSuppressSelected
                    ? "bg-[#2563EB] text-white"
                    : "text-[#475569] hover:text-[#0F172A]"
                }`}
              >
                用 OneDoc 编号
              </button>
            </div>
          </div>
        ) : null}

        {/* Two-Column Split Body */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12">
          {/* Left Column: Source Style Pool */}
          <section
            aria-label="源样式池"
            className="lg:col-span-5 border-b lg:border-b-0 lg:border-r border-[rgba(15,23,42,0.08)] bg-[#F8FAFC] flex flex-col min-h-0"
          >
            <div className="px-4 py-2.5 border-b border-[rgba(15,23,42,0.06)] bg-white flex items-center justify-between gap-2 shrink-0">
              <span className="text-[12.5px] font-semibold text-[#0F172A] tabular-nums">
                {`源样式池 (${effectivePool.cards.length})`}
              </span>
              <div className="inline-flex rounded-lg bg-[#F1F5F9] p-0.5 border border-[rgba(15,23,42,0.06)] text-[11px]">
                <button
                  type="button"
                  data-testid="batch-claim-filter-all"
                  aria-pressed={poolFilter === "all"}
                  onClick={() => setPoolFilter("all")}
                  className={`px-2.5 py-0.5 rounded-md font-medium cursor-pointer ${
                    poolFilter === "all"
                      ? "bg-white text-[#0F172A] shadow-xs"
                      : "text-[#64748B] hover:text-[#0F172A]"
                  }`}
                >
                  全部
                </button>
                <button
                  type="button"
                  data-testid="batch-claim-filter-unassigned"
                  aria-pressed={poolFilter === "unassigned"}
                  onClick={() => setPoolFilter("unassigned")}
                  className={`px-2.5 py-0.5 rounded-md font-medium cursor-pointer tabular-nums ${
                    poolFilter === "unassigned"
                      ? "bg-white text-[#0F172A] shadow-xs"
                      : "text-[#64748B] hover:text-[#0F172A]"
                  }`}
                >
                  {`未分配 (${unassignedCards.length})`}
                </button>
              </div>
            </div>

            <div
              role="listbox"
              aria-label="源样式卡片列表"
              className="flex-1 overflow-y-auto p-3 space-y-2.5"
            >
              {visibleCards.length === 0 ? (
                <div className="py-10 px-4 text-center text-[12px] text-[#64748B]">
                  {effectivePool.cards.length === 0
                    ? "当前未加载 Word 范文样式池"
                    : "全部源样式均已分配"}
                </div>
              ) : (
                visibleCards.map((card) => {
                  const rolesForCard =
                    assignedRolesBySource.get(card.sourceStyleId) ?? [];
                  return (
                    <StyleClaimPoolCard
                      key={card.sourceStyleId}
                      card={card}
                      assignedRoles={rolesForCard}
                      isPrimaryInMergedRole={primaryInMergedBySource.has(
                        card.sourceStyleId
                      )}
                      selected={selectedSourceId === card.sourceStyleId}
                      onToggleSelect={(sid) =>
                        setSelectedSourceId((cur) => (cur === sid ? null : sid))
                      }
                      onDragStartCard={(sid) => {
                        setDraggingSourceId(sid);
                        setSelectedSourceId(sid);
                      }}
                      onDragEndCard={() => setDraggingSourceId(null)}
                      onToggleRoleAssignment={handleToggleRoleAssignment}
                    />
                  );
                })
              )}
            </div>
          </section>

          {/* Right Column: OneDoc Target Role Slots */}
          <section
            aria-label="OneDoc 目标角色槽位"
            className="lg:col-span-7 bg-white flex flex-col min-h-0"
          >
            <div className="px-4 py-2.5 border-b border-[rgba(15,23,42,0.06)] bg-white flex items-center justify-between gap-2 shrink-0">
              <span className="text-[12.5px] font-semibold text-[#0F172A]">
                OneDoc 目标角色槽位
              </span>
              <span className="text-[11px] text-[#64748B]">
                拖拽或点选分配
              </span>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              {CANONICAL_CLAIM_ROLES.map((role) => {
                const assignment = assignmentByRole.get(role) ?? {
                  role,
                  sourceStyleIds: [],
                };
                const isOneToManyDerived = assignment.sourceStyleIds.some(
                  (sid) => (assignedRolesBySource.get(sid)?.length ?? 0) >= 2
                );
                const hasManual = roleHasManualOverride(
                  role,
                  manualOverridePointers
                );
                return (
                  <StyleClaimRoleSlot
                    key={role}
                    role={role}
                    assignment={assignment}
                    cardMap={cardMap}
                    isOneToManyDerived={isOneToManyDerived}
                    hasManualOverride={hasManual}
                    mode={mode}
                    currentDraft={currentDraft}
                    selectedSourceCard={selectedSourceCard}
                    draggingSourceId={draggingSourceId}
                    onDropSource={(r, sid) => {
                      handleAssignSourceToRole(r, sid);
                      setDraggingSourceId(null);
                    }}
                    onClickClaimSelected={(r) => {
                      if (selectedSourceId) {
                        handleAssignSourceToRole(r, selectedSourceId);
                      }
                    }}
                    onSetPrimarySource={handleSetPrimarySource}
                    onUnlinkSource={handleUnlinkSource}
                  />
                );
              })}
            </div>
          </section>
        </div>

        {/* Footer */}
        <footer className="px-5 py-3 border-t border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] flex items-center justify-between gap-3 flex-wrap shrink-0">
          <div className="flex items-center gap-3 flex-wrap">
            <span
              data-testid="batch-claim-footer-summary"
              className="text-[12px] text-[#334155] tabular-nums"
            >
              {livePlan
                ? `将更新 ${livePlan.willUpdateCount} 项样式，保留 ${livePlan.willPreserveManualCount} 项手调`
                : `已选定 ${matchedSlotCount} 项角色映射`}
            </span>

            <div
              role="group"
              aria-label="手调保护策略"
              className="inline-flex rounded-lg border border-[rgba(15,23,42,0.12)] bg-[#ECEEF1] p-0.5 text-[11.5px]"
            >
              <button
                type="button"
                data-testid="batch-claim-mode-preserve"
                aria-pressed={mode === "preserveManual"}
                onClick={() => setMode("preserveManual")}
                className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                  mode === "preserveManual"
                    ? "bg-white text-[#0F172A] shadow-xs"
                    : "text-[#64748B] hover:text-[#0F172A]"
                }`}
              >
                保留手调
              </button>
              <button
                type="button"
                data-testid="batch-claim-mode-overwrite"
                aria-pressed={mode === "overwriteAll"}
                onClick={() => setMode("overwriteAll")}
                className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                  mode === "overwriteAll"
                    ? "bg-white text-[#0F172A] shadow-xs"
                    : "text-[#64748B] hover:text-[#0F172A]"
                }`}
              >
                全部覆盖
              </button>
            </div>

            {submitError ? (
              <span
                role="alert"
                className="text-[11.5px] text-[#DC2626] font-medium"
              >
                {submitError}
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="batch-claim-cancel-btn"
              onClick={onClose}
              className={UI_BTN_GHOST_CLS}
            >
              取消
            </button>
            <button
              type="button"
              data-testid="batch-claim-apply-btn"
              onClick={handleSubmit}
              className={`${UI_BTN_COBALT_CLS} px-4`}
            >
              <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>应用匹配</span>
            </button>
          </div>
        </footer>
      </div>
    </ModalDialog>
  );
}
