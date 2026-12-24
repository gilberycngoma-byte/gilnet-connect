import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  currentUser: vi.fn(),
  getSession: vi.fn(),
  electronBridge: null as object | null,
  from: vi.fn(),
  rpc: vi.fn(),
  channel: vi.fn(),
  isMessageSentByStaff: vi.fn(),
  nightAuditAssignee: false,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getSession: state.getSession },
    from: state.from,
    rpc: state.rpc,
    channel: state.channel,
    removeChannel: vi.fn(),
  },
}));

vi.mock("@/lib/auth", () => ({
  can: vi.fn(
    (role: string, action: string) =>
      action !== "night_audit" ||
      [
        "Admin",
        "Manager",
        "Supervisor",
        "Front Desk",
        "super_admin",
        "property_admin",
        "property_manager",
      ].includes(role),
  ),
  getCurrentUser: state.currentUser,
  loadIdentity: vi.fn(),
}));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    read: (key: string, fallback: unknown) =>
      state.values.has(key) ? state.values.get(key) : fallback,
    write: (key: string, value: unknown) => state.values.set(key, value),
  };
});

vi.mock("@/lib/app-preferences", () => ({
  getAppPreferences: vi.fn(() => ({ messageNotifications: false, desktopNotifications: false })),
}));
vi.mock("@/lib/driveBackup", () => ({ backupToSupabase: vi.fn() }));
vi.mock("@/lib/electron", () => ({
  getElectronBridge: vi.fn(() => state.electronBridge),
}));
vi.mock("@/lib/messages.functions", () => ({ listPrivateMessages: vi.fn(async () => []) }));
vi.mock("@/lib/privateMessages", () => ({
  isMessageSentByStaff: state.isMessageSentByStaff,
  isPrivateMessageForStaff: vi.fn(() => true),
}));

import { keys } from "@/lib/db";
import {
  mergeCloudDelta,
  normalizeMessageReceiverForSync,
  requestPropertyDeviceSync,
  shouldRetainRemovedHistory,
  shouldRefreshRemoteIndex,
  synchronize,
  synchronizeNow,
  type SyncConflicts,
} from "@/lib/supabaseSync";

const propertyCode = "HOTEL1";
const localChange = {
  kind: "rooms" as const,
  id: "1",
  payload: { number: "1", status: "Occupied" },
  deleted: false,
  localKey: keys.rooms(propertyCode),
};
const defaultRemoteRow = {
  kind: "rooms",
  id: "1",
  payload: { number: "1", status: "Available" },
  revision: 2,
  deleted: false,
  receiver_staff_id: null,
  is_private: false,
};
let remoteRow: typeof defaultRemoteRow & { payload: Record<string, unknown> } = defaultRemoteRow;

describe("message receiver sync compatibility", () => {
  it.each([
    ["department", "all"],
    ["all_staffs", "all"],
    ["individual", "specific"],
  ])("converts legacy %s routing to the database receiver value", (legacy, expected) => {
    expect(
      normalizeMessageReceiverForSync({ receiver_type: legacy, to_department: "Housekeeping" }),
    ).toMatchObject({ receiver_type: expected, to_department: "Housekeeping" });
  });
});

describe("incremental cloud sync helpers", () => {
  it("only syncs explicitly approved duplicate reservation removals", () => {
    expect(shouldRetainRemovedHistory("reservations", "duplicate", new Set())).toBe(true);
    expect(shouldRetainRemovedHistory("reservations", "duplicate", new Set(["duplicate"]))).toBe(
      false,
    );
    expect(shouldRetainRemovedHistory("payments", "payment", new Set(["payment"]))).toBe(true);
    expect(shouldRetainRemovedHistory("sales", "sale", new Set())).toBe(false);
  });

  it("refreshes the remote index after expiry, invalidation, or a clock rollback", () => {
    const now = 1_000_000;

    expect(shouldRefreshRemoteIndex(now - 30_000, 3, 3, now)).toBe(false);
    expect(shouldRefreshRemoteIndex(now - 60_000, 3, 3, now)).toBe(true);
    expect(shouldRefreshRemoteIndex(now - 5 * 60_000, 3, 3, now)).toBe(true);
    expect(shouldRefreshRemoteIndex(now - 30_000, 3, 4, now)).toBe(true);
    expect(shouldRefreshRemoteIndex(now + 1, 3, 3, now)).toBe(true);
  });

  it("merges changed rows and tombstones without replacing unchanged local rows", () => {
    const merged = mergeCloudDelta(
      [
        { id: "changed", name: "Old" },
        { id: "unchanged", name: "Keep" },
        { id: "deleted", name: "Remove" },
      ],
      [
        {
          kind: "reservations",
          id: "changed",
          payload: { id: "changed", name: "Updated" },
          revision: 2,
          deleted: false,
          receiver_staff_id: null,
          is_private: false,
        },
        {
          kind: "reservations",
          id: "deleted",
          payload: null,
          revision: 3,
          deleted: true,
          receiver_staff_id: null,
          is_private: false,
        },
      ],
      [],
      "reservations",
    );

    expect(merged).toEqual([
      { id: "unchanged", name: "Keep" },
      { id: "changed", name: "Updated" },
    ]);
  });
});

beforeEach(() => {
  remoteRow = defaultRemoteRow;
  state.values.clear();
  state.electronBridge = null;
  state.nightAuditAssignee = false;
  state.getSession.mockClear();
  state.from.mockClear();
  state.channel.mockClear();
  state.isMessageSentByStaff.mockReset().mockReturnValue(true);
  state.currentUser.mockReturnValue({
    property_code: propertyCode,
    staff_id: "staff-1",
    remember: false,
    role: "Admin",
  });
  state.getSession.mockResolvedValue({
    data: { session: { user: { id: "staff-1" } } },
    error: null,
  });
  state.rpc.mockReset().mockResolvedValue({
    data: null,
    error: { message: "Conflict: another device changed this record. Refresh and retry." },
  });
  state.from.mockImplementation((tableName: string) => {
    let columns = "";
    const builder: {
      select: (value: string) => typeof builder;
      eq: () => typeof builder;
      in: () => typeof builder;
      order: () => typeof builder;
      range: () => Promise<{ data: (typeof remoteRow)[]; error: null }>;
      maybeSingle: () => Promise<{
        data:
          typeof remoteRow | { user_id: string } | { operational_reset_revision: number } | null;
        error: null;
      }>;
    } = {
      select(value) {
        columns = value;
        return builder;
      },
      eq() {
        return builder;
      },
      in() {
        return builder;
      },
      order() {
        return builder;
      },
      async range() {
        return { data: columns === "id, revision" ? [] : [remoteRow], error: null };
      },
      async maybeSingle() {
        if (tableName === "properties") {
          return { data: { operational_reset_revision: 0 }, error: null };
        }
        if (tableName === "night_audit_assignees") {
          return {
            data: state.nightAuditAssignee ? { user_id: "staff-1" } : null,
            error: null,
          };
        }
        return { data: remoteRow, error: null };
      },
    };
    return builder;
  });
  state.channel.mockImplementation(() => {
    const channel = {
      on: vi.fn(() => channel),
      subscribe: vi.fn(() => channel),
    };
    return channel;
  });
  state.values.set(keys.outbox(propertyCode), { "rooms:1": localChange });
  state.values.set(keys.revisions(propertyCode), { "rooms:1": 1 });
});

describe("sync revision conflicts", () => {
  it("signals a property-wide refresh and waits for this device's queued changes", async () => {
    state.rpc.mockImplementation(async (name: string) => {
      if (name === "gpm_request_property_sync") return { data: 1, error: null };
      return { data: 2, error: null };
    });
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);

    await expect(requestPropertyDeviceSync()).resolves.toBe("Cloud synced");

    expect(state.rpc).toHaveBeenNthCalledWith(1, "gpm_request_property_sync");
    expect(state.rpc).toHaveBeenNthCalledWith(2, "gpm_mutate_room", {
      p_id: "1",
      p_payload: localChange.payload,
      p_revision: 1,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({});
  });

  it("does not claim to signal devices when the property sync request fails", async () => {
    state.rpc.mockResolvedValue({
      data: null,
      error: { message: "Only the Property Admin can request a property sync." },
    });

    await expect(requestPropertyDeviceSync()).rejects.toThrow(
      "Only the Property Admin can request a property sync.",
    );

    expect(state.rpc).toHaveBeenCalledOnce();
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({ "rooms:1": localChange });
  });

  it("pushes only the signed-in property's queued records", async () => {
    state.values.set(keys.outbox("HOTEL2"), {
      "rooms:2": {
        ...localChange,
        id: "2",
        payload: { number: "2", status: "Occupied" },
        localKey: keys.rooms("HOTEL2"),
      },
    });
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);
    state.rpc.mockResolvedValue({ data: 2, error: null });

    await synchronizeNow();

    expect(state.rpc).toHaveBeenCalledWith("gpm_mutate_room", {
      p_id: "1",
      p_payload: localChange.payload,
      p_revision: 1,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.values.get(keys.outbox("HOTEL2"))).toMatchObject({
      "rooms:2": { id: "2" },
    });
  });

  it("continues syncing other records when one record has a permanent sync error", async () => {
    const secondChange = {
      ...localChange,
      id: "2",
      payload: { number: "2", status: "Available" },
    };
    state.values.set(keys.outbox(propertyCode), {
      "rooms:1": localChange,
      "rooms:2": secondChange,
    });
    state.values.set(keys.revisions(propertyCode), { "rooms:1": 1, "rooms:2": 1 });
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);
    state.rpc
      .mockResolvedValueOnce({
        data: null,
        error: { message: "Invalid room status." },
      })
      .mockResolvedValueOnce({ data: 2, error: null });

    await synchronize();

    expect(state.rpc).toHaveBeenNthCalledWith(1, "gpm_mutate_room", {
      p_id: "1",
      p_payload: localChange.payload,
      p_revision: 1,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.rpc).toHaveBeenNthCalledWith(2, "gpm_mutate_room", {
      p_id: "2",
      p_payload: secondChange.payload,
      p_revision: 1,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({ "rooms:1": localChange });
    expect(state.values.get("gilnet_sync_status")).toBe(
      "Pending sync · rooms: Invalid room status.",
    );
  });

  it("does not fetch cloud data while the app is in the background", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");

    try {
      await synchronize();
    } finally {
      visibility.mockRestore();
    }

    expect(state.getSession).not.toHaveBeenCalled();
    expect(state.from).not.toHaveBeenCalled();
  });

  it("syncs queued changes while an Electron window is hidden", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const requestCountAtPush: number[] = [];
    state.electronBridge = {};
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);
    state.rpc.mockImplementation(async () => {
      requestCountAtPush.push(state.from.mock.calls.length);
      return { data: 2, error: null };
    });

    try {
      await synchronize();
    } finally {
      visibility.mockRestore();
    }

    expect(state.rpc).toHaveBeenCalledWith("gpm_mutate_room", {
      p_id: "1",
      p_payload: localChange.payload,
      p_revision: 1,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(requestCountAtPush).toEqual([1]);
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({});
  });

  it("allows an explicit push while the app is in the background", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);
    state.rpc.mockResolvedValue({ data: 2, error: null });

    try {
      await synchronizeNow();
    } finally {
      visibility.mockRestore();
    }

    expect(state.rpc).toHaveBeenCalledWith("gpm_mutate_room", {
      p_id: "1",
      p_payload: localChange.payload,
      p_revision: 1,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({});
  });

  it("keeps local changes queued and avoids requests when the provider session is missing", async () => {
    state.getSession.mockResolvedValue({
      data: { session: null },
      error: null,
    });

    await synchronize();

    expect(state.values.get(keys.outbox(propertyCode))).toEqual({ "rooms:1": localChange });
    expect(state.values.get("gilnet_sync_status")).toBe("Sign in again to sync changes.");
    expect(state.from).not.toHaveBeenCalledWith("operation_rows");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("retries transient cloud failures automatically without dropping queued changes", async () => {
    vi.useFakeTimers();
    state.getSession.mockRejectedValueOnce({ message: "TypeError: Failed to fetch" });
    state.rpc.mockResolvedValue({ data: 2, error: null });
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);

    try {
      await synchronize();

      expect(state.values.get("gilnet_sync_status")).toBe(
        "Cloud unavailable · retrying automatically; changes remain on this device",
      );
      expect(state.values.get(keys.outbox(propertyCode))).toEqual({ "rooms:1": localChange });

      await vi.advanceTimersByTimeAsync(2_000);

      expect(state.values.get("gilnet_sync_status")).toBe("Cloud synced");
      expect(state.values.get(keys.outbox(propertyCode))).toEqual({});
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("uploads pending local changes even when the remote index is cached", async () => {
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);
    state.rpc.mockResolvedValue({ data: 2, error: null });

    await synchronize();

    expect(state.rpc).toHaveBeenCalledWith("gpm_mutate_room", {
      p_id: "1",
      p_payload: localChange.payload,
      p_revision: 1,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({});
    expect(state.from).toHaveBeenCalledWith("properties");
    expect(state.from).not.toHaveBeenCalledWith("operation_rows");
  });

  it("lets Front Desk push room and Night Audit changes", async () => {
    const auditChange = {
      kind: "night_audit_reports" as const,
      id: "audit-1",
      payload: {
        id: "audit-1",
        property_code: propertyCode,
        date: "2026-12-06",
        status: "Closed",
      },
      deleted: false,
      localKey: keys.nightAuditReports(propertyCode),
      basePayload: null,
    };
    state.currentUser.mockReturnValue({
      property_code: propertyCode,
      staff_id: "staff-1",
      remember: false,
      role: "Front Desk",
    });
    state.values.set(keys.outbox(propertyCode), {
      "night_audit_reports:audit-1": auditChange,
      "rooms:1": localChange,
    });
    state.values.set(keys.revisions(propertyCode), {
      "rooms:1": 1,
      "night_audit_reports:audit-1": 0,
    });
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);
    state.rpc.mockResolvedValue({ data: 2, error: null });

    await synchronize();

    expect(state.rpc).toHaveBeenCalledTimes(2);
    expect(state.rpc).toHaveBeenCalledWith("gpm_mutate_room", {
      p_id: "1",
      p_payload: localChange.payload,
      p_revision: 1,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.rpc).toHaveBeenCalledWith("gpm_mutate", {
      p_kind: "night_audit_reports",
      p_id: "audit-1",
      p_payload: auditChange.payload,
      p_revision: 0,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({});
    expect(state.values.get("gilnet_sync_status")).toBe("Cloud synced");
  });

  it("pushes other queued changes when a Night Audit report has an invalid business date", async () => {
    const auditChange = {
      kind: "night_audit_reports" as const,
      id: "audit-1",
      payload: {
        id: "audit-1",
        property_code: propertyCode,
        date: "2026/12/06",
        status: "Closed",
      },
      deleted: false,
      localKey: keys.nightAuditReports(propertyCode),
      basePayload: null,
    };
    state.values.set(keys.outbox(propertyCode), {
      "night_audit_reports:audit-1": auditChange,
      "rooms:1": localChange,
    });
    state.values.set(keys.revisions(propertyCode), {
      "night_audit_reports:audit-1": 0,
      "rooms:1": 1,
    });
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);
    state.rpc
      .mockResolvedValueOnce({
        data: null,
        error: { message: "A night audit must be closed for a valid business date." },
      })
      .mockResolvedValueOnce({ data: 2, error: null });

    await synchronize();

    expect(state.rpc).toHaveBeenCalledTimes(2);
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({
      "night_audit_reports:audit-1": auditChange,
    });
    expect(state.values.get("gilnet_sync_status")).toBe(
      "Pending sync · Night Audit needs attention: A night audit must be closed for a valid business date.",
    );
  });

  it("allows an assigned staff member to push a Night Audit report", async () => {
    const auditChange = {
      kind: "night_audit_reports" as const,
      id: "audit-1",
      payload: {
        id: "audit-1",
        property_code: propertyCode,
        date: "2026-12-06",
        status: "Closed",
      },
      deleted: false,
      localKey: keys.nightAuditReports(propertyCode),
      basePayload: null,
    };
    state.currentUser.mockReturnValue({
      property_code: propertyCode,
      staff_id: "staff-1",
      remember: false,
      role: "Housekeeping",
    });
    state.nightAuditAssignee = true;
    state.values.set(keys.outbox(propertyCode), { "night_audit_reports:audit-1": auditChange });
    state.values.set(keys.revisions(propertyCode), { "night_audit_reports:audit-1": 0 });
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);
    state.rpc.mockResolvedValue({ data: 1, error: null });

    await synchronize();

    expect(state.rpc).toHaveBeenCalledWith("gpm_mutate", {
      p_kind: "night_audit_reports",
      p_id: "audit-1",
      p_payload: auditChange.payload,
      p_revision: 0,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({});
  });

  it("lets Front Desk discover and push another department's local records", async () => {
    const maintenanceRequest = {
      id: "maintenance-1",
      property_code: propertyCode,
      room_number: "1",
      status: "Open",
    };
    state.currentUser.mockReturnValue({
      property_code: propertyCode,
      staff_id: "staff-1",
      remember: false,
      role: "Front Desk",
    });
    state.values.set(keys.outbox(propertyCode), {});
    state.values.set(keys.maintenanceRequests(propertyCode), [maintenanceRequest]);
    state.values.set(keys.revisions(propertyCode), {});
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);
    state.rpc.mockResolvedValue({ data: 1, error: null });

    await synchronize();
    await vi.waitFor(() =>
      expect(state.rpc).toHaveBeenCalledWith("gpm_mutate", {
        p_kind: "maintenance_requests",
        p_id: "maintenance-1",
        p_payload: { ...maintenanceRequest, property_code: propertyCode },
        p_revision: 0,
        p_reset_revision: 0,
        p_deleted: false,
      }),
    );
  });

  it("lets Restaurant discover and push all restaurant entry types", async () => {
    const menuItem = { id: "menu-1", name: "Meal" };
    const sale = { id: "sale-1", total: 25 };
    const stockMovement = {
      id: "movement-1",
      product_id: "product-1",
      quantity: 3,
      type: "in",
    };
    const cashHandover = { id: "handover-1", status: "Submitted" };
    state.currentUser.mockReturnValue({
      property_code: propertyCode,
      staff_id: "staff-1",
      remember: false,
      role: "Restaurant",
    });
    state.values.set(keys.outbox(propertyCode), {});
    state.values.set(keys.menu(propertyCode), [menuItem]);
    state.values.set(keys.sales(propertyCode), [sale]);
    state.values.set(keys.menuStockMovements(propertyCode), [stockMovement]);
    state.values.set(keys.cashHandovers(propertyCode), [cashHandover]);
    state.values.set(keys.revisions(propertyCode), {});
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);
    state.rpc.mockResolvedValue({ data: 1, error: null });

    await synchronize();
    await vi.waitFor(() => expect(state.rpc).toHaveBeenCalledTimes(4));

    expect(state.rpc).toHaveBeenCalledWith("gpm_mutate", {
      p_kind: "menu",
      p_id: "menu-1",
      p_payload: { ...menuItem, property_code: propertyCode },
      p_revision: 0,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.rpc).toHaveBeenCalledWith("gpm_mutate", {
      p_kind: "sales",
      p_id: "sale-1",
      p_payload: { ...sale, property_code: propertyCode },
      p_revision: 0,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.rpc).toHaveBeenCalledWith("gpm_mutate", {
      p_kind: "stock_movements",
      p_id: "movement-1",
      p_payload: stockMovement,
      p_revision: 0,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.rpc).toHaveBeenCalledWith("gpm_mutate", {
      p_kind: "cash_handovers",
      p_id: "handover-1",
      p_payload: { ...cashHandover, property_code: propertyCode },
      p_revision: 0,
      p_reset_revision: 0,
      p_deleted: false,
    });
  });

  it("pushes eligible changes and still pulls readable updates after a denied change", async () => {
    const guestChange = {
      kind: "guest_profiles" as const,
      id: "guest-1",
      payload: { id: "guest-1", property_code: propertyCode },
      deleted: false,
      localKey: keys.guestProfiles(propertyCode),
      basePayload: null,
    };
    remoteRow = {
      ...defaultRemoteRow,
      id: "2",
      payload: { number: "2", status: "Available" },
      revision: 3,
    };
    state.currentUser.mockReturnValue({
      property_code: propertyCode,
      staff_id: "staff-1",
      remember: false,
      role: "Housekeeping",
    });
    state.values.set(keys.outbox(propertyCode), {
      "guest_profiles:guest-1": guestChange,
      "rooms:1": localChange,
    });
    state.values.set(keys.revisions(propertyCode), { "rooms:1": 1 });
    state.rpc
      .mockResolvedValueOnce({
        data: null,
        error: { message: "Permission denied for guest profile changes." },
      })
      .mockResolvedValueOnce({ data: 2, error: null });

    await synchronize();

    expect(state.rpc).toHaveBeenCalledTimes(2);
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({
      "guest_profiles:guest-1": guestChange,
    });
    expect(state.values.get(keys.rooms(propertyCode))).toContainEqual({
      number: "2",
      status: "Available",
    });
    expect(state.values.get("gilnet_sync_status")).toBe(
      "Pending sync · some changes require role access",
    );
  });

  it("lets a Front Desk Supervisor push all operational categories directly", async () => {
    const guestChange = {
      kind: "guest_profiles" as const,
      id: "guest-1",
      payload: { id: "guest-1", property_code: propertyCode },
      deleted: false,
      localKey: keys.guestProfiles(propertyCode),
      basePayload: null,
    };
    const saleChange = {
      kind: "sales" as const,
      id: "sale-1",
      payload: { id: "sale-1", property_code: propertyCode },
      deleted: false,
      localKey: keys.sales(propertyCode),
      basePayload: null,
    };
    state.currentUser.mockReturnValue({
      property_code: propertyCode,
      staff_id: "staff-1",
      remember: false,
      role: "Front Desk Supervisor",
    });
    state.values.set(keys.outbox(propertyCode), {
      "guest_profiles:guest-1": guestChange,
      "sales:sale-1": saleChange,
      "rooms:1": localChange,
    });
    state.values.set(keys.revisions(propertyCode), { "rooms:1": 1 });
    state.rpc
      .mockResolvedValueOnce({ data: 2, error: null })
      .mockResolvedValueOnce({ data: 2, error: null })
      .mockResolvedValueOnce({ data: 2, error: null });

    await synchronize();

    expect(state.rpc).toHaveBeenCalledTimes(3);
    expect(state.rpc).toHaveBeenCalledWith("gpm_mutate", {
      p_kind: "guest_profiles",
      p_id: "guest-1",
      p_payload: guestChange.payload,
      p_revision: 0,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.rpc).toHaveBeenCalledWith("gpm_mutate", {
      p_kind: "sales",
      p_id: "sale-1",
      p_payload: saleChange.payload,
      p_revision: 0,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({});
  });

  it("does not let an unassigned Front Desk Supervisor push Night Audit changes", async () => {
    const auditChange = {
      kind: "night_audit_reports" as const,
      id: "audit-1",
      payload: {
        id: "audit-1",
        property_code: propertyCode,
        date: "2026-12-06",
        status: "Closed",
      },
      deleted: false,
      localKey: keys.nightAuditReports(propertyCode),
      basePayload: null,
    };
    state.currentUser.mockReturnValue({
      property_code: propertyCode,
      staff_id: "staff-1",
      remember: false,
      role: "Front Desk Supervisor",
    });
    state.values.set(keys.outbox(propertyCode), { "night_audit_reports:audit-1": auditChange });
    state.values.set(keys.revisions(propertyCode), { "night_audit_reports:audit-1": 0 });
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);

    await synchronize();

    expect(state.rpc).not.toHaveBeenCalled();
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({
      "night_audit_reports:audit-1": auditChange,
    });
  });

  it("defers rejected room creation without blocking other queued updates", async () => {
    const newRoomChange = {
      kind: "rooms" as const,
      id: "3",
      payload: { number: "3", status: "Available" },
      deleted: false,
      localKey: keys.rooms(propertyCode),
      basePayload: null,
    };
    state.currentUser.mockReturnValue({
      property_code: propertyCode,
      staff_id: "staff-1",
      remember: false,
      role: "Manager",
    });
    state.values.set(keys.outbox(propertyCode), {
      "rooms:3": newRoomChange,
      "rooms:1": localChange,
    });
    state.values.set(keys.revisions(propertyCode), { "rooms:3": 0, "rooms:1": 1 });
    state.rpc
      .mockResolvedValueOnce({
        data: null,
        error: { message: "Only Admin or Front Desk can add a vacant room." },
      })
      .mockResolvedValueOnce({ data: 2, error: null });

    await synchronize();

    expect(state.rpc).toHaveBeenCalledTimes(2);
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({
      "rooms:3": newRoomChange,
    });
    expect(state.values.get("gilnet_sync_status")).toBe(
      "Pending sync · some changes require role access",
    );
  });

  it("pushes other queued changes while keeping an overlapping reservation queued", async () => {
    const reservationChange = {
      kind: "reservations" as const,
      id: "reservation-2",
      payload: {
        id: "reservation-2",
        room_number: "1",
        check_in_date: "2026-12-10",
        check_out_date: "2026-12-12",
        status: "Reserved",
      },
      deleted: false,
      localKey: keys.reservations(propertyCode),
      basePayload: null,
    };
    state.values.set(keys.outbox(propertyCode), {
      "reservations:reservation-2": reservationChange,
      "rooms:1": localChange,
    });
    state.values.set(keys.revisions(propertyCode), {
      "reservations:reservation-2": 0,
      "rooms:1": 1,
    });
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);
    state.rpc
      .mockResolvedValueOnce({
        data: null,
        error: { message: "Another active reservation overlaps this room stay." },
      })
      .mockResolvedValueOnce({ data: 2, error: null });

    await synchronize();

    expect(state.rpc).toHaveBeenCalledTimes(2);
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({
      "reservations:reservation-2": reservationChange,
    });
    expect(state.values.get("gilnet_sync_status")).toBe(
      "Pending sync · reservation overlap: Another active reservation overlaps this room stay.",
    );
  });

  it("runs another sync pass when a new entry arrives during an active sync", async () => {
    const secondChange = {
      ...localChange,
      id: "2",
      payload: { number: "2", status: "Occupied" },
    };
    state.values.set(keys.outbox(propertyCode), { "rooms:1": localChange });
    state.values.set(keys.revisions(propertyCode), { "rooms:1": 1, "rooms:2": 1 });
    state.values.set(`gilnet_cloud250_remote_index_${propertyCode}`, []);
    state.values.set(`gilnet_cloud250_remote_pull_at_${propertyCode}`, Date.now());
    state.values.set(`gilnet_cloud250_remote_change_sequence_${propertyCode}`, 0);
    state.values.set(`gilnet_cloud250_remote_synced_sequence_${propertyCode}`, 0);

    let finishFirstWrite: ((result: { data: number; error: null }) => void) | undefined;
    state.rpc
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFirstWrite = resolve;
          }),
      )
      .mockResolvedValueOnce({ data: 2, error: null });

    const firstSync = synchronize();
    await vi.waitFor(() => expect(state.rpc).toHaveBeenCalledTimes(1));

    state.values.set(keys.outbox(propertyCode), {
      "rooms:1": localChange,
      "rooms:2": secondChange,
    });
    await synchronize();

    finishFirstWrite?.({ data: 2, error: null });
    await firstSync;
    await vi.waitFor(() => expect(state.rpc).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(state.values.get(keys.outbox(propertyCode))).toEqual({}));
  });

  it("keeps another sender's message pending for quiet background retry", async () => {
    const message = {
      kind: "messages" as const,
      id: "message-1",
      payload: { id: "message-1", sender_staff_id: "staff-2" },
      deleted: false,
      localKey: keys.messages(propertyCode, "Front Desk"),
      basePayload: null,
    };
    state.isMessageSentByStaff.mockReturnValue(false);
    state.values.set(keys.outbox(propertyCode), { "messages:message-1": message });
    state.values.set(keys.revisions(propertyCode), {});

    await synchronize();
    await synchronize();

    expect(state.values.get(keys.outbox(propertyCode))).toEqual({
      "messages:message-1": message,
    });
    expect(state.rpc).not.toHaveBeenCalled();
    expect(state.values.get("gilnet_sync_status")).toBe("Pending sync");
  });

  it("preserves conflicts while syncing other changes and pauses their retries", async () => {
    const secondChange = {
      ...localChange,
      id: "2",
      payload: { number: "2", status: "Occupied" },
    };
    state.values.set(keys.outbox(propertyCode), {
      "rooms:1": localChange,
      "rooms:2": secondChange,
    });
    state.values.set(keys.revisions(propertyCode), { "rooms:1": 1, "rooms:2": 1 });
    state.rpc
      .mockResolvedValueOnce({
        data: null,
        error: { message: "Conflict: another device changed this record. Refresh and retry." },
      })
      .mockResolvedValueOnce({ data: 3, error: null });

    await synchronize();

    const conflicts = state.values.get(keys.syncConflicts(propertyCode)) as SyncConflicts;
    expect(conflicts["rooms:1"]).toMatchObject({
      local: localChange,
      remote: remoteRow,
      remoteLoaded: true,
    });
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({ "rooms:1": localChange });
    expect(state.rpc).toHaveBeenCalledTimes(2);

    await synchronize();

    expect(state.rpc).toHaveBeenCalledTimes(2);
    expect(state.values.get(keys.syncConflicts(propertyCode))).toEqual(conflicts);
  });

  it("automatically reconciles structurally identical versions despite object-key order", async () => {
    const equivalentLocal = {
      ...localChange,
      payload: { status: "Occupied", number: "1" },
    };
    remoteRow = {
      ...defaultRemoteRow,
      payload: { number: "1", status: "Occupied" },
      revision: 7,
    };
    state.values.set(keys.outbox(propertyCode), { "rooms:1": equivalentLocal });
    state.values.set(keys.syncConflicts(propertyCode), {
      "rooms:1": {
        local: equivalentLocal,
        remote: remoteRow,
        remoteLoaded: true,
      },
    });
    state.values.set(keys.revisions(propertyCode), { "rooms:1": 3 });

    await synchronize();

    expect(state.values.get(keys.outbox(propertyCode))).toEqual({});
    expect(state.values.get(keys.syncConflicts(propertyCode))).toEqual({});
    expect(state.values.get(keys.revisions(propertyCode))).toMatchObject({ "rooms:1": 7 });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("automatically merges non-overlapping edits and retries from the latest cloud revision", async () => {
    const basePayload = { number: "1", status: "Available", notes: "Before" };
    const offlineChange = {
      ...localChange,
      payload: { number: "1", status: "Occupied", notes: "Before" },
      basePayload,
    };
    remoteRow = {
      ...defaultRemoteRow,
      payload: { number: "1", status: "Available", notes: "Updated on another device" },
      revision: 2,
    };
    state.values.set(keys.outbox(propertyCode), { "rooms:1": offlineChange });

    await synchronize();

    expect(state.values.get(keys.outbox(propertyCode))).toMatchObject({
      "rooms:1": {
        payload: {
          number: "1",
          status: "Occupied",
          notes: "Updated on another device",
        },
        basePayload: remoteRow.payload,
      },
    });
    expect(state.values.get(keys.revisions(propertyCode))).toMatchObject({ "rooms:1": 2 });
    expect(state.values.get(keys.syncConflicts(propertyCode))).toEqual({});

    remoteRow = {
      ...remoteRow,
      payload: {
        number: "1",
        status: "Occupied",
        notes: "Updated on another device",
      },
      revision: 3,
    };
    state.rpc.mockResolvedValue({ data: 3, error: null });
    await synchronize();

    expect(state.rpc).toHaveBeenLastCalledWith("gpm_mutate_room", {
      p_id: "1",
      p_payload: {
        number: "1",
        status: "Occupied",
        notes: "Updated on another device",
      },
      p_revision: 2,
      p_reset_revision: 0,
      p_deleted: false,
    });
    expect(state.values.get(keys.outbox(propertyCode))).toEqual({});
  });

  it("keeps overlapping offline edits for manual review instead of overwriting either version", async () => {
    const basePayload = { number: "1", status: "Available" };
    const offlineChange = {
      ...localChange,
      payload: { number: "1", status: "Occupied" },
      basePayload,
    };
    remoteRow = {
      ...defaultRemoteRow,
      payload: { number: "1", status: "Dirty" },
      revision: 2,
    };
    state.values.set(keys.outbox(propertyCode), { "rooms:1": offlineChange });

    await synchronize();

    expect(state.values.get(keys.outbox(propertyCode))).toEqual({ "rooms:1": offlineChange });
    expect(state.values.get(keys.syncConflicts(propertyCode))).toMatchObject({
      "rooms:1": { local: offlineChange, remote: remoteRow, remoteLoaded: true },
    });
  });
});
