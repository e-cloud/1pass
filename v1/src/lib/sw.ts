/**
 * v1 的 Service Worker 注册与更新提示。
 * 作用域固定为 v1 目录（./），与根入口、/v0/ 的 SW 互不覆盖。
 */
export interface ServiceWorkerStatus {
  supported: boolean;
  registered: boolean;
  controlled: boolean;
  registration: ServiceWorkerRegistration | null;
}

export interface RegisterOptions {
  onUpdateReady?: (registration: ServiceWorkerRegistration) => void;
}

export async function registerServiceWorker(options: RegisterOptions = {}): Promise<ServiceWorkerStatus> {
  if (!("serviceWorker" in navigator) || !import.meta.env.PROD) {
    return { supported: "serviceWorker" in navigator, registered: false, controlled: false, registration: null };
  }
  const registration = await navigator.serviceWorker.register("./sw.js", { scope: "./" });

  registration.addEventListener("updatefound", () => {
    const installing = registration.installing;
    if (!installing) return;
    installing.addEventListener("statechange", () => {
      if (installing.state === "installed" && navigator.serviceWorker.controller) {
        options.onUpdateReady?.(registration);
      }
    });
  });

  await navigator.serviceWorker.ready;
  return {
    supported: true,
    registered: true,
    controlled: navigator.serviceWorker.controller !== null,
    registration,
  };
}

export function activateWaitingWorker(registration: ServiceWorkerRegistration): void {
  registration.waiting?.postMessage({ type: "v1:skip-waiting" });
}

export function reloadWhenControlled(): void {
  const once = () => {
    navigator.serviceWorker.removeEventListener("controllerchange", once);
    window.location.reload();
  };
  navigator.serviceWorker.addEventListener("controllerchange", once);
}
