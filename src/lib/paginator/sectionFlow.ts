import {
  collapseMargins,
  constrainOversizedMedia,
  estimateBodyFontSize,
  isHeadingOrKeepWithNext,
  isMultiColumnArticle,
  isSplittablePlainDiv,
  measureBlock,
  measureFlexChildConsumption,
  measureUnscaledHeight,
  pageHasMeaningfulContent,
  stripDuplicateIds,
  type BlockMetrics,
} from "./measure";
import { buildTableFragment, extractTableParts } from "./tableSplitter";

interface PageContext {
  page: HTMLElement;
  article: HTMLElement;
  footer: HTMLElement | null;
  usedHeight: number;
  prevMarginBottom: number;
  itemCount: number;
}

export function paginateSingleSection(
  wrapper: HTMLElement,
  section: HTMLElement,
  targetHeightPx: number,
  scaleY: number,
  overflowTolerancePx: number,
  maxPagesPerSection: number
): void {
  const cs = getComputedStyle(section);
  const padTop = parseFloat(cs.paddingTop) || 0;
  const padBottom = parseFloat(cs.paddingBottom) || 0;
  const borderTop = parseFloat(cs.borderTopWidth) || 0;
  const borderBottom = parseFloat(cs.borderBottomWidth) || 0;

  let headerEl: HTMLElement | null = null;
  let footerEl: HTMLElement | null = null;
  const articles: HTMLElement[] = [];
  const trailingNotes: HTMLElement[] = [];

  for (const child of Array.from(section.children) as HTMLElement[]) {
    if (child.tagName === "HEADER" && !headerEl) {
      headerEl = child;
    } else if (child.tagName === "FOOTER" && !footerEl) {
      footerEl = child;
    } else if (child.tagName === "ARTICLE") {
      articles.push(child);
    } else {
      trailingNotes.push(child);
    }
  }

  if (articles.length === 0) {
    return;
  }

  const headerConsume = measureFlexChildConsumption(headerEl, scaleY);
  const footerConsume = measureFlexChildConsumption(footerEl, scaleY);
  const availableContentHeight = Math.max(
    120,
    targetHeightPx -
      padTop -
      padBottom -
      borderTop -
      borderBottom -
      headerConsume -
      footerConsume
  );

  const bodyFontSize = estimateBodyFontSize(section);

  // Pre-measure every article's direct children in a single read pass before mutating DOM.
  const metricsMap = new Map<HTMLElement, BlockMetrics>();
  const articleQueues: {
    template: HTMLElement;
    columnCount: number;
    children: HTMLElement[];
  }[] = [];

  for (const art of articles) {
    const colCount = isMultiColumnArticle(art);
    const children = Array.from(art.children) as HTMLElement[];
    for (const child of children) {
      metricsMap.set(child, measureBlock(child, scaleY));
    }
    articleQueues.push({ template: art, columnCount: colCount, children });
  }

  const pages: PageContext[] = [];
  const movedHeadings = new WeakSet<HTMLElement>();

  const createPage = (articleTemplate: HTMLElement): PageContext => {
    const isFirst = pages.length === 0;
    const page = section.cloneNode(false) as HTMLElement;
    if (!isFirst) {
      page.removeAttribute("id");
    }
    page.style.minHeight = `${targetHeightPx}px`;

    if (headerEl) {
      const hNode = isFirst
        ? headerEl
        : (headerEl.cloneNode(true) as HTMLElement);
      if (!isFirst) stripDuplicateIds(hNode);
      page.appendChild(hNode);
    }

    const article = articleTemplate.cloneNode(false) as HTMLElement;
    article.removeAttribute("id");
    page.appendChild(article);

    let footerNode: HTMLElement | null = null;
    if (footerEl) {
      footerNode = isFirst
        ? footerEl
        : (footerEl.cloneNode(true) as HTMLElement);
      if (!isFirst) stripDuplicateIds(footerNode);
      page.appendChild(footerNode);
    }

    wrapper.insertBefore(page, section);

    const ctx: PageContext = {
      page,
      article,
      footer: footerNode,
      usedHeight: 0,
      prevMarginBottom: 0,
      itemCount: 0,
    };
    pages.push(ctx);
    return ctx;
  };

  let currentPage: PageContext = createPage(articleQueues[0].template);

  const projectHeightAfterAdding = (
    ctx: PageContext,
    m: BlockMetrics
  ): number => {
    if (m.isFloating) return ctx.usedHeight + ctx.prevMarginBottom;
    if (ctx.itemCount === 0) {
      return m.marginTop + m.height + m.marginBottom;
    }
    return (
      ctx.usedHeight +
      collapseMargins(ctx.prevMarginBottom, m.marginTop) +
      m.height +
      m.marginBottom
    );
  };

  const commitBlockToCurrentPage = (
    el: HTMLElement,
    m: BlockMetrics
  ): void => {
    currentPage.article.appendChild(el);
    if (m.isFloating) return;
    if (currentPage.itemCount === 0) {
      currentPage.usedHeight = m.marginTop + m.height;
    } else {
      currentPage.usedHeight +=
        collapseMargins(currentPage.prevMarginBottom, m.marginTop) + m.height;
    }
    currentPage.prevMarginBottom = m.marginBottom;
    currentPage.itemCount++;
  };

  const recomputeCurrentPageMetrics = (): void => {
    let used = 0;
    let prevMb = 0;
    let count = 0;
    for (const child of Array.from(currentPage.article.children) as HTMLElement[]) {
      const m = metricsMap.get(child) ?? measureBlock(child, scaleY);
      if (m.isFloating) continue;
      if (count === 0) {
        used = m.marginTop + m.height;
      } else {
        used += collapseMargins(prevMb, m.marginTop) + m.height;
      }
      prevMb = m.marginBottom;
      count++;
    }
    currentPage.usedHeight = used;
    currentPage.prevMarginBottom = prevMb;
    currentPage.itemCount = count;
  };

  const isCurrentPageOverflowing = (): boolean => {
    const actualH = Math.max(
      measureUnscaledHeight(currentPage.page, scaleY),
      currentPage.page.offsetHeight
    );
    return actualH > targetHeightPx + overflowTolerancePx;
  };

  const remainingHeightOnCurrentPage = (): number => {
    const consumed =
      currentPage.itemCount === 0
        ? 0
        : currentPage.usedHeight + currentPage.prevMarginBottom;
    return Math.max(0, availableContentHeight - consumed);
  };

  const pullTrailingHeadingsToQueue = (
    nextEl: HTMLElement | null,
    queue: HTMLElement[]
  ): number => {
    let pulled = 0;
    const pulledElements: HTMLElement[] = [];

    while (pulled < 2 && currentPage.article.children.length > 1) {
      const last = currentPage.article.lastElementChild as HTMLElement | null;
      if (!last || movedHeadings.has(last)) break;

      const lookahead = pulledElements.length > 0 ? pulledElements[0] : nextEl;
      if (!isHeadingOrKeepWithNext(last, lookahead, bodyFontSize)) {
        break;
      }

      currentPage.article.removeChild(last);
      movedHeadings.add(last);
      pulledElements.unshift(last);
      pulled++;
    }

    if (pulledElements.length > 0) {
      recomputeCurrentPageMetrics();
      for (let i = pulledElements.length - 1; i >= 0; i--) {
        queue.unshift(pulledElements[i]);
      }
    }
    return pulledElements.length;
  };

  const settleCurrentPageOverflow = (queue: HTMLElement[]): number => {
    let popped = 0;
    while (
      popped < 8 &&
      currentPage.article.children.length > 1 &&
      isCurrentPageOverflowing()
    ) {
      const last = currentPage.article.lastElementChild as HTMLElement | null;
      if (!last) break;
      currentPage.article.removeChild(last);
      queue.unshift(last);
      recomputeCurrentPageMetrics();
      popped++;
    }
    return popped;
  };

  const paginateTable = (
    table: HTMLTableElement,
    tableMetrics: BlockMetrics,
    articleTemplate: HTMLElement,
    queue: HTMLElement[]
  ): void => {
    const parts = extractTableParts(table, availableContentHeight, scaleY);
    if (parts.bodyGroups.length === 0) {
      // Degenerate or header-only table: place atomically.
      if (currentPage.itemCount > 0) {
        pullTrailingHeadingsToQueue(table, queue);
        settleCurrentPageOverflow(queue);
        if (pages.length < maxPagesPerSection) {
          currentPage = createPage(articleTemplate);
        }
      }
      commitBlockToCurrentPage(table, tableMetrics);
      return;
    }

    const headerHeight = parts.headerRows.reduce(
      (sum, r) => sum + measureUnscaledHeight(r, scaleY),
      0
    );
    const footerHeight = parts.footerRows.reduce(
      (sum, r) => sum + measureUnscaledHeight(r, scaleY),
      0
    );
    const groupHeights = parts.bodyGroups.map((group) =>
      group.reduce((sum, r) => sum + measureUnscaledHeight(r, scaleY), 0)
    );

    const borderOverhead = 4;

    // Check if header + first row-group can start on the current non-empty page.
    if (currentPage.itemCount > 0) {
      const firstChunkNeeded =
        collapseMargins(currentPage.prevMarginBottom, tableMetrics.marginTop) +
        headerHeight +
        groupHeights[0] +
        borderOverhead;
      const availableHere =
        availableContentHeight - currentPage.usedHeight;
      if (firstChunkNeeded > availableHere + overflowTolerancePx) {
        const pulledHeadings = pullTrailingHeadingsToQueue(table, queue);
        const settledOverflow = settleCurrentPageOverflow(queue);
        const totalPrepended = pulledHeadings + settledOverflow;
        if (totalPrepended > 0) {
          // Preserve exact document order: pulled caption/heading stays directly before table.
          queue.splice(totalPrepended, 0, table);
          if (pages.length < maxPagesPerSection) {
            currentPage = createPage(articleTemplate);
          }
          return;
        }
        if (pages.length < maxPagesPerSection) {
          currentPage = createPage(articleTemplate);
        }
      }
    }

    let groupIdx = 0;
    let fragmentIndex = 0;

    while (
      groupIdx < parts.bodyGroups.length &&
      pages.length <= maxPagesPerSection
    ) {
      const hadPriorPageContent = currentPage.itemCount > 0;
      const isContinuation = fragmentIndex > 0;
      const startBudget =
        !hadPriorPageContent
          ? availableContentHeight - tableMetrics.marginTop - borderOverhead
          : availableContentHeight -
            currentPage.usedHeight -
            collapseMargins(
              currentPage.prevMarginBottom,
              isContinuation ? 0 : tableMetrics.marginTop
            ) -
            borderOverhead;

      let usedInFrag = headerHeight;
      const chosenIndices: number[] = [];

      while (groupIdx < parts.bodyGroups.length) {
        const gH = groupHeights[groupIdx];
        const isLast = groupIdx === parts.bodyGroups.length - 1;
        const extraFoot = isLast ? footerHeight : 0;

        if (
          usedInFrag + gH + extraFoot <= startBudget + overflowTolerancePx ||
          (chosenIndices.length === 0 && !hadPriorPageContent)
        ) {
          chosenIndices.push(groupIdx);
          usedInFrag += gH;
          groupIdx++;
        } else {
          break;
        }
      }

      if (chosenIndices.length === 0) {
        // Current page had prior content and couldn't fit even 1 row-group: open fresh page.
        if (pages.length >= maxPagesPerSection) {
          chosenIndices.push(groupIdx++);
        } else {
          settleCurrentPageOverflow(queue);
          currentPage = createPage(articleTemplate);
          continue;
        }
      }

      const isLastFragment = groupIdx >= parts.bodyGroups.length;
      const chosenGroups = chosenIndices.map((i) => parts.bodyGroups[i]);
      const frag = buildTableFragment(
        table,
        parts,
        chosenGroups,
        isContinuation,
        isLastFragment
      );
      if (isContinuation) {
        frag.style.marginTop = "0px";
      }

      currentPage.article.appendChild(frag);

      // Live verification: if this fragment still overflowed the page and has >1 row-group,
      // pop trailing row-groups back to the next page until it fits cleanly.
      while (chosenIndices.length > 1 && isCurrentPageOverflowing()) {
        const poppedIdx = chosenIndices.pop()!;
        groupIdx = poppedIdx;
        const poppedGroup = parts.bodyGroups[poppedIdx];
        for (const r of poppedGroup) {
          r.parentElement?.removeChild(r);
        }
        const existingTfoot = frag.querySelector(":scope > tfoot");
        if (existingTfoot) {
          existingTfoot.remove();
        }
      }

      // If this page had prior content and even 1 row-group overflowed it, move the fragment to a fresh page.
      if (
        chosenIndices.length === 1 &&
        hadPriorPageContent &&
        isCurrentPageOverflowing() &&
        pages.length < maxPagesPerSection
      ) {
        groupIdx = chosenIndices[0];
        frag.remove();
        recomputeCurrentPageMetrics();
        currentPage = createPage(articleTemplate);
        continue;
      }

      // If this was the sole element on a fresh page and still overflows because of giant media in a cell, constrain media.
      if (chosenIndices.length === 1 && !hadPriorPageContent && isCurrentPageOverflowing()) {
        constrainOversizedMedia(frag, availableContentHeight, scaleY);
      }

      const fragMetrics = measureBlock(frag, scaleY);
      metricsMap.set(frag, fragMetrics);
      recomputeCurrentPageMetrics();

      fragmentIndex++;

      if (groupIdx < parts.bodyGroups.length) {
        if (pages.length < maxPagesPerSection) {
          currentPage = createPage(articleTemplate);
        } else {
          break;
        }
      }
    }
  };

  const paginateList = (
    listEl: HTMLUListElement | HTMLOListElement,
    listMetrics: BlockMetrics,
    articleTemplate: HTMLElement,
    queue: HTMLElement[]
  ): void => {
    const items = Array.from(listEl.children).filter(
      (c) => c.tagName === "LI"
    ) as HTMLLIElement[];
    if (items.length < 2) {
      if (currentPage.itemCount > 0) {
        pullTrailingHeadingsToQueue(listEl, queue);
        settleCurrentPageOverflow(queue);
        if (pages.length < maxPagesPerSection) {
          currentPage = createPage(articleTemplate);
        }
      }
      commitBlockToCurrentPage(listEl, listMetrics);
      return;
    }

    const itemMetrics = items.map((li) => measureBlock(li, scaleY));
    const isOrdered = listEl.tagName === "OL";
    let nextOlNumber = isOrdered
      ? (listEl as HTMLOListElement).start || 1
      : 1;

    // Check if at least the first item fits on the current non-empty page.
    if (currentPage.itemCount > 0) {
      const firstItemH =
        collapseMargins(currentPage.prevMarginBottom, listMetrics.marginTop) +
        itemMetrics[0].marginTop +
        itemMetrics[0].height +
        itemMetrics[0].marginBottom;
      if (firstItemH > availableContentHeight - currentPage.usedHeight + overflowTolerancePx) {
        const pulledHeadings = pullTrailingHeadingsToQueue(listEl, queue);
        const settledOverflow = settleCurrentPageOverflow(queue);
        const totalPrepended = pulledHeadings + settledOverflow;
        if (totalPrepended > 0) {
          queue.splice(totalPrepended, 0, listEl);
          if (pages.length < maxPagesPerSection) {
            currentPage = createPage(articleTemplate);
          }
          return;
        }
        if (pages.length < maxPagesPerSection) {
          currentPage = createPage(articleTemplate);
        }
      }
    }

    let idx = 0;
    let fragmentIndex = 0;

    while (idx < items.length && pages.length <= maxPagesPerSection) {
      const hadPriorPageContent = currentPage.itemCount > 0;
      const isContinuation = fragmentIndex > 0;
      const startBudget =
        !hadPriorPageContent
          ? availableContentHeight - (isContinuation ? 0 : listMetrics.marginTop)
          : availableContentHeight -
            currentPage.usedHeight -
            collapseMargins(
              currentPage.prevMarginBottom,
              isContinuation ? 0 : listMetrics.marginTop
            );

      const chosenIndices: number[] = [];
      let fragUsed = 0;
      let fragPrevMb = 0;

      while (idx < items.length) {
        const m = itemMetrics[idx];
        const nextTotal =
          chosenIndices.length === 0
            ? m.marginTop + m.height + m.marginBottom
            : fragUsed + collapseMargins(fragPrevMb, m.marginTop) + m.height + m.marginBottom;

        if (
          nextTotal <= startBudget + overflowTolerancePx ||
          (chosenIndices.length === 0 && !hadPriorPageContent)
        ) {
          if (chosenIndices.length === 0) {
            fragUsed = m.marginTop + m.height;
          } else {
            fragUsed += collapseMargins(fragPrevMb, m.marginTop) + m.height;
          }
          fragPrevMb = m.marginBottom;
          chosenIndices.push(idx);
          idx++;
        } else {
          break;
        }
      }

      if (chosenIndices.length === 0) {
        if (pages.length >= maxPagesPerSection) {
          chosenIndices.push(idx++);
        } else {
          settleCurrentPageOverflow(queue);
          currentPage = createPage(articleTemplate);
          continue;
        }
      }

      const frag = listEl.cloneNode(false) as HTMLUListElement | HTMLOListElement;
      if (isContinuation) {
        frag.removeAttribute("id");
        frag.setAttribute("data-docx-continued", "true");
        frag.style.marginTop = "0px";
      }
      if (isOrdered) {
        (frag as HTMLOListElement).start = nextOlNumber;
      }

      const startNumberForFrag = nextOlNumber;
      for (const itemIdx of chosenIndices) {
        const li = items[itemIdx];
        if (isOrdered && li.hasAttribute("value")) {
          const explicitVal = parseInt(li.getAttribute("value") || "", 10);
          if (Number.isFinite(explicitVal)) {
            nextOlNumber = explicitVal + 1;
          } else {
            nextOlNumber++;
          }
        } else {
          nextOlNumber++;
        }
        frag.appendChild(li);
      }

      currentPage.article.appendChild(frag);

      // Live overflow verification for this list fragment.
      while (chosenIndices.length > 1 && isCurrentPageOverflowing()) {
        const poppedIdx = chosenIndices.pop()!;
        idx = poppedIdx;
        const poppedLi = items[poppedIdx];
        poppedLi.parentElement?.removeChild(poppedLi);
      }

      // If prior content on the page caused even 1 <li> to overflow, move this fragment to a fresh page.
      if (
        chosenIndices.length === 1 &&
        hadPriorPageContent &&
        isCurrentPageOverflowing() &&
        pages.length < maxPagesPerSection
      ) {
        idx = chosenIndices[0];
        nextOlNumber = startNumberForFrag;
        frag.remove();
        recomputeCurrentPageMetrics();
        currentPage = createPage(articleTemplate);
        continue;
      }

      // Recompute exact nextOlNumber after any live pop-back.
      if (isOrdered) {
        nextOlNumber = startNumberForFrag;
        for (const itemIdx of chosenIndices) {
          const li = items[itemIdx];
          if (li.hasAttribute("value")) {
            const explicitVal = parseInt(li.getAttribute("value") || "", 10);
            nextOlNumber = Number.isFinite(explicitVal)
              ? explicitVal + 1
              : nextOlNumber + 1;
          } else {
            nextOlNumber++;
          }
        }
      }

      if (chosenIndices.length === 1 && !hadPriorPageContent && isCurrentPageOverflowing()) {
        constrainOversizedMedia(frag, availableContentHeight, scaleY);
      }

      const fragMetrics = measureBlock(frag, scaleY);
      metricsMap.set(frag, fragMetrics);
      recomputeCurrentPageMetrics();
      fragmentIndex++;

      if (idx < items.length) {
        if (pages.length < maxPagesPerSection) {
          currentPage = createPage(articleTemplate);
        } else {
          break;
        }
      }
    }
  };

  // Paginate each <article> inside the original section.
  for (let artIdx = 0; artIdx < articleQueues.length; artIdx++) {
    const { template: articleTemplate, columnCount, children } =
      articleQueues[artIdx];

    if (artIdx > 0) {
      // Subsequent <article> in the same original section (continuous section break).
      const remaining = remainingHeightOnCurrentPage();
      if (remaining > 60 && currentPage.itemCount > 0) {
        const nextArticle = articleTemplate.cloneNode(false) as HTMLElement;
        nextArticle.removeAttribute("id");
        if (currentPage.footer) {
          currentPage.page.insertBefore(nextArticle, currentPage.footer);
        } else {
          currentPage.page.appendChild(nextArticle);
        }
        currentPage.article = nextArticle;
      } else if (currentPage.itemCount > 0 && pages.length < maxPagesPerSection) {
        currentPage = createPage(articleTemplate);
      }
    }

    // For multi-column articles, scale effective vertical flow budget by column count.
    const effectiveArticleBudget =
      columnCount > 1
        ? availableContentHeight * columnCount
        : availableContentHeight;

    const queue = [...children];

    while (queue.length > 0 && pages.length <= maxPagesPerSection) {
      const el = queue.shift()!;
      const m = metricsMap.get(el) ?? measureBlock(el, scaleY);

      if (m.isFloating) {
        commitBlockToCurrentPage(el, m);
        continue;
      }

      // Skip zero-height empty noise nodes at the very top of a fresh page.
      if (m.isEmptyNoise && currentPage.itemCount === 0 && queue.length === 0) {
        continue;
      }

      const projected = projectHeightAfterAdding(currentPage, m);
      if (projected <= effectiveArticleBudget + overflowTolerancePx) {
        commitBlockToCurrentPage(el, m);
        continue;
      }

      // Element does not fit cleanly on currentPage.
      if (el.tagName === "TABLE" && columnCount === 1) {
        paginateTable(el as HTMLTableElement, m, articleTemplate, queue);
        continue;
      }

      if (
        (el.tagName === "UL" || el.tagName === "OL") &&
        columnCount === 1
      ) {
        paginateList(
          el as HTMLUListElement | HTMLOListElement,
          m,
          articleTemplate,
          queue
        );
        continue;
      }

      if (isSplittablePlainDiv(el, availableContentHeight, m) && columnCount === 1) {
        const subChildren = Array.from(el.children) as HTMLElement[];
        for (const sub of subChildren) {
          if (!metricsMap.has(sub)) {
            metricsMap.set(sub, measureBlock(sub, scaleY));
          }
        }
        queue.unshift(...subChildren);
        continue;
      }

      if (currentPage.itemCount > 0) {
        // Move trailing orphan heading(s) along with this block to the next page.
        const pulledHeadings = pullTrailingHeadingsToQueue(el, queue);
        const settledOverflow = settleCurrentPageOverflow(queue);
        const totalPrepended = pulledHeadings + settledOverflow;

        // Place `el` right after any pulled headings/settled blocks at the start of the queue.
        queue.splice(totalPrepended, 0, el);

        if (pages.length < maxPagesPerSection) {
          currentPage = createPage(articleTemplate);
          continue;
        }
      }

      // Current page is empty (or hit maxPagesPerSection): place oversized atomic block
      // unconditionally to guarantee forward progress and prevent infinite loops.
      constrainOversizedMedia(el, availableContentHeight, scaleY);
      commitBlockToCurrentPage(el, measureBlock(el, scaleY));
    }

    // Final live check on the last page populated by this article.
    if (columnCount === 1 && currentPage.article.children.length > 1) {
      const overflowTail: HTMLElement[] = [];
      settleCurrentPageOverflow(overflowTail);
      if (overflowTail.length > 0 && pages.length < maxPagesPerSection) {
        currentPage = createPage(articleTemplate);
        for (const tailEl of overflowTail) {
          commitBlockToCurrentPage(
            tailEl,
            metricsMap.get(tailEl) ?? measureBlock(tailEl, scaleY)
          );
        }
      }
    }
  }

  // Re-attach footnotes / endnotes (<ol> or note sections) cleanly on the last page.
  if (trailingNotes.length > 0) {
    for (const noteEl of trailingNotes) {
      if (currentPage.footer) {
        currentPage.page.insertBefore(noteEl, currentPage.footer);
      } else {
        currentPage.page.appendChild(noteEl);
      }
      if (
        isCurrentPageOverflowing() &&
        currentPage.itemCount > 0 &&
        pages.length < maxPagesPerSection
      ) {
        noteEl.remove();
        currentPage = createPage(articleQueues[articleQueues.length - 1].template);
        if (currentPage.footer) {
          currentPage.page.insertBefore(noteEl, currentPage.footer);
        } else {
          currentPage.page.appendChild(noteEl);
        }
      }
    }
  }

  // Prune any completely empty trailing page created by trailing whitespace/noise.
  while (pages.length > 1) {
    const lastCtx = pages[pages.length - 1];
    if (!pageHasMeaningfulContent(lastCtx.page) && trailingNotes.length === 0) {
      lastCtx.page.remove();
      pages.pop();
    } else {
      break;
    }
  }

  // Remove the drained original section now that all its paginated sheets are in place.
  section.remove();
}
