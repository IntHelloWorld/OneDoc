import { create } from "zustand";
import type { StyleProfile } from "../types/style";
import { createInitialDocumentBundle } from "./services/documentHelpers";
import { retireMultiBody } from "./services/multiBodySession";
import {
  DEFAULT_PROVIDER_CONFIG,
  createWorkspaceRuntimeContext,
} from "./services/workspaceHelpers";
import { createAgentSlice } from "./slices/agentSlice";
import { createDiffSlice } from "./slices/diffSlice";
import { createDocumentSlice } from "./slices/documentSlice";
import { createLintAndExportSlice } from "./slices/lintAndExportSlice";
import { createStyleSlice } from "./slices/styleSlice";
import { createUiSlice } from "./slices/uiSlice";
import { createWorkspaceSlice } from "./slices/workspaceSlice";
import type {
  AppState,
  OdRecoveryDraft,
  OpenFileNodeOptions,
  PendingStyleAnalysis,
  TemplateStudioContext,
  TemplateStudioMode,
  TemplateStudioTab,
  TemplateUpgradeBanner,
  ToastNotice,
} from "./types";

export { DEFAULT_PROVIDER_CONFIG };
export type {
  AppState,
  OdRecoveryDraft,
  OpenFileNodeOptions,
  PendingStyleAnalysis,
  TemplateStudioContext,
  TemplateStudioMode,
  TemplateStudioTab,
  TemplateUpgradeBanner,
  ToastNotice,
};

const initialBundle = createInitialDocumentBundle();

export const useAppStore = create<AppState>((set, get) => {
  const workspaceCtx = createWorkspaceRuntimeContext(set, get);
  return {
    ...createWorkspaceSlice(set, get, workspaceCtx),
    ...createDocumentSlice(set, get, workspaceCtx, initialBundle),
    ...createStyleSlice(set, get, workspaceCtx, {
      initialStyleId: initialBundle.initialDoc.styleProfileId,
      initialTemplateSnapshot: initialBundle.initialTemplateSnapshot,
    }),
    ...createDiffSlice(set, get, workspaceCtx),
    ...createLintAndExportSlice(set, get),
    ...createAgentSlice(set, get),
    ...createUiSlice(set, get),
  };
});

useAppStore.subscribe(retireMultiBody);

/** Atomic selector for the active effective style profile. */
export const selectActiveStyle = (state: AppState): StyleProfile =>
  state.effectiveStyle;

/** Convenience React hook subscribing directly to `effectiveStyle`. */
export function useActiveStyle(): StyleProfile {
  return useAppStore(selectActiveStyle);
}
