import type { DrawingCommand, DrawingDisplay, DrawingPoint, DrawingRect } from "../../types/artwork";
import { readLabelText } from "./labels";
import { validateDrawingDisplay } from "./validation";

function requireWmf(valid: boolean, detail: string): void {
  if (!valid) throw new Error("WMF 静态绘图" + detail);
}

/** Each record gets its own view, excluding its size and function words. */
class RecordView extends DataView<ArrayBufferLike> {
  u16(offset: number): number { return this.getUint16(offset, true); }
  i16(offset: number): number { return this.getInt16(offset, true); }
  u32(offset: number): number { return this.getUint32(offset, true); }

  exact(size: number): void {
    requireWmf(this.byteLength === size, "记录长度不匹配");
  }

  points(offset: number, count: number): DrawingPoint[] {
    requireWmf(count <= 4096 && offset + count * 4 <= this.byteLength, "顶点数量无效");
    const points: DrawingPoint[] = [];
    for (let i = 0; i < count; i++, offset += 4) {
      points.push([this.i16(offset), this.i16(offset + 2)]);
    }
    return points;
  }
}

function choice<T extends number>(value: number, ...values: T[]): T {
  for (const candidate of values) if (value === candidate) return candidate;
  throw new Error("WMF 静态绘图参数不受支持");
}

// Validate only the known private comment frames. None are drawing commands,
// and no comment data becomes part of the display, even on a successful read.
function checkComment(r: RecordView, first: boolean, width: number, height: number) {
  requireWmf(r.byteLength >= 10 && r.u16(0) === 15 && r.u32(4) === 0xffffffff,
    "含不支持的转义记录");
  const length = r.u16(2);
  const code = r.u16(8);
  r.exact(4 + length);
  if (first) {
    requireWmf(code === 4 && length === 30, "起始注释无效");
  } else if (code === 0 && length === 22) {
    const left = r.getInt32(10, true);
    const top = r.getInt32(14, true);
    const right = r.getInt32(18, true);
    const bottom = r.getInt32(22, true);
    requireWmf(-16 <= left && left < right && right <= width + 16 &&
      -16 <= top && top < bottom && bottom <= height + 16, "注释范围无效");
  } else {
    requireWmf(length === 6 && (code === 0 || code === 1), "注释不受支持");
  }
}

function readFont(r: RecordView): DrawingCommand {
  r.exact(50);
  requireWmf(r.u32(4) === 0 && r.u16(10) === 0 && r.getUint8(12) === 0, "字体变换不受支持");
  const name = new Uint8Array(r.buffer, r.byteOffset + 18, 32);
  const end = name.indexOf(0);
  requireWmf(end > 0, "字体名称未终止");
  // CP936 localized SimSun and two ASCII names. Ignore everything after NUL.
  const bytes = String.fromCharCode(...name.subarray(0, end));
  const face = bytes === "\xcb\xce\xcc\xe5" ? "simsun"
    : bytes === "Times New Roman" ? "times" : bytes === "System" ? "system" : undefined;
  if (!face) throw new Error("WMF 静态绘图字体不受支持");
  return {
    op: "font", face, height: r.i16(0), width: r.i16(2),
    weight: choice(r.u16(8), 400, 700),
    charset: choice(r.getUint8(13), 0, 134),
    outPrecision: choice(r.getUint8(14), 1, 4),
    clipPrecision: choice(r.getUint8(15), 0, 2, 64),
    quality: choice(r.getUint8(16), 0, 2),
    pitch: choice(r.getUint8(17), 2, 18, 34),
  };
}

function readPattern(r: RecordView): DrawingCommand {
  r.exact(84);
  // BS_DIBPATTERN, DIB_RGB_COLORS, BITMAPINFOHEADER, 8x8 monochrome BI_RGB.
  requireWmf(r.u16(0) === 5 && r.u16(2) === 0 && r.u32(4) === 40 &&
    r.u32(8) === 8 && r.u32(12) === 8 && r.u16(16) === 1 && r.u16(18) === 1 &&
    r.u32(20) === 0 && r.u32(24) === 32 && r.u32(28) === 0 && r.u32(32) === 0 &&
    r.u32(36) === 0 && r.u32(40) === 0, "图案格式不受支持");
  const whiteFirst = r.u32(44) === 0xffffff;
  requireWmf(whiteFirst ? r.u32(48) === 0 :
    r.u32(44) === 0 && r.u32(48) === 0xffffff, "图案调色板无效");
  const rows: number[] = [];
  for (let offset = 52; offset < 84; offset += 4) {
    requireWmf(r.u32(offset) <= 255, "图案行填充无效");
    rows.push(r.getUint8(offset));
  }
  return { op: "pattern", whiteFirst, rows };
}

function readLabel(r: RecordView): DrawingCommand {
  requireWmf(r.byteLength >= 16 && r.u16(6) === 4, "仅支持带裁剪的文字");
  const count = r.u16(4);
  requireWmf(count >= 1 && count <= 128, "文字长度无效");
  const dxStart = 16 + count + (count & 1);
  r.exact(dxStart + count * 2);
  const bytes = new Uint8Array(r.buffer, r.byteOffset + 16, count);
  const dx = new DataView(r.buffer, r.byteOffset + dxStart, count * 2);
  return {
    op: "label", x: r.i16(2), y: r.i16(0),
    rect: [r.i16(8), r.i16(10), r.i16(12), r.i16(14)],
    ...readLabelText(bytes, dx),
  };
}

function readCommand(fn: number, r: RecordView): DrawingCommand {
  switch (fn) {
    case 0x02fb:
      return readFont(r);
    case 0x02fa:
      r.exact(10);
      requireWmf(r.i16(4) === 0, "画笔参数无效");
      return { op: "pen", invisible: choice(r.u16(0), 0, 5) === 5, width: r.i16(2), color: r.u32(6) };
    case 0x02fc:
      r.exact(8);
      requireWmf(r.u16(6) === 0, "画刷参数无效");
      return { op: "brush", invisible: choice(r.u16(0), 0, 1) === 1, color: r.u32(2) };
    case 0x0142:
      return readPattern(r);
    case 0x012d:
    case 0x01f0:
      r.exact(2);
      return { op: fn === 0x012d ? "select" : "delete", slot: r.u16(0) };
    case 0x001e:
      r.exact(0);
      return { op: "save" };
    case 0x0127:
      r.exact(2);
      requireWmf(r.i16(0) === -1, "只支持逐层还原");
      return { op: "restore" };
    case 0x0102:
    case 0x0106:
    case 0x0107:
      r.exact(4);
      requireWmf(r.u16(2) === 0, "模式保留位无效");
      return fn === 0x0107
        ? { op: "stretchMode", value: choice(r.u16(0), 1, 4) }
        : { op: fn === 0x0102 ? "backgroundMode" : "fillMode", value: choice(r.u16(0), 1, 2) };
    case 0x0201:
    case 0x0209:
      r.exact(4);
      return { op: fn === 0x0201 ? "backgroundColor" : "textColor", color: r.u32(0) };
    case 0x0416:
    case 0x041b: {
      r.exact(8);
      const rect: DrawingRect = [r.i16(6), r.i16(4), r.i16(2), r.i16(0)];
      return { op: fn === 0x0416 ? "clip" : "rectangle", rect };
    }
    case 0x061d: {
      r.exact(12);
      requireWmf(r.u32(0) === 0x00f00021, "仅支持图案复制");
      const left = r.i16(10);
      const top = r.i16(8);
      return { op: "patternFill", rect: [left, top, left + r.i16(6), top + r.i16(4)] };
    }
    case 0x0324:
    case 0x0325: {
      requireWmf(r.byteLength >= 2, "缺少顶点数");
      const count = r.u16(0);
      r.exact(2 + count * 4);
      return { op: fn === 0x0324 ? "polygon" : "polyline", points: r.points(2, count) };
    }
    case 0x0538: {
      requireWmf(r.byteLength >= 2, "缺少多边形数量");
      const count = r.u16(0);
      let offset = (count + 1) * 2;
      requireWmf(count > 0 && count <= 16 && offset <= r.byteLength, "多边形数量无效");
      const paths: DrawingPoint[][] = [];
      for (let i = 0; i < count; i++) {
        const vertices = r.u16(2 + i * 2);
        paths.push(r.points(offset, vertices));
        offset += vertices * 4;
      }
      r.exact(offset);
      return { op: "polygons", paths };
    }
    case 0x0a32:
      return readLabel(r);
    default:
      throw new Error("WMF 静态绘图含不支持的绘图记录");
  }
}

/** Decode one explicitly selected placeable MS-WMF v3 display, never a package. */
export function readDrawingDisplay(bytes: Uint8Array): DrawingDisplay {
  requireWmf(bytes.byteLength >= 40 && bytes.byteLength <= 262_144 && bytes.byteLength % 2 === 0,
    "文件长度无效");
  const file = new RecordView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let checksum = 0;
  for (let i = 0; i < 22; i += 2) checksum ^= file.u16(i);
  requireWmf(file.u32(0) === 0x9ac6cdd7 && file.u16(4) === 0 && file.u32(6) === 0 &&
    file.u32(16) === 0 && checksum === 0, "可定位文件头无效");
  const width = file.i16(10);
  const height = file.i16(12);
  const unitsPerInch = file.u16(14);
  const slots = file.u16(32);
  const largest = file.u32(34);
  requireWmf([1, 2].includes(file.u16(22)) && file.u16(24) === 9 && file.u16(26) === 0x0300 &&
    file.u32(28) * 2 === file.byteLength - 22 && slots <= 32 && largest >= 5 &&
    largest * 2 <= file.byteLength - 40 && file.u16(38) === 0, "文件头无效");

  const commands: DrawingCommand[] = [];
  let setup = 0;
  let peak = 0;
  let comments = 0;
  let commentBytes = 0;
  let offset = 40;
  for (let index = 0; index < 1024; index++) {
    requireWmf(offset + 6 <= file.byteLength, "缺少完整记录或结束标记");
    const words = file.u32(offset);
    const fn = file.u16(offset + 4);
    requireWmf(words >= 3 && words <= largest && offset + words * 2 <= file.byteLength,
      "记录长度无效");
    const r = new RecordView(file.buffer, file.byteOffset + offset + 6, words * 2 - 6);
    offset += words * 2;
    peak = Math.max(peak, words);
    if (fn === 0x0626) {
      commentBytes += words * 2;
      requireWmf(++comments <= 64 && commentBytes <= 2048 && (index === 0 || setup === 2),
        "注释位置或数量无效");
      checkComment(r, index === 0, width, height);
    } else if (setup < 2) {
      r.exact(4);
      requireWmf(setup === 0 ? fn === 0x020b && r.u32(0) === 0 :
        fn === 0x020c && r.i16(0) === height && r.i16(2) === width, "窗口与画布不一致");
      setup++;
    } else if (fn === 0) {
      r.exact(0);
      requireWmf(offset === file.byteLength && peak === largest, "末尾或最大记录长度不匹配");
      const display = { width, height, unitsPerInch, commands };
      requireWmf(validateDrawingDisplay(display).slots === slots, "对象数不匹配");
      return display;
    } else {
      commands.push(readCommand(fn, r));
    }
  }
  throw new Error("WMF 静态绘图记录数量超限");
}
