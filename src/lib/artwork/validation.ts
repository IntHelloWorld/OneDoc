import type {
  DrawingCommand, DrawingDisplay, DrawingPoint, DrawingRect, ParagraphArtwork,
} from "../../types/artwork";
import { assertNever } from "../assertNever";
import { validateLabelText } from "./labels";

const MAX_EMU = 20_116_800;
const MAX_AREA = 64 * 1024 * 1024;
const MAX_JSON = 262_144;

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error("静态绘图" + reason);
}

function fields(value: object, ...names: string[]): void {
  check(
    value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key)),
    "缺少必填字段或含有未知字段"
  );
}

function integer(value: number, low: number, high: number): void {
  check(Number.isInteger(value) && value >= low && value <= high, "数值越界或不是整数");
}

function color(value: number): void {
  if (value !== 0x02000000) integer(value, 0, 0xffffff);
}

function array(value: unknown[], min: number, max: number): void {
  check(Array.isArray(value) && value.length >= min && value.length <= max, "数组长度无效");
}

function validRect(rect: DrawingRect, display: DrawingDisplay, margin: number): void {
  array(rect, 4, 4);
  const [left, top, right, bottom] = rect;
  integer(left, -margin, display.width + margin);
  integer(top, -margin, display.height + margin);
  integer(right, left + 1, display.width + margin);
  integer(bottom, top + 1, display.height + margin);
}

/** Ordered command keys shared by strict validation and canonical ODXML. */
export const commandKeys: {
  [C in DrawingCommand as C["op"]]: readonly Exclude<keyof C, "op">[];
} = {
  font: ["face", "height", "width", "weight", "charset", "outPrecision", "clipPrecision", "quality", "pitch"],
  pen: ["invisible", "width", "color"],
  brush: ["invisible", "color"],
  pattern: ["whiteFirst", "rows"],
  select: ["slot"],
  delete: ["slot"],
  save: [],
  restore: [],
  clip: ["rect"],
  backgroundMode: ["value"],
  fillMode: ["value"],
  stretchMode: ["value"],
  backgroundColor: ["color"],
  textColor: ["color"],
  polygon: ["points"],
  polyline: ["points"],
  polygons: ["paths"],
  rectangle: ["rect"],
  patternFill: ["rect"],
  label: ["x", "y", "rect", "text", "advances"],
};

function validateFont(font: Extract<DrawingCommand, { op: "font" }>): void {
  integer(font.height, -512, 512);
  integer(font.width, 0, 512);
  check(
    ["simsun", "times", "system"].includes(font.face) && font.height !== 0 &&
    [400, 700].includes(font.weight) && [0, 134].includes(font.charset) &&
    [1, 4].includes(font.outPrecision) && [0, 2, 64].includes(font.clipPrecision) &&
    [0, 2].includes(font.quality) && [2, 18, 34].includes(font.pitch),
    "字体参数无效"
  );
}

type DrawingObject = Extract<DrawingCommand, { op: "pen" | "brush" | "pattern" | "font" }>;
type Selection = { pen?: number; brush?: number; font?: number };

/** The source header and the Rust encoder both count the highest occupied slot plus one. */
export function validateDrawingDisplay(display: DrawingDisplay): { slots: number; work: number } {
  fields(display, "width", "height", "unitsPerInch", "commands");
  const { width, height, unitsPerInch, commands } = display;
  integer(width, 1, 8192);
  integer(height, 1, 8192);
  integer(unitsPerInch, 72, 2540);
  const scaled = (size: number) => Math.max(1, size, Math.ceil(size * 96 / unitsPerInch));
  check(scaled(width) <= 8192 && scaled(height) <= 8192, "画布尺寸超限");
  // A canonical display adds two window records and a terminal EOF.
  array(commands, 1, 1024 - 3);
  const objects = Array<DrawingObject | undefined>(32).fill(undefined);
  let selected: Selection = {};
  const saved: Selection[] = [];
  let slots = 0;
  let work = 0;
  let drawings = 0;
  let vertices = 0;
  let labels = 0;

  function create(object: DrawingObject) {
    const slot = objects.indexOf(undefined);
    check(slot >= 0, "对象表已满");
    objects[slot] = object;
    slots = Math.max(slots, slot + 1);
  }

  function draw([left, top, right, bottom]: DrawingRect, stroke: boolean) {
    let extra = 0;
    if (stroke) {
      const pen = selected.pen === undefined ? undefined : objects[selected.pen];
      extra = 2 * Math.max(1, pen?.op === "pen" ? pen.width : 1);
    }
    work += scaled(right - left + extra) * scaled(bottom - top + extra);
    check(++drawings <= 256 && work <= MAX_AREA, "绘制量超限");
  }

  function paths(parts: DrawingPoint[][], min: number) {
    array(parts, 1, 16);
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const path of parts) {
      array(path, min, 4096 - vertices);
      vertices += path.length;
      for (const point of path) {
        array(point, 2, 2);
        const [x, y] = point;
        integer(x, -16, width + 16);
        integer(y, -16, height + 16);
        left = Math.min(x, left);
        top = Math.min(y, top);
        right = Math.max(x, right);
        bottom = Math.max(y, bottom);
      }
    }
    draw([left, top, right, bottom], true);
  }

  for (const command of commands) {
    check(command && typeof command === "object" && typeof command.op === "string" &&
      Object.hasOwn(commandKeys, command.op), "指令无效");
    fields(command, "op", ...commandKeys[command.op]);
    switch (command.op) {
      case "font":
        validateFont(command);
        create(command);
        break;
      case "pen":
      case "brush":
        if (command.op === "pen") integer(command.width, 0, 256);
        check(typeof command.invisible === "boolean", "画笔或画刷可见性无效");
        color(command.color);
        create(command);
        break;
      case "pattern":
        check(typeof command.whiteFirst === "boolean", "画刷调色板无效");
        array(command.rows, 8, 8);
        for (const row of command.rows) integer(row, 0, 255);
        create(command);
        break;
      case "select":
      case "delete": {
        const { slot } = command;
        integer(slot, 0, 31);
        const object = objects[slot];
        check(object, "引用了无效对象");
        const kind = object.op === "pattern" ? "brush" : object.op;
        if (command.op === "select") {
          selected[kind] = slot;
        } else {
          check(selected[kind] !== slot && !saved.some(state => state[kind] === slot),
            "不能删除已选中或已保存的对象");
          objects[slot] = undefined;
        }
        break;
      }
      case "save":
        check(saved.length < 8, "保存层数超限");
        saved.push({ ...selected });
        break;
      case "restore": {
        const previous = saved.pop();
        check(previous, "缺少可还原状态");
        selected = previous;
        break;
      }
      case "backgroundColor":
      case "textColor":
        color(command.color);
        break;
      case "backgroundMode":
      case "fillMode":
      case "stretchMode":
        check(command.value === 1 || command.value === (command.op === "stretchMode" ? 4 : 2),
          "模式无效");
        break;
      case "clip":
        validRect(command.rect, display, 0);
        break;
      case "polygon":
      case "polyline":
        paths([command.points], command.op === "polygon" ? 3 : 2);
        break;
      case "polygons":
        paths(command.paths, 3);
        break;
      case "rectangle":
      case "patternFill":
        validRect(command.rect, display, 16);
        if (command.op === "patternFill") {
          check(selected.brush !== undefined && objects[selected.brush]?.op === "pattern",
            "图案填充缺少图案画刷");
        }
        draw(command.rect, command.op === "rectangle");
        break;
      case "label": {
        check(++labels <= 64, "文字数量超限");
        integer(command.x, 0, width);
        integer(command.y, 0, height);
        validRect(command.rect, display, 0);
        const font = selected.font === undefined ? undefined : objects[selected.font];
        check(font?.op === "font", "文字缺少字体");
        validateLabelText(command.text, command.advances, font.charset);
        draw(command.rect, false);
        break;
      }
      default:
        assertNever(command, "drawing command");
    }
  }
  check(drawings > 0 && saved.length === 0, "缺少绘图内容或未还原状态");
  return { slots, work };
}

function jsonSize(json: string): void {
  check(typeof json === "string" && json.length <= MAX_JSON &&
    new TextEncoder().encode(json).length <= MAX_JSON, "数据过大");
}

export function validateArtworkBudget(items: readonly ParagraphArtwork[]): void {
  let inline = 0;
  let area = 0;
  let work = 0;
  let anchors = 0;
  for (const item of items) {
    check(item && typeof item === "object", "段落属性无效");
    switch (item.kind) {
      case "wrap":
        fields(item, "kind", "shapes");
        array(item.shapes, 1, 2);
        anchors += item.shapes.length;
        check(anchors <= 128, "绕排形状数量超限");
        for (const shape of item.shapes) {
          fields(shape, "xEmu", "yEmu", "widthEmu", "heightEmu", "zIndex");
          integer(shape.xEmu, -MAX_EMU, MAX_EMU);
          integer(shape.yEmu, -MAX_EMU, MAX_EMU);
          integer(shape.widthEmu, 1, MAX_EMU);
          integer(shape.heightEmu, 1, MAX_EMU);
          integer(shape.zIndex, 0, 2_147_483_647);
        }
        break;
      case "inline":
        fields(item, "kind", "widthEmu", "heightEmu", "display");
        check(++inline <= 8, "数量超限");
        integer(item.widthEmu, 1, MAX_EMU);
        integer(item.heightEmu, 1, MAX_EMU);
        work += validateDrawingDisplay(item.display).work;
        area += item.display.width * item.display.height;
        check(area <= MAX_AREA && work <= 2 * MAX_AREA, "文档累计绘制量超限");
        break;
      default:
        assertNever(item, "paragraph artwork");
    }
    jsonSize(JSON.stringify(item));
  }
}

/**
 * Inspect raw tokens before JSON.parse merges duplicate object keys or rounds
 * fractions. JSON.parse remains responsible for the full JSON grammar.
 */
export function parseParagraphArtwork(json: string): ParagraphArtwork {
  jsonSize(json);
  const stack: (Set<string> | undefined)[] = [];
  for (let i = 0; i < json.length; i++) {
    const token = json[i];
    if (token === "{" || token === "[") {
      check(stack.length < 16, "数据嵌套层数超限");
      stack.push(token === "{" ? new Set() : undefined);
    } else if (token === "}" || token === "]") {
      stack.pop();
    } else if (token === '"') {
      const start = i;
      for (i++; i < json.length && json[i] !== '"'; i++) {
        if (json[i] === "\\") i++;
      }
      let next = i + 1;
      while (next < json.length && /\s/.test(json[next])) next++;
      if (json[next] === ":") {
        const keys = stack.at(-1);
        const key: string = JSON.parse(json.slice(start, i + 1));
        check(keys && !keys.has(key), "包含重复字段");
        keys.add(key);
      }
    } else if (token === "-" || /[0-9]/.test(token)) {
      const start = i;
      while (i + 1 < json.length && /[0-9eE+.-]/.test(json[i + 1])) i++;
      check(/^(0|-?[1-9][0-9]*)$/.test(json.slice(start, i + 1)), "只能使用十进制整数");
    }
  }
  const item: ParagraphArtwork = JSON.parse(json);
  validateArtworkBudget([item]);
  return item;
}
