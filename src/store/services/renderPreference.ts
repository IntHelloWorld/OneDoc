import type { RenderEnginePreference } from "../../types/document";

export const STORAGE_RENDER_ENGINE_KEY = "onedoc.renderEnginePreference.v1";

/**
 * Validates persisted render engine preference values, falling back to `"auto"`.
 */
export function parseRenderEnginePreference(
  raw: unknown
): RenderEnginePreference {
  if (
    raw === "auto" ||
    raw === "word" ||
    raw === "wps" ||
    raw === "libreOffice"
  ) {
    return raw;
  }
  return "auto";
}

/**
 * Loads the user's preferred truth-render engine from `localStorage`.
 */
export function loadRenderEnginePreference(): RenderEnginePreference {
  try {
    return parseRenderEnginePreference(
      localStorage.getItem(STORAGE_RENDER_ENGINE_KEY)
    );
  } catch {
    return "auto";
  }
}

/**
 * Persists the user's preferred truth-render engine to `localStorage`.
 */
export function persistRenderEnginePreference(
  pref: RenderEnginePreference
): void {
  try {
    localStorage.setItem(STORAGE_RENDER_ENGINE_KEY, pref);
  } catch {
    // ignore storage errors
  }
}
