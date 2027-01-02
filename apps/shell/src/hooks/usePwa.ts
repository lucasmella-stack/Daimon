import { useCallback, useEffect, useState } from "react";
import { logger } from "../app/logger";

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  prompt(): Promise<void>;
}

interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
  addEventListener(type: "release", listener: () => void): void;
}

interface WakeLockApi {
  request(type: "screen"): Promise<WakeLockSentinelLike>;
}

export interface PwaState {
  installable: boolean;
  installed: boolean;
  storagePersisted: boolean;
  wakeLockActive: boolean;
}

export interface PwaApi extends PwaState {
  promptInstall: () => Promise<"accepted" | "dismissed" | "unavailable">;
  requestPersistentStorage: () => Promise<boolean>;
  acquireWakeLock: () => Promise<boolean>;
  releaseWakeLock: () => Promise<void>;
}

export function usePwa(): PwaApi {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState<boolean>(
    typeof window !== "undefined" &&
      (window.matchMedia("(display-mode: standalone)").matches ||
        (window.navigator as Navigator & { standalone?: boolean }).standalone === true),
  );
  const [storagePersisted, setStoragePersisted] = useState(false);
  const [sentinel, setSentinel] = useState<WakeLockSentinelLike | null>(null);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setDeferred(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  useEffect(() => {
    if (!navigator.storage?.persisted) return;
    navigator.storage
      .persisted()
      .then(setStoragePersisted)
      .catch((cause: unknown) => logger.warn("No se pudo saber si el guardado del navegador es permanente:", cause));
  }, []);

  const promptInstall = useCallback(async (): Promise<"accepted" | "dismissed" | "unavailable"> => {
    if (!deferred) return "unavailable";
    await deferred.prompt();
    const { outcome } = await deferred.userChoice;
    setDeferred(null);
    return outcome;
  }, [deferred]);

  const requestPersistentStorage = useCallback(async (): Promise<boolean> => {
    if (!navigator.storage?.persist) return false;
    const granted = await navigator.storage.persist();
    setStoragePersisted(granted);
    return granted;
  }, []);

  const acquireWakeLock = useCallback(async (): Promise<boolean> => {
    const wakeLock = (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock;
    if (!wakeLock) return false;
    try {
      const next = await wakeLock.request("screen");
      next.addEventListener("release", () => setSentinel(null));
      setSentinel(next);
      return true;
    } catch (cause) {
      logger.warn("No se pudo dejar la pantalla prendida:", cause);
      return false;
    }
  }, []);

  const releaseWakeLock = useCallback(async (): Promise<void> => {
    if (!sentinel || sentinel.released) {
      setSentinel(null);
      return;
    }
    await sentinel.release().catch((cause: unknown) => logger.warn("No se pudo soltar la pantalla prendida:", cause));
    setSentinel(null);
  }, [sentinel]);

  return {
    installable: deferred !== null,
    installed,
    storagePersisted,
    wakeLockActive: sentinel !== null && !sentinel.released,
    promptInstall,
    requestPersistentStorage,
    acquireWakeLock,
    releaseWakeLock,
  };
}
