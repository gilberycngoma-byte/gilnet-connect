import { useEffect, useState } from "react";
import { CloudUpload } from "lucide-react";
import { toast } from "sonner";
import { keys, read, useStored } from "@/lib/db";
import { synchronizeNow } from "@/lib/supabaseSync";

type SyncStatusNoticeProps = {
  code: string;
  onSignIn: () => void;
};

export function SyncStatusNotice({ code, onSignIn }: SyncStatusNoticeProps) {
  const syncStatus = useStored<string>("gilnet_sync_status", "Connecting…");
  const outbox = useStored<Record<string, unknown>>(keys.outbox(code), {});
  const [showDetails, setShowDetails] = useState(true);
  const [isPushing, setIsPushing] = useState(false);
  const pendingCount = Object.keys(outbox).length;
  const needsSignIn = [
    "Sign in again to sync changes.",
    "The signed-in account changed. Please sign in again to sync changes.",
  ].includes(syncStatus);

  useEffect(() => {
    if (!needsSignIn) return;
    setShowDetails(true);
    const timeout = window.setTimeout(() => setShowDetails(false), 5000);
    return () => window.clearTimeout(timeout);
  }, [needsSignIn]);

  const pushChanges = async () => {
    if (isPushing) return;
    const pendingBefore = pendingCount;
    setIsPushing(true);
    try {
      const result = await synchronizeNow();
      const remaining = Object.keys(read<Record<string, unknown>>(keys.outbox(code), {})).length;
      const pushed = Math.max(0, pendingBefore - remaining);
      if (result === "Cloud synced" && remaining === 0) {
        toast.success(
          pendingBefore
            ? `Pushed ${pendingBefore} pending change${pendingBefore === 1 ? "" : "s"}.`
            : "Cloud data is up to date.",
        );
      } else if (result.startsWith("Sync conflict")) {
        toast.error("Review sync conflicts before pushing all changes.");
      } else if (result === "Pending sync · Night Audit requires management or assignment") {
        const remainingMessage = `${remaining} change${remaining === 1 ? "" : "s"} remain${remaining === 1 ? "s" : ""} queued`;
        if (pushed > 0) {
          toast.success(
            `Pushed ${pushed} eligible change${pushed === 1 ? "" : "s"}. ${remainingMessage}; Night Audit requires management or an assignment.`,
          );
        } else {
          toast.warning(`${remainingMessage}; Night Audit requires management or an assignment.`);
        }
      } else if (result.startsWith("Pending sync · Night Audit needs attention:")) {
        const detail = result.slice("Pending sync · Night Audit needs attention:".length).trim();
        const remainingMessage = `${remaining} change${remaining === 1 ? "" : "s"} remain${remaining === 1 ? "s" : ""} queued`;
        toast.warning(
          pushed > 0
            ? `Pushed ${pushed} eligible change${pushed === 1 ? "" : "s"}. ${remainingMessage}. Night Audit needs attention: ${detail}`
            : `${remainingMessage}. Night Audit needs attention: ${detail}`,
        );
      } else if (result === "Pending sync · some changes require role access") {
        toast.warning(
          pushed > 0
            ? `Pushed ${pushed} eligible change${pushed === 1 ? "" : "s"}. ${remaining} restricted change${remaining === 1 ? "" : "s"} remain${remaining === 1 ? "s" : ""} queued.`
            : `${remaining} restricted change${remaining === 1 ? "" : "s"} remain${remaining === 1 ? "s" : ""} queued for an authorized role.`,
        );
      } else if (result.startsWith("Pending sync · reservation overlap:")) {
        const detail = result.slice("Pending sync · reservation overlap:".length).trim();
        toast.warning(
          pushed > 0
            ? `Pushed ${pushed} eligible change${pushed === 1 ? "" : "s"}. ${remaining} change${remaining === 1 ? "" : "s"} remain queued; resolve the overlapping reservation to sync it. ${detail}`
            : `${remaining} change${remaining === 1 ? "" : "s"} remain queued; resolve the overlapping reservation to sync it. ${detail}`,
        );
      } else if (result === "Pending sync") {
        toast.error(`${remaining} change${remaining === 1 ? "" : "s"} still need to sync.`);
      } else {
        toast.error(result || "Manual cloud sync did not complete.");
      }
    } catch (error) {
      console.error("Manual cloud sync failed.", error);
      toast.error("Manual cloud sync failed. Your local changes are still saved.");
    } finally {
      setIsPushing(false);
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-2 text-xs">
        <span aria-live="polite" className="text-muted-foreground">
          {pendingCount
            ? syncStatus === "Pending sync · Night Audit requires management or assignment"
              ? `${pendingCount} change${pendingCount === 1 ? "" : "s"} waiting · Night Audit needs management or assignment`
              : syncStatus.startsWith("Pending sync · Night Audit needs attention:")
                ? `${pendingCount} change${pendingCount === 1 ? "" : "s"} waiting · Night Audit needs attention`
                : syncStatus === "Pending sync · some changes require role access"
                  ? `${pendingCount} change${pendingCount === 1 ? "" : "s"} waiting · some need role access`
                  : syncStatus.startsWith("Pending sync · reservation overlap:")
                    ? `${pendingCount} change${pendingCount === 1 ? "" : "s"} waiting · reservation overlap needs review`
                    : `${pendingCount} change${pendingCount === 1 ? "" : "s"} waiting to push`
            : syncStatus}
        </span>
        <button
          type="button"
          onClick={() => void pushChanges()}
          disabled={isPushing}
          className="inline-flex items-center gap-1.5 rounded-md border bg-background px-3 py-1.5 font-medium text-foreground hover:bg-muted disabled:cursor-wait disabled:opacity-60"
        >
          <CloudUpload className="h-4 w-4" aria-hidden="true" />
          {isPushing ? "Pushing…" : pendingCount ? `Push changes (${pendingCount})` : "Sync now"}
        </button>
      </div>

      {needsSignIn && !showDetails ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-center gap-2 border-b border-amber-300 bg-amber-50/70 px-4 py-1.5 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/70 dark:text-amber-100"
        >
          <span>Sync paused</span>
          <button
            type="button"
            onClick={onSignIn}
            className="rounded-md border border-current px-2 py-0.5 font-medium"
          >
            Sign in again
          </button>
        </div>
      ) : null}
      {needsSignIn && showDetails ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-center gap-2 border-b border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
        >
          <span>
            Cloud sync is paused until you sign in again. Pending changes and conflict copies remain
            on this device.
          </span>
          <button
            type="button"
            onClick={onSignIn}
            className="rounded-md border border-current px-3 py-1 font-medium"
          >
            Sign in again
          </button>
        </div>
      ) : null}
    </>
  );
}
