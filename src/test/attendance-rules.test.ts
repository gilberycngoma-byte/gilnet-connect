import { describe, expect, it } from "vitest";
import {
  attendanceForDateOrOpenShift,
  attendanceState,
  canEditAfterCheckout,
  defaultDepartmentForRole,
  expandWeeklyShiftPlan,
  ipMatches,
  isOnCompanyNetwork,
  isViewOnlyAfterCheckout,
  isLate,
  lateMinutes,
  lusakaParts,
  monthWeekStarts,
  SHIFT_WINDOWS,
  workedHours,
} from "@/lib/attendance-rules";

describe("attendance rules", () => {
  it("uses clear day, afternoon and night shift windows", () => {
    expect(SHIFT_WINDOWS.Morning).toEqual({ start: "07:00", end: "17:00" });
    expect(SHIFT_WINDOWS.Afternoon).toEqual({ start: "14:00", end: "22:00" });
    expect(SHIFT_WINDOWS.Night).toEqual({ start: "17:00", end: "07:00" });
  });
  it("builds calendar-week schedules across month boundaries", () => {
    expect(monthWeekStarts("2026-12").map((week) => week.week_start)).toEqual([
      "2026-11-30",
      "2026-12-07",
      "2026-12-14",
      "2026-12-21",
      "2026-12-28",
    ]);
    expect(monthWeekStarts("2026-08")).toHaveLength(6);
    expect(monthWeekStarts("2026-13")).toEqual([]);
  });
  it("applies multiple rest days to the weekly shift without changing other work days", () => {
    const plan = expandWeeklyShiftPlan({
      week_start: "2026-12-07",
      shift_pattern: "Night",
      off_day_indices: [1, 4],
    });

    expect(plan).toHaveLength(7);
    expect(plan[0]).toMatchObject({
      shift_pattern: "Night",
      start_time: "17:00",
      end_time: "07:00",
    });
    expect(plan[1]).toMatchObject({
      shift_pattern: "Off",
      start_time: "00:00",
      end_time: "00:00",
    });
    expect(plan[4]?.shift_pattern).toBe("Off");
    expect(() =>
      expandWeeklyShiftPlan({
        week_start: "2026-12-07",
        shift_pattern: "Morning",
        off_day_indices: [2, 2],
      }),
    ).toThrow("Choose one or more valid rest days for every week.");
  });
  it("keeps off, sick and leave statuses distinct in a day-by-day roster", () => {
    const plan = expandWeeklyShiftPlan({
      week_start: "2026-12-07",
      shift_pattern: "Morning",
      off_day_indices: [],
      day_assignments: [
        { shift_pattern: "Morning", day_status: "Scheduled" },
        { shift_pattern: "Afternoon", day_status: "Scheduled" },
        { shift_pattern: "Night", day_status: "Scheduled" },
        { shift_pattern: "Off", day_status: "Off" },
        { shift_pattern: "Off", day_status: "Sick" },
        { shift_pattern: "Off", day_status: "Leave" },
        { shift_pattern: "Morning", day_status: "Scheduled" },
      ],
    });

    expect(plan.map(({ shift_pattern, day_status }) => [shift_pattern, day_status])).toEqual([
      ["Morning", "Scheduled"],
      ["Afternoon", "Scheduled"],
      ["Night", "Scheduled"],
      ["Off", "Off"],
      ["Off", "Sick"],
      ["Off", "Leave"],
      ["Morning", "Scheduled"],
    ]);
    expect(() =>
      expandWeeklyShiftPlan({
        week_start: "2026-12-07",
        shift_pattern: "Morning",
        off_day_indices: [],
        day_assignments: [{ shift_pattern: "Off", day_status: "Scheduled" }],
      }),
    ).toThrow("Choose a valid shift or status for each day.");
  });
  it("uses Lusaka local date and time independent of device timezone", () => {
    expect(lusakaParts("2026-11-14T05:05:00Z")).toEqual({
      date: "2026-11-14",
      minutes: 425,
    });
  });

  it("applies the reporting-time grace period and calculates minutes late", () => {
    expect(isLate("2026-11-14T05:05:00Z", "07:00", 10)).toBe(false);
    expect(isLate("2026-11-14T05:12:00Z", "07:00", 10)).toBe(true);
    expect(lateMinutes("2026-11-14T05:12:00Z", "07:00")).toBe(12);
  });

  it("reports worked hours only after a check-out", () => {
    expect(workedHours("2026-11-14T04:00:00Z", "2026-11-14T12:30:00Z")).toBe(8.5);
    expect(workedHours("2026-11-14T04:00:00Z", null)).toBe(0);
  });

  it("distinguishes checked-in, checked-out and not-yet-reported staff", () => {
    expect(attendanceState({ check_in: null, check_out: null })).toBe("Not Checked In");
    expect(attendanceState({ check_in: "2026-11-14T04:00:00Z", check_out: null })).toBe(
      "Checked In",
    );
    expect(
      attendanceState({
        check_in: "2026-11-14T04:00:00Z",
        check_out: "2026-11-14T12:00:00Z",
      }),
    ).toBe("Checked Out");
  });

  it("makes checked-out staff view-only while preserving management overrides", () => {
    const checkedOut = {
      check_in: "2026-11-14T04:00:00Z",
      check_out: "2026-11-14T12:00:00Z",
    };
    expect(isViewOnlyAfterCheckout("Housekeeping", checkedOut)).toBe(true);
    expect(isViewOnlyAfterCheckout("Restaurant", checkedOut)).toBe(true);
    expect(isViewOnlyAfterCheckout("Manager", checkedOut)).toBe(false);
    expect(isViewOnlyAfterCheckout("Head of Department", checkedOut)).toBe(false);
    expect(isViewOnlyAfterCheckout("staff", { check_in: null, check_out: null })).toBe(false);
    expect(canEditAfterCheckout("Supervisor")).toBe(true);
    expect(canEditAfterCheckout("Front Desk")).toBe(false);
  });

  it("keeps an open night shift as the current attendance on the next day", () => {
    const previousNight = {
      user_id: "staff-1",
      shift_date: "2026-11-24",
      shift_pattern: "Night",
      check_in: "2026-11-24T17:00:00.000Z",
      check_out: null,
    };

    expect(
      attendanceForDateOrOpenShift(
        [previousNight],
        "staff-1",
        "2026-11-25",
        "2026-11-25T04:30:00.000Z",
      ),
    ).toBe(previousNight);
    expect(previousNight).toMatchObject({
      shift_date: "2026-11-24",
      check_in: "2026-11-24T17:00:00.000Z",
      check_out: null,
    });
  });

  it("does not let a stale open shift block attendance for the current day", () => {
    const staleNight = {
      user_id: "staff-1",
      shift_date: "2026-11-21",
      shift_pattern: "Night",
      check_in: "2026-11-21T17:00:00.000Z",
      check_out: null,
    };
    const todayRow = {
      user_id: "staff-1",
      shift_date: "2026-12-05",
      shift_pattern: "Morning",
      check_in: "2026-12-05T05:30:00.000Z",
      check_out: null,
    };

    expect(
      attendanceForDateOrOpenShift(
        [staleNight],
        "staff-1",
        "2026-12-05",
        "2026-12-05T05:00:00.000Z",
      ),
    ).toBeUndefined();
    expect(
      attendanceForDateOrOpenShift(
        [staleNight, todayRow],
        "staff-1",
        "2026-12-05",
        "2026-12-05T05:00:00.000Z",
      ),
    ).toBe(todayRow);
  });

  it("stops treating the previous night shift as active after 07:00 in Lusaka", () => {
    const previousNight = {
      user_id: "staff-1",
      shift_date: "2026-12-04",
      shift_pattern: "Night",
      check_in: "2026-12-04T17:00:00.000Z",
      check_out: null,
    };

    expect(
      attendanceForDateOrOpenShift(
        [previousNight],
        "staff-1",
        "2026-12-05",
        "2026-12-05T05:00:00.000Z",
      ),
    ).toBeUndefined();
  });

  it("maps roles to a reporting department when no department is assigned", () => {
    expect(defaultDepartmentForRole("Restaurant")).toBe("Food and Beverage");
    expect(defaultDepartmentForRole("Housekeeping")).toBe("Housekeeping");
    expect(defaultDepartmentForRole("Manager")).toBe("Admin");
  });

  it("matches IPv4 exactly and allows phones within the office IPv6 /64", () => {
    expect(ipMatches("41.72.100.5", "41.72.100.5")).toBe(true);
    expect(ipMatches("41.72.100.6", "41.72.100.5")).toBe(false);
    expect(ipMatches("2c0f:fe38:2101:1::abcd", "2c0f:fe38:2101:1:1111:2222:3333:4444")).toBe(true);
    expect(isOnCompanyNetwork(null, ["41.72.100.5"])).toBe(false);
  });
});
