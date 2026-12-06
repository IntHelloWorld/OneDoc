import { invoke } from "@tauri-apps/api/core";
import type {
  DocxStyleAnalysis,
  DotxTemplateEntry,
  ExtractedStyleResult,
  SaveAsTemplateRequest,
  StyleProfile,
  TemplateEditCopySessionInfo,
  TemplateReloadDiff,
  TemplateSkeleton,
  TemplateSnippet,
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

export async function listDotxTemplates(): Promise<DotxTemplateEntry[]> {
  return invoke<DotxTemplateEntry[]>("list_dotx_templates");
}

export async function importDotxTemplate(
  sourcePath: string,
  nameOverride?: string | null
): Promise<DotxTemplateEntry> {
  return invoke<DotxTemplateEntry>("import_dotx_template", {
    sourcePath,
    nameOverride: nameOverride ?? null,
  });
}

export async function deleteDotxTemplate(
  templateId: string
): Promise<boolean> {
  return invoke<boolean>("delete_dotx_template", { templateId });
}

export async function installEmbeddedDotxFromOd(
  odPath: string,
  overwrite?: boolean
): Promise<DotxTemplateEntry> {
  return invoke<DotxTemplateEntry>("install_embedded_dotx_from_od", {
    odPath,
    overwrite: overwrite ?? null,
  });
}

export async function updateDotxHeadingNumberingMode(
  templateId: string,
  mode: "native" | "suppress" | "none"
): Promise<DotxTemplateEntry> {
  return invoke<DotxTemplateEntry>("update_dotx_heading_numbering_mode", {
    templateId,
    mode,
  });
}

export async function exportDotxEditCopy(
  templateId: string,
  opts?: {
    odPath?: string | null;
    expectedShellHash?: string;
    openExternally?: boolean;
  }
): Promise<TemplateEditCopySessionInfo> {
  return invoke<TemplateEditCopySessionInfo>("export_dotx_edit_copy", {
    templateId,
    ...(opts?.odPath !== undefined ? { odPath: opts.odPath } : {}),
    ...(opts?.expectedShellHash !== undefined
      ? { expectedShellHash: opts.expectedShellHash }
      : {}),
    ...(opts?.openExternally !== undefined
      ? { openExternally: opts.openExternally }
      : {}),
  });
}

export async function reloadDotxEditCopy(
  sessionId: string,
  currentDocFields?: Record<string, string>
): Promise<TemplateReloadDiff> {
  return invoke<TemplateReloadDiff>("reload_dotx_edit_copy", {
    sessionId,
    ...(currentDocFields !== undefined ? { currentDocFields } : {}),
  });
}

export async function commitDotxUpgrade(
  sessionId: string,
  candidateToken: string,
  expectedBaseShellHash: string,
  applyToLibrary = true
): Promise<DotxTemplateEntry> {
  return invoke<DotxTemplateEntry>("commit_dotx_upgrade", {
    sessionId,
    candidateToken,
    expectedBaseShellHash,
    applyToLibrary,
  });
}

export async function cancelDotxEditCopy(sessionId: string): Promise<boolean> {
  return invoke<boolean>("cancel_dotx_edit_copy", { sessionId });
}

export async function updateDotxTemplatePayload(params: {
  templateId: string;
  skeleton?: TemplateSkeleton;
  clearSkeleton?: boolean;
  snippets?: TemplateSnippet[];
  clearSnippets?: boolean;
}): Promise<DotxTemplateEntry> {
  return invoke<DotxTemplateEntry>("update_dotx_template_payload", {
    templateId: params.templateId,
    ...(params.skeleton !== undefined ? { skeleton: params.skeleton } : {}),
    ...(params.clearSkeleton !== undefined
      ? { clearSkeleton: params.clearSkeleton }
      : {}),
    ...(params.snippets !== undefined ? { snippets: params.snippets } : {}),
    ...(params.clearSnippets !== undefined
      ? { clearSnippets: params.clearSnippets }
      : {}),
  });
}

export async function saveDocumentAsDotxTemplate(
  request: SaveAsTemplateRequest
): Promise<DotxTemplateEntry> {
  return invoke<DotxTemplateEntry>("save_document_as_dotx_template", {
    request,
  });
}
