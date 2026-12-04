import { keys, read } from "./db";

type ClosedAuditRecord = {
  date: string;
  status?: string;
};

export function businessDate(value: string | Date = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return typeof value === "string" ? value.slice(0, 10) : "";
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Africa/Lusaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function assertFinancialDateOpen(propertyCode: string, value: string | Date = new Date()) {
  const date = businessDate(value);
  const reports = read<ClosedAuditRecord[]>(keys.nightAuditReports(propertyCode), []);
  if (reports.some((report) => report.date === date && report.status === "Closed")) {
    throw new Error(`Financial records for ${date} are locked by Night Audit.`);
  }
}
