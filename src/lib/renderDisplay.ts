import type { RenderEngineKind, RenderStage } from "../types/document";

export const RENDER_ENGINE_KINDS: readonly RenderEngineKind[] = [
  "word",
  "wps",
  "libreOffice",
];

export const MIN_PDF_ZOOM = 0.5;
export const MAX_PDF_ZOOM = 2.0;
export const PDF_ZOOM_STEP = 0.1;

export function clampPdfZoom(value: number): number {
  return Math.max(
    MIN_PDF_ZOOM,
    Math.min(MAX_PDF_ZOOM, Math.round(value * 100) / 100)
  );
}

export function formatEngineFullName(engine: RenderEngineKind): string {
  switch (engine) {
    case "word":
      return "Microsoft Word";
    case "wps":
      return "WPS Office";
    case "libreOffice":
      return "LibreOffice";
  }
}

export function formatEngineShortName(engine: RenderEngineKind): string {
  switch (engine) {
    case "word":
      return "Word";
    case "wps":
      return "WPS";
    case "libreOffice":
      return "LibreOffice";
  }
}

export function formatEngineModeHint(engine: RenderEngineKind): string {
  return engine === "libreOffice" ? "备选渲染" : "COM 自动化";
}

export function formatOpenAppButtonLabel(targetEngine?: RenderEngineKind): {
  full: string;
  compact: string;
} {
  switch (targetEngine) {
    case "word":
      return { full: "在 Word 中打开", compact: "Word 打开" };
    case "wps":
      return { full: "在 WPS 中打开", compact: "WPS 打开" };
    case "libreOffice":
      return { full: "在 LibreOffice 中打开", compact: "LO 打开" };
    default:
      return { full: "在外部应用中打开", compact: "外部打开" };
  }
}

export function formatEngineDisplayName(
  engine?: RenderEngineKind,
  engineVersion?: string
): string {
  if (!engine) return "真值引擎";
  if (engine === "word") {
    const major = engineVersion?.split(".")[0]?.trim();
    return major ? `Word ${major}` : "Word";
  }
  if (engine === "wps") {
    return "WPS";
  }
  return "LibreOffice";
}

export function formatTruthRenderBadge(params: {
  engine?: RenderEngineKind;
  engineVersion?: string;
  cached?: boolean;
  durationMs?: number;
}): string {
  const name = formatEngineDisplayName(params.engine, params.engineVersion);
  if (params.cached) {
    return `${name} · 缓存命中`;
  }
  if (typeof params.durationMs === "number" && params.durationMs >= 0) {
    const sec = (params.durationMs / 1000).toFixed(1);
    return `${name} · ${sec}s`;
  }
  return name;
}

export function formatRenderStageLabel(
  stage: RenderStage,
  engine?: RenderEngineKind
): string {
  const engineName = engine ? formatEngineDisplayName(engine) : "真值引擎";
  switch (stage) {
    case "queued":
      return "排队中...";
    case "compiling":
      return "编译 OOXML...";
    case "checkingCache":
      return "检索磁盘缓存...";
    case "rendering":
      return `${engineName} 渲染中...`;
    case "completed":
      return "渲染完成";
    case "cancelled":
      return "已取消";
    case "failed":
      return "渲染失败";
  }
}
