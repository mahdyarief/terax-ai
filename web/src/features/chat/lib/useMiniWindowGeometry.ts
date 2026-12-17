import {
  applyDrag,
  applyResize,
  clampGeom,
  defaultGeom,
  type Geom,
  type ResizeDir,
  type Viewport,
} from "./miniWindowGeometry";

const STORE_KEY = "terax-ui-mini-window-geom";

const viewport = (): Viewport => ({ vw: window.innerWidth, vh: window.innerHeight });

function loadGeom(): Geom | null {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<Geom>;
    if (
      typeof p.x === "number" &&
      typeof p.y === "number" &&
      typeof p.w === "number" &&
      typeof p.h === "number"
    ) {
      return { x: p.x, y: p.y, w: p.w, h: p.h };
    }
  } catch {
    // corrupt entry — fall back to default placement
  }
  return null;
}

function saveGeom(g: Geom) {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(g));
  } catch {
    // private mode / quota — geometry just won't persist
  }
}

type Compute = (start: Geom, dx: number, dy: number, vp: Viewport) => Geom;

export function useMiniWindowGeometry() {
  let refEl: HTMLDivElement | null = null;
  let geom: Geom = { x: 0, y: 0, w: 0, h: 0 };
  let frame = 0;
  let pending: Geom | null = null;
  let initialized = false;
  let resizeHandler: (() => void) | null = null;

  const flush = () => {
    frame = 0;
    const el = refEl;
    const g = pending;
    if (!el || !g) return;
    el.style.left = `${g.x}px`;
    el.style.top = `${g.y}px`;
    el.style.width = `${g.w}px`;
    el.style.height = `${g.h}px`;
  };

  const write = (g: Geom) => {
    geom = g;
    pending = g;
    if (frame === 0) frame = requestAnimationFrame(flush);
  };

  const applyStyle = (g: Geom) => {
    geom = g;
    pending = g;
    const el = refEl;
    if (el) {
      el.style.left = `${g.x}px`;
      el.style.top = `${g.y}px`;
      el.style.width = `${g.w}px`;
      el.style.height = `${g.h}px`;
    }
  };

  const init = () => {
    if (initialized || !refEl) return;
    initialized = true;
    const g = clampGeom(loadGeom() ?? defaultGeom(viewport()), viewport());
    applyStyle(g);
    resizeHandler = () => write(clampGeom(geom, viewport()));
    window.addEventListener("resize", resizeHandler);
  };

  const ref = (el: HTMLDivElement | null) => {
    refEl = el;
    if (el) init();
  };

  const beginGesture = (
    e: PointerEvent,
    compute: Compute,
    threshold: number,
  ) => {
    const el = (e.currentTarget as HTMLElement) ?? refEl;
    if (!el) return;
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    const start = geom;
    let armed = threshold <= 0;
    if (armed) {
      e.preventDefault();
      el.setPointerCapture?.(pointerId);
      document.body.style.userSelect = "none";
    }

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!armed) {
        if (Math.abs(dx) < threshold && Math.abs(dy) < threshold) return;
        armed = true;
        el.setPointerCapture?.(pointerId);
        document.body.style.userSelect = "none";
      }
      write(compute(start, dx, dy, viewport()));
    };
    const onUp = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      if (!armed) return;
      el.releasePointerCapture?.(pointerId);
      document.body.style.userSelect = "";
      saveGeom(geom);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
  };

  const onHeaderPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (
      target.closest?.(
        "button, input, select, textarea, a, [role], [data-no-drag]",
      )
    )
      return;
    beginGesture(e, applyDrag, 4);
  };

  const startResize =
    (dir: ResizeDir) => (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      beginGesture(e, (start, dx, dy, vp) => applyResize(start, dir, dx, dy, vp), 0);
    };

  return { ref, onHeaderPointerDown, startResize };
}