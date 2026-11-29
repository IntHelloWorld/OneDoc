// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  collapseMargins,
  groupRowsByRowSpan,
  paginateDocxContainer,
  waitForDocxResources,
} from "../index";

function setElementGeometry(
  el: HTMLElement,
  width: number,
  height: number
): void {
  Object.defineProperty(el, "offsetWidth", { configurable: true, value: width });
  Object.defineProperty(el, "offsetHeight", { configurable: true, value: height });
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: height });
  el.getBoundingClientRect = () =>
    ({
      width,
      height,
      top: 0,
      left: 0,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

describe("paginator: collapseMargins", () => {
  it("collapses positive margins by taking max", () => {
    expect(collapseMargins(12, 20)).toBe(20);
    expect(collapseMargins(18, 6)).toBe(18);
  });

  it("collapses negative margins by taking min", () => {
    expect(collapseMargins(-10, -4)).toBe(-10);
    expect(collapseMargins(-3, -15)).toBe(-15);
  });

  it("sums opposite-sign margins", () => {
    expect(collapseMargins(12, -5)).toBe(7);
    expect(collapseMargins(-8, 14)).toBe(6);
  });
});

function getTableRows(tbody: HTMLElement): HTMLTableRowElement[] {
  const rows = Array.from(tbody.querySelectorAll("tr")) as HTMLTableRowElement[];
  for (const row of rows) {
    if (!row.cells) {
      Object.defineProperty(row, "cells", {
        configurable: true,
        get: () => Array.from(row.querySelectorAll("td, th")),
      });
    }
    for (const cell of Array.from(row.querySelectorAll("td, th")) as HTMLTableCellElement[]) {
      if (cell.rowSpan === undefined) {
        const rs = Number(cell.getAttribute("rowspan") ?? "1") || 1;
        Object.defineProperty(cell, "rowSpan", { configurable: true, value: rs });
      }
      if (cell.colSpan === undefined) {
        const cs = Number(cell.getAttribute("colspan") ?? "1") || 1;
        Object.defineProperty(cell, "colSpan", { configurable: true, value: cs });
      }
    }
  }
  return rows;
}

describe("paginator: groupRowsByRowSpan", () => {
  it("keeps simple rows as single-row groups", () => {
    const table = document.createElement("table");
    const tbody = document.createElement("tbody");
    tbody.innerHTML =
      "<tr><td>A1</td><td>B1</td></tr><tr><td>A2</td><td>B2</td></tr>";
    table.appendChild(tbody);

    const groups = groupRowsByRowSpan(getTableRows(tbody));
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveLength(1);
    expect(groups[1]).toHaveLength(1);
  });

  it("groups vertically merged rowSpan rows including docx-preview display:none continuation cells", () => {
    const table = document.createElement("table");
    const tbody = document.createElement("tbody");
    tbody.innerHTML = `
      <tr><td rowspan="2">Merged</td><td>Row 1</td></tr>
      <tr><td style="display: none"></td><td>Row 2</td></tr>
      <tr><td>Standalone</td><td>Row 3</td></tr>
    `;
    table.appendChild(tbody);

    const groups = groupRowsByRowSpan(getTableRows(tbody));
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveLength(2);
    expect(groups[1]).toHaveLength(1);
  });

  it("chains overlapping staggered rowSpans into one indivisible group", () => {
    const table = document.createElement("table");
    const tbody = document.createElement("tbody");
    tbody.innerHTML = `
      <tr><td rowspan="2">A</td><td>B1</td></tr>
      <tr><td style="display: none"></td><td rowspan="2">B2-3</td></tr>
      <tr><td>A3</td><td style="display: none"></td></tr>
      <tr><td>A4</td><td>B4</td></tr>
    `;
    table.appendChild(tbody);

    const groups = groupRowsByRowSpan(getTableRows(tbody));
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveLength(3);
    expect(groups[1]).toHaveLength(1);
  });
});

describe("paginator: paginateDocxContainer & waitForDocxResources", () => {
  it("returns zeroed result when container has no section elements", () => {
    const host = document.createElement("div");
    const res = paginateDocxContainer(host);
    expect(res).toEqual({
      pageCount: 0,
      originalSectionCount: 0,
      splitSectionCount: 0,
      pageWidthPx: 0,
      pageHeightPx: 0,
    });
  });

  it("keeps a non-overflowing section as 1 annotated page", () => {
    const host = document.createElement("div");
    const wrapper = document.createElement("div");
    wrapper.className = "docx-wrapper";
    const section = document.createElement("section");
    section.className = "docx";
    section.style.width = "794px";
    section.style.minHeight = "1122px";
    section.style.padding = "40px";
    setElementGeometry(section, 794, 600);

    const article = document.createElement("article");
    const p = document.createElement("p");
    p.textContent = "Short page paragraph.";
    setElementGeometry(p, 714, 24);
    article.appendChild(p);
    section.appendChild(article);
    wrapper.appendChild(section);
    host.appendChild(wrapper);
    document.body.appendChild(host);

    const res = paginateDocxContainer(host);
    expect(res.pageCount).toBe(1);
    expect(res.originalSectionCount).toBe(1);
    expect(res.splitSectionCount).toBe(0);
    expect(section.getAttribute("data-onedoc-page")).toBe("1");
    expect(section.getAttribute("data-onedoc-total-pages")).toBe("1");
    expect(wrapper.getAttribute("data-onedoc-paginated")).toBe("true");

    host.remove();
  });

  it("splits an overflowing section into discrete pages preserving header and footer", () => {
    const host = document.createElement("div");
    const wrapper = document.createElement("div");
    wrapper.className = "docx-wrapper";
    const section = document.createElement("section");
    section.className = "docx";
    section.style.width = "600px";
    section.style.minHeight = "300px";
    section.style.paddingTop = "20px";
    section.style.paddingBottom = "20px";
    setElementGeometry(section, 600, 620);

    const header = document.createElement("header");
    header.textContent = "OneDoc Header";
    setElementGeometry(header, 560, 20);

    const article = document.createElement("article");
    for (let i = 1; i <= 5; i++) {
      const p = document.createElement("p");
      p.textContent = `Paragraph ${i} body content for pagination check`;
      setElementGeometry(p, 560, 100);
      article.appendChild(p);
    }

    const footer = document.createElement("footer");
    footer.textContent = "OneDoc Footer";
    setElementGeometry(footer, 560, 20);

    section.append(header, article, footer);
    wrapper.appendChild(section);
    host.appendChild(wrapper);
    document.body.appendChild(host);

    const res = paginateDocxContainer(host, {
      fallbackPageHeightPx: 300,
      fallbackPageWidthPx: 600,
    });

    expect(res.originalSectionCount).toBe(1);
    expect(res.splitSectionCount).toBe(1);
    expect(res.pageCount).toBeGreaterThanOrEqual(2);

    const pages = Array.from(wrapper.querySelectorAll<HTMLElement>(":scope > section.docx"));
    expect(pages).toHaveLength(res.pageCount);
    pages.forEach((page, idx) => {
      expect(page.getAttribute("data-onedoc-page")).toBe(String(idx + 1));
      expect(page.getAttribute("data-onedoc-total-pages")).toBe(String(res.pageCount));
      expect(page.querySelector("header")?.textContent).toBe("OneDoc Header");
      expect(page.querySelector("footer")?.textContent).toBe("OneDoc Footer");
    });

    const allParagraphs = wrapper.querySelectorAll("section.docx article p");
    expect(allParagraphs).toHaveLength(5);

    host.remove();
  });

  it("waitForDocxResources resolves cleanly on empty container", async () => {
    const host = document.createElement("div");
    await expect(waitForDocxResources(host, 50)).resolves.toBeUndefined();
  });
});
