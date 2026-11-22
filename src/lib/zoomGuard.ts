/**
 * The desktop window allows pinch gestures so they reach the memory graph
 * (WebView2 drops them entirely otherwise). The side effect is that pinch,
 * Ctrl+wheel and Ctrl +/-/0 would zoom the whole app UI, so this guard cancels
 * page zoom everywhere and forwards the keyboard shortcuts to the graph.
 *
 * The graph's own handlers run before this (they are on the canvas, this is on
 * the window), so they still see every event and zoom the canvas.
 */
export const GRAPH_ZOOM_EVENT = "carryover:zoom";
export type ZoomCommand = "in" | "out" | "fit";

const KEYS: Record<string, ZoomCommand> = { "+": "in", "=": "in", "-": "out", _: "out", "0": "fit" };

export function installZoomGuard(target: Window = window): () => void {
  const onWheel = (e: WheelEvent) => {
    // Touchpad pinch arrives as ctrl+wheel. Never let it zoom the page.
    if (e.ctrlKey) e.preventDefault();
  };
  const onKey = (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const cmd = KEYS[e.key];
    if (!cmd) return;
    e.preventDefault();
    target.dispatchEvent(new CustomEvent<ZoomCommand>(GRAPH_ZOOM_EVENT, { detail: cmd }));
  };
  target.addEventListener("wheel", onWheel, { passive: false });
  target.addEventListener("keydown", onKey);
  return () => {
    target.removeEventListener("wheel", onWheel);
    target.removeEventListener("keydown", onKey);
  };
}
