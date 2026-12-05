import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Palette } from "lucide-react";
import {
  AUTO_SWATCH,
  DOC_COLORS,
  STANDARD_COLORS,
  dedupeTemplateColors,
  getSwatchTooltip,
  isLightColor,
  isTransparentColor,
  loadRecentColors,
  normalizeHexColor,
  saveRecentColor,
} from "../../presets/colorPalette";

export interface ColorPickerFieldProps {
  value: string;
  onChange: (hex: string) => void;
  templateColors?: string[];
  allowTransparent?: boolean;
  label?: string;
  disabled?: boolean;
}

interface PopoverPosition {
  top: number;
  left: number;
  maxHeight: number;
}

const POPOVER_WIDTH = 262;
const VIEWPORT_MARGIN = 8;
const TRIGGER_GAP = 6;
const TRANSPARENT_CHECKERBOARD =
  "repeating-conic-gradient(#e2e8f0 0% 25%, #ffffff 0% 50%) 50% / 8px 8px";

function SwatchCell({
  hex,
  title,
  selected,
  onSelect,
}: {
  hex: string;
  title: string;
  selected: boolean;
  onSelect: (hex: string) => void;
}) {
  const light = isLightColor(hex);
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={selected}
      onClick={() => onSelect(hex)}
      style={{ backgroundColor: hex }}
      className={`relative w-5 h-5 rounded-[5px] transition-transform duration-150 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] ${
        selected
          ? "ring-2 ring-[#2563EB] ring-offset-1 ring-offset-white scale-110 z-10 border border-[rgba(15,23,42,0.2)]"
          : light
            ? "border border-[#CBD5E1] hover:scale-110 hover:border-[#94A3B8] hover:z-10"
            : "border border-[rgba(15,23,42,0.16)] hover:scale-110 hover:border-[rgba(15,23,42,0.35)] hover:z-10"
      }`}
    />
  );
}

interface SwatchGridItem {
  hex: string;
  title: string;
}

function SwatchGridSection({
  title,
  items,
  selectedHex,
  onSelect,
}: {
  title: string;
  items: SwatchGridItem[];
  selectedHex: string | null;
  onSelect: (hex: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div>
      <div className="text-[10.5px] font-medium text-[#94A3B8] mb-1.5">
        {title}
      </div>
      <div className="grid grid-cols-10 gap-1">
        {items.map((item) => (
          <SwatchCell
            key={item.hex}
            hex={item.hex}
            title={item.title}
            selected={selectedHex === item.hex}
            onSelect={onSelect}
          />
        ))}
      </div>
    </div>
  );
}

export function ColorPickerField({
  value,
  onChange,
  templateColors,
  allowTransparent = false,
  label,
  disabled = false,
}: ColorPickerFieldProps) {
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [recentColors, setRecentColors] = useState<string[]>(() =>
    loadRecentColors()
  );
  const [popoverPos, setPopoverPos] = useState<PopoverPosition | null>(null);

  const triggerButtonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const nativeColorInputRef = useRef<HTMLInputElement>(null);
  const pendingNativeHexRef = useRef<string | null>(null);
  const textEditedRef = useRef(false);

  const isTransparent = isTransparentColor(value);
  const normalizedValue = useMemo(() => normalizeHexColor(value), [value]);
  const pickerHex = normalizedValue ?? AUTO_SWATCH.hex;
  const dedupedTemplateColors = useMemo(
    () => dedupeTemplateColors(templateColors),
    [templateColors]
  );

  // Use latest handlers via refs so native DOM listeners stay stable
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const commitRecent = useCallback((hex: string) => {
    setRecentColors(saveRecentColor(hex));
  }, []);

  // Close popover if field becomes disabled
  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  // Native "change" / "blur" commit for <input type="color"> so dragging does not flood recent colors
  useEffect(() => {
    const el = nativeColorInputRef.current;
    if (!el) return;

    const handleNativeChange = () => {
      const norm = normalizeHexColor(el.value);
      pendingNativeHexRef.current = null;
      if (norm) {
        onChangeRef.current(norm);
        commitRecent(norm);
      }
    };

    const handleNativeBlur = () => {
      const pending = pendingNativeHexRef.current;
      if (pending) {
        pendingNativeHexRef.current = null;
        commitRecent(pending);
      }
    };

    el.addEventListener("change", handleNativeChange);
    el.addEventListener("blur", handleNativeBlur);
    return () => {
      el.removeEventListener("change", handleNativeChange);
      el.removeEventListener("blur", handleNativeBlur);
    };
  }, [commitRecent]);

  const updatePopoverPosition = useCallback(() => {
    const triggerEl = triggerButtonRef.current;
    if (!triggerEl) return;

    const rect = triggerEl.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setOpen(false);
      return;
    }

    const popoverEl = popoverRef.current;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const maxHeight = Math.max(180, vh - VIEWPORT_MARGIN * 2);
    const measuredWidth = popoverEl?.offsetWidth || POPOVER_WIDTH;
    const measuredHeight = Math.min(
      popoverEl?.scrollHeight || 340,
      maxHeight
    );

    const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN - TRIGGER_GAP;
    const spaceAbove = rect.top - VIEWPORT_MARGIN - TRIGGER_GAP;

    let top: number;
    if (spaceBelow >= measuredHeight || spaceBelow >= spaceAbove) {
      top = rect.bottom + TRIGGER_GAP;
    } else {
      top = rect.top - TRIGGER_GAP - measuredHeight;
    }
    top = Math.max(
      VIEWPORT_MARGIN,
      Math.min(top, vh - measuredHeight - VIEWPORT_MARGIN)
    );

    let left = rect.left;
    if (left + measuredWidth > vw - VIEWPORT_MARGIN) {
      left = vw - measuredWidth - VIEWPORT_MARGIN;
    }
    left = Math.max(VIEWPORT_MARGIN, left);

    setPopoverPos({ top, left, maxHeight });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setPopoverPos(null);
      return;
    }
    updatePopoverPosition();
  }, [
    open,
    updatePopoverPosition,
    allowTransparent,
    dedupedTemplateColors.length,
    recentColors.length,
  ]);

  // Outside click, Escape (capture phase to beat modal Escape handler), and viewport reposition
  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerButtonRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerButtonRef.current?.focus();
      }
    };

    const handleReposition = () => {
      updatePopoverPosition();
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("scroll", handleReposition, true);
    window.addEventListener("resize", handleReposition);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("scroll", handleReposition, true);
      window.removeEventListener("resize", handleReposition);
    };
  }, [open, updatePopoverPosition]);

  const handleTogglePopover = () => {
    if (disabled) return;
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        setRecentColors(loadRecentColors());
      }
      return next;
    });
  };

  const handleSelectHex = (hex: string) => {
    const norm = normalizeHexColor(hex) ?? hex;
    textEditedRef.current = false;
    onChange(norm);
    commitRecent(norm);
    setOpen(false);
  };

  const handleSelectTransparent = () => {
    textEditedRef.current = false;
    onChange("transparent");
    setOpen(false);
  };

  const handleOpenMoreColors = () => {
    setOpen(false);
    const inputEl = nativeColorInputRef.current;
    if (inputEl) {
      inputEl.value = pickerHex.toLowerCase();
      inputEl.click();
    }
  };

  const handleNativeColorInput = (e: ChangeEvent<HTMLInputElement>) => {
    const norm = normalizeHexColor(e.target.value);
    if (!norm) return;
    pendingNativeHexRef.current = norm;
    textEditedRef.current = false;
    onChange(norm);
  };

  const handleTextChange = (e: ChangeEvent<HTMLInputElement>) => {
    textEditedRef.current = true;
    onChange(e.target.value);
  };

  const commitTextInput = () => {
    if (!textEditedRef.current) return;
    textEditedRef.current = false;

    const trimmed = value.trim();
    if (allowTransparent && isTransparentColor(trimmed)) {
      if (value !== "transparent") {
        onChange("transparent");
      }
      return;
    }

    const norm = normalizeHexColor(trimmed);
    if (norm) {
      if (norm !== value) {
        onChange(norm);
      }
      commitRecent(norm);
    }
  };

  const handleTextKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitTextInput();
    }
  };

  const templateItems = useMemo<SwatchGridItem[]>(
    () =>
      dedupedTemplateColors.map((hex) => ({
        hex,
        title: getSwatchTooltip(hex, "模板色"),
      })),
    [dedupedTemplateColors]
  );

  const docColorItems = useMemo<SwatchGridItem[]>(
    () =>
      DOC_COLORS.map((swatch) => ({
        hex: swatch.hex,
        title: `${swatch.name} (${swatch.hex})`,
      })),
    []
  );

  const standardColorItems = useMemo<SwatchGridItem[]>(
    () =>
      STANDARD_COLORS.map((swatch) => ({
        hex: swatch.hex,
        title: `${swatch.name} (${swatch.hex})`,
      })),
    []
  );

  const recentColorItems = useMemo<SwatchGridItem[]>(
    () =>
      recentColors.map((hex) => ({
        hex,
        title: getSwatchTooltip(hex),
      })),
    [recentColors]
  );

  const triggerTooltip = isTransparent
    ? "无填充 (transparent)"
    : normalizedValue
      ? getSwatchTooltip(normalizedValue)
      : "选择颜色";

  const triggerLight = normalizedValue ? isLightColor(normalizedValue) : false;

  const popoverNode =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="调色板"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            style={
              popoverPos
                ? {
                    position: "fixed",
                    top: popoverPos.top,
                    left: popoverPos.left,
                    maxHeight: popoverPos.maxHeight,
                    width: POPOVER_WIDTH,
                    visibility: "visible",
                  }
                : {
                    position: "fixed",
                    top: 0,
                    left: 0,
                    width: POPOVER_WIDTH,
                    visibility: "hidden",
                  }
            }
            className={`z-[70] bg-white rounded-xl border border-[rgba(15,23,42,0.08)] shadow-[0_14px_34px_-10px_rgba(15,23,42,0.18),0_2px_8px_-2px_rgba(15,23,42,0.06)] p-3 space-y-2.5 overflow-y-auto select-none ${
              popoverPos ? "animate-float-in" : ""
            }`}
          >
            {/* ① 自动 / 无填充 */}
            <div
              className={
                allowTransparent ? "grid grid-cols-2 gap-1.5" : "block"
              }
            >
              <button
                type="button"
                title={`自动（黑色 ${AUTO_SWATCH.hex}）`}
                aria-pressed={normalizedValue === AUTO_SWATCH.hex}
                onClick={() => handleSelectHex(AUTO_SWATCH.hex)}
                className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border text-xs font-medium transition-colors duration-150 cursor-pointer ${
                  normalizedValue === AUTO_SWATCH.hex
                    ? "bg-[#EFF6FF] border-[#2563EB] text-[#1D4ED8] ring-1 ring-[#2563EB]/20"
                    : "bg-[#FAFBFC] hover:bg-[#EEF1F5] border-[rgba(15,23,42,0.08)] text-[#475569] hover:text-[#0F172A]"
                }`}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="w-3.5 h-3.5 rounded-full border border-[rgba(15,23,42,0.2)] shrink-0"
                    style={{ backgroundColor: AUTO_SWATCH.hex }}
                  />
                  <span className="truncate">自动</span>
                </span>
                {!allowTransparent && (
                  <span className="text-[10.5px] font-mono text-[#94A3B8] tabular-nums shrink-0">
                    {AUTO_SWATCH.hex}
                  </span>
                )}
              </button>

              {allowTransparent && (
                <button
                  type="button"
                  title="无填充 (transparent)"
                  aria-pressed={isTransparent}
                  onClick={handleSelectTransparent}
                  className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-lg border text-xs font-medium transition-colors duration-150 cursor-pointer ${
                    isTransparent
                      ? "bg-[#EFF6FF] border-[#2563EB] text-[#1D4ED8] ring-1 ring-[#2563EB]/20"
                      : "bg-[#FAFBFC] hover:bg-[#EEF1F5] border-[rgba(15,23,42,0.08)] text-[#475569] hover:text-[#0F172A]"
                  }`}
                >
                  <span
                    className="w-3.5 h-3.5 rounded-full border border-[#CBD5E1] shrink-0"
                    style={{ background: TRANSPARENT_CHECKERBOARD }}
                  />
                  <span className="truncate">无填充</span>
                </button>
              )}
            </div>

            {/* ② 本模板颜色 */}
            <SwatchGridSection
              title="本模板颜色"
              items={templateItems}
              selectedHex={normalizedValue}
              onSelect={handleSelectHex}
            />

            {/* ③ 文档常用色 */}
            <SwatchGridSection
              title="文档常用色"
              items={docColorItems}
              selectedHex={normalizedValue}
              onSelect={handleSelectHex}
            />

            {/* ④ 标准色 */}
            <SwatchGridSection
              title="标准色"
              items={standardColorItems}
              selectedHex={normalizedValue}
              onSelect={handleSelectHex}
            />

            {/* ⑤ 最近使用 */}
            <SwatchGridSection
              title="最近使用"
              items={recentColorItems}
              selectedHex={normalizedValue}
              onSelect={handleSelectHex}
            />

            {/* ⑥ 更多颜色… */}
            <div className="pt-2 border-t border-[rgba(15,23,42,0.06)]">
              <button
                type="button"
                onClick={handleOpenMoreColors}
                className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs font-medium text-[#475569] hover:bg-[#EEF1F5] hover:text-[#0F172A] transition-colors duration-150 cursor-pointer"
              >
                <span className="flex items-center gap-1.5">
                  <Palette className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.5} />
                  <span>更多颜色…</span>
                </span>
                <span className="text-[10.5px] font-mono text-[#94A3B8] tabular-nums">
                  {pickerHex}
                </span>
              </button>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <div>
      {label && (
        <label
          htmlFor={inputId}
          className="block text-[11px] font-medium text-[#475569] mb-1"
        >
          {label}
        </label>
      )}
      <div
        className={`relative flex items-center gap-1.5 rounded-lg px-1.5 py-1 border transition-all duration-150 ${
          disabled
            ? "bg-[#FAFBFC] border-[rgba(15,23,42,0.06)] opacity-60 cursor-not-allowed"
            : "bg-white border-[rgba(15,23,42,0.10)] focus-within:border-[#2563EB] focus-within:ring-2 focus-within:ring-[#2563EB]/12"
        }`}
      >
        <button
          ref={triggerButtonRef}
          type="button"
          disabled={disabled}
          title={triggerTooltip}
          aria-label={label ? `${label}：${triggerTooltip}` : triggerTooltip}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={handleTogglePopover}
          className={`relative w-5 h-5 rounded-full p-[1.5px] bg-white shrink-0 transition-all duration-150 ${
            disabled ? "cursor-not-allowed" : "cursor-pointer hover:ring-2 hover:ring-[#2563EB]/20"
          } ${open ? "border border-[#2563EB] ring-2 ring-[#2563EB]/25" : "border border-[#CBD5E1]"}`}
        >
          <span
            className={`block w-full h-full rounded-full ${
              isTransparent || triggerLight || !normalizedValue
                ? "ring-1 ring-inset ring-[rgba(15,23,42,0.12)]"
                : ""
            }`}
            style={
              isTransparent
                ? { background: TRANSPARENT_CHECKERBOARD }
                : { backgroundColor: normalizedValue ?? "#EEF1F5" }
            }
          />
        </button>

        {/* 常驻挂载原生取色器（非受控），避免 Popover 关闭卸载或受控覆盖抑制 change 事件 */}
        <input
          ref={nativeColorInputRef}
          type="color"
          defaultValue={pickerHex.toLowerCase()}
          disabled={disabled}
          tabIndex={-1}
          aria-hidden="true"
          onChange={handleNativeColorInput}
          className="absolute left-1.5 top-1 w-5 h-5 opacity-0 pointer-events-none"
        />

        <input
          id={inputId}
          type="text"
          value={value}
          disabled={disabled}
          onChange={handleTextChange}
          onBlur={commitTextInput}
          onKeyDown={handleTextKeyDown}
          placeholder={allowTransparent ? "#1E3A8A / transparent" : "#1E293B"}
          spellCheck={false}
          autoComplete="off"
          className="w-full min-w-0 text-xs font-mono text-[#0F172A] bg-transparent outline-none tabular-nums select-text disabled:cursor-not-allowed"
        />
      </div>
      {popoverNode}
    </div>
  );
}
