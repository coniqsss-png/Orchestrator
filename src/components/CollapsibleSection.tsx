import { memo, useEffect, useState, type ReactNode } from "react";
import { cn } from "../lib/utils";

interface CollapsibleSectionProps {
  open: boolean;
  children: ReactNode;
  className?: string;
  innerClassName?: string;
  /** Unmount children after collapse finishes to keep DOM lean for heavy diffs/lists. */
  unmountOnExit?: boolean;
}

/**
 * Smooth 120fps accordion container using CSS Grid row interpolation + GPU transform/opacity.
 * Optionally unmounts heavy content (like large diffs or tool traces) once collapsed.
 */
export const CollapsibleSection = memo(function CollapsibleSection({
  open,
  children,
  className,
  innerClassName,
  unmountOnExit = false,
}: CollapsibleSectionProps) {
  const [renderContent, setRenderContent] = useState(open);

  useEffect(() => {
    if (open) {
      setRenderContent(true);
      return;
    }
    if (!unmountOnExit) return;
    const timer = window.setTimeout(() => {
      setRenderContent(false);
    }, 240);
    return () => window.clearTimeout(timer);
  }, [open, unmountOnExit]);

  return (
    <div
      aria-hidden={!open}
      inert={!open ? true : undefined}
      className={cn(
        "sidebar-accordion grid transition-[grid-template-rows,opacity] duration-220 ease-[cubic-bezier(0.22,1,0.36,1)]",
        open ? "grid-rows-[1fr] opacity-100" : "pointer-events-none grid-rows-[0fr] opacity-0",
        className,
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          className={cn(
            "sidebar-accordion-inner transition-transform duration-220 ease-[cubic-bezier(0.22,1,0.36,1)]",
            !open && "-translate-y-1",
            innerClassName,
          )}
        >
          {(!unmountOnExit || open || renderContent) && children}
        </div>
      </div>
    </div>
  );
});
