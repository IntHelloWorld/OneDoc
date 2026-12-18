import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, relative, resolve, sep, win32 } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { SaxesParser } from "saxes";

const MAX_INPUT = 32 * 1024 * 1024;
export const REQUIRED_COUNT = 7;

export function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function localFile(root, name) {
  if (typeof name !== "string" || !name || win32.isAbsolute(name) || /[:\0]/.test(name) ||
      name.split(/[\\/]/).includes("..")) {
    throw new Error("Invalid relative input path");
  }
  const file = realpathSync(resolve(root, name));
  const rel = relative(root, file);
  if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) {
    throw new Error("Input resolves outside its directory");
  }
  return file;
}

export function selectInputs(manifest, { all, caseId, compatibility }) {
  const inventory = JSON.parse(readFileSync(manifest, "utf8"));
  const root = realpathSync(dirname(dirname(manifest)));
  if (!Array.isArray(inventory.required)) throw new Error("Invalid required inventory");
  const required = inventory.required;
  if (all && required.length !== REQUIRED_COUNT) {
    throw new Error("Full run requires seven DOCX inputs");
  }
  if (compatibility && (!Array.isArray(inventory.compatibilityOnly) ||
      inventory.compatibilityOnly.length !== 2)) {
    throw new Error("Expected both compatibility inputs");
  }
  const records = all ? [...required] : required.filter(item => item.id === caseId);
  if (!all && records.length !== 1) throw new Error("Expected one matching required case");
  if (compatibility) records.push(...inventory.compatibilityOnly);
  const ids = new Set();
  const hashes = new Set();
  const optional = new Set([".doc", ".dotx"]);
  return records.map(({ id, path, sha256, bytes }, index) => {
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]*$/i.test(id) ||
        /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(id) || ids.has(id.toLowerCase())) {
      throw new Error("Invalid or duplicate case id");
    }
    ids.add(id.toLowerCase());
    if (typeof sha256 !== "string" || !/^[\da-f]{64}$/i.test(sha256) ||
        hashes.has(sha256.toLowerCase()) || !Number.isSafeInteger(bytes) || bytes <= 0) {
      throw new Error("Invalid or duplicate input fingerprint");
    }
    hashes.add(sha256.toLowerCase());
    const extension = extname(path).toLowerCase();
    if (index < required.length ? extension !== ".docx" : !optional.delete(extension)) {
      throw new Error("Unexpected input format");
    }
    return { id, path, root, bytes, sha256: sha256.toLowerCase() };
  });
}

function readFile(file) {
  const stat = statSync(file);
  if (!stat.isFile() || !stat.size || stat.size > MAX_INPUT) throw new Error("Invalid file or size");
  return readFileSync(file);
}

export function readSource(input) {
  const path = localFile(input.root, input.path);
  const bytes = readFile(path);
  if (bytes.length !== input.bytes || digest(bytes) !== input.sha256) {
    throw new Error("Source size or SHA-256 mismatch");
  }
  return { path, bytes };
}

export function readExport(directory, id, original) {
  const path = localFile(realpathSync(directory), id + ".docx");
  const a = statSync(original, { bigint: true });
  const b = statSync(path, { bigint: true });
  if (a.dev === b.dev && a.ino === b.ino) throw new Error("Export points to original");
  return { path, bytes: readFile(path) };
}

// A missing local template or Word's Normal identifier cannot supply external styles.
// Refuse network and mapped targets before passing a package to Office.
function inertTemplate(target) {
  if (/^normal$/i.test(target)) return true;
  if (process.platform !== "win32" || !/^file:\/\/\/[a-z]:[\\/]/i.test(target)) return false;
  const file = fileURLToPath(target);
  if (file.slice(0, 2).toUpperCase() !== process.env.SystemDrive?.toUpperCase()) return false;
  try {
    statSync(file);
    return false;
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  }
}

function inspectXml(xml) {
  const parser = new SaxesParser({ xmlns: true });
  const instructions = [];
  let instruction = false;
  parser.on("doctype", () => { throw new Error("Unexpected XML DTD"); });
  parser.on("opentag", tag => {
    const attrs = Object.fromEntries(Object.values(tag.attributes).map(a => [a.local, a.value]));
    if (tag.local === "Relationship") {
      const type = attrs.Type.split("/").at(-1);
      if (attrs.TargetMode !== undefined && !["Internal", "External"].includes(attrs.TargetMode)) {
        throw new Error("Invalid relationship target mode");
      }
      if (attrs.TargetMode !== "External" && /^(?:[a-z][\w+.-]*:|[\\/]{2})/i.test(attrs.Target)) {
        throw new Error("Invalid internal relationship");
      }
      if (/^(vbaProject|control|activeXControlBinary|aFChunk)$/i.test(type)) {
        throw new Error("Active relationship");
      }
      if (attrs.TargetMode === "External" && type !== "hyperlink" &&
          !(type === "attachedTemplate" && inertTemplate(attrs.Target))) {
        throw new Error("External data relationship");
      }
    }
    if (tag.local === "OLEObject" && attrs.Type !== "Embed") throw new Error("Linked OLE");
    if (/^(mailMerge|altChunk|control)$/.test(tag.local) ||
        (/^(linkStyles|updateFields)$/.test(tag.local) && !/^(false|off|0)$/.test(attrs.val))) {
      throw new Error("Active content or automatic refresh");
    }
    if (tag.local === "fldSimple") instructions.push(" ", attrs.instr, " ");
    if (tag.local === "instrText") instruction = true;
    if (tag.local === "fldChar") instructions.push(" ");
  });
  const collect = value => { if (instruction) instructions.push(value); };
  parser.on("text", collect);
  parser.on("cdata", collect);
  parser.on("closetag", tag => { if (tag.local === "instrText") instruction = false; });
  parser.write(xml).close();
  if (/\b(?:DDEAUTO|DDE|LINK|INCLUDEPICTURE|INCLUDETEXT|DATABASE|IMPORT|RD|MACROBUTTON)\b/i
      .test(instructions.join(""))) {
    throw new Error("External or active field");
  }
}

// Read XML only. The exact original byte buffer, never a repackaged document, goes to Word.
export async function inspectDocx(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files);
  if (!zip.file("word/document.xml") || !zip.file("[Content_Types].xml") || entries.length > 512) {
    throw new Error("Invalid DOCX inventory");
  }
  let remaining = 64 * 1024 * 1024;
  for (const entry of entries) {
    if (entry.dir) continue;
    if (entry.unsafeOriginalName !== entry.name ||
        /(^|\/)(?:vbaProject\.bin|activeX\/)/i.test(entry.name)) {
      throw new Error("Unsafe DOCX entry");
    }
    if (!/\.(?:xml|rels)$/i.test(entry.name)) continue;
    const chunks = [];
    for await (const chunk of Readable.wrap(entry.nodeStream())) {
      remaining -= chunk.length;
      if (remaining < 0) throw new Error("Excessive DOCX XML size");
      chunks.push(chunk);
    }
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    if (entry.name === "[Content_Types].xml" &&
        (!xml.includes("wordprocessingml.document.main+xml") || /macroenabled|vbaProject|activeX/i.test(xml))) {
      throw new Error("Expected macro-free DOCX");
    }
    inspectXml(xml);
  }
}
