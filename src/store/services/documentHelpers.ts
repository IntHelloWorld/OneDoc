import { isPlainTextJsonFile } from "../../lib/docUtils";
import { astToMarkdown } from "../../lib/markdown";
import { isAbsoluteFsPath, joinFsPath } from "../../lib/pathUtils";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";
import { createWelcomeDocument } from "../../presets/welcomeDocument";
import {
  normalizeBlocksAgainstProfile,
  serializeBlocksWithLineMap,
} from "../../lib/odxml";
import { normalizeDocumentFields } from "../../lib/templateFields";
import type { DocDocument } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import type { FileKind } from "../../types/workspace";
import type { AppState } from "../types";

export { MAX_UNDO_STEPS } from "./historyManager";

export function sameStudioSession(before: AppState, latest: AppState) {
  return before.styleStudioOpen === latest.styleStudioOpen &&
    before.templateStudioContext === latest.templateStudioContext;
}

export function sameStudioTarget(before: AppState, latest: AppState) {
  return sameStudioSession(before, latest) &&
    before.document.id === latest.document.id &&
    before.activeFilePath === latest.activeFilePath &&
    before.activeFileKind === latest.activeFileKind &&
    before.editRevision === latest.editRevision;
}

let nextDocIdSeq = 0;

export function createUniqueDocId(prefix: string): string {
  nextDocIdSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${nextDocIdSeq}`;
}

export function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function replaceTextCount(
  source: string,
  find: string,
  replace: string,
  caseSensitive: boolean
): { next: string; count: number } {
  if (!find || !source) return { next: source, count: 0 };
  const flags = caseSensitive ? "g" : "gi";
  const re = new RegExp(escapeRegExp(find), flags);
  let count = 0;
  const next = source.replace(re, () => {
    count++;
    return replace;
  });
  return { next, count };
}

export function resolveExportOutputPath(
  explicitPath: string | undefined,
  workspacePath: string | null,
  defaultFileName: string
): { isExplicit: boolean; path: string } {
  if (explicitPath) {
    const resolved =
      !isAbsoluteFsPath(explicitPath) && workspacePath
        ? joinFsPath(workspacePath, explicitPath)
        : explicitPath;
    return { isExplicit: true, path: resolved };
  }
  const fallback = workspacePath
    ? joinFsPath(workspacePath, defaultFileName)
    : defaultFileName;
  return { isExplicit: false, path: fallback };
}

export function createEmptyExternalDoc(
  prefix: string,
  fileName: string,
  styleProfileId: string
): DocDocument {
  return {
    id: createUniqueDocId(prefix),
    title: fileName.replace(/\.[^.]+$/i, "") || fileName,
    styleProfileId,
    updatedAt: new Date().toISOString(),
    blocks: [],
  };
}

function serializeDocumentToRawText(
  doc: DocDocument,
  kind: FileKind | "welcome"
): string {
  if (kind !== "txt") return astToMarkdown(doc);
  return doc.blocks
    .map((b) => {
      switch (b.type) {
        case "title":
        case "subtitle":
          return b.text;
        case "heading":
          return `${b.numPrefix ?? ""}${b.text}`;
        case "paragraph":
          return b.runs.map((r) => r.text).join("");
        case "list":
          return b.items
            .map((it) => it.map((r) => r.text).join(""))
            .join("\n");
        case "quote":
          return b.title ? `${b.title}: ${b.text}` : b.text;
        case "code_block":
          return b.code;
        case "table":
          return [b.headers.join("\t"), ...b.rows.map((r) => r.join("\t"))]
            .filter(Boolean)
            .join("\n");
        default:
          return "";
      }
    })
    .filter((line) => line.length > 0)
    .join("\n");
}

export interface InitialDocumentBundle {
  initialTemplateSnapshot: StyleProfile;
  initialDoc: DocDocument;
  initialRaw: string;
  initialOdXml: string;
}

/**
 * Lazy serialization by active file type (OD-4 B):
 * - `.od`: canonical source is `odDocXml`; skips eager `astToMarkdown` (`rawText` stays `""`).
 * - `.md` / `.txt`: canonical source is `rawText`; skips eager `odDocXml` (Agent tools serialize on demand).
 * - `welcome`: supports both Markdown source editor and live DOCX preview; keeps both in sync.
 */
export function deriveDocumentRepresentations(opts: {
  doc: DocDocument;
  kind: FileKind | "welcome";
  fileName: string;
  activeStyle: StyleProfile;
  prevRawText?: string;
  overrideRawText?: string;
  overrideOdDocXml?: string;
}): { rawText: string; odDocXml: string } {
  const { doc, kind, fileName, activeStyle } = opts;
  if (isPlainTextJsonFile(kind, fileName)) {
    return {
      rawText: opts.overrideRawText ?? opts.prevRawText ?? "",
      odDocXml: "",
    };
  }
  if (kind === "od") {
    const fields = normalizeDocumentFields(doc.fields);
    return {
      rawText: "",
      odDocXml:
        opts.overrideOdDocXml ??
        serializeBlocksWithLineMap(doc.blocks, {
          profile: activeStyle,
          ...(fields ? { fields } : {}),
        }).xml,
    };
  }
  if (kind === "md" || kind === "txt") {
    return {
      rawText: opts.overrideRawText ?? serializeDocumentToRawText(doc, kind),
      odDocXml: "",
    };
  }
  if (kind === "welcome") {
    const fields = normalizeDocumentFields(doc.fields);
    return {
      rawText: opts.overrideRawText ?? serializeDocumentToRawText(doc, kind),
      odDocXml:
        opts.overrideOdDocXml ??
        serializeBlocksWithLineMap(doc.blocks, {
          profile: activeStyle,
          ...(fields ? { fields } : {}),
        }).xml,
    };
  }
  return {
    rawText: opts.overrideRawText ?? opts.prevRawText ?? "",
    odDocXml: "",
  };
}

export function createInitialDocumentBundle(): InitialDocumentBundle {
  const initialTemplateSnapshot = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  const rawInitialDoc = createWelcomeDocument();
  const initialNormalized = normalizeBlocksAgainstProfile(
    rawInitialDoc.blocks,
    initialTemplateSnapshot,
    { migrateLegacyNum: true }
  );
  const initialDoc: DocDocument = {
    ...rawInitialDoc,
    blocks: initialNormalized.blocks,
  };
  const initialRaw = astToMarkdown(initialDoc);
  const initialFields = normalizeDocumentFields(initialDoc.fields);
  const initialOdXml = serializeBlocksWithLineMap(initialDoc.blocks, {
    profile: initialTemplateSnapshot,
    ...(initialFields ? { fields: initialFields } : {}),
  }).xml;
  return { initialTemplateSnapshot, initialDoc, initialRaw, initialOdXml };
}
