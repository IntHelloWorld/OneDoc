import { expect, it } from "vitest";
import { computeHeadingNumbers, findReferencesToChangedNumbers, multiBodyOutline } from "../../src/lib/numbering";
import type { DocDocument } from "../../src/types/document";
import type { HeadingNumbering, MultiBodyPolicy } from "../../src/types/style";
import { readRepoTextFile } from "../setup/fixtureIo.mjs";

it("follows the shared outline and reference targets across owners, sections and a same-owner move", () => {
  const { document, numbering, policy, expected } = JSON.parse(
    readRepoTextFile("src-tauri", "tests", "fixtures", "odxml", "multi-body", "outline.json")
  ) as { document: DocDocument; numbering: HeadingNumbering; policy: MultiBodyPolicy; expected: string[] };
  const before = multiBodyOutline(policy, document, numbering);
  const old = computeHeadingNumbers(document.blocks, numbering);
  expect(before.map(h => h.prefix)).toEqual(expected);
  expect(before.every(h => h.text === "Plan")).toBe(true);
  expect(before.map(h => h.ownerId)).toEqual(
    [0, 0, 0, 1, 2, 2, 2].map(i => policy.owners[i].id)
  );

  const blocks = document.blocks;
  const prompt = structuredClone(blocks[4]);
  [blocks[6], blocks[7]] = [blocks[7], blocks[6]];
  const after = multiBodyOutline(policy, document, numbering);
  expect(after[4].blockId).toBe(before[5].blockId);
  expect(after[5].blockId).toBe(before[4].blockId);
  expect(after[5].prefix).toBe(expected[5]);
  const next = computeHeadingNumbers(blocks, numbering);
  const hits = findReferencesToChangedNumbers(blocks, old, next);
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ headingBlockId: before[4].blockId, blockId: blocks[10].id });
  expect(blocks[4]).toEqual(prompt);

  [blocks[1], blocks[3]] = [blocks[3], blocks[1]];
  expect(() => multiBodyOutline(policy, document, numbering)).toThrow();
});
