import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";

import { holdRequestsWhileHostStarts } from "./app/hostStart";
import { bootstrapLocalDaimonApiKey } from "./app/remote";
import { watchStalls } from "./app/stallWatch";
import { windowFromSearch } from "./app/windowKind";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { ScreenOverlay } from "./components/ScreenOverlay";
import { WindowFrame } from "./components/shell/WindowFrame";
import "./index.css";
import "./minimal-identity.css";

const App = lazy(() => import("./App").then((m) => ({ default: m.App })));
const SessionWindow = lazy(() =>
  import("./components/editor/SessionWindow").then((m) => ({ default: m.SessionWindow })),
);

const tauriRuntime = Boolean(
  (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__,
);
const nativeRuntime = tauriRuntime;

// Los wrappers nativos ya empaquetan los assets: un service worker ahí solo
// puede dejar una interfaz vieja después de reinstalar. Se conserva para PWA web.
if ((import.meta.env.DEV || nativeRuntime) && "serviceWorker" in navigator) {
  void navigator.serviceWorker.getRegistrations().then((registrations) => {
    for (const registration of registrations) void registration.unregister();
  });
  if ('caches' in window) {
    void caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key))));
  }
}

if (import.meta.env.PROD && !nativeRuntime) {
  registerSW({
    immediate: true,
    onNeedReload() {
      window.location.reload();
    },
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      window.setInterval(
        () => {
          void registration.update();
        },
        60 * 60 * 1000,
      );
    },
  });
}

const root = document.getElementById("root");
if (!root) throw new Error("Root element missing");
const appRoot: HTMLElement = root;

const current = windowFromSearch(window.location.search);
// Si la ventana se traba o algo invisible se come los clics, que quede en el registro.
watchStalls({ where: current.kind === "session" ? `session:${current.sessionId}` : current.kind });

function renderApp() {
  createRoot(appRoot).render(
    <StrictMode>
      <AppErrorBoundary>
        {current.kind === "screen" ? (
          <ScreenOverlay />
        ) : (
          <WindowFrame title="Daimon">
            <Suspense fallback={null}>
              {current.kind === "session" ? <SessionWindow sessionId={current.sessionId} /> : <App />}
            </Suspense>
          </WindowFrame>
        )}
      </AppErrorBoundary>
    </StrictMode>,
  );
}

holdRequestsWhileHostStarts();
// Local setup seeds the shared key before hooks fire their first health/API
// requests. Remote clients skip this quickly and use the key saved in Settings.
void bootstrapLocalDaimonApiKey().finally(renderApp);
