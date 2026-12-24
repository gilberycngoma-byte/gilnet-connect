import { App } from "@capacitor/app";
import { supabase } from "@/integrations/supabase/client";

const presenceIntervalMs = 45_000;

export function startGpmPresenceHeartbeat(): () => void {
  let stopped = false;
  let nativeAppActive = true;
  let requestInFlight = false;

  const heartbeat = async () => {
    if (
      stopped ||
      requestInFlight ||
      !nativeAppActive ||
      document.visibilityState === "hidden" ||
      !navigator.onLine
    ) {
      return;
    }

    requestInFlight = true;
    try {
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser();
      if (authError) throw authError;
      if (!user || stopped) return;

      const { error } = await supabase.rpc("gpm_touch_presence");
      if (error) throw error;
    } catch (error) {
      if (!stopped) console.error("Could not update GPM online presence.", error);
    } finally {
      requestInFlight = false;
    }
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") void heartbeat();
  };
  const onOnline = () => void heartbeat();

  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("focus", onVisibilityChange);
  window.addEventListener("online", onOnline);
  const interval = window.setInterval(() => void heartbeat(), presenceIntervalMs);
  const appStateListener = App.addListener("appStateChange", ({ isActive }) => {
    nativeAppActive = isActive;
    if (isActive) void heartbeat();
  });
  void appStateListener.catch((error: unknown) => {
    if (!stopped) console.error("Could not monitor GPM app foreground state.", error);
  });
  void heartbeat();

  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("focus", onVisibilityChange);
    window.removeEventListener("online", onOnline);
    window.clearInterval(interval);
    void appStateListener.then((listener) => listener.remove());
  };
}
