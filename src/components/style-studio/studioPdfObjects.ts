import { OPS, type PDFPageProxy } from "pdfjs-dist";
import type { PageRect, PrintedPage } from "../../types/studioPageMap";

// Word emits individually positioned runs and TJ arrays. TextContent groups
// them, sometimes inserting spaces. Use its font metrics only. Follow the
// same graphics and text advances as the PDF.js canvas renderer.
type Matrix = readonly number[];
const identity = [1, 0, 0, 1, 0, 0];

function matrix(values: ArrayLike<number>) {
  const a = Array.from(values);
  if (a.length !== 6 || !a.every(Number.isFinite)) throw new Error("无效的 PDF 坐标变换");
  return a;
}

function compose([a,b,c,d,e,f]: Matrix, [g,h,i,j,k,l]: Matrix): Matrix {
  return [a*g+c*h, b*g+d*h, a*i+c*j, b*i+d*j, a*k+c*l+e, b*k+d*l+f];
}

function bounds([a,b,c,d,e,f]: Matrix, x0: number, y0: number, x1: number, y1: number) {
  if ((a !== 0 || d !== 0) && (b !== 0 || c !== 0)) return; // skew or arbitrary rotation
  const left = a*x0+c*y0+e;
  const top = b*x0+d*y0+f;
  const right = a*x1+c*y1+e;
  const bottom = b*x1+d*y1+f;
  if (![left,top,right,bottom].every(Number.isFinite) || left === right || bottom === top) return;
  return {
    x: Math.min(left, right), y: Math.min(top, bottom),
    width: Math.abs(left-right), height: Math.abs(top-bottom),
  };
}

function clipped(rect: PageRect, clip: PageRect): PageRect | undefined {
  const x = Math.max(rect.x, clip.x);
  const y = Math.max(rect.y, clip.y);
  const width = Math.min(rect.x+rect.width,clip.x+clip.width)-x;
  const height = Math.min(rect.y+rect.height,clip.y+clip.height)-y;
  if (width > 0 && height > 0) return { x, y, width, height };
}

interface Glyph {
  width: number;
  unicode: string;
  isSpace: boolean;
  isRotated: boolean;
}
interface TextFont {
  factor: number;
  ascent: number;
  descent: number;
}
interface Graphics {
  ctm: Matrix;
  tm: Matrix;
  clip?: PageRect;
  x: number;
  y: number;
  lineX: number;
  size: number;
  scale: number;
  spacing: number;
  wordSpacing: number;
  leading: number;
  rise: number;
  mode: number;
  alpha: number;
  font?: TextFont;
}

function paintText(output: PrintedPage, state: Graphics, glyphs: (number | Glyph)[]) {
  const { font, size, scale, clip, mode, alpha } = state;
  if (!font || !clip || size <= 0 || scale <= 0) return;
  const m = compose(state.ctm, state.tm);
  const y = state.y + state.rise;
  for (const glyph of glyphs) {
    if (typeof glyph === "number") {
      state.x -= glyph * size * scale / 1000;
      continue;
    }
    const width = glyph.width * font.factor * size * scale;
    const start = state.x;
    state.x += width + scale * (state.spacing + (glyph.isSpace ? state.wordSpacing : 0));
    const text = glyph.unicode;
    if (mode === 3 || mode > 3 || !alpha || glyph.isRotated || width <= 0 || !text?.trim()) continue;
    const rect = bounds(m, start, y + font.descent * size, start + width, y + font.ascent * size);
    if (!rect) continue;
    const visible = clipped(rect, clip);
    if (!visible || visible.width < rect.width * 0.8 || visible.height < rect.height * 0.5) continue;
    output.glyphs.push({ ...visible, text });
    if (output.glyphs.length > 50000) throw new Error("单页文字超出定位上限");
  }
}

/** Only called for pages with a Word range capture in the same export. */
export async function readPrintedPage(page: PDFPageProxy): Promise<PrintedPage> {
  const viewport = page.getViewport({ scale: 1 });
  const { width, height } = viewport;
  const [ops, content] = await Promise.all([
    page.getOperatorList(), page.getTextContent({ disableNormalization: true }),
  ]);
  const output: PrintedPage = { width, height, glyphs: [], objects: [] };
  let g: Graphics = {
    ctm: matrix(viewport.transform), tm: identity,
    clip: { x: 0, y: 0, width, height },
    x: 0, y: 0, lineX: 0, size: 0, scale: 1, spacing: 0, wordSpacing: 0,
    leading: 0, rise: 0, mode: 0, alpha: 1,
  };
  const stack: Graphics[] = [];
  const drawn = new Set<string>();
  const object = (box: PageRect | undefined, kind: "image" | "path") => {
    if (!box || !g.clip || !g.alpha) return;
    const visible = clipped(box, g.clip);
    if (!visible || visible.width < 3 || visible.height < 3) return;
    const key = [kind,visible.x,visible.y,visible.width,visible.height].join("/");
    // A stroked and filled rectangle is one native Word drawing.
    if (kind === "path" && drawn.has(key)) return;
    drawn.add(key);
    output.objects.push({ ...visible, kind });
    if (output.objects.length > 10000) throw new Error("单页图形超出定位上限");
  };
  let clipping = false;
  for (let i=0; i<ops.fnArray.length; i++) {
    const args = ops.argsArray[i];
    const op = ops.fnArray[i];
    switch (op) {
      case OPS.save:
        stack.push({ ...g });
        break;
      case OPS.restore: {
        const saved = stack.pop();
        if (!saved) throw new Error("PDF 图形状态不完整");
        g = saved;
        break;
      }
      case OPS.transform: g.ctm = compose(g.ctm, matrix(args)); break;
      case OPS.beginText: g.tm = identity; g.x = g.y = g.lineX = 0; break;
      case OPS.setTextMatrix: g.tm = matrix(args[0]); g.x = g.y = g.lineX = 0; break;
      case OPS.setLeading: g.leading = -args[0]; break;
      case OPS.setLeadingMoveText:
      case OPS.moveText:
        if (op === OPS.setLeadingMoveText) g.leading = args[1];
        g.x = g.lineX += args[0];
        g.y += args[1];
        break;
      case OPS.nextLine: g.x = g.lineX; g.y += g.leading; break;
      case OPS.setHScale: g.scale = args[0] / 100; break;
      case OPS.setCharSpacing: g.spacing = args[0]; break;
      case OPS.setWordSpacing: g.wordSpacing = args[0]; break;
      case OPS.setTextRise: g.rise = args[0]; break;
      case OPS.setTextRenderingMode: g.mode = args[0]; break;
      case OPS.setGState:
        for (const [key, value] of args[0]) {
          if (key === "ca") g.alpha = value;
          if (key === "Font") g.font = undefined;
        }
        break;
      case OPS.setFont: {
        const [name, size] = args;
        const font = page.commonObjs.get(name);
        const style = content.styles[name];
        const factor = font.fontMatrix?.[0];
        g.size = size;
        g.font = style && !style.vertical && !font.isType3Font && !font.isInvalidPDFjsFont
          && Number.isFinite(factor) && factor > 0 && style.ascent > style.descent
          ? { factor, ascent: style.ascent, descent: style.descent } : undefined;
        break;
      }
      case OPS.showText: paintText(output, g, args[0]); break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
        object(bounds(g.ctm, 0, 0, 1, 1), "image");
        break;
      case OPS.clip:
      case OPS.eoClip: clipping = true; break;
      case OPS.constructPath: {
        const [paint, , ext] = args;
        const rect = ext && bounds(g.ctm, ext[0], ext[1], ext[2], ext[3]);
        if (paint !== OPS.endPath) object(rect, "path");
        if (clipping) {
          g.clip = g.clip && rect && clipped(rect, g.clip);
          clipping = false;
        }
        break;
      }
      case OPS.paintFormXObjectBegin:
      case OPS.beginGroup:
        throw new Error("此页包含尚未支持的 PDF 图形组合，仅可查看");
    }
  }
  return output;
}
