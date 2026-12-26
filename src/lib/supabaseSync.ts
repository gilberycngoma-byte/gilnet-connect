import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { Network } from "@capacitor/network";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { keys, read, write } from "./db";
import { can, getCurrentUser, loadIdentity } from "./auth";
import { getAppPreferences } from "./app-preferences";
import { DEPARTMENTS, type Property } from "./types";
import { toast } from "sonner";
import { listPrivateMessages } from "./messages.functions";
import { isMessageSentByStaff, isPrivateMessageForStaff } from "./privateMessages";
import { flushPendingPropertyActivities } from "./activity";
import { getElectronBridge } from "./electron";
import { mergeRoomLayoutCache } from "./room-layout";

type Kind =
  | "rooms"
  | "reservations"
  | "notices"
  | "messages"
  | "menu"
  | "sales"
  | "payments"
  | "stock_movements"
  | "service_bookings"
  | "guest_profiles"
  | "housekeeping_tasks"
  | "housekeeping_reports"
  | "maintenance_requests"
  | "preventive_maintenance"
  | "lost_found"
  | "night_audit_reports"
  | "cash_handovers";
type Row = {
  id?: string;
  number?: string;
  to_department?: string;
  sender_staff_id?: string | null;
  receiver_staff_id?: string | null;
  [key: string]: unknown;
};
type Change = {
  kind: Kind;
  id: string;
  payload: Row;
  deleted: boolean;
  localKey: string;
  basePayload?: Row | null;
};
type Outbox = Record<string, Change>;
type CloudRow = {
  kind: string;
  id: string;
  payload: Json;
  revision: number;
  deleted: boolean;
  receiver_staff_id: string | null;
  is_private: boolean;
};
type CloudIndexRow = Pick<CloudRow, "kind" | "id" | "revision" | "deleted">;
type CloudRevision = CloudIndexRow & Pick<CloudRow, "is_private">;
export type SyncConflict = {
  local: Change;
  remote: CloudRow | null;
  remoteLoaded: boolean;
};
export type SyncConflicts = Record<string, SyncConflict>;

function roomOperationPayload(payload: Row): Row {
  const operational = { ...payload };
  delete operational["type"];
  delete operational["floor"];
  delete operational["display_order"];
  return operational;
}

const listKey = (c: string, kind: Kind, dept?: string) => {
  switch (kind) {
    case "messages":
      return keys.messages(c, dept ?? "All Staff");
    case "stock_movements":
      return keys.menuStockMovements(c);
    case "service_bookings":
      return keys.serviceBookings(c);
    case "guest_profiles":
      return keys.guestProfiles(c);
    case "housekeeping_tasks":
      return keys.housekeepingTasks(c);
    case "housekeeping_reports":
      return keys.housekeepingReports(c);
    case "maintenance_requests":
      return keys.maintenanceRequests(c);
    case "preventive_maintenance":
      return keys.preventiveMaintenance(c);
    case "lost_found":
      return keys.lostFound(c);
    case "night_audit_reports":
      return keys.nightAuditReports(c);
    case "cash_handovers":
      return keys.cashHandovers(c);
    default:
      return keys[kind](c);
  }
};
const SYNC_KINDS: Kind[] = [
  "rooms",
  "reservations",
  "notices",
  "messages",
  "menu",
  "sales",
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
];

function isRoleRestrictedSyncError(message: string) {
  return (
    message.startsWith("Permission denied") ||
    message.startsWith("Night audit records are") ||
    message.startsWith("Only Admin or Front Desk can add") ||
    message.startsWith("Only Maintenance or management can close") ||
    message === "Only message participants can update this message"
  );
}
export function shouldRetainRemovedHistory(
  kind: string,
  id: string,
  allowDeletedIds: ReadonlySet<string>,
) {
  return (
    (kind === "payments" || kind === "reservations") &&
    !(kind === "reservations" && allowDeletedIds.has(id))
  );
}
const directKeyPrefix = (c: string) => `gilnet_cloud250_direct_messages_${c}_`;
const SYNC_FALLBACK_INTERVAL_MS = 60_000;
const SYNC_METADATA_CACHE_MS = SYNC_FALLBACK_INTERVAL_MS;
const INITIAL_SYNC_RETRY_DELAY_MS = 2_000;
const MAX_SYNC_RETRY_DELAY_MS = 60_000;
const remoteIndexKey = (c: string) => `gilnet_cloud250_remote_index_${c}`;
const remotePullAtKey = (c: string) => `gilnet_cloud250_remote_pull_at_${c}`;
const remoteChangeSequenceKey = (c: string) => `gilnet_cloud250_remote_change_sequence_${c}`;
const remoteSyncedSequenceKey = (c: string) => `gilnet_cloud250_remote_synced_sequence_${c}`;
const propertyResetRevisionKey = (c: string) => `gilnet_cloud250_reset_revision_${c}`;
const resetOperationalKinds = new Set<Kind>([
  "reservations",
  "sales",
  "payments",
  "stock_movements",
  "service_bookings",
  "guest_profiles",
]);

export function shouldRefreshRemoteIndex(
  lastPulledAt: number,
  syncedSequence: number,
  changeSequence: number,
  now = Date.now(),
) {
  return (
    !Number.isFinite(lastPulledAt) ||
    lastPulledAt <= 0 ||
    now < lastPulledAt ||
    now - lastPulledAt >= SYNC_METADATA_CACHE_MS ||
    syncedSequence !== changeSequence
  );
}

function markRemoteIndexDirty(code: string) {
  const key = remoteChangeSequenceKey(code);
  const current = read<number>(key, 0);
  write(key, Number.isSafeInteger(current) && current >= 0 ? current + 1 : 1, false);
}

function clearResetOperationalData(code: string) {
  for (const kind of resetOperationalKinds) {
    write(listKey(code, kind), [], false);
  }

  const rooms = read<Row[]>(keys.rooms(code), []);
  write(
    keys.rooms(code),
    rooms.map((room) => {
      if (
        room["status"] !== "Occupied" &&
        !["guestName", "checkIn", "checkOut", "reservationId", "dnd", "pax"].some((key) =>
          Object.prototype.hasOwnProperty.call(room, key),
        )
      ) {
        return room;
      }
      const roomDetails = { ...room };
      delete roomDetails["guestName"];
      delete roomDetails["checkIn"];
      delete roomDetails["checkOut"];
      delete roomDetails["reservationId"];
      delete roomDetails["dnd"];
      delete roomDetails["pax"];
      if (room["status"] === "Occupied") roomDetails["status"] = "Dirty";
      return roomDetails;
    }),
    false,
  );

  const outbox = read<Outbox>(keys.outbox(code), {});
  for (const [key, change] of Object.entries(outbox)) {
    if (
      resetOperationalKinds.has(change.kind) ||
      (change.kind === "rooms" &&
        (change.payload["status"] === "Occupied" ||
          ["guestName", "checkIn", "checkOut", "reservationId"].some((field) =>
            Object.prototype.hasOwnProperty.call(change.payload, field),
          )))
    ) {
      delete outbox[key];
    }
  }
  write(keys.outbox(code), outbox, false);

  const conflicts = read<SyncConflicts>(keys.syncConflicts(code), {});
  for (const [key, conflict] of Object.entries(conflicts)) {
    if (
      resetOperationalKinds.has(conflict.local.kind) ||
      (conflict.local.kind === "rooms" &&
        (conflict.local.payload["status"] === "Occupied" ||
          ["guestName", "checkIn", "checkOut", "reservationId"].some((field) =>
            Object.prototype.hasOwnProperty.call(conflict.local.payload, field),
          )))
    ) {
      delete conflicts[key];
    }
  }
  write(keys.syncConflicts(code), conflicts, false);

  const revisions = read<Record<string, number>>(keys.revisions(code), {});
  for (const key of Object.keys(revisions)) {
    if (resetOperationalKinds.has(key.slice(0, key.indexOf(":")) as Kind)) delete revisions[key];
  }
  write(keys.revisions(code), revisions, false);

  const remoteIndex = read<CloudIndexRow[]>(remoteIndexKey(code), []);
  write(
    remoteIndexKey(code),
    remoteIndex.filter((row) => !resetOperationalKinds.has(row.kind as Kind)),
    false,
  );
  markRemoteIndexDirty(code);
}

async function refreshPropertyResetRevision(code: string): Promise<number> {
  const { data, error } = await supabase
    .from("properties")
    .select("operational_reset_revision")
    .eq("code", code)
    .maybeSingle();
  if (error) throw error;
  const revision = data?.operational_reset_revision;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
    throw new Error("The property reset revision is invalid.");
  }

  const knownRevision = read<number>(propertyResetRevisionKey(code), 0);
  if (!Number.isSafeInteger(knownRevision) || knownRevision < 0 || knownRevision !== revision) {
    clearResetOperationalData(code);
    write(propertyResetRevisionKey(code), revision, false);
  }
  return revision;
}

export function syncInBackground(_table: string, _row: unknown) {
  // All writes are captured by the store listener, including deletions.
}

let started = false;
let busy = false;
let syncRequested = false;
let forceSyncRequested = false;
let stopped = false;
let activeChannel: ReturnType<typeof supabase.channel> | null = null;
let activePropertyCode = "";
let activeStaffId = "";
let nativeNetworkConnected: boolean | null = null;
let nativeNetworkMonitoring = false;
let nativeResumeMonitoring = false;
let syncRetryTimer: number | null = null;
let syncRetryDelay = INITIAL_SYNC_RETRY_DELAY_MS;

function canSyncWhileHidden() {
  return document.visibilityState !== "hidden" || Boolean(getElectronBridge());
}

function status(text: string) {
  write("gilnet_sync_status", text, false);
}

function syncErrorMessage(error: unknown) {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  if (typeof error === "object" && error !== null) {
    const message = Reflect.get(error, "message");
    if (typeof message === "string" && message.trim()) return message;
  }
  return "Cloud sync failed.";
}

function isTransientSyncError(error: unknown) {
  const message = syncErrorMessage(error).toLowerCase();
  return (
    error instanceof TypeError ||
    /failed to fetch|network|fetch failed|timeout|timed out|temporarily unavailable|econnreset|connection reset|connection refused|502|503|504/.test(
      message,
    )
  );
}

function clearSyncRetry(resetDelay = false) {
  if (syncRetryTimer !== null) {
    window.clearTimeout(syncRetryTimer);
    syncRetryTimer = null;
  }
  if (resetDelay) syncRetryDelay = INITIAL_SYNC_RETRY_DELAY_MS;
}

function scheduleSyncRetry() {
  if (
    stopped ||
    syncRetryTimer !== null ||
    !(Capacitor.isNativePlatform() && nativeNetworkConnected !== null
      ? nativeNetworkConnected
      : navigator.onLine) ||
    !canSyncWhileHidden()
  ) {
    return;
  }

  const delay = syncRetryDelay;
  syncRetryDelay = Math.min(syncRetryDelay * 2, MAX_SYNC_RETRY_DELAY_MS);
  syncRetryTimer = window.setTimeout(() => {
    syncRetryTimer = null;
    void synchronize();
  }, delay);
}

function reportSyncError(error: unknown) {
  if (isTransientSyncError(error)) {
    status("Cloud unavailable · retrying automatically; changes remain on this device");
    scheduleSyncRetry();
    return;
  }
  status(syncErrorMessage(error));
}

function updateNativeNetworkStatus(connected: boolean) {
  const changed = nativeNetworkConnected !== connected;
  nativeNetworkConnected = connected;
  write("gilnet_network_online", connected, false);
  if (!connected) status("Offline · changes saved on this device");
  else if (changed) {
    const code = getCurrentUser()?.property_code;
    if (code) {
      markRemoteIndexDirty(code);
      void flushPendingPropertyActivities(code);
    }
    void synchronize();
  }
}

function startNativeNetworkMonitoring() {
  if (!Capacitor.isNativePlatform() || nativeNetworkMonitoring) return;
  nativeNetworkMonitoring = true;
  void Network.addListener("networkStatusChange", ({ connected }) => {
    updateNativeNetworkStatus(connected);
  })
    .then(async () => {
      try {
        const { connected } = await Network.getStatus();
        updateNativeNetworkStatus(connected);
      } catch (error: unknown) {
        console.error("Could not check mobile network status.", error);
      }
    })
    .catch((error: unknown) => {
      nativeNetworkMonitoring = false;
      console.error("Could not monitor mobile network status.", error);
    });
}

function startNativeResumeSync() {
  if (!Capacitor.isNativePlatform() || nativeResumeMonitoring) return;
  nativeResumeMonitoring = true;
  void App.addListener("appStateChange", ({ isActive }) => {
    if (!isActive) return;
    void Network.getStatus()
      .then(({ connected }) => updateNativeNetworkStatus(connected))
      .catch((error: unknown) => {
        console.error("Could not refresh mobile network status.", error);
      });
    void synchronize();
  }).catch((error: unknown) => {
    nativeResumeMonitoring = false;
    console.error("Could not monitor mobile app resume events.", error);
  });
}

function connectRealtime() {
  const session = getCurrentUser();
  const staffId = session?.staff_id ?? session?.token ?? "";
  if (
    !session ||
    !staffId ||
    (activePropertyCode === session.property_code && activeStaffId === staffId)
  )
    return;
  if (activeChannel) void supabase.removeChannel(activeChannel);
  activePropertyCode = session.property_code;
  activeStaffId = staffId;
  const code = session.property_code;
  activeChannel = supabase
    .channel(`gpm-staff-${staffId}`)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "operation_rows",
        filter: `receiver_staff_id=eq.${staffId}`,
      },
      (event) => {
        markRemoteIndexDirty(code);
        if (event.eventType === "INSERT") {
          const row = event.new as {
            property_code?: string;
            kind?: string;
            is_private?: boolean;
            payload?: Record<string, unknown>;
          };
          const message = row.payload;
          if (
            row.property_code === code &&
            row.kind === "messages" &&
            row.is_private &&
            message &&
            message["receiver_staff_id"] === staffId &&
            isPrivateMessageForStaff(message, staffId) &&
            message["sender_staff_id"] !== staffId
          ) {
            if (getAppPreferences(code, staffId).messageNotifications) {
              const sender =
                typeof message["from_user"] === "string" ? message["from_user"] : "Staff";
              const text =
                typeof message["message"] === "string"
                  ? message["message"]
                  : "Sent you a private message.";
              toast(`Private message from ${sender}`, { description: text.slice(0, 120) });
              if (
                getAppPreferences(code, staffId).desktopNotifications &&
                typeof Notification !== "undefined" &&
                Notification.permission === "granted"
              ) {
                try {
                  new Notification(`Private message from ${sender}`, {
                    body: text.slice(0, 120),
                    icon: "/gilnet-logo.png",
                  });
                } catch (error) {
                  console.warn("Could not display private-message notification", error);
                }
              }
            }
          }
        }
        void synchronize();
      },
    )
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "operation_rows",
        filter: `property_code=eq.${code}`,
      },
      () => {
        markRemoteIndexDirty(code);
        void synchronize();
      },
    )
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "properties", filter: `code=eq.${code}` },
      (event) => {
        const property = event.new as Property & {
          code: string;
          operational_reset_revision?: number;
          operational_sync_revision?: number;
        };
        if (property.code !== code) return;
        const previous = read<typeof property | null>(keys.property(code), null);
        write(keys.property(code), property, false);
        if (
          previous?.operational_reset_revision !== property.operational_reset_revision ||
          previous?.operational_sync_revision !== property.operational_sync_revision
        ) {
          markRemoteIndexDirty(code);
          void synchronize(true);
        }
      },
    )
    .subscribe((state) => {
      if (state === "SUBSCRIBED") {
        markRemoteIndexDirty(code);
        void synchronize();
      }
      if (state === "CHANNEL_ERROR" || state === "TIMED_OUT")
        console.warn("GILNET realtime connection failed", state);
    });
}

export function startSyncLoop() {
  if (started) return;
  started = true;
  const flushActivities = () => {
    const code = getCurrentUser()?.property_code;
    if (code) void flushPendingPropertyActivities(code);
  };
  flushActivities();
  window.addEventListener("online", flushActivities);
  startNativeNetworkMonitoring();
  startNativeResumeSync();
  window.addEventListener("gilnet-store", (event) => {
    const detail = (event as CustomEvent).detail;
    const session = getCurrentUser();
    if (!session || !detail?.sync || !Array.isArray(detail.value)) return;
    const code = session.property_code;
    const kind = SYNC_KINDS.find((candidate) =>
      candidate === "messages"
        ? detail.key.startsWith(`gilnet_cloud250_messages_${code}_`) ||
          detail.key.startsWith(directKeyPrefix(code))
        : detail.key === listKey(code, candidate),
    );
    if (!kind) return;

    const before = (Array.isArray(detail.previous) ? detail.previous : []) as Row[];
    const after = detail.value as Row[];
    const id = (row: Row) => String(kind === "rooms" ? row.number : row.id);
    const allowDeletedIds = new Set<string>(
      Array.isArray(detail.allowDeletedIds) ? detail.allowDeletedIds.map(String) : [],
    );
    const removedHistory = before.filter(
      (row) =>
        shouldRetainRemovedHistory(kind, id(row), allowDeletedIds) &&
        !after.some((item) => id(item) === id(row)),
    );
    if (removedHistory.length) {
      write(detail.key, [...after, ...removedHistory], false);
      return;
    }
    const queue = read<Outbox>(keys.outbox(code), {});
    for (const row of after) {
      if (JSON.stringify(before.find((prior) => id(prior) === id(row))) !== JSON.stringify(row)) {
        const key = `${kind}:${id(row)}`;
        const existing = queue[key];
        const prior = before.find((candidate) => id(candidate) === id(row));
        queue[key] = {
          kind,
          id: id(row),
          payload: row,
          deleted: false,
          localKey: detail.key,
          basePayload: existing ? (existing.basePayload ?? null) : (prior ?? null),
        };
      }
    }
    for (const row of before) {
      if (!after.some((current) => id(current) === id(row))) {
        const key = `${kind}:${id(row)}`;
        const existing = queue[key];
        queue[key] = {
          kind,
          id: id(row),
          payload: row,
          deleted: true,
          localKey: detail.key,
          basePayload: existing ? (existing.basePayload ?? null) : row,
        };
      }
    }
    write(keys.outbox(code), queue, false);
    const conflicts = read<SyncConflicts>(keys.syncConflicts(code), {});
    let updatedConflict = false;
    for (const [key, change] of Object.entries(queue)) {
      if (conflicts[key]) {
        conflicts[key] = { ...conflicts[key], local: change };
        updatedConflict = true;
      }
    }
    if (updatedConflict) write(keys.syncConflicts(code), conflicts, false);
    status("Pending sync");
    void synchronize();
  });
  window.addEventListener("online", () => {
    const code = getCurrentUser()?.property_code;
    if (code) markRemoteIndexDirty(code);
    void synchronize();
  });
  const refreshOnActive = () => {
    const code = getCurrentUser()?.property_code;
    if (code) markRemoteIndexDirty(code);
    void synchronize();
  };
  window.addEventListener("focus", refreshOnActive);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshOnActive();
  });
  window.setInterval(() => {
    if (canSyncWhileHidden()) refreshOnActive();
  }, SYNC_FALLBACK_INTERVAL_MS);
  connectRealtime();
  const code = getCurrentUser()?.property_code;
  if (code) markRemoteIndexDirty(code);
  void synchronize();
}

function rowId(kind: Kind, row: Row) {
  return String(kind === "rooms" ? (row.number ?? "") : (row.id ?? ""));
}

export function normalizeMessageReceiverForSync(payload: Row): Row {
  const receiverType = payload["receiver_type"] ?? payload["recipient_type"];
  if (receiverType === "department" || receiverType === "all_staffs" || receiverType === "all") {
    return { ...payload, receiver_type: "all" };
  }
  if (receiverType === "individual" || receiverType === "specific") {
    return { ...payload, receiver_type: "specific" };
  }
  return payload;
}

function directConversationKey(code: string, row: Row) {
  const sender = row.sender_staff_id;
  const receiver = row.receiver_staff_id;
  if (typeof sender !== "string" || typeof receiver !== "string") return null;
  return keys.directMessages(code, sender, receiver);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

const missingValue = Symbol("missing");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameJsonValue(left: unknown, right: unknown) {
  if (left === missingValue || right === missingValue) return left === right;
  return stableJson(left) === stableJson(right);
}

function mergeJsonValue(
  base: unknown,
  local: unknown,
  remote: unknown,
): { ok: true; value: unknown } | { ok: false } {
  if (sameJsonValue(local, base)) return { ok: true, value: remote };
  if (sameJsonValue(remote, base) || sameJsonValue(local, remote)) {
    return { ok: true, value: local };
  }
  if (!isRecord(base) || !isRecord(local) || !isRecord(remote)) return { ok: false };

  const keysToMerge = new Set([
    ...Object.keys(base),
    ...Object.keys(local),
    ...Object.keys(remote),
  ]);
  const mergedEntries: [string, unknown][] = [];
  for (const key of keysToMerge) {
    const merged = mergeJsonValue(
      Object.prototype.hasOwnProperty.call(base, key) ? base[key] : missingValue,
      Object.prototype.hasOwnProperty.call(local, key) ? local[key] : missingValue,
      Object.prototype.hasOwnProperty.call(remote, key) ? remote[key] : missingValue,
    );
    if (!merged.ok) return merged;
    if (merged.value !== missingValue) mergedEntries.push([key, merged.value]);
  }
  return { ok: true, value: Object.fromEntries(mergedEntries) };
}

function mergeConcurrentPayload(base: Row, local: Row, remote: Row): Row | null {
  const merged = mergeJsonValue(base, local, remote);
  return merged.ok && isRecord(merged.value) ? merged.value : null;
}

function sameRecordVersion(change: Change, remote: CloudRow | null): remote is CloudRow {
  return (
    !!remote &&
    change.deleted === remote.deleted &&
    stableJson(change.payload) === stableJson(remote.payload)
  );
}

function reconcileEquivalentConflict(
  code: string,
  key: string,
  local: Change,
  remote: CloudRow | null,
): boolean {
  if (!sameRecordVersion(local, remote)) return false;

  const queue = read<Outbox>(keys.outbox(code), {});
  const latestLocal = queue[key] ?? local;
  if (!sameRecordVersion(latestLocal, remote)) return false;
  delete queue[key];
  write(keys.outbox(code), queue, false);

  const revisions = read<Record<string, number>>(keys.revisions(code), {});
  revisions[key] = remote.revision;
  write(keys.revisions(code), revisions, false);

  const conflicts = read<SyncConflicts>(keys.syncConflicts(code), {});
  delete conflicts[key];
  write(keys.syncConflicts(code), conflicts, false);
  return true;
}

function mergeRows(cloud: Row[], changes: Change[], kind: Kind) {
  const ids = new Set(changes.map((change) => change.id));
  const merged = cloud
    .filter((row) => !ids.has(rowId(kind, row)))
    .concat(changes.filter((change) => !change.deleted).map((change) => change.payload));
  if (kind === "rooms") merged.sort((a, b) => Number(a.number) - Number(b.number));
  return merged;
}

export function mergeCloudDelta(local: Row[], cloud: CloudRow[], changes: Change[], kind: Kind) {
  const pendingIds = new Set(changes.map((change) => change.id));
  const replacedIds = new Set([...pendingIds, ...cloud.map((row) => row.id)]);
  const merged = local
    .filter((row) => !replacedIds.has(rowId(kind, row)))
    .concat(
      cloud
        .filter((row) => !row.deleted && !pendingIds.has(row.id))
        .map((row) => row.payload as Row),
      changes.filter((change) => !change.deleted).map((change) => change.payload),
    );
  if (kind === "rooms") merged.sort((a, b) => Number(a.number) - Number(b.number));
  return merged;
}

function setCloudIndexRow(index: Map<string, CloudIndexRow>, row: CloudIndexRow) {
  index.set(`${row.kind}:${row.id}`, row);
}

export async function synchronize(force = false) {
  if (stopped || (!force && !canSyncWhileHidden())) return;
  if (busy) {
    syncRequested = true;
    forceSyncRequested ||= force;
    return;
  }
  let session = getCurrentUser();
  if (!session) return;
  if (
    !(Capacitor.isNativePlatform() && nativeNetworkConnected !== null
      ? nativeNetworkConnected
      : navigator.onLine)
  ) {
    status("Offline · changes saved on this device");
    return;
  }

  clearSyncRetry();
  busy = true;
  syncRequested = false;
  try {
    const {
      data: { session: authSession },
      error: authError,
    } = await supabase.auth.getSession();
    if (authError) throw authError;
    if (!authSession) {
      status("Sign in again to sync changes.");
      return;
    }
    if (session.staff_id !== authSession.user.id) {
      const refreshedSession = await loadIdentity(session.remember, session.property_code);
      if (!refreshedSession) {
        status("The signed-in account is not assigned to a property.");
        return;
      }
      session = refreshedSession;
    }
    const staffId = authSession.user.id;
    if (session.staff_id !== staffId) {
      status("The signed-in account changed. Please sign in again to sync changes.");
      return;
    }

    const isManager = [
      "Admin",
      "Manager",
      "Supervisor",
      "super_admin",
      "property_admin",
      "property_manager",
      "Front Desk Supervisor",
    ].includes(session.role);
    let canPushNightAudit = can(session.role, "night_audit");
    if (!canPushNightAudit) {
      const assignment = await supabase
        .from("night_audit_assignees")
        .select("user_id")
        .eq("property_code", session.property_code)
        .eq("user_id", authSession.user.id)
        .maybeSingle();
      if (assignment.error) throw assignment.error;
      canPushNightAudit = !!assignment.data;
    }
    connectRealtime();
    const code = session.property_code;
    let propertyResetRevision = await refreshPropertyResetRevision(code);
    const queue = read<Outbox>(keys.outbox(code), {});
    const conflicts = read<SyncConflicts>(keys.syncConflicts(code), {});
    const revisions = read<Record<string, number>>(keys.revisions(code), {});
    const localIdsByKind = new Map<string, Set<string>>();
    for (const kind of SYNC_KINDS) {
      const groups = kind === "messages" ? [...DEPARTMENTS] : [undefined];
      const ids = new Set<string>();
      for (const department of groups) {
        for (const row of read<Row[]>(listKey(code, kind, department), [])) {
          const id = rowId(kind, row);
          if (id) ids.add(id);
        }
      }
      localIdsByKind.set(kind, ids);
    }

    const cachedIndex = read<CloudIndexRow[] | null>(remoteIndexKey(code), null);
    const cachedPullAt = read<number>(remotePullAtKey(code), 0);
    const changeSequence = read<number>(remoteChangeSequenceKey(code), 0);
    const syncedSequence = read<number>(remoteSyncedSequenceKey(code), 0);
    const refreshRemote =
      !Array.isArray(cachedIndex) ||
      shouldRefreshRemoteIndex(cachedPullAt, syncedSequence, changeSequence);
    let cloudIndex: CloudIndexRow[] = Array.isArray(cachedIndex) ? cachedIndex : [];
    let cloudIndexByKey = new Map(cloudIndex.map((row) => [`${row.kind}:${row.id}`, row] as const));
    const remoteMetadata: CloudRevision[] = [];
    const previousRevisions = { ...revisions };

    let deferredRoleRestrictedChanges = 0;
    let deferredNightAuditError = "";
    let deferredSyncError = "";
    let retryDeferredNightAudit = false;
    let deferredReservationOverlapError = "";
    for (const [key, change] of Object.entries(queue)) {
      if (change.kind === "night_audit_reports" && !canPushNightAudit) {
        deferredRoleRestrictedChanges += 1;
        continue;
      }
      const conflict = conflicts[key];
      if (conflict) {
        let currentConflict = conflict;
        if (!conflict.remoteLoaded) {
          const remote = await supabase
            .from("operation_rows")
            .select("*")
            .eq("property_code", code)
            .eq("kind", change.kind)
            .eq("id", change.id)
            .maybeSingle();
          if (remote.error) throw remote.error;
          markRemoteIndexDirty(code);
          const currentConflicts = read<SyncConflicts>(keys.syncConflicts(code), {});
          const latestConflict = currentConflicts[key] ?? conflict;
          const latestChange = read<Outbox>(keys.outbox(code), {})[key] ?? latestConflict.local;
          currentConflict = {
            ...latestConflict,
            local: latestChange,
            remote: remote.data,
            remoteLoaded: true,
          };
          currentConflicts[key] = currentConflict;
          Object.assign(conflicts, currentConflicts);
          write(keys.syncConflicts(code), currentConflicts, false);
        }
        if (currentConflict.remoteLoaded) {
          const latestChange = read<Outbox>(keys.outbox(code), {})[key] ?? currentConflict.local;
          reconcileEquivalentConflict(code, key, latestChange, currentConflict.remote);
        }
        continue;
      }
      if (
        change.kind === "messages" &&
        change.localKey.startsWith(directKeyPrefix(code)) &&
        !isPrivateMessageForStaff(change.payload, staffId)
      ) {
        continue;
      }
      if (
        change.kind === "messages" &&
        (revisions[key] ?? 0) === 0 &&
        !isMessageSentByStaff(change.payload, staffId)
      ) {
        continue;
      }
      if (change.kind === "messages" && change.deleted) {
        const current = read<Outbox>(keys.outbox(code), {});
        delete current[key];
        write(keys.outbox(code), current, false);
        continue;
      }
      const payload = (
        change.kind === "messages"
          ? normalizeMessageReceiverForSync(change.payload)
          : change.kind === "rooms"
            ? roomOperationPayload(change.payload)
            : change.payload
      ) as Json;
      const result =
        change.kind === "rooms"
          ? await supabase.rpc("gpm_mutate_room", {
              p_id: change.id,
              p_payload: payload,
              p_revision: revisions[key] ?? 0,
              p_reset_revision: propertyResetRevision,
              p_deleted: change.deleted,
            })
          : await supabase.rpc("gpm_mutate", {
              p_kind: change.kind,
              p_id: change.id,
              p_payload: payload,
              p_revision: revisions[key] ?? 0,
              p_reset_revision: propertyResetRevision,
              p_deleted: change.deleted,
            });
      if (result.error) {
        if (result.error.message.startsWith("Property data was reset.")) {
          propertyResetRevision = await refreshPropertyResetRevision(code);
          status("Property data was reset. Stale local operational changes were cleared.");
          void synchronize(true);
          return;
        }
        if (isTransientSyncError(result.error)) {
          reportSyncError(result.error);
          return;
        }
        if (result.error.message.includes("Conflict: another device changed this record.")) {
          const current = read<Outbox>(keys.outbox(code), {});
          const latestLocal = current[key] ?? change;
          const currentConflicts = read<SyncConflicts>(keys.syncConflicts(code), {});
          const newConflict: SyncConflict = {
            local: latestLocal,
            remote: null,
            remoteLoaded: false,
          };
          currentConflicts[key] = newConflict;
          Object.assign(conflicts, currentConflicts);
          write(keys.syncConflicts(code), currentConflicts, false);
          const remote = await supabase
            .from("operation_rows")
            .select("*")
            .eq("property_code", code)
            .eq("kind", change.kind)
            .eq("id", change.id)
            .maybeSingle();
          if (remote.error) throw remote.error;
          markRemoteIndexDirty(code);
          const latestConflicts = read<SyncConflicts>(keys.syncConflicts(code), {});
          const currentConflict = latestConflicts[key] ?? newConflict;
          const latestChange = read<Outbox>(keys.outbox(code), {})[key] ?? currentConflict.local;
          latestConflicts[key] = {
            ...currentConflict,
            local: latestChange,
            remote: remote.data,
            remoteLoaded: true,
          };
          Object.assign(conflicts, latestConflicts);
          write(keys.syncConflicts(code), latestConflicts, false);
          if (reconcileEquivalentConflict(code, key, latestChange, remote.data)) continue;

          let rebasedRevision: number | null = null;
          let rebasedChange: Change | null = null;
          if (!remote.data && latestChange.basePayload === null) {
            rebasedRevision = 0;
            if (latestChange.deleted) {
              const nextQueue = read<Outbox>(keys.outbox(code), {});
              delete nextQueue[key];
              write(keys.outbox(code), nextQueue, false);
            } else {
              rebasedChange = latestChange;
            }
          } else if (remote.data?.deleted && latestChange.deleted) {
            const nextQueue = read<Outbox>(keys.outbox(code), {});
            delete nextQueue[key];
            write(keys.outbox(code), nextQueue, false);
            rebasedRevision = remote.data.revision;
          } else if (
            remote.data &&
            !remote.data.deleted &&
            latestChange.deleted &&
            latestChange.basePayload !== null &&
            latestChange.basePayload !== undefined &&
            isRecord(remote.data.payload) &&
            stableJson(latestChange.basePayload) === stableJson(remote.data.payload)
          ) {
            rebasedRevision = remote.data.revision;
            rebasedChange = { ...latestChange, basePayload: remote.data.payload };
          } else if (
            remote.data &&
            !remote.data.deleted &&
            !latestChange.deleted &&
            latestChange.basePayload !== null &&
            latestChange.basePayload !== undefined &&
            isRecord(remote.data.payload)
          ) {
            const mergedPayload = mergeConcurrentPayload(
              latestChange.basePayload,
              latestChange.payload,
              remote.data.payload,
            );
            if (mergedPayload) {
              rebasedRevision = remote.data.revision;
              if (stableJson(mergedPayload) !== stableJson(remote.data.payload)) {
                rebasedChange = {
                  ...latestChange,
                  payload: mergedPayload,
                  basePayload: remote.data.payload,
                };
              }
            }
          }

          if (rebasedRevision !== null) {
            const nextQueue = read<Outbox>(keys.outbox(code), {});
            if (rebasedChange) nextQueue[key] = rebasedChange;
            else delete nextQueue[key];
            write(keys.outbox(code), nextQueue, false);

            const nextRevisions = read<Record<string, number>>(keys.revisions(code), {});
            nextRevisions[key] = rebasedRevision;
            write(keys.revisions(code), nextRevisions, false);

            const resolvedConflicts = read<SyncConflicts>(keys.syncConflicts(code), {});
            delete resolvedConflicts[key];
            write(keys.syncConflicts(code), resolvedConflicts, false);
            continue;
          }

          continue;
        }
        if (isRoleRestrictedSyncError(result.error.message)) {
          deferredRoleRestrictedChanges += 1;
          continue;
        }
        if (change.kind === "night_audit_reports") {
          deferredNightAuditError = result.error.message;
          retryDeferredNightAudit ||= isTransientSyncError(result.error);
          continue;
        }
        if (result.error.message.includes("Another active reservation overlaps this room stay.")) {
          deferredReservationOverlapError = result.error.message;
          continue;
        }
        deferredSyncError ||= `${change.kind}: ${result.error.message}`;
        continue;
      }
      if (
        typeof result.data !== "number" ||
        !Number.isSafeInteger(result.data) ||
        result.data < 0
      ) {
        deferredSyncError ||= `Cloud sync returned an invalid revision for ${change.kind}.`;
        continue;
      }
      const revision = result.data;
      revisions[key] = revision;
      if (change.kind !== "messages" || !change.localKey.startsWith(directKeyPrefix(code))) {
        setCloudIndexRow(cloudIndexByKey, {
          kind: change.kind,
          id: change.id,
          revision,
          deleted: change.deleted,
        });
      }
      write(keys.revisions(code), revisions, false);
      const current = read<Outbox>(keys.outbox(code), {});
      if (JSON.stringify(current[key]) === JSON.stringify(change)) delete current[key];
      write(keys.outbox(code), current, false);
    }

    if (refreshRemote) {
      for (let offset = 0; ; offset += 1000) {
        const messageRows = await supabase
          .from("operation_rows")
          .select("id, revision")
          .eq("property_code", code)
          .eq("kind", "messages")
          .eq("deleted", false)
          .order("id")
          .range(offset, offset + 999);
        if (messageRows.error) throw messageRows.error;
        for (const row of messageRows.data) {
          const key = `messages:${row.id}`;
          if (!queue[key]) revisions[key] = Math.max(revisions[key] ?? 0, row.revision);
        }
        if (messageRows.data.length < 1000) break;
      }

      for (let offset = 0; ; offset += 1000) {
        const page = await supabase
          .from("operation_rows")
          .select("kind, id, revision, deleted, is_private")
          .eq("property_code", code)
          .eq("is_private", false)
          .order("kind")
          .order("id")
          .range(offset, offset + 999);
        if (page.error) throw page.error;
        remoteMetadata.push(...page.data);
        if (page.data.length < 1000) break;
      }

      cloudIndex = remoteMetadata.map(({ kind, id, revision, deleted }) => ({
        kind,
        id,
        revision,
        deleted,
      }));
      cloudIndexByKey = new Map(cloudIndex.map((row) => [`${row.kind}:${row.id}`, row] as const));
      for (const row of remoteMetadata) {
        const key = `${row.kind}:${row.id}`;
        if (!queue[key]) revisions[key] = Math.max(revisions[key] ?? 0, row.revision);
      }
      write(keys.revisions(code), revisions, false);
    }

    const pendingBeforePull = read<Outbox>(keys.outbox(code), {});
    const changedMetadata = refreshRemote
      ? remoteMetadata.filter((row) => {
          const key = `${row.kind}:${row.id}`;
          if (!SYNC_KINDS.includes(row.kind as Kind) || pendingBeforePull[key]) return false;
          const localIds = localIdsByKind.get(row.kind);
          const isLocal = localIds?.has(row.id) ?? false;
          return (
            (previousRevisions[key] ?? 0) !== row.revision || (row.deleted ? isLocal : !isLocal)
          );
        })
      : [];
    const all: CloudRow[] = changedMetadata
      .filter((row) => row.deleted)
      .map((row) => ({
        ...row,
        payload: null,
        receiver_staff_id: null,
      }));
    const rowsByKind = new Map<string, CloudRevision[]>();
    for (const row of changedMetadata) {
      if (row.deleted) continue;
      const rows = rowsByKind.get(row.kind) ?? [];
      rows.push(row);
      rowsByKind.set(row.kind, rows);
    }
    for (const [kind, metadata] of rowsByKind) {
      for (let offset = 0; offset < metadata.length; offset += 100) {
        const batch = metadata.slice(offset, offset + 100);
        const page = await supabase
          .from("operation_rows")
          .select("*")
          .eq("property_code", code)
          .eq("kind", kind)
          .eq("is_private", false)
          .in(
            "id",
            batch.map((row) => row.id),
          )
          .range(0, batch.length - 1);
        if (page.error) throw page.error;
        const rowsById = new Map<string, CloudRow>(page.data.map((row) => [row.id, row]));
        for (const row of batch) {
          const cloudRow = rowsById.get(row.id);
          if (!cloudRow) {
            throw new Error(`Cloud sync could not load changed ${kind} row ${row.id}.`);
          }
          all.push(cloudRow);
          setCloudIndexRow(cloudIndexByKey, cloudRow);
        }
      }
    }
    cloudIndex = [...cloudIndexByKey.values()];

    let discoveredLocalChange = false;
    const existingCloudPaymentIds = new Set(
      cloudIndex.filter((row) => row.kind === "payments").map((row) => row.id),
    );
    const paymentKey = keys.payments(code);
    const queuedPayments = read<Outbox>(keys.outbox(code), {});
    for (const payment of read<Row[]>(paymentKey, [])) {
      const paymentId = String(payment.id);
      const key = `payments:${paymentId}`;
      if (payment.id && !existingCloudPaymentIds.has(paymentId) && !queuedPayments[key]) {
        queuedPayments[key] = {
          kind: "payments",
          id: paymentId,
          payload: payment,
          deleted: false,
          localKey: paymentKey,
          basePayload: null,
        };
        discoveredLocalChange = true;
      }
    }
    write(keys.outbox(code), queuedPayments, false);
    const existingCloudStockMovementIds = new Set(
      cloudIndex.filter((row) => row.kind === "stock_movements").map((row) => row.id),
    );
    const stockMovementKey = keys.menuStockMovements(code);
    const queuedStockMovements = read<Outbox>(keys.outbox(code), {});
    for (const movement of read<Row[]>(stockMovementKey, [])) {
      const movementId = String(movement.id);
      const key = `stock_movements:${movementId}`;
      if (
        movement.id &&
        !existingCloudStockMovementIds.has(movementId) &&
        !queuedStockMovements[key]
      ) {
        queuedStockMovements[key] = {
          kind: "stock_movements",
          id: movementId,
          payload: movement,
          deleted: false,
          localKey: stockMovementKey,
          basePayload: null,
        };
        discoveredLocalChange = true;
      }
    }
    write(keys.outbox(code), queuedStockMovements, false);
    const role = session.role;
    const newKinds: Kind[] = isManager
      ? SYNC_KINDS.filter(
          (kind) => kind !== "messages" && (kind !== "night_audit_reports" || canPushNightAudit),
        )
      : role === "Front Desk Supervisor"
        ? [
            "rooms",
            "reservations",
            "notices",
            "payments",
            "stock_movements",
            "service_bookings",
            "guest_profiles",
            "housekeeping_tasks",
            "housekeeping_reports",
            "maintenance_requests",
            "preventive_maintenance",
            "lost_found",
            "cash_handovers",
          ]
        : role === "Front Desk"
          ? SYNC_KINDS.filter((kind) => kind !== "messages" && kind !== "night_audit_reports")
          : role === "Housekeeping"
            ? [
                "housekeeping_tasks",
                "housekeeping_reports",
                "lost_found",
                "maintenance_requests",
                "preventive_maintenance",
              ]
            : role === "Maintenance"
              ? ["maintenance_requests", "preventive_maintenance"]
              : role === "Restaurant"
                ? ["menu", "sales", "stock_movements", "cash_handovers"]
                : role === "staff"
                  ? ["reservations", "sales", "service_bookings"]
                  : [];
    if (canPushNightAudit && !newKinds.includes("night_audit_reports")) {
      newKinds.push("night_audit_reports");
    }
    const localOperationalQueue = read<Outbox>(keys.outbox(code), {});
    for (const kind of newKinds) {
      const cloudIds = new Set(cloudIndex.filter((row) => row.kind === kind).map((row) => row.id));
      const localKey = listKey(code, kind);
      for (const row of read<Row[]>(localKey, [])) {
        const id = rowId(kind, row);
        const key = `${kind}:${id}`;
        if (typeof row["property_code"] === "string" && row["property_code"] !== code) continue;
        if (id && !cloudIds.has(id) && !localOperationalQueue[key]) {
          localOperationalQueue[key] = {
            kind,
            id,
            payload: { ...row, property_code: code },
            deleted: false,
            localKey,
            basePayload: null,
          };
          discoveredLocalChange = true;
        }
      }
    }
    write(keys.outbox(code), localOperationalQueue, false);
    if (discoveredLocalChange) syncRequested = true;
    const pending = read<Outbox>(keys.outbox(code), {});
    for (const kind of SYNC_KINDS) {
      const groups = kind === "messages" ? [...DEPARTMENTS] : [undefined];
      for (const department of groups) {
        const targetKey = listKey(code, kind, department);
        const localRows = read<Row[]>(targetKey, []);
        const cloud = all.flatMap((row): CloudRow[] => {
          if (row.kind !== kind) return [];
          if (kind !== "messages") return [row];
          if (row.is_private) return [];
          if (row.deleted || (row.payload as Row).to_department === department) return [row];
          return localRows.some((local) => rowId(kind, local) === row.id)
            ? [{ ...row, deleted: true }]
            : [];
        });
        const changes = Object.values(pending).filter(
          (change) => change.kind === kind && change.localKey === targetKey,
        );
        const merged = mergeCloudDelta(localRows, cloud, changes, kind);
        const visibleRows = kind === "rooms" ? mergeRoomLayoutCache(code, merged) : merged;
        if (JSON.stringify(localRows) !== JSON.stringify(visibleRows))
          write(targetKey, visibleRows, false);
      }
    }

    const directRows = refreshRemote
      ? (await listPrivateMessages()).filter(
          (row) =>
            row.kind === "messages" &&
            row.is_private &&
            !row.deleted &&
            isPrivateMessageForStaff(row.payload, staffId),
        )
      : [];
    const directChanges = Object.values(pending).filter(
      (change) =>
        change.kind === "messages" &&
        change.localKey.startsWith(directKeyPrefix(code)) &&
        isPrivateMessageForStaff(change.payload, staffId),
    );
    const conversations = new Set<string>();
    for (const row of directRows) {
      const key = directConversationKey(code, row.payload as Row);
      if (key) conversations.add(key);
    }
    for (const change of directChanges) conversations.add(change.localKey);
    for (const key of conversations) {
      const local = read<Row[]>(key, []);
      const cloud = refreshRemote
        ? directRows
            .filter((row) => directConversationKey(code, row.payload as Row) === key)
            .map((row) => row.payload as Row)
        : local;
      const changes = directChanges.filter((change) => change.localKey === key);
      const merged = refreshRemote
        ? mergeRows(cloud, changes, "messages")
        : mergeCloudDelta(local, [], changes, "messages");
      if (JSON.stringify(local) !== JSON.stringify(merged)) write(key, merged, false);
    }

    for (const row of cloudIndex) {
      const key = `${row.kind}:${row.id}`;
      if (!pending[key]) revisions[key] = row.revision;
    }
    write(keys.revisions(code), revisions, false);
    write(remoteIndexKey(code), cloudIndex, false);
    if (refreshRemote) {
      write(remotePullAtKey(code), Date.now(), false);
      write(remoteSyncedSequenceKey(code), changeSequence, false);
    }
    const hasPendingChanges = Object.keys(read<Outbox>(keys.outbox(code), {})).length > 0;
    const hasSyncConflicts =
      Object.keys(read<SyncConflicts>(keys.syncConflicts(code), {})).length > 0;
    const hasNightAuditPending =
      !canPushNightAudit &&
      Object.values(read<Outbox>(keys.outbox(code), {})).some(
        (change) => change.kind === "night_audit_reports",
      );
    const hasRoleRestrictedPending = deferredRoleRestrictedChanges > 0;
    clearSyncRetry(true);
    if (retryDeferredNightAudit) scheduleSyncRetry();
    status(
      hasSyncConflicts
        ? "Sync conflict · review required"
        : hasPendingChanges
          ? hasNightAuditPending
            ? "Pending sync · Night Audit requires management or assignment"
            : deferredNightAuditError
              ? `Pending sync · Night Audit needs attention: ${deferredNightAuditError}`
              : hasRoleRestrictedPending
                ? "Pending sync · some changes require role access"
                : deferredReservationOverlapError
                  ? `Pending sync · reservation overlap: ${deferredReservationOverlapError}`
                  : deferredSyncError
                    ? `Pending sync · ${deferredSyncError}`
                    : "Pending sync"
          : "Cloud synced",
    );
  } catch (error) {
    const message = syncErrorMessage(error);
    if (message.includes("Only message participants can update this message")) {
      status("Messages stay local for this account");
    } else {
      reportSyncError(error);
    }
  } finally {
    busy = false;
    if (syncRequested && !stopped && (forceSyncRequested || canSyncWhileHidden())) {
      const forceNextSync = forceSyncRequested;
      syncRequested = false;
      forceSyncRequested = false;
      void synchronize(forceNextSync);
    } else if (!syncRequested) {
      forceSyncRequested = false;
    }
  }
}

export async function synchronizeNow() {
  if (busy) {
    syncRequested = true;
    forceSyncRequested = true;
  } else {
    void synchronize(true);
  }

  while (busy || syncRequested) {
    if (stopped) return read<string>("gilnet_sync_status", "Sync stopped.");
    await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
  }

  return read<string>("gilnet_sync_status", "Cloud sync did not run.");
}

export async function requestPropertyDeviceSync() {
  const { data, error } = await supabase.rpc("gpm_request_property_sync");
  if (error) throw error;
  if (typeof data !== "number" || !Number.isSafeInteger(data) || data < 1) {
    throw new Error("The property sync service returned an invalid revision.");
  }
  return synchronizeNow();
}

export function resolveSyncConflict(key: string, keep: "local" | "cloud") {
  const session = getCurrentUser();
  if (!session) return;
  const code = session.property_code;
  const conflicts = read<SyncConflicts>(keys.syncConflicts(code), {});
  const conflict = conflicts[key];
  if (!conflict || !conflict.remoteLoaded) return;

  const queue = read<Outbox>(keys.outbox(code), {});
  if (keep === "local") {
    queue[key] = queue[key] ?? conflict.local;
  } else {
    delete queue[key];
  }
  write(keys.outbox(code), queue, false);

  const revisions = read<Record<string, number>>(keys.revisions(code), {});
  revisions[key] = conflict.remote?.revision ?? 0;
  write(keys.revisions(code), revisions, false);

  delete conflicts[key];
  write(keys.syncConflicts(code), conflicts, false);
  void synchronize();
}

export function stopSync() {
  stopped = true;
  syncRequested = false;
  forceSyncRequested = false;
  clearSyncRetry(true);

  if (activeChannel) void supabase.removeChannel(activeChannel);
  activeChannel = null;
  activePropertyCode = "";
  activeStaffId = "";
}

export function resumeSync() {
  stopped = false;
  startNativeNetworkMonitoring();
  startNativeResumeSync();
  connectRealtime();
  void synchronize();
}
