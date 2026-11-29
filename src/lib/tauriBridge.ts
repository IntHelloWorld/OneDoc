import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import type { PiSidecarExitEvent, PiSidecarStatus } from "../types/agent";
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
} from "../types/document";
import type {
  DocStyleOverrides,
  DocxStyleAnalysis,
  ExtractedStyleResult,
  StyleProfile,
} from "../types/style";
import type {
  FileTreeNode,
  WorkspaceFileContent,
  WorkspaceSearchHit,
} from "../types/workspace";
import {
  computeHeadingDisplay,
  isHeadingLevelManaged,
} from "./headingNumbering";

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

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)
  );
}

function formatSaveDefaultPath(
  defaultName: string,
  ext: ".docx" | ".pdf" | ".ods" | ".od"
): string {
  const trimmed = defaultName.trim();
  const hasDir = /^[a-zA-Z]:[\\/]|^\\\\|^\//.test(trimmed);
  if (hasDir) {
    const idx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
    const dir = trimmed.slice(0, idx + 1);
    const rawBase = trimmed.slice(idx + 1).replace(/[\\/:*?"<>|]/g, "_") || "document";
    const file = rawBase.toLowerCase().endsWith(ext) ? rawBase : `${rawBase}${ext}`;
    return `${dir}${file}`;
  }
  const cleanName = trimmed.replace(/[\\/:*?"<>|]/g, "_") || "document";
  return cleanName.toLowerCase().endsWith(ext) ? cleanName : `${cleanName}${ext}`;
}

export async function pickWorkspaceFolder(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    directory: true,
    multiple: false,
    title: "选择 OneDoc 文档工作区目录",
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickDocxFile(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    title: "选择参考 .docx 范文文件",
    filters: [{ name: "Word 文档", extensions: ["docx"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickImageFile(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    title: "选择要插入的图片文件",
    filters: [
      { name: "图片文件", extensions: ["png", "jpg", "jpeg", "gif", "webp"] },
    ],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickImportOdsFile(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    title: "导入 OneDoc 样式模板 (.ods)",
    filters: [{ name: "OneDoc 样式模板", extensions: ["ods"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickExportOdsPath(defaultName: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await save({
    title: "导出 OneDoc 样式模板 (.ods)",
    defaultPath: formatSaveDefaultPath(defaultName, ".ods"),
    filters: [{ name: "OneDoc 样式模板", extensions: ["ods"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickSaveOdPath(defaultName: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await save({
    title: "保存 OneDoc 文档 (.od)",
    defaultPath: formatSaveDefaultPath(defaultName, ".od"),
    filters: [{ name: "OneDoc 文档", extensions: ["od"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickSaveDocxPath(defaultName: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await save({
    title: "导出 Word 文档 (.docx)",
    defaultPath: formatSaveDefaultPath(defaultName, ".docx"),
    filters: [{ name: "Word 文档", extensions: ["docx"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickSavePdfPath(defaultName: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await save({
    title: "导出 PDF 文档 (.pdf)",
    defaultPath: formatSaveDefaultPath(defaultName, ".pdf"),
    filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function scanWorkspace(rootPath: string): Promise<FileTreeNode[]> {
  return invoke<FileTreeNode[]>("scan_workspace", { rootPath });
}

export async function watchWorkspace(rootPath: string): Promise<number> {
  return invoke<number>("watch_workspace", { rootPath });
}

export async function unwatchWorkspace(watchId: number): Promise<boolean> {
  return invoke<boolean>("unwatch_workspace", { watchId });
}

export interface WorkspaceWatchStatus {
  watchId: number;
  active: boolean;
  state: string;
  rootPath: string | null;
  reason: string | null;
}

export async function getWorkspaceWatchStatus(
  watchId: number
): Promise<WorkspaceWatchStatus> {
  return invoke<WorkspaceWatchStatus>("get_workspace_watch_status", { watchId });
}

export interface WorkspaceChangedPayload {
  rootPath: string;
  watchId: number;
}

export interface WorkspaceWatchErrorPayload {
  rootPath: string;
  watchId: number;
  kind: string;
  message: string;
}

export async function subscribeWorkspaceChanged(
  handler: (payload: WorkspaceChangedPayload) => void
): Promise<UnlistenFn> {
  return listen<WorkspaceChangedPayload>("workspace-changed", (ev) => {
    handler(ev.payload);
  });
}

export async function subscribeWorkspaceWatchError(
  handler: (payload: WorkspaceWatchErrorPayload) => void
): Promise<UnlistenFn> {
  return listen<WorkspaceWatchErrorPayload>("workspace-watch-error", (ev) => {
    handler(ev.payload);
  });
}

export async function readWorkspaceFile(path: string): Promise<WorkspaceFileContent> {
  return invoke<WorkspaceFileContent>("read_workspace_file", { path });
}

export async function readTextFile(path: string): Promise<string> {
  return invoke<string>("read_text_file", { path });
}

export async function writeTextFile(
  path: string,
  content: string,
  opts?: { createNew?: boolean }
): Promise<void> {
  return invoke<void>("write_text_file", {
    path,
    content,
    createNew: opts?.createNew ?? false,
  });
}

export async function readFileBase64(path: string): Promise<string> {
  return invoke<string>("read_file_base64", { path });
}

export async function deleteWorkspaceFile(
  workspaceRoot: string,
  filePath: string
): Promise<void> {
  return invoke<void>("delete_workspace_file", { workspaceRoot, filePath });
}

export async function searchWorkspace(
  rootPath: string,
  query: string,
  maxResults?: number,
  caseSensitive?: boolean
): Promise<WorkspaceSearchHit[]> {
  return invoke<WorkspaceSearchHit[]>("search_workspace", {
    rootPath,
    query,
    maxResults: maxResults ?? null,
    caseSensitive: caseSensitive ?? null,
  });
}

export async function loadWorkspaceStyles(rootPath: string): Promise<StyleProfile[]> {
  return invoke<StyleProfile[]>("load_workspace_styles", { rootPath });
}

export async function saveWorkspaceStyle(
  rootPath: string,
  profile: StyleProfile
): Promise<void> {
  return invoke<void>("save_workspace_style", { rootPath, profile });
}

export async function listInstalledStyles(): Promise<StyleProfile[]> {
  return invoke<StyleProfile[]>("list_installed_styles");
}

export async function saveInstalledStyle(
  profile: StyleProfile
): Promise<StyleProfile> {
  return invoke<StyleProfile>("save_installed_style", { profile });
}

export async function deleteInstalledStyle(styleId: string): Promise<boolean> {
  return invoke<boolean>("delete_installed_style", { styleId });
}

export async function exportStyleOds(
  profile: StyleProfile,
  targetPath: string
): Promise<string> {
  return invoke<string>("export_style_ods", { profile, targetPath });
}

export async function importStyleOds(sourcePath: string): Promise<StyleProfile> {
  return invoke<StyleProfile>("import_style_ods", { sourcePath });
}

export async function migrateLegacyStyles(
  legacyProfiles: StyleProfile[],
  workspaceRoot?: string | null
): Promise<StyleProfile[]> {
  return invoke<StyleProfile[]>("migrate_legacy_styles", {
    legacyProfiles,
    workspaceRoot: workspaceRoot ?? null,
  });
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

export async function createSampleWorkspace(targetDir: string): Promise<string> {
  return invoke<string>("create_sample_workspace", { targetDir });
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
  author?: string
): Promise<string> {
  const preparedBase = prepareDocForCompile(baseDoc, style);
  const preparedProposed = prepareDocForCompile(proposedDoc, style);
  return invoke<string>("export_docx_redline", {
    baseDoc: preparedBase,
    proposedDoc: preparedProposed,
    style,
    outputPath,
    author: author ?? null,
  });
}

export async function exportPdf(
  doc: DocDocument,
  style: StyleProfile,
  outputPath: string,
  workspaceRoot?: string | null,
  htmlContent?: string | null
): Promise<PdfExportResult> {
  const preparedDoc = prepareDocForCompile(doc, style);
  return invoke<PdfExportResult>("export_pdf", {
    doc: preparedDoc,
    style,
    outputPath,
    workspaceRoot: workspaceRoot ?? null,
    htmlContent: htmlContent ?? null,
  });
}

export async function checkInstalledFonts(fonts: string[]): Promise<FontCheckResult[]> {
  return invoke<FontCheckResult[]>("check_installed_fonts", { fonts });
}

export async function extractDocxStyleProfile(
  path: string,
  baseProfile: StyleProfile
): Promise<ExtractedStyleResult> {
  return invoke<ExtractedStyleResult>("extract_docx_style_profile", {
    path,
    baseProfile,
  });
}

export async function analyzeDocxStyles(
  path: string,
  baseProfile: StyleProfile
): Promise<DocxStyleAnalysis> {
  return invoke<DocxStyleAnalysis>("analyze_docx_styles", {
    path,
    baseProfile,
  });
}

export async function applyRoleMappingToProfile(
  analysis: DocxStyleAnalysis,
  mapping: Record<string, string>
): Promise<StyleProfile> {
  return invoke<StyleProfile>("apply_role_mapping_to_profile", {
    analysis,
    mapping,
  });
}

export async function importDocxToAst(
  path: string,
  styleProfileId: string
): Promise<DocDocument> {
  return invoke<DocDocument>("import_docx_to_ast", { path, styleProfileId });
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

export async function openExternalUrl(url: string): Promise<void> {
  return invoke<void>("open_external_url", { url });
}

export async function llmChatStream(params: {
  requestId: string;
  baseUrl: string;
  apiKey: string;
  payloadJson: string;
}): Promise<void> {
  return invoke<void>("llm_chat_stream", params);
}

export async function llmCancelStream(requestId: string): Promise<void> {
  return invoke<void>("llm_cancel_stream", { requestId });
}

export async function llmTestConnection(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
}): Promise<string> {
  return invoke<string>("llm_test_connection", params);
}

export interface StreamListeners {
  onChunk: (data: string) => void;
  onDone: () => void;
  onError: (err: string) => void;
}

export async function subscribeLlmStream(
  requestId: string,
  handlers: StreamListeners
): Promise<() => void> {
  const unlisteners: UnlistenFn[] = [];

  unlisteners.push(
    await listen<{ requestId: string; data: string }>("llm-stream-chunk", (ev) => {
      if (ev.payload.requestId === requestId) {
        handlers.onChunk(ev.payload.data);
      }
    })
  );

  unlisteners.push(
    await listen<{ requestId: string }>("llm-stream-done", (ev) => {
      if (ev.payload.requestId === requestId) {
        handlers.onDone();
      }
    })
  );

  unlisteners.push(
    await listen<{ requestId: string; error: string }>("llm-stream-error", (ev) => {
      if (ev.payload.requestId === requestId) {
        handlers.onError(ev.payload.error);
      }
    })
  );

  return () => {
    unlisteners.forEach((u) => u());
  };
}

export async function piSidecarStatus(): Promise<PiSidecarStatus> {
  return invoke<PiSidecarStatus>("pi_sidecar_status");
}

export async function piStartSidecar(): Promise<PiSidecarStatus> {
  return invoke<PiSidecarStatus>("pi_start_sidecar");
}

export async function piSendCommand(
  command: Record<string, unknown>,
  expectedInstanceId?: number | null
): Promise<number> {
  let validExpected: number | null = null;
  if (expectedInstanceId !== undefined && expectedInstanceId !== null) {
    if (
      typeof expectedInstanceId !== "number" ||
      !Number.isInteger(expectedInstanceId) ||
      expectedInstanceId <= 0
    ) {
      throw new Error(
        `[INVALID_EXPECTED_INSTANCE_ID] expectedInstanceId 必须是正整数，收到: ${String(
          expectedInstanceId
        )}`
      );
    }
    validExpected = expectedInstanceId;
  }
  return invoke<number>("pi_send_command", {
    commandJson: JSON.stringify(command),
    expectedInstanceId: validExpected,
  });
}

export async function piStopSidecar(): Promise<void> {
  return invoke<void>("pi_stop_sidecar");
}

export async function subscribePiAgentEvent(
  handler: (event: Record<string, unknown>) => void
): Promise<UnlistenFn> {
  return listen<Record<string, unknown>>("pi-agent-event", (ev) => {
    handler(ev.payload);
  });
}

export async function subscribePiToolRequest(
  handler: (req: {
    callId: string;
    name: string;
    args: unknown;
    instanceId?: number;
    sidecarInstanceId?: number;
  }) => void
): Promise<UnlistenFn> {
  return listen<{
    callId: string;
    name: string;
    args: unknown;
    instanceId?: number;
    sidecarInstanceId?: number;
  }>("pi-tool-request", (ev) => {
    handler(ev.payload);
  });
}

export async function subscribePiSidecarExit(
  handler: (ev: PiSidecarExitEvent) => void
): Promise<UnlistenFn> {
  return listen<PiSidecarExitEvent>("pi-sidecar-exit", (ev) => {
    handler(ev.payload);
  });
}
