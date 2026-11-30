import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

interface Props {
  /** Changing this key (e.g. current pathname) automatically resets a caught route error. */
  resetKey?: string;
  children: ReactNode;
}

interface State {
  error?: Error;
}

function isChunkLoadError(error: Error): boolean {
  const text = `${error.name} ${error.message}`;
  return /ChunkLoadError|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(text);
}

/** Catches unexpected render errors so a single broken view never white-screens the studio or client portal. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = {};

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: undefined });
    }
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Intentionally silent in logs to avoid leaking tokens or user content.
  }

  override render() {
    if (!this.state.error) return this.props.children;
    const chunkFailure = isChunkLoadError(this.state.error);
    return (
      <div className="mx-auto my-10 max-w-xl px-5">
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-body">
          <p className="font-medium text-foreground">{chunkFailure ? "This page could not be loaded. Reload to fetch the latest version." : "Something went wrong drawing this page."}</p>
          <div className="flex items-center gap-2">
            {chunkFailure ? (
              <Button type="button" size="compact" variant="secondary" onClick={() => window.location.reload()}>
                Reload
              </Button>
            ) : (
              <>
                <Button type="button" size="compact" variant="secondary" onClick={() => this.setState({ error: undefined })}>
                  Try again
                </Button>
                <Button type="button" size="compact" variant="tertiary" onClick={() => window.location.reload()}>
                  Reload
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }
}
