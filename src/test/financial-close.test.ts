import { describe, expect, it } from "vitest";
import {
  checkoutClearanceSummary,
  expectedTenderTotals,
  nightAuditStaysForDate,
  parseTenderTotals,
  tenderVariance,
  unclosedNightAuditDates,
} from "@/lib/financialClose";
import {
  assertFinancialDateOpen,
  assertRoomReservationPaymentAllowed,
  businessDate,
  isAfterBusinessDayStart,
  previousCalendarDate,
} from "@/lib/financialLedger";
import { keys, write } from "@/lib/db";
import type { PaymentRecord, Reservation } from "@/lib/types";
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

const reservation = (overrides: Partial<Reservation>): Reservation => ({
  id: "reservation-1",
  property_code: "TEST",
  guest_name: "Guest",
  room_number: "5",
  preferred_room: null,
  check_in_date: "2026-12-09",
  check_out_date: "2026-12-10",
  num_guests: 1,
  status: "Checked-Out",
  payment_status: "Unpaid",
  total_amount: 300,
  confirmed_by: "Front Desk",
  confirmed_at: "2026-12-09T12:00:00.000Z",
  checked_out_at: "2026-12-10T10:00:00.000Z",
  cancellation_reason: null,
  noShowReason: null,
  noShowFee: null,
  noShowAt: null,
  created_at: "2026-12-01T10:00:00.000Z",
  ...overrides,
});

describe("financial close totals", () => {
  it("calculates cleared folios and identifies rooms still owed for a checkout date", () => {
    expect(
      checkoutClearanceSummary(
        [
          reservation({ id: "due", amount_paid: 100, company_amount_paid: 50 }),
          reservation({
            id: "paid",
            room_number: "6",
            total_amount: 200,
            amount_paid: 200,
          }),
          reservation({
            id: "other-day",
            room_number: "7",
            checked_out_at: "2026-12-11T10:00:00.000Z",
          }),
          reservation({
            id: "cancelled",
            room_number: "8",
            status: "Cancelled",
            checked_out_at: null,
          }),
          reservation({
            id: "cancelled-after-checkout",
            room_number: "9",
            status: "Cancelled",
            total_amount: 10,
          }),
        ],
        [
          sale({
            id: "room-charge",
            total: 20,
            method: "Room Charge",
            reservation_id: "due",
          }),
        ],
        "2026-12-10",
      ),
    ).toEqual({
      amountDue: 530,
      amountPaid: 350,
      unpaidAmount: 180,
      remainingRooms: ["5", "9"],
    });
  });

  it("lists checked-in stays and departures in the selected audit date room catalog", () => {
    const inHouse = reservation({
      id: "in-house",
      status: "Confirmed Check-In",
      check_in_date: "2026-12-09",
      check_out_date: "2026-12-12",
      checked_out_at: null,
    });
    const departed = reservation({
      id: "departed",
      room_number: "6",
      check_in_date: "2026-12-09",
      check_out_date: "2026-12-10",
      checked_out_at: "2026-12-10T10:00:00.000Z",
    });
    const dayRest = reservation({
      id: "day-rest",
      room_number: "7",
      rate_plan: "Day Rest",
      check_in_date: "2026-12-10",
      check_out_date: "2026-12-10",
      confirmed_at: "2026-12-10T10:00:00.000Z",
      checked_out_at: null,
    });
    const future = reservation({
      id: "future",
      room_number: "8",
      status: "Reserved",
      confirmed_by: null,
      confirmed_at: null,
      check_in_date: "2026-12-11",
    });

    expect(nightAuditStaysForDate([inHouse, departed, dayRest, future], "2026-12-10")).toEqual([
      inHouse,
      departed,
      dayRest,
    ]);
  });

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

  it("subtracts refund corrections from received tender totals", () => {
    expect(
      expectedTenderTotals(
        [],
        [
          payment({
            id: "cash-refund",
            amount: -35,
            method: "Cash",
            date: "2026-11-28T12:00:00.000Z",
            correction_type: "refund",
          }),
          payment({
            id: "card-refund",
            amount: -20,
            method: "Visa/Card",
            date: "2026-11-28T13:00:00.000Z",
            correction_type: "refund",
          }),
        ],
        "2026-11-28",
      ),
    ).toEqual({ Cash: -35, Mobile: 0, Card: -20, Bank: 0 });
  });

  it("excludes voided payments and bookkeeping corrections from received tender totals", () => {
    const voidedPayment = payment({
      id: "voided-payment",
      amount: 80,
      date: "2026-11-27T10:00:00.000Z",
    });
    const voidRecord = payment({
      id: "void-record",
      amount: 0,
      date: "2026-11-28T10:00:00.000Z",
      correction_id: "void-1",
      correction_of: "voided-payment",
      correction_type: "void",
    });
    const reallocatedPayment = payment({
      id: "reallocated-payment",
      amount: 40,
      date: "2026-11-27T11:00:00.000Z",
    });
    const correctionDetails = {
      correction_id: "move-1",
      correction_of: "reallocated-payment",
    };

    expect(
      expectedTenderTotals(
        [],
        [
          voidedPayment,
          voidRecord,
          reallocatedPayment,
          payment({
            id: "reversal",
            amount: -40,
            date: "2026-11-28T12:00:00.000Z",
            correction_type: "reversal",
            ...correctionDetails,
          }),
          payment({
            id: "reallocation",
            amount: 40,
            method: "Mobile",
            date: "2026-11-28T12:00:00.000Z",
            correction_type: "reallocation",
            ...correctionDetails,
          }),
        ],
        "2026-11-27",
      ),
    ).toEqual({ Cash: 40, Mobile: 0, Card: 0, Bank: 0 });
    expect(
      expectedTenderTotals(
        [],
        [
          voidedPayment,
          voidRecord,
          reallocatedPayment,
          payment({
            id: "reversal",
            amount: -40,
            date: "2026-11-28T12:00:00.000Z",
            correction_type: "reversal",
            ...correctionDetails,
          }),
          payment({
            id: "reallocation",
            amount: 40,
            method: "Mobile",
            date: "2026-11-28T12:00:00.000Z",
            correction_type: "reallocation",
            ...correctionDetails,
          }),
        ],
        "2026-11-28",
      ),
    ).toEqual({ Cash: 0, Mobile: 0, Card: 0, Bank: 0 });
  });

  it("reports actual minus expected tender variances", () => {
    expect(
      tenderVariance(
        { Cash: 100, Mobile: 50, Card: 25, Bank: 0 },
        { Cash: 90, Mobile: 50, Card: 30, Bank: 0 },
      ),
    ).toEqual({ Cash: -10, Mobile: 0, Card: 5, Bank: 0 });
  });

  it("lists every unclosed business date through the selected close date", () => {
    expect(
      unclosedNightAuditDates(
        [sale({ date: "2026-12-10" })],
        [payment({ date: "2026-12-12T10:00:00.000Z" })],
        [],
        [
          {
            id: "closed-11",
            date: "2026-12-11",
            rooms_sold: 0,
            occupancy: 0,
            revenue: 0,
            check_ins: 0,
            check_outs: 0,
            status: "Closed",
          },
        ],
        "2026-12-13",
      ),
    ).toEqual(["2026-12-13", "2026-12-12", "2026-12-10"]);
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
