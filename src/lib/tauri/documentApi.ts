import { ask } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import type {
  DocDocument,
  FontCheckResult,
  MultiBodyOperation,
  OdPackagePayload,
  OdSaveResult,
  PdfExportResult,
  TextRun,
} from "../../types/document";
import type { DocStyleOverrides, MultiBodyKey, StyleProfile } from "../../types/style";

export async function readOdFile(path: string): Promise<OdPackagePayload> {
  return invoke<OdPackagePayload>("read_od_file", { path });
}

export type MultiBodyTransaction = { key: MultiBodyKey } & (
  | { action: "edit"; operations: MultiBodyOperation[]; selection: string[]; typing: boolean }
  | { action: "undo" | "redo" }
  | { action: "propose"; summary: string; operations: MultiBodyOperation[]; parentToken?: string }
  | { action: "decide"; token: string; unitIds: string[]; accept: boolean }
);

export type MultiBodyRequest = MultiBodyTransaction | ({ key: MultiBodyKey } & (
  | { action: "save" | "close" }
  | { action: "saveAs"; target: string }
  | { action: "restore" | "discard"; revision: string }
  | { action: "checkpoint"; changes: {
      ownerId: string; blockId: string; before: TextRun[]; after: TextRun[];
    }[] }
));

export async function multiBodySession(request: MultiBodyRequest): Promise<OdPackagePayload | null> {
  return invoke<OdPackagePayload | null>("multi_body_session", { request });
}

export interface UpgradeReview {
  key: MultiBodyKey;
  reviewId: string;
  masterRevision: string;
  previousName: string;
  nextName: string;
  fixedCount: number;
  writableCount: number;
  fieldCount: number;
}

type UpgradeRequest = { key: MultiBodyKey } & (
  | { action: "review"; masterRevision: string }
  | { action: "apply"; reviewId: string; target: string }
  | { action: "cancel"; reviewId: string }
);

export function multiBodyUpgrade(request: UpgradeRequest): Promise<UpgradeReview> {
  return invoke<UpgradeReview>("multi_body_upgrade", { request });
}

export type MultiBodyFormat = "preview" | "print" | "docx" | "pdf";
export type MultiBodyOutputRequest = { key: MultiBodyKey } & (
  | { action: "prepare"; format: MultiBodyFormat }
  | { action: "publish"; renderId: string; target: string }
  | { action: "confirm"; renderId: string }
);

export interface MultiBodyOutputReply {
  key: MultiBodyKey;
  format: MultiBodyFormat;
  renderId: string;
  pages?: number;
  pdfBase64?: string;
  path?: string;
}

export async function multiBodyOutput(request: MultiBodyOutputRequest): Promise<MultiBodyOutputReply> {
  return invoke<MultiBodyOutputReply>("multi_body_output", { request });
}

export async function writeOdFile(
  path: string,
  doc: DocDocument,
  templateSnapshot: StyleProfile,
  docOverrides?: DocStyleOverrides | null,
  workspaceRoot?: string | null,
  sourceOdPath?: string | null,
  fallbackAssets?: Record<string, string> | null,
  opts?: {
    createNew?: boolean;
    directAuthoring?: true;
    expectedDiskRevision?: string;
    nativeTemplateId?: string;
    nativeShellHash?: string;
    nativeTemplateRevision?: string;
    nativeHeadingNumberingMode?: "native" | "suppress";
  }
): Promise<OdSaveResult> {
  const nativeExtra = {
    ...(opts?.nativeTemplateId !== undefined
      ? { nativeTemplateId: opts.nativeTemplateId }
      : {}),
    ...(opts?.nativeShellHash !== undefined
      ? { nativeShellHash: opts.nativeShellHash }
      : {}),
    ...(opts?.nativeTemplateRevision !== undefined
      ? { nativeTemplateRevision: opts.nativeTemplateRevision }
      : {}),
    ...(opts?.nativeHeadingNumberingMode !== undefined
      ? { nativeHeadingNumberingMode: opts.nativeHeadingNumberingMode }
      : {}),
  };
  if (opts?.createNew) {
    return invoke<OdSaveResult>("create_od_file", {
      ...(opts.directAuthoring ? { directAuthoring: true } : {}),
      path,
      doc,
      templateSnapshot,
      docOverrides: docOverrides ?? null,
      workspaceRoot: workspaceRoot ?? null,
      ...nativeExtra,
    });
  }
  return invoke<OdSaveResult>("write_od_file", {
    ...(opts?.expectedDiskRevision !== undefined ? { expectedDiskRevision: opts.expectedDiskRevision } : {}),
    path,
    doc,
    templateSnapshot,
    docOverrides: docOverrides ?? null,
    workspaceRoot: workspaceRoot ?? null,
    sourceOdPath: sourceOdPath ?? null,
    fallbackAssets: fallbackAssets ?? null,
    ...nativeExtra,
  });
}

interface NativeExportOptions {
  nativeTemplateId?: string;
  nativeShellHash?: string;
  nativeTemplateRevision?: string;
  headingNumberingMode?: string;
}

function nativeExportParams(opts?: NativeExportOptions) {
  return {
    ...(opts?.nativeTemplateId !== undefined
      ? { nativeTemplateId: opts.nativeTemplateId }
      : {}),
    ...(opts?.nativeShellHash !== undefined
      ? { nativeShellHash: opts.nativeShellHash }
      : {}),
    ...(opts?.nativeTemplateRevision !== undefined
      ? { nativeTemplateRevision: opts.nativeTemplateRevision }
      : {}),
    ...(opts?.headingNumberingMode !== undefined
      ? { headingNumberingMode: opts.headingNumberingMode }
      : {}),
  };
}

export async function compileOdPreviewBase64(
  doc: DocDocument,
  style: StyleProfile,
  odPath?: string | null,
  workspaceRoot?: string | null,
  opts?: NativeExportOptions
): Promise<string> {
  return invoke<string>("compile_od_preview_base64", {
    doc,
    style,
    odPath: odPath ?? null,
    workspaceRoot: workspaceRoot ?? null,
    ...nativeExportParams(opts),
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
  workspaceRoot?: string | null,
  options?: { directAuthoring: true },
): Promise<string> {
  return invoke<string>("read_local_image_data_uri", {
    imagePath,
    workspaceRoot: workspaceRoot ?? null,
    ...(options?.directAuthoring && { directAuthoring: true }),
  });
}

export async function exportDocx(
  doc: DocDocument,
  style: StyleProfile,
  outputPath: string,
  workspaceRoot?: string | null,
  odPath?: string | null,
  opts?: NativeExportOptions
): Promise<string> {
  return invoke<string>("export_docx", {
    doc,
    style,
    outputPath,
    workspaceRoot: workspaceRoot ?? null,
    odPath: odPath ?? null,
    ...nativeExportParams(opts),
  });
}

export async function exportDocxRedline(
  baseDoc: DocDocument,
  proposedDoc: DocDocument,
  style: StyleProfile,
  outputPath: string,
  author?: string,
  odPath?: string | null,
  opts?: NativeExportOptions
): Promise<string> {
  return invoke<string>("export_docx_redline", {
    baseDoc,
    proposedDoc,
    style,
    outputPath,
    author: author ?? null,
    odPath: odPath ?? null,
    ...nativeExportParams(opts),
  });
}

export async function exportPdf(
  doc: DocDocument,
  style: StyleProfile,
  outputPath: string,
  workspaceRoot?: string | null,
  htmlContent?: string | null,
  odPath?: string | null,
  opts?: NativeExportOptions
): Promise<PdfExportResult> {
  return invoke<PdfExportResult>("export_pdf", {
    doc,
    style,
    outputPath,
    workspaceRoot: workspaceRoot ?? null,
    htmlContent: htmlContent ?? null,
    odPath: odPath ?? null,
    ...nativeExportParams(opts),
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
): Promise<DocDocument | null> {
  const { document, warnings } = await invoke<{
    document: DocDocument;
    warnings: string[];
  }>("import_docx_to_ast_with_mapping", {
    path,
    styleProfileId,
    roleOverrides: roleOverrides ?? null,
  });
  if (warnings.length > 0) {
    const proceed = await ask(
      warnings.join("\n\n") + "\n\n继续将生成一份可编辑的 .od 文档。原 Word 文件保持不变。",
      {
        title: "请核对 Word 转换结果",
        kind: "warning",
        okLabel: "继续转换",
        cancelLabel: "取消",
      }
    );
    if (!proceed) return null;
  }
  return document;
}

export async function extractDocxText(path: string): Promise<string> {
  return invoke<string>("extract_docx_text", { path });
}

export async function extractPdfText(path: string): Promise<string> {
  return invoke<string>("extract_pdf_text", { path });
}
