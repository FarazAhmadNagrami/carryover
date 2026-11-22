import { useReactFlow, useViewport } from "@xyflow/react";
import { Maximize, Minus, Plus } from "lucide-react";
import { useEffect } from "react";
import { GRAPH_ZOOM_EVENT, type ZoomCommand } from "@/lib/zoomGuard";

const MIN = 0.05;
const MAX = 2.5;
/** Slider works on a log scale so small zoom levels are as easy to reach as large ones. */
const toSlider = (z: number) => Math.round((Math.log(z / MIN) / Math.log(MAX / MIN)) * 100);
const fromSlider = (v: number) => MIN * Math.pow(MAX / MIN, v / 100);

/**
 * Zoom controls that don't depend on touchpad gestures: buttons, a slider,
 * and Ctrl +/-/0 (forwarded by the zoom guard). Must render inside <ReactFlow>.
 */
export function ZoomBar() {
  const { zoomIn, zoomOut, zoomTo, fitView } = useReactFlow();
  const { zoom } = useViewport();

  useEffect(() => {
    const onZoom = (e: Event) => {
      const cmd = (e as CustomEvent<ZoomCommand>).detail;
      if (cmd === "in") void zoomIn();
      else if (cmd === "out") void zoomOut();
      else void fitView();
    };
    window.addEventListener(GRAPH_ZOOM_EVENT, onZoom);
    return () => window.removeEventListener(GRAPH_ZOOM_EVENT, onZoom);
  }, [zoomIn, zoomOut, fitView]);

  const btn = "flex h-7 w-7 items-center justify-center rounded hover:bg-accent";
  return (
    <div
      className="absolute bottom-4 left-4 z-10 flex items-center gap-1 rounded-md border border-border bg-card px-1.5 py-1 text-xs shadow-sm"
      role="group"
      aria-label="Zoom"
    >
      <button
        className={btn}
        onClick={() => void zoomOut()}
        aria-label="Zoom out"
        title="Zoom out (Ctrl −)"
      >
        <Minus className="h-3.5 w-3.5" />
      </button>
      <input
        type="range"
        aria-label="Zoom level"
        min={0}
        max={100}
        value={toSlider(zoom)}
        onChange={(e) => void zoomTo(fromSlider(Number(e.target.value)))}
        className="w-28 accent-current"
      />
      <button
        className={btn}
        onClick={() => void zoomIn()}
        aria-label="Zoom in"
        title="Zoom in (Ctrl +)"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
      <span className="w-10 text-center tabular-nums text-muted-foreground">{Math.round(zoom * 100)}%</span>
      <button
        className={btn}
        onClick={() => void fitView()}
        aria-label="Fit to screen"
        title="Fit (Ctrl 0)"
      >
        <Maximize className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
