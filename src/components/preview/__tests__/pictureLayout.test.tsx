// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { blocksToOdXml, odXmlToBlocks } from "../../../lib/odxml";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { DocBlock, PictureLayout } from "../../../types/document";
import type { ParagraphLayout } from "../../../types/layouts";
import { LocalImageView } from "../LocalImageView";
import { usePreviewBlockActions } from "../usePreviewBlockActions";
import { PagedPreview } from "../PagedPreview";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/tauri/runtime")>(),
  isTauriRuntime: () => false,
}));

const initial = useAppStore.getState();
const style = BUILTIN_STYLE_PRESETS[0];
const layout: PictureLayout = {
  widthEmu: 720000, heightEmu: 360000, crop: { left: 16384, right: 16384, bottom: 32768 },
  grayscale: true, bilevel: true, fill: "#CCDDFF", snapToGrid: false, text: " Literal & text ",
  anchor: {
    xEmu: 360000, yEmu: -1200, horizontal: "column", vertical: "paragraph",
    wrap: "topAndBottom", zIndex: 2, allowOverlap: false,
  },
};
const block: Extract<DocBlock, { type: "image" }> = {
  id: "img1", type: "image", src: "assets/test.png", alt: "Sample", caption: " Caption ", layout,
};
const odAssets = { [block.src]: "data:image/png;base64,iVBORw0KGgo=" };
const host: ParagraphLayout = {
  id: "picture-row", name: "Picture row", align: "right", line: { rule: "exact", value: 450 },
  leftChars: 200, beforeTwips: 60, afterTwips: 40, mark: {
    ascii: "Georgia", eastAsia: "宋体", sizeHalfPt: 21, spacingTwips: -2,
  },
};
const namedStyle = { ...style, paragraphLayouts: [host] };
const anchored = { ...block, align: "left" as const, layout: {
  ...layout, paragraphLayoutRef: host.id, text: "Hello 图",
} };

function setupDocument() {
  useAppStore.setState({
    activeFileKind: "od",
    activeFileName: "picture.od",
    activeFilePath: null,
    document: { ...initial.document, blocks: [block] },
    odDocXml: blocksToOdXml([block]),
    odAssets,
    pendingDiff: null,
    selectedBlockIds: [],
  });
}

afterEach(() => {
  cleanup();
  useAppStore.setState(initial, true);
});

describe("precise picture preview and editing", () => {
  it("clips and stretches the selected source rect, showing host text separately above the caption", () => {
    const view = <LocalImageView block={block} style={style} odAssets={odAssets}
      hl={{ query: "Literal", caseSensitive: true, isActiveBlock: true }} />;
    // happy-dom strips CSS clamp() from margin values.
    expect(renderToStaticMarkup(view)).toContain("margin-left:clamp(0mm, 10mm, 100% - 20mm)");
    const { container } = render(view);
    const img = screen.getByAltText("Sample");
    const frame = img.parentElement!;
    expect(frame.style.width).toBe("20mm");
    expect(frame.style.overflow).toBe("hidden");
    expect(frame.style.aspectRatio).toBe("720000 / 360000");
    expect(frame.style.alignSelf).toBe("flex-start");
    expect(frame.style.backgroundColor).toBeTruthy();
    expect(img.style.objectFit).toBe("fill");
    expect(img.style.transform).toBe("scale(2, 2) translate(-25%, 0%)");
    expect(img.style.filter).toBe("grayscale(1) contrast(1000)");
    expect(container.querySelector("figure p")?.textContent).toBe(layout.text);
    expect(container.querySelector("p mark")?.textContent).toBe("Literal");
    expect(container.querySelector("p + figcaption")?.textContent).toBe(" Caption ");
  });

  it("styles the named host and uses its mark only for typed anchor text, keeping the caption separate", () => {
    const { container, rerender } = render(<LocalImageView block={anchored} style={namedStyle} odAssets={odAssets} />);
    const paragraph = container.querySelector("p")!;
    expect(paragraph.style.textAlign).toBe("right");
    expect(paragraph.style.marginLeft).toBe("2em");
    expect(paragraph.style.lineHeight).toBe("22.5pt");
    const spans = paragraph.querySelectorAll("span");
    expect(spans[0].textContent).toBe("Hello ");
    expect(spans[0].style.fontFamily).toContain("Georgia");
    expect(spans[0].style.fontSize).toBe("10.5pt");
    expect(spans[1].style.fontFamily).toContain("宋体");
    expect(spans[1].style.letterSpacing).toBe("-0.1pt");
    expect(container.querySelector("figcaption")?.style.textAlign).toBe("left");
    const inline = { ...block, layout: { widthEmu: 720000, heightEmu: 360000, paragraphLayoutRef: host.id } };
    rerender(<LocalImageView block={inline} style={namedStyle} odAssets={odAssets} />);
    const row = screen.getByAltText("Sample").parentElement!.parentElement!;
    expect(row.style.marginTop).toBe("3pt");
    expect(row.style.textAlign).toBe("right");
    expect(row.querySelector("figcaption")).toBeNull();
    rerender(<LocalImageView block={inline} style={style} odAssets={odAssets} />);
    expect(screen.getByRole("alert").textContent).toContain(host.id);
  });

  it("rechecks a host reference against the current style before accepting or removing it", () => {
    setupDocument();
    const state = useAppStore.getState;
    const before = state();
    expect(state().applyAgentProposal("assign", [anchored])).toContain(host.id);
    expect(state()).toBe(before);
    useAppStore.setState({ effectiveStyle: namedStyle, templateSnapshot: namedStyle });
    expect(state().applyAgentProposal("assign", [anchored])).toBeNull();
    useAppStore.setState({ effectiveStyle: style, templateSnapshot: style });
    const pending = state();
    state().acceptAllDiffs();
    expect(state().pendingDiff).toBe(pending.pendingDiff);
    expect(state().undoStack).toBe(pending.undoStack);
    expect(state().toast?.text).toContain(host.id);
    useAppStore.setState({ effectiveStyle: namedStyle, templateSnapshot: namedStyle });
    state().acceptAllDiffs();
    expect(state().document.blocks).toStrictEqual([anchored]);
    expect(state().applyStyleToCurrentDoc(style)).toBe(false);
    expect(state().effectiveStyle).toBe(namedStyle);
  });

  it("keeps implicit and width-only raster sizing and never fetches remote images automatically", () => {
    const legacy = { type: "image" as const, id: block.id, src: block.src, alt: "Legacy" };
    const view = (image: typeof block) => <LocalImageView block={image} style={style} odAssets={odAssets}/>;
    const { rerender, container } = render(view(legacy));
    const img = screen.getByAltText("Legacy");
    expect(img.style.height).toBe("auto");
    expect(img.style.width).toBe("");
    rerender(view({ ...legacy, widthMm: 30 }));
    expect(img.style.width).toBe("30mm");
    rerender(view({ ...legacy, layout: { widthEmu: 36000, heightEmu: 72000, grayscale: true } }));
    expect(screen.getByAltText("Legacy").style.filter).toBe("grayscale(1)");
    rerender(view({ ...block, src: "https://example.org/sample.png" }));
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("button", { name: "加载图片" })).toBeTruthy();
    expect(container.querySelector("p")?.textContent).toBe(layout.text);
  });

  it("retains all fields, omitted alignment and the embedded asset through editing and history", () => {
    setupDocument();
    const { container } = render(<PagedPreview />);
    const card = container.querySelector<HTMLElement>('[data-block-id="img1"]')!;
    fireEvent.doubleClick(card);
    expect(card.querySelector('input[type="number"]')).toBeNull();
    expect(card.textContent).toContain("ODXML");
    fireEvent.change(screen.getByPlaceholderText("图片说明"), { target: { value: "New" } });
    fireEvent.click(screen.getByText("完成编辑"));
    const next = { ...block, alt: "New" };
    const state = useAppStore.getState();
    expect(state.document.blocks[0]).toStrictEqual(next);
    expect(odXmlToBlocks(state.odDocXml).blocks[0]).toStrictEqual(next);
    act(() => state.undo());
    expect(useAppStore.getState().document.blocks[0]).toStrictEqual(block);
    act(() => useAppStore.getState().redo());
    expect(useAppStore.getState().document.blocks[0]).toStrictEqual(next);
    expect(useAppStore.getState().odAssets).toEqual(odAssets);
    fireEvent.doubleClick(card);
    fireEvent.click(screen.getByText("居中"));
    fireEvent.click(screen.getByText("完成编辑"));
    expect(useAppStore.getState().odDocXml).toContain('data-align="center"');
  });

  it("stages the template placement only on request and keeps the current image, caption and anchor prose", () => {
    setupDocument();
    const { text: _text, ...geometry } = layout;
    const placement = { align: "right" as const, layout: { ...geometry, widthEmu: 900000 } };
    const profile = { ...style, picturePlacement: placement };
    useAppStore.setState({ effectiveStyle: profile, templateSnapshot: profile, undoStack: [], redoStack: [] });
    const state = useAppStore.getState;
    const revision = state().editRevision;
    const { container } = render(<PagedPreview />);
    const card = container.querySelector<HTMLElement>('[data-block-id="img1"]')!;
    const stage = () => {
      fireEvent.doubleClick(card);
      const button = screen.getByTestId("apply-template-picture-placement");
      fireEvent.click(button);
      expect(button.getAttribute("aria-pressed")).toBe("true");
      expect(state().document.blocks[0]).toStrictEqual(block);
    };
    stage();
    fireEvent.click(screen.getByText("取消"));
    expect(state().editRevision).toBe(revision);
    stage();
    fireEvent.click(screen.getByText("完成编辑"));
    const expected = { ...block, align: "right", layout: { ...layout, widthEmu: 900000 } };
    expect(state().document.blocks[0]).toStrictEqual(expected);
    expect(state().odAssets).toEqual(odAssets);
    expect(odXmlToBlocks(state().odDocXml).blocks[0]).toStrictEqual(expected);
    expect(state().editRevision).toBe(revision + 1);
    act(() => state().undo());
    expect(state().document.blocks[0]).toStrictEqual(block);
    stage();
    act(() => useAppStore.setState({ effectiveStyle: style, templateSnapshot: style }));
    expect(screen.getByText("完成编辑").hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByText("完成编辑"));
    expect(state().document.blocks[0]).toStrictEqual(block);
  });

  it.each([
    ["remote", "https://example.org/test.png", odAssets],
    ["missing", block.src, {}],
    ["disguised GIF", block.src, { [block.src]: "data:image/png;base64,R0lGODlh" }],
  ] as const)("blocks %s sources without fetching or editing history", (_name, src, assets) => {
    setupDocument();
    const image = { type: "image" as const, id: block.id, src, widthMm: 60 };
    const profile = { ...style, picturePlacement: { layout: { widthEmu: 10000, heightEmu: 15000 } } };
    useAppStore.setState({
      effectiveStyle: profile, templateSnapshot: profile,
      document: { ...initial.document, blocks: [image] }, odDocXml: blocksToOdXml([image]), odAssets: assets,
    });
    const state = useAppStore.getState;
    const before = state();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const { container } = render(<PagedPreview />);
      fireEvent.doubleClick(container.querySelector<HTMLElement>('[data-block-id="img1"]')!);
      const button = screen.getByTestId("apply-template-picture-placement");
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(screen.getByText(/PNG 或 JPEG/)).toBeTruthy();
      fireEvent.click(button);
      expect(button.getAttribute("aria-pressed")).toBe("false");
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(state().document).toBe(before.document);
      expect(state().undoStack).toBe(before.undoStack);
      expect(state().editRevision).toBe(before.editRevision);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("rechecks the live asset at commit even if the editor staged a valid placement", () => {
    setupDocument();
    const { text: _text, ...geometry } = layout;
    const profile = { ...style, picturePlacement: { layout: { ...geometry, widthEmu: 900000 } } };
    useAppStore.setState({ effectiveStyle: profile, templateSnapshot: profile });
    const { result } = renderHook(usePreviewBlockActions);
    act(() => result.current.handleBeginEdit(block.id));
    const state = useAppStore.getState;
    const before = state();
    act(() => {
      useAppStore.setState({ odAssets: { [block.src]: "data:image/jpeg;base64,R0lGODlh" } });
      result.current.handleCommitEdit(block.id, {
        picturePlacementEdit: { original: block, style: profile, alt: "Edited", caption: "Edited" },
      });
    });
    expect(state().toast?.text).toContain("PNG 或 JPEG");
    expect(state().document).toBe(before.document);
    expect(state().odDocXml).toBe(before.odDocXml);
    expect(state().undoStack).toBe(before.undoStack);
    expect(state().redoStack).toBe(before.redoStack);
    expect(state().editRevision).toBe(before.editRevision);
    expect(result.current.editingId).toBe(block.id);
  });

  it("disables incompatible template placement before it can discard anchor text", () => {
    setupDocument();
    const profile = { ...style, picturePlacement: { layout: { widthEmu: 10000, heightEmu: 15000 } } };
    useAppStore.setState({ effectiveStyle: profile, templateSnapshot: profile });
    const { container } = render(<PagedPreview />);
    fireEvent.doubleClick(container.querySelector<HTMLElement>('[data-block-id="img1"]')!);
    expect(screen.getByTestId("apply-template-picture-placement").hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/无法保留浮动图片的同段文字/)).toBeTruthy();
    expect(useAppStore.getState().document.blocks[0]).toStrictEqual(block);
  });

  it("accepts only valid proposals, records changed dimensions and rejects invalid replacements atomically", () => {
    setupDocument();
    const before = useAppStore.getState();
    expect(before.applyAgentProposal("Bad", [{ ...block, widthMm: 40 }])).toContain("图片");
    expect(useAppStore.getState()).toBe(before);
    const changed = { ...block, layout: { ...layout, widthEmu: 360000 } };
    expect(before.applyAgentProposal("Resize", [changed])).toBeNull();
    expect(useAppStore.getState().pendingDiff?.entries[0].kind).toBe("modified");
    useAppStore.getState().acceptAllDiffs();
    const accepted = useAppStore.getState();
    expect(accepted.document.blocks).toStrictEqual([changed]);
    expect(accepted.replaceAllInDocument("Literal", "\n")).toBe(0);
    expect(useAppStore.getState().document).toBe(accepted.document);
    expect(useAppStore.getState().undoStack).toBe(accepted.undoStack);
  });

  it.each(["md", "txt", "welcome"] as const)("keeps precise pictures out of %s and its history", kind => {
    useAppStore.setState({ activeFileKind: kind });
    const before = useAppStore.getState();
    expect(before.applyAgentProposal("Image", [block])).toContain(".od");
    before.updateDocument({ ...before.document, blocks: [block] }, true);
    expect(before.updateOdDocXml(blocksToOdXml([block]))).toBe(false);
    const now = useAppStore.getState();
    expect(now.document).toBe(before.document);
    expect(now.pendingDiff).toBe(before.pendingDiff);
    expect(now.undoStack).toBe(before.undoStack);
  });
});
