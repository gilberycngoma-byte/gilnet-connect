import { describe, it, expect, beforeEach, vi } from "vitest";
import { migrateLocalData } from "@/lib/migrate";
import { can } from "@/lib/auth";
import {
  addRoom,
  addReservation,
  nextRoomNumber,
  recordPayment,
  reservationDateRangesOverlap,
  updateReservationGuestDetails,
} from "@/lib/actions";
import { keys, write } from "@/lib/db";
import { reservationBalance } from "@/lib/payments";
import {
  addMenuStock,
  createMenuItem,
  deleteSale,
  orderTotal,
  roomFolio,
  settleOrder,
  SERVICES,
  updateMenuItem,
  updateSale,
} from "@/lib/restaurant";
import type { Reservation } from "@/lib/types";

vi.mock("@/lib/activity", () => ({ savePropertyActivity: vi.fn() }));

describe("GPM operational rules", () => {
  beforeEach(() => {
    write(keys.session, {
      property_code: "TEST",
      user_name: "Tester",
      user_email: "test@example.com",
      role: "Admin",
      remember: true,
      login_time: new Date().toISOString(),
      token: "test",
    });
    write(keys.rooms("TEST"), []);
    write(keys.menu("TEST"), []);
    write(keys.sales("TEST"), []);
    write(keys.reservations("TEST"), []);
    write(keys.property("TEST"), {
      name: "Test Lodge",
      address: "",
      phone: "",
    });
  });
  it("detects overlapping stays but allows adjacent stays", () => {
    expect(
      reservationDateRangesOverlap("2026-11-21", "2026-11-23", "2026-11-22", "2026-11-24"),
    ).toBe(true);
    expect(
      reservationDateRangesOverlap("2026-11-21", "2026-11-23", "2026-11-23", "2026-11-25"),
    ).toBe(false);
  });
  it("saves the booking source on a new reservation", () => {
    const reservation = addReservation({
      guest_name: "Online guest",
      check_in_date: "2026-11-25",
      check_out_date: "2026-11-26",
      num_guests: 1,
      total_amount: 0,
      preferred_room: null,
      payment_plan: "Full",
      booking_source: "WhatsApp",
    });

    expect(reservation.booking_source).toBe("WhatsApp");
    expect(
      JSON.parse(localStorage.getItem(keys.reservations("TEST")) ?? "[]")[0].booking_source,
    ).toBe("WhatsApp");
  });

  it("preserves the property's room inventory during local migration", () => {
    write(keys.rooms("TEST"), [
      { number: "1", type: "Standard", status: "Available" },
      { number: "15", type: "Standard", status: "Available" },
      { number: "16", type: "Standard", status: "Available" },
    ]);

    migrateLocalData("TEST");

    expect(
      JSON.parse(localStorage.getItem(keys.rooms("TEST")) ?? "[]").map(
        (r: { number: string }) => r.number,
      ),
    ).toEqual(["1", "15", "16"]);
  });
  it("preserves existing room numbers rather than replacing them with sample inventory", () => {
    write(
      keys.rooms("TEST"),
      Array.from({ length: 10 }, (_, index) => ({
        number: String(201 + index),
        type: "Standard",
        status: "Available",
      })),
    );

    migrateLocalData("TEST");

    expect(
      JSON.parse(localStorage.getItem(keys.rooms("TEST")) ?? "[]").map(
        (room: { number: string }) => room.number,
      ),
    ).toEqual(Array.from({ length: 10 }, (_, index) => String(201 + index)));
  });
  it("lets Admins add rooms beyond the initial 15 rooms", () => {
    const rooms = Array.from({ length: 15 }, (_, index) => ({
      number: String(index + 1),
      type: "Standard",
      floor: "1",
      price: 0,
      status: "Available" as const,
    }));
    write(keys.rooms("TEST"), rooms);
    expect(nextRoomNumber(rooms)).toBe("16");
    expect(addRoom({ number: "16", type: "Deluxe", floor: "2", price: 120 })).toMatchObject({
      number: "16",
      type: "Deluxe",
      status: "Available",
    });
    expect(JSON.parse(localStorage.getItem(keys.rooms("TEST")) ?? "[]")).toHaveLength(16);
  });
  it("corrects an in-house guest and updates the linked room record", () => {
    const reservation: Reservation = {
      id: "reservation-1",
      property_code: "TEST",
      guest_name: "Old Name",
      phone: "0977000000",
      room_number: "12",
      preferred_room: null,
      check_in_date: "2026-11-23",
      check_out_date: "2026-11-25",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Unpaid",
      total_amount: 200,
      confirmed_by: "Tester",
      confirmed_at: null,
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2026-11-23T00:00:00.000Z",
    };
    write(keys.reservations("TEST"), [reservation]);
    write(keys.rooms("TEST"), [
      {
        number: "12",
        type: "Standard",
        status: "Occupied",
        guestName: "Old Name",
        pax: 1,
        reservationId: reservation.id,
      },
    ]);

    updateReservationGuestDetails(reservation, {
      guest_name: "Corrected Name",
      phone: " 0977111222 ",
      num_guests: 2,
      notes: "Corrected at the desk",
    });

    const savedReservation = JSON.parse(localStorage.getItem(keys.reservations("TEST")) ?? "[]")[0];
    const savedRoom = JSON.parse(localStorage.getItem(keys.rooms("TEST")) ?? "[]")[0];
    expect(savedReservation).toMatchObject({
      guest_name: "Corrected Name",
      phone: "0977111222",
      num_guests: 2,
      notes: "Corrected at the desk",
    });
    expect(savedRoom).toMatchObject({ guestName: "Corrected Name", pax: 2 });
  });
  it("adds partial payments cumulatively and lowers the remaining balance", () => {
    const reservation: Reservation = {
      id: "reservation-payment",
      property_code: "TEST",
      guest_name: "Guest",
      room_number: "12",
      preferred_room: null,
      check_in_date: "2026-11-23",
      check_out_date: "2026-11-25",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Unpaid",
      total_amount: 200,
      confirmed_by: "Tester",
      confirmed_at: null,
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2026-11-23T00:00:00.000Z",
    };
    write(keys.reservations("TEST"), [reservation]);

    recordPayment(reservation, 50, "Cash", "TEST-001", {
      total: 200,
      payment_due_date: "2026-11-30",
      payment_reason: "Balance will be paid later",
    });
    const afterFirst = JSON.parse(
      localStorage.getItem(keys.reservations("TEST")) ?? "[]",
    )[0] as Reservation;
    expect(afterFirst.amount_paid).toBe(50);
    expect(reservationBalance(afterFirst)).toBe(150);

    recordPayment(afterFirst, 75, "Cash", "TEST-002", {
      total: 200,
      payment_due_date: "2026-11-30",
      payment_reason: "Remaining installment",
    });
    const afterSecond = JSON.parse(
      localStorage.getItem(keys.reservations("TEST")) ?? "[]",
    )[0] as Reservation;
    expect(afterSecond.amount_paid).toBe(125);
    expect(reservationBalance(afterSecond)).toBe(75);
  });
  it("rejects duplicate room numbers and unauthorized room creation", () => {
    write(keys.rooms("TEST"), [
      { number: "1", type: "Standard", floor: "1", price: 0, status: "Available" },
    ]);
    expect(() => addRoom({ number: "1", type: "Standard", floor: "1", price: 0 })).toThrow(
      "already exists",
    );
    write(keys.session, {
      property_code: "TEST",
      user_name: "Manager",
      user_email: "manager@example.com",
      role: "Manager",
      remember: true,
      login_time: new Date().toISOString(),
      token: "manager",
    });
    expect(() => addRoom({ number: "16", type: "Standard", floor: "1", price: 0 })).toThrow(
      "Only Admins",
    );
    expect(can("Manager", "room_admin")).toBe(false);
    write(keys.session, {
      property_code: "TEST",
      user_name: "Desk",
      user_email: "desk@example.com",
      role: "Front Desk",
      remember: true,
      login_time: new Date().toISOString(),
      token: "desk",
    });
    expect(() => addRoom({ number: "16", type: "Standard", floor: "1", price: 0 })).toThrow(
      "Only Admins",
    );
    expect(can("Front Desk", "room_admin")).toBe(false);
  });
  it("does not allow Front Desk to manage users", () =>
    expect(can("Front Desk", "users")).toBe(false));
  it("allows Admin to manage users", () => expect(can("Admin", "users")).toBe(true));
  it("calculates restaurant quantities", () =>
    expect(orderTotal([{ name: "Meal", price: 25, quantity: 3 }])).toBe(75));
  it("assigns sequential receipt numbers to recorded sales", () => {
    const first = settleOrder([{ name: "Meal", price: 25, quantity: 1 }], "Cash", "");
    const second = settleOrder([{ name: "Juice", price: 10, quantity: 1 }], "Cash", "");

    expect(first.receipt_no).toBe("TESTL-0001");
    expect(second.receipt_no).toBe("TESTL-0002");
  });
  it("accepts unique manually entered receipt numbers", () => {
    const first = settleOrder([{ name: "Meal", price: 25, quantity: 1 }], "Cash", "", {
      receipt_no: "  CASH-042 ",
    });

    expect(first.receipt_no).toBe("CASH-042");
    expect(() =>
      settleOrder([{ name: "Juice", price: 10, quantity: 1 }], "Cash", "", {
        receipt_no: "cash-042",
      }),
    ).toThrow("already been used");
    expect(() =>
      settleOrder([{ name: "Juice", price: 10, quantity: 1 }], "Cash", "", {
        receipt_no: "R".repeat(65),
      }),
    ).toThrow("64 characters or fewer");
  });
  it("offers Room Service instead of Laundry in restaurant services", () =>
    expect(SERVICES).toEqual(["Restaurant", "Bar", "Room Service"]));
  it("routes laundry sales to Front Desk instead of Restaurant staff", () => {
    write(keys.session, {
      property_code: "TEST",
      user_name: "Restaurant",
      user_email: "restaurant@example.com",
      role: "Restaurant",
      remember: true,
      login_time: new Date().toISOString(),
      token: "restaurant",
    });
    write(keys.rooms("TEST"), [
      { number: "1", type: "Standard", status: "Occupied", reservationId: "r1" },
    ]);
    expect(() =>
      settleOrder([{ name: "Laundry", price: 25, quantity: 1 }], "Room Charge", "1", {
        service: "Laundry",
      }),
    ).toThrow("cannot record sales");
    write(keys.session, {
      property_code: "TEST",
      user_name: "Desk",
      user_email: "desk@example.com",
      role: "Front Desk",
      remember: true,
      login_time: new Date().toISOString(),
      token: "desk",
    });
    expect(
      settleOrder([{ name: "Laundry", price: 25, quantity: 1 }], "Room Charge", "1", {
        service: "Laundry",
      }).service,
    ).toBe("Laundry");
  });
  it("rejects invalid quantities and non-finite prices", () => {
    expect(() => settleOrder([{ name: "Meal", price: 25, quantity: 1.5 }], "Cash", "")).toThrow(
      "valid items",
    );
    expect(() =>
      settleOrder([{ name: "Meal", price: Number.NaN, quantity: 1 }], "Cash", ""),
    ).toThrow("valid items");
  });
  it("updates all sale lines and recalculates the total", () => {
    const sale = settleOrder(
      [
        { name: "Meal", price: 25, quantity: 2 },
        { name: "Juice", price: 10, quantity: 1 },
      ],
      "Cash",
      "",
    );
    const items = [
      { name: "Meal", price: 30, quantity: 2 },
      { name: "Juice", price: 10, quantity: 1 },
    ];
    updateSale(sale.id, { items });
    expect(JSON.parse(localStorage.getItem(keys.sales("TEST")) ?? "[]")[0]).toMatchObject({
      items,
      total: 70,
    });
  });
  it("rejects room charge without occupied room", () =>
    expect(() =>
      settleOrder([{ name: "Meal", price: 25, quantity: 1 }], "Room Charge", "1"),
    ).toThrow("occupied"));
  it("adds restaurant room charges to the guest folio", () => {
    write(keys.rooms("TEST"), [
      { number: "1", type: "Standard", status: "Occupied", reservationId: "r1" },
    ]);
    const sale = settleOrder([{ name: "Meal", price: 25, quantity: 2 }], "Room Charge", "1");
    expect(roomFolio({ id: "r1", total_amount: 100 } as Reservation, [sale])).toBe(150);
  });
  it("creates table orders and deducts menu stock", () => {
    write(keys.menu("TEST"), [
      { id: "m1", name: "Chicken", category: "Restaurant", price: 120, stock: 5 },
    ]);
    const sale = settleOrder([{ name: "Chicken", price: 120, quantity: 2 }], "Cash", "", {
      service: "Restaurant",
      table_number: "3",
      order_status: "Ordered",
    });
    expect(sale).toMatchObject({
      table_number: "3",
      order_status: "Ordered",
      total: 240,
    });
    expect(JSON.parse(localStorage.getItem(keys.menu("TEST")) ?? "[]")[0].stock).toBe(3);
  });
  it("adds stock to existing items and edits menu details", () => {
    const item = createMenuItem({ name: "Water", category: "Bar", price: 10, stock: 2 });
    addMenuStock(item.id, 5);
    updateMenuItem(item.id, { name: "Bottled Water", category: "Bar", price: 12 });

    expect(JSON.parse(localStorage.getItem(keys.menu("TEST")) ?? "[]")[0]).toMatchObject({
      name: "Bottled Water",
      price: 12,
      stock: 7,
    });
    expect(() => addMenuStock(item.id, 0)).toThrow("greater than zero");
  });
  it("updates tracked stock when a sale is corrected or deleted", () => {
    write(keys.menu("TEST"), [
      { id: "m1", name: "Chicken", category: "Restaurant", price: 120, stock: 5 },
    ]);
    const sale = settleOrder(
      [
        { name: "Chicken", menu_item_id: "m1", price: 120, quantity: 2 },
        { name: "Chicken", menu_item_id: "m1", price: 120, quantity: 1 },
      ],
      "Cash",
      "",
    );
    expect(JSON.parse(localStorage.getItem(keys.menu("TEST")) ?? "[]")[0].stock).toBe(2);

    updateSale(sale.id, {
      items: [{ name: "Chicken", menu_item_id: "m1", price: 120, quantity: 2 }],
    });
    expect(JSON.parse(localStorage.getItem(keys.menu("TEST")) ?? "[]")[0].stock).toBe(3);

    deleteSale(sale.id);
    expect(JSON.parse(localStorage.getItem(keys.menu("TEST")) ?? "[]")[0].stock).toBe(5);
  });
  it("rejects a sale when tracked stock is insufficient", () => {
    write(keys.menu("TEST"), [
      { id: "m1", name: "Chicken", category: "Restaurant", price: 120, stock: 1 },
    ]);
    expect(() =>
      settleOrder([{ name: "Chicken", menu_item_id: "m1", price: 120, quantity: 2 }], "Cash", ""),
    ).toThrow("Not enough stock");
    expect(JSON.parse(localStorage.getItem(keys.sales("TEST")) ?? "[]")).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem(keys.menu("TEST")) ?? "[]")[0].stock).toBe(1);
  });
});
