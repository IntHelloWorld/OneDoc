import { cloneStyleProfile } from "../../presets/stylePresets";
import {
  CANONICAL_CLAIM_ROLES,
  diffStyleToOverrides,
  type CanonicalClaimRole,
} from "../../lib/style";
import type {
  DotxRoleMap,
  DoubleNumberingReport,
  ExemplarRoleSlotSummary,
  ExemplarStylePool,
  RoleStyleClaimAssignment,
  StyleClaimApplyMode,
  StyleClaimPlan,
  StyleClaimSubmission,
  StyleProfile,
  TextStyleSpec,
  TypographySet,
} from "../../types/style";
import { IDENTITY_OVERRIDE_POINTERS } from "./styleStudioHelpers";

export interface ClaimRoleUiMeta {
  role: CanonicalClaimRole;
  label: string;
  short: string;
  defaultSample: string;
}

export const CLAIM_ROLE_UI_META: readonly ClaimRoleUiMeta[] = [
  { role: "title", label: "主标题", short: "Title", defaultSample: "年度工作汇报" },
  { role: "subtitle", label: "副标题", short: "Subtitle", defaultSample: "部门汇报专刊" },
  { role: "h1", label: "一级标题", short: "H1", defaultSample: "一、项目立项背景" },
  { role: "h2", label: "二级标题", short: "H2", defaultSample: "1.1 研究背景" },
  { role: "h3", label: "三级标题", short: "H3", defaultSample: "1.1.1 核心痛点" },
  { role: "h4", label: "四级标题", short: "H4", defaultSample: "（1）具体说明" },
  { role: "body", label: "正文", short: "Body", defaultSample: "围绕核心目标阐述具体方案。" },
  { role: "quote", label: "引用 / 提示框", short: "Quote", defaultSample: "引文或提示段落" },
  { role: "caption", label: "图注 / 表注", short: "Caption", defaultSample: "表 1 关键指标对比" },
  { role: "tableHeader", label: "表格表头", short: "Th", defaultSample: "序号 | 指标名称" },
  { role: "tableBody", label: "表格正文", short: "Td", defaultSample: "表格单元格正文" },
  { role: "headerFooter", label: "页眉页脚", short: "HF", defaultSample: "页眉标题 | 第 1 页" },
];

const CLAIM_ROLE_META_MAP = new Map<CanonicalClaimRole, ClaimRoleUiMeta>(
  CLAIM_ROLE_UI_META.map((item) => [item.role, item])
);

export function getClaimRoleLabel(role: string): string {
  return CLAIM_ROLE_META_MAP.get(role as CanonicalClaimRole)?.label ?? role;
}

export function getClaimRoleShort(role: string): string {
  return CLAIM_ROLE_META_MAP.get(role as CanonicalClaimRole)?.short ?? role;
}

export function getClaimRoleDefaultSample(role: CanonicalClaimRole): string {
  return CLAIM_ROLE_META_MAP.get(role)?.defaultSample ?? role;
}

export function getSourceKindLabel(sourceKind: string): string {
  switch (sourceKind) {
    case "paragraph":
    case "namedStyle":
      return "段落样式";
    case "tableHeader":
      return "表头样式";
    case "tableBody":
      return "表体样式";
    case "headerFooter":
      return "页眉页脚";
    case "directCluster":
      return "直接格式";
    default:
      return "源样式";
  }
}

export function formatSpecMetaSummary(
  spec: TextStyleSpec,
  headerBg?: string
): string {
  const parts: string[] = [`${spec.sizePt}pt`];
  parts.push(spec.bold ? "加粗" : "常规");
  if (spec.italic) parts.push("斜体");
  if (spec.align === "center") parts.push("居中");
  else if (spec.align === "right") parts.push("右对齐");
  if (spec.lineSpacingRule === "multiple" && spec.lineSpacingValue !== 1) {
    parts.push(`${spec.lineSpacingValue}倍行距`);
  }
  if (headerBg) {
    parts.push("表头底纹");
  }
  return parts.join(" ");
}

export function formatRolePresetFallbackSummary(
  role: CanonicalClaimRole,
  profile: StyleProfile
): string {
  if (role === "headerFooter") {
    const font =
      profile.headerFooter.pageNumberFont || profile.typography.body.fontZh;
    const pt = profile.headerFooter.pageNumberSizePt ?? 9;
    return `${font} ${pt}pt`;
  }
  const typKey: keyof TypographySet =
    role === "tableBody" ? "tableCell" : role;
  const spec = profile.typography[typKey];
  if (!spec) return "模板默认";
  return formatSpecMetaSummary(
    spec,
    role === "tableHeader" ? profile.table.headerBg : undefined
  );
}

export function computeManualOverridePointers(
  baseTemplate: StyleProfile,
  draft: StyleProfile
): string[] {
  return Object.entries(diffStyleToOverrides(baseTemplate, draft))
    .filter(([ptr, val]) => !IDENTITY_OVERRIDE_POINTERS.has(ptr) && val !== undefined)
    .map(([ptr]) => ptr)
    .sort();
}

export function getRolePointerPrefixes(role: CanonicalClaimRole): string[] {
  switch (role) {
    case "headerFooter":
      return ["/headerFooter/pageNumberFont", "/headerFooter/pageNumberSizePt"];
    case "tableBody":
      return ["/typography/tableCell"];
    case "body":
      return ["/typography/body", "/colors/text"];
    case "quote":
      return ["/typography/quote", "/colors/calloutBg"];
    case "tableHeader":
      return [
        "/typography/tableHeader",
        "/table/headerBg",
        "/table/headerTextColor",
        "/colors/tableHeaderBg",
      ];
    default:
      return [`/typography/${role}`];
  }
}

function pointerBelongsToPrefix(ptr: string, prefix: string): boolean {
  return ptr === prefix || ptr.startsWith(`${prefix}/`);
}

export function roleHasManualOverride(
  role: CanonicalClaimRole,
  manualPointers: readonly string[]
): boolean {
  if (manualPointers.length === 0) return false;
  const prefixes = getRolePointerPrefixes(role);
  return manualPointers.some((ptr) =>
    prefixes.some((prefix) => pointerBelongsToPrefix(ptr, prefix))
  );
}

export function removeRolePointersFromManualSet(
  manualPointers: readonly string[],
  roles: readonly string[]
): string[] {
  if (manualPointers.length === 0 || roles.length === 0) {
    return [...manualPointers];
  }
  const prefixes = roles.flatMap((r) =>
    getRolePointerPrefixes(r as CanonicalClaimRole)
  );
  return manualPointers.filter(
    (ptr) => !prefixes.some((prefix) => pointerBelongsToPrefix(ptr, prefix))
  );
}

export function buildSubmissionFromPool(
  pool: ExemplarStylePool,
  mode: StyleClaimApplyMode = "preserveManual",
  existingRoleMap?: DotxRoleMap
): StyleClaimSubmission {
  const validIds = new Set(pool.cards.map((c) => c.sourceStyleId));
  const slotMap = new Map(pool.roleSlots.map((s) => [s.role, s]));
  const assignments: RoleStyleClaimAssignment[] = CANONICAL_CLAIM_ROLES.map(
    (role) => {
      const slot = slotMap.get(role);
      const sourceStyleIds = (slot?.assignedSourceStyleIds ?? []).filter((id) =>
        validIds.has(id)
      );
      if (sourceStyleIds.length === 0) {
        return { role, sourceStyleIds: [] };
      }
      const primary =
        slot?.primarySourceStyleId &&
        sourceStyleIds.includes(slot.primarySourceStyleId)
          ? slot.primarySourceStyleId
          : sourceStyleIds[0];
      return {
        role,
        sourceStyleIds,
        primarySourceStyleId: primary,
      };
    }
  );
  const primaryContentOwnerBySource: Record<string, string> = {};
  if (existingRoleMap?.primaryContentOwners) {
    const assignedRolesBySource = computeAssignedRolesBySource(assignments);
    for (const [sid, ownerRole] of Object.entries(
      existingRoleMap.primaryContentOwners
    )) {
      if (
        assignedRolesBySource
          .get(sid)
          ?.includes(ownerRole as CanonicalClaimRole)
      ) {
        primaryContentOwnerBySource[sid] = ownerRole;
      }
    }
  }
  return {
    mode,
    assignments,
    ...(Object.keys(primaryContentOwnerBySource).length > 0
      ? { primaryContentOwnerBySource }
      : {}),
  };
}

export function computeAssignedRolesBySource(
  assignments: readonly RoleStyleClaimAssignment[]
): Map<string, CanonicalClaimRole[]> {
  const map = new Map<string, CanonicalClaimRole[]>();
  for (const a of assignments) {
    for (const sid of a.sourceStyleIds) {
      const list = map.get(sid);
      if (list) list.push(a.role as CanonicalClaimRole);
      else map.set(sid, [a.role as CanonicalClaimRole]);
    }
  }
  return map;
}

export function mergeSubmissionIntoPool(
  pool: ExemplarStylePool,
  submission: StyleClaimSubmission,
  confirmedRoles?: ReadonlySet<string>
): ExemplarStylePool {
  const baseSlotMap = new Map(pool.roleSlots.map((s) => [s.role, s]));
  const assignMap = new Map(submission.assignments.map((a) => [a.role, a]));
  const orderedRoles: string[] = [];
  for (const role of CANONICAL_CLAIM_ROLES) orderedRoles.push(role);
  for (const slot of pool.roleSlots) {
    if (!orderedRoles.includes(slot.role)) orderedRoles.push(slot.role);
  }

  const roleSlots: ExemplarRoleSlotSummary[] = [];
  for (const role of orderedRoles) {
    const a = assignMap.get(role);
    const baseSlot = baseSlotMap.get(role);
    if (!a && !baseSlot) continue;
    const sourceIds = a ? [...a.sourceStyleIds] : [...(baseSlot?.assignedSourceStyleIds ?? [])];
    const primary =
      a?.primarySourceStyleId ??
      (sourceIds.length > 0 ? sourceIds[0] : undefined);
    const userConfirmed = confirmedRoles ? confirmedRoles.has(role) : true;
    const needsConfirmation = userConfirmed
      ? false
      : Boolean(baseSlot?.needsConfirmation);
    roleSlots.push({
      role,
      assignedSourceStyleIds: sourceIds,
      ...(primary ? { primarySourceStyleId: primary } : {}),
      presetFallback: sourceIds.length === 0,
      needsConfirmation,
    });
  }

  return {
    ...pool,
    roleSlots,
    matchedRoleCount: roleSlots.filter((s) => s.assignedSourceStyleIds.length > 0)
      .length,
    pendingConfirmCount: roleSlots.filter((s) => s.needsConfirmation).length,
  };
}

export function restoreUnlinkedRolesFromBase(
  appliedProfile: StyleProfile,
  baseTemplate: StyleProfile,
  unlinkedRoles: readonly CanonicalClaimRole[],
  mode: StyleClaimApplyMode,
  manualOverridePointers: readonly string[]
): StyleProfile {
  if (unlinkedRoles.length === 0) return appliedProfile;
  const next = cloneStyleProfile(appliedProfile);
  const manualSet = new Set(manualOverridePointers);
  const isProtected = (ptr: string) =>
    mode === "preserveManual" && manualSet.has(ptr);

  for (const role of unlinkedRoles) {
    if (role === "headerFooter") {
      if (!isProtected("/headerFooter/pageNumberFont")) {
        next.headerFooter.pageNumberFont =
          baseTemplate.headerFooter.pageNumberFont;
      }
      if (!isProtected("/headerFooter/pageNumberSizePt")) {
        next.headerFooter.pageNumberSizePt =
          baseTemplate.headerFooter.pageNumberSizePt;
      }
      continue;
    }
    const typKey: keyof TypographySet =
      role === "tableBody" ? "tableCell" : role;
    const baseSpec = baseTemplate.typography[typKey];
    const curSpec = next.typography[typKey];
    if (!baseSpec || !curSpec) continue;
    const prefix = `/typography/${typKey}`;
    const mergedSpec: TextStyleSpec = { ...curSpec };
    for (const field of Object.keys(baseSpec) as Array<keyof TextStyleSpec>) {
      if (!isProtected(`${prefix}/${String(field)}`)) {
        (mergedSpec as unknown as Record<string, unknown>)[field] =
          baseSpec[field];
      }
    }
    for (const optField of ["keepWithNext", "borderBottom", "backgroundColor"] as const) {
      if (
        baseSpec[optField] === undefined &&
        !isProtected(`${prefix}/${optField}`)
      ) {
        delete mergedSpec[optField];
      }
    }
    next.typography[typKey] = mergedSpec;

    if (role === "body" && !isProtected("/colors/text")) {
      next.colors.text = baseTemplate.colors.text;
    } else if (role === "quote" && !isProtected("/colors/calloutBg")) {
      next.colors.calloutBg = baseTemplate.colors.calloutBg;
    } else if (role === "tableHeader") {
      if (!isProtected("/table/headerBg")) {
        next.table.headerBg = baseTemplate.table.headerBg;
      }
      if (!isProtected("/table/headerTextColor")) {
        next.table.headerTextColor = baseTemplate.table.headerTextColor;
      }
      if (!isProtected("/colors/tableHeaderBg")) {
        next.colors.tableHeaderBg = baseTemplate.colors.tableHeaderBg;
      }
    }
  }
  return next;
}

export interface ClaimSummaryStats {
  matchedRoleCount: number;
  unassignedCardCount: number;
  pendingConfirmCount: number;
  preservedManualCount: number;
}

export function computeClaimSummaryStats(
  pool: ExemplarStylePool | undefined,
  submission: StyleClaimSubmission | null,
  plan: StyleClaimPlan | null,
  manualOverridePointers: readonly string[]
): ClaimSummaryStats {
  if (!pool) {
    return {
      matchedRoleCount: 0,
      unassignedCardCount: 0,
      pendingConfirmCount: 0,
      preservedManualCount: 0,
    };
  }
  const assignments =
    submission?.assignments ?? buildSubmissionFromPool(pool).assignments;
  const rolesBySource = computeAssignedRolesBySource(assignments);
  const matchedRoleCount = assignments.filter(
    (a) => a.sourceStyleIds.length > 0
  ).length;
  const unassignedCardCount = pool.cards.filter(
    (c) => (rolesBySource.get(c.sourceStyleId)?.length ?? 0) === 0
  ).length;
  const pendingConfirmCount = pool.pendingConfirmCount;
  const preservedManualCount = plan
    ? plan.willPreserveManualCount
    : assignments.filter(
        (a) =>
          a.sourceStyleIds.length > 0 &&
          roleHasManualOverride(
            a.role as CanonicalClaimRole,
            manualOverridePointers
          )
      ).length;

  return {
    matchedRoleCount,
    unassignedCardCount,
    pendingConfirmCount,
    preservedManualCount,
  };
}

export type DoubleNumberingResolutionStatus =
  | "none"
  | "suspected"
  | "confirm_needed"
  | "resolved";

export interface ResolvedDoubleNumberingState {
  status: DoubleNumberingResolutionStatus;
  choice: "native" | "suppress";
  conflictKey: string | null;
  report: DoubleNumberingReport | null;
}

export function resolveDoubleNumberingState(params: {
  report?: DoubleNumberingReport | null;
  conflictKey: string | null;
  resolvedChoice?: "native" | "suppress" | null;
}): ResolvedDoubleNumberingState {
  const { report, conflictKey, resolvedChoice } = params;
  if (!report || !report.hasNativeHeadingNumbering) {
    return { status: "none", choice: "native", conflictKey: null, report: null };
  }
  if (resolvedChoice) {
    return {
      status: "resolved",
      choice: resolvedChoice,
      conflictKey,
      report,
    };
  }
  const initialChoice =
    report.recommendedChoice === "suppress" ? "suppress" : "native";
  if (report.severity === "confirmed") {
    return {
      status: "confirm_needed",
      choice: initialChoice,
      conflictKey,
      report,
    };
  }
  return {
    status: "suspected",
    choice: initialChoice,
    conflictKey,
    report,
  };
}

export interface DoubleNumberingComparisonTokens {
  prefixToStrike: string | null;
  cleanHeading: string;
  actualCombinedPreview: string;
  expectedHeading: string;
}

export function buildDoubleNumberingComparisonTokens(
  report: DoubleNumberingReport
): DoubleNumberingComparisonTokens {
  const firstConfirmed =
    report.affectedRoles.find((h) => h.severity === "confirmed") ??
    report.affectedRoles[0];
  const expectedHeading = (
    report.sampleExpectedHeading ??
    firstConfirmed?.expectedHeading ??
    ""
  ).trim();
  const actualCombinedPreview = (
    report.sampleActualCombinedPreview ??
    firstConfirmed?.actualCombinedPreview ??
    ""
  ).trim();

  if (
    expectedHeading &&
    actualCombinedPreview &&
    actualCombinedPreview.length > expectedHeading.length &&
    actualCombinedPreview.endsWith(expectedHeading)
  ) {
    const prefix = actualCombinedPreview
      .slice(0, actualCombinedPreview.length - expectedHeading.length)
      .trim();
    if (prefix) {
      return {
        prefixToStrike: prefix,
        cleanHeading: expectedHeading,
        actualCombinedPreview,
        expectedHeading,
      };
    }
  }

  return {
    prefixToStrike: null,
    cleanHeading: expectedHeading || actualCombinedPreview,
    actualCombinedPreview,
    expectedHeading,
  };
}
