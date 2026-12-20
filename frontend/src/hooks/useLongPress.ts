import { useCallback, useEffect, useRef } from "react";

const HOLD_MS = 500;
const MOVE_TOLERANCE_PX = 10;

export interface LongPressHandlers {
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerUp: () => void;
  onPointerLeave: () => void;
  onPointerCancel: () => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onClickCapture: (e: React.MouseEvent) => void;
}

/**
 * Hold (500 ms) or right-click → `onLongPress`, like HA's "hold for more-info".
 * The click that follows a completed hold is swallowed so a toggle card does
 * not also toggle. With `onLongPress` undefined all handlers are no-ops.
 */
export function useLongPress(onLongPress: (() => void) | undefined): LongPressHandlers {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fired = useRef(false);
  const origin = useRef<{ x: number; y: number } | null>(null);

  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    origin.current = null;
  }, []);

  useEffect(() => clear, [clear]);

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      fired.current = false;
      if (!onLongPress || (e.pointerType === "mouse" && e.button !== 0)) return;
      origin.current = { x: e.clientX, y: e.clientY };
      timer.current = setTimeout(() => {
        fired.current = true;
        timer.current = null;
        onLongPress();
      }, HOLD_MS);
    },
    [onLongPress],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const o = origin.current;
      if (o && Math.hypot(e.clientX - o.x, e.clientY - o.y) > MOVE_TOLERANCE_PX) clear();
    },
    [clear],
  );

  const onContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (!onLongPress) return;
      e.preventDefault();
      clear();
      // Touch devices fire contextmenu on hold too; avoid opening twice.
      if (!fired.current) onLongPress();
      fired.current = true;
    },
    [onLongPress, clear],
  );

  const onClickCapture = useCallback((e: React.MouseEvent) => {
    if (fired.current) {
      e.stopPropagation();
      e.preventDefault();
      fired.current = false;
    }
  }, []);

  return {
    onPointerDown,
    onPointerUp: clear,
    onPointerLeave: clear,
    onPointerCancel: clear,
    onPointerMove,
    onContextMenu,
    onClickCapture,
  };
}
