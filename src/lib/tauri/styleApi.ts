import { invoke } from "@tauri-apps/api/core";
import type {
  DocxStyleAnalysis,
  ExtractedStyleResult,
  StyleProfile,
} from "../../types/style";

export async function listInstalledStyles(): Promise<StyleProfile[]> {
  return invoke<StyleProfile[]>("list_installed_styles");
}

export async function saveInstalledStyle(
  profile: StyleProfile
): Promise<StyleProfile> {
  return invoke<StyleProfile>("save_installed_style", { profile });
}

export async function deleteInstalledStyle(styleId: string): Promise<boolean> {
  return invoke<boolean>("delete_installed_style", { styleId });
}

export async function exportStyleOds(
  profile: StyleProfile,
  targetPath: string
): Promise<string> {
  return invoke<string>("export_style_ods", { profile, targetPath });
}

export async function importStyleOds(
  sourcePath: string
): Promise<StyleProfile> {
  return invoke<StyleProfile>("import_style_ods", { sourcePath });
}

export async function migrateLegacyStyles(
  legacyProfiles: StyleProfile[],
  workspaceRoot?: string | null
): Promise<StyleProfile[]> {
  return invoke<StyleProfile[]>("migrate_legacy_styles", {
    legacyProfiles,
    workspaceRoot: workspaceRoot ?? null,
  });
}

export async function extractDocxStyleProfile(
  path: string,
  baseProfile: StyleProfile
): Promise<ExtractedStyleResult> {
  return invoke<ExtractedStyleResult>("extract_docx_style_profile", {
    path,
    baseProfile,
  });
}

export async function analyzeDocxStyles(
  path: string,
  baseProfile: StyleProfile
): Promise<DocxStyleAnalysis> {
  return invoke<DocxStyleAnalysis>("analyze_docx_styles", {
    path,
    baseProfile,
  });
}

export async function applyRoleMappingToProfile(
  analysis: DocxStyleAnalysis,
  mapping: Record<string, string>
): Promise<StyleProfile> {
  return invoke<StyleProfile>("apply_role_mapping_to_profile", {
    analysis,
    mapping,
  });
}
