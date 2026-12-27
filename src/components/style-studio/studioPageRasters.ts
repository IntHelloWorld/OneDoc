export const lostRaster = "Word 页面绘图已中断，请重新排版。";

/**
 * Track each paint from before PDF.js draws until the surface is discarded.
 * A restored 2D context is empty even when isContextLost() is false again.
 * Reusing a detached canvas starts a new watch, never a new life for old ink.
 */
export class StudioPageRasters {
  private readonly watches = new WeakMap<HTMLCanvasElement, () => void>();
  private readonly painted = new Set<HTMLCanvasElement>();
  private readonly recycled: HTMLCanvasElement[] = [];
  private donors?: Set<HTMLCanvasElement>;

  constructor(private readonly onLost: (canvas: HTMLCanvasElement) => void) {}

  begin() {
    const existing = this.recycled.pop();
    if (existing?.getContext("2d")?.isContextLost()) {
      this.discard(existing);
      throw new Error(lostRaster);
    }
    const canvas = existing ?? document.createElement("canvas");
    const lost = () => {
      if (this.watches.get(canvas) !== lost) return;
      this.unwatch(canvas);
      if (this.painted.has(canvas)) this.onLost(canvas);
    };
    this.watches.set(canvas, lost);
    canvas.addEventListener("contextlost", lost);
    return canvas;
  }

  intact(canvas: HTMLCanvasElement) {
    return this.watches.has(canvas) && !canvas.getContext("2d")?.isContextLost();
  }

  finish(canvas: HTMLCanvasElement) {
    if (!this.intact(canvas)) throw new Error(lostRaster);
    this.painted.add(canvas);
  }

  private unwatch(canvas: HTMLCanvasElement) {
    const listener = this.watches.get(canvas);
    if (listener) {
      canvas.removeEventListener("contextlost", listener);
      this.watches.delete(canvas);
    }
  }

  discard(canvas: HTMLCanvasElement) {
    this.unwatch(canvas);
    this.painted.delete(canvas);
    canvas.width = 0;
    canvas.height = 0;
  }

  donate(canvases: HTMLCanvasElement[]) {
    this.donors = new Set(canvases);
  }

  clearRecycled() {
    this.donors = undefined;
    for (const canvas of this.recycled.splice(0)) this.discard(canvas);
  }

  /** Only a sheet detached by this navigation can donate its backing
   * surface. Never lend a mounted DOM node or an interrupted paint. */
  freeDetached(retained: ReadonlySet<HTMLCanvasElement>) {
    for (const canvas of this.painted) {
      if (retained.has(canvas) || canvas.parentNode || canvas.isConnected) continue;
      const context = this.donors?.delete(canvas) && this.watches.has(canvas) && canvas.getContext("2d");
      if (!context || context.isContextLost()) {
        this.discard(canvas);
        continue;
      }
      this.unwatch(canvas);
      this.painted.delete(canvas);
      context.reset();
      canvas.removeAttribute("aria-label");
      delete canvas.dataset.mode;
      delete canvas.dataset.pageNumber;
      this.recycled.push(canvas);
    }
  }
}
