type MermaidTheme = "dark" | "default";

let seq = 0;

/** Renders Mermaid source to an SVG string, in strict mode (sanitized labels, no click handlers). */
export async function renderMermaid(
  code: string,
  theme: MermaidTheme,
  options: Record<string, unknown> = {},
): Promise<string> {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme,
    ...options,
  });
  const id = `terax-mermaid-${++seq}`;
  try {
    return (await mermaid.render(id, code)).svg;
  } catch (error) {
    // A failed render can leave its scratch element behind.
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
    throw error;
  }
}

export function mermaidTheme(): MermaidTheme {
  return document.documentElement.classList.contains("dark")
    ? "dark"
    : "default";
}
