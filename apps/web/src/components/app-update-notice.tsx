import { useEffect, useRef, useState } from "react";

export function AppUpdateNotice() {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const registration = useRef<ServiceWorkerRegistration>(null);
  const reloadRequested = useRef(false);

  useEffect(() => {
    const workers = navigator.serviceWorker;
    if (!workers) return;

    const cleanup = new AbortController();
    const { signal } = cleanup;
    let previousController = workers.controller;

    workers.addEventListener("controllerchange", () => {
      const controller = workers.controller;
      if (previousController && controller && previousController !== controller) {
        if (reloadRequested.current) window.location.reload();
        else setUpdateAvailable(true);
      }
      previousController = controller;
    }, { signal });

    void workers.ready.then((current) => {
      if (signal.aborted) return;
      registration.current = current;

      function showWaitingUpdate() {
        if (workers.controller && current.waiting) setUpdateAvailable(true);
      }

      function watchInstallation() {
        current.installing?.addEventListener("statechange", showWaitingUpdate, { signal });
      }

      current.addEventListener("updatefound", watchInstallation, { signal });
      window.addEventListener("focus", () => {
        void current.update().then(showWaitingUpdate).catch(() => {
          // An update check can fail while the facility is offline.
        });
      }, { signal });
      watchInstallation();
      showWaitingUpdate();
    });

    return () => cleanup.abort();
  }, []);

  function reload() {
    const waiting = registration.current?.waiting;
    if (waiting) {
      reloadRequested.current = true;
      waiting.postMessage({ type: "SKIP_WAITING" });
    } else {
      window.location.reload();
    }
  }

  if (!updateAvailable) return null;
  return (
    <aside className="panel app-update-notice" aria-label="OneDose update">
      <p role="status">A OneDose update is ready. Save your work before reloading.</p>
      <div className="form-actions">
        <button className="primary-link" type="button" onClick={reload}>Reload OneDose</button>
        <button className="secondary-action" type="button" onClick={() => setUpdateAvailable(false)}>Later</button>
      </div>
    </aside>
  );
}
