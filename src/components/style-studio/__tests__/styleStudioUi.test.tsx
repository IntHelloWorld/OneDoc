// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/tauri/runtime")>();
  return {
    ...actual,
    isTauriRuntime: () => false,
  };
});

import * as tauriApi from "../../../lib/tauri";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { PendingStyleAnalysis } from "../../../store/useAppStore";
import type { DotxTemplateEntry } from "../../../types/style";
import { resetModalStackForTests, getModalStackDepth } from "../../common/ModalDialog";
import { DocxConvertModal } from "../../docx/DocxConvertModal";
import { DocxPreviewChrome } from "../../docx/DocxPreviewChrome";
import { StyleRoleMappingModal } from "../../docx/StyleRoleMappingModal";
import { UnsavedChangesModal } from "../../UnsavedChangesModal";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { makeSavedEntry } from "./helpers/studioZoningFixtures";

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

describe("Studio library on startup", () => {
  afterEach(() => vi.restoreAllMocks());

  function openDuringRead() {
    let resolveList!: (entries: DotxTemplateEntry[]) => void;
    const list = new Promise<DotxTemplateEntry[]>(resolve => { resolveList = resolve; });
    vi.spyOn(tauriApi, "isTauriRuntime").mockReturnValueOnce(true);
    vi.spyOn(tauriApi, "listDotxTemplates").mockReturnValueOnce(list);
    const reading = useAppStore.getState().initInstalledStyles();
    useAppStore.getState().openTemplateStudio({ mode: "create_from_word" });
    render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByTestId("studio-direct-library"));
    const dialog = within(screen.getByTestId("template-library-manager-modal"));
    expect(dialog.getByRole("status").textContent).toContain("正在读取本机模板库");
    expect(dialog.getByRole("heading", { name: "本机模板库" })).toBeTruthy();
    expect(dialog.queryByText(/暂无.*本机自定义模板/)).toBeNull();
    return {
      dialog,
      finish: (entries: DotxTemplateEntry[]) => act(async () => {
        resolveList(entries);
        await reading;
      }),
    };
  }

  it("keeps built-ins usable and applies an in-progress search when the local list arrives", async () => {
    const { dialog, finish } = openDuringRead();
    const builtin = BUILTIN_STYLE_PRESETS[0];
    expect(dialog.getByTestId<HTMLButtonElement>(`studio-library-edit-${builtin.id}`).disabled).toBe(false);
    const search = dialog.getByLabelText("搜索模板库");
    fireEvent.change(search, { target: { value: "报告" } });
    expect(dialog.queryByText(/暂无.*本机自定义模板/)).toBeNull();
    await finish([makeSavedEntry("report", "月度报告"), makeSavedEntry("other", "会议纪要")]);
    expect(dialog.queryByRole("status")).toBeNull();
    expect(dialog.getByText("本机模板库 (1)")).toBeTruthy();
    expect(dialog.getByTestId("studio-library-row-report")).toBeTruthy();
    expect(dialog.queryByTestId("studio-library-row-other")).toBeNull();
    fireEvent.change(search, { target: { value: "不存在" } });
    expect(dialog.getByText("暂无匹配的本机自定义模板")).toBeTruthy();
  });

  it("reports an empty library only after the read completes", async () => {
    const { dialog, finish } = openDuringRead();
    await finish([]);
    expect(dialog.queryByRole("status")).toBeNull();
    expect(dialog.getByText("本机模板库 (0)")).toBeTruthy();
    expect(dialog.getByText("暂无本机自定义模板")).toBeTruthy();
    fireEvent.click(dialog.getByLabelText("关闭模板库管理"));
    expect(screen.queryByTestId("template-library-manager-modal")).toBeNull();
  });
});

describe("StyleStudio & Docx Chrome Porcelain Azure v2 UI (E06-T04)", () => {
  it("renders soft-blue header badge, unified local template library with .dotx lock icon, Cobalt CTA, and zero .ods or banned tokens", () => {
    const customProfile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    customProfile.id = "custom-corp-tpl";
    customProfile.name = "企业技术白皮书";
    customProfile.category = "custom";

    const customEntry: DotxTemplateEntry = {
      id: customProfile.id,
      name: customProfile.name,
      description: "企业白皮书样式模板",
      category: "custom",
      shellHash: "hash-custom-1",
      sourceKind: "onedoc_saved",
      profile: customProfile,
      roleMap: {},
      fonts: ["微软雅黑"],
      warnings: [],
    };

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
        dotxTemplates: [customEntry, dotxEntry],
        docOverrides: { "/typography/body/sizePt": 11 },
        styleStudioOpen: true,
      });
    });

    const prevInnerWidth = window.innerWidth;
    window.innerWidth = 1440;
    try {
      const { container } = render(<TemplateStudioOverlay />);

      // Header badge uses #EFF6FF soft-blue rounded-lg with 1.5px monoline icon
      const overlay = screen.getByTestId("template-studio-overlay");
      expect(overlay.innerHTML).toContain("bg-[#EFF6FF]");
      expect(overlay.innerHTML).toContain('stroke-width="1.5"');

      // Primary CTA uses Luminous Cobalt
      const applyBtn = screen.getByRole("button", { name: "仅应用到本文档" });
      expect(applyBtn.className).toContain("onedoc-cobalt-cta");

      // Top-bar TemplateSwitcherPopover holds grouped templates + native .dotx lock icon
      fireEvent.click(screen.getByTestId("studio-template-switcher-btn"));
      const popover = screen.getByTestId("studio-template-switcher-popover");
      expect(popover.textContent).toContain("内置模板");
      expect(popover.textContent).toContain("本机模板库");
      expect(popover.textContent).toContain("企业技术白皮书");
      expect(popover.textContent).toContain("年度汇报母版.dotx");
      expect(screen.getAllByLabelText("Word 原生母版壳体").length).toBeGreaterThanOrEqual(1);

      // Library manager holds 导入模板 and omits legacy .ods buttons
      fireEvent.click(screen.getByTestId("studio-open-library-manager-btn"));
      expect(screen.getByTestId("studio-library-import-btn")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /导入 \.ods/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /导出 \.ods/ })).toBeNull();

      assertNoBannedUiTokens(container.innerHTML);
    } finally {
      window.innerWidth = prevInnerWidth;
    }
  });

  it("uses 8px controls, generous select right-padding, and circular ColorPickerField swatches for H1/H2/H3", () => {
    act(() => {
      useAppStore.getState().switchDocumentTemplate("modern-report");
      useAppStore.setState({ styleStudioOpen: true });
    });

    const { container } = render(<TemplateStudioOverlay />);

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

    const prevInnerWidth = window.innerWidth;
    window.innerWidth = 1440;
    const clearPendingStyleAnalysis = vi.fn(() => {
      useAppStore.setState({ pendingStyleAnalysis: null });
    });
    const clearPendingDoubleNumbering = vi.fn(() => {
      useAppStore.setState({ pendingDoubleNumbering: null });
    });

    try {
      act(() => {
        useAppStore.setState({
          styleStudioOpen: true,
          pendingStyleAnalysis: { ...analysis, mode: "convert" },
          pendingDoubleNumbering: dotxDoubleEntry,
          clearPendingStyleAnalysis,
          clearPendingDoubleNumbering,
        });
      });

      const { container } = render(
        <>
          <TemplateStudioOverlay />
          <StyleRoleMappingModal />
        </>
      );

      // Studio runs at z-40 outside ModalDialog stack, so stack depth is 2 (stacked + confirm)
      expect(getModalStackDepth()).toBe(2);
      expect(screen.getByTestId("template-studio-overlay")).toBeTruthy();
      expect(
        screen.getByText("确认样式角色映射 · 生成 .od 文档")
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
      expect(getModalStackDepth()).toBe(1);

      // 2nd Escape: closes ONLY layer="stacked" (StyleRoleMappingModal)
      fireEvent.keyDown(window, { key: "Escape" });
      expect(clearPendingStyleAnalysis).toHaveBeenCalledTimes(1);
      expect(useAppStore.getState().styleStudioOpen).toBe(true);
      expect(getModalStackDepth()).toBe(0);

      // 3rd Escape on wide viewport: never closes Studio overlay
      fireEvent.keyDown(window, { key: "Escape" });
      expect(useAppStore.getState().styleStudioOpen).toBe(true);

      // Clean draft returns directly via "返回工作区"
      fireEvent.click(screen.getByRole("button", { name: "返回工作区" }));
      expect(useAppStore.getState().styleStudioOpen).toBe(false);
    } finally {
      window.innerWidth = prevInnerWidth;
    }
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

  it("DocxConvertModal lists dotxTemplates and StyleRoleMappingModal(mode='convert') omits legacy .ods install checkbox", () => {
    const libProfile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    libProfile.id = "tpl-convert-lib";
    libProfile.name = "标书定制母版";
    libProfile.category = "custom";
    const libEntry: DotxTemplateEntry = {
      id: libProfile.id,
      name: libProfile.name,
      description: "Lib template",
      category: "custom",
      shellHash: "hash-conv-1",
      sourceKind: "external_dotx",
      profile: libProfile,
      roleMap: { body: "Normal" },
      fonts: ["宋体"],
      warnings: [],
    };
    const convertAnalysis: PendingStyleAnalysis = {
      sourcePath: "C:\\ws\\manuscript.docx",
      mode: "convert",
      analysis: {
        profile: libProfile,
        clusters: [
          {
            clusterId: "c1",
            suggestedRole: "body",
            confidence: 0.9,
            paragraphCount: 5,
            sampleTexts: ["正文示例段落"],
            spec: { ...libProfile.typography.body },
          },
        ],
        summary: ["A4 版心"],
        warnings: [],
      },
    };

    act(() => {
      useAppStore.setState({
        dotxTemplates: [libEntry],
        pendingStyleAnalysis: convertAnalysis,
      });
    });

    render(
      <>
        <DocxConvertModal
          open={true}
          filePath="C:\\ws\\manuscript.docx"
          fileName="manuscript.docx"
          onClose={() => {}}
        />
        <StyleRoleMappingModal />
      </>
    );

    const opt = screen.getByRole("option", { name: "标书定制母版" });
    expect(opt).toBeTruthy();
    expect(
      (opt.parentElement as HTMLOptGroupElement).label
    ).toBe("自定义模板 (.odtpl / 本机模板库) (1)");
    expect(screen.queryByText(/\.ods/)).toBeNull();
    expect(
      screen.queryByRole("checkbox", { name: /安装.*模板库/ })
    ).toBeNull();
  });
});
