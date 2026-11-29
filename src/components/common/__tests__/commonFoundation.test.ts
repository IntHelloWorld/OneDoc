// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FormField,
  FormSection,
  ToggleSwitch,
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
  });
});
