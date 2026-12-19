/**
 * Use the bijective Han range of GB2312 shared by CP936 and the Web decoder.
 * Decode the 6,763 valid pairs once. Reject any platform that substitutes or
 * aliases characters instead of silently accepting other GBK extensions.
 */
type HanTable = { characters: string; allowed: Set<string> };
let han: HanTable | undefined;

function hanTable(): HanTable {
  if (han) return han;
  const pairs: number[] = [];
  for (let lead = 0xb0; lead <= 0xf7; lead++) {
    const last = lead === 0xd7 ? 0xf9 : 0xfe;
    for (let trail = 0xa1; trail <= last; trail++) pairs.push(lead, trail);
  }
  const characters = new TextDecoder("gbk", { fatal: true }).decode(new Uint8Array(pairs));
  const allowed = new Set(characters);
  if (allowed.size !== pairs.length / 2 || /[^\u4e00-\u9fff]/.test(characters)) {
    throw new Error("当前环境不支持静态绘图的汉字编码");
  }
  han = { characters, allowed };
  return han;
}

function character(lead: number, trail: number): string {
  if (
    lead < 0xb0 || lead > 0xf7 || trail < 0xa1 || trail > 0xfe ||
    (lead === 0xd7 && trail >= 0xfa)
  ) {
    throw new Error("静态绘图的汉字编码无效");
  }
  // The last five positions in row D7 are intentionally absent.
  const index = (lead - 0xb0) * 94 + trail - 0xa1 - (lead > 0xd7 ? 5 : 0);
  return hanTable().characters[index];
}

/** ETO_CLIPPED in a WMF stores one signed DX per byte, even for DBCS. */
export function readLabelText(bytes: Uint8Array, dx: DataView): {
  text: string;
  advances: number[];
} {
  let text = "";
  const advances: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const lead = bytes[i];
    advances.push(dx.getInt16(i * 2, true));
    if (lead === 0x20) {
      text += " ";
    } else {
      i++;
      if (i >= bytes.length || dx.getInt16(i * 2, true) !== 0) {
        throw new Error("静态绘图的双字节字符或间距无效");
      }
      text += character(lead, bytes[i]);
    }
  }
  return { text, advances };
}

export function validateLabelText(text: string, advances: number[], charset: number): void {
  if (
    typeof text !== "string" || text.length < 1 || text.length > 128 ||
    !Array.isArray(advances) || advances.length !== text.length
  ) {
    throw new Error("静态绘图的文字或间距长度无效");
  }
  let encoded = 0;
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === " ") {
      encoded++;
    } else {
      if (charset !== 134 || !hanTable().allowed.has(char)) {
        throw new Error("静态绘图的字符或字体字符集不受支持");
      }
      encoded += 2;
    }
    const advance = advances[i];
    if (!Number.isInteger(advance) || advance < 1 || advance > 1024) {
      throw new Error("静态绘图的字符间距无效");
    }
    width += advance;
  }
  if (encoded > 128 || width > 8192) throw new Error("静态绘图的文字范围超限");
}
