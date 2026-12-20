import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  CancelRenderResult,
  RenderDocxPdfRequest,
  RenderDocxPdfResult,
  RenderEnginesStatus,
  RenderProgressEvent,
} from "../../types/document";

export const RENDER_PROGRESS_EVENT = "onedoc://render-progress";

function stripUndefinedFields(
  request: RenderDocxPdfRequest
): RenderDocxPdfRequest {
  const clean: RenderDocxPdfRequest = {
    docKey: request.docKey,
  };
  if (request.requestId !== undefined) clean.requestId = request.requestId;
  if (request.docxPath !== undefined) clean.docxPath = request.docxPath;
  if (request.doc !== undefined) clean.doc = request.doc;
  if (request.style !== undefined) clean.style = request.style;
  if (request.workspaceRoot !== undefined) {
    clean.workspaceRoot = request.workspaceRoot;
  }
  if (request.odPath !== undefined) clean.odPath = request.odPath;
  if (request.nativeTemplateId !== undefined) {
    clean.nativeTemplateId = request.nativeTemplateId;
  }
  if (request.nativeShellHash !== undefined) {
    clean.nativeShellHash = request.nativeShellHash;
  }
  if (request.nativeTemplateRevision !== undefined) {
    clean.nativeTemplateRevision = request.nativeTemplateRevision;
  }
  if (request.headingNumberingMode !== undefined) {
    clean.headingNumberingMode = request.headingNumberingMode;
  }
  if (request.markup !== undefined) clean.markup = request.markup;
  if (request.fields !== undefined) clean.fields = request.fields;
  if (request.engine !== undefined) clean.engine = request.engine;
  if (request.timeoutMs !== undefined) clean.timeoutMs = request.timeoutMs;
  return clean;
}

export async function renderDocxPdf(
  request: RenderDocxPdfRequest
): Promise<RenderDocxPdfResult> {
  return invoke<RenderDocxPdfResult>("render_docx_pdf", {
    request: stripUndefinedFields(request),
  });
}

export async function cancelRender(
  docKey: string,
  requestId?: number | null
): Promise<CancelRenderResult> {
  return invoke<CancelRenderResult>("cancel_render", {
    docKey,
    requestId: requestId ?? null,
  });
}

export async function getRenderEngines(): Promise<RenderEnginesStatus> {
  return invoke<RenderEnginesStatus>("get_render_engines");
}

export async function subscribeRenderProgress(
  handler: (event: RenderProgressEvent) => void
): Promise<UnlistenFn> {
  return listen<RenderProgressEvent>(RENDER_PROGRESS_EVENT, (ev) => {
    handler(ev.payload);
  });
}
