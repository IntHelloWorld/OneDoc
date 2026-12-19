import { formatEngineFullName } from "../../lib/renderDisplay";
import type {
  RenderDocxPdfResult,
  RenderEngineKind,
  RenderEnginePreference,
  RenderEnginesStatus,
} from "../../types/document";
import type { RenderStudioDraftPdfResult } from "../../types/studioCompare";

export function requirePreviewEngine(
  status: RenderEnginesStatus,
  preference: RenderEnginePreference
) {
  if (!status.available) {
    throw new Error(status.fallbackHint ?? "未检测到可用系统排版引擎");
  }
  if (status.circuitBroken) {
    throw new Error(status.circuitReason ?? "系统排版引擎暂时不可用");
  }
  if (preference !== "auto" && !status.engines.some((engine) => engine.kind === preference)) {
    throw new Error(`未检测到已选择的渲染引擎（${formatEngineFullName(preference)}）`);
  }
}

// The session IPC returns lower-case engine ids. Never infer a PDF's
// renderer from the engine preference or the discovery probe.
function actualEngine(id?: string): RenderEngineKind {
  switch (id?.toLowerCase()) {
    case "word":
      return "word";
    case "wps":
      return "wps";
    case "libreoffice":
      return "libreOffice";
    default:
      throw new Error("无法确认 PDF 的排版引擎");
  }
}

export function requirePreviewPdf(
  result: RenderDocxPdfResult | RenderStudioDraftPdfResult,
  preference: RenderEnginePreference
) {
  if (result.cancelled || result.superseded) {
    throw new Error("本次预览已取消，请重新更新预览");
  }
  if (!result.ok || !result.pdfPath || result.degradedToApprox) {
    throw new Error(result.error ?? "未能生成预览 PDF");
  }
  const engine = actualEngine(result.engine);
  if (preference !== "auto" && preference !== engine) {
    throw new Error(
      `预览引擎与所选引擎不一致（${formatEngineFullName(engine)} / ${formatEngineFullName(preference)}）`
    );
  }
  const pages = result.pages && result.pages > 0 ? result.pages : 0;
  return { engine, pages, pdfPath: result.pdfPath };
}

export function previewError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function clampPreviewPage(pages: number) {
  return (currentPage: number) => Math.max(1, Math.min(pages, currentPage));
}

// The same saved shell may be previewed alone and then beside a reference.
// Request ordering must survive a change of viewer.
let previewRequest = 0;
export function nextPreviewRequest() {
  return ++previewRequest;
}
