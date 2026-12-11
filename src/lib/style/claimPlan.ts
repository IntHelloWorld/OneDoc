import type {
  DotxRoleMap,
  ExemplarSourceStyleCard,
  ExemplarStylePool,
  StyleClaimApplyRequest,
  StyleClaimApplyResult,
  StyleClaimPlan,
  StyleClaimPlanRequest,
  StyleClaimRolePlanItem,
  StyleClaimSubmission,
  StyleProfile,
  TextStyleSpec,
  TypographySet,
} from "../../types/style";
import { validateStyleProfile } from "./overrides";
import { deepClone } from "./pointer";

export const CANONICAL_CLAIM_ROLES = [
  "title",
  "subtitle",
  "h1",
  "h2",
  "h3",
  "h4",
  "body",
  "quote",
  "caption",
  "tableHeader",
  "tableBody",
  "headerFooter",
] as const;

export type CanonicalClaimRole = (typeof CANONICAL_CLAIM_ROLES)[number];

const CANONICAL_ROLE_SET = new Set<string>(CANONICAL_CLAIM_ROLES);

function isCanonicalRole(role: string): role is CanonicalClaimRole {
  return CANONICAL_ROLE_SET.has(role);
}

function typographyRoleKey(role: string): keyof TypographySet | null {
  switch (role) {
    case "title":
    case "subtitle":
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "body":
    case "quote":
    case "caption":
    case "tableHeader":
      return role;
    case "tableBody":
      return "tableCell";
    default:
      return null;
  }
}

function setRoleMapSlot(
  roleMap: DotxRoleMap,
  role: CanonicalClaimRole,
  value: string | undefined
): void {
  if (value === undefined) {
    delete roleMap[role];
  } else {
    roleMap[role] = value;
  }
}

function floatNe(a: number, b: number): boolean {
  return !Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) > 1e-6;
}

function optFloatNe(a: number | undefined, b: number | undefined): boolean {
  if (a === undefined && b === undefined) return false;
  if (a === undefined || b === undefined) return true;
  return floatNe(a, b);
}

function isPointerProtected(manualSet: ReadonlySet<string>, ptr: string): boolean {
  if (manualSet.has(ptr)) return true;
  for (const prefix of manualSet) {
    const trimmed = prefix.replace(/\/+$/, "");
    if (
      trimmed.length > 0 &&
      ptr.length > trimmed.length &&
      ptr.startsWith(trimmed) &&
      ptr.charCodeAt(trimmed.length) === 47
    ) {
      return true;
    }
  }
  return false;
}

interface ValidatedClaimContext {
  cardMap: Map<string, ExemplarSourceStyleCard>;
  resolvedPrimaries: Array<string | undefined>;
  rolesBySource: Map<string, string[]>;
  primaryContentOwnerBySource: Record<string, string>;
}

function validateSubmissionInternal(
  pool: ExemplarStylePool,
  submission: StyleClaimSubmission
): ValidatedClaimContext {
  const cardMap = new Map<string, ExemplarSourceStyleCard>();
  for (const card of pool.cards) {
    if (!card.sourceStyleId.trim()) {
      throw new Error("范文样式池包含空的 sourceStyleId");
    }
    if (cardMap.has(card.sourceStyleId)) {
      throw new Error(`范文样式池存在重复的 sourceStyleId: ${card.sourceStyleId}`);
    }
    cardMap.set(card.sourceStyleId, card);
  }

  const seenRoles = new Set<string>();
  const resolvedPrimaries: Array<string | undefined> = [];
  const rolesBySource = new Map<string, string[]>();

  for (const assignment of submission.assignments) {
    const { role } = assignment;
    if (!isCanonicalRole(role)) {
      throw new Error(`未知的认领角色: ${role}`);
    }
    if (seenRoles.has(role)) {
      throw new Error(`角色认领提交存在重复条目: ${role}`);
    }
    seenRoles.add(role);

    if (assignment.sourceStyleIds.length === 0) {
      if (
        assignment.primarySourceStyleId !== undefined &&
        assignment.primarySourceStyleId.trim().length > 0
      ) {
        throw new Error(
          `角色 ${role} 未选择源样式，不能指定 primarySourceStyleId`
        );
      }
      resolvedPrimaries.push(undefined);
      continue;
    }

    const seenSourcesInRole = new Set<string>();
    for (const sid of assignment.sourceStyleIds) {
      if (seenSourcesInRole.has(sid)) {
        throw new Error(`角色 ${role} 包含重复的源样式 ID: ${sid}`);
      }
      seenSourcesInRole.add(sid);
      if (!cardMap.has(sid)) {
        throw new Error(`角色 ${role} 引用了未知源样式 ID: ${sid}`);
      }
      const list = rolesBySource.get(sid);
      if (list) {
        list.push(role);
      } else {
        rolesBySource.set(sid, [role]);
      }
    }

    let primaryId: string;
    if (assignment.sourceStyleIds.length === 1) {
      const only = assignment.sourceStyleIds[0];
      const trimmed = assignment.primarySourceStyleId?.trim();
      if (trimmed && trimmed !== only) {
        throw new Error(
          `角色 ${role} 的 primarySourceStyleId (${trimmed}) 与所选源样式 (${only}) 不匹配`
        );
      }
      primaryId = only;
    } else {
      const pid = assignment.primarySourceStyleId?.trim();
      if (!pid) {
        throw new Error(
          `角色 ${role} 合并了多个源样式，必须显式指定唯一主外观 primarySourceStyleId`
        );
      }
      if (!assignment.sourceStyleIds.includes(pid)) {
        throw new Error(
          `角色 ${role} 的主外观 primarySourceStyleId (${pid}) 不在已认领源样式列表中`
        );
      }
      primaryId = pid;
    }
    resolvedPrimaries.push(primaryId);
  }

  if (submission.primaryContentOwnerBySource) {
    for (const [sid, ownerRole] of Object.entries(
      submission.primaryContentOwnerBySource
    )) {
      if (!cardMap.has(sid)) {
        throw new Error(`内容归属映射引用了未知源样式 ID: ${sid}`);
      }
      if (!isCanonicalRole(ownerRole)) {
        throw new Error(`源样式 ${sid} 的内容归属角色无效: ${ownerRole}`);
      }
      const assigned = rolesBySource.get(sid);
      if (!assigned || !assigned.includes(ownerRole)) {
        throw new Error(
          `源样式 ${sid} 的内容归属角色 (${ownerRole}) 必须是已指派该样式的角色之一`
        );
      }
    }
  }

  const primaryContentOwnerBySource: Record<string, string> = {};
  const sortedSourceEntries = [...rolesBySource.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  for (const [sid, roles] of sortedSourceEntries) {
    if (roles.length >= 2) {
      const explicit = submission.primaryContentOwnerBySource?.[sid];
      primaryContentOwnerBySource[sid] = explicit ?? roles[0];
    }
  }

  return {
    cardMap,
    resolvedPrimaries,
    rolesBySource,
    primaryContentOwnerBySource,
  };
}

function recordPointerUpdate(
  ptr: string,
  preserveManual: boolean,
  manualSet: ReadonlySet<string>,
  updated: string[],
  preserved: string[]
): boolean {
  if (preserveManual && isPointerProtected(manualSet, ptr)) {
    preserved.push(ptr);
    return false;
  }
  updated.push(ptr);
  return true;
}

function applyTextSpecDiff(
  roleKey: string,
  current: TextStyleSpec,
  target: TextStyleSpec,
  preserveManual: boolean,
  manualSet: ReadonlySet<string>,
  updated: string[],
  preserved: string[]
): TextStyleSpec {
  const next = deepClone(current);

  const syncEq = <K extends keyof TextStyleSpec>(field: K) => {
    const curVal = current[field];
    const tgtVal = target[field];
    if (curVal !== tgtVal) {
      const ptr = `/typography/${roleKey}/${String(field)}`;
      if (recordPointerUpdate(ptr, preserveManual, manualSet, updated, preserved)) {
        if (tgtVal === undefined) {
          delete next[field];
        } else {
          next[field] = tgtVal;
        }
      }
    }
  };

  const syncFloat = (
    field:
      | "sizePt"
      | "lineSpacingValue"
      | "spaceBeforePt"
      | "spaceAfterPt"
      | "firstLineIndentChars"
  ) => {
    if (floatNe(current[field], target[field])) {
      const ptr = `/typography/${roleKey}/${field}`;
      if (recordPointerUpdate(ptr, preserveManual, manualSet, updated, preserved)) {
        next[field] = target[field];
      }
    }
  };

  syncEq("fontZh");
  syncEq("fontEn");
  syncFloat("sizePt");
  syncEq("bold");
  syncEq("italic");
  syncEq("color");
  syncEq("align");
  syncEq("lineSpacingRule");
  syncFloat("lineSpacingValue");
  syncFloat("spaceBeforePt");
  syncFloat("spaceAfterPt");
  syncFloat("firstLineIndentChars");
  syncEq("keepWithNext");
  syncEq("borderBottom");
  syncEq("backgroundColor");

  return next;
}

function buildPlanAndDraft(
  currentDraft: StyleProfile,
  pool: ExemplarStylePool,
  submission: StyleClaimSubmission,
  manualOverridePointers: readonly string[],
  existingRoleMap?: DotxRoleMap
): { plan: StyleClaimPlan; profile: StyleProfile; roleMap: DotxRoleMap } {
  const ctx = validateSubmissionInternal(pool, submission);
  const preserveManual = submission.mode === "preserveManual";
  const manualSet = new Set(
    manualOverridePointers.map((s) => s.trim()).filter(Boolean)
  );

  const nextProfile = deepClone(currentDraft);
  const nextRoleMap: DotxRoleMap = existingRoleMap ? deepClone(existingRoleMap) : {};
  const aliases: Record<string, string[]> = nextRoleMap.roleAliases
    ? { ...nextRoleMap.roleAliases }
    : {};
  delete nextRoleMap.roleAliases;
  delete nextRoleMap.primaryContentOwners;

  const roleItems: StyleClaimRolePlanItem[] = [];
  const updatedRoles: string[] = [];
  const preservedManualRoles: string[] = [];

  for (let idx = 0; idx < submission.assignments.length; idx++) {
    const assignment = submission.assignments[idx];
    const role = assignment.role as CanonicalClaimRole;
    const primaryId = ctx.resolvedPrimaries[idx];

    if (primaryId === undefined) {
      setRoleMapSlot(nextRoleMap, role, undefined);
      delete aliases[role];
      roleItems.push({
        role,
        action: "preset_fallback",
        mergedSourceStyleIds: [],
        isOneToManyDerived: false,
        presetFallback: true,
        updatedPointers: [],
        preservedManualPointers: [],
      });
      continue;
    }

    const primaryCard = ctx.cardMap.get(primaryId);
    if (!primaryCard) {
      throw new Error(`缺少主外观源样式卡片: ${primaryId}`);
    }

    const isOneToManyDerived = assignment.sourceStyleIds.some(
      (sid) => (ctx.rolesBySource.get(sid)?.length ?? 0) >= 2
    );

    const targetSpec = deepClone(primaryCard.previewSpec);
    const updatedPointers: string[] = [];
    const preservedManualPointers: string[] = [];

    const roleKey = typographyRoleKey(role);
    if (roleKey !== null) {
      nextProfile.typography[roleKey] = applyTextSpecDiff(
        roleKey,
        currentDraft.typography[roleKey],
        targetSpec,
        preserveManual,
        manualSet,
        updatedPointers,
        preservedManualPointers
      );

      if (role === "body") {
        if (
          currentDraft.colors.text !== targetSpec.color &&
          recordPointerUpdate(
            "/colors/text",
            preserveManual,
            manualSet,
            updatedPointers,
            preservedManualPointers
          )
        ) {
          nextProfile.colors.text = targetSpec.color;
        }
      } else if (role === "quote") {
        if (
          targetSpec.backgroundColor !== undefined &&
          currentDraft.colors.calloutBg !== targetSpec.backgroundColor &&
          recordPointerUpdate(
            "/colors/calloutBg",
            preserveManual,
            manualSet,
            updatedPointers,
            preservedManualPointers
          )
        ) {
          nextProfile.colors.calloutBg = targetSpec.backgroundColor;
        }
      } else if (role === "tableHeader") {
        if (
          currentDraft.table.headerTextColor !== targetSpec.color &&
          recordPointerUpdate(
            "/table/headerTextColor",
            preserveManual,
            manualSet,
            updatedPointers,
            preservedManualPointers
          )
        ) {
          nextProfile.table.headerTextColor = targetSpec.color;
        }
        const bg = primaryCard.headerBg ?? targetSpec.backgroundColor;
        if (bg !== undefined) {
          if (
            currentDraft.table.headerBg !== bg &&
            recordPointerUpdate(
              "/table/headerBg",
              preserveManual,
              manualSet,
              updatedPointers,
              preservedManualPointers
            )
          ) {
            nextProfile.table.headerBg = bg;
          }
          if (
            currentDraft.colors.tableHeaderBg !== bg &&
            recordPointerUpdate(
              "/colors/tableHeaderBg",
              preserveManual,
              manualSet,
              updatedPointers,
              preservedManualPointers
            )
          ) {
            nextProfile.colors.tableHeaderBg = bg;
          }
        }
      }

      if (role === "tableHeader" || role === "tableBody") {
        const mappedId = primaryCard.wordStyleId ?? primaryCard.sourceStyleId;
        setRoleMapSlot(nextRoleMap, role, mappedId);
        if (
          primaryCard.wordStyleId !== undefined &&
          (primaryCard.sourceKind === "tableHeader" ||
            primaryCard.sourceKind === "tableBody") &&
          (nextRoleMap.table === undefined || role === "tableBody")
        ) {
          nextRoleMap.table = primaryCard.wordStyleId;
        }
      } else {
        setRoleMapSlot(nextRoleMap, role, primaryCard.wordStyleId);
      }
    } else if (role === "headerFooter") {
      const zh = targetSpec.fontZh.trim();
      const en = targetSpec.fontEn.trim();
      const targetFont = zh.length > 0 ? zh : en.length > 0 ? en : undefined;
      if (
        targetFont !== undefined &&
        currentDraft.headerFooter.pageNumberFont !== targetFont &&
        recordPointerUpdate(
          "/headerFooter/pageNumberFont",
          preserveManual,
          manualSet,
          updatedPointers,
          preservedManualPointers
        )
      ) {
        nextProfile.headerFooter.pageNumberFont = targetFont;
      }
      if (Number.isFinite(targetSpec.sizePt) && targetSpec.sizePt > 0) {
        if (
          optFloatNe(currentDraft.headerFooter.pageNumberSizePt, targetSpec.sizePt) &&
          recordPointerUpdate(
            "/headerFooter/pageNumberSizePt",
            preserveManual,
            manualSet,
            updatedPointers,
            preservedManualPointers
          )
        ) {
          nextProfile.headerFooter.pageNumberSizePt = targetSpec.sizePt;
        }
      }
      setRoleMapSlot(
        nextRoleMap,
        role,
        primaryCard.wordStyleId ?? primaryCard.sourceStyleId
      );
    }

    if (assignment.sourceStyleIds.length >= 2) {
      const mergedIds: string[] = [];
      const seenAlias = new Set<string>();
      for (const sid of assignment.sourceStyleIds) {
        const card = ctx.cardMap.get(sid);
        if (card) {
          const alias = card.wordStyleId ?? card.sourceStyleId;
          if (!seenAlias.has(alias)) {
            seenAlias.add(alias);
            mergedIds.push(alias);
          }
        }
      }
      aliases[role] = mergedIds;
    } else {
      delete aliases[role];
    }

    const action =
      updatedPointers.length > 0 && preservedManualPointers.length === 0
        ? "update"
        : updatedPointers.length > 0 && preservedManualPointers.length > 0
          ? "partial_preserve_manual"
          : updatedPointers.length === 0 && preservedManualPointers.length > 0
            ? "preserve_manual_all"
            : "unchanged";

    if (updatedPointers.length > 0) {
      updatedRoles.push(role);
    }
    if (preservedManualPointers.length > 0) {
      preservedManualRoles.push(role);
    }

    roleItems.push({
      role,
      action,
      primarySourceStyleId: primaryId,
      mergedSourceStyleIds: [...assignment.sourceStyleIds],
      isOneToManyDerived,
      presetFallback: false,
      updatedPointers,
      preservedManualPointers,
    });
  }

  if (Object.keys(aliases).length > 0) {
    nextRoleMap.roleAliases = aliases;
  }
  if (Object.keys(ctx.primaryContentOwnerBySource).length > 0) {
    nextRoleMap.primaryContentOwners = { ...ctx.primaryContentOwnerBySource };
  }

  const plan: StyleClaimPlan = {
    mode: submission.mode,
    willUpdateCount: updatedRoles.length,
    willPreserveManualCount: preservedManualRoles.length,
    updatedRoles,
    preservedManualRoles,
    roleItems,
    primaryContentOwnerBySource: ctx.primaryContentOwnerBySource,
  };

  return { plan, profile: nextProfile, roleMap: nextRoleMap };
}

export function validateStyleClaimSubmission(
  pool: ExemplarStylePool,
  submission: StyleClaimSubmission
): void {
  validateSubmissionInternal(pool, submission);
}

export function planStyleClaim(request: StyleClaimPlanRequest): StyleClaimPlan {
  return buildPlanAndDraft(
    request.currentDraft,
    request.pool,
    request.submission,
    request.manualOverridePointers
  ).plan;
}

export function applyStyleClaim(
  request: StyleClaimApplyRequest
): StyleClaimApplyResult {
  const { plan, profile, roleMap } = buildPlanAndDraft(
    request.currentDraft,
    request.pool,
    request.submission,
    request.manualOverridePointers,
    request.existingRoleMap
  );
  const validationErr = validateStyleProfile(profile);
  if (validationErr !== null) {
    throw new Error(validationErr);
  }
  return { profile, roleMap, plan };
}
