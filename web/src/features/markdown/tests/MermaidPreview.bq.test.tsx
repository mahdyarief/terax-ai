import { render } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({ svg: "<svg></svg>" })),
  },
}));

import { MermaidPreview } from "../MermaidPreview";

describe("MermaidPreview (BQ)", () => {
  it("shows Empty diagram for empty code", async () => {
    const { getByText } = render(() => <MermaidPreview code="   " />);
    await new Promise((r) => setTimeout(r, 50));
    expect(getByText("Empty diagram")).toBeTruthy();
  });

  it("shows error text for invalid diagram", async () => {
    const mermaid = (await import("mermaid")).default as any;
    mermaid.render.mockRejectedValueOnce(new Error("boom"));
    const { getByText } = render(() => <MermaidPreview code="graph TD\nA-->B" />);
    await new Promise((r) => setTimeout(r, 50));
    expect(getByText(/Diagram could not be rendered: boom/)).toBeTruthy();
  });
});
