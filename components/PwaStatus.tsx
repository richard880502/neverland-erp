"use client";

import { useEffect, useSyncExternalStore } from "react";

function subscribeToConnection(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);

  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

export function PwaStatus() {
  const isOnline = useSyncExternalStore(
    subscribeToConnection,
    () => navigator.onLine,
    () => true,
  );

  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
        console.warn("Could not register the Neverland ERP service worker.", error);
      });
    }
  }, []);

  return isOnline ? null : (
    <p className="pwa-offline-status" role="status">
      目前離線。請恢復連線後再查詢或送出資料。
    </p>
  );
}
