// The ranges are in the CSS too (`.split-chat`, `#orca-list`, `#todo-side`).
const KEY_STEP = 0.02;

interface Axis {
  min: number;
  max: number;
  ratio: number;
  property: string;
  format: (ratio: number) => string;
}

export interface SplitOptions {
  side?: "left" | "right";
  min?: number;
  max?: number;
  initial?: number;
  property?: string;
  // The plain ratio is for CSS that uses it as a flex-grow.
  plain?: boolean;
  // Its property carries the plain ratio, which the CSS uses as a flex-grow, so no height has to be known.
  lying?: { min?: number; max?: number; initial?: number; property?: string };
}

export interface SplitHandle {
  lie: (on: boolean) => void;
}

export function initSplit(main: HTMLElement, split: HTMLElement, { side = "right", min = 1 / 3, max = 1 / 2, initial = min, property = "--chat-w", plain = false, lying }: SplitOptions = {}): SplitHandle {
  const standing: Axis = { min, max, ratio: initial, property, format: plain ? String : (r) => `${r * 100}%` };
  const lyingMin = lying?.min ?? 0.3;
  const flat: Axis | null = lying ? { min: lyingMin, max: lying.max ?? 0.45, ratio: lying.initial ?? lyingMin, property: lying.property ?? "--chat-h", format: String } : null;
  let axis = standing;
  let vertical = false;
  const ratioAt = (box: DOMRect, x: number, y: number) => {
    if (vertical) return (side === "right" ? box.bottom - y : y - box.top) / box.height;
    return (side === "right" ? box.right - x : x - box.left) / box.width;
  };

  function setRatio(next: number) {
    axis.ratio = Math.min(axis.max, Math.max(axis.min, next));
    main.style.setProperty(axis.property, axis.format(axis.ratio));
    split.setAttribute("aria-valuenow", String(Math.round(axis.ratio * 100)));
  }

  setRatio(axis.ratio);
  // The divider is dragged with pointer events on the document, so the drag goes on when the pointer leaves it.
  split.onpointerdown = (down) => {
    if (down.button !== 0) return;
    down.preventDefault();
    const pointer = down.pointerId;
    main.classList.add("dragging");
    main.classList.toggle("dragging-row", vertical);
    // The box is read once; the writes of a drag are gathered into one per animation frame.
    const box = (split.parentElement ?? main).getBoundingClientRect();
    let pending: number | null = null;
    let frame = 0;
    const flush = () => {
      frame = 0;
      if (pending !== null) setRatio(pending);
      pending = null;
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      pending = ratioAt(box, e.clientX, e.clientY);
      if (!frame) frame = requestAnimationFrame(flush);
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      cancelAnimationFrame(frame);
      flush();
      main.classList.remove("dragging", "dragging-row");
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", end, true);
      document.removeEventListener("pointercancel", end, true);
    };
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", end, true);
    document.addEventListener("pointercancel", end, true);
  };
  split.onkeydown = (e) => {
    const [widen, narrow] = vertical ? (side === "right" ? ["ArrowUp", "ArrowDown"] : ["ArrowDown", "ArrowUp"]) : side === "right" ? ["ArrowLeft", "ArrowRight"] : ["ArrowRight", "ArrowLeft"];
    if (e.key !== widen && e.key !== narrow) return;
    e.preventDefault();
    setRatio(axis.ratio + (e.key === widen ? KEY_STEP : -KEY_STEP));
  };
  return {
    lie(on) {
      if (!flat || on === vertical) return;
      vertical = on;
      axis = on ? flat : standing;
      split.setAttribute("aria-orientation", on ? "horizontal" : "vertical");
      split.setAttribute("aria-valuemin", String(Math.round(axis.min * 100)));
      split.setAttribute("aria-valuemax", String(Math.round(axis.max * 100)));
      setRatio(axis.ratio);
    },
  };
}
