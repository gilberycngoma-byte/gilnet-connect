import { useEffect, useState } from "react";
import { CloudUpload } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { useSession } from "@/lib/auth";
import { keys, read, useStored } from "@/lib/db";
import { normalizeMessageReceiverForSync, synchronizeNow } from "@/lib/supabaseSync";

type PendingChange = {
  kind: string;
  id: string;
  payload: Record<string, unknown>;
  deleted: boolean;
};

const APPROVABLE_SYNC_KINDS = new Set([
  "rooms",
  "reservations",
  "notices",
  "messages",
  "payments",
  "stock_movements",
  "service_bookings",
  "guest_profiles",
  "housekeeping_tasks",
  "housekeeping_reports",
  "maintenance_requests",
  "preventive_maintenance",
  "lost_found",
  "night_audit_reports",
  "cash_handovers",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pendingChange(value: unknown): PendingChange | null {
  if (
    !isRecord(value) ||
    typeof value["kind"] !== "string" ||
    typeof value["id"] !== "string" ||
    !isRecord(value["payload"]) ||
    typeof value["deleted"] !== "boolean"
  ) {
    return null;
  }
  return {
    kind: value["kind"],
    id: value["id"],
    payload: value["payload"],
    deleted: value["deleted"],
  };
}

function canApproveChange(change: PendingChange) {
  if (!APPROVABLE_SYNC_KINDS.has(change.kind)) return false;
  if (change.kind !== "messages") return true;
  const receiverType = change.payload["receiver_type"] ?? change.payload["recipient_type"];
  return (
    receiverType !== "specific" &&
    receiverType !== "individual" &&
    change.payload["receiver_staff_id"] == null
  );
}

function pendingChangeLabel(change: PendingChange) {
  const labels: Record<string, string> = {
    rooms: "Room",
    reservations: "Reservation",
    notices: "Notice",
    messages: "Message",
    menu: "Restaurant item",
    sales: "Sale",
    payments: "Payment",
    stock_movements: "Stock movement",
    service_bookings: "Service booking",
    guest_profiles: "Guest profile",
    housekeeping_tasks: "Housekeeping task",
    housekeeping_reports: "Housekeeping report",
    maintenance_requests: "Maintenance request",
    preventive_maintenance: "Preventive maintenance",
    lost_found: "Lost and found",
    night_audit_reports: "Night Audit",
    cash_handovers: "Cash handover",
  };
  const reference =
    change.payload["number"] ??
    change.payload["room_number"] ??
    change.payload["guest_name"] ??
    change.payload["full_name"] ??
    change.payload["event_name"];
  return `${labels[change.kind] ?? change.kind}: ${
    typeof reference === "string" && reference.trim() ? reference : change.id.slice(0, 8)
  }`;
}

type SyncStatusNoticeProps = {
  code: string;
  onSignIn: () => void;
};

export function SyncStatusNotice({ code, onSignIn }: SyncStatusNoticeProps) {
  const session = useSession();
  const syncStatus = useStored<string>("gilnet_sync_status", "Connecting…");
  const outbox = useStored<Record<string, unknown>>(keys.outbox(code), {});
  const [showDetails, setShowDetails] = useState(true);
  const [isPushing, setIsPushing] = useState(false);
  const pendingCount = Object.keys(outbox).length;
  const pendingChanges = Object.entries(outbox)
    .map(([key, value]) => ({ key, change: pendingChange(value) }))
    .filter(
      (item): item is { key: string; change: PendingChange } =>
        item.change !== null && canApproveChange(item.change),
    );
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

  const pushChangesNow = async (pendingBefore: number) => {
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
  };

  const pushChanges = async () => {
    if (isPushing) return;
    setIsPushing(true);
    try {
      await pushChangesNow(pendingCount);
    } catch (error) {
      console.error("Manual cloud sync failed.", error);
      toast.error("Manual cloud sync failed. Your local changes are still saved.");
    } finally {
      setIsPushing(false);
    }
  };

  const approveAndPush = async (key: string, change: PendingChange) => {
    if (isPushing || session?.role !== "Front Desk Supervisor") return;
    setIsPushing(true);
    try {
      const payload =
        change.kind === "messages"
          ? normalizeMessageReceiverForSync(change.payload)
          : change.payload;
      const { error } = await supabase.rpc("gpm_approve_sync_override", {
        p_kind: change.kind,
        p_id: change.id,
        p_payload: JSON.parse(JSON.stringify(payload)) as Json,
        p_revision: read<Record<string, number>>(keys.revisions(code), {})[key] ?? 0,
        p_deleted: change.deleted,
      });
      if (error) throw error;
      await pushChangesNow(pendingCount);
    } catch (error) {
      console.error("Could not approve and push the queued change.", error);
      toast.error(error instanceof Error ? error.message : "Could not approve this change.");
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

      {session?.role === "Front Desk Supervisor" && pendingChanges.length > 0 ? (
        <section
          aria-label="Queued change approvals"
          className="space-y-2 border-b bg-background px-4 py-3"
        >
          <div>
            <h2 className="text-sm font-semibold">Review queued changes</h2>
            <p className="text-xs text-muted-foreground">
              Approvals apply only to the selected record version. Revision conflicts and business
              validation still apply.
            </p>
          </div>
          <ul className="space-y-2">
            {pendingChanges.map(({ key, change }) => (
              <li
                key={key}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm"
              >
                <span>{pendingChangeLabel(change)}</span>
                <button
                  type="button"
                  onClick={() => void approveAndPush(key, change)}
                  disabled={isPushing}
                  className="rounded-md border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:cursor-wait disabled:opacity-60"
                >
                  {isPushing ? "Pushing…" : "Approve & push"}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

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
