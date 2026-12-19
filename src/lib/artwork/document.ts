import type { ParagraphArtwork } from "../../types/artwork";
import type { DocBlock } from "../../types/document";
import type { FileKind } from "../../types/workspace";
import { commandKeys, validateArtworkBudget } from "./validation";

/** Validate the whole document, including placements the user did not edit. */
export function assertParagraphArtwork(blocks: readonly DocBlock[]): void {
  const items: ParagraphArtwork[] = [];
  for (const block of blocks) {
    if (block.type !== "paragraph") {
      if ("artwork" in block) throw new Error("静态绘图只能用于正文段落");
      continue;
    }
    if (block.artwork === undefined) continue;
    if (block.artwork?.kind === "inline" &&
        block.runs.some(run => run.text !== "" || run.math !== undefined)) {
      throw new Error("行内静态绘图需要单独的空段落");
    }
    items.push(block.artwork);
  }
  validateArtworkBudget(items);
}

/** Store and import diagnostics. Keep throwing validation at serialization boundaries. */
export function artworkIssue(
  kind: FileKind | "welcome",
  blocks: readonly DocBlock[]
): string | undefined {
  if (kind !== "od" && blocks.some(block => "artwork" in block && block.artwork !== undefined)) {
    return "当前文件无法保留静态绘图和绕排框，请在 .od 文档中使用。";
  }
  try {
    assertParagraphArtwork(blocks);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return error.message;
  }
}

/**
 * Preserve the Rust wire order even after a source edit reorders JSON keys.
 * Call after assertParagraphArtwork so projections never hide invalid fields.
 */
export function artworkJson(item: ParagraphArtwork): string {
  if (item.kind === "wrap") {
    const shapes = item.shapes.map(({ xEmu, yEmu, widthEmu, heightEmu, zIndex }) =>
      ({ xEmu, yEmu, widthEmu, heightEmu, zIndex }));
    return JSON.stringify({ kind: item.kind, shapes });
  }
  const { width, height, unitsPerInch, commands } = item.display;
  return JSON.stringify({
    kind: item.kind, widthEmu: item.widthEmu, heightEmu: item.heightEmu,
    display: {
      width, height, unitsPerInch,
      commands: commands.map(command => {
        const fields: Record<string, unknown> = { op: command.op };
        for (const key of commandKeys[command.op]) fields[key] = Reflect.get(command, key);
        return fields;
      }),
    },
  });
}
