import { describe, expect, it } from "vitest";
import {
  applyStyleOverrides,
  canonicalJsonStringify,
  computeStyleFingerprint,
  deleteByPointer,
  detectTemplateUpgradeConflicts,
  diffStyleToOverrides,
  encodeJsonPointer,
  escapePointerToken,
  getByPointer,
  getStylePointerLabel,
  isWindowsReservedStyleId,
  MAX_STYLE_ID_LEN,
  parseJsonPointer,
  sanitizeStyleId,
  setByPointer,
  sha256HexUtf8,
  unescapePointerToken,
  validateStyleProfile,
} from "../../src/lib/style";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../src/presets/stylePresets";
import type { DocStyleOverrides, StyleProfile } from "../../src/types/style";

function getGovPreset(): StyleProfile {
  const found = BUILTIN_STYLE_PRESETS.find((p) => p.id === "gov-gbt9704");
  if (!found) throw new Error("Missing gov-gbt9704 preset");
  return cloneStyleProfile(found);
}

/**
 * Exact mirror of Rust `src-tauri/src/style_store.rs::tests::test_compute_style_hash_cross_language_golden_vectors`
 * Golden Vector 1 & Golden Vector 2.
 */
function buildRustGoldenVector1(): StyleProfile {
  return {
    id: "golden-v1",
    name: "Golden Style V1",
    description: "Cross-runtime hash test",
    category: "report",
    schemaVersion: 1,
    page: {
      size: "A4",
      widthMm: 210.0,
      heightMm: 297.0,
      marginTopMm: 25.4,
      marginBottomMm: 25.4,
      marginLeftMm: 28.0,
      marginRightMm: 28.0,
    },
    headerFooter: {
      showHeader: true,
      headerText: "OneDoc",
      headerBorderBottom: true,
      showFooter: true,
      footerText: "",
      showPageNumber: true,
      pageNumberFormat: "of_total",
      pageNumberAlign: "right",
    },
    colors: {
      primary: "#1D4ED8",
      accent: "#2563EB",
      text: "#1E293B",
      muted: "#64748B",
      border: "#CBD5E1",
      tableHeaderBg: "#1E3A8A",
      tableZebraBg: "#F8FAFC",
      calloutBg: "#EFF6FF",
    },
    typography: {
      title: {
        fontZh: "微软雅黑",
        fontEn: "Calibri",
        sizePt: 22.0,
        bold: true,
        italic: false,
        color: "#0F172A",
        align: "left",
        lineSpacingRule: "multiple",
        lineSpacingValue: 1.25,
        spaceBeforePt: 0.0,
        spaceAfterPt: 8.0,
        firstLineIndentChars: 0.0,
      },
      subtitle: {
        fontZh: "微软雅黑",
        fontEn: "Calibri",
        sizePt: 12.0,
        bold: false,
        italic: false,
        color: "#475569",
        align: "left",
        lineSpacingRule: "multiple",
        lineSpacingValue: 1.4,
        spaceBeforePt: 0.0,
        spaceAfterPt: 16.0,
        firstLineIndentChars: 0.0,
      },
      h1: {
        fontZh: "微软雅黑",
        fontEn: "Calibri",
        sizePt: 16.0,
        bold: true,
        italic: false,
        color: "#1E3A8A",
        align: "left",
        lineSpacingRule: "multiple",
        lineSpacingValue: 1.35,
        spaceBeforePt: 16.0,
        spaceAfterPt: 6.0,
        firstLineIndentChars: 0.0,
      },
      h2: {
        fontZh: "微软雅黑",
        fontEn: "Calibri",
        sizePt: 14.0,
        bold: true,
        italic: false,
        color: "#1E293B",
        align: "left",
        lineSpacingRule: "multiple",
        lineSpacingValue: 1.35,
        spaceBeforePt: 12.0,
        spaceAfterPt: 4.0,
        firstLineIndentChars: 0.0,
      },
      h3: {
        fontZh: "微软雅黑",
        fontEn: "Calibri",
        sizePt: 12.0,
        bold: true,
        italic: false,
        color: "#334155",
        align: "left",
        lineSpacingRule: "multiple",
        lineSpacingValue: 1.35,
        spaceBeforePt: 8.0,
        spaceAfterPt: 3.0,
        firstLineIndentChars: 0.0,
      },
      h4: {
        fontZh: "微软雅黑",
        fontEn: "Calibri",
        sizePt: 10.5,
        bold: true,
        italic: false,
        color: "#475569",
        align: "left",
        lineSpacingRule: "multiple",
        lineSpacingValue: 1.35,
        spaceBeforePt: 6.0,
        spaceAfterPt: 2.0,
        firstLineIndentChars: 0.0,
      },
      body: {
        fontZh: "微软雅黑",
        fontEn: "Calibri",
        sizePt: 12.0,
        bold: false,
        italic: false,
        color: "#1E293B",
        align: "justify",
        lineSpacingRule: "multiple",
        lineSpacingValue: 1.5,
        spaceBeforePt: 0.0,
        spaceAfterPt: 6.0,
        firstLineIndentChars: 0.0,
      },
      quote: {
        fontZh: "微软雅黑",
        fontEn: "Calibri",
        sizePt: 10.0,
        bold: false,
        italic: false,
        color: "#334155",
        align: "left",
        lineSpacingRule: "multiple",
        lineSpacingValue: 1.45,
        spaceBeforePt: 4.0,
        spaceAfterPt: 8.0,
        firstLineIndentChars: 0.0,
      },
      caption: {
        fontZh: "微软雅黑",
        fontEn: "Calibri",
        sizePt: 9.5,
        bold: true,
        italic: false,
        color: "#475569",
        align: "center",
        lineSpacingRule: "multiple",
        lineSpacingValue: 1.25,
        spaceBeforePt: 8.0,
        spaceAfterPt: 4.0,
        firstLineIndentChars: 0.0,
      },
      tableHeader: {
        fontZh: "微软雅黑",
        fontEn: "Calibri",
        sizePt: 10.0,
        bold: true,
        italic: false,
        color: "#FFFFFF",
        align: "left",
        lineSpacingRule: "multiple",
        lineSpacingValue: 1.2,
        spaceBeforePt: 0.0,
        spaceAfterPt: 0.0,
        firstLineIndentChars: 0.0,
      },
      tableCell: {
        fontZh: "微软雅黑",
        fontEn: "Calibri",
        sizePt: 9.5,
        bold: false,
        italic: false,
        color: "#1E293B",
        align: "left",
        lineSpacingRule: "multiple",
        lineSpacingValue: 1.25,
        spaceBeforePt: 0.0,
        spaceAfterPt: 0.0,
        firstLineIndentChars: 0.0,
      },
    },
    numbering: {
      enabled: false,
      h1Pattern: "{n1}. ",
      h2Pattern: "{n1}.{n2} ",
      h3Pattern: "{n1}.{n2}.{n3} ",
      h4Pattern: "{n1}.{n2}.{n3}.{n4} ",
    },
    table: {
      style: "zebra",
      borderColor: "#CBD5E1",
      headerBg: "#1E3A8A",
      headerTextColor: "#FFFFFF",
      zebraBg: "#F8FAFC",
      repeatHeader: true,
      cellPaddingPt: 4.5,
    },
  };
}

describe("styleOverrides golden: FIPS 180-4 SHA-256 & cross-language fingerprint vectors", () => {
  it("matches Rust style_store.rs FIPS 180-4 SHA-256 vectors", () => {
    expect(sha256HexUtf8("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    expect(sha256HexUtf8("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    expect(
      sha256HexUtf8("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")
    ).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
    );
    expect(sha256HexUtf8("a".repeat(56))).toBe(
      "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a"
    );
  });

  it("canonicalJsonStringify matches Rust canonical_json_string on floats, -0, key order, and undefined", () => {
    expect(
      canonicalJsonStringify({
        z: 210.0,
        a: 25.4,
        negZero: -0.0,
        omitted: undefined,
      })
    ).toBe('{"a":25.4,"negZero":0,"z":210}');
  });

  it("matches Rust style_store.rs Golden Vector 1 & Golden Vector 2 hashes byte-for-byte", () => {
    const gv1 = buildRustGoldenVector1();
    const gv1Hash = computeStyleFingerprint(gv1);
    expect(gv1Hash).toBe(
      "9952696f16c8546163aad0d05b271fe0bb85553d08e35b3a332e62c3881a7db8"
    );

    // Reordered top-level keys must produce the exact same fingerprint
    const reorderedGv1: StyleProfile = {
      table: gv1.table,
      numbering: gv1.numbering,
      typography: gv1.typography,
      colors: gv1.colors,
      headerFooter: gv1.headerFooter,
      page: gv1.page,
      schemaVersion: gv1.schemaVersion,
      category: gv1.category,
      description: gv1.description,
      name: gv1.name,
      id: gv1.id,
    };
    expect(computeStyleFingerprint(reorderedGv1)).toBe(gv1Hash);

    const gv2 = cloneStyleProfile(gv1);
    gv2.id = "golden-v2";
    gv2.name = "公文黄金样张";
    delete gv2.schemaVersion;
    gv2.headerFooter.differentFirstPage = true;
    gv2.headerFooter.firstPageHeaderText = "首页页眉";
    gv2.typography.h1.keepWithNext = true;
    gv2.typography.h1.borderBottom = false;
    gv2.typography.quote.backgroundColor = "#EFF6FF";
    gv2.numbering.enabled = true;
    gv2.numbering.h1Pattern = "{zh1}、";

    const gv2Hash = computeStyleFingerprint(gv2);
    expect(gv2Hash).toBe(
      "b8b121cb3d8d5bb8ac921b4177368c68beb65ce915be3a1302d445455871a24f"
    );
    expect(gv2Hash).not.toBe(gv1Hash);
  });
});

describe("styleOverrides golden: RFC 6901 JSON Pointer & prototype guards", () => {
  it("escapes and unescapes ~0 and ~1 in strict RFC 6901 order", () => {
    expect(escapePointerToken("a/b~c")).toBe("a~1b~0c");
    expect(unescapePointerToken("a~1b~0c")).toBe("a/b~c");
    expect(parseJsonPointer("/a~1b/c~0d/~01")).toEqual(["a/b", "c~d", "~1"]);
    expect(encodeJsonPointer(["a/b", "c~d", "~1"])).toBe("/a~1b/c~0d/~01");

    expect(parseJsonPointer("noLeadingSlash")).toBeNull();
    expect(parseJsonPointer("/bad~2escape")).toBeNull();
    expect(parseJsonPointer("/trailing~")).toBeNull();
  });

  it("blocks prototype pollution tokens", () => {
    expect(parseJsonPointer("/__proto__/polluted")).toBeNull();
    expect(parseJsonPointer("/constructor/prototype")).toBeNull();
    expect(parseJsonPointer("/page/prototype")).toBeNull();

    const obj = { page: { widthMm: 210 } };
    expect(setByPointer(obj, "/__proto__/polluted", true, { createMissing: true })).toBe(
      false
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("supports get/set/delete by pointer with atomic array replacement", () => {
    const obj: Record<string, unknown> = {
      nested: { items: ["a", "b"] },
    };
    expect(getByPointer(obj, "/nested/items/1")).toEqual({
      exists: true,
      value: "b",
    });
    expect(setByPointer(obj, "/nested/items", ["x"])).toBe(true);
    expect(getByPointer(obj, "/nested/items")).toEqual({
      exists: true,
      value: ["x"],
    });
    expect(setByPointer(obj, "/nested/items/-", "y", { createMissing: true })).toBe(
      true
    );
    expect(getByPointer(obj, "/nested/items")).toEqual({
      exists: true,
      value: ["x", "y"],
    });
    expect(deleteByPointer(obj, "/nested/items/0")).toBe(true);
    expect(getByPointer(obj, "/nested/items")).toEqual({
      exists: true,
      value: ["y"],
    });
  });
});

describe("styleOverrides golden: applyStyleOverrides, validation, diff, and upgrade conflicts", () => {
  it("applies valid & optional overrides, collects orphans, and validates page/typography bounds (matching Rust style_store.rs)", () => {
    const base = buildRustGoldenVector1();
    const overrides: DocStyleOverrides = {
      "/headerFooter/headerText": "自定义项目页眉",
      "/headerFooter/showHeader": true,
      "/headerFooter/differentFirstPage": true,
      "/typography/h1/keepWithNext": true,
      "/numbering/schemeId": "academic",
      "/numbering/unnumberedTitles": ["摘要", "参考文献"],
      "/legacyRemovedSection/foo": 123,
      "/page/nonExistentField": "bar",
      "/page": "cannot-overwrite-object-branch",
    };

    const res = applyStyleOverrides(base, overrides);
    expect(res.validationError).toBeNull();
    expect(res.effective.headerFooter.headerText).toBe("自定义项目页眉");
    expect(res.effective.headerFooter.differentFirstPage).toBe(true);
    expect(res.effective.typography.h1.keepWithNext).toBe(true);
    expect(res.effective.numbering.schemeId).toBe("academic");
    expect(res.effective.numbering.unnumberedTitles).toEqual(["摘要", "参考文献"]);
    expect(res.orphanPointers.sort()).toEqual([
      "/legacyRemovedSection/foo",
      "/page",
      "/page/nonExistentField",
    ]);

    // Invalid printable width
    const badWidth = applyStyleOverrides(base, {
      "/page/marginLeftMm": 120,
      "/page/marginRightMm": 100,
    });
    expect(badWidth.validationError).toContain("版心宽度非法");

    // Invalid printable height
    const badHeight = applyStyleOverrides(base, {
      "/page/marginTopMm": 200,
      "/page/marginBottomMm": 100,
    });
    expect(badHeight.validationError).toContain("版心高度非法");

    // Invalid font size
    const badFont = applyStyleOverrides(base, {
      "/typography/body/sizePt": 0,
    });
    expect(badFont.validationError).toContain("字号必须大于 0pt");

    // Negative cell padding
    const badTable = cloneStyleProfile(base);
    badTable.table.cellPaddingPt = -1;
    expect(validateStyleProfile(badTable)).toContain("单元格内边距");
  });

  it("extracts minimal overrides via diffStyleToOverrides and detects template upgrade conflicts", () => {
    const oldTpl = getGovPreset();
    const edited = cloneStyleProfile(oldTpl);
    edited.headerFooter.headerText = "项目专项页眉";
    edited.typography.body.sizePt = 14;
    edited.numbering.unnumberedTitles = ["摘要", "致谢"];

    const overrides = diffStyleToOverrides(oldTpl, edited);
    expect(overrides).toEqual({
      "/headerFooter/headerText": "项目专项页眉",
      "/numbering/unnumberedTitles": ["摘要", "致谢"],
      "/typography/body/sizePt": 14,
    });

    const newTpl = cloneStyleProfile(oldTpl);
    newTpl.typography.body.sizePt = 15; // conflicts with user override (14)
    newTpl.headerFooter.headerText = "项目专项页眉"; // matches user override -> no conflict

    const conflicts = detectTemplateUpgradeConflicts(oldTpl, newTpl, overrides);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      pointer: "/typography/body/sizePt",
      label: getStylePointerLabel("/typography/body/sizePt"),
      oldTemplateValue: 16,
      newTemplateValue: 15,
      overrideValue: 14,
    });
  });

  it("rejects scalar and array type mismatches in applyStyleOverrides matching Rust StyleProfile schema (B10)", () => {
    const base = getGovPreset();

    expect(
      applyStyleOverrides(base, { "/headerFooter/showHeader": "yes" })
        .validationError
    ).toContain("布尔值");

    expect(
      applyStyleOverrides(base, { "/typography/body/bold": 123 })
        .validationError
    ).toContain("布尔值");

    expect(
      applyStyleOverrides(base, { "/headerFooter/headerText": 42 })
        .validationError
    ).toContain("字符串");

    expect(
      applyStyleOverrides(base, { "/page/size": 4 }).validationError
    ).toContain("字符串");

    expect(
      applyStyleOverrides(base, { "/numbering/unnumberedTitles": [123] })
        .validationError
    ).toContain("字符串数组");

    expect(
      applyStyleOverrides(base, { "/table/repeatHeader": "true" })
        .validationError
    ).toContain("布尔值");
  });

  it("rejects empty JSON pointer '' consistently with Rust decode_json_pointer (B10)", () => {
    expect(parseJsonPointer("")).toBeNull();
  });

  it("sanitizes style IDs up to 128 chars and guards all Windows reserved device names (B10)", () => {
    expect(MAX_STYLE_ID_LEN).toBe(128);

    // Preserves IDs between 97 and 128 chars without premature 96-char truncation
    const id120 = "a".repeat(120);
    expect(sanitizeStyleId(id120)).toBe(id120);
    expect(sanitizeStyleId("b".repeat(160))).toHaveLength(128);

    // Guards all Windows reserved names case-insensitively
    for (const reserved of [
      "CON",
      "con",
      "PRN",
      "AUX",
      "NUL",
      "COM1",
      "com9",
      "LPT1",
      "lpt9",
    ]) {
      expect(isWindowsReservedStyleId(reserved)).toBe(true);
      const sanitized = sanitizeStyleId(reserved);
      expect(isWindowsReservedStyleId(sanitized)).toBe(false);
      expect(sanitized).toMatch(/^[A-Za-z0-9_-]+$/);
    }

    // Invalid punctuation trimmed/collapsed and empty input falls back cleanly
    expect(sanitizeStyleId("  my style / v1!  ")).toBe("my-style-v1");
    expect(sanitizeStyleId("!!!")).toMatch(/^custom-[a-z0-9]+$/);
  });

  it("covers docGrid, pgMar distances, and odd/even footer pointers cleanly", () => {
    const base = BUILTIN_STYLE_PRESETS.find((p) => p.id === "modern-report");
    const gov = BUILTIN_STYLE_PRESETS.find((p) => p.id === "gov-gbt9704");
    expect(base).toBeDefined();
    expect(gov).toBeDefined();
    if (!base || !gov) return;

    expect(gov.headerFooter.differentOddEven).toBe(true);
    expect(gov.headerFooter.pageNumberAlign).toBe("right");
    expect(gov.headerFooter.evenPageNumberAlign).toBe("left");
    expect(gov.headerFooter.pageNumberSizePt).toBe(14);
    expect(gov.headerFooter.pageNumberFont).toBe("宋体");

    const baseHash = computeStyleFingerprint(base);
    const configured = {
      ...base,
      page: {
        ...base.page,
        docGridType: "linesAndChars" as const,
        docGridLinePitchPt: 15.6,
        docGridCharSpacePt: 1.5,
        headerDistanceMm: 15,
        footerDistanceMm: 17.5,
        gutterMm: 5,
      },
      headerFooter: {
        ...base.headerFooter,
        evenFooterAlign: "left" as const,
        evenPageNumberAlign: "left" as const,
        pageNumberSizePt: 14,
        pageNumberFont: "宋体",
      },
    };
    expect(validateStyleProfile(configured)).toBeNull();
    const configuredHash = computeStyleFingerprint(configured);
    expect(configuredHash).not.toBe(baseHash);

    const overrides = diffStyleToOverrides(base, configured);
    expect(Object.keys(overrides).sort()).toEqual([
      "/headerFooter/evenFooterAlign",
      "/headerFooter/evenPageNumberAlign",
      "/headerFooter/pageNumberFont",
      "/headerFooter/pageNumberSizePt",
      "/page/docGridCharSpacePt",
      "/page/docGridLinePitchPt",
      "/page/docGridType",
      "/page/footerDistanceMm",
      "/page/gutterMm",
      "/page/headerDistanceMm",
    ]);

    const applied = applyStyleOverrides(base, overrides);
    expect(applied.orphanPointers).toEqual([]);
    expect(applied.validationError).toBeNull();
    expect(computeStyleFingerprint(applied.effective)).toBe(configuredHash);

    expect(
      validateStyleProfile({
        ...base,
        page: { ...base.page, gutterMm: 180 },
      })
    ).not.toBeNull();
    expect(
      validateStyleProfile({
        ...base,
        page: { ...base.page, headerDistanceMm: 300 },
      })
    ).not.toBeNull();
    expect(
      validateStyleProfile({
        ...base,
        page: { ...base.page, docGridLinePitchPt: 0 },
      })
    ).not.toBeNull();
    expect(
      validateStyleProfile({
        ...base,
        page: { ...base.page, docGridCharSpacePt: -1 },
      })
    ).not.toBeNull();
    expect(
      validateStyleProfile({
        ...base,
        headerFooter: { ...base.headerFooter, pageNumberSizePt: 0 },
      })
    ).not.toBeNull();
  });
});
