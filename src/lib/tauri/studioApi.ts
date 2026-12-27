import type { DirectFormatRequest, SourceFormatReport, SourceFormatRequest } from "../../types/sourceFormat";
import type { StudioDirectChanges } from "../../types/studioPageMap";
import { invoke } from "@tauri-apps/api/core";
import type {
  AttachExemplarAlignRequest,
  AttachExemplarAlignmentReport,
  DocxBodyStructureReport,
  OpenStudioDraftSessionRequest,
  OpenStudioLibrarySessionRequest,
  OpenStudioSourceRequest,
  StudioSourceSessionInfo,
  StudioLibrarySessionInfo,
  RenderStudioDraftPdfRequest,
  RenderStudioDraftPdfResult,
  StudioDraftSessionInfo,
  RenderStudioPagesRequest,
  StudioPagination,
  StudioRangeReply,
  StudioSourceRangeRequest,
  ConfirmStudioSourceRangeRequest,
  StudioSourceRangeReview,
  StudioRangeRequest,
} from "../../types/studioCompare";
import type {
  ApplyFixedZoneFieldRewritesRequest,
  BuiltinExemplarInfo,
  FixedZoneFieldRewriteReport,
  FixedZoneTextView,
  FixedZoneTextViewRequest,
  OdtplNetBudgetReport,
  OdtplNetBudgetRequest,
} from "../../types/style";

function cleanOpenSessionRequest(
  request: OpenStudioDraftSessionRequest
): OpenStudioDraftSessionRequest {
  const clean: OpenStudioDraftSessionRequest = {
    sourceFilePath: request.sourceFilePath,
    baseProfile: request.baseProfile,
  };
  if (request.sessionId !== undefined) clean.sessionId = request.sessionId;
  if (request.roleMap !== undefined) {
    clean.roleMap = request.roleMap;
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
    expectedFieldRevision: request.expectedFieldRevision,
    effectiveProfile: request.effectiveProfile,
    doc: request.doc,
  };
  if (request.roleMap !== undefined) clean.roleMap = request.roleMap;
  if (request.headingNumberingMode !== undefined) {
    clean.headingNumberingMode = request.headingNumberingMode;
  }
  if (request.zoneSelection !== undefined) {
    clean.zoneSelection = request.zoneSelection;
  }
  if (request.engine !== undefined) clean.engine = request.engine;
  if (request.timeoutMs !== undefined) clean.timeoutMs = request.timeoutMs;
  return clean;
}

export function openStudioDraftSession(request: OpenStudioSourceRequest): Promise<StudioSourceSessionInfo>;
export function openStudioDraftSession(request: OpenStudioLibrarySessionRequest): Promise<StudioLibrarySessionInfo>;
export function openStudioDraftSession(request: OpenStudioDraftSessionRequest): Promise<StudioDraftSessionInfo>;
export function openStudioDraftSession(
  request: OpenStudioDraftSessionRequest | OpenStudioLibrarySessionRequest | OpenStudioSourceRequest
): Promise<StudioSourceSessionInfo | StudioLibrarySessionInfo> {
  return invoke<StudioDraftSessionInfo | StudioLibrarySessionInfo>("open_studio_draft_session", {
    request: "templateId" in request ? {
      templateId: request.templateId,
      expectedRevision: request.expectedRevision,
      expectedShellHash: request.expectedShellHash,
    } : "sourceFirst" in request ? {
      sourceFirst: request.sourceFirst, sourceFilePath: request.sourceFilePath, baseProfile: request.baseProfile,
    } : cleanOpenSessionRequest(request),
  });
}

export async function renderStudioDraftPdf(
  request: RenderStudioDraftPdfRequest
): Promise<RenderStudioDraftPdfResult> {
  return invoke<RenderStudioDraftPdfResult>("render_studio_draft_pdf", {
    request: cleanRenderStudioDraftRequest(request),
  });
}

export async function renderStudioPages(
  request: RenderStudioPagesRequest
): Promise<StudioPagination> {
  return invoke<StudioPagination>("render_studio_pages", { request });
}

export function confirmStudioSourceRange(request: ConfirmStudioSourceRangeRequest): Promise<StudioDirectChanges> {
  return invoke<StudioDirectChanges>("confirm_studio_source_range", { request });
}

export function reviewStudioSourceRange(request: StudioSourceRangeRequest): Promise<StudioSourceRangeReview> {
  return invoke<StudioSourceRangeReview>("review_studio_source_range", { request });
}

export function discardStudioSourceRange(sessionId: string, fieldRevision: number, reviewId: string): Promise<void> {
  return invoke<void>("discard_studio_source_range", { sessionId, fieldRevision, reviewId });
}

export function reviewStudioRange(request: StudioRangeRequest): Promise<StudioRangeReply> {
  return invoke<StudioRangeReply>("review_studio_range", { request });
}

export async function inspectDocxBodyStructure(
  sourceFilePath: string
): Promise<DocxBodyStructureReport> {
  return invoke<DocxBodyStructureReport>("inspect_docx_body_structure", {
    sourceFilePath,
  });
}

export async function inspectStudioSourceFormat(
  request: SourceFormatRequest | DirectFormatRequest
): Promise<SourceFormatReport> {
  const { sessionId, target, paragraphIndex, runIndex } = request;
  return invoke<SourceFormatReport>("inspect_studio_source_format", {
    request: {
      sessionId,
      target,
      ...(paragraphIndex !== undefined ? { paragraphIndex } : {}),
      ...(runIndex !== undefined ? { runIndex } : {}),
    },
  });
}

export async function closeStudioDraftSession(
  sessionId: string
): Promise<boolean> {
  return invoke<boolean>("close_studio_draft_session", { sessionId });
}

function cleanFixedZoneTextViewRequest(
  request: FixedZoneTextViewRequest
): FixedZoneTextViewRequest {
  const clean: FixedZoneTextViewRequest = {};
  if (request.expectedFieldRevision !== undefined) clean.expectedFieldRevision = request.expectedFieldRevision;
  if (request.sessionId !== undefined) clean.sessionId = request.sessionId;
  if (request.sourceFilePath !== undefined) {
    clean.sourceFilePath = request.sourceFilePath;
  }
  if (request.zoneSelection !== undefined) {
    clean.zoneSelection = request.zoneSelection;
  }
  if (request.templateId !== undefined) clean.templateId = request.templateId;
  if (request.sourceOdPath !== undefined) {
    clean.sourceOdPath = request.sourceOdPath;
  }
  if (request.expectedShellHash !== undefined) {
    clean.expectedShellHash = request.expectedShellHash;
  }
  if (request.expectedRevision !== undefined) {
    clean.expectedRevision = request.expectedRevision;
  }
  return clean;
}

function cleanApplyFixedZoneFieldRewritesRequest(
  request: ApplyFixedZoneFieldRewritesRequest
): ApplyFixedZoneFieldRewritesRequest {
  const { sessionId, expectedFieldRevision, zoneSelection, ops, labels } = request;
  return {
    sessionId, expectedFieldRevision, ops, labels,
    ...(zoneSelection !== undefined ? { zoneSelection } : {}),
  };
}

export async function inspectFixedZoneTextView(
  request: FixedZoneTextViewRequest
): Promise<FixedZoneTextView> {
  return invoke<FixedZoneTextView>("inspect_fixed_zone_text_view", {
    request: cleanFixedZoneTextViewRequest(request),
  });
}

export async function applyFixedZoneFieldRewrites(
  request: ApplyFixedZoneFieldRewritesRequest
): Promise<FixedZoneFieldRewriteReport> {
  return invoke<FixedZoneFieldRewriteReport>(
    "apply_fixed_zone_field_rewrites",
    {
      request: cleanApplyFixedZoneFieldRewritesRequest(request),
    }
  );
}

function cleanOdtplNetBudgetRequest(
  request: OdtplNetBudgetRequest
): OdtplNetBudgetRequest {
  const clean: OdtplNetBudgetRequest = {};
  if (request.expectedFieldRevision !== undefined) clean.expectedFieldRevision = request.expectedFieldRevision;
  if (request.sessionId !== undefined) clean.sessionId = request.sessionId;
  if (request.sourceFilePath !== undefined) {
    clean.sourceFilePath = request.sourceFilePath;
  }
  if (request.templateId !== undefined) clean.templateId = request.templateId;
  if (request.zoneSelection !== undefined) {
    clean.zoneSelection = request.zoneSelection;
  }
  if (request.skeleton !== undefined) clean.skeleton = request.skeleton;
  return clean;
}

export async function estimateStudioNetBudget(
  request: OdtplNetBudgetRequest
): Promise<OdtplNetBudgetReport> {
  return invoke<OdtplNetBudgetReport>("estimate_studio_net_budget", {
    request: cleanOdtplNetBudgetRequest(request),
  });
}

export async function prepareBuiltinExemplarDocx(
  presetId: string
): Promise<BuiltinExemplarInfo> {
  return invoke<BuiltinExemplarInfo>("prepare_builtin_exemplar_docx", {
    presetId,
  });
}

function cleanAttachExemplarAlignRequest(
  request: AttachExemplarAlignRequest
): AttachExemplarAlignRequest {
  const clean: AttachExemplarAlignRequest = {
    sourceFilePath: request.sourceFilePath,
  };
  if (request.templateId !== undefined) clean.templateId = request.templateId;
  if (request.expectedShellHash !== undefined) {
    clean.expectedShellHash = request.expectedShellHash;
  }
  if (request.zoneSelection !== undefined) clean.zoneSelection = request.zoneSelection;
  if (request.currentDraft !== undefined) {
    clean.currentDraft = request.currentDraft;
  }
  if (
    request.manualOverridePointers !== undefined &&
    request.manualOverridePointers.length > 0
  ) {
    clean.manualOverridePointers = request.manualOverridePointers;
  }
  if (
    request.existingFieldKeys !== undefined &&
    request.existingFieldKeys.length > 0
  ) {
    clean.existingFieldKeys = request.existingFieldKeys;
  }
  return clean;
}

export async function alignAttachedExemplar(
  request: AttachExemplarAlignRequest
): Promise<AttachExemplarAlignmentReport> {
  return invoke<AttachExemplarAlignmentReport>("align_attached_exemplar", {
    request: cleanAttachExemplarAlignRequest(request),
  });
}
