import { useEffect, useMemo, useRef, useState } from "react";
import {
  BUILTIN_STYLE_PRESETS,
  DEFAULT_UNNUMBERED_TITLES,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import {
  computeHeadingNumbers,
  detectManualHeadingPrefixes,
  planSolidifyHeadingNumbers,
  resolveNumberingSchemeId,
  type ComputedHeadingDisplay,
  type ManualPrefixDetectionResult,
} from "../../lib/numbering";
import {
  diffStyleToOverrides,
  getStylePointerLabel,
  validateStyleProfile,
} from "../../lib/style";
import { hasSharedStyleOverridesForFixedZones } from "../../lib/templateFields";
import { useAppStore } from "../../store/useAppStore";
import type {
  HeadingNumbering,
  HeadingNumberingSchemeId,
  StyleProfile,
  TextStyleSpec,
} from "../../types/style";
import {
  IDENTITY_OVERRIDE_POINTERS,
  SAMPLE_OUTLINE_BLOCKS,
  SPECIMEN_HEADING_BLOCKS,
  buildAddedUnnumberedTitles,
  buildMigrationPromptMeta,
  buildSelectNumberingScheme,
  buildToggleNumberingEnabled,
  collectDraftTemplateColors,
  resolveStatusBadge,
  type LevelPatternKey,
  type NumberingLevelMeta,
  type StudioTab,
  type TypographyRole,
} from "./styleStudioHelpers";
import { useStyleStudioActions } from "./useStyleStudioActions";

/**
 * Mounted ONLY while `styleStudioOpen === true` (Mount-Gated by `StyleStudioModal`).
 * Initializes a fresh sandbox snapshot on mount so closed state incurs zero subscriptions
 * or derivations and cancelling never mutates the background document.
 */
export function useStyleStudioDraft() {
  const setOpen = useAppStore((s) => s.setStyleStudioOpen);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const customStyles = useAppStore((s) => s.customStyles);
  const dotxTemplates = useAppStore((s) => s.dotxTemplates);
  const activeNativeTemplate = useAppStore((s) => s.activeNativeTemplate);
  const pendingDoubleNumbering = useAppStore((s) => s.pendingDoubleNumbering);
  const resolveDoubleNumberingChoice = useAppStore(
    (s) => s.resolveDoubleNumberingChoice
  );
  const clearPendingDoubleNumbering = useAppStore(
    (s) => s.clearPendingDoubleNumbering
  );
  const pendingStyleAnalysis = useAppStore((s) => s.pendingStyleAnalysis);
  const activeFileKind = useAppStore((s) => s.activeFileKind);
  const activeDoc = useAppStore((s) => s.document);

  const [initialActiveStyle] = useState<StyleProfile>(() =>
    cloneStyleProfile(useAppStore.getState().effectiveStyle)
  );
  const [baseTemplate, setBaseTemplate] = useState<StyleProfile>(() =>
    cloneStyleProfile(useAppStore.getState().templateSnapshot)
  );
  const [draft, setDraft] = useState<StyleProfile>(() =>
    cloneStyleProfile(useAppStore.getState().effectiveStyle)
  );
  const [isNewDraft, setIsNewDraft] = useState(false);
  const [switchedTemplateId, setSwitchedTemplateId] = useState<string | null>(
    null
  );
  const [draftResetSeq, setDraftResetSeq] = useState(0);

  const [tab, setTab] = useState<StudioTab>("typography");
  const [role, setRole] = useState<TypographyRole>("body");

  const [headingMigrationChoice, setHeadingMigrationChoice] = useState<
    "apply" | "skip" | null
  >(null);
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);
  const [pendingSubmitAction, setPendingSubmitAction] = useState<
    "apply_doc" | "save_ods" | null
  >(null);

  const lastActiveSchemeRef = useRef<HeadingNumberingSchemeId>(
    (() => {
      const resolved = resolveNumberingSchemeId(initialActiveStyle.numbering);
      return resolved !== "none" ? resolved : "custom";
    })()
  );
  const lastLevelPatternsRef = useRef<Partial<Record<LevelPatternKey, string>>>(
    {}
  );
  const prevAnalysisModeRef = useRef<"extract" | "convert" | null>(
    pendingStyleAnalysis?.mode ?? null
  );
  const customIdsBeforeExtractRef = useRef<Set<string>>(new Set());

  const syncModalDraftSelection = (
    nextBase: StyleProfile,
    nextDraft: StyleProfile,
    opts: { isNew: boolean; switchedId: string | null }
  ) => {
    setBaseTemplate(cloneStyleProfile(nextBase));
    setDraft(cloneStyleProfile(nextDraft));
    setIsNewDraft(opts.isNew);
    setSwitchedTemplateId(opts.switchedId);
    setHeadingMigrationChoice(null);
    setDraftResetSeq((n) => n + 1);
    lastLevelPatternsRef.current = {};
    const resolved = resolveNumberingSchemeId(nextDraft.numbering);
    if (resolved !== "none") {
      lastActiveSchemeRef.current = resolved;
    }
  };

  // If user ran DOCX extraction from inside StyleStudioModal and confirmed it in StyleRoleMappingModal,
  // load the newly installed .ods into the modal draft preview (still without mutating main doc).
  useEffect(() => {
    const prevMode = prevAnalysisModeRef.current;
    const curMode = pendingStyleAnalysis?.mode ?? null;
    if (curMode === "extract" && prevMode !== "extract") {
      customIdsBeforeExtractRef.current = new Set(
        customStyles.map((s) => s.id)
      );
    } else if (prevMode === "extract" && curMode === null) {
      const added = customStyles.find(
        (s) => !customIdsBeforeExtractRef.current.has(s.id)
      );
      if (added) {
        syncModalDraftSelection(added, added, {
          isNew: false,
          switchedId: added.id,
        });
      }
    }
    prevAnalysisModeRef.current = curMode;
  }, [pendingStyleAnalysis, customStyles]);

  const templateColors = useMemo(
    () => collectDraftTemplateColors(draft),
    [draft]
  );

  const sampleOutlineNumbers = useMemo(
    () => computeHeadingNumbers(SAMPLE_OUTLINE_BLOCKS, draft.numbering),
    [draft.numbering]
  );

  const specimenHeadingNumbers = useMemo(
    () => computeHeadingNumbers(SPECIMEN_HEADING_BLOCKS, draft.numbering),
    [draft.numbering]
  );

  const transitionDirection: "disable" | "enable" | null = useMemo(() => {
    if (activeFileKind !== "od") return null;
    const initialEnabled = initialActiveStyle.numbering.enabled;
    const draftEnabled = draft.numbering.enabled;
    if (initialEnabled && !draftEnabled) return "disable";
    if (!initialEnabled && draftEnabled) return "enable";
    return null;
  }, [
    activeFileKind,
    initialActiveStyle.numbering.enabled,
    draft.numbering.enabled,
  ]);

  useEffect(() => {
    setHeadingMigrationChoice(null);
    setConfirmModalOpen(false);
    setPendingSubmitAction(null);
  }, [transitionDirection]);

  const solidifyPlan = useMemo(() => {
    if (transitionDirection !== "disable") {
      return {
        count: 0,
        samples: [] as { id: string; before: string; after: string }[],
        displayMap: new Map<string, ComputedHeadingDisplay>(),
      };
    }
    return planSolidifyHeadingNumbers(
      activeDoc.blocks,
      initialActiveStyle.numbering
    );
  }, [transitionDirection, activeDoc.blocks, initialActiveStyle.numbering]);

  const stripPlan = useMemo<ManualPrefixDetectionResult>(() => {
    if (transitionDirection !== "enable") {
      return { count: 0, hitsById: new Map(), samples: [] };
    }
    return detectManualHeadingPrefixes(activeDoc.blocks, draft.numbering);
  }, [transitionDirection, activeDoc.blocks, draft.numbering]);

  const effectiveOverrideEntries = useMemo(() => {
    const raw = diffStyleToOverrides(baseTemplate, draft);
    return Object.entries(raw).filter(
      ([ptr, val]) => !IDENTITY_OVERRIDE_POINTERS.has(ptr) && val !== undefined
    );
  }, [baseTemplate, draft]);

  const overrideCount = effectiveOverrideEntries.length;

  const overrideTooltip = useMemo(() => {
    if (overrideCount === 0) return "";
    const labels = effectiveOverrideEntries
      .slice(0, 6)
      .map(([ptr]) => getStylePointerLabel(ptr));
    const suffix = overrideCount > 6 ? ` 等共 ${overrideCount} 项` : "";
    return `相对「${baseTemplate.name}」已微调：${labels.join("、")}${suffix}`;
  }, [effectiveOverrideEntries, overrideCount, baseTemplate.name]);

  const validationError = useMemo(() => validateStyleProfile(draft), [draft]);

  const migrationPromptMeta = useMemo(
    () => buildMigrationPromptMeta(transitionDirection, solidifyPlan, stripPlan),
    [transitionDirection, solidifyPlan, stripPlan]
  );

  const hasMigrationWork = migrationPromptMeta !== null;

  const isBuiltinBase = BUILTIN_STYLE_PRESETS.some(
    (b) => b.id === baseTemplate.id
  );
  const isInstalledCustomBase = customStyles.some(
    (s) => s.id === baseTemplate.id
  );
  const isInstalledCustomDraft =
    !isNewDraft && customStyles.some((s) => s.id === draft.id);
  const isBuiltinDraft =
    !isNewDraft && BUILTIN_STYLE_PRESETS.some((b) => b.id === draft.id);
  const hasEmbeddedSnapshotOnly =
    !BUILTIN_STYLE_PRESETS.some((b) => b.id === templateSnapshot.id) &&
    !customStyles.some((s) => s.id === templateSnapshot.id);
  const isPreviewingDifferentTemplate =
    switchedTemplateId !== null && switchedTemplateId !== templateSnapshot.id;
  const hasMetadataEdits =
    draft.name !== baseTemplate.name ||
    draft.description !== baseTemplate.description;
  const canResetToBase = overrideCount > 0 || (!isNewDraft && hasMetadataEdits);

  const statusBadge = resolveStatusBadge({
    isNewDraft,
    isInstalledCustomDraft,
    isBuiltinDraft,
  });

  const matchedDraftNativeTemplate = useMemo(() => {
    const byId = dotxTemplates.find(
      (d) => d.id === draft.id && d.sourceKind === "external_dotx"
    );
    if (byId) return byId;
    if (activeNativeTemplate && activeNativeTemplate.id === draft.id) {
      return activeNativeTemplate;
    }
    return null;
  }, [dotxTemplates, activeNativeTemplate, draft.id]);

  const hasFixedZoneStyleLinkage = useMemo(
    () => hasSharedStyleOverridesForFixedZones(matchedDraftNativeTemplate),
    [matchedDraftNativeTemplate]
  );

  const updateSpec = (patch: Partial<TextStyleSpec>) => {
    setDraft((prev) => ({
      ...prev,
      typography: {
        ...prev.typography,
        [role]: {
          ...prev.typography[role],
          ...patch,
        },
      },
    }));
  };

  const updateNumbering = (
    updater: (prev: HeadingNumbering) => HeadingNumbering
  ) => {
    setDraft((prev) => {
      const nextNum = updater(prev.numbering);
      const nextScheme = resolveNumberingSchemeId(nextNum);
      if (nextScheme !== "none") {
        lastActiveSchemeRef.current = nextScheme;
      }
      return {
        ...prev,
        numbering: nextNum,
      };
    });
  };

  const handleToggleNumberingEnabled = (enabled: boolean) => {
    updateNumbering((prev) => {
      const { next, nextLastActiveScheme } = buildToggleNumberingEnabled(
        prev,
        enabled,
        lastActiveSchemeRef.current
      );
      lastActiveSchemeRef.current = nextLastActiveScheme;
      return next;
    });
  };

  const handleSelectNumberingScheme = (schemeId: HeadingNumberingSchemeId) => {
    if (schemeId === "none") {
      handleToggleNumberingEnabled(false);
      return;
    }
    updateNumbering((prev) => buildSelectNumberingScheme(prev, schemeId));
  };

  const handleToggleLevelParticipate = (
    meta: NumberingLevelMeta,
    participate: boolean
  ) => {
    updateNumbering((prev) => {
      if (!participate) {
        if (prev[meta.key].trim()) {
          lastLevelPatternsRef.current[meta.key] = prev[meta.key];
        }
        return {
          ...prev,
          enabled: true,
          schemeId: "custom",
          [meta.key]: "",
        };
      }
      const restored =
        lastLevelPatternsRef.current[meta.key] || meta.defaultPattern;
      return {
        ...prev,
        enabled: true,
        schemeId: "custom",
        [meta.key]: restored,
      };
    });
  };

  const handleAddUnnumberedTitles = (rawText: string) => {
    updateNumbering(
      (prev) => buildAddedUnnumberedTitles(prev, rawText) ?? prev
    );
  };

  const handleRemoveUnnumberedTitle = (idxToRemove: number) => {
    updateNumbering((prev) => {
      const current = prev.unnumberedTitles ?? [...DEFAULT_UNNUMBERED_TITLES];
      return {
        ...prev,
        unnumberedTitles: current.filter((_, idx) => idx !== idxToRemove),
      };
    });
  };

  const handleResetUnnumberedTitles = () => {
    updateNumbering((prev) => ({
      ...prev,
      unnumberedTitles:
        baseTemplate.numbering.unnumberedTitles === undefined
          ? undefined
          : [...DEFAULT_UNNUMBERED_TITLES],
    }));
  };

  const handleSelectProfile = (p: StyleProfile, isLibraryTemplate: boolean) => {
    syncModalDraftSelection(p, p, {
      isNew: false,
      switchedId: isLibraryTemplate ? p.id : null,
    });
  };

  const handleCreateBlankCustom = () => {
    const next = cloneStyleProfile(draft);
    next.id = `custom-${Date.now().toString(36)}`;
    const cleanName = draft.name
      .replace(/\s*\(自定义\)$/, "")
      .replace(/\s*副本$/, "")
      .trim();
    next.name = `${cleanName || "自定义样式"} 副本`;
    next.category = "custom";
    setDraft(next);
    setIsNewDraft(true);
  };

  const handleResetToTemplateDefault = () => {
    const freshBase = cloneStyleProfile(baseTemplate);
    lastLevelPatternsRef.current = {};
    setHeadingMigrationChoice(null);
    setDraftResetSeq((n) => n + 1);
    const resolved = resolveNumberingSchemeId(freshBase.numbering);
    if (resolved !== "none") {
      lastActiveSchemeRef.current = resolved;
    }
    if (isNewDraft) {
      setDraft({
        ...freshBase,
        id: draft.id,
        name: draft.name,
        description: draft.description,
        category: "custom",
      });
    } else {
      setDraft(freshBase);
    }
  };

  const actions = useStyleStudioActions({
    baseTemplate,
    draft,
    setDraft,
    setBaseTemplate,
    isNewDraft,
    setIsNewDraft,
    switchedTemplateId,
    setSwitchedTemplateId,
    isInstalledCustomDraft,
    overrideCount,
    validationError,
    hasMigrationWork,
    transitionDirection,
    solidifyPlan,
    stripPlan,
    headingMigrationChoice,
    setHeadingMigrationChoice,
    setConfirmModalOpen,
    pendingSubmitAction,
    setPendingSubmitAction,
    syncModalDraftSelection,
    closeStudio: () => setOpen(false),
  });

  return {
    setOpen,
    templateSnapshot,
    customStyles,
    dotxTemplates,
    pendingDoubleNumbering,
    resolveDoubleNumberingChoice,
    clearPendingDoubleNumbering,
    pendingStyleAnalysis,
    baseTemplate,
    draft,
    setDraft,
    isNewDraft,
    switchedTemplateId,
    draftResetSeq,
    tab,
    setTab,
    role,
    setRole,
    headingMigrationChoice,
    setHeadingMigrationChoice,
    confirmModalOpen,
    templateColors,
    sampleOutlineNumbers,
    specimenHeadingNumbers,
    overrideCount,
    overrideTooltip,
    validationError,
    migrationPromptMeta,
    isBuiltinBase,
    isInstalledCustomBase,
    isInstalledCustomDraft,
    hasEmbeddedSnapshotOnly,
    isPreviewingDifferentTemplate,
    canResetToBase,
    statusBadge,
    matchedDraftNativeTemplate,
    hasFixedZoneStyleLinkage,
    updateSpec,
    updateNumbering,
    handleToggleNumberingEnabled,
    handleSelectNumberingScheme,
    handleToggleLevelParticipate,
    handleAddUnnumberedTitles,
    handleRemoveUnnumberedTitle,
    handleResetUnnumberedTitles,
    handleSelectProfile,
    handleCreateBlankCustom,
    handleResetToTemplateDefault,
    ...actions,
  };
}
