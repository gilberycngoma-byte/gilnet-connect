import { beforeEach, describe, expect, it, vi } from "vitest";

const { getCurrentUser, rpc } = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

import { flushPendingPropertyActivities, savePropertyActivity } from "@/lib/activity";
import { keys, read } from "@/lib/db";
import type { ActivityLog } from "@/lib/types";

const activity: ActivityLog = {
  id: "activity-1",
  property_code: "TEST",
  user_name: "Admin",
  role: "Admin",
  action: "Payment recorded",
  room_number: "4",
  amount: 125,
  timestamp: "2026-11-23T12:00:00.000Z",
};

describe("property activity sync", () => {
  beforeEach(() => {
    localStorage.clear();
    getCurrentUser.mockReturnValue({
      property_code: "TEST",
      staff_id: "staff-1",
      token: "staff-1",
    });
    rpc.mockReset().mockResolvedValue({ error: null });
  });

  it("saves activity locally and uploads it for the authenticated property", async () => {
    savePropertyActivity(activity, "staff-1");
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledOnce());

    expect(rpc).toHaveBeenCalledWith("gpm_record_activity", {
      p_id: "activity-1",
      p_action: "Payment recorded",
      p_room_number: "4",
      p_amount: 125,
    });
    expect(read<ActivityLog[]>(keys.activityLogs("TEST"), [])).toEqual([activity]);
    expect(
      read<Array<{ activity: ActivityLog; staffId: string }>>(
        "gilnet_pms_activity_outbox_TEST",
        [],
      ),
    ).toEqual([]);
  });

  it("keeps activity queued when the cloud upload fails", async () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValue({ error: new Error("Cloud unavailable") });

    savePropertyActivity(activity, "staff-1");
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());

    expect(
      read<Array<{ activity: ActivityLog; staffId: string }>>(
        "gilnet_pms_activity_outbox_TEST",
        [],
      ),
    ).toEqual([{ activity, staffId: "staff-1" }]);
    warn.mockRestore();
  });

  it("does not upload another property's pending activity", async () => {
    getCurrentUser.mockReturnValue({ property_code: "OTHER" });

    await flushPendingPropertyActivities("TEST");

    expect(rpc).not.toHaveBeenCalled();
  });
});
