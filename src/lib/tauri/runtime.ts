import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>)
  );
}

function getSafeCurrentWindow() {
  if (!isTauriRuntime()) return null;
  try {
    return getCurrentWindow();
  } catch {
    return null;
  }
}

export async function minimizeAppWindow(): Promise<void> {
  const win = getSafeCurrentWindow();
  if (!win) return;
  await win.minimize();
}

export async function toggleMaximizeAppWindow(): Promise<void> {
  const win = getSafeCurrentWindow();
  if (!win) return;
  await win.toggleMaximize();
}

export async function closeAppWindow(): Promise<void> {
  const win = getSafeCurrentWindow();
  if (!win) return;
  await win.close();
}

/** Pause the native close request until the editor has resolved its draft. */
export async function interceptAppWindowClose(request: () => void): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return getCurrentWindow().onCloseRequested(event => {
    event.preventDefault();
    request();
  });
}

export async function isAppWindowMaximized(): Promise<boolean> {
  const win = getSafeCurrentWindow();
  if (!win) return false;
  try {
    return await win.isMaximized();
  } catch {
    return false;
  }
}

export async function subscribeAppWindowMaximized(
  onChange: (maximized: boolean) => void
): Promise<() => void> {
  const win = getSafeCurrentWindow();
  if (!win) return () => {};

  let disposed = false;
  let lastValue: boolean | null = null;

  const sync = async () => {
    try {
      const next = await win.isMaximized();
      if (disposed || next === lastValue) return;
      lastValue = next;
      onChange(next);
    } catch {
      // Ignore query failures if the window is closing or internals are unavailable.
    }
  };

  await sync();
  if (disposed) return () => {};

  try {
    const unlisten = await win.onResized(() => {
      void sync();
    });
    if (disposed) {
      unlisten();
      return () => {};
    }
    return () => {
      disposed = true;
      unlisten();
    };
  } catch {
    return () => {
      disposed = true;
    };
  }
}

function formatSaveDefaultPath(
  defaultName: string,
  ext: ".docx" | ".pdf" | ".odtpl" | ".od"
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
    title: "选择参考 Word 文档 (.docx/.doc)",
    filters: [{ name: "Word 文档", extensions: ["docx", "doc"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickStudioCompareSourceFile(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    title: "选择用于 1:1 对比的源 Word 文档 (.docx/.dotx/.doc/.dot)",
    filters: [
      {
        name: "Word 文档与模板",
        extensions: ["docx", "dotx", "doc", "dot"],
      },
    ],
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

export async function pickSaveOdtplPath(
  defaultName: string
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await save({
    title: "导出 OneDoc 模板 (.odtpl)",
    defaultPath: formatSaveDefaultPath(defaultName, ".odtpl"),
    filters: [{ name: "OneDoc 模板", extensions: ["odtpl"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickImportDotxFile(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    title: "导入模板 (.odtpl/.dotx/.docx/.doc/.dot)",
    filters: [
      {
        name: "OneDoc / Word 模板",
        extensions: ["odtpl", "dotx", "docx", "doc", "dot"],
      },
    ],
  });
  return typeof selected === "string" ? selected : null;
}
