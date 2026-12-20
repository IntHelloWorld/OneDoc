import { describe, expect, it } from "vitest";
import type { DocBlock } from "../../../types/document";
import type { PicturePlacementStyle, StyleProfile } from "../../../types/style";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { blocksToOdXml, normalizeBlocksAgainstProfile, odXmlToBlocks } from "../../odxml";
import { capturePicturePlacement, placePicture } from "../picturePlacement";
import { applyStyleOverrides, diffStyleToOverrides, validateStyleProfile } from "../overrides";

type Image = Extract<DocBlock, { type: "image" }>;
const base = BUILTIN_STYLE_PRESETS[0];
const profile: StyleProfile = {
  ...base,
  paragraphLayouts: [{ id: "picture-host", name: "Picture host", beforeTwips: 80 }],
};
const area = { widthEmu: 720000, heightEmu: 360000 };
const placement: PicturePlacementStyle = {
  align: "right",
  layout: {
    ...area, paragraphLayoutRef: "picture-host", crop: { top: 100 }, snapToGrid: false,
    anchor: { xEmu: 1200, yEmu: -1300, horizontal: "column", vertical: "paragraph", wrap: "none", zIndex: 3 },
  },
};
const source: Image = {
  id: "source", type: "image", src: "assets/private.png", alt: "private alt", caption: "private", ...placement,
};
const destination: Image = {
  id: "other", type: "image", src: "assets/other.png", alt: "Other", caption: " Unchanged ", widthMm: 120,
};

const png = "data:image/png;base64,iVBORw0KGgo=";
const jpeg = "data:image/jpeg;base64,/9j/";
const assets = { [destination.src]: png };

describe("explicit picture placement", () => {
  it("copies no bytes, source identity or prose and retains destination metadata", () => {
    const captured = capturePicturePlacement(source, profile);
    expect(captured).toStrictEqual(placement);
    expect(captured.layout.anchor).not.toBe(source.layout?.anchor);
    expect(JSON.stringify(captured)).not.toContain("private");
    const applied = placePicture(destination, captured, profile, assets);
    const { widthMm: _width, ...content } = destination;
    expect(applied).toStrictEqual({ ...content, ...placement });
    expect(applied.layout?.crop).not.toBe(captured.layout.crop);
    expect(destination.widthMm).toBe(120);
    expect(() => placePicture(applied, captured, profile, assets)).toThrow(/已使用/);
    const floating = { ...applied, layout: { ...placement.layout, widthEmu: 40, text: "Destination prose" } };
    expect(placePicture(floating, captured, profile, assets).layout).toEqual({ ...placement.layout, text: "Destination prose" });
    expect(() => placePicture(floating, { layout: area }, profile, assets)).toThrow(/同段文字/);
    expect(() => capturePicturePlacement(floating, profile)).toThrow(/同段文字/);
    expect(() => capturePicturePlacement(destination, profile)).toThrow(/精确宽高/);
    expect(() => capturePicturePlacement(source, base)).toThrow(/picture-host/);
    expect(() => placePicture({ ...applied, layout: { ...area, legacyVml: true } }, captured, profile, assets)).toThrow(/旧版/);
  });

  it("checks actual inline and resolved asset signatures before assigning precise placement", () => {
    for (const src of [png, jpeg, jpeg.replace("jpeg", "jpg"), png.replace("Rw", "R\nw")]) {
      expect(placePicture({ ...destination, src }, placement, profile).src).toBe(src);
      expect(placePicture(destination, placement, profile, { [destination.src]: src }).src).toBe(destination.src);
    }
    expect(() => placePicture(destination, placement, profile)).toThrow(/PNG/);
    expect(() => placePicture(destination, placement, profile, {})).toThrow(/PNG/);
    for (const src of [
      "http://example.com/test.png", "https://example.com/test.jpg", "assets/missing.png",
      "data:image/gif;base64,R0lGODlh", "data:image/webp;base64,UklGRgAAAABXRUJQ", "data:image/bmp;base64,Qk0=",
      "data:image/png;base64,R0lGODlh", "data:image/jpeg;base64,Qk0=", png.replace("png", "jpeg"),
      jpeg.replace("jpeg", "png"), png.slice(0, -1), png.replace("go=", "gp="), jpeg + "==!!", png + "AAAA",
    ]) {
      expect(() => placePicture({ ...destination, src }, placement, profile, assets)).toThrow(/PNG/);
      expect(() => placePicture(destination, placement, profile, { [destination.src]: src })).toThrow(/PNG/);
    }
  });

  it("rejects unsupported settings, embedded payloads, missing hosts and invalid shapes", () => {
    for (const invalid of [
      null, [], ["left", area], {}, { layout: null }, { layout: area, align: null },
      { layout: area, align: "justify" }, { layout: area, src: "assets/private.png" },
      { layout: { ...area, widthEmu: 20116801 } }, { layout: { ...area, hidden: "private" } },
      { layout: { ...area, crop: { left: 65535, right: 1 } } },
      { layout: { ...area, legacyVml: false } }, { layout: { ...placement.layout, text: "private" } },
      { layout: { ...area, paragraphLayoutRef: "missing" } },
    ]) {
      const picturePlacement = invalid as PicturePlacementStyle;
      expect(validateStyleProfile({ ...profile, picturePlacement })).toBeTruthy();
      const current = { ...profile, picturePlacement: placement };
      expect(applyStyleOverrides(current, { "/picturePlacement": invalid }).validationError).toBeTruthy();
      expect(() => placePicture(destination, picturePlacement, profile, assets)).toThrow();
    }
  });

  it("validates the complete preset after an atomic override and preserves explicit center on reload", () => {
    const edited = { ...profile, picturePlacement: placement };
    expect(validateStyleProfile(edited)).toBeNull();
    const overrides = diffStyleToOverrides(profile, edited);
    expect(overrides).toStrictEqual({ "/picturePlacement": placement });
    expect(applyStyleOverrides(profile, overrides)).toMatchObject({ effective: edited, orphanPointers: [], validationError: null });
    expect(applyStyleOverrides(edited, { "/paragraphLayouts": [] }).validationError).toContain("picture-host");
    const nested = "/picturePlacement/layout/widthEmu";
    expect(applyStyleOverrides(edited, { [nested]: 9 }).orphanPointers).toEqual([nested]);
    const centered = { align: "center" as const, layout: area };
    const next = { ...profile, picturePlacement: centered };
    expect(diffStyleToOverrides(edited, next)).toStrictEqual({ "/picturePlacement": centered });
    const applied = placePicture(destination, centered, next, assets);
    const normalized = normalizeBlocksAgainstProfile([applied], next);
    const xml = blocksToOdXml(normalized.blocks, { profile: next, includeIds: true });
    expect(odXmlToBlocks(xml, { profile: next }).blocks).toStrictEqual([applied]);
  });
});
