import type { StudioLibrarySessionInfo, OpenStudioLibrarySessionRequest } from "../../../types/studioCompare";
// @vitest-environment happy-dom
import { studioChildren } from "./helpers/studioChildren";
import { forwardRef, useImperativeHandle } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

vi.mock("../../pdf/PdfJsSurface", async () => {
  const React = await import("react");
  return {
    PdfJsSurface: forwardRef(function MockPdfJsSurface(
      props: {
        pdfPath: string | null;
        resetKey?: string;
        onFirstVisualReady?: () => void;
      },
      ref: React.ForwardedRef<{
        scrollToBlock: (blockId: string) => boolean;
        scrollToPage: () => boolean;
      }>
    ) {
      const resetKey = props.resetKey ?? "default";
      React.useEffect(() => {
        props.onFirstVisualReady?.();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [resetKey]);
      useImperativeHandle(ref, () => ({
        scrollToBlock: () => true,
        scrollToPage: () => true,
      }));
      return <div data-testid={`mock-pdf-${resetKey}`} />;
    }),
  };
});

import * as tauriApi from "../../../lib/tauri";
import {
  BUILTIN_STYLE_PRESETS,
  cloneStyleProfile,
} from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type {
  DotxTemplateEntry,
  OdtplNetBudgetReport,
  StudioTemplateSaveResult,
} from "../../../types/style";
import type { DocxBodyStructureReport } from "../../../types/studioCompare";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { StudioNetBudgetBanner } from "../StudioNetBudgetBanner";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";

const INITIAL_STORE_STATE = useAppStore.getState();

function makeStructure(): DocxBodyStructureReport {
  return {
    totalTopLevelChildren: 4,
    children: studioChildren(["示例封面", "标题", "示例正文", "正文段落"]),
    existingSlotChildIndices: [],
    groups: [
      {
        groupId: "g-cover",
        kind: "cover",
        title: "封面",
        previewText: "{{doc_title}}",
        range: { startChildIdx: 0, endChildIdxExclusive: 2 },
        childCount: 2,
        containsToc: false,
        hasSectionBreak: true,
        hasPageBreak: false,
      },
      {
        groupId: "g-body",
        kind: "heading_section",
        title: "示例正文",
        previewText: "正文段落",
        range: { startChildIdx: 2, endChildIdxExclusive: 4 },
        childCount: 2,
        containsToc: false,
        hasSectionBreak: false,
        hasPageBreak: false,
      },
    ],
    cutBoundaries: [
      { cutIdx: 0, allowed: true },
      { cutIdx: 1, allowed: true },
      { cutIdx: 2, allowed: true },
      { cutIdx: 3, allowed: true },
      { cutIdx: 4, allowed: true },
    ],
    tocNotices: [],
    fieldsSummary: {
      totalCount: 3,
      placeholderKeys: ["doc_title", "org_name", "doc_date"],
      docpropertyKeys: [],
      corePropertyKeys: [],
      fields: [],
    },
    warnings: [],
  };
}

describe("StudioNetBudgetBanner and browse_builtin A|B unified studio", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    cleanup();
    resetModalStackForTests();
    useAppStore.setState(INITIAL_STORE_STATE, true);
  });

  afterEach(() => {
    cleanup();
    resetModalStackForTests();
    vi.restoreAllMocks();
  });

  it("renders null when ok, amber banner at >=80% warning, and red banner on exceeded", () => {
    const baseReport: OdtplNetBudgetReport = {
      status: "ok",
      estimatedArchiveBytes: 256_000,
      maxArchiveBytes: 8 * 1024 * 1024,
      bytesRatioPercent: 3.1,
      estimatedEntryCount: 14,
      maxEntryCount: 64,
      entriesRatioPercent: 21.9,
      mediaCount: 0,
      mediaBytes: 0,
      warnings: [],
    };
    const { container, rerender } = render(
      <StudioNetBudgetBanner report={baseReport} />
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <StudioNetBudgetBanner
        report={{
          ...baseReport,
          status: "warning",
          estimatedArchiveBytes: 6_800_000,
          bytesRatioPercent: 81.1,
          estimatedEntryCount: 52,
          entriesRatioPercent: 81.3,
          warnings: ["体积已达 81.1%"],
          largestMediaPaths: ["word/media/cover_bg.png"],
        }}
      />
    );
    const warnBanner = screen.getByTestId("studio-net-budget-banner");
    expect(warnBanner.getAttribute("data-budget-status")).toBe("warning");
    expect(warnBanner.getAttribute("role")).toBe("status");
    expect(warnBanner.textContent).toContain("cover_bg.png");

    rerender(
      <StudioNetBudgetBanner
        report={{
          ...baseReport,
          status: "exceeded",
          estimatedArchiveBytes: 9_000_000,
          bytesRatioPercent: 107.3,
          estimatedEntryCount: 66,
          entriesRatioPercent: 103.1,
          warnings: ["净模板压缩包体积已超出 8 MiB 上限"],
        }}
      />
    );
    const exceededBanner = screen.getByTestId("studio-net-budget-banner");
    expect(exceededBanner.getAttribute("data-budget-status")).toBe("exceeded");
    expect(exceededBanner.getAttribute("role")).toBe("alert");
    expect(exceededBanner.textContent).toContain("66 / 64");
  });

  it("loads cached builtin exemplar into unified A|B dual-compare workbench in Tauri runtime and switches to clean single-B view after saving custom template", async () => {
    window.innerWidth = 1440;
    const preset = BUILTIN_STYLE_PRESETS[0];
    vi.spyOn(tauriApi, "isTauriRuntime").mockReturnValue(true);
    vi.spyOn(tauriApi, "subscribeRenderProgress").mockResolvedValue(async () => {});
    vi.spyOn(tauriApi, "getRenderEngines").mockResolvedValue({
      available: true,
      engines: [
        {
          kind: "word",
          displayName: "Microsoft Word",
          version: "16.0",
          isTruthGrade: true,
          isDefaultDocxHost: true,
        },
      ],
      activeEngine: {
        kind: "word",
        displayName: "Microsoft Word",
        version: "16.0",
        isTruthGrade: true,
        isDefaultDocxHost: true,
      },
      truthPreviewSupported: true,
      circuitBroken: false,
    });

    const exemplarPath = "C:\\appData\\builtin-exemplars\\modern-report-v1.docx";
    const prepareSpy = vi
      .spyOn(tauriApi, "prepareBuiltinExemplarDocx")
      .mockResolvedValue({
        presetId: preset.id,
        exemplarPath,
        version: "v1",
        title: preset.name,
        archiveBytes: 24_576,
      });
    vi.spyOn(tauriApi, "inspectDocxBodyStructure").mockResolvedValue(
      makeStructure()
    );
    vi.spyOn(tauriApi, "openStudioDraftSession").mockResolvedValue({
      fieldRevision: 0, sessionId: "sess-builtin-1",
      sourceFilePath: exemplarPath,
      sourceRenderPath: exemplarPath,
      sourceDocKey: "studio-a",
      draftDocKey: "studio-b",
      sourceKind: "docx",
      dotxNormalizedInMemory: false,
      convertedFromLegacy: false,
      profile: preset,
      roleMap: { body: "Normal" },
      slotMeta: {
        kind: "userSelectedRange",
        hasPrefix: true,
        hasSuffix: false,
        slotSectionIndex: 1,
      },
      importedDoc: {
        id: "draft-1",
        title: "示范",
        styleProfileId: preset.id,
        blocks: [],
        updatedAt: "2026-01-01T00:00:00Z",
      },
      conversionDiagnostics: [],
      anchorMappings: [],
      warnings: [],
    });
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({
      ok: true,
      pdfPath: "C:\\tmp\\a.pdf",
      cached: false,
      engine: "word",
      pages: 2,
      durationMs: 10,
    });
    vi.spyOn(tauriApi, "renderStudioDraftPdf").mockResolvedValue({
      fieldRevision: 0, sessionId: "sess-builtin-1",
      revision: 1,
      docKey: "studio-b",
      ok: true,

      pdfPath: "C:\\tmp\\b.pdf",
      cached: false,
      engine: "word",
      pages: 2,
      durationMs: 12,
      warnings: [],
    });
    vi.spyOn(tauriApi, "closeStudioDraftSession").mockResolvedValue(true);
    const budgetSpy = vi
      .spyOn(tauriApi, "estimateStudioNetBudget")
      .mockResolvedValue({
        status: "warning",
        estimatedArchiveBytes: 7_000_000,
        maxArchiveBytes: 8 * 1024 * 1024,
        bytesRatioPercent: 83.4,
        estimatedEntryCount: 16,
        maxEntryCount: 64,
        entriesRatioPercent: 25.0,
        mediaCount: 1,
        mediaBytes: 6_800_000,
        warnings: ["体积接近 8 MiB 上限"],
        largestMediaPaths: ["word/media/cover.png"],
      });
    vi.spyOn(tauriApi, "auditDotxTemplateLeak").mockResolvedValue({
      fixedZoneTexts: [],
      embeddedImages: [],
      outlineHeadings: [],
      customProperties: [],
      sanitizationNotices: [],
      headerFooterLock: { locked: false, lockedParts: [], reasons: [] },
    });

    const savedProfile = cloneStyleProfile(preset);
    savedProfile.id = "tpl-builtin-saved-1";
    savedProfile.name = `${preset.name} (自定义)`;
    savedProfile.category = "custom";
    const savedEntry: DotxTemplateEntry = {
      id: savedProfile.id,
      name: savedProfile.name,
      description: savedProfile.description,
      category: "custom",
      shellHash: "hash-clean-1",
      templateRevision: "rev-clean-1",
      sourceKind: "external_dotx",
      profile: savedProfile,
      roleMap: { body: "Normal" },
      fonts: ["微软雅黑"],
      warnings: [],
    };
    const saveSpy = vi
      .spyOn(tauriApi, "saveStudioTemplate")
      .mockResolvedValue({
        entry: savedEntry,
        appliedToLibrary: true,
        upgradedCurrentDocument: false,
        headerFooterLock: false,
        headerFooterLocked: false,
        splitRoles: [],
        warnings: [],
      } as unknown as StudioTemplateSaveResult);
    vi.spyOn(tauriApi, "listDotxTemplates").mockResolvedValue([savedEntry]);

    useAppStore.getState().openTemplateStudio({
      mode: "edit_library",
      intent: "browse_builtin",
      templateId: preset.id,
    });

    render(<TemplateStudioOverlay />);

    await waitFor(() => expect(prepareSpy).toHaveBeenCalledWith(preset.id));
    await waitFor(() =>
      expect(screen.getByTestId("studio-dual-compare-pane")).toBeTruthy()
    );
    expect(screen.getByTestId("studio-primary-save-btn").textContent).toContain(
      "另存为我的模板"
    );

    const budgetBanner = await screen.findByTestId("studio-net-budget-banner");
    expect(budgetBanner.getAttribute("data-budget-status")).toBe("warning");
    expect(budgetSpy).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("studio-primary-save-btn"));
    const modeB = await screen.findByTestId("studio-mode-b-confirm-modal");
    const openSaved: (req: OpenStudioLibrarySessionRequest) => Promise<StudioLibrarySessionInfo> =
      tauriApi.openStudioDraftSession;
    vi.mocked(openSaved).mockImplementation(async () => ({
      sessionId: "saved", templateId: savedEntry.id, templateRevision: "rev-clean-1",
      shellHash: savedEntry.shellHash, draftDocKey: "saved-preview", fieldRevision: 0,
    }));
    vi.mocked(tauriApi.renderStudioDraftPdf).mockImplementation(async req => ({
      sessionId: req.sessionId, revision: req.revision, fieldRevision: req.expectedFieldRevision,
      docKey: "saved-preview", ok: true, pdfPath: "saved.pdf", engine: "word", pages: 1,
      isTruthGrade: true, cached: false, durationMs: 15, warnings: [],
    }));
    fireEvent.click(within(modeB).getByRole("button", { name: "仅保存模板" }));

    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));
    expect(saveSpy.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        sessionId: "sess-builtin-1", expectedFieldRevision: 0,
        zoneSelection: { mode: "styleOnly" },
      })
    );

    // After saving from browse_builtin, transitions to clean single-B net template preview
    await waitFor(() =>
      expect(screen.queryByTestId("studio-dual-compare-pane")).toBeNull()
    );
    expect(screen.queryByTestId("studio-before-after-pane")).toBeNull();
    expect(await screen.findByTestId("mock-pdf-tpl-builtin-saved-1:edit_saved_template:1")).toBeTruthy();
  });

  it("keeps StudioBeforeAfterPane when not running inside Tauri runtime", () => {
    vi.spyOn(tauriApi, "isTauriRuntime").mockReturnValue(false);
    const prepareSpy = vi.spyOn(tauriApi, "prepareBuiltinExemplarDocx");
    useAppStore.getState().openTemplateStudio({
      mode: "edit_library",
      intent: "browse_builtin",
      templateId: BUILTIN_STYLE_PRESETS[0].id,
    });
    render(<TemplateStudioOverlay />);
    expect(prepareSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("studio-before-after-pane")).toBeTruthy();
  });

  it("clears stale session state and blocks zoning on a pending or failed source replacement", async () => {
    window.innerWidth = 1440;
    const preset = BUILTIN_STYLE_PRESETS[0];
    const docA = "C:\\docs\\exemplar-a.docx";
    const docB = "C:\\docs\\exemplar-b.docx";
    vi.spyOn(tauriApi, "isTauriRuntime").mockReturnValue(true);
    vi.spyOn(tauriApi, "subscribeRenderProgress").mockResolvedValue(async () => {});
    vi.spyOn(tauriApi, "getRenderEngines").mockResolvedValue({
      available: true,
      engines: [],
      truthPreviewSupported: true,
      circuitBroken: false,
    });
    const inspect = vi.spyOn(tauriApi, "inspectDocxBodyStructure").mockResolvedValue(
      makeStructure()
    );
    vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({
      ok: true,
      pdfPath: "C:\\tmp\\a.pdf",
      cached: false,
      engine: "word",
      pages: 1,
      durationMs: 5,
    });
    vi.spyOn(tauriApi, "renderStudioDraftPdf").mockResolvedValue({
      fieldRevision: 0, sessionId: "sess-a",
      revision: 1,
      docKey: "studio-b",
      ok: true,

      pdfPath: "C:\\tmp\\b.pdf",
      cached: false,
      engine: "word",
      pages: 1,
      durationMs: 5,
      warnings: [],
    });
    const closeSpy = vi
      .spyOn(tauriApi, "closeStudioDraftSession")
      .mockResolvedValue(true);

    let rejectSecondOpen!: (reason?: unknown) => void;
    const openSpy = vi
      .spyOn(tauriApi, "openStudioDraftSession")
      .mockResolvedValueOnce({
        fieldRevision: 0, sessionId: "sess-a",
        sourceFilePath: docA,
        sourceRenderPath: "C:\\sessions\\sess-a\\normalized-source.docx",
        sourceDocKey: "studio-a",
        draftDocKey: "studio-b",
        sourceKind: "docx",
        dotxNormalizedInMemory: false,
        convertedFromLegacy: false,
        profile: preset,
        roleMap: { body: "Normal" },
        slotMeta: {
          kind: "userSelectedRange",
          hasPrefix: true,
          hasSuffix: false,
          slotSectionIndex: 1,
        },
        importedDoc: {
          id: "draft-a",
          title: "范文A",
          styleProfileId: preset.id,
          blocks: [],
          updatedAt: "2026-01-01T00:00:00Z",
        },
        conversionDiagnostics: [],
        anchorMappings: [],
        warnings: [],
      })
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectSecondOpen = reject;
          })
      );

    const budgetSpy = vi
      .spyOn(tauriApi, "estimateStudioNetBudget")
      .mockResolvedValue({
        status: "ok",
        estimatedArchiveBytes: 64_000,
        maxArchiveBytes: 8 * 1024 * 1024,
        bytesRatioPercent: 0.7,
        estimatedEntryCount: 12,
        maxEntryCount: 64,
        entriesRatioPercent: 18.8,
        mediaCount: 0,
        mediaBytes: 0,
        warnings: [],
      });

    useAppStore.getState().openTemplateStudio({
      mode: "edit_library",
      intent: "from_exemplar",
      sourceDocxPath: docA,
    });
    render(<TemplateStudioOverlay />);

    expect(budgetSpy).not.toHaveBeenCalled();
    fireEvent.change(await screen.findByLabelText("正文插槽起点边界"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("正文插槽终点边界"), { target: { value: "4" } });
    await waitFor(() =>
      expect(budgetSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "sess-a",
        })
      )
    );

    const pickSpy = vi
      .spyOn(tauriApi, "pickStudioCompareSourceFile")
      .mockResolvedValueOnce(docB);

    budgetSpy.mockClear();
    fireEvent.click(screen.getByTestId("studio-attach-exemplar-btn"));
    expect(pickSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "继续更改参考范文" }));
    await waitFor(() => expect(pickSpy).toHaveBeenCalledTimes(1));

    await waitFor(() => expect(closeSpy).toHaveBeenCalledWith("sess-a"));
    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(2));
    expect(openSpy.mock.calls[1][0].sourceFilePath).toBe(docB);
    expect(inspect).toHaveBeenCalledExactlyOnceWith("C:\\sessions\\sess-a\\normalized-source.docx");
    expect(screen.queryByLabelText("正文插槽起点边界")).toBeNull();
    expect(screen.queryByLabelText("正文插槽终点边界")).toBeNull();
    expect(budgetSpy).not.toHaveBeenCalled();

    rejectSecondOpen(new Error("open-b failed"));
    expect((await screen.findByTestId("studio-dual-open-error-banner")).textContent).toContain("open-b failed");
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("正文插槽起点边界")).toBeNull();
    expect(budgetSpy).not.toHaveBeenCalled();
  });
});
