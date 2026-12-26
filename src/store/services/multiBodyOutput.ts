import { isAbsoluteFsPath, pathsEqual, resolveExportOutputPath } from "../../lib/pathUtils";
import { deepEqual } from "../../lib/style/pointer";
import {
  isTauriRuntime, multiBodyOutput, pickSaveDocxPath, pickSavePdfPath,
  type MultiBodyFormat, type MultiBodyOutputReply,
} from "../../lib/tauri";
import { isMultiBodyWriting } from "../../lib/writingPolicy";
import type { MultiBodyKey } from "../../types/style";
import type { AppState, StoreGet, StoreSet } from "../types";
import { sessionFor } from "./multiBodySession";
import { enqueueRecoveryOp } from "./odRecoveryStorage";

export interface OutputTicket {
  id: number;
  key: MultiBodyKey;
  format: MultiBodyFormat;
  editRevision: number;
  docContentVersion: number;
  styleVersion: number;
}

let nextId = 0;
const INVALID = "输出结果与请求的文档版本或格式不一致，已停止操作。";

/** Compare the native session and the screen independently. An equal-text
 * undo, a second preparation or a workspace switch retires the old result. */
export function currentOutput(state: AppState): OutputTicket | null {
  const ticket = state.multiBodyOutput;
  const session = state.activeNativeTemplate?.multiBody;
  if (!ticket || session?.key !== ticket.key || !isMultiBodyWriting(state) ||
      state.styleStudioOpen || state.activeFileDeletedOnDisk || state.activeFileSyncUncertain ||
      state.odCorruptError || state.pendingDiff || session.pending || session.recovery || session.recoveryIssue ||
      state.activeFilePath !== ticket.key.path || state.document.id !== ticket.key.docId ||
      state.odDiskRevision !== ticket.key.diskRevision || state.editRevision !== ticket.editRevision ||
      state.docContentVersion !== ticket.docContentVersion || state.styleVersion !== ticket.styleVersion) return null;
  return ticket;
}

export function beginOutput(set: StoreSet, get: StoreGet, format: MultiBodyFormat): OutputTicket | null {
  const state = get();
  try {
    if (!isTauriRuntime()) throw new Error("请在桌面端使用 Word 输出多正文文档。");
    if (state.styleStudioOpen) throw new Error("请先关闭样式工作室。");
    const session = sessionFor(state);
    if (session.pending) throw new Error("请先完成待审阅的修改。");
    if (session.recovery || session.recoveryIssue) throw new Error("请先处理恢复草稿。");
    const { editRevision, docContentVersion, styleVersion } = state;
    const ticket = { id: ++nextId, key: session.key, format, editRevision, docContentVersion, styleVersion };
    set({ multiBodyOutput: ticket });
    return ticket;
  } catch (error) {
    state.showToast("error", outputError(error));
    return null;
  }
}

export function outputError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function checkCurrent(get: StoreGet, ticket: OutputTicket) {
  if (currentOutput(get()) !== ticket) throw new Error(INVALID);
  sessionFor(get());
}

function validateReply(reply: MultiBodyOutputReply, ticket: OutputTicket, expected?: string) {
  if (!reply || !deepEqual(reply.key, ticket.key) || reply.format !== ticket.format ||
      Object.keys(reply).some(field => !["key", "format", "renderId", "path", "pdfBase64", "pages"].includes(field)) ||
      typeof reply.renderId !== "string" || !reply.renderId.trim() ||
      (expected !== undefined && reply.renderId !== expected)) throw new Error(INVALID);
}

async function prepare(get: StoreGet, ticket: OutputTicket) {
  checkCurrent(get, ticket);
  const { format, key } = ticket;
  const reply = await multiBodyOutput({ action: "prepare", format, key });
  checkCurrent(get, ticket);
  validateReply(reply, ticket);
  const needsPdf = format === "preview" || format === "print";
  if (reply.path !== undefined ||
      (format === "docx" ? reply.pages !== undefined : !Number.isSafeInteger(reply.pages) || reply.pages! <= 0) ||
      (needsPdf ? typeof reply.pdfBase64 !== "string" || !reply.pdfBase64 : reply.pdfBase64 !== undefined)) {
    throw new Error(INVALID);
  }
  return reply;
}

export interface OutputSurface {
  renderId: string;
  bytes: Uint8Array;
  pages: number;
}

export async function prepareSurface(get: StoreGet, ticket: OutputTicket): Promise<OutputSurface> {
  if (ticket.format !== "print" && ticket.format !== "preview") throw new Error(INVALID);
  const reply = await prepare(get, ticket);
  const binary = atob(reply.pdfBase64!);
  if (!binary.startsWith("%PDF-")) throw new Error("Word 未返回有效的 PDF。");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes, renderId: reply.renderId, pages: reply.pages! };
}

export async function confirmSurface(get: StoreGet, ticket: OutputTicket, renderId: string): Promise<void> {
  checkCurrent(get, ticket);
  if (ticket.format !== "print" && ticket.format !== "preview") throw new Error(INVALID);
  const reply = await multiBodyOutput({ action: "confirm", key: ticket.key, renderId });
  checkCurrent(get, ticket);
  validateReply(reply, ticket, renderId);
  if (reply.path !== undefined || reply.pdfBase64 !== undefined || reply.pages !== undefined) throw new Error(INVALID);
}

export async function exportMultiBody(
  set: StoreSet, get: StoreGet, format: "docx" | "pdf", explicitPath?: string
): Promise<string | null> {
  const ticket = beginOutput(set, get, format);
  if (!ticket) return null;
  try {
    const { document, workspacePath } = get();
    const candidate = resolveExportOutputPath(explicitPath, workspacePath, (document.title || "OneDoc") + "." + format);
    const picker = format === "docx" ? pickSaveDocxPath : pickSavePdfPath;
    const target = candidate.isExplicit ? candidate.path : await picker(candidate.path);
    if (!target || currentOutput(get()) !== ticket) return null;
    if (!isAbsoluteFsPath(target) || !target.toLowerCase().endsWith("." + format)) {
      throw new Error("请选择完整的 ." + format + " 输出路径。");
    }
    // Only the short, final publication shares the file mutation FIFO.
    const { renderId } = await prepare(get, ticket);
    const written = await enqueueRecoveryOp(async () => {
      checkCurrent(get, ticket);
      const reply = await multiBodyOutput({ action: "publish", key: ticket.key, target, renderId });
      checkCurrent(get, ticket);
      validateReply(reply, ticket, renderId);
      if (typeof reply.path !== "string" || !pathsEqual(target, reply.path) ||
          reply.pdfBase64 !== undefined || reply.pages !== undefined) throw new Error(INVALID);
      return reply.path;
    });
    if (currentOutput(get()) !== ticket) return null;
    await get().refreshFileTree();
    if (currentOutput(get()) !== ticket) return null;
    get().showToast("success", (format === "pdf" ? "已导出 PDF 文档：" : "已导出 Word 文档：") + written);
    return written;
  } catch (error) {
    if (currentOutput(get()) === ticket) get().showToast("error", "导出失败，" + outputError(error));
    return null;
  } finally {
    get().closeMultiBodyOutput(ticket);
  }
}
