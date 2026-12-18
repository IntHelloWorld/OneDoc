import { useEffect, useRef } from "react";
import { ArrowDownToLine, ArrowUpToLine, Scissors, RotateCcw } from "lucide-react";
import { getModalStackDepth } from "../common/ModalDialog";
import type { StudioTrackClipItem } from "./studioTrackModel";
import type { StudioZoneKind } from "./studioZoningModel";

export interface StudioClipActionsMenuProps {
  clip: StudioTrackClipItem;
  position: { x: number; y: number };
  canMergePrev: boolean;
  canMergeNext: boolean;
  splitCutIdx: number | null;
  splitDisabledReason?: string;
  onClose: () => void;
  onSplitAtCut: (cutIdx: number) => void;
  onMergeWithNeighbor: (direction: "prev" | "next") => void;
  onSetZoneState: (zone: StudioZoneKind) => void;
  onMakeBodyFromClip: () => void;
  onRestoreClip: () => void;
  onIncludeToc?: () => void;
}

export function StudioClipActionsMenu({
  clip,
  position,
  canMergePrev,
  canMergeNext,
  splitCutIdx,
  splitDisabledReason,
  onClose,
  onSplitAtCut,
  onMergeWithNeighbor,
  onSetZoneState,
  onMakeBodyFromClip,
  onRestoreClip,
  onIncludeToc,
}: StudioClipActionsMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    menuRef.current?.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (getModalStackDepth() > 0) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (!menuRef.current || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
      const items = Array.from(menuRef.current.querySelectorAll<HTMLButtonElement>("button:not([disabled])"));
      if (!items.length) return;
      e.preventDefault();
      const active = items.findIndex((item) => item === document.activeElement);
      const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1
        : (active + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next].focus();
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('[data-testid="studio-clip-context-menu"]')) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [onClose]);

  const winW = typeof window !== "undefined" ? window.innerWidth : 1280;
  const winH = typeof window !== "undefined" ? window.innerHeight : 800;
  const left = Math.max(8, Math.min(position.x, winW - 216));
  const top = Math.max(8, Math.min(position.y, winH - 310));

  const itemCls =
    "w-full px-2.5 py-1.5 text-left text-[11.5px] text-[#0F172A] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] disabled:opacity-45 disabled:pointer-events-none flex items-center gap-2 cursor-pointer";

  return (
    <div
      ref={menuRef}
      role="menu"
      data-testid="studio-clip-context-menu"
      style={{ left: `${left}px`, top: `${top}px` }}
      className="fixed z-50 max-h-[calc(100vh-16px)] overflow-y-auto w-52 rounded-lg bg-white border border-[rgba(15,23,42,0.14)] shadow-lg py-1 select-none"
    >
      <div className="px-2.5 py-1 text-[10px] font-medium text-[#64748B] truncate border-b border-[rgba(15,23,42,0.06)]">
        {clip.title}
      </div>

      <button
        type="button"
        role="menuitem"
        data-testid="studio-menu-split"
        disabled={splitCutIdx === null}
        title={splitDisabledReason}
        onClick={() => {
          if (splitCutIdx !== null) onSplitAtCut(splitCutIdx);
          onClose();
        }}
        className={itemCls}
      >
        <Scissors className="w-3.5 h-3.5 text-[#64748B]" strokeWidth={1.5} />
        <span>在此段后拆分</span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="studio-menu-merge-prev"
        disabled={!canMergePrev}
        onClick={() => {
          onMergeWithNeighbor("prev");
          onClose();
        }}
        className={itemCls}
      >
        <ArrowUpToLine className="w-3.5 h-3.5 text-[#64748B]" strokeWidth={1.5} />
        <span>与上段合并</span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="studio-menu-merge-next"
        disabled={!canMergeNext}
        onClick={() => {
          onMergeWithNeighbor("next");
          onClose();
        }}
        className={itemCls}
      >
        <ArrowDownToLine className="w-3.5 h-3.5 text-[#64748B]" strokeWidth={1.5} />
        <span>与下段合并</span>
      </button>

      <div className="my-1 border-t border-[rgba(15,23,42,0.08)]" />

      <button
        type="button"
        role="menuitem"
        data-testid="studio-menu-set-fixed"
        onClick={() => {
          onSetZoneState("fixed");
          onClose();
        }}
        className={itemCls}
      >
        <span className="w-2 h-2 rounded-full bg-[#D97706]" />
        <span>设为固定</span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="studio-menu-set-body"
        onClick={() => {
          if (clip.containsToc && !clip.tocIncluded && onIncludeToc) {
            onIncludeToc();
          } else {
            onSetZoneState("body");
          }
          onClose();
        }}
        className={itemCls}
      >
        <span className="w-2 h-2 rounded-full bg-[#2563EB]" />
        <span>
          {clip.containsToc && !clip.tocIncluded
            ? "转为 <od-toc/> 动态目录"
            : "设为正文"}
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="studio-menu-set-excluded"
        onClick={() => {
          onSetZoneState("excluded");
          onClose();
        }}
        className={itemCls}
      >
        <span className="w-2 h-2 rounded-full bg-[#94A3B8]" />
        <span>设为剔除</span>
      </button>

      {clip.range ? (
        <button
          type="button"
          role="menuitem"
          data-testid="studio-menu-make-body-from"
          onClick={() => {
            onMakeBodyFromClip();
            onClose();
          }}
          className={itemCls}
        >
          <span>从此作正文</span>
        </button>
      ) : null}

      {clip.zoneState === "excluded" ? (
        <button
          type="button"
          role="menuitem"
          data-testid="studio-menu-restore"
          onClick={() => {
            onRestoreClip();
            onClose();
          }}
          className={itemCls}
        >
          <RotateCcw className="w-3.5 h-3.5 text-[#1D4ED8]" strokeWidth={1.5} />
          <span>恢复片段</span>
        </button>
      ) : null}
    </div>
  );
}
