import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@xyflow/react/dist/style.css";
import { App } from "./App.js";
import { I18nProvider } from "./i18n/index.js";
import { ThemeProvider } from "./theme/index.js";
import "./styles.css";
import "./styles-flow.css";
import "./styles-gallery.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <I18nProvider>
        <App />
      </I18nProvider>
    </ThemeProvider>
  </StrictMode>
);
