import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ErrorBoundary,
  formatErrorDetails,
  normalizeCaughtError,
  type ErrorBoundaryProps,
  type ErrorBoundaryState,
} from "../src/components/ErrorBoundary";
import * as utils from "../src/lib/utils";

type AnyElement = ReactElement<Record<string, unknown>>;

function findElement(
  node: ReactNode,
  predicate: (el: AnyElement) => boolean,
): AnyElement | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findElement(child, predicate);
      if (hit) return hit;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const el = node as AnyElement;
  if (predicate(el)) return el;
  return findElement(el.props.children as ReactNode, predicate);
}

function createMountedBoundary(props: ErrorBoundaryProps): ErrorBoundary {
  const boundary = new ErrorBoundary(props);
  // Mirror React's synchronous setState merge for deterministic lifecycle testing in Node.
  boundary.setState = ((
    updater:
      | Partial<ErrorBoundaryState>
      | ((prev: Readonly<ErrorBoundaryState>, currentProps: Readonly<ErrorBoundaryProps>) => Partial<ErrorBoundaryState> | null)
      | null,
    callback?: () => void,
  ) => {
    const patch =
      typeof updater === "function" ? updater(boundary.state, boundary.props) : updater;
    if (patch) {
      boundary.state = { ...boundary.state, ...patch };
    }
    callback?.();
  }) as ErrorBoundary["setState"];
  return boundary;
}

describe("ErrorBoundary", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("renders children untouched when healthy", () => {
    const html = renderToStaticMarkup(
      createElement(
        ErrorBoundary,
        { scope: "pane" },
        createElement("div", { "data-testid": "healthy" }, "Workbench content"),
      ),
    );
    expect(html).toContain("Workbench content");
    expect(html).not.toContain('role="alert"');
  });

  it("normalizes Error and non-Error thrown values cleanly", () => {
    const err = new Error("render boom");
    expect(normalizeCaughtError(err)).toBe(err);
    expect(normalizeCaughtError("string failure").message).toBe("string failure");
    expect(normalizeCaughtError(null).message).toBe("发生了未预期的渲染错误");

    const derived = ErrorBoundary.getDerivedStateFromError("unexpected throw");
    expect(derived.error).toBeInstanceOf(Error);
    expect(derived.error?.message).toBe("unexpected throw");
  });

  it("renders an accessible fallback with copyable details and recovers cleanly on reset", async () => {
    vi.useFakeTimers();
    const copySpy = vi.spyOn(utils, "copyToClipboard").mockResolvedValue(true);
    const onError = vi.fn();
    const onReset = vi.fn();
    const onSecondaryAction = vi.fn();

    const boundary = createMountedBoundary({
      scope: "pane",
      title: "工作台渲染遇到异常",
      resetKeys: ["canvas", "thread-1"],
      onError,
      onReset,
      secondaryActionLabel: "关闭工作台",
      onSecondaryAction,
      children: createElement("section", null, "Healthy Workbench"),
    });

    // Simulate React catching a render error in a child pane
    const caught = new Error("Invalid Mermaid syntax tree");
    boundary.setState(ErrorBoundary.getDerivedStateFromError(caught));
    boundary.componentDidCatch(caught, { componentStack: "\n    at VisualCanvas\n    at WorkbenchPanel" });

    expect(onError).toHaveBeenCalledTimes(1);
    expect(boundary.state.error?.message).toBe("Invalid Mermaid syntax tree");
    expect(boundary.state.componentStack).toContain("VisualCanvas");

    const fallbackTree = boundary.render();
    const fallbackHtml = renderToStaticMarkup(fallbackTree as ReactElement);
    expect(fallbackHtml).toContain('role="alert"');
    expect(fallbackHtml).toContain("工作台渲染遇到异常");
    expect(fallbackHtml).toContain("Invalid Mermaid syntax tree");
    expect(fallbackHtml).toContain("尝试恢复");
    expect(fallbackHtml).toContain("复制详情");
    expect(fallbackHtml).toContain("关闭工作台");

    // Copy details button copies full formatted diagnostics and resets copied state after timeout
    const copyBtn = findElement(
      fallbackTree,
      (el) => el.type === "button" && el.props["data-error-boundary-action"] === "copy",
    );
    expect(copyBtn).not.toBeNull();
    (copyBtn!.props.onClick as () => void)();
    await Promise.resolve();
    expect(copySpy).toHaveBeenCalledWith(
      formatErrorDetails(caught, "at VisualCanvas\n    at WorkbenchPanel"),
    );
    expect(boundary.state.copied).toBe(true);
    vi.advanceTimersByTime(1800);
    expect(boundary.state.copied).toBe(false);

    // Clicking recovery reset button clears error state, fires onReset, and restores children
    const resetBtn = findElement(
      fallbackTree,
      (el) => el.type === "button" && el.props["data-error-boundary-action"] === "reset",
    );
    expect(resetBtn).not.toBeNull();
    (resetBtn!.props.onClick as () => void)();

    expect(onReset).toHaveBeenCalledTimes(1);
    expect(boundary.state.error).toBeNull();
    expect(boundary.state.componentStack).toBeNull();
    const recoveredHtml = renderToStaticMarkup(boundary.render() as ReactElement);
    expect(recoveredHtml).toContain("Healthy Workbench");
    expect(recoveredHtml).not.toContain('role="alert"');

    // Secondary action also clears error state and invokes callback
    boundary.setState(ErrorBoundary.getDerivedStateFromError(new Error("second crash")));
    const secondFallback = boundary.render();
    const secondaryBtn = findElement(
      secondFallback,
      (el) => el.type === "button" && el.props["data-error-boundary-action"] === "secondary",
    );
    expect(secondaryBtn).not.toBeNull();
    (secondaryBtn!.props.onClick as () => void)();
    expect(onSecondaryAction).toHaveBeenCalledTimes(1);
    expect(boundary.state.error).toBeNull();

    boundary.componentWillUnmount();
  });

  it("auto-resets only when resetKeys change and preserves app-scope layout defaults", () => {
    const onReset = vi.fn();
    const initialProps: ErrorBoundaryProps = {
      scope: "app",
      resetKeys: ["canvas", "thread-1"],
      onReset,
      children: createElement("main", null, "App Root"),
    };
    const boundary = createMountedBoundary(initialProps);
    boundary.setState(ErrorBoundary.getDerivedStateFromError(new Error("root crash")));

    const appHtml = renderToStaticMarkup(boundary.render() as ReactElement);
    expect(appHtml).toContain("应用界面遇到意外错误");
    expect(appHtml).toContain("h-screen w-screen");

    // Identical resetKeys keep the fallback mounted
    Object.assign(boundary, { props: { ...initialProps, resetKeys: ["canvas", "thread-1"] } });
    boundary.componentDidUpdate(initialProps);
    expect(boundary.state.error?.message).toBe("root crash");

    // Changing a resetKey (e.g., switching workbench tab) clears the error automatically
    const prevProps = boundary.props;
    Object.assign(boundary, { props: { ...initialProps, resetKeys: ["files", "thread-1"] } });
    boundary.componentDidUpdate(prevProps);
    expect(boundary.state.error).toBeNull();
    expect(onReset).not.toHaveBeenCalled();
    expect(renderToStaticMarkup(boundary.render() as ReactElement)).toContain("App Root");
  });

  it("ignores stale async copy completion after the boundary resets or catches a newer error", async () => {
    let resolveCopy!: (ok: boolean) => void;
    vi.spyOn(utils, "copyToClipboard").mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveCopy = resolve;
        }),
    );

    const boundary = createMountedBoundary({
      scope: "pane",
      children: createElement("section", null, "Healthy"),
    });
    const firstErr = new Error("first crash");
    boundary.setState(ErrorBoundary.getDerivedStateFromError(firstErr));
    const fallbackTree = boundary.render();
    const copyBtn = findElement(
      fallbackTree,
      (el) => el.type === "button" && el.props["data-error-boundary-action"] === "copy",
    );
    expect(copyBtn).not.toBeNull();

    // Start async copy, then reset before copy finishes
    (copyBtn!.props.onClick as () => void)();
    boundary.reset();
    expect(boundary.state.error).toBeNull();
    expect(boundary.state.copied).toBe(false);

    // Resolving the stale copy MUST NOT flip `copied` back to true
    resolveCopy(true);
    await Promise.resolve();
    expect(boundary.state.copied).toBe(false);
  });
});
