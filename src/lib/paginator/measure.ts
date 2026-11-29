export interface BlockMetrics {
  height: number;
  marginTop: number;
  marginBottom: number;
  isFloating: boolean;
  isEmptyNoise: boolean;
}

/**
 * CSS vertical margin collapsing between two adjacent sibling block elements.
 */
export function collapseMargins(prevBottom: number, nextTop: number): number {
  if (prevBottom >= 0 && nextTop >= 0) {
    return Math.max(prevBottom, nextTop);
  }
  if (prevBottom < 0 && nextTop < 0) {
    return Math.min(prevBottom, nextTop);
  }
  return prevBottom + nextTop;
}

export function parsePx(value: string | null | undefined): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "auto" || trimmed === "none") return null;
  const num = parseFloat(trimmed);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function getCssScaleY(el: HTMLElement): number {
  const offsetH = el.offsetHeight;
  if (offsetH > 0) {
    const rectH = el.getBoundingClientRect().height;
    if (rectH > 0) {
      const ratio = rectH / offsetH;
      if (Number.isFinite(ratio) && ratio > 0.05 && ratio < 20) {
        return ratio;
      }
    }
  }
  const offsetW = el.offsetWidth;
  if (offsetW > 0) {
    const rectW = el.getBoundingClientRect().width;
    if (rectW > 0) {
      const ratio = rectW / offsetW;
      if (Number.isFinite(ratio) && ratio > 0.05 && ratio < 20) {
        return ratio;
      }
    }
  }
  return 1;
}

export function measureUnscaledHeight(el: HTMLElement, scaleY: number): number {
  const rectH = el.getBoundingClientRect().height / scaleY;
  if (Number.isFinite(rectH) && rectH > 0) {
    return rectH;
  }
  return el.offsetHeight;
}

export function measureFlexChildConsumption(
  el: HTMLElement | null,
  scaleY: number
): number {
  if (!el) return 0;
  const cs = getComputedStyle(el);
  if (
    cs.display === "none" ||
    cs.position === "absolute" ||
    cs.position === "fixed"
  ) {
    return 0;
  }
  const height = measureUnscaledHeight(el, scaleY);
  const marginTop = parseFloat(cs.marginTop) || 0;
  const marginBottom = parseFloat(cs.marginBottom) || 0;
  return height + marginTop + marginBottom;
}

export function measureBlock(el: HTMLElement, scaleY: number): BlockMetrics {
  const cs = getComputedStyle(el);
  const isFloating = cs.position === "absolute" || cs.position === "fixed";
  const height = isFloating ? 0 : measureUnscaledHeight(el, scaleY);
  const marginTop = isFloating ? 0 : parseFloat(cs.marginTop) || 0;
  const marginBottom = isFloating ? 0 : parseFloat(cs.marginBottom) || 0;
  const isEmptyNoise =
    !isFloating &&
    height < 0.5 &&
    marginTop === 0 &&
    marginBottom === 0 &&
    (el.textContent?.trim().length ?? 0) === 0 &&
    !el.querySelector("img, svg, table, hr, iframe, canvas");

  return { height, marginTop, marginBottom, isFloating, isEmptyNoise };
}

export function stripDuplicateIds(root: Element): void {
  if (root.hasAttribute("id")) {
    root.removeAttribute("id");
  }
  const withIds = root.querySelectorAll("[id]");
  for (const el of Array.from(withIds)) {
    el.removeAttribute("id");
  }
}

export function estimateBodyFontSize(section: HTMLElement): number {
  const sizes: number[] = [];
  const paragraphs = section.querySelectorAll("article p");
  const limit = Math.min(paragraphs.length, 40);
  for (let i = 0; i < limit; i++) {
    const p = paragraphs[i] as HTMLElement;
    const text = p.textContent?.trim() ?? "";
    if (text.length < 15) continue;
    const size = parseFloat(getComputedStyle(p).fontSize);
    if (Number.isFinite(size) && size > 6 && size < 48) {
      sizes.push(size);
    }
  }
  if (sizes.length === 0) return 14;
  sizes.sort((a, b) => a - b);
  return sizes[Math.floor(sizes.length / 2)];
}

export function parseFontWeight(weight: string): number {
  if (weight === "bold" || weight === "bolder") return 700;
  if (weight === "normal" || weight === "lighter") return 400;
  const n = parseInt(weight, 10);
  return Number.isFinite(n) ? n : 400;
}

export function getEffectiveFontSize(el: HTMLElement): number {
  const spans = el.querySelectorAll("span");
  for (const span of Array.from(spans)) {
    if ((span.textContent?.trim().length ?? 0) > 0) {
      const sz = parseFloat(getComputedStyle(span).fontSize);
      if (Number.isFinite(sz) && sz > 0) return sz;
    }
  }
  return parseFloat(getComputedStyle(el).fontSize) || 14;
}

export function isAllBoldText(el: HTMLElement): boolean {
  const spans = Array.from(el.querySelectorAll("span")).filter(
    (s) => (s.textContent?.trim().length ?? 0) > 0
  );
  if (spans.length === 0) {
    const fw = parseFontWeight(getComputedStyle(el).fontWeight);
    return fw >= 600;
  }
  return spans.every((s) => parseFontWeight(getComputedStyle(s).fontWeight) >= 600);
}

export function isHeadingOrKeepWithNext(
  el: HTMLElement,
  nextEl: HTMLElement | null,
  bodyFontSize: number
): boolean {
  const tag = el.tagName;
  if (/^H[1-6]$/.test(tag)) return true;

  const cs = getComputedStyle(el);
  if (cs.breakAfter === "avoid" || cs.pageBreakAfter === "avoid") {
    return true;
  }

  const className = typeof el.className === "string" ? el.className : "";
  if (/(?:heading|title|subtitle|caption)/i.test(className)) {
    return true;
  }

  if (tag !== "P" && tag !== "DIV") return false;

  const text = el.textContent?.trim() ?? "";
  if (!text || text.length > 90) return false;
  if (el.querySelector("table, img, svg, iframe")) return false;

  // Keep table/figure captions attached to an immediately following table/image.
  if (
    nextEl &&
    (nextEl.tagName === "TABLE" || nextEl.querySelector("img, svg")) &&
    /^(?:表|图|Table|Figure|Fig\.?)\s*[\d一二三四五六七八九十]/i.test(text)
  ) {
    return true;
  }

  const rectH = el.offsetHeight;
  if (rectH > 76) return false;

  // Inspect inline runs if paragraph spans carry explicit styling (standard in docx-preview).
  const fontSize = getEffectiveFontSize(el);
  if (fontSize >= bodyFontSize * 1.12) {
    return true;
  }

  // Short bold paragraph followed by another block (common Word heading or subheading).
  if (text.length <= 60 && isAllBoldText(el) && nextEl !== null) {
    // Avoid treating a list bullet item as a heading unless it has larger font.
    if (cs.display !== "list-item") {
      return true;
    }
  }

  return false;
}

export function isTransparentCssColor(color: string | null | undefined): boolean {
  if (!color) return true;
  const c = color.trim().toLowerCase();
  return (
    c === "transparent" ||
    c === "rgba(0, 0, 0, 0)" ||
    c === "rgba(0,0,0,0)"
  );
}

export function constrainOversizedMedia(
  block: HTMLElement,
  availableContentHeight: number,
  scaleY: number
): void {
  const maxMediaHeight = Math.max(120, Math.floor(availableContentHeight - 16));
  const mediaNodes = block.querySelectorAll<HTMLElement>("img, svg, canvas");
  for (const media of Array.from(mediaNodes)) {
    const h = measureUnscaledHeight(media, scaleY);
    if (h > maxMediaHeight) {
      media.style.maxHeight = `${maxMediaHeight}px`;
      media.style.maxWidth = "100%";
      if (media.tagName === "IMG") {
        media.style.width = "auto";
        media.style.height = "auto";
        media.style.objectFit = "contain";
      }
    }
  }
}

export function isSplittablePlainDiv(
  el: HTMLElement,
  availableContentHeight: number,
  metrics: BlockMetrics
): boolean {
  if (el.tagName !== "DIV") return false;
  if (metrics.height <= availableContentHeight) return false;
  if (el.children.length < 2) return false;

  const cs = getComputedStyle(el);
  if (cs.display !== "block" && cs.display !== "flex") return false;
  if (cs.display === "flex" && cs.flexDirection !== "column") return false;
  if (cs.position === "absolute" || cs.position === "fixed") return false;
  if (!isTransparentCssColor(cs.backgroundColor)) return false;

  const hasBorder =
    (parseFloat(cs.borderTopWidth) || 0) > 0 ||
    (parseFloat(cs.borderBottomWidth) || 0) > 0 ||
    (parseFloat(cs.borderLeftWidth) || 0) > 0 ||
    (parseFloat(cs.borderRightWidth) || 0) > 0;
  if (hasBorder) return false;

  return true;
}

export function pageHasMeaningfulContent(page: HTMLElement): boolean {
  const articles = Array.from(page.querySelectorAll(":scope > article"));
  for (const article of articles) {
    if ((article.textContent?.trim().length ?? 0) > 0) return true;
    if (article.querySelector("img, svg, table, hr, iframe, canvas")) return true;
    for (const child of Array.from(article.children)) {
      if ((child as HTMLElement).offsetHeight > 0) return true;
    }
  }
  return false;
}

export function isMultiColumnArticle(article: HTMLElement): number {
  const cs = getComputedStyle(article);
  const count = parseInt(cs.columnCount, 10);
  return Number.isFinite(count) && count > 1 ? count : 1;
}
