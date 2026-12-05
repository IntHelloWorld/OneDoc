// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ColorPickerField } from "../ColorPickerField";
import {
  FormField,
  FormSection,
  ToggleSwitch,
  UI_BTN_COBALT_CLS,
  UI_BTN_DANGER_CLS,
  UI_BTN_GHOST_CLS,
  UI_BTN_PRIMARY_CLS,
  UI_BTN_SECONDARY_CLS,
  UI_BTN_SOFT_COBALT_CLS,
  UI_INPUT_CLS,
  UI_SELECT_CLS,
  UnitNumberInput,
} from "../FormControls";
import {
  ModalDialog,
  getModalStackDepth,
  isTopModal,
  registerModalInStack,
  resetModalStackForTests,
  unregisterModalFromStack,
} from "../ModalDialog";
import { ReadOnlyExternalNotice } from "../ReadOnlyExternalNotice";
import { ToastViewport } from "../ToastViewport";
import { computeAnchoredPosition } from "../useAnchoredPopover";

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  cleanup();
  resetModalStackForTests();
  document.body.innerHTML = "";
});

describe("common/ModalDialog: nested modal stack & Escape routing", () => {
  it("prioritizes layer rank (confirm > stacked > base) and mount sequence on ties", () => {
    const noop = () => {};
    registerModalInStack("m-base-1", "base", false, noop);
    registerModalInStack("m-base-2", "base", false, noop);
    expect(isTopModal("m-base-2")).toBe(true);

    registerModalInStack("m-stacked", "stacked", false, noop);
    expect(isTopModal("m-stacked")).toBe(true);

    registerModalInStack("m-confirm", "confirm", false, noop);
    expect(isTopModal("m-confirm")).toBe(true);
    expect(getModalStackDepth()).toBe(4);

    unregisterModalFromStack("m-confirm");
    expect(isTopModal("m-stacked")).toBe(true);
  });

  it("closes only the topmost stacked ModalDialog on Escape and honors closeDisabled", () => {
    const onCloseBase = vi.fn();
    const onCloseConfirm = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    // Mount base + stacked confirm (closeDisabled=true -> Escape must NOT leak to base!)
    act(() => {
      root.render(
        createElement(
          "div",
          null,
          createElement(ModalDialog, {
            open: true,
            onClose: onCloseBase,
            layer: "base",
            ariaLabel: "Base",
            children: "Base Content",
          }),
          createElement(ModalDialog, {
            open: true,
            onClose: onCloseConfirm,
            layer: "confirm",
            closeDisabled: true,
            ariaLabel: "Confirm",
            children: "Confirm Content",
          })
        )
      );
    });

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", cancelable: true })
      );
    });
    expect(onCloseConfirm).not.toHaveBeenCalled();
    expect(onCloseBase).not.toHaveBeenCalled();

    // Enable closing on confirm -> Escape closes ONLY confirm
    act(() => {
      root.render(
        createElement(
          "div",
          null,
          createElement(ModalDialog, {
            open: true,
            onClose: onCloseBase,
            layer: "base",
            ariaLabel: "Base",
            children: "Base Content",
          }),
          createElement(ModalDialog, {
            open: true,
            onClose: onCloseConfirm,
            layer: "confirm",
            closeDisabled: false,
            ariaLabel: "Confirm",
            children: "Confirm Content",
          })
        )
      );
    });

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", cancelable: true })
      );
    });
    expect(onCloseConfirm).toHaveBeenCalledTimes(1);
    expect(onCloseBase).not.toHaveBeenCalled();

    // Unmount confirm -> next Escape closes base
    act(() => {
      root.render(
        createElement(ModalDialog, {
          open: true,
          onClose: onCloseBase,
          layer: "base",
          ariaLabel: "Base",
          children: "Base Content",
        })
      );
    });
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", cancelable: true })
      );
    });
    expect(onCloseBase).toHaveBeenCalledTimes(1);

    act(() => {
      root.unmount();
    });
    expect(getModalStackDepth()).toBe(0);
  });
});

describe("common/useAnchoredPopover: computeAnchoredPosition", () => {
  it("places below trigger when space is sufficient and clamps horizontal overflow", () => {
    const pos = computeAnchoredPosition({
      triggerRect: {
        top: 40,
        left: 700,
        right: 780,
        bottom: 72,
        width: 80,
        height: 32,
      },
      popoverWidth: 260,
      popoverHeight: 200,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    expect(pos.placement).toBe("bottom");
    expect(pos.top).toBe(78); // 72 + 6
    expect(pos.left).toBe(800 - 260 - 12);
  });

  it("flips above trigger when near bottom viewport edge", () => {
    const pos = computeAnchoredPosition({
      triggerRect: {
        top: 520,
        left: 100,
        right: 200,
        bottom: 552,
        width: 100,
        height: 32,
      },
      popoverWidth: 240,
      popoverHeight: 200,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    expect(pos.placement).toBe("top");
    expect(pos.top).toBe(520 - 6 - 200);
    expect(pos.left).toBe(100);
  });
});

describe("common/FormControls, ReadOnlyExternalNotice & ToastViewport", () => {
  it("renders pure form controls, notices, and toast viewport without store coupling", () => {
    const formHtml = renderToStaticMarkup(
      createElement(FormSection, {
        title: "页面边距",
        description: "单位毫米",
        children: [
          createElement(FormField, {
            key: "f1",
            label: "上边距",
            htmlFor: "margin-top",
            children: createElement(UnitNumberInput, {
              id: "margin-top",
              value: 25.4,
              unit: "mm",
              onChange: () => {},
            }),
          }),
          createElement(ToggleSwitch, {
            key: "f2",
            id: "auto-num",
            checked: true,
            label: "自动编号",
            onChange: () => {},
          }),
        ],
      })
    );
    expect(formHtml).toContain("页面边距");
    expect(formHtml).toContain("mm");
    expect(formHtml).toContain('role="switch"');
    expect(formHtml).toContain('aria-checked="true"');

    const cardNotice = renderToStaticMarkup(
      createElement(ReadOnlyExternalNotice, {
        variant: "card",
        title: "外部 DOCX 只读预览模式",
        description: "转为 .od 后可编辑。",
      })
    );
    expect(cardNotice).toContain("外部 DOCX 只读预览模式");

    const bannerNotice = renderToStaticMarkup(
      createElement(ReadOnlyExternalNotice, {
        variant: "banner",
        tone: "amber",
        title: "文件已在磁盘删除",
        description: "请另存为新文件",
      })
    );
    expect(bannerNotice).toContain('role="status"');
    expect(bannerNotice).toContain("文件已在磁盘删除");

    expect(
      renderToStaticMarkup(
        createElement(ToastViewport, { toast: null, onDismiss: () => {} })
      )
    ).toBe("");

    const toastHtml = renderToStaticMarkup(
      createElement(ToastViewport, {
        toast: { id: "t-1", type: "success", text: "保存成功" },
        onDismiss: () => {},
      })
    );
    expect(toastHtml).toContain('role="status"');
    expect(toastHtml).toContain("保存成功");
    expect(toastHtml).toContain("bg-white");
    expect(toastHtml).toContain('stroke-width="1.5"');
    expect(toastHtml).not.toMatch(/bg-zinc-900|indigo|violet/);

    const infoToastHtml = renderToStaticMarkup(
      createElement(ToastViewport, {
        toast: { id: "t-2", type: "info", text: "已应用样式" },
        onDismiss: () => {},
      })
    );
    expect(infoToastHtml).toContain("#2563EB");
    expect(infoToastHtml).not.toMatch(/bg-zinc-900|indigo|violet/);
  });

  it("enforces Porcelain Azure v2 cobalt primary CTA and zero pitch-black/indigo/violet tokens", () => {
    expect(UI_BTN_PRIMARY_CLS).toBe(UI_BTN_COBALT_CLS);
    expect(UI_BTN_PRIMARY_CLS).toContain("rounded-lg");
    expect(UI_BTN_PRIMARY_CLS).toContain("#3B82F6");
    expect(UI_BTN_PRIMARY_CLS).toContain("#2563EB");
    expect(UI_BTN_PRIMARY_CLS).toContain("#1D4ED8");

    const allControlClasses = [
      UI_INPUT_CLS,
      UI_SELECT_CLS,
      UI_BTN_PRIMARY_CLS,
      UI_BTN_COBALT_CLS,
      UI_BTN_SOFT_COBALT_CLS,
      UI_BTN_GHOST_CLS,
      UI_BTN_SECONDARY_CLS,
      UI_BTN_DANGER_CLS,
    ].join(" ");
    expect(allControlClasses).not.toMatch(
      /bg-zinc-900|bg-black|bg-\[#0F172A\]|indigo|violet|purple/i
    );
    expect(UI_INPUT_CLS).toContain("rounded-lg");
    expect(UI_SELECT_CLS).toContain("rounded-lg");
    expect(UI_BTN_SOFT_COBALT_CLS).toContain("#EFF6FF");

    const toggleHtml = renderToStaticMarkup(
      createElement(ToggleSwitch, {
        checked: true,
        label: "启用",
        onChange: () => {},
      })
    );
    expect(toggleHtml).toContain("#2563EB");
    expect(toggleHtml).not.toMatch(/indigo|violet/);
  });

  it("renders ModalDialog with opaque 12px-rounded shell and whisper hairline border", () => {
    const { container } = render(
      createElement(ModalDialog, {
        open: true,
        onClose: () => {},
        ariaLabel: "Porcelain Modal",
        children: createElement("div", null, "Modal Body"),
      })
    );
    const dialog = screen.getByRole("dialog", { name: "Porcelain Modal" });
    const panel = dialog.firstElementChild as HTMLElement;
    expect(panel.className).toContain("bg-white");
    expect(panel.className).toContain("rounded-xl");
    expect(panel.className).toContain("rgba(15,23,42,0.06)");
    expect(container.innerHTML).not.toMatch(/rounded-2xl|bg-zinc-950/);
  });
});

describe("common/ColorPickerField: circular swatch, cobalt popover & Escape capture", () => {
  it("renders a 20px circular swatch with white inner gap + slate ring, cobalt popover, and Escape capture", () => {
    const onChange = vi.fn();
    render(
      createElement(ColorPickerField, {
        label: "标题颜色",
        value: "#1E293B",
        onChange,
      })
    );

    const trigger = screen.getByRole("button", { name: /标题颜色/ });
    expect(trigger.className).toContain("w-5");
    expect(trigger.className).toContain("h-5");
    expect(trigger.className).toContain("rounded-full");
    expect(trigger.className).toContain("p-[1.5px]");
    expect(trigger.className).toContain("bg-white");
    expect(trigger.className).toContain("border-[#CBD5E1]");
    expect(trigger.className).not.toMatch(/indigo|violet/);

    const innerDot = trigger.firstElementChild as HTMLElement;
    expect(innerDot.className).toContain("rounded-full");
    expect(["#1E293B", "rgb(30, 41, 59)"]).toContain(
      innerDot.style.backgroundColor
    );

    const nativePicker = document.querySelector(
      'input[type="color"]'
    ) as HTMLInputElement;
    expect(nativePicker).toBeTruthy();

    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
      top: 120,
      left: 200,
      right: 220,
      bottom: 140,
      width: 20,
      height: 20,
      x: 200,
      y: 120,
      toJSON: () => ({}),
    });

    fireEvent.click(trigger);
    const popover = screen.getByRole("dialog", { name: "调色板" });
    expect(popover).toBeTruthy();
    expect(popover.innerHTML).not.toMatch(/indigo|violet/);
    expect(popover.innerHTML).toContain("#2563EB");

    const escEvt = new KeyboardEvent("keydown", {
      key: "Escape",
      cancelable: true,
      bubbles: true,
    });
    act(() => {
      window.dispatchEvent(escEvt);
    });
    expect(escEvt.defaultPrevented).toBe(true);
    expect(screen.queryByRole("dialog", { name: "调色板" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe("src/index.css: Porcelain Azure v2 tokens, motion & print contract", () => {
  it("defines Porcelain Azure v2 tokens, reduced-motion guard, and preserves print classes", () => {
    const cssPath = path.resolve(__dirname, "../../../index.css");
    const css = fs.readFileSync(cssPath, "utf8");

    for (const token of [
      "--surface-canvas: #f2f4f7;",
      "--surface-shell: #fafbfc;",
      "--surface-elevated: #ffffff;",
      "--border-hairline: rgba(15, 23, 42, 0.06);",
      "--ink-primary: #0f172a;",
      "--ink-secondary: #475569;",
      "--ink-muted: #94a3b8;",
      "--accent-cobalt: #2563eb;",
      "--accent-cobalt-top: #3b82f6;",
      "--accent-sky: #38bdf8;",
      "--diff-insert-fg: #0e7a5f;",
      "--diff-insert-bg: #e3f6ef;",
      "--diff-delete-fg: #c2253a;",
      "--diff-delete-bg: #fdecee;",
      "rgba(56, 189, 248, 0.16)",
      ".onedoc-cobalt-cta",
      ".onedoc-sheet-shadow",
      ".ai-luminous-rim",
      ".animate-lens-pop",
      "ai-streaming-sheen 2.4s",
      "@media (prefers-reduced-motion: reduce)",
      "@media print",
      ".no-print",
      ".onedoc-print-desk",
      ".onedoc-print-scale-box",
      ".onedoc-print-zoom-wrap",
      ".onedoc-print-sheet",
    ]) {
      expect(css).toContain(token);
    }

    expect(css).not.toMatch(/#4f46e5|rgba\(79,\s*70,\s*229|rgba\(99,\s*102,\s*241/i);
  });
});
