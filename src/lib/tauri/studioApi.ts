import { invoke } from "@tauri-apps/api/core";
import type {
  DocxBodyStructureReport,
  OpenStudioDraftSessionRequest,
  RenderStudioDraftPdfRequest,
  RenderStudioDraftPdfResult,
  StudioDraftSessionInfo,
} from "../../types/studioCompare";

function cleanOpenSessionRequest(
  request: OpenStudioDraftSessionRequest
): OpenStudioDraftSessionRequest {
  const clean: OpenStudioDraftSessionRequest = {
    sourceFilePath: request.sourceFilePath,
  };
  if (request.sessionId !== undefined) clean.sessionId = request.sessionId;
  if (request.baseProfile !== undefined) {
    clean.baseProfile = request.baseProfile;
  }
  if (request.roleOverrides !== undefined) {
    clean.roleOverrides = request.roleOverrides;
  }
  if (request.zoneSelection !== undefined) {
    clean.zoneSelection = request.zoneSelection;
  }
  return clean;
}

function cleanRenderStudioDraftRequest(
  request: RenderStudioDraftPdfRequest
): RenderStudioDraftPdfRequest {
  const clean: RenderStudioDraftPdfRequest = {
    sessionId: request.sessionId,
    revision: request.revision,
    effectiveProfile: request.effectiveProfile,
  };
  if (request.roleMap !== undefined) clean.roleMap = request.roleMap;
  if (request.headingNumberingMode !== undefined) {
    clean.headingNumberingMode = request.headingNumberingMode;
  }
  if (request.doc !== undefined) clean.doc = request.doc;
  if (request.zoneSelection !== undefined) {
    clean.zoneSelection = request.zoneSelection;
  }
  if (request.previewScope !== undefined) {
    clean.previewScope = request.previewScope;
  }
  if (request.engine !== undefined) clean.engine = request.engine;
  if (request.timeoutMs !== undefined) clean.timeoutMs = request.timeoutMs;
  return clean;
}

export async function openStudioDraftSession(
  request: OpenStudioDraftSessionRequest
): Promise<StudioDraftSessionInfo> {
  return invoke<StudioDraftSessionInfo>("open_studio_draft_session", {
    request: cleanOpenSessionRequest(request),
  });
}

export async function renderStudioDraftPdf(
  request: RenderStudioDraftPdfRequest
): Promise<RenderStudioDraftPdfResult> {
  return invoke<RenderStudioDraftPdfResult>("render_studio_draft_pdf", {
    request: cleanRenderStudioDraftRequest(request),
  });
}

export async function inspectDocxBodyStructure(
  sourceFilePath: string
): Promise<DocxBodyStructureReport> {
  return invoke<DocxBodyStructureReport>("inspect_docx_body_structure", {
    sourceFilePath,
  });
}

export async function closeStudioDraftSession(
  sessionId: string
): Promise<boolean> {
  return invoke<boolean>("close_studio_draft_session", { sessionId });
}
