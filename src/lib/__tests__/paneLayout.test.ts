import { describe, expect, it } from "vitest";
import {
  clampPaneWidths,
  COLLAPSED_LEFT_PANE_WIDTH,
  computeDragBounds,
  DEFAULT_LEFT_PANE_WIDTH,
  DEFAULT_RIGHT_PANE_WIDTH,
  MAX_LEFT_PANE_WIDTH,
  MAX_RIGHT_PANE_WIDTH,
  MIN_CENTER_PANE_WIDTH,
  MIN_LEFT_PANE_WIDTH,
  MIN_RIGHT_PANE_WIDTH,
  parseStoredPaneWidths,
} from "../paneLayout";

describe("paneLayout pure width calculations", () => {
  it("parses valid JSON and clamps out-of-range values while falling back on malformed input", () => {
    expect(parseStoredPaneWidths(null)).toEqual({
      leftWidth: DEFAULT_LEFT_PANE_WIDTH,
      rightWidth: DEFAULT_RIGHT_PANE_WIDTH,
    });
    expect(parseStoredPaneWidths("{bad-json")).toEqual({
      leftWidth: DEFAULT_LEFT_PANE_WIDTH,
      rightWidth: DEFAULT_RIGHT_PANE_WIDTH,
    });
    expect(parseStoredPaneWidths("[100, 200]")).toEqual({
      leftWidth: DEFAULT_LEFT_PANE_WIDTH,
      rightWidth: DEFAULT_RIGHT_PANE_WIDTH,
    });
    expect(
      parseStoredPaneWidths(
        JSON.stringify({ leftWidth: 312.6, rightWidth: 420.2 })
      )
    ).toEqual({
      leftWidth: 313,
      rightWidth: 420,
    });
    expect(
      parseStoredPaneWidths(
        JSON.stringify({ leftWidth: 50, rightWidth: 9999 })
      )
    ).toEqual({
      leftWidth: MIN_LEFT_PANE_WIDTH,
      rightWidth: MAX_RIGHT_PANE_WIDTH,
    });
    expect(
      parseStoredPaneWidths(
        JSON.stringify({ leftWidth: "bad", rightWidth: null })
      )
    ).toEqual({
      leftWidth: DEFAULT_LEFT_PANE_WIDTH,
      rightWidth: DEFAULT_RIGHT_PANE_WIDTH,
    });
  });

  it("clamps sidebars to preserve MIN_CENTER_PANE_WIDTH across open, collapsed, and zero-width states", () => {
    // Zero-width Happy-DOM fallback keeps clamped independent bounds.
    expect(
      clampPaneWidths(
        { leftWidth: 360, rightWidth: 480 },
        { containerWidth: 0, sidebarCollapsed: false, agentPanelOpen: true }
      )
    ).toEqual({ leftWidth: 360, rightWidth: 480 });

    // Wide container leaves valid preferred widths untouched.
    expect(
      clampPaneWidths(
        { leftWidth: 320, rightWidth: 450 },
        { containerWidth: 1440, sidebarCollapsed: false, agentPanelOpen: true }
      )
    ).toEqual({ leftWidth: 320, rightWidth: 450 });

    // Narrow 1080px container shrinks excess proportionally so center >= 440px.
    const narrow = clampPaneWidths(
      { leftWidth: 400, rightWidth: 500 },
      { containerWidth: 1080, sidebarCollapsed: false, agentPanelOpen: true }
    );
    expect(narrow.leftWidth).toBeGreaterThanOrEqual(MIN_LEFT_PANE_WIDTH);
    expect(narrow.rightWidth).toBeGreaterThanOrEqual(MIN_RIGHT_PANE_WIDTH);
    expect(1080 - narrow.leftWidth - narrow.rightWidth).toBeGreaterThanOrEqual(
      MIN_CENTER_PANE_WIDTH
    );

    // Extremely tight container (< MIN_LEFT + MIN_RIGHT + MIN_CENTER) never produces negatives.
    const ultraNarrow = clampPaneWidths(
      { leftWidth: 300, rightWidth: 400 },
      { containerWidth: 700, sidebarCollapsed: false, agentPanelOpen: true }
    );
    expect(ultraNarrow.leftWidth + ultraNarrow.rightWidth).toBeLessThanOrEqual(
      700 - MIN_CENTER_PANE_WIDTH
    );
    expect(ultraNarrow.leftWidth).toBeGreaterThanOrEqual(0);
    expect(ultraNarrow.rightWidth).toBeGreaterThanOrEqual(0);

    // Collapsed left rail frees space for right panel while accounting for 46px rail.
    const collapsed = clampPaneWidths(
      { leftWidth: 400, rightWidth: 580 },
      { containerWidth: 1000, sidebarCollapsed: true, agentPanelOpen: true }
    );
    expect(
      1000 - COLLAPSED_LEFT_PANE_WIDTH - collapsed.rightWidth
    ).toBeGreaterThanOrEqual(MIN_CENTER_PANE_WIDTH);

    // Closed AI panel allows left sidebar up to MAX_LEFT_PANE_WIDTH when space allows.
    const noAgent = clampPaneWidths(
      { leftWidth: 440, rightWidth: 500 },
      { containerWidth: 1080, sidebarCollapsed: false, agentPanelOpen: false }
    );
    expect(noAgent.leftWidth).toBe(MAX_LEFT_PANE_WIDTH);
  });

  it("computes dynamic drag bounds for left and right handles", () => {
    const ctx = {
      containerWidth: 1080,
      sidebarCollapsed: false,
      agentPanelOpen: true,
    };
    const current = {
      leftWidth: DEFAULT_LEFT_PANE_WIDTH,
      rightWidth: DEFAULT_RIGHT_PANE_WIDTH,
    };

    expect(computeDragBounds("left", current, ctx)).toEqual({
      min: MIN_LEFT_PANE_WIDTH,
      max: 1080 - DEFAULT_RIGHT_PANE_WIDTH - MIN_CENTER_PANE_WIDTH,
    });
    expect(computeDragBounds("right", current, ctx)).toEqual({
      min: MIN_RIGHT_PANE_WIDTH,
      max: 1080 - DEFAULT_LEFT_PANE_WIDTH - MIN_CENTER_PANE_WIDTH,
    });

    expect(
      computeDragBounds(
        "right",
        current,
        { containerWidth: 1080, sidebarCollapsed: true, agentPanelOpen: true }
      )
    ).toEqual({
      min: MIN_RIGHT_PANE_WIDTH,
      max: MAX_RIGHT_PANE_WIDTH,
    });

    expect(
      computeDragBounds(
        "left",
        current,
        { containerWidth: 0, sidebarCollapsed: false, agentPanelOpen: true }
      )
    ).toEqual({
      min: MIN_LEFT_PANE_WIDTH,
      max: MAX_LEFT_PANE_WIDTH,
    });
  });
});
