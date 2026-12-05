import { useEffect, useId, useRef, type ReactNode } from "react";

export type ModalSize = "sm" | "md" | "lg" | "xl" | "2xl" | "full";
export type ModalLayer = "base" | "stacked" | "confirm";

interface ModalStackEntry {
  id: string;
  layerRank: number;
  seq: number;
  closeDisabled: boolean;
  onClose: () => void;
}

const LAYER_RANK: Record<ModalLayer, number> = {
  base: 10,
  stacked: 20,
  confirm: 30,
};

const LAYER_Z_CLASS: Record<ModalLayer, string> = {
  base: "z-50",
  stacked: "z-[55]",
  confirm: "z-[60]",
};

const SIZE_MAX_WIDTH_CLASS: Record<ModalSize, string> = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-2xl",
  xl: "max-w-4xl",
  "2xl": "max-w-5xl",
  full: "max-w-[92vw]",
};

const modalStack: ModalStackEntry[] = [];
let modalSeq = 0;
let escapeListenerAttached = false;

function getTopModalEntry(): ModalStackEntry | null {
  if (modalStack.length === 0) return null;
  let top = modalStack[0];
  for (let i = 1; i < modalStack.length; i++) {
    const candidate = modalStack[i];
    if (
      candidate.layerRank > top.layerRank ||
      (candidate.layerRank === top.layerRank && candidate.seq > top.seq)
    ) {
      top = candidate;
    }
  }
  return top;
}

function handleGlobalModalKeyDown(e: KeyboardEvent): void {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  const top = getTopModalEntry();
  if (!top) return;
  e.preventDefault();
  if (!top.closeDisabled) {
    top.onClose();
  }
}

function ensureEscapeListener(): void {
  if (escapeListenerAttached || typeof window === "undefined") return;
  window.addEventListener("keydown", handleGlobalModalKeyDown);
  escapeListenerAttached = true;
}

function teardownEscapeListenerIfIdle(): void {
  if (!escapeListenerAttached || modalStack.length > 0 || typeof window === "undefined") {
    return;
  }
  window.removeEventListener("keydown", handleGlobalModalKeyDown);
  escapeListenerAttached = false;
}

export function registerModalInStack(
  id: string,
  layer: ModalLayer,
  closeDisabled: boolean,
  onClose: () => void
): void {
  const existingIdx = modalStack.findIndex((entry) => entry.id === id);
  if (existingIdx !== -1) {
    modalStack[existingIdx] = {
      ...modalStack[existingIdx],
      layerRank: LAYER_RANK[layer],
      closeDisabled,
      onClose,
    };
  } else {
    modalSeq += 1;
    modalStack.push({
      id,
      layerRank: LAYER_RANK[layer],
      seq: modalSeq,
      closeDisabled,
      onClose,
    });
  }
  ensureEscapeListener();
}

export function unregisterModalFromStack(id: string): void {
  const idx = modalStack.findIndex((entry) => entry.id === id);
  if (idx !== -1) {
    modalStack.splice(idx, 1);
  }
  teardownEscapeListenerIfIdle();
}

export function isTopModal(id: string): boolean {
  return getTopModalEntry()?.id === id;
}

export function getModalStackDepth(): number {
  return modalStack.length;
}

export function resetModalStackForTests(): void {
  modalStack.length = 0;
  modalSeq = 0;
  teardownEscapeListenerIfIdle();
}

export interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  closeDisabled?: boolean;
  closeOnBackdropClick?: boolean;
  size?: ModalSize;
  layer?: ModalLayer;
  ariaLabelledBy?: string;
  ariaLabel?: string;
  backdropClassName?: string;
  panelClassName?: string;
  children: ReactNode;
}

export function ModalDialog({
  open,
  onClose,
  closeDisabled = false,
  closeOnBackdropClick = true,
  size = "md",
  layer = "base",
  ariaLabelledBy,
  ariaLabel,
  backdropClassName,
  panelClassName,
  children,
}: ModalDialogProps) {
  const modalId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    registerModalInStack(modalId, layer, closeDisabled, () => {
      onCloseRef.current();
    });
    return () => {
      unregisterModalFromStack(modalId);
    };
  }, [open, modalId, layer, closeDisabled]);

  if (!open) return null;

  const handleBackdropClick = () => {
    if (!closeOnBackdropClick || closeDisabled) return;
    if (!isTopModal(modalId)) return;
    onCloseRef.current();
  };

  return (
    <div
      onClick={handleBackdropClick}
      role="dialog"
      aria-modal="true"
      aria-labelledby={ariaLabelledBy}
      aria-label={ariaLabel}
      className={`fixed inset-0 ${LAYER_Z_CLASS[layer]} bg-[rgba(15,23,42,0.25)] backdrop-blur-[1.5px] flex items-center justify-center p-4 ${
        backdropClassName ?? ""
      }`}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full ${SIZE_MAX_WIDTH_CLASS[size]} bg-white rounded-xl border border-[rgba(15,23,42,0.06)] shadow-[0_20px_48px_-12px_rgba(15,23,42,0.22),0_8px_20px_-8px_rgba(15,23,42,0.10)] overflow-hidden animate-float-in ${
          panelClassName ?? ""
        }`}
      >
        {children}
      </div>
    </div>
  );
}
