import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "./styles.css";
import { App } from "./app";
import { AppUpdateNotice } from "./components/app-update-notice";
import { ApiError } from "./lib/api";
import { sessionKey } from "./lib/identity";

function revalidateSession(error: unknown) {
  if (error instanceof ApiError && error.status === 401) {
    void queryClient.invalidateQueries({ queryKey: sessionKey });
  }
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
  queryCache: new QueryCache({ onError: revalidateSession }),
  mutationCache: new MutationCache({ onError: revalidateSession }),
});
const root = document.getElementById("root");
if (!root) throw new Error("The OneDose root element is missing.");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
        <AppUpdateNotice />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
