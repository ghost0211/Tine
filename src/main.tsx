import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { applyAppearanceToDocument } from "./lib/theme";
import { useSettingsStore } from "./stores/settingsStore";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 0,
      refetchOnWindowFocus: false,
    },
  },
});

async function bootstrap() {
  // Apply current fallback defaults immediately so first paint has valid CSS variables.
  const initial = useSettingsStore.getState();
  applyAppearanceToDocument(initial.appearance, initial.resolvedTheme);

  // Load authoritative settings.json before mounting React (bounded wait prevents
  // startup stalls while eliminating any wrong-theme flash on desktop).
  await Promise.race([
    useSettingsStore.getState().loadSettings(),
    new Promise<void>((resolve) => window.setTimeout(resolve, 150)),
  ]);

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );
}

void bootstrap();
