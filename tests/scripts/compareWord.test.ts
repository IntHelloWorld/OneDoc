import {
  copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exitCode, parseOptions, runComparison } from "../../scripts/compare-word.mjs";
import { digest, inspectDocx } from "../../scripts/word-comparison/inputs.mjs";

async function docx(value: string, extra = "") {
  const archive = new JSZip();
  archive.file("[Content_Types].xml", '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  archive.file("word/document.xml", '<w:document xmlns:w="urn:test">' + value + extra + "</w:document>");
  return archive.generateAsync({ type: "nodebuffer" });
}

let root: string;
let manifest: string;
let exportsDir: string;
let inventory: { required: Item[] };
type Item = { id: string, path: string, bytes: number, sha256: string };
const tools = {
  rasterEnvironment: vi.fn(() => ({ version: "1", dpi: 144 })),
  renderWord: vi.fn((_path: string) => ({ build: "A" })),
  comparePdfs: vi.fn(async () => ({ status: "match" })),
};

beforeEach(async () => {
  vi.resetAllMocks();
  root = mkdtempSync(join(tmpdir(), "word-comparison-"));
  mkdirSync(join(root, "cases"));
  exportsDir = join(root, "exports");
  mkdirSync(exportsDir);
  manifest = join(root, "cases/manifest.json");
  inventory = { required: [] };
  for (let index = 0; index < 6; index++) {
    const id = "sample-" + index;
    const path = id + ".docx";
    const source = await docx(id);
    writeFileSync(join(root, path), source);
    writeFileSync(join(exportsDir, path), await docx("replay-" + id));
    inventory.required.push({ id, path, bytes: source.length, sha256: digest(source) });
  }
});

afterEach(() => rmSync(root, { recursive: true }));

async function run(...args: string[]) {
  writeFileSync(manifest, JSON.stringify(inventory));
  const directory = mkdtempSync(join(root, "run-"));
  const options = parseOptions(["--manifest", manifest, ...args]);
  const report = await runComparison(options, directory, tools);
  expect(JSON.parse(readFileSync(join(directory, "report.json"), "utf8"))).toEqual(report);
  return report;
}

const focused = ["--case", "sample-0", "--exports"];

describe("Word acceptance runner", () => {
  it("requires an explicit scope and exactly one operation", () => {
    for (const args of [
      [], ["--all"], ["--references"], ["--all", "--case", "sample-0", "--references"],
      ["--all", "--check-inputs", "--references"], ["--all", "--check-inputs", "--compatibility"],
      ["--all", "--references", "--task", "../../private"],
    ]) expect(() => parseOptions(args)).toThrow();
  });

  it("verifies exactly six inputs without rendering and allows focused inventories", async () => {
    const result = await run("--all", "--check-inputs");
    expect(result).toMatchObject({ status: "verified", mode: "inventory", scope: "all" });
    expect(result.cases).toHaveLength(6);
    inventory.required = inventory.required.slice(0, 1);
    const single = await run("--case", "sample-0", "--check-inputs");
    expect(single).toMatchObject({ status: "verified", scope: "case" });
    expect(single.cases).toHaveLength(1);
    expect(tools.renderWord).not.toHaveBeenCalled();
  });

  it.each([".doc", ".dotx"])("rejects %s in both scopes before opening Word", async extension => {
    inventory.required[0].path = "sample-0" + extension;
    for (const scope of [["--all"], ["--case", "sample-0"]]) {
      const report = await run(...scope, "--references");
      expect(report).toMatchObject({ status: "blocked", reason: "Unexpected input format" });
    }
    expect(tools.renderWord).not.toHaveBeenCalled();
  });

  it("rejects a seventh distinct DOCX before rendering any case", async () => {
    const source = await docx("extra");
    writeFileSync(join(root, "extra.docx"), source);
    inventory.required.push({ id: "extra", path: "extra.docx", bytes: source.length, sha256: digest(source) });
    expect((await run("--all", "--references")).status).toBe("blocked");
    expect(tools.renderWord).not.toHaveBeenCalled();
  });

  it("refuses incomplete or duplicate inventories and missing case IDs", async () => {
    const last = inventory.required.pop()!;
    expect((await run("--all", "--check-inputs")).status).toBe("blocked");
    expect((await run("--case", last.id, "--check-inputs")).status).toBe("blocked");
    inventory.required.push({ ...inventory.required[0], id: last.id });
    expect((await run("--all", "--check-inputs")).status).toBe("blocked");
    inventory.required[5] = { ...last, id: inventory.required[0].id.toUpperCase() };
    expect((await run("--all", "--check-inputs")).status).toBe("blocked");
  });

  it("rejects unsafe identifiers, paths, bad hashes and missing sources before Word", async () => {
    const item = inventory.required[0];
    item.path = "../outside.docx";
    expect((await run(...focused, exportsDir)).cases[0].reason).toMatch(/relative/);
    item.path = "sample-0.docx";
    item.sha256 = "0".repeat(64);
    expect((await run(...focused, exportsDir)).cases[0].reason).toMatch(/SHA-256/);
    unlinkSync(join(root, item.path));
    expect((await run(...focused, exportsDir)).status).toBe("blocked");
    item.id = "../escape";
    expect((await run("--all", "--check-inputs")).reason).toMatch(/case id/);
    expect(tools.renderWord).not.toHaveBeenCalled();
  });

  it("validates fresh, distinct copies and reports every case on a full comparison", async () => {
    const result = await run("--all", "--exports", exportsDir);
    expect(result).toMatchObject({ status: "match", scope: "all", mode: "comparison" });
    expect(result.cases).toHaveLength(6);
    expect(tools.renderWord).toHaveBeenCalledTimes(18);
    expect(tools.comparePdfs).toHaveBeenCalledTimes(12);
    const paths = tools.renderWord.mock.calls.map(([path]) => path);
    expect(new Set(paths).size).toBe(18);
    expect(readFileSync(paths[0])).toEqual(readFileSync(paths[1]));
    expect(readFileSync(paths[2])).toEqual(readFileSync(join(exportsDir, "sample-0.docx")));
    expect(exitCode(result.status)).toBe(0);
  });

  it("blocks missing exports, hard links and byte copies of the source", async () => {
    unlinkSync(join(exportsDir, "sample-0.docx"));
    unlinkSync(join(exportsDir, "sample-1.docx"));
    linkSync(join(root, "sample-1.docx"), join(exportsDir, "sample-1.docx"));
    copyFileSync(join(root, "sample-2.docx"), join(exportsDir, "sample-2.docx"));
    const result = await run("--all", "--exports", exportsDir);
    expect(result.status).toBe("blocked");
    expect(result.cases[0].status).toBe("blocked");
    expect(result.cases[1].reason).toMatch(/original/);
    expect(result.cases[2].reason).toMatch(/byte copy/);
    expect(result.cases[5].status).toBe("match");
  });

  it("keeps a stable reference distinct from a measured export difference", async () => {
    expect((await run("--case", "sample-0", "--references")).status).toBe("stable");
    expect(tools.renderWord).toHaveBeenCalledTimes(2);
    tools.comparePdfs.mockResolvedValueOnce({ status: "match" }).mockResolvedValueOnce({ status: "different" });
    const result = await run(...focused, exportsDir);
    expect(result.status).toBe("different");
    expect(exitCode(result.status)).toBe(1);
  });

  it("blocks unstable references without rendering the export", async () => {
    tools.comparePdfs.mockResolvedValueOnce({ status: "different" });
    const result = await run(...focused, exportsDir);
    expect(result.status).toBe("blocked");
    expect(result.cases[0].reason).toMatch(/Unstable/);
    expect(tools.renderWord).toHaveBeenCalledTimes(2);
    expect(exitCode(result.status)).toBe(2);
  });

  it("blocks unavailable Word, environment drift and changed originals", async () => {
    tools.renderWord.mockImplementationOnce(() => { throw new Error("Word unavailable"); });
    expect((await run(...focused, exportsDir)).cases[0].reason).toMatch(/unavailable/);
    tools.renderWord.mockReturnValueOnce({ build: "B" });
    expect((await run(...focused, exportsDir)).cases[0].reason).toMatch(/environment/);
    tools.rasterEnvironment.mockReturnValueOnce({ version: "2", dpi: 144 });
    expect((await run(...focused, exportsDir)).status).toBe("blocked");
    tools.renderWord.mockImplementationOnce(() => {
      writeFileSync(join(root, "sample-0.docx"), "changed");
      return { build: "A" };
    });
    expect((await run(...focused, exportsDir)).cases[0].reason).toMatch(/SHA-256/);
  });

  it("rejects active content, split external fields and data links", async () => {
    for (const extra of [
      "<w:linkStyles/>", "<w:updateFields/>", "<w:altChunk/>",
      '<w:instrText>INCLUDE</w:instrText><w:instrText>TEXT</w:instrText>',
      '<w:fldSimple w:instr="DATE"/><w:fldSimple w:instr="INCLUDETEXT"/>',
      '<Relationship Type="urn:example/data" TargetMode="external" Target="https://example.invalid"/>',
      '<Relationship Type="urn:example/data" Target="https://example.invalid"/>',
      '<Relationship Type="urn:example/data" TargetMode="External" Target="https://example.invalid"/>',
      '<Relationship Type="urn:example/attachedTemplate" TargetMode="External" Target="file://host/share"/>',
    ]) await expect(inspectDocx(await docx("x", extra))).rejects.toThrow();
  });
});
