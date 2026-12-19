import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { HeadingLayout } from "../../../types/layouts";
import { blocksToOdXml, normalizeBlocksAgainstProfile, odXmlToBlocks } from "../../odxml";
import { buildTemplateInitialBlocks } from "../../templatePayload";
import { headingLayoutCss } from "../cssMapper";
import {
  headingLayoutIssue, resolveHeadingLayout, validateHeadingLayouts, withHeadingLayout,
  type Heading,
} from "../headingLayouts";
import { applyStyleOverrides, diffStyleToOverrides, validateStyleProfile } from "../overrides";

const base = BUILTIN_STYLE_PRESETS[0];
const layout: HeadingLayout = { id: "chapter_1", level: 1, name: "章末", beforeTwips: 0, afterTwips: 125 };
const layout2: HeadingLayout = { id: "item", level: 2, name: "小节", leftTwips: -5, hangingTwips: 364 };
const style = { ...base, headingLayouts: [layout, layout2] };
const heading: Heading = { type: "heading", id: "s1", level: 1, text: "同一标题", layoutRef: layout.id };

describe("named heading layouts", () => {
  it("keeps the profile delta atomic and distinguishes clearing from omission", () => {
    const overrides = diffStyleToOverrides(base, style);
    expect(overrides).toEqual({ "/headingLayouts": [layout, layout2] });
    expect(applyStyleOverrides(base, overrides).effective).toEqual(style);
    expect(validateStyleProfile(style)).toBeNull();
    expect(applyStyleOverrides(style, { "/headingLayouts": [] }).effective.headingLayouts).toEqual([]);
    const nested = "/headingLayouts/0/name";
    expect(applyStyleOverrides(style, { [nested]: "replaced" }).orphanPointers).toEqual([nested]);
    expect(base).not.toHaveProperty("headingLayouts");
    expect(headingLayoutCss(layout)).toEqual({ marginTop: "0pt", marginBottom: "6.25pt" });
    expect(headingLayoutCss(layout2)).toEqual({ marginLeft: "-0.25pt", textIndent: "-18.2pt" });
  });

  it("rejects ambiguous names and ids, unsafe references and out-of-range metrics", () => {
    const sameName = { ...layout, id: "different" };
    for (const layouts of [
      null, {}, [layout, sameName], [layout, { ...layout, name: "other" }],
      [{ id: "x", name: "blank", level: 1 }],
      ...[
        { level: 0 }, { id: "outside/path" }, { id: "x".repeat(65) }, { name: " " },
        { name: "x\ny" }, { name: "名称 " }, { afterTwips: -1 }, { hangingTwips: 31681 },
        { leftTwips: -31681 }, { leftTwips: 0.5 }, { beforeTwips: null }, { text: "ignored" },
      ].map(change => [{ ...layout, ...change }]),
      Array.from({ length: 65 }, (_, i) => ({ ...layout, id: String(i), name: String(i) })),
    ]) expect(validateHeadingLayouts(layouts)).toBeTruthy();
    expect(validateHeadingLayouts([layout, { ...sameName, level: 2 }])).toBeNull();
    expect(headingLayoutIssue([heading], [layout2])).toContain("不存在");
    expect(headingLayoutIssue([{ ...heading, level: 2 }], [layout])).toContain("级别");
  });

  it("keeps explicit references in canonical ODXML, normalization and detached copies", () => {
    const xml = blocksToOdXml([{ ...heading, numbered: false }]);
    expect(xml).toContain('numbered="false" layoutRef="chapter_1"');
    const parsed = odXmlToBlocks(xml);
    expect(parsed.error).toBeUndefined();
    expect(parsed.warnings).toEqual([]);
    expect(parsed.blocks).toEqual([{ ...heading, numbered: false }]);
    const profile = { ...style, numbering: { ...style.numbering, enabled: true } };
    const normalized = normalizeBlocksAgainstProfile([{ ...heading, numbered: true }], profile).blocks;
    expect(normalized[0]).toEqual(heading);
    const copy = buildTemplateInitialBlocks({
      profile, fullTemplate: true, skeletonBlocks: normalized, purpose: "create", title: "",
    });
    expect(copy[0].id).not.toBe(heading.id);
    expect(copy[0]).toMatchObject({ layoutRef: layout.id });
    expect(resolveHeadingLayout(withHeadingLayout(heading, 1, ""), [layout])).toBeUndefined();
  });

  it("requires one valid reference on a top-level heading", () => {
    for (const body of [
      '<h1 layoutRef=""/>', '<h2 layoutRef=" x"/>', '<h3 layoutRef="x" layoutref="y"/>',
      '<h4 layoutRef/>', '<od-title layoutRef="x"/>', '<p><h1 layoutRef="x"/></p>',
    ]) {
      expect(odXmlToBlocks(`<od-doc version="1">${body}</od-doc>`).error).toContain("layoutRef");
    }
    expect(odXmlToBlocks('<od-doc version="1"><h4 layoutRef="x"/></od-doc>').blocks[0])
      .toMatchObject({ layoutRef: "x", level: 4 });
  });
});
