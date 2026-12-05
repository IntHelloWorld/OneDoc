import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { specToCss } from "../cssMapper";

describe("specToCss lineSpacingRule mapping", () => {
  const baseBody = BUILTIN_STYLE_PRESETS[0].typography.body;

  it("maps exact and atLeast rules to pt units and multiple to unitless multiplier", () => {
    expect(
      specToCss({ ...baseBody, lineSpacingRule: "exact", lineSpacingValue: 28 }).lineHeight
    ).toBe("28pt");
    expect(
      specToCss({ ...baseBody, lineSpacingRule: "atLeast", lineSpacingValue: 20 }).lineHeight
    ).toBe("20pt");
    expect(
      specToCss({ ...baseBody, lineSpacingRule: "multiple", lineSpacingValue: 1.5 }).lineHeight
    ).toBe("1.5");
  });
});
