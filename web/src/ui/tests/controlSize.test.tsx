import { readFileSync } from "node:fs";
import { buttonVariants } from "@/ui/button";
import { CommandInput, commandItemClass } from "@/ui/command";
import { Input } from "@/ui/input";
import { Select } from "@/ui/select";
import { toggleVariants } from "@/ui/toggle";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";

const css = readFileSync("web/src/app/styles/globals.css", "utf8");
const words = (value: string) => value.split(/\s+/);

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
});

function mount(view: () => unknown) {
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(view as never, root);
  return root;
}

describe("standard control size", () => {
  it.each([
    ["default", "h-7"],
    ["sm", "h-7"],
    ["xs", "h-6"],
    ["lg", "h-8"],
    ["icon", "size-7"],
    ["icon-sm", "size-7"],
    ["icon-xs", "size-6"],
    ["icon-lg", "size-8"],
  ] as const)("button %s is %s", (size, height) => {
    const classes = words(buttonVariants({ size }));
    expect(classes).toContain(height);
    expect(classes).toContain("text-xs");
    expect(classes).toContain("rounded-md");
    expect(classes).toContain("hit-area");
    expect(classes).not.toContain("text-sm");
  });

  it.each(["default", "sm"] as const)("toggle %s is 28 px high", (size) => {
    const classes = words(toggleVariants({ size }));
    expect(classes).toContain("h-7");
    expect(classes).toContain("text-xs");
    expect(classes).not.toContain("text-sm");
  });

  it("gives fields the height of the buttons beside them", () => {
    const root = mount(() => (
      <>
        <Input />
        <CommandInput />
        <Select
          label="Size"
          value="a"
          options={[{ value: "a", label: "A" }]}
          onChange={() => {}}
        />
      </>
    ));
    const fields = [...root.querySelectorAll("input")];
    const select = root.querySelector("button");
    expect(fields).toHaveLength(2);
    expect(fields[0].classList).toContain("h-7");
    expect(fields[1].parentElement?.classList).toContain("h-7");
    expect(select?.classList).toContain("h-7");
    expect(select?.classList).toContain("text-xs");
    for (const field of fields) {
      expect(field.classList).toContain("text-xs");
      // Below 16 px iOS zooms in when a field gets the focus.
      expect(field.classList).toContain("pointer-coarse:text-base");
    }
    expect(words(commandItemClass)).toContain("text-xs");
  });

  it("widens only the touch area, and only for a coarse pointer", () => {
    const area = css.match(/@utility hit-area \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(area).toContain("@media (pointer: coarse)");
    expect(area).toContain("&::after");
    expect(area).toContain("max(100%, var(--hit-width, 44px))");
    expect(area).toContain("max(100%, var(--hit-height, 44px))");
  });
});
