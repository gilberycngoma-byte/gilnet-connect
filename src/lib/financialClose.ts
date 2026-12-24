import { propertySaleDate } from "./stockCheck";
import { businessDate } from "./financialLedger";
import { reservationPaid } from "./payments";
import { roomFolio } from "./restaurant";
import type { NightAuditReport, PaymentRecord, Reservation, TenderTotals } from "./types";
import type { Sale } from "./restaurant";

export const TENDER_CHANNELS = ["Cash", "Mobile", "Card", "Bank"] as const;
export type TenderChannel = (typeof TENDER_CHANNELS)[number];

export function emptyTenderTotals(): TenderTotals {
  return { Cash: 0, Mobile: 0, Card: 0, Bank: 0 };
}

export function parseTenderTotals(inputs: Record<TenderChannel, string>): TenderTotals | null {
  const totals = emptyTenderTotals();
  for (const channel of TENDER_CHANNELS) {
    const raw = inputs[channel].trim();
    const amount = Number(raw);
    if (!raw || !Number.isFinite(amount) || amount < 0) return null;
    totals[channel] = Math.round(amount * 100) / 100;
  }
  return totals;
}

export function tenderChannel(method: string): TenderChannel | null {
  const normalized = method.trim().toLowerCase();
  if (normalized === "cash") return "Cash";
  if (normalized.includes("mobile")) return "Mobile";
  if (normalized.includes("card") || normalized.includes("visa")) return "Card";
  if (normalized === "bank") return "Bank";
  return null;
}

export function expectedTenderTotals(
  sales: Sale[],
  payments: PaymentRecord[],
  date: string,
): TenderTotals {
  const totals = emptyTenderTotals();
  const voidedPaymentIds = new Set(
    payments
      .filter((payment) => payment.correction_type === "void" && payment.correction_of)
      .map((payment) => payment.correction_of),
  );
  for (const sale of sales) {
    if (propertySaleDate(sale) !== date) continue;
    const channel = tenderChannel(sale.method);
    if (channel) totals[channel] += sale.total;
  }
  for (const payment of payments) {
    if (payment.correction_type === "refund") {
      if (businessDate(payment.date) !== date) continue;
      const channel = tenderChannel(payment.method);
      if (channel) totals[channel] += payment.amount;
      continue;
    }
    if (payment.correction_type || payment.correction_of || voidedPaymentIds.has(payment.id)) continue;
    if (businessDate(payment.date) !== date) continue;
    const channel = tenderChannel(payment.method);
    if (channel) totals[channel] += payment.amount;
  }
  for (const channel of TENDER_CHANNELS) totals[channel] = Math.round(totals[channel] * 100) / 100;
  return totals;
}

export function tenderVariance(expected: TenderTotals, actual: TenderTotals): TenderTotals {
  const variance = emptyTenderTotals();
  for (const channel of TENDER_CHANNELS)
    variance[channel] = Math.round((actual[channel] - expected[channel]) * 100) / 100;
  return variance;
}

export function checkoutClearanceSummary(reservations: Reservation[], sales: Sale[], date: string) {
  const summary = { amountDue: 0, amountPaid: 0, unpaidAmount: 0, remainingRooms: [] as string[] };
  for (const reservation of reservations) {
    const checkoutDate = reservation.checked_out_at
      ? businessDate(reservation.checked_out_at)
      : reservation.check_out_date;
    const hasCheckoutRecord =
      reservation.status === "Checked-Out" ||
      (reservation.status === "Cancelled" && !!reservation.checked_out_at);
    if (!hasCheckoutRecord || checkoutDate !== date) continue;

    const folio = roomFolio(reservation, sales);
    const paid = reservationPaid(reservation) + (reservation.company_amount_paid ?? 0);
    const unpaid = Math.max(0, Math.round((folio - paid) * 100) / 100);
    summary.amountDue += folio;
    summary.amountPaid += paid;
    summary.unpaidAmount += unpaid;
    if (unpaid > 0.005) {
      summary.remainingRooms.push(
        reservation.room_number ?? reservation.preferred_room ?? "Unassigned",
      );
    }
  }
  summary.amountDue = Math.round(summary.amountDue * 100) / 100;
  summary.amountPaid = Math.round(summary.amountPaid * 100) / 100;
  summary.unpaidAmount = Math.round(summary.unpaidAmount * 100) / 100;
  summary.remainingRooms = [...new Set(summary.remainingRooms)];
  return summary;
}

export function nightAuditStaysForDate(reservations: Reservation[], date: string) {
  return reservations.filter((reservation) => {
    const hasCheckedIn =
      !!reservation.confirmed_at ||
      reservation.status === "Confirmed Check-In" ||
      reservation.status === "Checked-Out" ||
      (reservation.status === "Cancelled" && !!reservation.confirmed_by);
    if (!hasCheckedIn) return false;

    const checkInDate = reservation.confirmed_at
      ? businessDate(reservation.confirmed_at)
      : reservation.check_in_date;
    const checkOutDate = reservation.cancelled_at
      ? businessDate(reservation.cancelled_at)
      : reservation.checked_out_at
        ? businessDate(reservation.checked_out_at)
        : reservation.check_out_date;
    const stayedOnDate =
      checkInDate <= date &&
      (date < checkOutDate || (reservation.rate_plan === "Day Rest" && date === checkInDate));

    const hasCheckoutRecord =
      reservation.status === "Checked-Out" ||
      (reservation.status === "Cancelled" && !!reservation.checked_out_at);
    const actualCheckoutDate = reservation.checked_out_at
      ? businessDate(reservation.checked_out_at)
      : reservation.check_out_date;
    return stayedOnDate || (hasCheckoutRecord && actualCheckoutDate === date);
  });
}

export function unclosedNightAuditDates(
  sales: Sale[],
  payments: PaymentRecord[],
  reservations: Reservation[],
  reports: NightAuditReport[],
  throughDate: string,
): string[] {
  const activityDates = [
    ...sales.map(propertySaleDate),
    ...payments.map((payment) => businessDate(payment.date)),
    ...reservations.flatMap((reservation) => {
      const dates: string[] = [];
      if (reservation.confirmed_at) dates.push(businessDate(reservation.confirmed_at));
      else if (
        reservation.status === "Confirmed Check-In" ||
        reservation.status === "Checked-Out" ||
        (reservation.status === "Cancelled" && !!reservation.confirmed_by)
      )
        dates.push(reservation.check_in_date);
      if (reservation.checked_out_at) dates.push(businessDate(reservation.checked_out_at));
      else if (reservation.status === "Checked-Out") dates.push(reservation.check_out_date);
      if (reservation.cancelled_at) dates.push(businessDate(reservation.cancelled_at));
      if (reservation.noShowAt) dates.push(businessDate(reservation.noShowAt));
      return dates;
    }),
  ].filter(
    (date) =>
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      date <= throughDate &&
      !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) &&
      new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date,
  );
  const startDate = activityDates.reduce(
    (earliest, date) => (date < earliest ? date : earliest),
    throughDate,
  );
  const closedDates = new Set(
    reports.filter((report) => report.status === "Closed").map((report) => report.date),
  );
  const pendingDates: string[] = [];
  const date = new Date(`${startDate}T00:00:00Z`);
  while (date.toISOString().slice(0, 10) <= throughDate) {
    const dateString = date.toISOString().slice(0, 10);
    if (!closedDates.has(dateString)) pendingDates.push(dateString);
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return pendingDates.reverse();
}
