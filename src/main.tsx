import {
  Component,
  StrictMode,
  type ErrorInfo,
  type ReactElement,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";

const _THEME_STORAGE_KEY = "bioassay-lod-fitter:theme";
const _LEGACY_THEME_STORAGE_KEY = "app-theme";

interface _ErrorBoundaryProps {
  children: ReactNode;
}

interface _ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Root React ErrorBoundary preventing uncaught render or lifecycle exceptions
 * from white-screening the application, with safe workspace reset recovery.
 */
class _RootErrorBoundary extends Component<
  _ErrorBoundaryProps,
  _ErrorBoundaryState
> {
  constructor(props: _ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: "",
    };
  }

  static getDerivedStateFromError(error: unknown): _ErrorBoundaryState {
    const errorMessage =
      error instanceof Error && error.message
        ? error.message
        : "An unexpected runtime error occurred while rendering the workspace.";
    return {
      hasError: true,
      errorMessage,
    };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error("Bioassay LOD Fitter caught an unexpected error:", error, errorInfo);
  }

  private handleResetWorkspace = (): void => {
    try {
      window.localStorage.removeItem(_THEME_STORAGE_KEY);
      window.localStorage.removeItem(_LEGACY_THEME_STORAGE_KEY);
    } catch {
      // Ignore storage access errors in sandboxed or restricted browser contexts
    }
    window.location.reload();
  };

  private handleTryRecover = (): void => {
    this.setState({ hasError: false, errorMessage: "" });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
          backgroundColor: "var(--crust, #0f1117)",
          color: "var(--text, #f8fafc)",
          fontFamily:
            "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
        }}
      >
        <div
          style={{
            maxWidth: "480px",
            width: "100%",
            padding: "28px",
            borderRadius: "16px",
            backgroundColor: "var(--base, #141824)",
            border: "1px solid var(--border-subtle, rgba(255, 255, 255, 0.12))",
            boxShadow: "0 18px 40px rgba(0, 0, 0, 0.28)",
          }}
        >
          <h1
            style={{
              margin: "0 0 10px 0",
              fontSize: "1.2rem",
              fontWeight: 700,
              color: "var(--red, #f43f5e)",
            }}
          >
            Something went wrong
          </h1>
          <p
            style={{
              margin: "0 0 14px 0",
              fontSize: "0.9rem",
              lineHeight: 1.55,
              color: "var(--subtext1, #cbd5e1)",
            }}
          >
            Bioassay LOD Fitter encountered an unexpected error and paused
            rendering to protect your session.
          </p>
          <pre
            style={{
              margin: "0 0 20px 0",
              padding: "12px",
              borderRadius: "10px",
              backgroundColor: "var(--surface0, #1a2030)",
              border: "1px solid var(--border-subtle, rgba(255, 255, 255, 0.1))",
              color: "var(--text, #f8fafc)",
              fontSize: "0.8rem",
              lineHeight: 1.45,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              overflowX: "auto",
            }}
          >
            {this.state.errorMessage}
          </pre>
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={this.handleResetWorkspace}
              style={{
                padding: "9px 18px",
                borderRadius: "9999px",
                border: "none",
                backgroundColor: "var(--indigo, #6366f1)",
                color: "#ffffff",
                fontWeight: 600,
                fontSize: "0.86rem",
                cursor: "pointer",
              }}
            >
              Reset Workspace
            </button>
            <button
              type="button"
              onClick={this.handleTryRecover}
              style={{
                padding: "9px 16px",
                borderRadius: "9999px",
                border:
                  "1px solid var(--border-hover, rgba(255, 255, 255, 0.18))",
                backgroundColor: "transparent",
                color: "var(--text, #f8fafc)",
                fontWeight: 600,
                fontSize: "0.86rem",
                cursor: "pointer",
              }}
            >
              Try Again
            </button>
          </div>
        </div>
      </div>
    );
  }
}

function _renderApp(): ReactElement {
  return (
    <StrictMode>
      <_RootErrorBoundary>
        <App />
      </_RootErrorBoundary>
    </StrictMode>
  );
}

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(_renderApp());
}
