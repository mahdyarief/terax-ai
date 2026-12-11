import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { clampZoom, fitScale, type Size, stepZoom, wheelZoom } from "./zoomPan";

export type ZoomPan = ReturnType<typeof useZoomPan>;

/**
 * Zoom and pan for a picture in a scrolling viewport. Ctrl/Cmd+wheel (a
 * trackpad pinch arrives as one) and a two-finger pinch zoom around the
 * pointer; dragging with the mouse pans, a finger pans natively. Starts
 * fitted, and fits again when `resetKey` changes.
 *
 * `inset` is the padding around the content, kept out of the fitted size.
 */
export function useZoomPan(
  natural: Size | null,
  resetKey: unknown,
  inset: Size,
) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [box, setBox] = useState<Size>({ width: 0, height: 0 });

  // biome-ignore lint/correctness/useExhaustiveDependencies: refit on a new file only.
  useEffect(() => setZoom("fit"), [resetKey]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const measure = () => {
      const width = viewport.clientWidth - inset.width;
      const height = viewport.clientHeight - inset.height;
      setBox((previous) =>
        previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    measure();
    return () => observer.disconnect();
  }, [inset.width, inset.height]);

  const scale = zoom === "fit" ? fitScale(box, natural) : zoom;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  /** The screen point to keep under the same spot of the content. */
  const anchorRef = useRef<{
    x: number;
    y: number;
    relX: number;
    relY: number;
  } | null>(null);

  const zoomTo = useCallback((next: number, at?: { x: number; y: number }) => {
    const content = contentRef.current;
    const viewport = viewportRef.current;
    if (content && viewport) {
      const rect = content.getBoundingClientRect();
      const view = viewport.getBoundingClientRect();
      const x = at?.x ?? view.left + view.width / 2;
      const y = at?.y ?? view.top + view.height / 2;
      anchorRef.current = {
        x,
        y,
        relX: rect.width ? (x - rect.left) / rect.width : 0.5,
        relY: rect.height ? (y - rect.top) / rect.height : 0.5,
      };
    }
    setZoom(clampZoom(next));
  }, []);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    anchorRef.current = null;
    const content = contentRef.current;
    const viewport = viewportRef.current;
    if (!anchor || !content || !viewport) return;
    const rect = content.getBoundingClientRect();
    viewport.scrollLeft += rect.left + anchor.relX * rect.width - anchor.x;
    viewport.scrollTop += rect.top + anchor.relY * rect.height - anchor.y;
  }, [scale]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let pinch: { distance: number; zoom: number } | null = null;
    let drag: { x: number; y: number; left: number; top: number } | null = null;
    const spread = (touches: TouchList) =>
      Math.hypot(
        touches[0].clientX - touches[1].clientX,
        touches[0].clientY - touches[1].clientY,
      );

    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const dy = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      zoomTo(wheelZoom(scaleRef.current, dy), {
        x: event.clientX,
        y: event.clientY,
      });
    };
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length === 2) {
        pinch = { distance: spread(event.touches), zoom: scaleRef.current };
      }
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!pinch || event.touches.length !== 2 || !pinch.distance) return;
      event.preventDefault();
      const [a, b] = [event.touches[0], event.touches[1]];
      zoomTo((pinch.zoom * spread(event.touches)) / pinch.distance, {
        x: (a.clientX + b.clientX) / 2,
        y: (a.clientY + b.clientY) / 2,
      });
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (event.touches.length < 2) pinch = null;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || event.button !== 0) return;
      drag = {
        x: event.clientX,
        y: event.clientY,
        left: viewport.scrollLeft,
        top: viewport.scrollTop,
      };
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!drag) return;
      viewport.scrollLeft = drag.left - (event.clientX - drag.x);
      viewport.scrollTop = drag.top - (event.clientY - drag.y);
    };
    const onPointerUp = () => {
      drag = null;
    };

    viewport.addEventListener("wheel", onWheel, { passive: false });
    viewport.addEventListener("touchstart", onTouchStart, { passive: true });
    viewport.addEventListener("touchmove", onTouchMove, { passive: false });
    viewport.addEventListener("touchend", onTouchEnd);
    viewport.addEventListener("touchcancel", onTouchEnd);
    viewport.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      viewport.removeEventListener("wheel", onWheel);
      viewport.removeEventListener("touchstart", onTouchStart);
      viewport.removeEventListener("touchmove", onTouchMove);
      viewport.removeEventListener("touchend", onTouchEnd);
      viewport.removeEventListener("touchcancel", onTouchEnd);
      viewport.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, [zoomTo]);

  return {
    viewportRef,
    contentRef,
    scale,
    fitted: zoom === "fit",
    /** The content's drawn size, once its natural size is known. */
    size: natural
      ? { width: natural.width * scale, height: natural.height * scale }
      : null,
    fit: () => setZoom("fit"),
    actual: () => zoomTo(1),
    zoomIn: () => zoomTo(stepZoom(scaleRef.current, 1)),
    zoomOut: () => zoomTo(stepZoom(scaleRef.current, -1)),
    /** Double-click: fitted goes to actual size at the pointer, else fits. */
    toggle: (at: { x: number; y: number }) =>
      zoom === "fit" ? zoomTo(1, at) : setZoom("fit"),
  };
}
