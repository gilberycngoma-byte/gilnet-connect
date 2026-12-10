import { describe, expect, it, vi } from "vitest";
import { jsPDF } from "jspdf";
import {
  daysRemaining,
  paidNights,
  paymentPlanFor,
  reservationAtCheckoutDate,
  reservationPaymentPlan,
  reservationTotal,
} from "@/lib/payments";
import { createInvoiceBarcodeSvg, generateGuestPaymentInvoicePdf } from "@/lib/guestPaymentInvoice";
import type { Reservation } from "@/lib/types";

describe("guest payment plans", () => {
  it("recalculates the room bill using nights through an early check-out date", () => {
    const reservation: Reservation = {
      id: "early-checkout",
      property_code: "TEST",
      guest_name: "Guest",
      room_number: "01",
      preferred_room: "01",
      check_in_date: "2026-10-01",
      check_out_date: "2026-10-06",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Unpaid",
      total_amount: 500,
      rate: 100,
      confirmed_by: "Front Desk",
      confirmed_at: null,
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2026-10-01T10:00:00.000Z",
    };

    const earlyCheckout = reservationAtCheckoutDate(reservation, "2026-10-03");

    expect(earlyCheckout.check_out_date).toBe("2026-10-03");
    expect(reservationTotal(earlyCheckout)).toBe(200);
    expect(reservationTotal(reservation)).toBe(500);
    expect(
      reservationTotal(
        reservationAtCheckoutDate({ ...reservation, rate: null, total_amount: 500 }, "2026-10-03"),
      ),
    ).toBe(200);
  });

  it("classifies full, partial, and pay-later payments from paid and total amounts", () => {
    expect(paymentPlanFor(100, 100)).toBe("Full");
    expect(paymentPlanFor(25, 100)).toBe("Partial");
    expect(paymentPlanFor(0, 100)).toBe("Pay Later");
  });

  it("calculates days remaining and fully paid nights for a long stay", () => {
    expect(daysRemaining("2026-10-04", "2026-10-01")).toBe(3);
    expect(daysRemaining("2026-10-01", "2026-10-01")).toBe(0);
    const stay: Reservation = {
      id: "long-stay",
      property_code: "TEST",
      guest_name: "Guest",
      room_number: "01",
      preferred_room: "01",
      check_in_date: "2026-10-01",
      check_out_date: "2026-10-04",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Unpaid",
      total_amount: 300,
      rate: 100,
      amount_paid: 200,
      confirmed_by: "Front Desk",
      confirmed_at: null,
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2026-10-01T10:00:00.000Z",
    };

    expect(paidNights(stay)).toBe(2);
    expect(paidNights({ ...stay, amount_paid: 300 })).toBe(3);
  });

  it("uses a saved plan when present and derives one for older reservations", () => {
    const reservation: Reservation = {
      id: "stay-1",
      property_code: "LUS001",
      guest_name: "Guest One",
      room_number: "01",
      preferred_room: "01",
      check_in_date: "2026-10-01",
      check_out_date: "2026-10-02",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Unpaid",
      total_amount: 100,
      amount_paid: 25,
      confirmed_by: "Front Desk",
      confirmed_at: null,
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2026-10-01T10:00:00.000Z",
    };

    expect(reservationPaymentPlan(reservation)).toBe("Partial");
    expect(reservationPaymentPlan({ ...reservation, payment_plan: "Pay Later" })).toBe("Pay Later");
  });

  it("generates a downloadable invoice with a Code 128 barcode for its invoice number", async () => {
    const barcodeRenderer = vi.spyOn(jsPDF.API, "addSvgAsImage").mockImplementation(function (
      this: jsPDF,
    ) {
      return this;
    });
    const reservation: Reservation = {
      id: "stay-invoice",
      property_code: "TEST",
      guest_name: "Guest One",
      room_number: "04",
      preferred_room: "04",
      check_in_date: "2026-10-01",
      check_out_date: "2026-10-02",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Unpaid",
      total_amount: 250,
      amount_paid: 100,
      confirmed_by: "Front Desk",
      confirmed_at: null,
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2026-10-01T10:00:00.000Z",
    };
    const invoice = await generateGuestPaymentInvoicePdf("Test Lodge", reservation, {
      id: "payment-1",
      property_code: "TEST",
      guest_id: reservation.id,
      reservation_id: reservation.id,
      guest_name: reservation.guest_name,
      room_number: "04",
      amount: 100,
      method: "Cash",
      invoice_no: "TEST-0001",
      date: "2026-10-01T11:00:00.000Z",
      received_by: "Front Desk",
      folio_total: 250,
      balance_before: 250,
      balance_after: 150,
    });

    expect(invoice.invoiceNumber).toBe("TEST-0001");
    expect(invoice.filename).toBe("TEST-0001_Guest_Payment_Invoice.pdf");
    expect(invoice.doc.getNumberOfPages()).toBeGreaterThan(0);
    const barcode = createInvoiceBarcodeSvg("TEST-0001");
    expect(barcode).toMatch(/^<svg\b/);
    expect(barcode).toContain("<path");
    expect(barcodeRenderer).toHaveBeenCalledWith(
      expect.stringContaining("<svg"),
      expect.any(Number),
      expect.any(Number),
      80,
      23,
    );
    expect(barcodeRenderer.mock.calls[0]?.[0]).toContain("<path");
    barcodeRenderer.mockRestore();
  });
});
