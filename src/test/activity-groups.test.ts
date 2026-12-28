import { describe, expect, it } from "vitest";
import { groupActivityByWeek } from "@/lib/activity-groups";
import type { ActivityLog } from "@/lib/types";

const activity = (id: string, timestamp: string): ActivityLog => ({
  id,
  property_code: "TEST",
  user_name: "Staff",
  role: "Front Desk",
  action: "Record saved",
  room_number: null,
  amount: null,
  timestamp,
});

describe("property activity folders", () => {
  it("groups activity by Zambia-local day inside Monday-to-Sunday weeks", () => {
    const groups = groupActivityByWeek([
      activity("saturday", "2026-12-26T01:00:00.000Z"),
      activity("friday-late", "2026-12-25T21:30:00.000Z"),
      activity("sunday-late", "2026-12-20T21:59:00.000Z"),
    ]);

    expect(groups).toEqual([
      {
        start: "2026-12-21",
        end: "2026-12-27",
        days: [
          {
            date: "2026-12-26",
            activities: [expect.objectContaining({ id: "saturday" })],
          },
          {
            date: "2026-12-25",
            activities: [expect.objectContaining({ id: "friday-late" })],
          },
        ],
      },
      {
        start: "2026-12-14",
        end: "2026-12-20",
        days: [
          {
            date: "2026-12-20",
            activities: [expect.objectContaining({ id: "sunday-late" })],
          },
        ],
      },
    ]);
  });
});
