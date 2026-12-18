import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import { PDFDocument, PDFName, PDFNumber } from "pdf-lib";

const DPI = 144;
const RASTER_ARGS = [
  "-singlefile", "-r", String(DPI), "-freetype", "yes",
  "-aa", "yes", "-aaVector", "yes", "-thinlinemode", "none",
];

function runPoppler(args, options) {
  const result = spawnSync("pdftoppm", args, { windowsHide: true, timeout: 60_000, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`pdftoppm failed (${result.signal ?? result.status}): ${result.stderr}`);
  }
  return result;
}

export function rasterEnvironment() {
  const { stderr } = runPoppler(["-v"]);
  const version = /^pdftoppm version (\S+)/.exec(stderr.toString())?.[1];
  if (!version) throw new Error("Unknown pdftoppm version");
  return {
    name: "pdftoppm",
    version,
    dpi: DPI,
    color: "Binary PPM, RGB8, Poppler default profiles, white background",
    pageBox: "MediaBox",
    annotations: "visible",
    args: [...RASTER_ARGS],
  };
}

function pageGeometry(page) {
  const boxes = {
    media: page.getMediaBox(),
    crop: page.getCropBox(),
    bleed: page.getBleedBox(),
    trim: page.getTrimBox(),
    art: page.getArtBox(),
  };
  for (const box of Object.values(boxes)) {
    if (!Object.values(box).every(Number.isFinite) || box.width <= 0 || box.height <= 0) {
      throw new Error("Invalid PDF page box");
    }
  }
  const rotation = page.getRotation().angle;
  const unit = page.node.lookupMaybe(PDFName.of("UserUnit"), PDFNumber);
  if (rotation % 90 !== 0 || (unit && unit.asNumber() !== 1)) {
    throw new Error("Unsupported PDF rotation or page unit");
  }
  const sideways = rotation % 180 !== 0;
  const width = Math.ceil((sideways ? boxes.media.height : boxes.media.width) * DPI / 72);
  const height = Math.ceil((sideways ? boxes.media.width : boxes.media.height) * DPI / 72);
  // Bound the memory needed by the two RGB buffers and a difference image.
  if (width * height > 32 * 1024 * 1024) throw new Error("PDF page exceeds 32 megapixels");
  return { boxes, rotation, width, height };
}

async function loadPages(path) {
  const bytes = await readFile(path);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  const pages = pdf.getPages().map(pageGeometry);
  if (!pages.length || pages.length !== pdf.catalog.Pages().Count().asNumber()) {
    throw new Error("Invalid PDF page count");
  }
  return { bytes, pages };
}

// Use the same bytes for geometry and rasterization. A clean exit with a warning
// can still mean Poppler substituted a font or skipped part of a broken page.
function rasterize(bytes, page, { width, height }) {
  const args = [...RASTER_ARGS, "-f", String(page), "-l", String(page), "-"];
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`);
  const length = header.length + width * height * 3;
  const { stdout, stderr } = runPoppler(args, { input: bytes, maxBuffer: length + 1024 });
  if (stderr.length) throw new Error(`pdftoppm page ${page}: ${stderr}`);
  if (stdout.length !== length || !stdout.subarray(0, header.length).equals(header)) {
    throw new Error(`Expected a complete ${width}x${height} RGB raster for page ${page}`);
  }
  return stdout.subarray(header.length);
}

function chunk(name, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(name, 4, "ascii");
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

// RGB8 PNG, filter byte zero on every row. Unchanged pixels are black.
function differencePng(width, height, rows) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function comparePixels(a, b, { width, height }, page, directory) {
  if (a.equals(b)) return { changedPixels: 0 };
  const rows = Buffer.alloc((width * 3 + 1) * height);
  let changedPixels = 0;
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      if (a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2]) continue;
      changedPixels++;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
      for (let c = i; c < i + 3; c++) rows[c + y + 1] = Math.abs(a[c] - b[c]);
    }
  }
  const differenceFile = `page-${page}.png`;
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, differenceFile), differencePng(width, height, rows), { flag: "wx" });
  return {
    reason: "pixels",
    changedPixels,
    boundingBox: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 },
    differenceFile,
  };
}

export async function comparePdfs(referencePdfPath, otherPdfPath, diffDirectory) {
  const reference = await loadPages(referencePdfPath);
  const other = await loadPages(otherPdfPath);
  const referencePageCount = reference.pages.length;
  const otherPageCount = other.pages.length;
  const pages = [];
  let changedPixels = 0;
  let comparedPages = 0;
  for (let index = 0; index < Math.max(referencePageCount, otherPageCount); index++) {
    const page = index + 1;
    const a = reference.pages[index];
    const b = other.pages[index];
    if (!a || !b) {
      pages.push({ page, reason: a ? "missing-page" : "extra-page", geometry: a ?? b });
    } else if (!isDeepStrictEqual(a, b)) {
      pages.push({ page, reason: "page-geometry", reference: a, other: b });
    } else {
      const diff = await comparePixels(
        rasterize(reference.bytes, page, a), rasterize(other.bytes, page, b), a, page, diffDirectory
      );
      changedPixels += diff.changedPixels;
      comparedPages++;
      pages.push({ page, geometry: a, ...diff });
    }
  }
  const first = pages.find((p) => p.reason);
  return {
    ...(first ? { status: "different", firstAffectedPage: first.page } : { status: "match" }),
    referencePageCount, otherPageCount, comparedPages, changedPixels, pages,
  };
}
