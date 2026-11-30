import { useEffect, useState } from "react";

/** The width below which the app uses its phone layout (Tailwind's `md`). */
export const NARROW_VIEWPORT_QUERY = "(max-width: 767px)";

/**
 * Reports `read()` at once and again on every `subscribe`d change, and
 * returns the remover. Split out so the wiring can be tested without a DOM.
 */
export function watchNarrowViewport(
  read: () => boolean,
  subscribe: (listener: () => void) => () => void,
  onChange: (narrow: boolean) => void,
): () => void {
  const update = () => onChange(read());
  update();
  return subscribe(update);
}

/**
 * True on a phone-sized viewport. The status bar compacts its items and the
 * sidebar becomes an overlay drawer; the desktop layout is untouched.
 */
export function useNarrowViewport(): boolean {
  const [narrow, setNarrow] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia(NARROW_VIEWPORT_QUERY).matches,
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(NARROW_VIEWPORT_QUERY);
    return watchNarrowViewport(
      () => query.matches,
      (listener) => {
        query.addEventListener("change", listener);
        return () => query.removeEventListener("change", listener);
      },
      setNarrow,
    );
  }, []);

  return narrow;
}
