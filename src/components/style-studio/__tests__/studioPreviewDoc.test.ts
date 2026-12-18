import { describe, expect, it } from "vitest";
import { buildTemplateInitialBlocks } from "../../../lib/templatePayload";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock } from "../../../types/document";
import { buildStudioPreviewDocument, resolveSpecimenTargetBlockId } from "../studioPreviewDoc";

const profile = BUILTIN_STYLE_PRESETS[0];
const opts = {
  variant: "compact" as const,
  profile,
  skeletonBlocks: [],
  fullTemplate: true,
};

describe("Studio document content", () => {
  it("renders one writable paragraph without a title, guide text or synthetic page break", () => {
    const preview = buildStudioPreviewDocument(opts);
    expect(preview.blocks).toEqual([
      { type: "paragraph", id: "studio-compact-body-slot", runs: [{ text: "" }] },
    ]);
    expect(buildStudioPreviewDocument({ ...opts })).toEqual(preview);
    const ordinary = buildStudioPreviewDocument({ ...opts, fullTemplate: false });
    expect(ordinary.blocks).toEqual([
      { type: "title", id: "ttl1", text: profile.name },
      ...preview.blocks,
    ]);
  });

  it("keeps the stored outline alone and uses the same numbering migration as creation", () => {
    const skeletonBlocks: DocBlock[] = [
      { type: "heading", id: "old-one", text: "范围", level: 1, numPrefix: "一、" },
      { type: "heading", id: "old-two", text: "定义", level: 2 },
    ];
    const source = structuredClone(skeletonBlocks);
    const input = { ...opts, skeletonBlocks };
    const preview = buildStudioPreviewDocument(input);
    expect(buildStudioPreviewDocument({ ...input, skeletonBlocks: source })).toEqual(preview);
    expect(preview.blocks).toHaveLength(2);
    expect(preview.blocks[0]).not.toHaveProperty("numPrefix");
    const initial = { ...input, title: profile.name, purpose: "create" as const };
    const saved = buildTemplateInitialBlocks(initial);
    const content = ({ id: _id, ...block }: DocBlock) => block;
    expect(preview.blocks.map(content)).toEqual(saved.map(content));
    expect(buildTemplateInitialBlocks(initial)[0].id).not.toBe(saved[0].id);
    expect(skeletonBlocks).toEqual(source);
  });

  it("uses disposable role examples only in the specimen, with a single real table caption", () => {
    const skeletonBlocks: DocBlock[] = [
      { type: "heading", id: "stored", text: "Stored outline", level: 1 },
    ];
    const input = { ...opts, skeletonBlocks };
    const specimen = buildStudioPreviewDocument({ ...input, variant: "specimen" });
    const serialized = JSON.stringify(specimen.blocks);
    expect(serialized).not.toContain("Stored outline");
    expect(serialized).not.toMatch(/仅预览|不写入|正文区：/);
    const table = specimen.blocks.find(block => block.type === "table");
    expect(table?.caption).toBeTruthy();
    expect(resolveSpecimenTargetBlockId(specimen.blocks, "caption")).toBe(table?.id);
    expect(serialized.split(table!.caption!)).toHaveLength(2);
    expect(resolveSpecimenTargetBlockId(specimen.blocks, "body")).toBe("studio-spec-p1");
    expect(buildStudioPreviewDocument(input).blocks).toEqual([
      { ...skeletonBlocks[0], id: "studio-skeleton-0" },
    ]);
  });
});
