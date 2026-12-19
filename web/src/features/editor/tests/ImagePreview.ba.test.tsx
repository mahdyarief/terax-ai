import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { ImagePreview } from "@/features/editor/ImagePreview";

afterEach(() => cleanup());

const SVG = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>';

it("toggles Grid aria-pressed", async () => {
  const view = render(() => <ImagePreview src={SVG} name="a.svg" />);
  const grid = Array.from(view.container.querySelectorAll('button')).find(b => b.textContent === 'Grid')!;
  expect(grid.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(grid);
  await vi.waitFor(() => expect(grid.getAttribute("aria-pressed")).toBe("false"));
  fireEvent.click(grid);
  await vi.waitFor(() => expect(grid.getAttribute("aria-pressed")).toBe("true"));
});

it("resets zoom to fit when the image name changes", async () => {
  const [name, setName] = createSignal("a.svg");
  const view = render(() => <ImagePreview src={SVG} name={name()} />);
  const fit = () => Array.from(view.container.querySelectorAll('button')).find(b => b.textContent === 'Fit')!;
  const actual = () => Array.from(view.container.querySelectorAll('button')).find(b => b.title === 'Show at actual size')!
  expect(fit().getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(actual());
  await vi.waitFor(() => expect(fit().getAttribute("aria-pressed")).toBe("false"));
  setName("b.svg");
  await vi.waitFor(() => expect(fit().getAttribute("aria-pressed")).toBe("true"));
});
