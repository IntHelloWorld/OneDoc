// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { useAppStore } from "../useAppStore";

vi.mock("@tauri-apps/api/core", async importOriginal => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(),
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));

const initial = useAppStore.getState();
const target = { templateId: "local-template", defaultName: "Manual", expectedRevision: "current" };
const outputPath = "C:\\export\\copy.odtpl";

describe("numbering choice for an exported template", () => {
  beforeEach(() => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    useAppStore.setState({ ...initial, showToast: vi.fn() });
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    vi.resetAllMocks();
    useAppStore.setState(initial);
  });

  it("forwards the choice to the audit and performs no write when the save dialog is cancelled", async () => {
    const { auditStudioTemplateLeak, exportStudioOdtplTemplate } = useAppStore.getState();
    const request = {
      templateId: target.templateId,
      expectedRevision: target.expectedRevision,
      netPackage: true,
      headingNumberingMode: "native",
    } as const;
    vi.mocked(invoke).mockResolvedValueOnce({});
    vi.mocked(save).mockResolvedValueOnce(null);
    await auditStudioTemplateLeak(request);
    expect(invoke).toHaveBeenCalledWith("audit_dotx_template_leak", { request });
    const result = await exportStudioOdtplTemplate({ ...target, headingNumberingMode: "native" });
    expect(result).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it.each(["native", "suppress"] as const)("sends %s only with the selected output", async mode => {
    vi.mocked(invoke).mockResolvedValueOnce(outputPath);
    const result = await useAppStore.getState().exportStudioOdtplTemplate({
      ...target,
      headingNumberingMode: mode,
      explicitOutputPath: outputPath,
      stripMetadata: true,
    });
    expect(result).toBe(outputPath);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("export_odtpl_template", {
      templateId: target.templateId,
      expectedRevision: target.expectedRevision,
      outputPath,
      stripMetadata: true,
      headingNumberingMode: mode,
    });
    expect(useAppStore.getState().dotxTemplates).toBe(initial.dotxTemplates);
  });

  it("omits the optional choice without a decision", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(outputPath);
    vi.mocked(save).mockResolvedValueOnce(outputPath);
    await useAppStore.getState().exportStudioOdtplTemplate(target);
    expect(invoke).toHaveBeenCalledWith("export_odtpl_template", {
      templateId: target.templateId,
      expectedRevision: target.expectedRevision,
      outputPath,
    });
  });
});
