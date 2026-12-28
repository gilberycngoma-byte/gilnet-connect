const DAY_MS = 86_400_000;

function isIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function dateAfter(value: string, days: number) {
  return new Date(Date.parse(`${value}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export function archiveWeekStart(date: string): string {
  if (!isIsoDate(date)) throw new RangeError("Choose a valid archive date.");
  const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  return dateAfter(date, -((weekday + 6) % 7));
}

export function archiveWeekDays(weekStart: string): string[] {
  if (!isIsoDate(weekStart) || archiveWeekStart(weekStart) !== weekStart) {
    throw new RangeError("Choose a valid Monday for the archive week.");
  }
  return Array.from({ length: 7 }, (_, index) => dateAfter(weekStart, index));
}

export function archiveMonthDays(month: string): string[] {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return [];
  const year = Number(match[1]);
  const monthNumber = Number(match[2]);
  if (monthNumber < 1 || monthNumber > 12) return [];
  const count = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return Array.from(
    { length: count },
    (_, index) => `${match[1]}-${match[2]}-${String(index + 1).padStart(2, "0")}`,
  );
}

export function archiveMonthsForYear(year: number): string[] {
  if (!Number.isInteger(year) || year < 1900 || year > 9999) return [];
  return Array.from(
    { length: 12 },
    (_, index) => `${String(year).padStart(4, "0")}-${String(index + 1).padStart(2, "0")}`,
  );
}

export function archiveWeeksForYear(year: number): Array<{ start: string; end: string }> {
  if (!Number.isInteger(year) || year < 1900 || year > 9999) return [];
  const lastDate = `${String(year).padStart(4, "0")}-12-31`;
  const weeks: Array<{ start: string; end: string }> = [];
  for (
    let start = archiveWeekStart(`${String(year).padStart(4, "0")}-01-01`);
    start <= lastDate;
    start = dateAfter(start, 7)
  ) {
    weeks.push({ start, end: dateAfter(start, 6) });
  }
  return weeks;
}
