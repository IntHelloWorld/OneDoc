import {
  isAllBoldText,
  isTransparentCssColor,
  measureUnscaledHeight,
  stripDuplicateIds,
} from "./measure";

export interface TableParts {
  colgroup: HTMLElement | null;
  headerRows: HTMLTableRowElement[];
  hasExplicitThead: boolean;
  hadTbody: boolean;
  bodyGroups: HTMLTableRowElement[][];
  footerRows: HTMLTableRowElement[];
}

/**
 * Group consecutive table rows that are linked by `rowSpan > 1` cells so vertical
 * merges are kept intact when paginating tables across pages.
 * Handles `docx-preview`'s convention of marking merged continuation cells `display: none`.
 */
export function groupRowsByRowSpan(
  rows: HTMLTableRowElement[]
): HTMLTableRowElement[][] {
  const groups: HTMLTableRowElement[][] = [];
  let currentGroup: HTMLTableRowElement[] = [];
  const colSpans: number[] = [];

  for (const row of rows) {
    currentGroup.push(row);

    let colIdx = 0;
    for (const cell of Array.from(row.cells)) {
      if (cell.style.display === "none") continue;
      while ((colSpans[colIdx] ?? 0) > 0) {
        colIdx++;
      }
      const cSpan = Math.max(1, cell.colSpan || 1);
      const rSpan = Math.max(1, cell.rowSpan || 1);
      for (let c = 0; c < cSpan; c++) {
        colSpans[colIdx + c] = Math.max(colSpans[colIdx + c] ?? 0, rSpan);
      }
      colIdx += cSpan;
    }

    let maxRemaining = 0;
    for (let i = 0; i < colSpans.length; i++) {
      if (colSpans[i] > 0) {
        colSpans[i]--;
        if (colSpans[i] > maxRemaining) {
          maxRemaining = colSpans[i];
        }
      }
    }

    if (maxRemaining === 0) {
      groups.push(currentGroup);
      currentGroup = [];
    }
  }

  if (currentGroup.length > 0) {
    groups.push(currentGroup);
  }

  return groups;
}

function getRowVisualSignature(row: HTMLTableRowElement): {
  bg: string;
  allBold: boolean;
  allTh: boolean;
  borderBottomWidth: number;
  visibleCellCount: number;
} {
  const visibleCells = Array.from(row.cells).filter(
    (c) => c.style.display !== "none"
  );
  const rowBg = getComputedStyle(row).backgroundColor;
  let cellBg = isTransparentCssColor(rowBg) ? "" : rowBg;
  let allBold = true;
  let hasTextCell = false;
  let allTh = visibleCells.length > 0;
  let maxBottomBorder = 0;

  for (const cell of visibleCells) {
    if (cell.tagName !== "TH") allTh = false;
    const ccs = getComputedStyle(cell);
    if (!cellBg && !isTransparentCssColor(ccs.backgroundColor)) {
      cellBg = ccs.backgroundColor;
    }
    const bw = parseFloat(ccs.borderBottomWidth) || 0;
    if (bw > maxBottomBorder) maxBottomBorder = bw;

    if ((cell.textContent?.trim().length ?? 0) > 0) {
      hasTextCell = true;
      if (!isAllBoldText(cell)) {
        allBold = false;
      }
    }
  }

  return {
    bg: cellBg,
    allBold: hasTextCell && allBold,
    allTh,
    borderBottomWidth: maxBottomBorder,
    visibleCellCount: visibleCells.length,
  };
}

function detectImplicitHeaderRow(
  rows: HTMLTableRowElement[],
  availableContentHeight: number,
  scaleY: number
): boolean {
  if (rows.length < 2) return false;
  const firstRow = rows[0];
  const secondRow = rows[1];

  // Never repeat a header row that consumes more than 35% of the page height.
  const firstH = measureUnscaledHeight(firstRow, scaleY);
  if (firstH <= 0 || firstH > availableContentHeight * 0.35) {
    return false;
  }

  // Do not treat a vertically merged rowSpan cell as a repeatable single-row header.
  for (const cell of Array.from(firstRow.cells)) {
    if ((cell.rowSpan || 1) > 1) return false;
  }

  const sig0 = getRowVisualSignature(firstRow);
  const sig1 = getRowVisualSignature(secondRow);

  if (sig0.visibleCellCount === 0) return false;
  if (sig0.allTh) return true;

  // Distinct shaded header row (e.g., modern/zebra/grid tables).
  if (
    sig0.bg &&
    sig0.bg !== sig1.bg &&
    sig0.bg !== "rgb(255, 255, 255)"
  ) {
    return true;
  }

  // Bold header row over regular body row (covers academic three-line tables too).
  if (sig0.allBold && !sig1.allBold) {
    return true;
  }

  // Three-line table heuristic: thicker bottom rule under row 0 than row 1.
  if (sig0.borderBottomWidth > 0 && sig0.borderBottomWidth > sig1.borderBottomWidth + 0.3) {
    return true;
  }

  return false;
}

export function extractTableParts(
  table: HTMLTableElement,
  availableContentHeight: number,
  scaleY: number
): TableParts {
  const colgroup = table.querySelector(":scope > colgroup") as HTMLElement | null;
  const thead = table.querySelector(":scope > thead") as HTMLTableSectionElement | null;
  const tfoot = table.querySelector(":scope > tfoot") as HTMLTableSectionElement | null;
  const tbodies = Array.from(
    table.querySelectorAll(":scope > tbody")
  ) as HTMLTableSectionElement[];

  const directRows = Array.from(
    table.querySelectorAll(":scope > tr")
  ) as HTMLTableRowElement[];

  const allBodySourceRows: HTMLTableRowElement[] = [];
  for (const child of Array.from(table.children)) {
    if (child.tagName === "TBODY") {
      allBodySourceRows.push(
        ...(Array.from(child.children).filter(
          (el) => el.tagName === "TR"
        ) as HTMLTableRowElement[])
      );
    } else if (child.tagName === "TR") {
      allBodySourceRows.push(child as HTMLTableRowElement);
    }
  }
  // Fallback if rows weren't captured above.
  if (allBodySourceRows.length === 0 && directRows.length > 0) {
    allBodySourceRows.push(...directRows);
  }

  let headerRows: HTMLTableRowElement[] = [];
  let hasExplicitThead = false;
  let bodyRows: HTMLTableRowElement[] = allBodySourceRows;

  if (thead && thead.rows.length > 0) {
    const candidateHeaders = Array.from(thead.rows);
    const totalHeaderH = candidateHeaders.reduce(
      (sum, r) => sum + measureUnscaledHeight(r, scaleY),
      0
    );
    if (totalHeaderH <= availableContentHeight * 0.4) {
      headerRows = candidateHeaders;
      hasExplicitThead = true;
    } else {
      bodyRows = [...candidateHeaders, ...allBodySourceRows];
    }
  } else if (
    detectImplicitHeaderRow(allBodySourceRows, availableContentHeight, scaleY)
  ) {
    headerRows = [allBodySourceRows[0]];
    bodyRows = allBodySourceRows.slice(1);
  }

  const footerRows = tfoot ? Array.from(tfoot.rows) : [];
  const bodyGroups = groupRowsByRowSpan(bodyRows);

  return {
    colgroup,
    headerRows,
    hasExplicitThead,
    hadTbody: tbodies.length > 0,
    bodyGroups,
    footerRows,
  };
}

export function buildTableFragment(
  templateTable: HTMLTableElement,
  parts: TableParts,
  groupsToInclude: HTMLTableRowElement[][],
  isContinuation: boolean,
  isLastFragment: boolean
): HTMLTableElement {
  const frag = templateTable.cloneNode(false) as HTMLTableElement;
  if (isContinuation) {
    frag.removeAttribute("id");
    frag.setAttribute("data-docx-continued", "true");
  }

  if (parts.colgroup) {
    const cg = parts.colgroup.cloneNode(true) as HTMLElement;
    stripDuplicateIds(cg);
    frag.appendChild(cg);
  }

  if (parts.headerRows.length > 0) {
    const headerContainer = parts.hasExplicitThead
      ? document.createElement("thead")
      : parts.hadTbody
      ? document.createElement("tbody")
      : null;

    for (const hRow of parts.headerRows) {
      const node = isContinuation
        ? (hRow.cloneNode(true) as HTMLTableRowElement)
        : hRow;
      if (isContinuation) {
        stripDuplicateIds(node);
      }
      if (headerContainer) {
        headerContainer.appendChild(node);
      } else {
        frag.appendChild(node);
      }
    }

    if (headerContainer) {
      frag.appendChild(headerContainer);
    }
  }

  const bodyContainer = parts.hadTbody ? document.createElement("tbody") : null;
  for (const group of groupsToInclude) {
    for (const row of group) {
      if (bodyContainer) {
        bodyContainer.appendChild(row);
      } else {
        frag.appendChild(row);
      }
    }
  }
  if (bodyContainer) {
    frag.appendChild(bodyContainer);
  }

  if (isLastFragment && parts.footerRows.length > 0) {
    const tfoot = document.createElement("tfoot");
    for (const fRow of parts.footerRows) {
      tfoot.appendChild(fRow);
    }
    frag.appendChild(tfoot);
  }

  return frag;
}
