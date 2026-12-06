export const DEFAULT_LEFT_PANE_WIDTH = 252;
export const MIN_LEFT_PANE_WIDTH = 220;
export const MAX_LEFT_PANE_WIDTH = 440;
export const COLLAPSED_LEFT_PANE_WIDTH = 46;

export const DEFAULT_RIGHT_PANE_WIDTH = 368;
export const MIN_RIGHT_PANE_WIDTH = 300;
export const MAX_RIGHT_PANE_WIDTH = 580;

export const MIN_CENTER_PANE_WIDTH = 440;

export interface PaneWidths {
  leftWidth: number;
  rightWidth: number;
}

export interface PaneLayoutContext {
  containerWidth: number;
  sidebarCollapsed: boolean;
  agentPanelOpen: boolean;
}

export interface PaneDragBounds {
  min: number;
  max: number;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, value)));
}

/**
 * Parses persisted `onedoc.paneWidths.v1` JSON safely, clamping each valid
 * number to its independent min/max range and falling back to defaults.
 */
export function parseStoredPaneWidths(raw: string | null): PaneWidths {
  if (!raw) {
    return {
      leftWidth: DEFAULT_LEFT_PANE_WIDTH,
      rightWidth: DEFAULT_RIGHT_PANE_WIDTH,
    };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        leftWidth: DEFAULT_LEFT_PANE_WIDTH,
        rightWidth: DEFAULT_RIGHT_PANE_WIDTH,
      };
    }
    const obj = parsed as Record<string, unknown>;
    const leftRaw = obj.leftWidth;
    const rightRaw = obj.rightWidth;
    const leftWidth =
      typeof leftRaw === "number" && Number.isFinite(leftRaw)
        ? clampInt(leftRaw, MIN_LEFT_PANE_WIDTH, MAX_LEFT_PANE_WIDTH)
        : DEFAULT_LEFT_PANE_WIDTH;
    const rightWidth =
      typeof rightRaw === "number" && Number.isFinite(rightRaw)
        ? clampInt(rightRaw, MIN_RIGHT_PANE_WIDTH, MAX_RIGHT_PANE_WIDTH)
        : DEFAULT_RIGHT_PANE_WIDTH;
    return { leftWidth, rightWidth };
  } catch {
    return {
      leftWidth: DEFAULT_LEFT_PANE_WIDTH,
      rightWidth: DEFAULT_RIGHT_PANE_WIDTH,
    };
  }
}

/**
 * Clamps desired sidebar widths to their allowed bounds while guaranteeing at
 * least `MIN_CENTER_PANE_WIDTH` remains for the center document canvas when a
 * positive container width is known.
 */
export function clampPaneWidths(
  desired: PaneWidths,
  ctx: PaneLayoutContext
): PaneWidths {
  let left = clampInt(
    Number.isFinite(desired.leftWidth)
      ? desired.leftWidth
      : DEFAULT_LEFT_PANE_WIDTH,
    MIN_LEFT_PANE_WIDTH,
    MAX_LEFT_PANE_WIDTH
  );
  let right = clampInt(
    Number.isFinite(desired.rightWidth)
      ? desired.rightWidth
      : DEFAULT_RIGHT_PANE_WIDTH,
    MIN_RIGHT_PANE_WIDTH,
    MAX_RIGHT_PANE_WIDTH
  );

  if (!Number.isFinite(ctx.containerWidth) || ctx.containerWidth <= 0) {
    return { leftWidth: left, rightWidth: right };
  }

  const available = Math.max(
    0,
    Math.floor(ctx.containerWidth) - MIN_CENTER_PANE_WIDTH
  );

  if (!ctx.sidebarCollapsed && ctx.agentPanelOpen) {
    if (left + right > available) {
      if (available >= MIN_LEFT_PANE_WIDTH + MIN_RIGHT_PANE_WIDTH) {
        const excessLeft = left - MIN_LEFT_PANE_WIDTH;
        const excessRight = right - MIN_RIGHT_PANE_WIDTH;
        const totalExcess = excessLeft + excessRight;
        const overage = left + right - available;
        if (totalExcess > 0) {
          let cutLeft = Math.round((overage * excessLeft) / totalExcess);
          cutLeft = Math.min(cutLeft, excessLeft);
          let cutRight = overage - cutLeft;
          if (cutRight > excessRight) {
            const overflow = cutRight - excessRight;
            cutRight = excessRight;
            cutLeft = Math.min(excessLeft, cutLeft + overflow);
          }
          left -= cutLeft;
          right -= cutRight;
        }
      } else {
        const ratio =
          MIN_LEFT_PANE_WIDTH / (MIN_LEFT_PANE_WIDTH + MIN_RIGHT_PANE_WIDTH);
        left = Math.floor(available * ratio);
        right = Math.max(0, available - left);
      }
    }
  } else if (!ctx.sidebarCollapsed && !ctx.agentPanelOpen) {
    left = Math.min(left, available);
  } else if (ctx.sidebarCollapsed && ctx.agentPanelOpen) {
    const maxForRight = Math.max(0, available - COLLAPSED_LEFT_PANE_WIDTH);
    right = Math.min(right, maxForRight);
  }

  return { leftWidth: left, rightWidth: right };
}

/**
 * Computes active drag bounds for either the left or right resize separator
 * without squeezing the center pane below `MIN_CENTER_PANE_WIDTH`.
 */
export function computeDragBounds(
  side: "left" | "right",
  current: PaneWidths,
  ctx: PaneLayoutContext
): PaneDragBounds {
  if (side === "left") {
    const min = MIN_LEFT_PANE_WIDTH;
    if (!Number.isFinite(ctx.containerWidth) || ctx.containerWidth <= 0) {
      return { min, max: MAX_LEFT_PANE_WIDTH };
    }
    const otherWidth = ctx.agentPanelOpen ? current.rightWidth : 0;
    const maxByContainer = Math.floor(
      ctx.containerWidth - otherWidth - MIN_CENTER_PANE_WIDTH
    );
    return {
      min,
      max: Math.max(min, Math.min(MAX_LEFT_PANE_WIDTH, maxByContainer)),
    };
  }

  const min = MIN_RIGHT_PANE_WIDTH;
  if (!Number.isFinite(ctx.containerWidth) || ctx.containerWidth <= 0) {
    return { min, max: MAX_RIGHT_PANE_WIDTH };
  }
  const otherWidth = ctx.sidebarCollapsed
    ? COLLAPSED_LEFT_PANE_WIDTH
    : current.leftWidth;
  const maxByContainer = Math.floor(
    ctx.containerWidth - otherWidth - MIN_CENTER_PANE_WIDTH
  );
  return {
    min,
    max: Math.max(min, Math.min(MAX_RIGHT_PANE_WIDTH, maxByContainer)),
  };
}
