/// <reference types="vite/client" />
import type { DetailedHTMLProps, HTMLAttributes } from "react";
import type { OrchestratorApi } from "../shared/types";

declare global {
  interface Window {
    orchestrator?: OrchestratorApi;
  }

  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      webview: DetailedHTMLProps<
        HTMLAttributes<HTMLElement> & {
          src?: string;
          partition?: string;
          allowpopups?: string;
          autosize?: string;
        },
        HTMLElement
      >;
    }
  }
}
