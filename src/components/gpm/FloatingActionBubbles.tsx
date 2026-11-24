import { useEffect, useMemo, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { App as CapacitorApp } from "@capacitor/app";
import { BedDouble, CalendarCheck, UtensilsCrossed, Users } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useSession, can } from "@/lib/auth";
import { keys, useStored } from "@/lib/db";
import { getDefaultAppPreferences, type AppPreferences } from "@/lib/app-preferences";
import { getElectronBridge } from "@/lib/electron";
import { nativeBubbles } from "@/lib/floating-bubbles-native";
import {
  FLOATING_BUBBLES,
  getFloatingBubbleOptions,
  type FloatingBubbleOptions,
} from "@/lib/floating-bubbles";

const INACTIVITY_TIMEOUT = 10 * 60 * 1000;
const ICONS = {
  roomBubble: BedDouble,
  restaurantBubble: UtensilsCrossed,
  attendanceBubble: Users,
  bookingBubble: CalendarCheck,
};

export function FloatingActionBubbles() {
  const session = useSession();
  const propertyCode = session?.property_code ?? "";
  const staffId = session?.staff_id ?? session?.token ?? "";
  const savedPreferences = useStored<Partial<AppPreferences>>(
    keys.appPreferences(propertyCode, staffId),
    {},
  );
  const preferences = useMemo(
    () => ({ ...getDefaultAppPreferences(session?.role), ...savedPreferences }),
    [savedPreferences, session?.role],
  );
  const options = useMemo(() => getFloatingBubbleOptions(preferences), [preferences]);
  const [androidOverlayAllowed, setAndroidOverlayAllowed] = useState(false);
  const [dimmed, setDimmed] = useState(false);
  const electron = getElectronBridge();
  const isAndroid = Capacitor.getPlatform() === "android";
  const isElectron = Boolean(electron);
  const availableBubbles = FLOATING_BUBBLES.filter(({ key }) => {
    if (!options[key]) return false;
    if (key === "roomBubble") return can(session?.role, "rooms");
    if (key === "restaurantBubble") return can(session?.role, "restaurant");
    if (key === "bookingBubble") return can(session?.role, "frontdesk");
    return Boolean(session);
  });
  const isSignedIn = Boolean(session);
  const authorizedOptions = useMemo<FloatingBubbleOptions>(
    () => ({
      roomBubble: Boolean(options.roomBubble && can(session?.role, "rooms")),
      restaurantBubble: Boolean(options.restaurantBubble && can(session?.role, "restaurant")),
      attendanceBubble: Boolean(options.attendanceBubble && isSignedIn),
      bookingBubble: Boolean(options.bookingBubble && can(session?.role, "frontdesk")),
    }),
    [isSignedIn, options, session?.role],
  );

  useEffect(() => {
    if (!electron) return;
    void electron
      .setFloatingBubbles({ ...authorizedOptions, signedIn: isSignedIn })
      .catch((error: unknown) => {
        console.error("Could not sync desktop floating shortcuts.", error);
      });
  }, [authorizedOptions, electron, isSignedIn]);

  useEffect(() => {
    if (!isAndroid) return;
    let active = true;
    const sync = () => {
      void nativeBubbles
        .sync({ ...authorizedOptions, signedIn: isSignedIn })
        .then(({ overlayAllowed }) => {
          if (active) setAndroidOverlayAllowed(overlayAllowed);
        })
        .catch((error: unknown) => {
          console.error("Could not sync Android floating shortcuts.", error);
        });
    };
    sync();
    const listener = CapacitorApp.addListener("appStateChange", ({ isActive }) => {
      if (isActive) sync();
    });
    return () => {
      active = false;
      void listener.then((handle) => handle.remove());
    };
  }, [authorizedOptions, isAndroid, isSignedIn]);

  useEffect(() => {
    let timeout = window.setTimeout(() => setDimmed(true), INACTIVITY_TIMEOUT);
    const reset = () => {
      setDimmed(false);
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => setDimmed(true), INACTIVITY_TIMEOUT);
    };
    for (const event of ["pointerdown", "keydown", "touchstart", "wheel"]) {
      window.addEventListener(event, reset, { passive: true });
    }
    return () => {
      window.clearTimeout(timeout);
      for (const event of ["pointerdown", "keydown", "touchstart", "wheel"]) {
        window.removeEventListener(event, reset);
      }
    };
  }, []);

  if (
    !session ||
    availableBubbles.length === 0 ||
    isElectron ||
    (isAndroid && androidOverlayAllowed)
  ) {
    return null;
  }

  return (
    <nav
      aria-label="Floating quick access"
      className={`fixed right-3 top-1/2 z-[100] flex -translate-y-1/2 flex-col gap-2 transition-opacity duration-500 sm:right-5 ${
        dimmed ? "opacity-30 hover:opacity-100 focus-within:opacity-100" : "opacity-100"
      }`}
    >
      {availableBubbles.map(({ key, label, route }) => {
        const Icon = ICONS[key];
        return (
          <Link
            key={key}
            to={route}
            aria-label={label}
            title={label}
            className="flex h-12 w-12 items-center justify-center rounded-full border border-white/30 bg-primary text-primary-foreground shadow-lg transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon className="h-5 w-5" aria-hidden="true" />
          </Link>
        );
      })}
    </nav>
  );
}
