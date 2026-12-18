import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../tests/setup/memoryStorage";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";
import type { DotxTemplateEntry } from "../../types/style";
import type { DocDocument } from "../../types/document";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(),
  invoke,
}));
vi.mock("../../lib/tauri", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../lib/tauri")>(),
  isTauriRuntime: () => true,
  pickSaveOdPath: async () => "C:/ws/new.od",
  scanWorkspace: async () => [],
  clearRecoveryDraft: async () => false,
}));

const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
profile.id = "tpl-document";
const document: DocDocument = {
  id: "document", title: "Local", styleProfileId: profile.id, updatedAt: "",
  blocks: [{ id: "h1", type: "heading", level: 1, text: "Heading" }],
};
function nativeTemplate(choice: string): DotxTemplateEntry {
  return {
    id: profile.id, profile, description: "", name: "Test", category: "custom",
    shellHash: "hash-v1", sourceKind: "external_dotx", roleMap: {}, fonts: [], warnings: [],
    doubleNumbering: {
      recommendedChoice: choice, summary: "Heading numbering",
      hasNativeHeadingNumbering: true, affectedRoles: [],
    },
  };
}

describe("document-only heading numbering persistence", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    resetMemoryStorage();
    invoke.mockReset();
    invoke.mockImplementation(async (name, args) => {
      if (name !== "write_od_file" && name !== "create_od_file") {
        throw new Error("Unexpected IPC " + name);
      }
      return {
        path: args.path, document: args.doc, docXml: "", assets: {},
        manifest: {}, warnings: [], assetsWritten: 0, assetsRemoved: 0,
      };
    });
  });

  afterEach(() => vi.useRealTimers());

  it.each([
    { path: "C:/ws/current.od", choice: "suppress" },
    { path: null, choice: "native" },
    { path: "C:/ws/plain.od", choice: "none" },
  ])("saves $choice from the active document without changing the library", async ({ path, choice }) => {
    const { useAppStore } = await import("../useAppStore");
    const library = nativeTemplate("native");
    useAppStore.setState({
      activeFilePath: path, activeFileKind: "od", workspacePath: "C:/ws",
      document, templateSnapshot: profile, effectiveStyle: profile,
      activeStyleId: profile.id, activeNativeTemplate: nativeTemplate(choice),
      dotxTemplates: [library], isDirty: true,
    });
    expect(await useAppStore.getState().saveActiveFile()).toBe(true);
    expect(invoke).toHaveBeenCalledWith("write_od_file", expect.objectContaining({
      path: path ?? "C:/ws/new.od",
      nativeTemplateId: profile.id,
      nativeShellHash: "hash-v1",
    }));
    const [, request] = invoke.mock.calls.find(([name]) => name === "write_od_file")!;
    if (choice === "none") expect(request).not.toHaveProperty("nativeHeadingNumberingMode");
    else expect(request.nativeHeadingNumberingMode).toBe(choice);
    expect(useAppStore.getState().dotxTemplates[0]).toBe(library);
    expect(library.doubleNumbering?.recommendedChoice).toBe("native");
  });

  it("forwards an explicit mode alongside the exact revision on create", async () => {
    const { writeOdFile } = await import("../../lib/tauri/documentApi");
    await writeOdFile("new.od", document, profile, undefined, undefined, undefined, undefined, {
      createNew: true, nativeTemplateId: profile.id, nativeShellHash: "hash-v1",
      nativeTemplateRevision: "revision", nativeHeadingNumberingMode: "suppress",
    });
    expect(invoke).toHaveBeenCalledWith("create_od_file", expect.objectContaining({
      nativeTemplateId: profile.id,
      nativeShellHash: "hash-v1",
      nativeTemplateRevision: "revision",
      nativeHeadingNumberingMode: "suppress",
    }));
  });
});
