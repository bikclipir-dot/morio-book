import { useEffect } from "react";

export function PwaServiceWorker() {
  useEffect(() => {
    if (!("serviceWorker" in navigator) || !["https:", "http:"].includes(window.location.protocol)) return;
    void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((error) => {
      console.warn("Morio Book offline model cache could not be registered", error);
    });
  }, []);

  return null;
}
