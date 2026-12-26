import { describe, expect, it } from "vitest";
import type { DocBlock, DocDocument } from "../../src/types/document";
import type { MultiBodyPolicy } from "../../src/types/style";
import { multiBodyChangeIssue, multiBodySourceIssue } from "../../src/lib/multiBodyPolicy";
import { multiBodyFromXml, multiBodyToXml } from "../../src/lib/odxml/multiBody";
import { odXmlToBlocks } from "../../src/lib/odxml";
import { readRepoTextFile } from "../setup/fixtureIo.mjs";

const read = (file: string) => readRepoTextFile("src-tauri", "tests", "fixtures", "odxml", "multi-body", file);
const xml = read("canonical.xml");
const { document: base, policy }: {document: DocDocument; policy: MultiBodyPolicy} =
  JSON.parse(read("document.json"));

interface Change {
  name: string;
  start: number;
  count: number;
  insert: DocBlock[];
  ownerIds: string[];
  freshIds: string[];
  valid: boolean;
  source: boolean;
}

describe("multi-body writing contracts shared with Rust", () => {
  it("keeps the exact bytes of all 13 block variants, including apparent tags inside code", () => {
    expect(new Set(base.blocks.map(block => block.type)).size).toBe(13);
    expect(odXmlToBlocks(xml).error).toBeTruthy();
    const metadata = { ...base, blocks: [] };
    delete metadata.fields;
    let saved = multiBodyToXml(policy, base);
    for (let i = 0; i < 3; i++) {
      expect(saved).toBe(xml);
      const current = multiBodyFromXml(policy, metadata, saved);
      expect(current).toEqual(base);
      saved = multiBodyToXml(policy, current);
    }
  });

  it("preserves two blank starts with no fields, edges or sections", () => {
    const plain = JSON.parse(read("plain.json")) as { document: DocDocument; policy: MultiBodyPolicy };
    const saved = read("plain.xml");
    expect(odXmlToBlocks(saved).error).toBeTruthy();
    expect(multiBodyToXml(plain.policy, plain.document)).toBe(saved);
    expect(multiBodyFromXml(plain.policy, plain.document, saved)).toEqual(plain.document);
  });

  const refused: Array<{ name: string; before: string; after: string }> = JSON.parse(read("refused.json"));
  it.each(refused)("rejects $name", ({ before, after }) => {
    expect(xml.split(before)).toHaveLength(2);
    expect(() => multiBodyFromXml(policy, base, xml.replace(before, after))).toThrow();
  });

  const changes: Change[] = JSON.parse(read("changes.json"));
  it.each(changes)("checks replay and source separately for $name", change => {
    const { start, count, insert, ownerIds, freshIds } = change;
    const next = structuredClone(base);
    next.blocks.splice(start, count, ...insert);
    const issue = multiBodyChangeIssue(policy, base, next, {
      ownerIds, freshIds, allowTitle: false, fieldKeys: [],
    });
    expect(issue === null, issue ?? change.name).toBe(change.valid);
    const source = multiBodySourceIssue(policy, base, next, { ownerId: ownerIds[0] });
    expect(source === null, source ?? change.name).toBe(change.source);
    if (change.valid) {
      expect(multiBodyFromXml(policy, base, multiBodyToXml(policy, next))).toEqual(next);
    }
  });

  it("allows one linked value without changing any marker or host", () => {
    const fieldKey = policy.editableFieldKeys[0];
    const saved = multiBodyToXml(policy, { ...base, fields: { [fieldKey]: "" } });
    expect(saved.match(/<od-ref /g)).toHaveLength(3);
    const parsed = multiBodyFromXml(policy, base, saved);
    expect(multiBodySourceIssue(policy, base, parsed, { fieldKey })).toBeNull();
    expect(multiBodySourceIssue(policy, base, parsed, { ownerId: policy.owners[1].id })).toBeTruthy();
    expect(parsed.blocks).toEqual(base.blocks);
  });
});
