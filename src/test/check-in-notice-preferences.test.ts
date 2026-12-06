import { afterEach, describe, expect, it } from "vitest";
import { visibleNoticesFor } from "@/lib/notice-utils";
import {
  getAppPreferences,
  getDefaultAppPreferences,
  updateAppPreferences,
} from "@/lib/app-preferences";
import { countUnreadNotices } from "@/lib/notice-visibility";
import type { Notice } from "@/lib/types";

const notices: Notice[] = [
  {
    id: "check-in",
    number: 1,
    property_code: "HOTEL1",
    title: "Guest check-in",
    message: "A guest checked in.",
    type: "Info",
    to_department: "All Staff",
    from_user: "Front Desk",
    from_department: "Front Desk",
    priority: "Low",
    is_pinned: false,
    is_completed: false,
    completed_by: null,
    completed_photo: null,
    audio_url: null,
    photo: null,
    expiry_date: null,
    seen_by: [],
    created_at: "2026-11-16T12:00:00.000Z",
    is_check_in_notice: true,
  },
  {
    id: "general",
    number: 2,
    property_code: "HOTEL1",
    title: "General update",
    message: "A general update.",
    type: "Info",
    to_department: "All Staff",
    from_user: "Manager",
    from_department: "Management",
    priority: "Low",
    is_pinned: false,
    is_completed: false,
    completed_by: null,
    completed_photo: null,
    audio_url: null,
    photo: null,
    expiry_date: null,
    seen_by: [],
    created_at: "2026-11-16T12:00:00.000Z",
  },
];

function noticeById(id: string) {
  const notice = notices.find((item) => item.id === id);
  if (!notice) throw new Error(`Missing fixture notice: ${id}`);
  return notice;
}

afterEach(() => {
  localStorage.clear();
});

describe("check-in notice preferences", () => {
  const now = Date.parse("2026-11-16T12:00:00.000Z") + 1000;

  it("shows staff only their department notices and notices addressed to all staff", () => {
    const departmentNotices = [
      ...notices,
      ...(["Housekeeping", "Maintenance", "Front Desk", "Restaurant", "Management"] as const).map(
        (department, index) => ({
          ...noticeById("general"),
          id: `department-${index}`,
          to_department: department,
        }),
      ),
    ];

    expect(
      visibleNoticesFor(departmentNotices, "Housekeeping", true, now).map((notice) => notice.id),
    ).toEqual(["check-in", "general", "department-0"]);
    expect(
      visibleNoticesFor(departmentNotices, "Restaurant", true, now).map((notice) => notice.id),
    ).toEqual(["check-in", "general", "department-3"]);
    expect(
      visibleNoticesFor(departmentNotices, "Admin", true, now).map((notice) => notice.id),
    ).toEqual(["check-in", "general", "department-4"]);
    expect(visibleNoticesFor(departmentNotices, undefined, true, now)).toEqual([]);
  });

  it("defaults reception and management roles on, and other roles off", () => {
    for (const role of ["Front Desk", "Admin", "Manager", "Supervisor"] as const) {
      expect(getDefaultAppPreferences(role).checkInNotices).toBe(true);
    }
    for (const role of ["Housekeeping", "Maintenance", "Restaurant"] as const) {
      expect(getDefaultAppPreferences(role).checkInNotices).toBe(false);
    }
  });

  it("enables all floating shortcuts by default", () => {
    const defaults = getDefaultAppPreferences("Admin");
    expect(defaults).toMatchObject({
      roomBubble: true,
      restaurantBubble: true,
      attendanceBubble: true,
      bookingBubble: true,
    });
  });

  it("hides check-in notices unless a staff member opts in", () => {
    expect(
      visibleNoticesFor(notices, "Housekeeping", false, now).map((notice) => notice.id),
    ).toEqual(["general"]);
    expect(
      visibleNoticesFor(notices, "Housekeeping", true, now).map((notice) => notice.id),
    ).toEqual(["check-in", "general"]);
  });

  it("counts only visible, incomplete notices the current staff member has not seen", () => {
    const seenNotice = { ...noticeById("general"), seen_by: ["staff@example.com"] };
    expect(
      countUnreadNotices(
        [noticeById("check-in"), seenNotice],
        "Housekeeping",
        false,
        "staff@example.com",
        now,
      ),
    ).toBe(0);
    expect(countUnreadNotices(notices, "Housekeeping", true, "staff@example.com", now)).toBe(2);
  });

  it("expires ordinary notices after 24 hours but keeps pinned and event notices", () => {
    const expiredAt = Date.parse("2026-11-16T12:00:00.000Z") + 24 * 60 * 60 * 1000;
    const old = noticeById("general");
    const pinned = { ...old, id: "pinned", is_pinned: true };
    const event = { ...old, id: "event", type: "Event" as const };

    expect(
      visibleNoticesFor([old, pinned, event], "Manager", true, expiredAt).map((n) => n.id),
    ).toEqual(["pinned", "event"]);
  });

  it("stores app preferences per staff member", () => {
    updateAppPreferences("HOTEL1", "staff-1", { messageNotifications: false }, "Admin");

    expect(getAppPreferences("HOTEL1", "staff-1", "Admin").messageNotifications).toBe(false);
    expect(getAppPreferences("HOTEL1", "staff-2", "Admin").messageNotifications).toBe(true);
  });
});
