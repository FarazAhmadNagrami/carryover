import { afterEach, describe, expect, it, vi } from "vitest";
import { GRAPH_ZOOM_EVENT, installZoomGuard } from "./zoomGuard";

let uninstall = () => {};
afterEach(() => uninstall());

describe("installZoomGuard", () => {
  it("cancels page zoom from pinch / ctrl+wheel but leaves normal scrolling alone", () => {
    uninstall = installZoomGuard();
    const pinch = new WheelEvent("wheel", { ctrlKey: true, deltaY: -10, cancelable: true });
    const scroll = new WheelEvent("wheel", { deltaY: 10, cancelable: true });
    window.dispatchEvent(pinch);
    window.dispatchEvent(scroll);
    expect(pinch.defaultPrevented).toBe(true);
    expect(scroll.defaultPrevented).toBe(false);
  });

  it("turns Ctrl +/-/0 into graph zoom commands instead of page zoom", () => {
    uninstall = installZoomGuard();
    const got: string[] = [];
    const listener = (e: Event) => got.push((e as CustomEvent).detail);
    window.addEventListener(GRAPH_ZOOM_EVENT, listener);
    for (const key of ["=", "+", "-", "0", "a"]) {
      const e = new KeyboardEvent("keydown", { key, ctrlKey: true, cancelable: true });
      window.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(key !== "a");
    }
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "=" })); // no Ctrl: ignored
    window.removeEventListener(GRAPH_ZOOM_EVENT, listener);
    expect(got).toEqual(["in", "in", "out", "fit"]);
  });

  it("can be removed", () => {
    const remove = installZoomGuard();
    remove();
    const pinch = new WheelEvent("wheel", { ctrlKey: true, cancelable: true });
    window.dispatchEvent(pinch);
    expect(pinch.defaultPrevented).toBe(false);
    vi.restoreAllMocks();
  });
});
