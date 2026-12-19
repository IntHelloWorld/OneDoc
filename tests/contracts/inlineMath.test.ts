import { describe, expect, it } from "vitest";
import { parseInlineMath } from "../../src/lib/inlineMath";
import { blocksToOdXml, odXmlToBlocks } from "../../src/lib/odxml";
import cases from "../../src-tauri/tests/fixtures/odxml/inline-math.json";

describe("Rust and TypeScript inline math grammar", () => {
  it("preserves every accepted expression through ODXML", () => {
    for (const text of cases.valid) {
      expect(parseInlineMath(text).length).toBeGreaterThan(0);
      const runs = [{ text, math: "omml" as const }];
      const xml = blocksToOdXml([{ type: "paragraph", id: "eq", runs }]);
      const parsed = odXmlToBlocks(xml);
      expect(parsed.error).toBeUndefined();
      expect(parsed.blocks[0]).toMatchObject({ type: "paragraph", runs });
    }
  });

  it("rejects malformed and over-budget input", () => {
    for (const text of cases.invalid) {
      expect(() => parseInlineMath(text)).toThrow();
    }
  });
});
