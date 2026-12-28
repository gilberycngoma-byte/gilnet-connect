export const LUSAKA_OFFSET_MINUTES = 120;
export const DEFAULT_REPORTING_TIME = "07:00";
export const DEFAULT_GRACE_MINUTES = 10;
export const SHIFT_WINDOWS = {
  Morning: { start: "07:00", end: "17:00" },
  Afternoon: { start: "14:00", end: "22:00" },
  Night: { start: "17:00", end: "07:00" },
} as const;
export const WEEKLY_SHIFT_OPTIONS = ["Morning", "Afternoon", "Night", "Off"] as const;
export const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

export type PlannedShiftPattern = keyof typeof SHIFT_WINDOWS | "Off";
export type RosterDayStatus = "Scheduled" | "Off" | "Sick" | "Leave";
export type MonthlyShiftDayPlan = {
  shift_pattern: PlannedShiftPattern;
  day_status: RosterDayStatus;
};
export type MonthlyShiftWeekPlan = {
  week_start: string;
  shift_pattern: keyof typeof SHIFT_WINDOWS;
  off_day_indices: number[];
  day_assignments?: MonthlyShiftDayPlan[];
};

export function expandWeeklyShiftPlan(plan: MonthlyShiftWeekPlan) {
  if (plan.day_assignments) {
    if (
      plan.day_assignments.length !== 7 ||
      plan.day_assignments.some(({ shift_pattern, day_status }) => {
        if (!["Morning", "Afternoon", "Night", "Off"].includes(shift_pattern)) return true;
        if (!["Scheduled", "Off", "Sick", "Leave"].includes(day_status)) return true;
        return day_status === "Scheduled" ? shift_pattern === "Off" : shift_pattern !== "Off";
      })
    ) {
      throw new Error("Choose a valid shift or status for each day.");
    }

    return plan.day_assignments.map(({ shift_pattern, day_status }, day_index) => {
      const window =
        shift_pattern === "Off" ? { start: "00:00", end: "00:00" } : SHIFT_WINDOWS[shift_pattern];
      return {
        week_start: plan.week_start,
        day_index,
        shift_pattern,
        day_status,
        start_time: window.start,
        end_time: window.end,
      };
    });
  }

  const offDays = new Set(plan.off_day_indices);
  if (
    !plan.off_day_indices.length ||
    offDays.size !== plan.off_day_indices.length ||
    [...offDays].some((day) => !Number.isInteger(day) || day < 0 || day > 6)
  ) {
    throw new Error("Choose one or more valid rest days for every week.");
  }

  return Array.from({ length: 7 }, (_, day_index) => {
    const shift_pattern: PlannedShiftPattern = offDays.has(day_index) ? "Off" : plan.shift_pattern;
    const window =
      shift_pattern === "Off" ? { start: "00:00", end: "00:00" } : SHIFT_WINDOWS[shift_pattern];
    return {
      week_start: plan.week_start,
      day_index,
      shift_pattern,
      day_status: shift_pattern === "Off" ? "Off" : "Scheduled",
      start_time: window.start,
      end_time: window.end,
    };
  });
}

export function monthWeekStarts(month: string) {
  const [yearText, monthText] = month.split("-");
  const year = Number(yearText);
  const monthNumber = Number(monthText);
  if (!/^\d{4}-\d{2}$/.test(month) || !year || monthNumber < 1 || monthNumber > 12) return [];
  const firstDay = new Date(year, monthNumber - 1, 1, 12);
  const lastDay = new Date(year, monthNumber, 0, 12);
  const monday = new Date(firstDay);
  monday.setDate(firstDay.getDate() - ((firstDay.getDay() + 6) % 7));
  const weeks: Array<{ week_start: string; label: string }> = [];
  while (monday <= lastDay) {
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    const format = (date: Date) =>
      date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
    weeks.push({
      week_start: `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, "0")}-${String(monday.getDate()).padStart(2, "0")}`,
      label: `${format(monday)} – ${format(sunday)}`,
    });
    monday.setDate(monday.getDate() + 7);
  }
  return weeks;
}

export function lusakaParts(iso: string): { date: string; minutes: number } {
  const shifted = new Date(new Date(iso).getTime() + LUSAKA_OFFSET_MINUTES * 60_000);
  return {
    date: shifted.toISOString().slice(0, 10),
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

export function timeToMinutes(value: string | null | undefined): number {
  if (!value) return 0;
  const [hours, minutes] = value.split(":");
  return (Number(hours) || 0) * 60 + (Number(minutes) || 0);
}

export function isLate(checkIn: string, reportingTime: string, graceMinutes: number): boolean {
  return lusakaParts(checkIn).minutes > timeToMinutes(reportingTime) + Math.max(0, graceMinutes);
}

export function lateMinutes(checkIn: string, reportingTime: string): number {
  return Math.max(0, lusakaParts(checkIn).minutes - timeToMinutes(reportingTime));
}

export function workedHours(checkIn: string | null, checkOut: string | null): number {
  if (!checkIn || !checkOut) return 0;
  const elapsed = new Date(checkOut).getTime() - new Date(checkIn).getTime();
  return elapsed <= 0 ? 0 : Math.round((elapsed / 3_600_000) * 10) / 10;
}

export type AttendanceState = "Checked In" | "Checked Out" | "Not Checked In";

const CHECKOUT_EDIT_ROLES = new Set([
  "super_admin",
  "property_admin",
  "property_manager",
  "Admin",
  "Manager",
  "Supervisor",
  "Head of Department",
  "Front Desk Supervisor",
]);

export function canEditAfterCheckout(role: string | null | undefined): boolean {
  return CHECKOUT_EDIT_ROLES.has(role ?? "");
}

export function isViewOnlyAfterCheckout(
  role: string | null | undefined,
  attendance: { check_in: string | null; check_out: string | null } | null | undefined,
): boolean {
  return !!attendance?.check_in && !!attendance.check_out && !canEditAfterCheckout(role);
}

export function attendanceState(row: {
  check_in: string | null;
  check_out: string | null;
}): AttendanceState {
  if (row.check_out) return "Checked Out";
  if (row.check_in) return "Checked In";
  return "Not Checked In";
}

export function attendanceForDateOrOpenShift<
  T extends {
    user_id: string | null;
    shift_date: string;
    shift_pattern: string;
    check_out: string | null;
  },
>(rows: T[], userId: string, date: string, asOf = new Date().toISOString()): T | undefined {
  const ownRows = rows.filter((row) => row.user_id === userId);
  const dateRow = ownRows.find((row) => row.shift_date === date);
  if (dateRow) return dateRow;

  const now = lusakaParts(asOf);
  if (now.date !== date || now.minutes >= 7 * 60) return undefined;

  const previousDate = new Date(`${date}T00:00:00.000Z`);
  previousDate.setUTCDate(previousDate.getUTCDate() - 1);
  const previousDateString = previousDate.toISOString().slice(0, 10);
  return ownRows.find(
    (row) =>
      row.shift_date === previousDateString && row.shift_pattern === "Night" && !row.check_out,
  );
}

export function defaultDepartmentForRole(role?: string | null): string {
  switch (role) {
    case "Admin":
    case "Manager":
    case "Supervisor":
    case "Head of Department":
      return "Admin";
    case "Housekeeping":
      return "Housekeeping";
    case "Maintenance":
      return "Maintenance";
    case "Restaurant":
      return "Food and Beverage";
    default:
      return "Front Office";
  }
}

function expandIpv6(ip: string): string[] | null {
  const [head = "", tail, extra] = ip.split("::");
  if (extra !== undefined) return null;
  const leading = head ? head.split(":") : [];
  const trailing = tail ? tail.split(":") : [];
  const missing = 8 - leading.length - trailing.length;
  if (tail === undefined ? leading.length !== 8 : missing < 0) return null;
  return [...leading, ...Array(tail === undefined ? 0 : missing).fill("0"), ...trailing].map(
    (part) => part.padStart(4, "0"),
  );
}

function normalizeIp(ip: string) {
  const normalized = ip.trim().toLowerCase();
  return normalized.startsWith("::ffff:") && normalized.includes(".")
    ? normalized.slice(7)
    : normalized;
}

export function ipMatches(clientIp: string, allowedIp: string) {
  const client = normalizeIp(clientIp);
  const allowed = normalizeIp(allowedIp);
  if (!client || !allowed) return false;
  if (client === allowed) return true;
  if (!client.includes(":") || !allowed.includes(":")) return false;
  const clientGroups = expandIpv6(client);
  const allowedGroups = expandIpv6(allowed);
  return (
    !!clientGroups &&
    !!allowedGroups &&
    clientGroups.slice(0, 4).join(":") === allowedGroups.slice(0, 4).join(":")
  );
}

export function isOnCompanyNetwork(clientIp: string | null, allowedIps: string[]) {
  return !!clientIp && allowedIps.some((allowedIp) => ipMatches(clientIp, allowedIp));
}
