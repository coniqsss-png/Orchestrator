import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./fonts.css";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary
      scope="app"
      secondaryActionLabel="重新加载窗口"
      onSecondaryAction={() => window.location.reload()}
    >
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
