import { invoke } from "@tauri-apps/api/core";
import type {
  DocBlock,
  DocDocument,
  DocxParagraphInfo,
  DocxPatchOperation,
  DocxPatchResult,
  FontCheckResult,
  OdPackagePayload,
  OdSaveResult,
  PdfExportResult,
} from "../../types/document";
import type { DocStyleOverrides, StyleProfile } from "../../types/style";
import {
  computeHeadingDisplay,
  isHeadingLevelManaged,
} from "../headingNumbering";

/**
 * Clone `doc` and inject transient computed `numPrefix` + cleaned `text` onto heading blocks
 * for Rust compilation/export (`exportDocx`, `exportDocxRedline`, `exportPdf`,
 * `compileOdPreviewBase64`) without ever mutating or persisting `numPrefix` in `.od` source.
 */
export function prepareDocForCompile(
  doc: DocDocument,
  style: StyleProfile
): DocDocument {
  const numbering = style.numbering;
  if (!numbering.enabled) {
    return {
      ...doc,
      blocks: doc.blocks.map((b) => ({ ...b })),
    };
  }

  const displayMap = computeHeadingDisplay(doc.blocks, numbering);
  const preparedBlocks: DocBlock[] = doc.blocks.map((block) => {
    if (block.type !== "heading") return block;
    if (!isHeadingLevelManaged(block.level, numbering)) {
      return block;
    }
    const display = displayMap.get(block.id);
    const prefix = display?.prefix ?? "";
    const cleanText = display?.text ?? block.text;
    if (prefix) {
      return { ...block, numPrefix: prefix, text: cleanText };
    }
    if (block.numPrefix !== undefined || cleanText !== block.text) {
      const { numPrefix: _omit, ...rest } = block;
      return { ...rest, text: cleanText };
    }
    return block;
  });

  return {
    ...doc,
    blocks: preparedBlocks,
  };
}

export async function readOdFile(path: string): Promise<OdPackagePayload> {
  return invoke<OdPackagePayload>("read_od_file", { path });
}

export async function writeOdFile(
  path: string,
  doc: DocDocument,
  templateSnapshot: StyleProfile,
  docOverrides?: DocStyleOverrides | null,
  workspaceRoot?: string | null,
  sourceOdPath?: string | null,
  fallbackAssets?: Record<string, string> | null,
  opts?: { createNew?: boolean }
): Promise<OdSaveResult> {
  if (opts?.createNew) {
    return invoke<OdSaveResult>("create_od_file", {
      path,
      doc,
      templateSnapshot,
      docOverrides: docOverrides ?? null,
      workspaceRoot: workspaceRoot ?? null,
    });
  }
  return invoke<OdSaveResult>("write_od_file", {
    path,
    doc,
    templateSnapshot,
    docOverrides: docOverrides ?? null,
    workspaceRoot: workspaceRoot ?? null,
    sourceOdPath: sourceOdPath ?? null,
    fallbackAssets: fallbackAssets ?? null,
  });
}

export async function compileOdPreviewBase64(
  doc: DocDocument,
  style: StyleProfile,
  odPath?: string | null,
  workspaceRoot?: string | null
): Promise<string> {
  const preparedDoc = prepareDocForCompile(doc, style);
  return invoke<string>("compile_od_preview_base64", {
    doc: preparedDoc,
    style,
    odPath: odPath ?? null,
    workspaceRoot: workspaceRoot ?? null,
  });
}

export async function extractOdText(path: string): Promise<string> {
  return invoke<string>("extract_od_text", { path });
}

/**
 * Security boundary: ONLY for explicit user file-dialog image insertion UI.
 * NEVER expose this function to AI Agent tools.
 */
export async function readLocalImageDataUri(
  imagePath: string,
  workspaceRoot?: string | null
): Promise<string> {
  return invoke<string>("read_local_image_data_uri", {
    imagePath,
    workspaceRoot: workspaceRoot ?? null,
  });
}

export async function exportDocx(
  doc: DocDocument,
  style: StyleProfile,
  outputPath: string,
  workspaceRoot?: string | null,
  odPath?: string | null
): Promise<string> {
  const preparedDoc = prepareDocForCompile(doc, style);
  return invoke<string>("export_docx", {
    doc: preparedDoc,
    style,
    outputPath,
    workspaceRoot: workspaceRoot ?? null,
    odPath: odPath ?? null,
  });
}

export async function exportDocxRedline(
  baseDoc: DocDocument,
  proposedDoc: DocDocument,
  style: StyleProfile,
  outputPath: string,
  author?: string,
  odPath?: string | null
): Promise<string> {
  const preparedBase = prepareDocForCompile(baseDoc, style);
  const preparedProposed = prepareDocForCompile(proposedDoc, style);
  return invoke<string>("export_docx_redline", {
    baseDoc: preparedBase,
    proposedDoc: preparedProposed,
    style,
    outputPath,
    author: author ?? null,
    odPath: odPath ?? null,
  });
}

export async function exportPdf(
  doc: DocDocument,
  style: StyleProfile,
  outputPath: string,
  workspaceRoot?: string | null,
  htmlContent?: string | null,
  odPath?: string | null
): Promise<PdfExportResult> {
  const preparedDoc = prepareDocForCompile(doc, style);
  return invoke<PdfExportResult>("export_pdf", {
    doc: preparedDoc,
    style,
    outputPath,
    workspaceRoot: workspaceRoot ?? null,
    htmlContent: htmlContent ?? null,
    odPath: odPath ?? null,
  });
}

export async function checkInstalledFonts(
  fonts: string[]
): Promise<FontCheckResult[]> {
  return invoke<FontCheckResult[]>("check_installed_fonts", { fonts });
}

export async function importDocxToAstWithMapping(
  path: string,
  styleProfileId: string,
  roleOverrides?: Record<string, string> | null
): Promise<DocDocument> {
  return invoke<DocDocument>("import_docx_to_ast_with_mapping", {
    path,
    styleProfileId,
    roleOverrides: roleOverrides ?? null,
  });
}

export async function extractDocxText(path: string): Promise<string> {
  return invoke<string>("extract_docx_text", { path });
}

export async function extractPdfText(path: string): Promise<string> {
  return invoke<string>("extract_pdf_text", { path });
}

export async function inspectDocxParagraphs(
  path: string
): Promise<DocxParagraphInfo[]> {
  return invoke<DocxParagraphInfo[]>("inspect_docx_paragraphs", { path });
}

export async function patchDocx(
  sourcePath: string,
  outputPath: string,
  operations: DocxPatchOperation[],
  author?: string
): Promise<DocxPatchResult> {
  return invoke<DocxPatchResult>("patch_docx", {
    sourcePath,
    outputPath,
    operations,
    author: author ?? null,
  });
}
