import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, Check, Copy, RotateCcw } from "lucide-react";
import { cn, copyToClipboard } from "../lib/utils";

export interface ErrorBoundaryProps {
  children?: ReactNode;
  /** Visual layout scope: full-window root or embedded side pane (e.g. Workbench). */
  scope?: "app" | "pane";
  title?: string;
  description?: string;
  /**
   * Optional dependency keys (e.g. `[workbenchTab, threadId, effectiveCwd]`).
   * Changing any key while in an error state automatically clears the error.
   */
  resetKeys?: readonly unknown[];
  onReset?: () => void;
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
  onError?: (error: Error, info: ErrorInfo) => void;
}

export interface ErrorBoundaryState {
  error: Error | null;
  componentStack: string | null;
  copied: boolean;
}

export function normalizeCaughtError(error: unknown): Error {
  if (error instanceof Error) return error;
  const text = typeof error === "string" ? error : String(error ?? "");
  return new Error(text.trim() || "发生了未预期的渲染错误");
}

export function formatErrorDetails(error: Error, componentStack?: string | null): string {
  const parts: string[] = [];
  const header = error.name && error.message ? `${error.name}: ${error.message}` : error.message || String(error);
  parts.push(header);
  if (error.stack && error.stack.trim() !== header) {
    parts.push(error.stack.trim());
  }
  if (componentStack?.trim()) {
    parts.push(`Component Stack:\n${componentStack.trim()}`);
  }
  return parts.join("\n\n");
}

function areResetKeysEqual(
  prev?: readonly unknown[],
  next?: readonly unknown[],
): boolean {
  if (prev === next) return true;
  if (!prev || !next || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return false;
  }
  return true;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;
  private unmounted = false;

  override state: ErrorBoundaryState = {
    error: null,
    componentStack: null,
    copied: false,
  };

  static getDerivedStateFromError(error: unknown): Pick<ErrorBoundaryState, "error" | "copied"> {
    return {
      error: normalizeCaughtError(error),
      copied: false,
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    const normalized = normalizeCaughtError(error);
    const componentStack = info.componentStack?.trim() || null;
    this.setState({ error: normalized, componentStack });
    if (this.props.onError) {
      this.props.onError(normalized, info);
    } else {
      console.error("[ErrorBoundary]", normalized, componentStack);
    }
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (
      this.state.error !== null &&
      !areResetKeysEqual(prevProps.resetKeys, this.props.resetKeys)
    ) {
      this.clearErrorState();
    }
  }

  override componentWillUnmount(): void {
    this.unmounted = true;
    if (this.copiedTimer !== null) {
      clearTimeout(this.copiedTimer);
      this.copiedTimer = null;
    }
  }

  private clearErrorState(): void {
    if (this.copiedTimer !== null) {
      clearTimeout(this.copiedTimer);
      this.copiedTimer = null;
    }
    this.setState({ error: null, componentStack: null, copied: false });
  }

  reset = (): void => {
    this.clearErrorState();
    this.props.onReset?.();
  };

  private handleCopyDetails = (): void => {
    const { error, componentStack } = this.state;
    if (!error) return;
    const capturedError = error;
    const details = formatErrorDetails(error, componentStack);
    void copyToClipboard(details).then((ok) => {
      if (!ok || this.unmounted || this.state.error !== capturedError) return;
      this.setState({ copied: true });
      if (this.copiedTimer !== null) clearTimeout(this.copiedTimer);
      this.copiedTimer = setTimeout(() => {
        this.copiedTimer = null;
        if (!this.unmounted && this.state.error === capturedError) {
          this.setState({ copied: false });
        }
      }, 1800);
    });
  };

  private handleSecondaryAction = (): void => {
    this.clearErrorState();
    this.props.onSecondaryAction?.();
  };

  override render(): ReactNode {
    const { error, componentStack, copied } = this.state;
    if (!error) {
      return this.props.children;
    }

    const scope = this.props.scope ?? "pane";
    const title =
      this.props.title ??
      (scope === "app" ? "应用界面遇到意外错误" : "面板渲染遇到异常");
    const description =
      this.props.description ??
      (scope === "app"
        ? "界面渲染发生异常，已阻止白屏崩溃。你可以尝试恢复视图或重新加载窗口。"
        : "当前视图渲染失败，其他区域不受影响。你可以尝试恢复或切换到其他标签。");
    const detailsText = formatErrorDetails(error, componentStack);
    const errorSummary = error.message?.trim() || "发生了未预期的渲染错误";

    return (
      <div
        role="alert"
        aria-live="assertive"
        className={cn(
          "flex flex-col items-center justify-center bg-white text-center",
          scope === "app"
            ? "h-screen w-screen p-8"
            : "h-full min-h-0 w-[420px] max-w-full border-l border-zinc-200/70 p-6",
        )}
      >
        <div className="w-full max-w-md rounded-2xl border border-zinc-200/80 bg-zinc-50/60 p-5 shadow-card">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-rose-50 text-rose-600 ring-1 ring-rose-200/80 ring-inset">
            <AlertTriangle className="h-5 w-5" />
          </div>

          <h2 className="mt-3 text-[14.5px] font-semibold text-zinc-900">{title}</h2>
          <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">{description}</p>

          <div className="mt-3 rounded-lg border border-rose-200/70 bg-white px-3 py-2 text-left font-mono text-[11.5px] break-words text-rose-700">
            {errorSummary}
          </div>

          <details className="mt-2.5 text-left">
            <summary className="cursor-pointer text-[11.5px] font-medium text-zinc-500 select-none hover:text-zinc-800">
              查看错误详情
            </summary>
            <pre className="mt-1.5 max-h-40 overflow-auto rounded-lg border border-zinc-200/70 bg-white p-2.5 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap break-words text-zinc-600">
              {detailsText}
            </pre>
          </details>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              data-error-boundary-action="reset"
              onClick={this.reset}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white shadow-card transition-colors hover:bg-zinc-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>尝试恢复</span>
            </button>

            <button
              type="button"
              data-error-boundary-action="copy"
              onClick={this.handleCopyDetails}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 hover:text-zinc-950"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>{copied ? "已复制详情" : "复制详情"}</span>
            </button>

            {this.props.secondaryActionLabel && this.props.onSecondaryAction && (
              <button
                type="button"
                data-error-boundary-action="secondary"
                onClick={this.handleSecondaryAction}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-50 hover:text-zinc-900"
              >
                <span>{this.props.secondaryActionLabel}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
