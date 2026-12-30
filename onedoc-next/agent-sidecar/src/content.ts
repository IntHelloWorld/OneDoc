const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const markup = /<(?:[!?]|\/?[a-z][^<>]*>)|(?:java|vb)script\s*:|data:\s*(?:text\/html|image\/|application\/)|!\[|\]\s*\(|^\s*(?:#{1,6}\s|```|~~~)/i;

export function validPlain(value: string, allowEmpty = false) {
  return (allowEmpty || !!value.trim()) && !controls.test(value) && !markup.test(value);
}

// Inspect compatibility forms (including full-width digits) without rewriting the proposal.
const section = /^(?:第\s*[零〇一二三四五六七八九十百千万两0-9]+\s*(?:[章节篇卷项条]|部分)|(?:chapter|section)\s+\d)/i;
const outline = /^(?:[(\[]\s*[零〇一二三四五六七八九十百千万两0-9]+\s*[)\]]|[零〇一二三四五六七八九十百千万两]+[、.):\s]|\d+(?:[、):\s]|\.(?!\d)|$)|(?:[a-z]|[ivxlcdm]+)[.)、])/i;
const caption = /^(?:表格?|图表?|table|fig(?:ure)?\.?)\s*(?:[(\[]\s*)?(?:[零〇一二三四五六七八九十百千万两0-9]|[ivxlcdm]+\b)/i;
const bullet = /^(?:[-*+]\s|[•●◦▪‣]|[①-⑳])/;

export function unnumbered(text: string, kind: "heading" | "item" | "caption") {
  const trimmed = text.trimStart();
  const check = trimmed.normalize("NFKC");
  return !(section.test(check) || outline.test(check) || bullet.test(trimmed) ||
    (kind === "heading" && /^\d+\.\d/.test(check)) ||
    (kind === "caption" && caption.test(check)));
}
