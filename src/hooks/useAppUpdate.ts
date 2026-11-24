import { App } from "@capacitor/app";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchLatestAppUpdate, type AppUpdate } from "@/lib/app-updates";
import { getElectronBridge } from "@/lib/electron";
import { APP_VERSION } from "@/version.js";

export type UpdateNotice = {
  version: string;
  message: string;
  force_update: boolean;
  target: "web" | "android" | "electron";
  apk_url?: string;
};

export function useAppUpdate() {
  const [update, setUpdate] = useState<UpdateNotice | null>(null);
  const [showUpdate, setShowUpdate] = useState(false);
  const checking = useRef(false);
  const dismissedVersion = useRef<string | null>(null);

  const checkForUpdate = useCallback(async () => {
    if (!navigator.onLine || checking.current) return;
    checking.current = true;
    try {
      const desktop = getElectronBridge();
      let latest: UpdateNotice | null;
      if (desktop) {
        const desktopUpdate = await desktop.checkForUpdates();
        latest =
          desktopUpdate.available && desktopUpdate.version !== APP_VERSION
            ? {
                version: desktopUpdate.version,
                message: desktopUpdate.releaseNotes,
                force_update: false,
                target: "electron",
              }
            : null;
      } else {
        const appUpdate: AppUpdate | null = await fetchLatestAppUpdate();
        latest = appUpdate
          ? {
              ...appUpdate,
              target: Capacitor.isNativePlatform() ? "android" : "web",
            }
          : null;
      }

      if (!latest) {
        dismissedVersion.current = null;
        setUpdate(null);
        setShowUpdate(false);
        return;
      }

      setUpdate(latest);
      if (dismissedVersion.current !== latest.version) setShowUpdate(true);
    } catch (error) {
      console.error("Could not check for app updates.", error);
    } finally {
      checking.current = false;
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let nativeListener: PluginListenerHandle | undefined;
    const checkWhenOnline = () => void checkForUpdate();
    window.addEventListener("online", checkWhenOnline);
    void checkForUpdate();

    if (Capacitor.isNativePlatform()) {
      void App.addListener("appStateChange", ({ isActive }) => {
        if (isActive) void checkForUpdate();
      })
        .then((listener) => {
          if (disposed) {
            void listener.remove().catch((error: unknown) => {
              console.error("Could not remove the app resume listener.", error);
            });
          } else nativeListener = listener;
        })
        .catch((error: unknown) => {
          console.error("Could not listen for app resume events.", error);
        });
    }

    return () => {
      disposed = true;
      window.removeEventListener("online", checkWhenOnline);
      if (nativeListener) {
        void nativeListener.remove().catch((error: unknown) => {
          console.error("Could not remove the app resume listener.", error);
        });
      }
    };
  }, [checkForUpdate]);

  const dismissUpdate = () => {
    if (update) dismissedVersion.current = update.version;
    setShowUpdate(false);
  };

  return { update, showUpdate, dismissUpdate };
}
