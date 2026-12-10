import { keys, read } from "./db";

type ClosedAuditRecord = {
  date: string;
  status?: string;
};

type RoomReservation = {
  status: string;
  room_number?: string | null;
  preferred_room?: string | null;
};

function parsedDate(value: string | Date) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function propertyCalendarDate(value: string | Date = new Date()) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = parsedDate(value);
  if (!date) return typeof value === "string" ? value.slice(0, 10) : "";
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Africa/Lusaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function shiftDate(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function businessDate(value: string | Date = new Date()) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = parsedDate(value);
  if (!date) return typeof value === "string" ? value.slice(0, 10) : "";
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Africa/Lusaka",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const hour = Number(parts.find((item) => item.type === "hour")?.value);
  const calendarDate = propertyCalendarDate(date);
  return hour < 10 ? shiftDate(calendarDate, -1) : calendarDate;
}

export function isAfterBusinessDayStart(value: string | Date = new Date()) {
  const date = parsedDate(value);
  if (!date) return false;
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Africa/Lusaka",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Number(parts.find((item) => item.type === "hour")?.value) >= 10;
}

export function previousCalendarDate(value: string | Date = new Date()) {
  return shiftDate(propertyCalendarDate(value), -1);
}

export function assertFinancialDateOpen(propertyCode: string, value: string | Date = new Date()) {
  const date = businessDate(value);
  const reports = read<ClosedAuditRecord[]>(keys.nightAuditReports(propertyCode), []);
  if (reports.some((report) => report.date === date && report.status === "Closed")) {
    throw new Error(`Financial records for ${date} are locked by Night Audit.`);
  }
}

export function assertRoomReservationPaymentAllowed(
  propertyCode: string,
  reservation: RoomReservation,
  value: string | Date = new Date(),
) {
  const date = businessDate(value);
  const reports = read<ClosedAuditRecord[]>(keys.nightAuditReports(propertyCode), []);
  const isActiveAssignedStay =
    ["Reserved", "Confirmed Check-In"].includes(reservation.status) &&
    !!(reservation.room_number ?? reservation.preferred_room)?.trim();
  if (
    reports.some((report) => report.date === date && report.status === "Closed") &&
    !isActiveAssignedStay
  ) {
    throw new Error(`Financial records for ${date} are locked by Night Audit.`);
  }
}
