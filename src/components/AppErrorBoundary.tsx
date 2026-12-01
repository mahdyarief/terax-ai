import { Component, type ErrorInfo, type ReactNode } from "react";
import { reportUncaught } from "@/lib/reportError";
import { tabErrorMessage } from "./TabErrorBoundary";

type State = { error?: string };

/**
 * The last boundary. React unmounts the whole tree when a render error escapes
 * every other boundary, which leaves a blank window with no message. This one
 * says what failed and offers a reload; terminals keep running natively and
 * come back with the page.
 */
export class AppErrorBoundary extends Component<
  { children?: ReactNode },
  State
> {
  state: State = {};

  static getDerivedStateFromError(error: unknown): State {
    return { error: tabErrorMessage(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    reportUncaught(
      `render${(info.componentStack ?? "").split("\n").slice(0, 4).join(" <")}`,
      error,
    );
  }

  render(): ReactNode {
    const { error } = this.state;
    if (error == null) return this.props.children;

    return (
      <div
        role="alert"
        className="flex h-dvh flex-col items-center justify-center gap-3 bg-background px-6 text-center text-foreground"
      >
        <div className="max-w-md text-sm">
          <p className="font-medium">Terax hit an error and stopped drawing</p>
          <p className="mt-1 break-words text-xs text-muted-foreground">
            {error}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Your terminals are still running. Reloading brings them back.
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-md border border-border bg-accent px-3 py-1 text-xs text-accent-foreground hover:bg-accent/80"
        >
          Reload
        </button>
      </div>
    );
  }
}
