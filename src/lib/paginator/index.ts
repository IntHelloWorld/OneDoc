/**
 * DOM-aware post-render pagination engine for `docx-preview`.
 *
 * `docx-preview`'s built-in `breakPages: true` only splits pages on explicit
 * `<w:br w:type="page"/>`, `pageBreakBefore`, or section size/orientation changes.
 * Continuous flowing documents (including OneDoc's Rust-compiled `.docx` files
 * and edited Word documents without cached breaks) render inside a single tall
 * `<section class="docx">`.
 *
 * This engine inspects every rendered `<section class="docx">`, preserves its
 * declared page geometry (width, height, margins, headers, footers, footnotes,
 * styles, and CSS numbering counters), and paginates overflowing sections into
 * discrete fixed-size paper sheets.
 */

import {
  collapseMargins,
  getCssScaleY,
  measureUnscaledHeight,
  parsePx,
} from "./measure";
import { paginateSingleSection } from "./sectionFlow";
import { groupRowsByRowSpan } from "./tableSplitter";

export { collapseMargins, groupRowsByRowSpan };

export interface PaginationOptions {
  /** Fallback portrait page height in CSS px when section min-height is absent (A4 = 297mm). */
  fallbackPageHeightPx?: number;
  /** Fallback portrait page width in CSS px when section width is absent (A4 = 210mm). */
  fallbackPageWidthPx?: number;
  /** Pixel tolerance before treating a section as overflowing its target height. */
  overflowTolerancePx?: number;
  /** Hard upper bound on pages produced per section to guarantee termination. */
  maxPagesPerSection?: number;
}

export interface PaginationResult {
  pageCount: number;
  originalSectionCount: number;
  splitSectionCount: number;
  pageWidthPx: number;
  pageHeightPx: number;
}

const A4_WIDTH_PX = (210 * 96) / 25.4; // ~793.70px
const A4_HEIGHT_PX = (297 * 96) / 25.4; // ~1122.52px
const DEFAULT_OVERFLOW_TOLERANCE_PX = 2.5;
const DEFAULT_MAX_PAGES_PER_SECTION = 400;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nextAnimationFrame(): Promise<void> {
  if (typeof requestAnimationFrame === "undefined") {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

/**
 * Wait for fonts and embedded images inside the rendered DOCX container to settle
 * so DOM height measurements reflect final layout geometry.
 */
export async function waitForDocxResources(
  container: HTMLElement,
  timeoutMs = 1500
): Promise<void> {
  const fontPromise =
    typeof document !== "undefined" && document.fonts?.ready
      ? Promise.race([
          document.fonts.ready.then(() => undefined),
          sleep(Math.min(600, timeoutMs)),
        ])
      : Promise.resolve();

  const images = Array.from(container.querySelectorAll("img"));
  const imagePromises = images.map((img) => {
    if (img.complete && img.naturalWidth > 0) {
      if (typeof img.decode === "function") {
        return img.decode().catch(() => undefined);
      }
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const done = () => {
        img.removeEventListener("load", done);
        img.removeEventListener("error", done);
        resolve();
      };
      img.addEventListener("load", done, { once: true });
      img.addEventListener("error", done, { once: true });
    });
  });

  await Promise.race([
    Promise.all([fontPromise, ...imagePromises]),
    sleep(timeoutMs),
  ]);

  // Allow one animation frame for layout styles, VML SVGs, and decoded images to flush.
  await nextAnimationFrame();
}

/**
 * Paginate all overflowing `<section class="docx">` elements inside `container`.
 */
export function paginateDocxContainer(
  container: HTMLElement,
  options: PaginationOptions = {}
): PaginationResult {
  const fallbackPageHeightPx = options.fallbackPageHeightPx ?? A4_HEIGHT_PX;
  const fallbackPageWidthPx = options.fallbackPageWidthPx ?? A4_WIDTH_PX;
  const overflowTolerancePx =
    options.overflowTolerancePx ?? DEFAULT_OVERFLOW_TOLERANCE_PX;
  const maxPagesPerSection =
    options.maxPagesPerSection ?? DEFAULT_MAX_PAGES_PER_SECTION;

  const wrapper =
    (container.querySelector(".docx-wrapper") as HTMLElement | null) ?? container;

  const rawSections = Array.from(
    wrapper.querySelectorAll<HTMLElement>(":scope > section.docx")
  );
  const sections =
    rawSections.length > 0
      ? rawSections
      : Array.from(wrapper.querySelectorAll<HTMLElement>(":scope > section"));

  if (sections.length === 0) {
    return {
      pageCount: 0,
      originalSectionCount: 0,
      splitSectionCount: 0,
      pageWidthPx: 0,
      pageHeightPx: 0,
    };
  }

  const scaleY = getCssScaleY(sections[0]);
  let splitSectionCount = 0;

  for (const section of sections) {
    const cs = getComputedStyle(section);
    const targetWidthPx =
      parsePx(cs.width) ??
      (section.offsetWidth > 100 ? section.offsetWidth : fallbackPageWidthPx);
    let targetHeightPx = parsePx(cs.minHeight);

    if (!targetHeightPx || targetHeightPx < 120) {
      // Infer orientation if width is wider than portrait A4.
      targetHeightPx =
        targetWidthPx > 920 ? fallbackPageWidthPx : fallbackPageHeightPx;
      section.style.minHeight = `${targetHeightPx}px`;
    }
    if (!parsePx(section.style.width) && !parsePx(cs.width)) {
      section.style.width = `${targetWidthPx}px`;
    }

    const actualHeightPx = Math.max(
      measureUnscaledHeight(section, scaleY),
      section.offsetHeight,
      section.scrollHeight
    );

    if (actualHeightPx <= targetHeightPx + overflowTolerancePx) {
      continue;
    }

    splitSectionCount++;
    paginateSingleSection(
      wrapper,
      section,
      targetHeightPx,
      scaleY,
      overflowTolerancePx,
      maxPagesPerSection
    );
  }

  const finalPages = Array.from(
    wrapper.querySelectorAll<HTMLElement>(":scope > section.docx")
  );
  const annotatedPages =
    finalPages.length > 0
      ? finalPages
      : Array.from(wrapper.querySelectorAll<HTMLElement>(":scope > section"));

  const totalPages = annotatedPages.length;
  for (let i = 0; i < totalPages; i++) {
    annotatedPages[i].setAttribute("data-onedoc-page", String(i + 1));
    annotatedPages[i].setAttribute("data-onedoc-total-pages", String(totalPages));
  }

  wrapper.setAttribute("data-onedoc-paginated", "true");

  const firstPage = annotatedPages[0];
  const pageWidthPx = firstPage
    ? Math.max(
        firstPage.offsetWidth,
        parsePx(getComputedStyle(firstPage).width) ?? 0
      )
    : fallbackPageWidthPx;
  const pageHeightPx = firstPage
    ? Math.max(
        parsePx(getComputedStyle(firstPage).minHeight) ?? 0,
        firstPage.offsetHeight
      )
    : fallbackPageHeightPx;

  return {
    pageCount: totalPages,
    originalSectionCount: sections.length,
    splitSectionCount,
    pageWidthPx,
    pageHeightPx,
  };
}
