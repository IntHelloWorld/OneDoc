import { describe, expect, it } from "vitest";
import type { DocBlock, DocDocument } from "../../types/document";
import type { MultiBodyOwner, MultiBodyPolicy } from "../../types/style";
import {
  multiBodyChangeIssue, multiBodyIssue, multiBodySourceIssue, type MultiBodyScope,
} from "../multiBodyPolicy";

const digits = (n: number) => n.toString(16).padStart(32, "0");
const region = (n: number) => "r_" + digits(n);
const id = (n: number, serial = 1) => `b_${digits(n)}_${digits(serial)}`;
const para = (n: number, serial = 1, text = "Plan"): DocBlock => ({
  id: id(n, serial), type: "paragraph", runs: [{ text }],
});

function setup() {
  // Equal text across both outer locks, both interior locks and three writing areas.
  const owners = Array.from({ length: 7 }, (_, i): MultiBodyOwner => {
    const identity = { id: region(i), lineageKey: "l_" + digits(i) };
    return i % 2 ? { ...identity, kind: "writable" } : { ...identity, kind: "fixed", blockIds: [id(i)] };
  });
  const policy: MultiBodyPolicy = { version: 2, docId: "D", owners, editableFieldKeys: [] };
  const doc: DocDocument = {
    id: "D", title: "Plan", updatedAt: "2026", styleProfileId: "S", blocks: owners.map((_, i) => para(i)),
  };
  const scope: MultiBodyScope = { ownerIds: [region(3)], freshIds: [], fieldKeys: [], allowTitle: false };
  return { policy, doc, scope };
}

describe("independent writing ownership", () => {
  it("rejects extra, overlapping, dangling and layout-only owners", () => {
    const { policy, doc } = setup();
    expect(multiBodyIssue(policy, doc)).toBeNull();
    const changed = (mutate: (p: MultiBodyPolicy) => void) => {
      const altered = structuredClone(policy);
      mutate(altered);
      expect(multiBodyIssue(altered, doc)).toContain("OD_PROTECTED");
    };
    changed(p => { p.version = 1 as 2; });
    changed(p => { p.owners.splice(2, 1); });
    changed(p => { p.owners.length = 3; });
    changed(p => { p.owners[0].lineageKey = p.owners[1].lineageKey; });
    changed(p => { p.owners[1].id = p.owners[3].id; });
    changed(p => { Object.assign(p.owners[1], { blockIds: [id(1)] }); });
    changed(p => { Object.assign(p.owners[2], { blockIds: [id(2), id(2, 2)] }); });
    changed(p => { Object.assign(p.owners[2], { blockIds: [id(1)] }); });
    changed(p => { Object.assign(p, { suffixIds: [] }); });
    changed(p => { Object.assign(p, { form: null }); });
    changed(p => { p.editableFieldKeys = ["unexpected"]; });
    for (const i of [1, 2]) {
      for (const type of ["section_break", "page_break"] as const) {
        const next = structuredClone(doc);
        next.blocks[i] = { id: id(i), type };
        expect(multiBodyIssue(policy, next)).toContain(region(i));
      }
    }
  });

  it("requires issued new IDs and explicit blank starts on last deletion", () => {
    const { policy, doc, scope } = setup();
    const next = structuredClone(doc);
    next.blocks.splice(3, 1);
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toContain(region(3));
    next.blocks.splice(3, 0, { id: id(3, 2), type: "paragraph", runs: [] });
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toContain(id(3, 2));
    scope.freshIds = [id(3, 2)];
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toBeNull();
    expect(multiBodyChangeIssue(policy, doc, doc, scope)).toContain(id(3, 2));
    scope.freshIds.push(id(3, 2));
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toContain("OD_PROTECTED");
    expect(multiBodySourceIssue(policy, doc, next, { ownerId: region(3) })).toContain(id(3, 2));
  });

  it("checks image sources and plain table dimensions before replay or serializer expansion", () => {
    const { policy, doc, scope } = setup();
    const next = structuredClone(doc);
    for (const src of [
      "file:///private.png", " assets/chart.png", "assets/chart.png ", "https://example.org/\u0085",
      "data:image/png;base64,A\u00a0B", "data:image/png;base64,A\vB",
    ]) {
      next.blocks[3] = { id: id(3), type: "image", src };
      expect(multiBodyChangeIssue(policy, doc, next, scope)).toContain(id(3));
    }
    next.blocks[3] = { id: id(3), type: "image", src: "data:image/png;base64,AB CD" };
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toBeNull();
    const table: DocBlock = { id: id(3), type: "table", headers: ["A", "B"], rows: [["1", "2"]] };
    next.blocks[3] = table;
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toBeNull();
    for (const malformed of [
      { rows: [["only one"]] }, { headers: [], rows: [[]] }, { headerRuns: [[]] }, { rowRuns: [[], []] },
      { rowRuns: [[[ { text: "1" } ]]] },
    ]) {
      next.blocks[3] = { ...table, ...malformed };
      expect(multiBodyChangeIssue(policy, doc, next, scope)).toContain(id(3));
    }
  });

  it("scopes a multi-owner batch and rejects the complete proposal when one lock changes", () => {
    const { policy, doc, scope } = setup();
    const next = structuredClone(doc);
    next.blocks.splice(3, 0, para(3, 2, "Before"));
    next.blocks.splice(2, 0, para(1, 2, "After"));
    scope.freshIds = [id(1, 2), id(3, 2)];
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toContain("OD_PROTECTED");
    scope.ownerIds.push(region(1));
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toBeNull();
    next.blocks[3] = { id: id(2), type: "paragraph", runs: [{ text: "Plan", bold: true }] };
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toContain(id(2));
    expect(doc).toEqual(setup().doc);
    scope.ownerIds.push(region(2));
    expect(multiBodyChangeIssue(policy, doc, doc, scope)).toContain("OD_PROTECTED");
  });

  it("separates existing-body source edits from structural replay and title changes", () => {
    const { policy, doc, scope } = setup();
    doc.blocks.splice(4, 0, para(3, 2));
    const next = structuredClone(doc);
    const target = { ownerId: region(3) };
    next.blocks[3] = para(3, 1, "new");
    expect(multiBodySourceIssue(policy, doc, next, target)).toBeNull();
    expect(multiBodySourceIssue(policy, doc, next, { ownerId: region(1) })).toContain(id(3));
    [next.blocks[3], next.blocks[4]] = [next.blocks[4], next.blocks[3]];
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toBeNull();
    expect(multiBodySourceIssue(policy, doc, next, target)).toContain("OD_PROTECTED");
    next.blocks.splice(3, 1);
    expect(multiBodySourceIssue(policy, doc, next, target)).toContain("OD_PROTECTED");
    next.blocks[3] = { type: "heading", id: id(3), text: "new", level: 2 };
    next.blocks.splice(4, 0, para(3, 2));
    expect(multiBodySourceIssue(policy, doc, next, target)).toContain("OD_PROTECTED");
    const title = { ...doc, title: "another" };
    expect(multiBodyChangeIssue(policy, doc, title, scope)).toContain("OD_PROTECTED");
    scope.allowTitle = true;
    expect(multiBodyChangeIssue(policy, doc, title, scope)).toBeNull();
    for (const changed of [{ updatedAt: "later" }, { styleProfileId: "other" }, { id: "new" }]) {
      expect(multiBodyChangeIssue(policy, doc, { ...title, ...changed }, scope)).toContain("OD_PROTECTED");
    }
  });

  it("rejects crossings, removal or restyling of immutable section carriers", () => {
    const { policy, doc, scope } = setup();
    const section: DocBlock = { type: "section_break", id: id(3, 2), pageNumberStart: 8 };
    doc.blocks.splice(4, 0, section, para(3, 3));
    const next = structuredClone(doc);
    [next.blocks[3], next.blocks[5]] = [next.blocks[5], next.blocks[3]];
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toContain(id(3, 3));
    next.blocks.splice(3, 3, para(3), { ...section, pageNumberStart: 3 }, para(3, 3));
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toContain(id(3, 2));
    next.blocks.splice(4, 1);
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toContain("OD_PROTECTED");
    next.blocks.splice(4, 0, para(3, 4), section);
    expect(multiBodyChangeIssue(policy, doc, next, { ...scope, freshIds: [id(3, 4)] })).toBeNull();
  });

  it("permits moving a whole anchored object and rejects rebinding, substitution and deletion", () => {
    const { policy, doc, scope } = setup();
    const image: DocBlock = {
      type: "image", id: id(3, 2), src: "assets/chart.png",
      layout: { widthEmu: 400, heightEmu: 300, anchor: {
        xEmu: 1, yEmu: 2, zIndex: 5, horizontal: "page", vertical: "page", wrap: "none",
      } },
    };
    doc.blocks.splice(4, 0, image);
    const next = structuredClone(doc);
    [next.blocks[3], next.blocks[4]] = [next.blocks[4], next.blocks[3]];
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toBeNull();
    next.blocks[3] = { ...image, src: "assets/other.png" };
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toContain(image.id);
    next.blocks[3] = para(3, 2);
    next.blocks[4] = { ...image, id: id(3) };
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toContain("OD_PROTECTED");
    next.blocks.splice(3, 2, para(3));
    expect(multiBodyChangeIssue(policy, doc, next, scope)).toContain(image.id);
  });
});
