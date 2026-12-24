import { Bell, Moon, Sun } from "lucide-react";
import { toast } from "sonner";
import { Capacitor } from "@capacitor/core";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useSession } from "@/lib/auth";
import {
  getDefaultAppPreferences,
  type AppPreferences,
  updateAppPreferences,
} from "@/lib/app-preferences";
import { keys, useStored } from "@/lib/db";
import { requestAndroidBubblePermission } from "@/lib/floating-bubbles-native";

export function AppPreferencesPanel() {
  const session = useSession();
  const propertyCode = session?.property_code ?? "";
  const staffId = session?.staff_id ?? session?.token ?? "";
  const savedPreferences = useStored<Partial<AppPreferences>>(
    keys.appPreferences(propertyCode, staffId),
    {},
  );
  const preferences = {
    ...getDefaultAppPreferences(session?.role),
    ...savedPreferences,
  };

  const setDesktopNotifications = async (enabled: boolean) => {
    if (enabled) {
      if (typeof Notification === "undefined") {
        toast.error("Desktop notifications are not supported on this device.");
        return;
      }
      if (Notification.permission === "denied") {
        toast.error(
          "Desktop notifications are blocked. Allow them in your browser settings first.",
        );
        return;
      }
      if (Notification.permission !== "granted") {
        try {
          const permission = await Notification.requestPermission();
          if (permission !== "granted") {
            toast.error("Desktop notification permission was not granted.");
            return;
          }
        } catch (error) {
          toast.error(
            error instanceof Error
              ? `Could not enable desktop notifications: ${error.message}`
              : "Could not enable desktop notifications.",
          );
          return;
        }
      }
    }

    updateAppPreferences(propertyCode, staffId, { desktopNotifications: enabled }, session?.role);
  };

  return (
    <Accordion type="single" collapsible defaultValue="app-preferences">
      <AccordionItem
        value="app-preferences"
        className="rounded-2xl border border-brand-border bg-card px-4"
      >
        <AccordionTrigger className="text-left">
          <span>
            <span className="block font-bold">Appearance and notifications</span>
            <span className="mt-1 block text-xs font-normal text-muted-foreground">
              Preferences are saved for your staff login on this device.
            </span>
          </span>
        </AccordionTrigger>
        <AccordionContent>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-brand-border pb-4">
              <div>
                <p className="text-sm font-semibold">Appearance</p>
                <p className="mt-1 text-xs text-muted-foreground">Choose light or dark mode.</p>
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={preferences.theme === "light" ? "default" : "outline"}
                  onClick={() =>
                    updateAppPreferences(propertyCode, staffId, { theme: "light" }, session?.role)
                  }
                >
                  <Sun className="mr-1 h-4 w-4" />
                  Light
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={preferences.theme === "dark" ? "default" : "outline"}
                  onClick={() =>
                    updateAppPreferences(propertyCode, staffId, { theme: "dark" }, session?.role)
                  }
                >
                  <Moon className="mr-1 h-4 w-4" />
                  Dark
                </Button>
              </div>
            </div>

            <label className="flex items-center justify-between gap-4 border-b border-brand-border pb-4">
              <span>
                <span className="flex items-center gap-2 text-sm font-semibold">
                  <Bell className="h-4 w-4 text-primary" />
                  Incoming message alerts
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  Show an alert when a private message is sent to you.
                </span>
              </span>
              <Switch
                checked={preferences.messageNotifications}
                onCheckedChange={(enabled) =>
                  updateAppPreferences(
                    propertyCode,
                    staffId,
                    { messageNotifications: enabled },
                    session?.role,
                  )
                }
                aria-label="Incoming message alerts"
              />
            </label>

            <div className="border-b border-brand-border pb-4">
              <h3 className="text-sm font-semibold">Floating quick-access bubbles</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Keep shortcuts for Rooms, Restaurant, Staff Attendance, and Bookings available
                across the app. They dim after 10 minutes without activity.
              </p>
              <div className="mt-3 space-y-3">
                {(
                  [
                    ["roomBubble", "Rooms"],
                    ["restaurantBubble", "Restaurant"],
                    ["attendanceBubble", "Staff Attendance"],
                    ["bookingBubble", "Bookings"],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="flex items-center justify-between gap-4">
                    <span className="text-sm">{label}</span>
                    <Switch
                      checked={preferences[key]}
                      onCheckedChange={(enabled) =>
                        updateAppPreferences(
                          propertyCode,
                          staffId,
                          { [key]: enabled },
                          session?.role,
                        )
                      }
                      aria-label={`${label} floating bubble`}
                    />
                  </label>
                ))}
              </div>
              {Capacitor.getPlatform() === "android" && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted p-3">
                  <p className="text-xs text-muted-foreground">
                    To keep bubbles visible outside the app, allow GILNET to display over other
                    apps.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void requestAndroidBubblePermission().catch((error: unknown) => {
                        toast.error(
                          error instanceof Error
                            ? `Could not open Android overlay settings: ${error.message}`
                            : "Could not open Android overlay settings.",
                        );
                      })
                    }
                  >
                    Allow overlay
                  </Button>
                </div>
              )}
            </div>

            <label className="flex items-center justify-between gap-4 border-b border-brand-border pb-4">
              <span>
                <span className="text-sm font-semibold">Check-in notices</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  Receive guest and staff check-in notices. Enabled by default for Front Desk,
                  Admin, Manager, and Supervisor.
                </span>
              </span>
              <Switch
                checked={preferences.checkInNotices}
                onCheckedChange={(enabled) =>
                  updateAppPreferences(
                    propertyCode,
                    staffId,
                    { checkInNotices: enabled },
                    session?.role,
                  )
                }
                aria-label="Check-in notices"
              />
            </label>

            <label className="flex items-center justify-between gap-4 border-b border-brand-border pb-4">
              <span>
                <span className="text-sm font-semibold">Desktop notifications</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  Allow browser notifications for app alerts. Permission is requested only when
                  enabled.
                </span>
              </span>
              <Switch
                checked={preferences.desktopNotifications}
                onCheckedChange={(enabled) => void setDesktopNotifications(enabled)}
                aria-label="Desktop notifications"
              />
            </label>
          </div>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}
