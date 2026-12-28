import { useState } from "react";
import { Browser } from "@capacitor/browser";
import { Download } from "lucide-react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Button } from "@/components/ui/button";
import { useAppUpdate } from "@/hooks/useAppUpdate";
import { applyWebUpdate } from "@/lib/app-update";
import { getElectronBridge } from "@/lib/electron";
import { useSession } from "@/lib/auth";
import { applyNativeBundleUpdate } from "@/lib/native-app-updates";

export function UpdatePopup() {
  const { update, showUpdate, dismissUpdate } = useAppUpdate();
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!showUpdate || !update || (update.target === "android-bundle" && !session?.property_code)) {
    return null;
  }

  const updateNow = async () => {
    setBusy(true);
    setError(null);
    try {
      if (update.target === "electron") {
        const desktop = getElectronBridge();
        if (!desktop) throw new Error("The desktop updater is unavailable.");
        await desktop.update();
      } else if (update.target === "android-bundle") {
        if (!update.bundle_url || !update.bundle_version || !update.bundle_checksum) {
          throw new Error("The Android update bundle is unavailable.");
        }
        await applyNativeBundleUpdate(
          {
            androidBundleUrl: update.bundle_url,
            androidBundleVersion: update.bundle_version,
            androidBundleChecksum: update.bundle_checksum,
          },
          session?.property_code ?? "",
        );
      } else if (update.target === "android") {
        if (!update.apk_url) throw new Error("No Android installer is available for this release.");
        const apkUrl = new URL(update.apk_url);
        if (apkUrl.protocol !== "https:") {
          throw new Error("A secure APK download is not available.");
        }
        await Browser.open({ url: apkUrl.href });
      } else {
        await applyWebUpdate();
      }
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "Could not start the update.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogPrimitive.Root open={showUpdate}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[10000] bg-slate-950/75" />
        <DialogPrimitive.Content
          className="fixed left-1/2 top-1/2 z-[10001] max-h-[calc(100vh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-3xl border border-slate-200 bg-white p-6 text-center text-slate-950 shadow-2xl sm:p-8"
          style={{ transform: "translate(-50%, -50%)" }}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <div
            className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-amber-100"
            aria-hidden="true"
          >
            <Download className="h-7 w-7 text-amber-800" />
          </div>
          <DialogPrimitive.Title className="text-2xl font-extrabold sm:text-3xl">
            New Update Available
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="mt-4 text-base leading-relaxed text-slate-700 sm:text-lg">
            {update.message || "A new update is ready to install."}
          </DialogPrimitive.Description>
          <p className="mt-2 text-sm font-semibold text-slate-600">Version {update.version}</p>
          <p className="mt-4 text-sm font-semibold text-slate-700">Please install this update.</p>
          {update.force_update && (
            <p className="mt-2 text-sm font-semibold text-amber-800">
              This update is required before you can continue.
            </p>
          )}
          {error && (
            <p role="alert" className="mt-4 text-sm font-medium text-red-700">
              {error}
            </p>
          )}
          <div className="mt-7 grid gap-3">
            <Button
              type="button"
              className="min-h-12 w-full rounded-full bg-amber-400 text-base font-bold text-slate-950 hover:bg-amber-300"
              disabled={busy}
              onClick={() => void updateNow()}
            >
              {busy
                ? "Please wait..."
                : update.target === "web"
                  ? "Refresh to Update"
                  : "Update Now"}
            </Button>
            {!update.force_update && (
              <Button
                type="button"
                variant="outline"
                className="min-h-12 w-full rounded-full border-slate-300 text-base font-semibold"
                disabled={busy}
                onClick={dismissUpdate}
              >
                Later
              </Button>
            )}
          </div>
          {update.target === "android" && (
            <p className="mt-4 text-xs leading-relaxed text-slate-500">
              After download, open the APK and approve Android's installation prompt.
            </p>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
