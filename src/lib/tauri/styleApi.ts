import { invoke } from "@tauri-apps/api/core";
import type {
  DocxStyleAnalysis,
  DotxTemplateEntry,
  ExtractedStyleResult,
  SaveAsTemplateRequest,
  StudioTemplateSaveRequest,
  StudioTemplateSaveResult,
  StyleClaimApplyRequest,
  StyleClaimApplyResult,
  StyleClaimPlan,
  StyleClaimPlanRequest,
  StyleProfile,
  TemplateEditCopySessionInfo,
  TemplateLeakAuditReport,
  TemplateLeakAuditRequest,
  TemplateReloadDiff,
  TemplateSkeleton,
  TemplateSnippet,
} from "../../types/style";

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

export async function planStyleClaim(
  request: StyleClaimPlanRequest
): Promise<StyleClaimPlan> {
  return invoke<StyleClaimPlan>("plan_style_claim", { request });
}

export async function applyStyleClaim(
  request: StyleClaimApplyRequest
): Promise<StyleClaimApplyResult> {
  return invoke<StyleClaimApplyResult>("apply_style_claim", { request });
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
  mode: "native" | "suppress" | "none",
  expectedRevision?: string
): Promise<DotxTemplateEntry> {
  return invoke<DotxTemplateEntry>("update_dotx_heading_numbering_mode", {
    templateId,
    mode,
    ...(expectedRevision !== undefined ? { expectedRevision } : {}),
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
  applyToLibrary = true,
  expectedBaseRevision?: string
): Promise<DotxTemplateEntry> {
  return invoke<DotxTemplateEntry>("commit_dotx_upgrade", {
    sessionId,
    candidateToken,
    expectedBaseShellHash,
    applyToLibrary,
    ...(expectedBaseRevision !== undefined ? { expectedBaseRevision } : {}),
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
  expectedRevision?: string;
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
    ...(params.expectedRevision !== undefined
      ? { expectedRevision: params.expectedRevision }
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

export async function auditDotxTemplateLeak(
  request: TemplateLeakAuditRequest
): Promise<TemplateLeakAuditReport> {
  return invoke<TemplateLeakAuditReport>("audit_dotx_template_leak", {
    request,
  });
}

export async function saveStudioTemplate(
  request: StudioTemplateSaveRequest
): Promise<StudioTemplateSaveResult> {
  return invoke<StudioTemplateSaveResult>("save_studio_template", {
    request,
  });
}

export async function exportOdtplTemplate(params: {
  templateId: string;
  outputPath: string;
  expectedRevision?: string;
  profileOverride?: StyleProfile;
  stripMetadata?: boolean;
}): Promise<string> {
  return invoke<string>("export_odtpl_template", {
    templateId: params.templateId,
    outputPath: params.outputPath,
    ...(params.expectedRevision !== undefined
      ? { expectedRevision: params.expectedRevision }
      : {}),
    ...(params.profileOverride !== undefined
      ? { profileOverride: params.profileOverride }
      : {}),
    ...(params.stripMetadata !== undefined
      ? { stripMetadata: params.stripMetadata }
      : {}),
  });
}
