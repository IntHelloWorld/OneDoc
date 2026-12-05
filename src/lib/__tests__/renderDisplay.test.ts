import { describe, expect, it } from "vitest";
import {
  clampPdfZoom,
  formatEngineDisplayName,
  formatRenderStageLabel,
  formatTruthRenderBadge,
  MAX_PDF_ZOOM,
  MIN_PDF_ZOOM,
  PDF_ZOOM_STEP,
} from "../renderDisplay";

describe("renderDisplay helpers", () => {
  it("clamps zoom values to [MIN_PDF_ZOOM, MAX_PDF_ZOOM] with 2-decimal precision", () => {
    expect(MIN_PDF_ZOOM).toBe(0.5);
    expect(MAX_PDF_ZOOM).toBe(2.0);
    expect(PDF_ZOOM_STEP).toBe(0.1);
    expect(clampPdfZoom(0.1)).toBe(0.5);
    expect(clampPdfZoom(2.8)).toBe(2.0);
    expect(clampPdfZoom(1.1 + 0.2)).toBe(1.3);
    expect(clampPdfZoom(0.755)).toBe(0.76);
  });

  it("formats engine names cleanly across Word, WPS, LibreOffice, and unknown", () => {
    expect(formatEngineDisplayName("word", "16.0.17928.20156")).toBe("Word 16");
    expect(formatEngineDisplayName("word")).toBe("Word");
    expect(formatEngineDisplayName("wps", "12.1.0")).toBe("WPS");
    expect(formatEngineDisplayName("libreOffice", "24.2")).toBe("LibreOffice");
    expect(formatEngineDisplayName(undefined)).toBe("真值引擎");
  });

  it("formats truth render badges for cache hits, timed renders, and uncached fallbacks", () => {
    expect(
      formatTruthRenderBadge({
        engine: "word",
        engineVersion: "16.0",
        cached: true,
        durationMs: 320,
      })
    ).toBe("Word 16 · 缓存命中");

    expect(
      formatTruthRenderBadge({
        engine: "wps",
        cached: false,
        durationMs: 1240,
      })
    ).toBe("WPS · 1.2s");

    expect(
      formatTruthRenderBadge({
        engine: "libreOffice",
      })
    ).toBe("LibreOffice");
  });

  it("formats all render pipeline stage labels in Chinese", () => {
    expect(formatRenderStageLabel("queued", "word")).toBe("排队中...");
    expect(formatRenderStageLabel("compiling", "word")).toBe("编译 OOXML...");
    expect(formatRenderStageLabel("checkingCache", "wps")).toBe("检索磁盘缓存...");
    expect(formatRenderStageLabel("rendering", "wps")).toBe("WPS 渲染中...");
    expect(formatRenderStageLabel("completed")).toBe("渲染完成");
    expect(formatRenderStageLabel("cancelled")).toBe("已取消");
    expect(formatRenderStageLabel("failed")).toBe("渲染失败");
  });
});
