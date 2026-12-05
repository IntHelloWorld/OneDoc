import { open, save } from "@tauri-apps/plugin-dialog";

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
    const rawBase =
      trimmed.slice(idx + 1).replace(/[\\/:*?"<>|]/g, "_") || "document";
    const file = rawBase.toLowerCase().endsWith(ext)
      ? rawBase
      : `${rawBase}${ext}`;
    return `${dir}${file}`;
  }
  const cleanName = trimmed.replace(/[\\/:*?"<>|]/g, "_") || "document";
  return cleanName.toLowerCase().endsWith(ext)
    ? cleanName
    : `${cleanName}${ext}`;
}

export async function pickWorkspaceFolder(
  defaultPath?: string | null
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const trimmedDefault = defaultPath?.trim();
  const selected = await open({
    directory: true,
    multiple: false,
    title: "选择 OneDoc 文档工作区目录",
    ...(trimmedDefault ? { defaultPath: trimmedDefault } : {}),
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

export async function pickExportOdsPath(
  defaultName: string
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await save({
    title: "导出 OneDoc 样式模板 (.ods)",
    defaultPath: formatSaveDefaultPath(defaultName, ".ods"),
    filters: [{ name: "OneDoc 样式模板", extensions: ["ods"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickSaveOdPath(
  defaultName: string
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await save({
    title: "保存 OneDoc 文档 (.od)",
    defaultPath: formatSaveDefaultPath(defaultName, ".od"),
    filters: [{ name: "OneDoc 文档", extensions: ["od"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickSaveDocxPath(
  defaultName: string
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await save({
    title: "导出 Word 文档 (.docx)",
    defaultPath: formatSaveDefaultPath(defaultName, ".docx"),
    filters: [{ name: "Word 文档", extensions: ["docx"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickSavePdfPath(
  defaultName: string
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await save({
    title: "导出 PDF 文档 (.pdf)",
    defaultPath: formatSaveDefaultPath(defaultName, ".pdf"),
    filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickImportDotxFile(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    title: "导入 Word 原生母版 (.dotx)",
    filters: [{ name: "Word 模板", extensions: ["dotx"] }],
  });
  return typeof selected === "string" ? selected : null;
}
