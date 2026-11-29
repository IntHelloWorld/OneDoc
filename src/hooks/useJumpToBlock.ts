import { useCallback } from "react";
import { useAppStore } from "../store/useAppStore";

/**
 * Selects a document block (if not already uniquely selected) and scrolls the canvas to it.
 */
export function useJumpToBlock(): (blockId: string) => void {
  const toggleBlockSelection = useAppStore((s) => s.toggleBlockSelection);
  const requestScrollToBlock = useAppStore((s) => s.requestScrollToBlock);

  return useCallback(
    (blockId: string) => {
      const { selectedBlockIds } = useAppStore.getState();
      if (!(selectedBlockIds.length === 1 && selectedBlockIds[0] === blockId)) {
        toggleBlockSelection(blockId, false);
      }
      requestScrollToBlock(blockId);
    },
    [toggleBlockSelection, requestScrollToBlock]
  );
}
