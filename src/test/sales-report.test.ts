import { describe, expect, it } from "vitest";
import type { Reservation, Room } from "@/lib/types";
import type { Sale } from "@/lib/restaurant";
import {
  buildSalesRows,
  buildSalesWorkbook,
  generateSalesReportPdf,
  getMonthDateRange,
  SALES_HEADERS,
} from "@/lib/salesReport";

const rooms: Room[] = [{ number: "01", type: "Standard", status: "Occupied", price: 500 }];

function reservation(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: "stay-1",
    property_code: "LUS001",
    guest_name: "Guest One",
    room_number: "01",
    preferred_room: "01",
    check_in_date: "2026-09-30",
    check_out_date: "2026-10-03",
    num_guests: 2,
    status: "Checked-Out",
    payment_status: "Paid",
    total_amount: 1500,
    confirmed_by: "Manager",
    confirmed_at: null,
    cancellation_reason: null,
    noShowReason: null,
    noShowFee: null,
    noShowAt: null,
    created_at: "2026-09-30T10:00:00.000Z",
    rate: 500,
    payment_method: "Cash",
    discount: 30,
    ...overrides,
  };
}

const sale = (date: string, id: string, reservationId = "stay-1"): Sale => ({
  id,
  items: [{ name: "Laundry", price: 50, quantity: 2 }],
  total: 100,
  method: "Cash",
  room_number: "01",
  reservation_id: reservationId,
  created_at: `${date}T10:00:00.000Z`,
  staff: "Front Desk",
  service: "Laundry",
  date,
});

describe("monthly room sales reports", () => {
  it("uses the complete calendar month, including leap days", () => {
    expect(getMonthDateRange("2024-02")).toEqual({ from: "2024-02-01", to: "2024-02-29" });
    expect(getMonthDateRange("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(getMonthDateRange("2026-13")).toBeNull();
  });

  it("includes overlapping stays and limits nights, laundry, and discount to the report month", () => {
    const rows = buildSalesRows(
      rooms,
      [
        reservation(),
        reservation({ id: "before", check_in_date: "2026-09-01", check_out_date: "2026-09-30" }),
        reservation({ id: "after", check_in_date: "2026-11-01", check_out_date: "2026-11-03" }),
        reservation({
          id: "cancelled",
          status: "Cancelled",
          check_in_date: "2026-10-10",
          check_out_date: "2026-10-12",
        }),
      ],
      [
        sale("2026-09-30", "laundry-before"),
        sale("2026-10-02", "laundry-in"),
        sale("2026-11-01", "laundry-after"),
      ],
      "2026-10-01",
      "2026-10-31",
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      date: "2026-09-30",
      checkIn: "2026-09-30",
      checkOut: "2026-10-03",
      nights: 2,
      laundryQty: 2,
      laundryPrice: 50,
      discount: 20,
      revenue: 1080,
    });
  });

  it("rejects an invalid report date range", () => {
    expect(() => buildSalesRows(rooms, [], [], "2026-10-31", "2026-10-01")).toThrow(
      "valid report start date",
    );
  });

  it("omits stays without a guest from the report", () => {
    const rows = buildSalesRows(
      rooms,
      [reservation(), reservation({ id: "no-guest", guest_name: " " })],
      [],
      "2026-10-01",
      "2026-10-31",
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]?.guest).toBe("Guest One");
  });

  it("does not count checkout dates, includes same-day Day Rest sales, and rejects invalid nightly stays", () => {
    const checkoutOnStart = reservation({
      check_in_date: "2026-09-30",
      check_out_date: "2026-10-01",
    });
    const validOverlap = reservation({
      id: "valid-overlap",
      check_in_date: "2026-09-30",
      check_out_date: "2026-10-02",
      discount: 0,
    });
    const dayRest = reservation({
      id: "day-rest",
      check_in_date: "2026-10-12",
      check_out_date: "2026-10-12",
      rate_plan: "Day Rest",
      discount: 0,
    });

    expect(
      buildSalesRows(
        rooms,
        [checkoutOnStart, validOverlap, dayRest],
        [],
        "2026-10-01",
        "2026-10-31",
      ),
    ).toMatchObject([
      { guest: "Guest One", nights: 1, revenue: 500 },
      { guest: "Guest One", nights: 1, revenue: 500 },
    ]);
    expect(buildSalesRows(rooms, [dayRest], [], "2026-10-13", "2026-10-13")).toEqual([]);
    expect(() =>
      buildSalesRows(
        rooms,
        [reservation({ check_in_date: "2026-10-01", check_out_date: "2026-10-01" })],
        [],
        "2026-10-01",
        "2026-10-31",
      ),
    ).toThrow("invalid stay dates");
  });

  it("includes checkout audit, extensions, payment plan and outstanding folio balance", () => {
    const extended = reservation({
      amount_paid: 900,
      payment_status: "Unpaid",
      payment_plan: "Partial",
      check_out_time: "16:30",
      confirmed_at: "2026-09-30T10:15:00.000Z",
      confirmed_role: "Supervisor",
      checked_out_at: "2026-10-03T17:10:00.000Z",
      checked_out_by: "Manager One",
      checked_out_role: "Manager",
      payment_due_date: "2026-10-10",
      payment_reason: "Guest requested to settle later",
      stay_extensions: [
        {
          from_date: "2026-10-02",
          from_time: "11:00",
          to_date: "2026-10-03",
          to_time: "16:30",
          changed_at: "2026-10-02T09:00:00.000Z",
          changed_by: "Manager One",
          changed_role: "Manager",
          reason: "Guest requested another night",
        },
      ],
    });
    const roomCharge = { ...sale("2026-10-02", "room-charge"), method: "Room Charge" as const };
    const rows = buildSalesRows(rooms, [extended], [roomCharge], "2026-10-01", "2026-10-31");

    expect(rows[0]).toMatchObject({
      scheduledCheckOutTime: "16:30",
      checkedInBy: "Manager",
      checkInRole: "Supervisor",
      checkedOutBy: "Manager One",
      checkOutRole: "Manager",
      paymentPlan: "Partial",
      amountPaid: 900,
      balance: 670,
      dueDate: "2026-10-10",
      balanceReason: "Guest requested to settle later",
    });
    expect(rows[0]?.actualCheckIn).toBe("2026-09-30T10:15:00.000Z");
    expect(rows[0]?.actualCheckOut).toBe("2026-10-03T17:10:00.000Z");
    expect(rows[0]?.extensionHistory).toContain("Guest requested another night");
    expect(rows[0]?.status).toBe("Unpaid");
  });

  it("centers the property title and configures the workbook for landscape printing", async () => {
    const rows = buildSalesRows(
      rooms,
      [
        reservation({
          amount_paid: 900,
          payment_status: "Unpaid",
          confirmed_at: "2026-09-30T10:15:00.000Z",
          confirmed_role: "Supervisor",
          checked_out_at: "2026-10-03T17:10:00.000Z",
          checked_out_by: "Manager One",
          checked_out_role: "Manager",
          payment_plan: "Partial",
          payment_due_date: "2026-10-10",
          payment_reason: "Balance due later",
          stay_extensions: [
            {
              from_date: "2026-10-02",
              from_time: "11:00",
              to_date: "2026-10-03",
              to_time: "16:30",
              changed_at: "2026-10-02T09:00:00.000Z",
              changed_by: "Manager One",
              changed_role: "Manager",
              reason: "Guest requested another night",
            },
          ],
        }),
      ],
      [sale("2026-10-02", "laundry-in")],
      "2026-10-01",
      "2026-10-31",
    );
    const workbook = await buildSalesWorkbook("Lusaka Lodge", rows, "2026-10-01", "2026-10-31");
    const worksheet = workbook.getWorksheet("Sales Report");

    expect(worksheet?.getCell("A1").value).toBe("Lusaka Lodge Room Status Sales Report");
    expect(worksheet?.getCell("A1").alignment?.horizontal).toBe("center");
    expect(worksheet?.getCell("H5").value).toBe(2);
    expect(worksheet?.getCell("H5").alignment).toMatchObject({
      horizontal: "center",
      vertical: "middle",
    });
    expect(worksheet?.getCell("B5").alignment?.horizontal).toBe("center");
    expect(worksheet?.getCell("H6").alignment?.horizontal).toBe("center");
    expect(worksheet?.getCell("O5").value).toBe(rows[0]?.amountPaid);
    expect(worksheet?.getCell("P5").value).toBe(rows[0]?.balance);
    expect(worksheet?.getCell("O4").value).toBe("AMOUNT PAID");
    expect(worksheet?.getCell("P4").value).toBe("BALANCE");
    expect(worksheet?.getCell("Q4").value).toBe("RECEIPT NO");
    expect(worksheet?.getCell("R4").value).toBe("ROOM STATUS");
    expect(worksheet?.getCell("R5").value).toBe("Checked-Out");
    expect(worksheet?.getCell("S5").value).toBe("2026-09-30T10:15:00.000Z");
    expect(worksheet?.getCell("T5").value).toBe("Manager / Supervisor");
    expect(worksheet?.getCell("U5").value).toBe("");
    expect(worksheet?.getCell("V5").value).toBe("2026-10-03T17:10:00.000Z");
    expect(worksheet?.getCell("W5").value).toBe("Manager One / Manager");
    expect(worksheet?.getCell("X5").value).toBe("Partial");
    expect(worksheet?.getCell("Y5").value).toBe("2026-10-10");
    expect(worksheet?.getCell("Z5").value).toBe("Balance due later");
    expect(worksheet?.getCell("AA5").value).toContain("Guest requested another night");
    expect(worksheet?.autoFilter).toMatchObject({ from: "A4", to: "AA4" });
    expect(worksheet?.pageSetup.orientation).toBe("landscape");
    expect(worksheet?.pageSetup.fitToWidth).toBe(1);
    expect(worksheet?.pageSetup.printTitlesRow).toBe("1:4");
  }, 20_000);

  it("creates a PDF with the selected period in its filename", () => {
    const rows = buildSalesRows(
      rooms,
      [reservation()],
      [sale("2026-10-02", "laundry-in")],
      "2026-10-01",
      "2026-10-31",
    );
    const report = generateSalesReportPdf("Lusaka Lodge", rows, "2026-10-01", "2026-10-31");

    expect(report.filename).toContain("2026-10-01_to_2026-10-31.pdf");
    expect(SALES_HEADERS).toHaveLength(27);
    expect(SALES_HEADERS.slice(0, 16)).not.toContain("RECEIPT NO");
    expect(SALES_HEADERS[16]).toBe("RECEIPT NO");
    expect(SALES_HEADERS[17]).toBe("ROOM STATUS");
    expect(SALES_HEADERS[18]).toBe("ACTUAL CHECK-IN");
    expect(report.doc.getNumberOfPages()).toBeGreaterThan(0);
  });
});
