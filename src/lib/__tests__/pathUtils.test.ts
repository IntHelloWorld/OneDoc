import { describe, expect, it } from "vitest";
import {
  isWorkspaceTrackedPath,
  normalizeFsPath,
  pathsEqual,
  resolveExportOutputPath,
  resolveWorkspacePath,
} from "../pathUtils";

describe("pathUtils", () => {
  it("omits Studio artifacts without hiding similarly named project folders", () => {
    const root = "C:/work";
    expect(isWorkspaceTrackedPath("C:\\work\\app\\studio-sessions\\custom\\normalized-source.docx", root)).toBe(false);
    expect(isWorkspaceTrackedPath(root + "/render-cache/" + "a".repeat(64) + ".pdf", root)).toBe(false);
    expect(isWorkspaceTrackedPath(root + "/render-cache/notes.pdf", root)).toBe(true);
    expect(isWorkspaceTrackedPath(root + "/studio-sessions/notes.docx", root)).toBe(true);
    expect(isWorkspaceTrackedPath("/work/onedoc_rs_out_abc.pdf", "/work")).toBe(false);
    expect(isWorkspaceTrackedPath("/work/a\\onedoc_rs_out_abc.pdf", "/work")).toBe(true);
  });

  it("tracks .doc alongside .docx, .od, .pdf, .md, .txt, and .json inside workspace bounds", () => {
    const ws = "C:\\Work\\Project";
    expect(isWorkspaceTrackedPath("C:\\Work\\Project\\report.doc", ws, "win32")).toBe(true);
    expect(isWorkspaceTrackedPath("C:\\Work\\Project\\sub\\LEGACY.DOC", ws, "win32")).toBe(true);
    expect(isWorkspaceTrackedPath("C:\\Work\\Project\\modern.docx", ws, "win32")).toBe(true);
    expect(isWorkspaceTrackedPath("C:\\Work\\Project\\draft.od", ws, "win32")).toBe(true);
    expect(isWorkspaceTrackedPath("C:\\Work\\Project\\spec.pdf", ws, "win32")).toBe(true);
    expect(isWorkspaceTrackedPath("C:\\Work\\Project\\notes.markdown", ws, "win32")).toBe(true);
    expect(isWorkspaceTrackedPath("C:\\Work\\Project\\cfg.json", ws, "win32")).toBe(true);

    // Untracked extensions, hidden/ignored folders, and outside paths remain excluded.
    expect(isWorkspaceTrackedPath("C:\\Work\\Project\\tpl.dot", ws, "win32")).toBe(false);
    expect(isWorkspaceTrackedPath("C:\\Work\\Project\\bin.exe", ws, "win32")).toBe(false);
    expect(isWorkspaceTrackedPath("C:\\Work\\Project\\.git\\a.doc", ws, "win32")).toBe(false);
    expect(isWorkspaceTrackedPath("C:\\Work\\Project\\node_modules\\a.doc", ws, "win32")).toBe(false);
    expect(isWorkspaceTrackedPath("C:\\Other\\report.doc", ws, "win32")).toBe(false);
  });

  it("normalizes Windows vs POSIX paths and resolves export/workspace paths cleanly", () => {
    expect(normalizeFsPath("\\\\?\\C:\\Work\\Report.DOC")).toBe("c:/work/report.doc");
    expect(normalizeFsPath("/tmp/Work/Report.doc")).toBe("/tmp/Work/Report.doc");
    expect(pathsEqual("C:\\ws\\a.doc", "c:/ws/A.DOC")).toBe(true);

    expect(resolveExportOutputPath("out.docx", "C:\\ws", "default.docx")).toEqual({
      isExplicit: true,
      path: "C:\\ws\\out.docx",
    });
    expect(
      resolveWorkspacePath("sub/legacy.doc", "/tmp/ws", [
        { path: "/tmp/ws/sub/legacy.doc", relativePath: "sub/legacy.doc" },
      ])
    ).toBe("/tmp/ws/sub/legacy.doc");
  });
});
