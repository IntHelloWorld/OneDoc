import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { FileImage, Trash2 } from "lucide-react";
import { readDrawingDisplay } from "../../lib/artwork/reader";
import type { ParagraphArtwork } from "../../types/artwork";
import type { DocBlock } from "../../types/document";

const EMU_PER_POINT = 12700;
const MAX_POINTS = 1584;

type Paragraph = Extract<DocBlock, { type: "paragraph" }>;
type Inline = Extract<ParagraphArtwork, { kind: "inline" }>;
type Wrap = Extract<ParagraphArtwork, { kind: "wrap" }>;
type Draft = Wrap | { kind: "inline"; display: Inline["display"]; width: string; height: string };

function points(emu: number): string {
  // Five decimal places round-trip even a one-EMU adjustment.
  return String(Number((emu / EMU_PER_POINT).toFixed(5)));
}

function draftOf(artwork?: ParagraphArtwork): Draft | undefined {
  if (artwork?.kind !== "inline") return artwork;
  return {
    kind: "inline", display: artwork.display,
    width: points(artwork.widthEmu), height: points(artwork.heightEmu),
  };
}

function extent(raw: string): number | undefined {
  const pt = Number(raw);
  return pt >= 1 / EMU_PER_POINT && pt <= MAX_POINTS ? Math.round(pt * EMU_PER_POINT) : undefined;
}

async function loadDisplay(file: File): Promise<Draft> {
  if (!/\.wmf$/i.test(file.name)) throw new Error("请选择独立的 .wmf 静态绘图文件。");
  if (!file.size || file.size > 256 * 1024) throw new Error("绘图文件不能为空或超过 256 KiB。");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength !== file.size) throw new Error("绘图文件长度已变，请重新选择。");
  const display = readDrawingDisplay(bytes);
  const emu = (units: number) => Math.round(units * 914400 / display.unitsPerInch);
  return {
    kind: "inline", display,
    width: points(emu(display.width)), height: points(emu(display.height)),
  };
}

export interface ArtworkEdit {
  original: Paragraph;
  /** An explicit edit with no next value removes the artwork. */
  next?: ParagraphArtwork;
}

/** Keep imported commands in the local draft until the paragraph edit is accepted. */
export function useParagraphArtworkEditor(block: DocBlock, enabled: boolean, empty: boolean) {
  const [initial] = useState(block);
  const [draft, setDraft] = useState(() => draftOf(initial.type === "paragraph" ? initial.artwork : undefined));
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);

  async function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    const current = ++request.current;
    setReading(true);
    setError("");
    try {
      const imported = await loadDisplay(file);
      if (current === request.current) setDraft(imported);
    } catch (cause) {
      if (current === request.current) {
        setError(cause instanceof Error ? "无法导入绘图：" + cause.message : "无法读取绘图文件。");
      }
    } finally {
      if (current === request.current) setReading(false);
    }
  }

  if (!enabled || initial.type !== "paragraph" || block.type !== "paragraph") {
    return { controls: null, blocked: false, lockText: false };
  }
  const stale = initial !== block && Boolean(draft || initial.artwork || block.artwork || reading);
  const inline = draft?.kind === "inline" ? draft : undefined;
  const widthEmu = inline && extent(inline.width);
  const heightEmu = inline && extent(inline.height);
  const invalidSize = !!inline && (!widthEmu || !heightEmu);
  const next: ParagraphArtwork | undefined = inline && widthEmu && heightEmu
    ? { kind: "inline", display: inline.display, widthEmu, heightEmu }
    : draft?.kind === "wrap" ? draft : undefined;
  const edit: ArtworkEdit | undefined = next || initial.artwork
    ? { original: initial, ...(next && { next }) }
    : undefined;
  const sizeField = (key: "width" | "height", label: string) => inline && (
    <label className="inline-flex items-center gap-1">
      {label}
      <input
        type="number" step="any" min={1 / EMU_PER_POINT} max={MAX_POINTS}
        autoFocus={key === "width"}
        aria-label={`绘图${label}（磅）`} aria-invalid={!extent(inline[key])}
        className="w-24 rounded border border-slate-300 bg-white px-1.5 py-1 tabular-nums"
        value={inline[key]}
        onChange={event => setDraft({ ...inline, [key]: event.target.value })}
      />
      磅
    </label>
  );
  const controls = (empty || draft || error || stale || reading) && (
    <div className="space-y-1 text-xs text-slate-600">
      <fieldset disabled={reading || stale} className="flex flex-wrap items-center gap-2 disabled:opacity-60">
        {draft?.kind === "wrap" ? (
          <span>上下绕排 · {draft.shapes.length} 个透明形状。位置和尺寸可在 ODXML 源码中调整。</span>
        ) : empty && (
          <label className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-blue-50 px-2 py-1.5 text-blue-700 focus-within:ring-2">
            <FileImage size={14} />
            {reading ? "正在读取绘图…" : inline ? "替换静态绘图" : "插入静态绘图"}
            <input className="sr-only" type="file" accept=".wmf" aria-label="选择静态绘图文件" onChange={selectFile} />
          </label>
        )}
        {empty && !draft && <span>独立 .wmf 文件，最大 256 KiB</span>}
        {sizeField("width", "宽度")}
        {sizeField("height", "高度")}
        {draft && (
          <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-red-700 hover:bg-red-50"
            onClick={() => { setDraft(undefined); setError(""); }}>
            <Trash2 size={13} />{inline ? "移除绘图" : "移除绕排"}
          </button>
        )}
      </fieldset>
      {stale && <div role="alert" className="text-amber-800">段落已更新，请取消后重新编辑。</div>}
      {invalidSize && <div role="alert" className="text-amber-800">绘图宽高须大于 0 且不超过 1584 磅，最小为 1 EMU。</div>}
      {error && (
        <div role="alert" className="text-red-700">
          {error}
          <button type="button" className="ml-2 underline" onClick={() => setError("")}>关闭提示</button>
        </div>
      )}
    </div>
  );
  return {
    controls, edit, lockText: reading || !!inline,
    blocked: stale || reading || invalidSize || !!error || (!!inline && !empty),
  };
}

/** The approximate view never opens a metafile or paints untrusted binary data. */
export function ArtworkMarker({ artwork }: { artwork: ParagraphArtwork }) {
  if (artwork.kind === "wrap") {
    return (
      <span className="no-print mr-2 inline-block rounded bg-slate-100 px-1.5 py-0.5 align-middle text-[11px] leading-4 text-slate-600">
        上下绕排 · {artwork.shapes.length} 个透明形状
      </span>
    );
  }
  const width = points(artwork.widthEmu);
  const height = points(artwork.heightEmu);
  const label = `静态绘图 · ${width} × ${height} 磅`;
  return (
    <span role="img" aria-label={label}
      className="inline-flex max-w-full flex-col items-center justify-center gap-1 rounded border border-dashed border-slate-300 bg-slate-50 px-2 text-center text-xs leading-5 text-slate-600"
      style={{ width: width + "pt", height: height + "pt", minWidth: "11rem", minHeight: "5rem", textIndent: 0 }}>
      <FileImage size={16} />
      <span>{label}</span>
      <span className="text-[11px] text-slate-500">在 Word 中查看图形</span>
    </span>
  );
}
