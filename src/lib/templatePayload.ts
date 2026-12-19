import type { DocBlock, TextRun } from "../types/document";
import type {
  DotxTemplateEntry,
  StyleProfile,
  TemplateFieldDef,
  TemplateFieldModification,
  TemplateFieldSchemaDiff,
  TemplateSkeleton,
  TemplateSnippet,
} from "../types/style";
import { assertNever } from "./assertNever";
import { normalizeBlocksAgainstProfile } from "./odxml/normalizer";
import { documentLayoutIssue } from "./style/paragraphLayouts";
import { resolveTableGrid, TableGridError } from "./tableGrid";

export const SUPPORTED_SKELETON_VERSION = 1;
export const MAX_TEMPLATE_SNIPPETS = 64;
export const MAX_TEMPLATE_SNIPPET_BYTES = 256 * 1024;
export const IMAGE_BLOCK_TEMPLATE_ERR =
  "模板初始内容与常用内容暂不支持包含图片区块";
export const HEADING_ONLY_SKELETON_ERR =
  "模板初始大纲仅支持标题区块（DocBlock::Heading）";

let freshIdSeq = 0;

function nextFreshBlockId(prefix: string): string {
  freshIdSeq = (freshIdSeq + 1) % 1_000_000;
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix}_${Date.now().toString(36)}_${freshIdSeq}_${rand}`;
}

/**
 * Validates that every `DocBlock` in a template initial outline skeleton is strictly
 * `DocBlock::Heading` (`U2`). Exhaustively matches all 13 `DocBlock` variants.
 */
export function validateSkeletonHeadingBlocks(
  blocks: readonly DocBlock[],
  contextLabel = "新建时的初始内容"
): string | null {
  for (const block of blocks) {
    switch (block.type) {
      case "heading":
        break;
      case "image":
        return `${IMAGE_BLOCK_TEMPLATE_ERR}（${contextLabel}）`;
      case "title":
      case "subtitle":
      case "paragraph":
      case "list":
      case "quote":
      case "code_block":
      case "table":
      case "toc":
      case "section_break":
      case "divider":
      case "page_break":
        return `${HEADING_ONLY_SKELETON_ERR}（${contextLabel}）`;
      default:
        return assertNever(block, "validateSkeletonHeadingBlocks");
    }
  }
  return null;
}

/**
 * Extracts a heading-only outline skeleton (`U2`) from document blocks with fresh IDs.
 */
export function extractHeadingOnlySkeleton(
  blocks: readonly DocBlock[],
  seedPrefix = "skel"
): DocBlock[] {
  const headings = blocks.filter((b) => b.type === "heading");
  return cloneBlocksWithFreshIds(headings, seedPrefix);
}

/**
 * Validates that every `DocBlock` in a template skeleton or snippet is pure text, table,
 * or structural markup (no images). Exhaustively matches all 13 `DocBlock` variants.
 */
export function validateBlocksForTemplatePayload(
  blocks: readonly DocBlock[],
  contextLabel = "模板内容",
  profile?: StyleProfile
): string | null {
  for (const block of blocks) {
    switch (block.type) {
      case "title":
      case "subtitle":
      case "heading":
      case "list":
      case "quote":
      case "code_block":
      case "toc":
      case "section_break":
      case "divider":
      case "page_break":
        break;
      case "paragraph":
        if (block.artwork !== undefined) {
          return `模板初始内容与常用内容不支持静态绘图和绕排框（${contextLabel}）`;
        }
        break;
      case "table":
        try {
          resolveTableGrid(block);
        } catch (error) {
          if (!(error instanceof TableGridError)) throw error;
          return `${error.message}（${contextLabel}）`;
        }
        break;
      case "image":
        return `${IMAGE_BLOCK_TEMPLATE_ERR}（${contextLabel}）`;
      default:
        return assertNever(block, "validateBlocksForTemplatePayload");
    }
  }
  const layoutIssue = profile && documentLayoutIssue(blocks, profile);
  return layoutIssue ? `${contextLabel}：${layoutIssue}` : null;
}

export function validateTemplateSnippets(
  snippets: readonly TemplateSnippet[] | undefined, profile: StyleProfile | undefined
): string | null {
  for (const snippet of snippets ?? []) {
    const issue = validateBlocksForTemplatePayload(snippet.blocks, `常用内容「${snippet.title}」`, profile);
    if (issue) return issue;
  }
  return null;
}

/** Validate replacements and the references of any omitted content retained during a save. */
export function templateContentIssue(
  profile: StyleProfile | undefined,
  changes: {
    skeleton?: Pick<TemplateSkeleton, "blocks">;
    clearSkeleton?: boolean;
    snippets?: TemplateSnippet[];
    clearSnippets?: boolean;
  },
  existing?: DotxTemplateEntry
): string | null {
  if (changes.skeleton) {
    const issue = validateSkeletonHeadingBlocks(changes.skeleton.blocks);
    if (issue) return issue;
  }
  const skeleton = changes.skeleton ?? (changes.clearSkeleton ? undefined : existing?.skeleton);
  const snippets = changes.snippets ?? (changes.clearSnippets ? undefined : existing?.snippets);
  const issue = profile ? documentLayoutIssue(skeleton?.blocks ?? [], profile) : null;
  return issue ?? validateTemplateSnippets(snippets, profile);
}

function cloneRuns(runs: TextRun[]) {
  return runs.map(run => run.typography
    ? { ...run, typography: { ...run.typography } }
    : { ...run });
}

function cloneBlockWithId(block: DocBlock, id: string): DocBlock {
  switch (block.type) {
    case "title":
      return { ...block, id };
    case "subtitle":
      return { ...block, id };
    case "heading":
      return {
        ...block,
        id,
        ...(block.runs && { runs: cloneRuns(block.runs) }),
      };
    case "paragraph":
      return {
        ...block,
        id,
        runs: cloneRuns(block.runs),
        ...(block.artwork && { artwork: structuredClone(block.artwork) }),
      };
    case "list":
      return {
        ...block,
        id,
        items: block.items.map(cloneRuns),
      };
    case "quote":
      return { ...block, id };
    case "code_block":
      return { ...block, id };
    case "table":
      return {
        ...block,
        id,
        headers: [...block.headers],
        rows: block.rows.map((row) => [...row]),
        ...(block.grid && {
          grid: {
            ...block.grid,
            ...(block.grid.rows && { rows: block.grid.rows.map((row) => ({ ...row })) }),
            ...(block.grid.cells && { cells: block.grid.cells.map((cell) => ({ ...cell })) }),
          },
        }),
        ...(block.colWidths ? { colWidths: [...block.colWidths] } : {}),
        ...(block.colAligns ? { colAligns: [...block.colAligns] } : {}),
        ...(block.headerRuns && { headerRuns: block.headerRuns.map(cloneRuns) }),
        ...(block.rowRuns && { rowRuns: block.rowRuns.map(row => row.map(cloneRuns)) }),
      };
    case "image":
      return { ...block, id };
    case "toc":
      return { ...block, id };
    case "section_break":
      return { ...block, id };
    case "divider":
      return { ...block, id };
    case "page_break":
      return { ...block, id };
    default:
      return assertNever(block, "cloneBlockWithId");
  }
}

export function cloneBlocksWithFreshIds(
  blocks: readonly DocBlock[],
  seedPrefix = "tplblk"
): DocBlock[] {
  return blocks.map((b) => cloneBlockWithId(b, nextFreshBlockId(seedPrefix)));
}

/** The editable body is shared by Studio and new documents. The native shell owns fixed content. */
export function buildTemplateInitialBlocks(opts: {
  title: string;
  profile: StyleProfile;
  fullTemplate: boolean;
  skeletonBlocks: readonly DocBlock[];
  purpose: "create" | "preview";
}): DocBlock[] {
  const preview = opts.purpose === "preview";
  const blocks: DocBlock[] = [];
  if (opts.skeletonBlocks.length > 0) {
    // A preview must keep its identity across re-renders. Each saved document gets fresh IDs.
    opts.skeletonBlocks.forEach((block, index) => {
      const id = preview ? `studio-skeleton-${index}` : nextFreshBlockId("skel");
      blocks.push(cloneBlockWithId(block, id));
    });
  } else {
    if (!opts.fullTemplate) {
      blocks.push({ type: "title", id: "ttl1", text: opts.title });
    }
    blocks.push({
      type: "paragraph",
      id: preview ? "studio-compact-body-slot" : "p1",
      runs: [{ text: "" }],
    });
  }
  return normalizeBlocksAgainstProfile(blocks, opts.profile, { migrateLegacyNum: true }).blocks;
}

/**
 * Extracts a privacy-safe structure-only skeleton from document blocks.
 * By default strips prose, tables, code blocks, quotes, and images, preserving only
 * structural outline blocks (title, subtitle, headings, TOC, section/page breaks, dividers).
 */
export function extractStructureOnlySkeleton(
  blocks: readonly DocBlock[],
  opts?: { includeProseAndTables?: boolean; seedPrefix?: string }
): DocBlock[] {
  const includeProseAndTables = opts?.includeProseAndTables ?? false;
  const seedPrefix = opts?.seedPrefix ?? "skel";
  const kept: DocBlock[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "title":
      case "subtitle":
      case "heading":
      case "toc":
      case "section_break":
      case "divider":
      case "page_break":
        kept.push(block);
        break;
      case "paragraph":
        if (includeProseAndTables && block.artwork === undefined) kept.push(block);
        break;
      case "list":
      case "quote":
      case "code_block":
      case "table":
        if (includeProseAndTables) {
          kept.push(block);
        }
        break;
      case "image":
        // Always omit images from template initial/snippet payloads
        break;
      default:
        return assertNever(block, "extractStructureOnlySkeleton");
    }
  }
  return cloneBlocksWithFreshIds(kept, seedPrefix);
}

function areStringArraysEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  return left.every((val, i) => val === right[i]);
}

function areFieldDefsEqual(a: TemplateFieldDef, b: TemplateFieldDef): boolean {
  return (
    a.key === b.key &&
    a.label === b.label &&
    a.sourceKind === b.sourceKind &&
    a.required === b.required &&
    a.hasFallbackCoverage === b.hasFallbackCoverage &&
    areStringArraysEqual(a.locations, b.locations)
  );
}

export function computeFieldSchemaDiff(
  beforeFields?: readonly TemplateFieldDef[],
  afterFields?: readonly TemplateFieldDef[],
  currentDocFields?: Record<string, string>
): TemplateFieldSchemaDiff {
  const beforeList = beforeFields ?? [];
  const afterList = afterFields ?? [];
  const beforeMap = new Map<string, TemplateFieldDef>(
    beforeList.map((f) => [f.key, f])
  );
  const afterMap = new Map<string, TemplateFieldDef>(
    afterList.map((f) => [f.key, f])
  );

  const added: TemplateFieldDef[] = [];
  const modified: TemplateFieldModification[] = [];
  const removed: TemplateFieldDef[] = [];
  const affectedKeys = new Set<string>();

  for (const afterDef of afterList) {
    const prev = beforeMap.get(afterDef.key);
    if (!prev) {
      added.push(afterDef);
    } else if (!areFieldDefsEqual(prev, afterDef)) {
      modified.push({ key: afterDef.key, before: prev, after: afterDef });
      affectedKeys.add(afterDef.key);
    }
  }

  for (const prev of beforeList) {
    if (!afterMap.has(prev.key)) {
      removed.push(prev);
      affectedKeys.add(prev.key);
    }
  }

  const affectedFilledKeys = Object.entries(currentDocFields ?? {})
    .filter(([k, v]) => affectedKeys.has(k) && v.trim().length > 0)
    .map(([k]) => k)
    .sort();

  return {
    added,
    removed,
    modified,
    affectedFilledKeys,
  };
}

export function areSkeletonsEqual(
  a?: TemplateSkeleton | null,
  b?: TemplateSkeleton | null
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function areSnippetsEqual(
  a?: readonly TemplateSnippet[] | null,
  b?: readonly TemplateSnippet[] | null
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return JSON.stringify(left) === JSON.stringify(right);
}
