import { describe, expect, it } from "vitest";
import {
  clampPdfZoom,
  formatEngineDisplayName,
  formatEngineFullName,
  formatEngineModeHint,
  formatEngineShortName,
  formatOpenAppButtonLabel,
  formatRenderStageLabel,
  formatTruthRenderBadge,
  MAX_PDF_ZOOM,
  MIN_PDF_ZOOM,
  PDF_ZOOM_STEP,
  RENDER_ENGINE_KINDS,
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

  it("formats full/short engine names, mode hints, and external open button labels", () => {
    expect(RENDER_ENGINE_KINDS).toEqual(["word", "wps", "libreOffice"]);

    expect(formatEngineFullName("word")).toBe("Microsoft Word");
    expect(formatEngineFullName("wps")).toBe("WPS Office");
    expect(formatEngineFullName("libreOffice")).toBe("LibreOffice");

    expect(formatEngineShortName("word")).toBe("Word");
    expect(formatEngineShortName("wps")).toBe("WPS");
    expect(formatEngineShortName("libreOffice")).toBe("LibreOffice");

    expect(formatEngineModeHint("word")).toBe("COM 自动化");
    expect(formatEngineModeHint("wps")).toBe("COM 自动化");
    expect(formatEngineModeHint("libreOffice")).toBe("备选渲染");

    expect(formatOpenAppButtonLabel("word")).toEqual({
      full: "在 Word 中打开",
      compact: "Word 打开",
    });
    expect(formatOpenAppButtonLabel("wps")).toEqual({
      full: "在 WPS 中打开",
      compact: "WPS 打开",
    });
    expect(formatOpenAppButtonLabel("libreOffice")).toEqual({
      full: "在 LibreOffice 中打开",
      compact: "LO 打开",
    });
    expect(formatOpenAppButtonLabel(undefined)).toEqual({
      full: "在外部应用中打开",
      compact: "外部打开",
    });
  });
});
