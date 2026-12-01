import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { describeError } from "@/lib/reportError";
import { AppErrorBoundary } from "./AppErrorBoundary";

describe("AppErrorBoundary", () => {
  it("shows the cause and a reload instead of a blank window", () => {
    const boundary = new AppErrorBoundary({});
    boundary.state = AppErrorBoundary.getDerivedStateFromError(
      new Error("explorer row crashed"),
    );
    const html = renderToStaticMarkup(boundary.render());

    expect(html).toContain("explorer row crashed");
    expect(html).toContain("Reload");
    expect(html).toContain('role="alert"');
  });

  it("renders the app untouched when nothing failed", () => {
    const html = renderToStaticMarkup(
      createElement(AppErrorBoundary, null, createElement("div", null, "app")),
    );
    expect(html).toBe("<div>app</div>");
  });
});

describe("describeError", () => {
  it("keeps the message and the first stack frames on one line", () => {
    const error = new Error("boom");
    error.stack = "Error: boom\n    at a (x.js:1:1)\n    at b (y.js:2:2)";
    expect(describeError(error)).toBe(
      "boom @ at a (x.js:1:1) | at b (y.js:2:2)",
    );
    expect(describeError("plain")).toBe("plain");
  });
});
