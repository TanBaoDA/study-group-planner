import { useEffect, useRef, type RefObject } from "react";
import { edgeScrollSpeed } from "../planner";

type Insets = { top?: number; left?: number };
export type EdgeScroll = {
  /** A drag started inside the box. */
  begin: () => void;
  /** The pointer moved (call from a window `pointermove` while dragging). */
  track: (x: number, y: number) => void;
  /** The drag ended or was cancelled. */
  end: () => void;
};

/**
 * Lets a drag reach past what a scroll box shows. While dragging near or past an edge the box
 * scrolls by itself; after every move or scroll (auto or mouse wheel) `follow` gets the pointer
 * position kept inside the visible area, so the drag can extend to whatever is under it now.
 * `insets` reserves sticky headers (top) and sticky label columns (left); `maxSpeed` caps the
 * auto-scroll in px per frame (lower for small boxes, so it doesn't overshoot).
 */
export function useEdgeScroll(
  ref: RefObject<HTMLElement | null>,
  follow: (x: number, y: number) => void,
  { insets, maxSpeed = 20 }: { insets?: (box: HTMLElement) => Insets; maxSpeed?: number } = {},
): EdgeScroll {
  const latest = useRef({ follow, insets, maxSpeed });
  latest.current = { follow, insets, maxSpeed };
  const state = useRef({ active: false, pointer: null as { x: number; y: number } | null, frame: 0 });

  const api = useRef<EdgeScroll & { followPointer: () => void } | null>(null);
  if (!api.current) {
    const area = (box: HTMLElement) => {
      const rect = box.getBoundingClientRect();
      const { top = 0, left = 0 } = latest.current.insets?.(box) ?? {};
      const x0 = rect.left + box.clientLeft;
      const y0 = rect.top + box.clientTop;
      return { left: x0 + left, top: y0 + top, right: x0 + box.clientWidth, bottom: y0 + box.clientHeight };
    };
    const followPointer = () => {
      const box = ref.current;
      const p = state.current.pointer;
      if (!box || !p || !state.current.active) return;
      const a = area(box);
      latest.current.follow(
        Math.min(Math.max(p.x, a.left + 2), a.right - 2),
        Math.min(Math.max(p.y, a.top + 2), a.bottom - 2),
      );
    };
    const tick = () => {
      const s = state.current;
      if (!s.active) return;
      const box = ref.current;
      // Only scroll once the pointer has moved, so a long press near the edge stays a click.
      if (box && s.pointer) {
        const a = area(box);
        const { maxSpeed: cap } = latest.current;
        const dx = edgeScrollSpeed(s.pointer.x, a.left, a.right, undefined, cap);
        const dy = edgeScrollSpeed(s.pointer.y, a.top, a.bottom, undefined, cap);
        if (dx || dy) box.scrollBy(dx, dy);
      }
      s.frame = requestAnimationFrame(tick);
    };
    api.current = {
      followPointer,
      begin() {
        const s = state.current;
        cancelAnimationFrame(s.frame);
        s.active = true;
        s.pointer = null;
        s.frame = requestAnimationFrame(tick);
      },
      track(x, y) {
        if (!state.current.active) return;
        state.current.pointer = { x, y };
        followPointer();
      },
      end() {
        const s = state.current;
        s.active = false;
        s.pointer = null;
        cancelAnimationFrame(s.frame);
      },
    };
  }

  useEffect(() => {
    const box = ref.current;
    const current = api.current!;
    if (!box) return;
    box.addEventListener("scroll", current.followPointer);
    return () => {
      box.removeEventListener("scroll", current.followPointer);
      current.end();
    };
  }, [ref]);

  return api.current;
}
