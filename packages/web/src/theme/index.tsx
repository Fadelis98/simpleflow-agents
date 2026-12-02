import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type ThemeMode = "light" | "dark";

export interface CanvasPalette {
  dotColor: string;
  edgeDefault: string;
  edgeBack: string;
  edgeFired: string;
  edgeSelected: string;
  labelText: string;
  labelTextSelected: string;
  labelBg: string;
  minimapBg: string;
  minimapNode: string;
  minimapMask: string;
}

const LIGHT_PALETTE: CanvasPalette = {
  dotColor: "#cbd5e1",
  edgeDefault: "#94a3b8",
  edgeBack: "#8b5cf6",
  edgeFired: "#10b981",
  edgeSelected: "#2563eb",
  labelText: "#475569",
  labelTextSelected: "#1d4ed8",
  labelBg: "#ffffff",
  minimapBg: "#ffffff",
  minimapNode: "#cbd5e1",
  minimapMask: "rgba(241, 245, 249, 0.72)",
};

const DARK_PALETTE: CanvasPalette = {
  dotColor: "rgba(148, 163, 184, 0.18)",
  edgeDefault: "#64748b",
  edgeBack: "#a78bfa",
  edgeFired: "#34d399",
  edgeSelected: "#60a5fa",
  labelText: "#cbd5e1",
  labelTextSelected: "#f8fafc",
  labelBg: "#151b26",
  minimapBg: "#151b26",
  minimapNode: "#334155",
  minimapMask: "rgba(13, 17, 23, 0.72)",
};

interface ThemeContextValue {
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  canvasPalette: CanvasPalette;
}

const STORAGE_KEY = "simpleflow.theme";

const ThemeContext = createContext<ThemeContextValue | null>(null);

function loadInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    // Ignore storage access errors
  }
  return "light";
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(loadInitialTheme);

  const setTheme = (next: ThemeMode) => {
    setThemeState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage access errors
    }
  };

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      setTheme,
      toggleTheme: () => setTheme(theme === "light" ? "dark" : "light"),
      canvasPalette: theme === "light" ? LIGHT_PALETTE : DARK_PALETTE,
    }),
    [theme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used inside ThemeProvider");
  }
  return ctx;
}
