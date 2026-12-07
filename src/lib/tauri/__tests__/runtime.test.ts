// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(async () => null as string | null),
  save: vi.fn(async () => null as string | null),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: dialogMocks.open,
  save: dialogMocks.save,
}));

import { pickDocxFile, pickImportDotxFile, pickWorkspaceFolder } from "../runtime";

describe("tauri runtime pickWorkspaceFolder", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("forwards trimmed non-empty defaultPath to native directory picker", async () => {
    dialogMocks.open.mockResolvedValueOnce("C:\\Users\\Q\\Desktop\\test");
    const picked = await pickWorkspaceFolder("  C:\\ws  ");

    expect(picked).toBe("C:\\Users\\Q\\Desktop\\test");
    expect(dialogMocks.open).toHaveBeenCalledWith({
      directory: true,
      multiple: false,
      title: "选择 OneDoc 文档工作区目录",
      defaultPath: "C:\\ws",
    });
  });

  it("omits defaultPath when null or whitespace-only", async () => {
    await pickWorkspaceFolder(null);
    await pickWorkspaceFolder("   ");

    expect(dialogMocks.open).toHaveBeenNthCalledWith(1, {
      directory: true,
      multiple: false,
      title: "选择 OneDoc 文档工作区目录",
    });
    expect(dialogMocks.open).toHaveBeenNthCalledWith(2, {
      directory: true,
      multiple: false,
      title: "选择 OneDoc 文档工作区目录",
    });
  });

  it("includes .odtpl, .doc and .dot filters in pickImportDotxFile and pickDocxFile", async () => {
    dialogMocks.open.mockResolvedValueOnce("C:\\tpl\\legacy.dot");
    const tpl = await pickImportDotxFile();
    expect(tpl).toBe("C:\\tpl\\legacy.dot");
    expect(dialogMocks.open).toHaveBeenLastCalledWith(
      expect.objectContaining({
        multiple: false,
        title: "导入模板 (.odtpl/.dotx/.docx/.doc/.dot)",
        filters: [
          {
            name: "OneDoc / Word 模板",
            extensions: ["odtpl", "dotx", "docx", "doc", "dot"],
          },
        ],
      })
    );

    dialogMocks.open.mockResolvedValueOnce("C:\\ws\\legacy.doc");
    const doc = await pickDocxFile();
    expect(doc).toBe("C:\\ws\\legacy.doc");
    expect(dialogMocks.open).toHaveBeenLastCalledWith(
      expect.objectContaining({
        multiple: false,
        filters: [{ name: "Word 文档", extensions: ["docx", "doc"] }],
      })
    );
  });
});
