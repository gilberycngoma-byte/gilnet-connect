import { propertySaleDate } from "./stockCheck";
import { businessDate } from "./financialLedger";
import type { PaymentRecord, TenderTotals } from "./types";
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
  for (const sale of sales) {
    if (propertySaleDate(sale) !== date) continue;
    const channel = tenderChannel(sale.method);
    if (channel) totals[channel] += sale.total;
  }
  for (const payment of payments) {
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
