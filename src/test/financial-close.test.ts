import { describe, expect, it } from "vitest";
import { expectedTenderTotals, parseTenderTotals, tenderVariance } from "@/lib/financialClose";
import {
  assertFinancialDateOpen,
  assertRoomReservationPaymentAllowed,
  businessDate,
  isAfterBusinessDayStart,
  previousCalendarDate,
} from "@/lib/financialLedger";
import { keys, write } from "@/lib/db";
import type { PaymentRecord } from "@/lib/types";
import type { Sale } from "@/lib/restaurant";

const sale = (overrides: Partial<Sale>): Sale => ({
  id: "sale-1",
  items: [],
  total: 0,
  method: "Cash",
  room_number: null,
  reservation_id: null,
  created_at: "2026-11-27T10:00:00.000Z",
  staff: "Front Desk",
  ...overrides,
});

const payment = (overrides: Partial<PaymentRecord>): PaymentRecord => ({
  id: "payment-1",
  property_code: "TEST",
  guest_id: "guest-1",
  room_number: "1",
  amount: 0,
  method: "Cash",
  date: "2026-11-27T10:00:00.000Z",
  received_by: "Front Desk",
  ...overrides,
});

describe("financial close totals", () => {
  it("counts only collected tenders for the selected property-local date", () => {
    expect(
      expectedTenderTotals(
        [
          sale({ id: "cash", total: 100 }),
          sale({
            id: "before-business-day-start",
            total: 7,
            created_at: "2026-11-28T07:30:00.000Z",
          }),
          sale({ id: "card", total: 50, method: "Visa/Card" }),
          sale({ id: "room", total: 80, method: "Room Charge" }),
          sale({ id: "other-day", total: 30, date: "2026-11-28" }),
        ],
        [
          payment({ id: "mobile", amount: 25, method: "Mobile" }),
          payment({
            id: "before-business-day-start",
            amount: 11,
            date: "2026-11-28T07:30:00.000Z",
          }),
        ],
        "2026-11-27",
      ),
    ).toEqual({ Cash: 118, Mobile: 25, Card: 50, Bank: 0 });
  });

  it("reports actual minus expected tender variances", () => {
    expect(
      tenderVariance(
        { Cash: 100, Mobile: 50, Card: 25, Bank: 0 },
        { Cash: 90, Mobile: 50, Card: 30, Bank: 0 },
      ),
    ).toEqual({ Cash: -10, Mobile: 0, Card: 5, Bank: 0 });
  });

  it("requires all cash-up channels and blocks locally closed financial dates", () => {
    expect(parseTenderTotals({ Cash: "1", Mobile: "", Card: "0", Bank: "0" })).toBeNull();
    expect(parseTenderTotals({ Cash: "1", Mobile: "2", Card: "0", Bank: "0" })).toEqual({
      Cash: 1,
      Mobile: 2,
      Card: 0,
      Bank: 0,
    });
    expect(businessDate("2026-11-27T23:30:00.000Z")).toBe("2026-11-27");
    expect(businessDate("2026-12-10T07:59:59.000Z")).toBe("2026-12-09");
    expect(businessDate("2026-12-10T08:00:00.000Z")).toBe("2026-12-10");
    expect(isAfterBusinessDayStart("2026-12-10T07:59:59.000Z")).toBe(false);
    expect(isAfterBusinessDayStart("2026-12-10T08:00:00.000Z")).toBe(true);
    expect(previousCalendarDate("2026-12-10T08:00:00.000Z")).toBe("2026-12-09");
    write(keys.nightAuditReports("TEST"), [
      { id: "close-1", date: "2026-11-27", status: "Closed" },
    ]);
    expect(() => assertFinancialDateOpen("TEST", "2026-11-27")).toThrow("locked by Night Audit");
    expect(() => assertFinancialDateOpen("TEST", "2026-11-28T00:30:00.000Z")).toThrow(
      "locked by Night Audit",
    );
    expect(() => assertFinancialDateOpen("TEST", "2026-11-28")).not.toThrow();
    expect(() =>
      assertRoomReservationPaymentAllowed(
        "TEST",
        { status: "Confirmed Check-In", room_number: "12" },
        "2026-11-27",
      ),
    ).not.toThrow();
    expect(() =>
      assertRoomReservationPaymentAllowed(
        "TEST",
        { status: "Checked-Out", room_number: "12" },
        "2026-11-27",
      ),
    ).toThrow("locked by Night Audit");
    expect(() =>
      assertRoomReservationPaymentAllowed("TEST", { status: "Reserved" }, "2026-11-27"),
    ).toThrow("locked by Night Audit");
  });
});
