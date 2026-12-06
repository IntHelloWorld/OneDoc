import { describe, expect, it } from "vitest";
import {
  areDocumentFieldsEqual,
  buildFixedZonePageCacheKey,
  collectFieldLocationBadges,
  collectMissingRequiredFields,
  formatFieldLocationLabel,
  hasSharedStyleOverridesForFixedZones,
  normalizeDocumentFields,
} from "../templateFields";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import type { DotxTemplateEntry, TemplateFieldDef } from "../../types/style";

describe("templateFields pure helpers", () => {
  it("normalizes keys with trimming, code-point sorting, last-write-wins, and empty collapse", () => {
    expect(normalizeDocumentFields(undefined)).toBeUndefined();
    expect(normalizeDocumentFields({ "   ": "ignored", "\t": "nope" })).toBeUndefined();

    const normalized = normalizeDocumentFields({
      zKey: "last",
      "  alpha ": "first",
      middle: "",
      alpha: "override",
    });
    expect(normalized).toEqual({
      alpha: "override",
      middle: "",
      zKey: "last",
    });
    expect(Object.keys(normalized!)).toEqual(["alpha", "middle", "zKey"]);

    // With dropEmptyValues: true (used by UI form field clearing)
    expect(
      normalizeDocumentFields(
        { alpha: "ok", middle: "", zKey: "keep" },
        { dropEmptyValues: true }
      )
    ).toEqual({ alpha: "ok", zKey: "keep" });
    expect(
      normalizeDocumentFields({ a: "" }, { dropEmptyValues: true })
    ).toBeUndefined();
  });

  it("compares document field maps canonically", () => {
    expect(areDocumentFieldsEqual(undefined, {})).toBe(true);
    expect(areDocumentFieldsEqual({ " a ": "1", b: "2" }, { b: "2", a: "1" })).toBe(true);
    expect(areDocumentFieldsEqual({ a: "" }, undefined)).toBe(false);
    expect(areDocumentFieldsEqual({ a: "1" }, { a: "2" })).toBe(false);
  });

  it("maps TemplateFieldLocation variants and deduplicates badges", () => {
    expect(formatFieldLocationLabel("prefixBody")).toBe("前置固定区");
    expect(formatFieldLocationLabel("prefixTable")).toBe("前置固定区");
    expect(formatFieldLocationLabel("suffixBody")).toBe("后置固定区");
    expect(formatFieldLocationLabel("suffixTable")).toBe("后置固定区");
    expect(formatFieldLocationLabel("header")).toBe("页眉");
    expect(formatFieldLocationLabel("footer")).toBe("页脚");
    expect(formatFieldLocationLabel("textboxChoice")).toBe("文本框");
    expect(formatFieldLocationLabel("textboxFallback")).toBe("文本框");

    expect(
      collectFieldLocationBadges(["prefixBody", "prefixTable", "header", "textboxChoice", "textboxFallback"])
    ).toEqual(["前置固定区", "页眉", "文本框"]);
  });

  it("collects missing required fields and builds deterministic fixed-zone cache keys", () => {
    const defs: TemplateFieldDef[] = [
      {
        key: "doc_no",
        label: "发文字号",
        sourceKind: "customToken",
        locations: ["prefixBody"],
        required: true,
      },
      {
        key: "note",
        label: "备注",
        sourceKind: "customToken",
        locations: ["suffixBody"],
        required: false,
      },
      {
        key: "issuer",
        label: "发文单位",
        sourceKind: "customToken",
        locations: ["header"],
        required: true,
      },
    ];
    expect(collectMissingRequiredFields(defs, { doc_no: "2026-1", issuer: "  " }).map((f) => f.key)).toEqual([
      "issuer",
    ]);
    expect(collectMissingRequiredFields(defs, { doc_no: "2026-1", issuer: "办公厅" })).toEqual([]);

    const k1 = buildFixedZonePageCacheKey({
      pdfPath: "C:/tmp/a.pdf",
      truthCacheKey: "abc123",
      templateId: "tpl-1",
      templateUpdatedAt: "2026-12-06T00:00:00Z",
    });
    const k2 = buildFixedZonePageCacheKey({
      pdfPath: "C:/tmp/a.pdf",
      truthCacheKey: "def456",
      templateId: "tpl-1",
      templateUpdatedAt: "2026-12-06T00:00:00Z",
    });
    expect(k1).not.toBe(k2);
  });

  it("detects shared style overrides linkage only when native template has fixed zones", () => {
    const reportPreset = BUILTIN_STYLE_PRESETS[0];
    const baseEntry: DotxTemplateEntry = {
      id: reportPreset.id,
      name: reportPreset.name,
      description: reportPreset.description,
      category: "report",
      shellHash: "hash",
      sourceKind: "external_dotx",
      profile: reportPreset,
      roleMap: {},
      fonts: [],
      warnings: [],
      slotMeta: {
        kind: "bodyTag",
        hasPrefix: true,
        hasSuffix: false,
        slotSectionIndex: 0,
      },
      fields: [],
      diagnostics: [],
    };
    expect(hasSharedStyleOverridesForFixedZones(baseEntry)).toBe(true);
    expect(
      hasSharedStyleOverridesForFixedZones({
        ...baseEntry,
        slotMeta: {
          kind: "bodyPlaceholder",
          hasPrefix: false,
          hasSuffix: false,
          slotSectionIndex: 0,
        },
      })
    ).toBe(false);
    expect(hasSharedStyleOverridesForFixedZones(null)).toBe(false);
  });
});
