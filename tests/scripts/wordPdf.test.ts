import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { degrees, PDFDocument, PDFName, PDFNumber, type PDFPage, rgb } from "pdf-lib";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exitCode, parseOptions, runComparison } from "../../scripts/compare-word.mjs";
import { digest } from "../../scripts/word-comparison/inputs.mjs";
import { comparePdfs, rasterEnvironment } from "../../scripts/word-comparison/pdf.mjs";

// Exercise real PDF parsing and the complete PPM/PNG paths without installing Poppler.
const poppler = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawnSync: poppler }));
let directory: string;
const fixtures = new Map<string, Buffer[]>();

async function createPdf(
  name: string, values: (number | { blue: number, x: number })[], configure?: (page: PDFPage) => void
) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(name);
  const rasters = values.map((square) => {
    const { blue, x } = typeof square === "number" ? { blue: square, x: 5 } : square;
    const page = pdf.addPage([3, 2]);
    // Half a point spans one pixel at 144 DPI. Coordinates start on the last row.
    page.drawRectangle({ x: x / 2, y: 0, width: 0.5, height: 0.5, color: rgb(0, 0, blue / 255) });
    configure?.(page);
    const pixels = Buffer.alloc(6 * 4 * 3, 255);
    pixels.set([0, 0, blue], (3 * 6 + x) * 3);
    return Buffer.concat([Buffer.from("P6\n6 4\n255\n"), pixels]);
  });
  const bytes = Buffer.from(await pdf.save());
  fixtures.set(bytes.toString("base64"), rasters);
  const path = join(directory, name + ".pdf");
  writeFileSync(path, bytes);
  return path;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "onedoc-pdf-"));
  poppler.mockReset().mockImplementation((command: string, args: string[], { input }: { input: Buffer }) => {
    expect(command).toBe("pdftoppm");
    expect(args).toContain("-singlefile");
    expect(args).not.toContain("-cropbox");
    expect(args[args.indexOf("-r") + 1]).toBe("144");
    const page = Number(args[args.indexOf("-f") + 1]);
    expect(args[args.indexOf("-l") + 1]).toBe(String(page));
    const stdout = fixtures.get(input.toString("base64"))![page - 1];
    return { status: 0, stdout, stderr: Buffer.alloc(0) };
  });
});

afterEach(() => {
  fixtures.clear();
  rmSync(directory, { recursive: true });
});

describe("full-page Word PDF comparison", () => {
  it("fails the delivery run when the export shifts one mark by a pixel on the last page", async () => {
    const docx = async (indent: number) => {
      const file = new JSZip();
      file.file("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
      file.file("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:body><w:p><w:r><w:t>Cover</w:t></w:r></w:p>' +
        '<w:p><w:pPr><w:pageBreakBefore/><w:ind w:left="' + indent + '"/></w:pPr>' +
        '<w:r><w:t>Mark</w:t></w:r></w:p></w:body></w:document>');
      return file.generateAsync({ type: "nodebuffer" });
    };
    // Ten twips map to one pixel at the fixed comparison resolution.
    const source = await docx(50);
    const exported = await docx(40);
    const manifest = join(directory, "cases", "manifest.json");
    mkdirSync(join(directory, "cases"));
    writeFileSync(join(directory, "original.docx"), source);
    writeFileSync(join(directory, "delivery.docx"), exported);
    writeFileSync(manifest, JSON.stringify({ required: [
      { id: "delivery", path: "original.docx", bytes: source.length, sha256: digest(source) },
    ] }));
    const original = await createPdf("original", [32, 120]);
    const shifted = await createPdf("shifted", [32, { blue: 120, x: 4 }]);
    const options = parseOptions(["--case", "delivery", "--manifest", manifest, "--exports", directory]);
    const report = await runComparison(options, directory, {
      comparePdfs,
      rasterEnvironment: () => ({ dpi: 144 }),
      renderWord(input: string, output: string) {
        const bytes = readFileSync(input);
        if (!bytes.equals(source) && !bytes.equals(exported)) throw new Error("Unexpected render input");
        copyFileSync(bytes.equals(source) ? original : shifted, output);
        return { build: "synthetic" };
      },
    });
    expect(exitCode(report.status)).toBe(1);
    expect(JSON.parse(readFileSync(join(directory, "report.json"), "utf8"))).toMatchObject({
      status: "different",
      cases: [{
        stability: { status: "match", comparedPages: 2, changedPixels: 0 },
        comparison: {
          status: "different", comparedPages: 2, firstAffectedPage: 2, changedPixels: 2,
          pages: [{ changedPixels: 0 }, {
            changedPixels: 2, boundingBox: { x: 4, y: 3, width: 2, height: 1 }, differenceFile: "page-2.png",
          }],
        },
      }],
    });
    expect(readdirSync(join(directory, "delivery", "export-differences"))).toEqual(["page-2.png"]);
  });

  it("records the Poppler version, page box, resolution and color policy", () => {
    poppler.mockReturnValueOnce({ status: 0, stderr: Buffer.from("pdftoppm version 25.01.0\r\n") });
    expect(rasterEnvironment()).toMatchObject({
      version: "25.01.0", dpi: 144, pageBox: "MediaBox", color: expect.stringContaining("RGB8"),
    });
    expect(poppler).toHaveBeenCalledWith("pdftoppm", ["-v"], expect.anything());
  });

  it("ignores metadata when all rendered pixels match", async () => {
    const a = await createPdf("first", [99, 240]);
    const b = await createPdf("second", [99, 240]);
    expect(readFileSync(a).equals(readFileSync(b))).toBe(false);
    const report = await comparePdfs(a, b, directory);
    expect(report).toMatchObject({ status: "match", comparedPages: 2, changedPixels: 0 });
    expect(report).not.toHaveProperty("firstAffectedPage");
    expect(poppler).toHaveBeenCalledTimes(4);
    expect(readdirSync(directory)).toHaveLength(2);
  });

  it("counts a one-unit change at the last pixel and preserves it in the difference image", async () => {
    const a = await createPdf("first", [8, 111]);
    const b = await createPdf("second", [8, 110]);
    const report = await comparePdfs(a, b, directory);
    expect(report).toMatchObject({ status: "different", firstAffectedPage: 2, changedPixels: 1 });
    expect(report.pages[1]).toMatchObject({
      page: 2, reason: "pixels", changedPixels: 1,
      boundingBox: { x: 5, y: 3, width: 1, height: 1 }, differenceFile: "page-2.png",
    });
    const png = readFileSync(join(directory, report.pages[1].differenceFile));
    const image = await (await PDFDocument.create()).embedPng(png);
    expect([image.width, image.height]).toEqual([6, 4]);
    const data = png.indexOf("IDAT") + 4;
    const rows = inflateSync(png.subarray(data, data + png.readUInt32BE(data - 8)));
    const expected = Buffer.alloc(4 * (6 * 3 + 1));
    expected[expected.length - 1] = 1;
    expect(rows).toEqual(expected);
  });

  it("detects reordering and reports every affected page", async () => {
    const a = await createPdf("first", [23, 80, 0]);
    const b = await createPdf("second", [80, 23, 0]);
    const report = await comparePdfs(a, b, directory);
    expect(report).toMatchObject({
      status: "different", firstAffectedPage: 1, comparedPages: 3, changedPixels: 2,
      pages: [{ changedPixels: 1 }, { changedPixels: 1 }, { changedPixels: 0 }],
    });
  });

  it("rejects missing and extra pages even when the shared prefix matches", async () => {
    const a = await createPdf("first", [13, 7]);
    const b = await createPdf("second", [13]);
    for (const [one, two, reason] of [[a, b, "missing-page"], [b, a, "extra-page"]]) {
      expect(await comparePdfs(one, two, directory)).toMatchObject({
        status: "different", firstAffectedPage: 2, comparedPages: 1,
        pages: [{ changedPixels: 0 }, { page: 2, reason }],
      });
    }
  });

  it.each([
    ["MediaBox", (p: PDFPage) => p.setMediaBox(0, 0, 2.999, 2)],
    ["CropBox", (p: PDFPage) => p.setCropBox(0, 0, 2, 2)],
    ["TrimBox", (p: PDFPage) => p.setTrimBox(1, 0, 2, 1)],
    ["BleedBox", (p: PDFPage) => p.setBleedBox(0, 0, 3, 1)],
    ["ArtBox", (p: PDFPage) => p.setArtBox(0, 0, 2, 1)],
    ["rotation", (p: PDFPage) => p.setRotation(degrees(180))],
  ] as const)("checks exact %s before rasterization even at the same pixel size", async (_, change) => {
    const a = await createPdf("first", [1]);
    const b = await createPdf("second", [1], change);
    expect(await comparePdfs(a, b, directory)).toMatchObject({
      status: "different", firstAffectedPage: 1, comparedPages: 0,
      pages: [{ reason: "page-geometry" }],
    });
    expect(poppler).not.toHaveBeenCalled();
  });

  it("blocks invalid, oversized and nonstandard page geometry before rendering", async () => {
    const a = await createPdf("reference", [1]);
    const empty = await createPdf("empty", [1], p => p.setMediaBox(0, 0, 0, 3));
    const huge = await createPdf("huge", [1], p => p.setMediaBox(0, 0, 4000, 4000));
    const scaled = await createPdf("scaled", [1], p => {
      p.node.set(PDFName.of("UserUnit"), PDFNumber.of(2));
    });
    await expect(comparePdfs(a, empty, directory)).rejects.toThrow(/page box/);
    await expect(comparePdfs(a, huge, directory)).rejects.toThrow(/megapixels/);
    await expect(comparePdfs(a, scaled, directory)).rejects.toThrow(/page unit/);
    expect(poppler).not.toHaveBeenCalled();
  });

  it("blocks failed, incomplete, cropped and warning-bearing rasters", async () => {
    const a = await createPdf("first", [1]);
    const b = await createPdf("second", [1]);
    const stdout = Buffer.from("P6\n6 4\n255\n");
    for (const response of [
      { error: new Error("pdftoppm unavailable") },
      { status: 1, stderr: "cannot open" },
      { status: 0, stdout, stderr: "font warning" },
      { status: 0, stdout, stderr: "" },
      { status: 0, stdout: Buffer.concat([Buffer.from("P6\n4 6\n255\n"), Buffer.alloc(72)]), stderr: "" },
    ]) {
      poppler.mockReturnValueOnce(response);
      await expect(comparePdfs(a, b, directory)).rejects.toThrow(/pdftoppm|complete/);
    }
  });
});
