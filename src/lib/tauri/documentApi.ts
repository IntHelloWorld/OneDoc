import { ask } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import type {
  DocDocument,
  FontCheckResult,
  OdPackagePayload,
  OdSaveResult,
  PdfExportResult,
} from "../../types/document";
import type { DocStyleOverrides, StyleProfile } from "../../types/style";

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
  opts?: {
    createNew?: boolean;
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
      path,
      doc,
      templateSnapshot,
      docOverrides: docOverrides ?? null,
      workspaceRoot: workspaceRoot ?? null,
      ...nativeExtra,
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
    ...nativeExtra,
  });
}

export async function compileOdPreviewBase64(
  doc: DocDocument,
  style: StyleProfile,
  odPath?: string | null,
  workspaceRoot?: string | null,
  opts?: {
    nativeTemplateId?: string;
    nativeShellHash?: string;
    headingNumberingMode?: string;
  }
): Promise<string> {
  return invoke<string>("compile_od_preview_base64", {
    doc,
    style,
    odPath: odPath ?? null,
    workspaceRoot: workspaceRoot ?? null,
    ...(opts?.nativeTemplateId !== undefined
      ? { nativeTemplateId: opts.nativeTemplateId }
      : {}),
    ...(opts?.nativeShellHash !== undefined
      ? { nativeShellHash: opts.nativeShellHash }
      : {}),
    ...(opts?.headingNumberingMode !== undefined
      ? { headingNumberingMode: opts.headingNumberingMode }
      : {}),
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
  odPath?: string | null,
  opts?: {
    nativeTemplateId?: string;
    nativeShellHash?: string;
    headingNumberingMode?: string;
  }
): Promise<string> {
  return invoke<string>("export_docx", {
    doc,
    style,
    outputPath,
    workspaceRoot: workspaceRoot ?? null,
    odPath: odPath ?? null,
    ...(opts?.nativeTemplateId !== undefined
      ? { nativeTemplateId: opts.nativeTemplateId }
      : {}),
    ...(opts?.nativeShellHash !== undefined
      ? { nativeShellHash: opts.nativeShellHash }
      : {}),
    ...(opts?.headingNumberingMode !== undefined
      ? { headingNumberingMode: opts.headingNumberingMode }
      : {}),
  });
}

export async function exportDocxRedline(
  baseDoc: DocDocument,
  proposedDoc: DocDocument,
  style: StyleProfile,
  outputPath: string,
  author?: string,
  odPath?: string | null,
  opts?: {
    nativeTemplateId?: string;
    nativeShellHash?: string;
    headingNumberingMode?: string;
  }
): Promise<string> {
  return invoke<string>("export_docx_redline", {
    baseDoc,
    proposedDoc,
    style,
    outputPath,
    author: author ?? null,
    odPath: odPath ?? null,
    ...(opts?.nativeTemplateId !== undefined
      ? { nativeTemplateId: opts.nativeTemplateId }
      : {}),
    ...(opts?.nativeShellHash !== undefined
      ? { nativeShellHash: opts.nativeShellHash }
      : {}),
    ...(opts?.headingNumberingMode !== undefined
      ? { headingNumberingMode: opts.headingNumberingMode }
      : {}),
  });
}

export async function exportPdf(
  doc: DocDocument,
  style: StyleProfile,
  outputPath: string,
  workspaceRoot?: string | null,
  htmlContent?: string | null,
  odPath?: string | null,
  opts?: {
    nativeTemplateId?: string;
    nativeShellHash?: string;
    headingNumberingMode?: string;
  }
): Promise<PdfExportResult> {
  return invoke<PdfExportResult>("export_pdf", {
    doc,
    style,
    outputPath,
    workspaceRoot: workspaceRoot ?? null,
    htmlContent: htmlContent ?? null,
    odPath: odPath ?? null,
    ...(opts?.nativeTemplateId !== undefined
      ? { nativeTemplateId: opts.nativeTemplateId }
      : {}),
    ...(opts?.nativeShellHash !== undefined
      ? { nativeShellHash: opts.nativeShellHash }
      : {}),
    ...(opts?.headingNumberingMode !== undefined
      ? { headingNumberingMode: opts.headingNumberingMode }
      : {}),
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
