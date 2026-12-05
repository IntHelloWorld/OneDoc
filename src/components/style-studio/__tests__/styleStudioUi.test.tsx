// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/tauri/runtime")>();
  return {
    ...actual,
    isTauriRuntime: () => false,
  };
});

import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { PendingStyleAnalysis } from "../../../store/useAppStore";
import type { DotxTemplateEntry } from "../../../types/style";
import { resetModalStackForTests, getModalStackDepth } from "../../common/ModalDialog";
import { DocxConvertModal } from "../../docx/DocxConvertModal";
import { DocxPreviewChrome } from "../../docx/DocxPreviewChrome";
import { StyleRoleMappingModal } from "../../docx/StyleRoleMappingModal";
import { UnsavedChangesModal } from "../../UnsavedChangesModal";
import { StyleStudioModal } from "../StyleStudioModal";

const INITIAL_STORE_STATE = useAppStore.getState();

function resetStoreState() {
  useAppStore.setState(INITIAL_STORE_STATE, true);
}

function assertNoBannedUiTokens(html: string) {
  expect(html).not.toMatch(/bg-zinc-900|bg-zinc-950|bg-black|accent-zinc-900/);
  expect(html).not.toMatch(/indigo|violet|purple/i);
  expect(html).not.toMatch(/lucide-sparkles/i);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetModalStackForTests();
  resetStoreState();
});

afterEach(() => {
  cleanup();
  resetModalStackForTests();
});

describe("StyleStudio & Docx Chrome Porcelain Azure v2 UI (E06-T04)", () => {
  it("renders soft-blue header badge, borderless template groups with .dotx lock icon, Cobalt CTA, and zero banned tokens", () => {
    const customProfile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    customProfile.id = "custom-corp-ods";
    customProfile.name = "企业技术白皮书";
    customProfile.category = "custom";

    const dotxProfile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[1]);
    dotxProfile.id = "dotx-annual-report";
    dotxProfile.name = "年度汇报母版.dotx";
    dotxProfile.category = "custom";

    const dotxEntry: DotxTemplateEntry = {
      id: dotxProfile.id,
      name: dotxProfile.name,
      description: "Word 原生企业汇报母版",
      category: "custom",
      shellHash: "hash-dotx-1",
      sourceKind: "external_dotx",
      profile: dotxProfile,
      roleMap: { body: "Normal", h1: "Heading1" },
      fonts: ["思源宋体"],
      warnings: [],
    };

    act(() => {
      useAppStore.getState().switchDocumentTemplate("academic-thesis");
      useAppStore.setState({
        customStyles: [customProfile],
        dotxTemplates: [dotxEntry],
        docOverrides: { "/typography/body/sizePt": 11 },
        styleStudioOpen: true,
      });
    });

    const { container } = render(<StyleStudioModal />);

    // Header badge uses #EFF6FF soft-blue rounded-lg with 1.5px monoline icon
    const dialog = screen.getByRole("dialog");
    expect(dialog.innerHTML).toContain("bg-[#EFF6FF]");
    expect(dialog.innerHTML).toContain('stroke-width="1.5"');

    // Borderless template rail groups
    expect(
      screen.getByText(`内置模板 (${BUILTIN_STYLE_PRESETS.length})`)
    ).toBeTruthy();
    expect(screen.getByText("自定义模板 (.ods) (1)")).toBeTruthy();
    expect(screen.getByText("Word 原生母版 (.dotx) (1)")).toBeTruthy();
    expect(screen.getByText("企业技术白皮书")).toBeTruthy();
    expect(screen.getByText("年度汇报母版.dotx")).toBeTruthy();
    expect(screen.getByLabelText("Word 原生母版壳体")).toBeTruthy();

    // Primary CTA uses Luminous Cobalt
    const applyBtn = screen.getByRole("button", { name: "应用到当前文档" });
    expect(applyBtn.className).toContain("onedoc-cobalt-cta");

    assertNoBannedUiTokens(container.innerHTML);
  });

  it("uses 8px controls, generous select right-padding, and circular ColorPickerField swatches for H1/H2/H3", () => {
    act(() => {
      useAppStore.getState().switchDocumentTemplate("modern-report");
      useAppStore.setState({ styleStudioOpen: true });
    });

    const { container } = render(<StyleStudioModal />);

    // Selects use rounded-lg and generous right-padding for dropdown chevrons
    const lineSpacingSelect = screen.getByDisplayValue("多倍行距") as HTMLSelectElement;
    expect(lineSpacingSelect.className).toContain("rounded-lg");
    expect(lineSpacingSelect.style.paddingRight).toBe("2rem");

    const allSelects = Array.from(container.querySelectorAll("select")) as HTMLSelectElement[];
    expect(allSelects.length).toBeGreaterThanOrEqual(3);
    for (const select of allSelects) {
      expect(select.className).toContain("rounded-lg");
      expect(select.style.paddingRight).toBe("2rem");
    }

    // Verify circular swatches on H1, H2, and H3 roles
    for (const roleLabel of ["一级标题", "二级标题", "三级标题"]) {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(roleLabel) }));
      const swatchTrigger = screen.getByRole("button", { name: /文字颜色：/ });
      expect(swatchTrigger.className).toContain("rounded-full");
      expect(swatchTrigger.className).toContain("w-5");
      expect(swatchTrigger.className).toContain("h-5");
      expect(swatchTrigger.className).toContain("p-[1.5px]");
      expect(swatchTrigger.className).toContain("bg-white");
    }
  });

  it("enforces ModalDialog base -> stacked -> confirm Escape dismissal order across StyleStudioModal, StyleRoleMappingModal, and DotxDoubleNumberingDialog", () => {
    const baseProfile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    const analysis: PendingStyleAnalysis = {
      sourcePath: "C:\\ws\\sample.docx",
      mode: "extract",
      analysis: {
        profile: baseProfile,
        clusters: [
          {
            clusterId: "c1",
            suggestedRole: "h1",
            confidence: 0.92,
            paragraphCount: 3,
            sampleTexts: ["第一章 绪论"],
            spec: { ...baseProfile.typography.h1 },
          },
        ],
        summary: ["A4 版心"],
        warnings: [],
      },
    };
    const dotxDoubleEntry: DotxTemplateEntry = {
      id: "dotx-double",
      name: "公文母版.dotx",
      description: "双编号测试",
      category: "custom",
      shellHash: "hash-double",
      sourceKind: "external_dotx",
      profile: baseProfile,
      roleMap: { h1: "Heading1" },
      fonts: ["方正小标宋简体"],
      warnings: [],
      doubleNumbering: {
        hasNativeHeadingNumbering: true,
        affectedRoles: [
          {
            role: "h1",
            styleId: "Heading1",
            styleName: "标题 1",
            numId: "1",
            sampleFormat: "第1章",
          },
        ],
        recommendedChoice: "native",
        summary: "H1 含原生编号",
      },
    };

    const clearPendingStyleAnalysis = vi.fn(() => {
      useAppStore.setState({ pendingStyleAnalysis: null });
    });
    const clearPendingDoubleNumbering = vi.fn(() => {
      useAppStore.setState({ pendingDoubleNumbering: null });
    });

    act(() => {
      useAppStore.setState({
        styleStudioOpen: true,
        pendingStyleAnalysis: analysis,
        pendingDoubleNumbering: dotxDoubleEntry,
        clearPendingStyleAnalysis,
        clearPendingDoubleNumbering,
      });
    });

    const { container } = render(
      <>
        <StyleStudioModal />
        <StyleRoleMappingModal />
      </>
    );

    expect(getModalStackDepth()).toBe(3);
    expect(screen.getByText("样式工作室")).toBeTruthy();
    expect(
      screen.getByText("确认样式角色映射 · 提取为 .ods 模板")
    ).toBeTruthy();
    expect(
      screen.getByText("检测到原生母版标题包含 Word 自动编号")
    ).toBeTruthy();
    assertNoBannedUiTokens(container.innerHTML);

    // 1st Escape: closes ONLY layer="confirm" (DotxDoubleNumberingDialog)
    fireEvent.keyDown(window, { key: "Escape" });
    expect(clearPendingDoubleNumbering).toHaveBeenCalledTimes(1);
    expect(clearPendingStyleAnalysis).not.toHaveBeenCalled();
    expect(useAppStore.getState().styleStudioOpen).toBe(true);
    expect(getModalStackDepth()).toBe(2);

    // 2nd Escape: closes ONLY layer="stacked" (StyleRoleMappingModal)
    fireEvent.keyDown(window, { key: "Escape" });
    expect(clearPendingStyleAnalysis).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().styleStudioOpen).toBe(true);
    expect(getModalStackDepth()).toBe(1);

    // 3rd Escape: closes layer="base" (StyleStudioModal)
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppStore.getState().styleStudioOpen).toBe(false);
    expect(getModalStackDepth()).toBe(0);
  });

  it("aligns DocxPreviewChrome, DocxConvertModal, and UnsavedChangesModal with Cobalt CTAs and zero banned tokens", () => {
    act(() => {
      useAppStore.setState({
        activeFileName: "draft.od",
        pendingSwitchNode: {
          name: "next.od",
          path: "C:\\ws\\next.od",
          relativePath: "next.od",
          isDir: false,
          kind: "od",
        },
      });
    });

    const { container } = render(
      <>
        <DocxPreviewChrome
          fileName="report.docx"
          mode="truth"
          engineBadgeLabel="Word 16 · 1.2s"
          degradedReason={null}
          pageCount={3}
          currentPage={1}
          isBusy={false}
          stageLabel={null}
          zoom={1}
          canFitWidth={true}
          canToggleTruth={true}
          needsUserOpenInWord={false}
          openingSystemWord={false}
          analyzingStyle={false}
          enginesStatus={null}
          renderEnginePreference="auto"
          onSelectRenderEngine={() => {}}
          onToggleMode={() => {}}
          onReload={() => {}}
          onZoomOut={() => {}}
          onZoomReset={() => {}}
          onZoomIn={() => {}}
          onFitWidth={() => {}}
          onOpenExternal={() => {}}
          onExtractStyle={() => {}}
          onOpenConvertModal={() => {}}
        />
        <DocxConvertModal
          open={true}
          filePath="C:\\ws\\report.docx"
          fileName="report.docx"
          onClose={() => {}}
        />
        <UnsavedChangesModal />
      </>
    );

    expect(
      screen.getByRole("button", { name: /转为 \.od 文档/ }).className
    ).toContain("onedoc-cobalt-cta");
    const convertCta = screen.getByRole("button", { name: "创建 .od 文档" });
    expect(convertCta.className).toContain("onedoc-cobalt-cta");
    const convertPanel = convertCta.closest('[role="dialog"]')
      ?.firstElementChild as HTMLElement;
    expect(convertPanel.className).toContain("max-w-xl!");
    expect(
      screen.getByRole("button", { name: "保存并切换" }).className
    ).toContain("onedoc-cobalt-cta");

    assertNoBannedUiTokens(container.innerHTML);
  });
});
