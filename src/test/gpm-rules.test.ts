import { describe, it, expect, beforeEach, vi } from "vitest";
import { migrateLocalData } from "@/lib/migrate";
import { can } from "@/lib/auth";
import {
  addRoom,
  addReservation,
  addReservationGroup,
  cancelReservation,
  checkOut,
  correctReservationRoomRate,
  confirmCheckIn,
  confirmCheckInGroup,
  confirmNightAuditPayment,
  correctMisappliedPayment,
  voidNightAuditPayment,
  refundCancelledStay,
  extendStay,
  nextRoomNumber,
  moveReservation,
  relocateCheckedInGuest,
  swapReservationRooms,
  recordCompanyPayment,
  recordGroupPayment,
  recordPayment,
  removeDuplicateStay,
  reservationDateRangesOverlap,
  updateRoomDetails,
  updateReservationGuestDetails,
  walkInCheckIn,
} from "@/lib/actions";
import { keys, read, write } from "@/lib/db";
import { reservationBalance } from "@/lib/payments";
import { businessDate } from "@/lib/financialLedger";
import {
  activeTableBills,
  addMenuStock,
  cancelActiveTableOrder,
  createMenuItem,
  cancelNightAuditSale,
  correctSaleAmount,
  deleteSale,
  orderTotal,
  postHousekeepingMinibar,
  roomFolio,
  saleRevenue,
  settleTableBill,
  settleTableOrders,
  settleOrder,
  splitTableOrder,
  serviceDisplayName,
  transferTableOrders,
  SERVICES,
  type MenuItem,
  type Sale,
  updateMenuItem,
  updateSale,
  updateTableOrderStatus,
} from "@/lib/restaurant";
import type { GuestProfile, PaymentRecord, Reservation, Room } from "@/lib/types";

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
    write(keys.menuStockMovements("TEST"), []);
    write(keys.sales("TEST"), []);
    write(keys.reservations("TEST"), []);
    write(keys.payments("TEST"), []);
    write(keys.nightAuditReports("TEST"), []);
    write(keys.teamRosters("TEST"), []);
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
  it("allows same-day Day Rest reservations and blocks same-day room conflicts", () => {
    const dayRest = addReservation({
      guest_name: "Day guest",
      check_in_date: "2030-07-12",
      check_out_date: "2030-07-12",
      num_guests: 1,
      total_amount: 30,
      preferred_room: "1",
      payment_plan: "Full",
      amount_paid: 30,
      payment_method: "Cash",
      rate_plan: "Day Rest",
    });
    expect(dayRest.rate_plan).toBe("Day Rest");
    expect(() =>
      addReservation({
        guest_name: "Conflicting guest",
        check_in_date: "2030-07-12",
        check_out_date: "2030-07-13",
        num_guests: 1,
        total_amount: 40,
        preferred_room: "1",
        payment_plan: "Full",
        amount_paid: 40,
      }),
    ).toThrow("already has a booking");
    expect(() =>
      addReservation({
        guest_name: "Invalid day guest",
        check_in_date: "2030-07-12",
        check_out_date: "2030-07-13",
        num_guests: 1,
        total_amount: 30,
        preferred_room: null,
        payment_plan: "Full",
        amount_paid: 30,
        rate_plan: "Day Rest",
      }),
    ).toThrow("Day Rest bookings must be same-day");
  });
  it("cancels an in-house stay without checking it out and releases its room", () => {
    const reservation: Reservation = {
      id: "cancel-in-house",
      property_code: "TEST",
      guest_name: "Leaving Guest",
      room_number: "014",
      preferred_room: null,
      check_in_date: "2030-01-01",
      check_out_date: "2030-01-05",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Paid",
      total_amount: 400,
      confirmed_by: "Tester",
      confirmed_at: "2030-01-01T12:00:00.000Z",
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2030-01-01T10:00:00.000Z",
    };
    write(keys.rooms("TEST"), [
      {
        number: "14",
        type: "Standard",
        status: "Occupied",
        guestName: reservation.guest_name,
        reservationId: reservation.id,
      },
    ]);
    write(keys.reservations("TEST"), [reservation]);

    cancelReservation(reservation, "Guest decided to leave early");

    const cancelled = read<Reservation[]>(keys.reservations("TEST"), [])[0];
    expect(cancelled).toMatchObject({
      status: "Cancelled",
      cancellation_reason: "Guest decided to leave early",
      cancelled_by: "Tester",
    });
    expect(cancelled).not.toHaveProperty("checked_out_at");
    expect(read<Room[]>(keys.rooms("TEST"), [])[0]).toMatchObject({
      status: "Dirty",
      guestName: null,
      reservationId: null,
    });
  });
  it("corrects an in-house room rate, recalculates the folio, and updates the room default", () => {
    const reservation: Reservation = {
      id: "correct-rate",
      property_code: "TEST",
      guest_name: "Rate Guest",
      room_number: "15",
      preferred_room: null,
      check_in_date: "2030-01-01",
      check_out_date: "2030-01-03",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Unpaid",
      total_amount: 200,
      rate: 100,
      amount_paid: 100,
      payment_method: "Cash",
      confirmed_by: "Tester",
      confirmed_at: "2030-01-01T12:00:00.000Z",
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2030-01-01T10:00:00.000Z",
    };
    write(keys.rooms("TEST"), [
      {
        number: "15",
        type: "Standard",
        status: "Occupied",
        price: 100,
        reservationId: reservation.id,
      },
    ]);
    write(keys.reservations("TEST"), [reservation]);

    correctReservationRoomRate(reservation, 150, "Correct rate entered at check-in");

    expect(read<Reservation[]>(keys.reservations("TEST"), [])[0]).toMatchObject({
      rate: 150,
      total_amount: 300,
      amount_paid: 100,
      rate_correction_reason: "Correct rate entered at check-in",
    });
    expect(read<Room[]>(keys.rooms("TEST"), [])[0]?.price).toBe(150);
  });
  it("reconciles room-charge settlements when a rate correction changes folio allocation", () => {
    const reservation: Reservation = {
      id: "rate-with-room-charge",
      property_code: "TEST",
      guest_name: "Rate Guest",
      room_number: "15",
      preferred_room: null,
      check_in_date: "2030-01-01",
      check_out_date: "2030-01-03",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Paid",
      total_amount: 100,
      rate: 50,
      amount_paid: 120,
      payment_method: "Cash",
      confirmed_by: "Tester",
      confirmed_at: "2030-01-01T12:00:00.000Z",
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2030-01-01T10:00:00.000Z",
    };
    const roomCharge: Sale = {
      id: "settled-room-charge",
      items: [{ name: "Laundry", price: 20, quantity: 1 }],
      total: 20,
      method: "Room Charge",
      room_number: "15",
      reservation_id: reservation.id,
      created_at: "2030-01-02T10:00:00.000Z",
      staff: "Tester",
      settled_amount: 20,
      settled_at: "2030-01-02T11:00:00.000Z",
      settlement_receipt_no: "PAY-1",
    };
    write(keys.rooms("TEST"), [
      {
        number: "15",
        type: "Standard",
        status: "Occupied",
        price: 50,
        reservationId: reservation.id,
      },
    ]);
    write(keys.reservations("TEST"), [reservation]);
    write(keys.sales("TEST"), [roomCharge]);

    correctReservationRoomRate(reservation, 60, "Correct rate entered at check-in");

    expect(read<Sale[]>(keys.sales("TEST"), [])[0]).toMatchObject({
      settled_amount: 0,
      settled_at: null,
      settlement_receipt_no: null,
    });
    expect(read<Reservation[]>(keys.reservations("TEST"), [])[0]).toMatchObject({
      total_amount: 120,
      payment_status: "Unpaid",
    });
  });
  it("deletes only newer duplicate checkouts without linked financial records", () => {
    const retained: Reservation = {
      id: "retained-stay",
      property_code: "TEST",
      guest_name: "Same Guest",
      phone: "0977000011",
      room_number: "16",
      preferred_room: null,
      check_in_date: "2030-01-01",
      check_out_date: "2030-01-03",
      num_guests: 1,
      status: "Checked-Out",
      payment_status: "Unpaid",
      total_amount: 200,
      confirmed_by: "Tester",
      confirmed_at: "2030-01-01T12:00:00.000Z",
      checked_out_at: "2030-01-03T09:00:00.000Z",
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2030-01-01T10:00:00.000Z",
    };
    const duplicate = { ...retained, id: "duplicate-stay", created_at: "2030-01-02T10:00:00.000Z" };
    write(keys.reservations("TEST"), [retained, duplicate]);

    expect(removeDuplicateStay(duplicate.id, retained.id)).toBe("deleted");
    expect(read<Reservation[]>(keys.reservations("TEST"), []).map((item) => item.id)).toEqual([
      retained.id,
    ]);
  });
  it("retains duplicate checkout history as Cancelled when financial records are linked", () => {
    const retained: Reservation = {
      id: "linked-retained",
      property_code: "TEST",
      guest_name: "Same Guest",
      phone: "0977000011",
      room_number: "17",
      preferred_room: null,
      check_in_date: "2030-01-01",
      check_out_date: "2030-01-03",
      num_guests: 1,
      status: "Checked-Out",
      payment_status: "Paid",
      total_amount: 200,
      confirmed_by: "Tester",
      confirmed_at: "2030-01-01T12:00:00.000Z",
      checked_out_at: "2030-01-03T09:00:00.000Z",
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2030-01-01T10:00:00.000Z",
    };
    const duplicate = {
      ...retained,
      id: "linked-duplicate",
      created_at: "2030-01-02T10:00:00.000Z",
    };
    write(keys.reservations("TEST"), [retained, duplicate]);
    write(keys.payments("TEST"), [
      {
        id: "linked-payment",
        property_code: "TEST",
        guest_id: duplicate.id,
        reservation_id: duplicate.id,
        room_number: "17",
        amount: 100,
        method: "Cash",
        date: "2030-01-03T10:00:00.000Z",
        received_by: "Tester",
      },
    ]);

    expect(removeDuplicateStay(duplicate.id, retained.id)).toBe("retained");
    expect(read<Reservation[]>(keys.reservations("TEST"), [])).toMatchObject([
      { id: retained.id, status: "Checked-Out" },
      { id: duplicate.id, status: "Cancelled" },
    ]);
  });
  it("shows and stores the discounted total for a walk-in check-in", () => {
    write(keys.rooms("TEST"), [{ number: "1", type: "Standard", status: "Available", price: 100 }]);

    const reservation = walkInCheckIn({
      guest_name: "Discounted guest",
      phone: "0977000000",
      room_number: "1",
      pax: 1,
      check_in_date: "2030-07-12",
      check_out_date: "2030-07-14",
      check_out_time: "11:00",
      rate: 100,
      discount: 20,
      amount_paid: 0,
      payment_plan: "Pay Later",
      payment_due_date: "2030-07-14",
      payment_reason: "Balance on checkout",
      payment_method: "Cash",
      receipt_no: "",
      notes: "",
    });

    expect(reservation.discount).toBe(20);
    expect(reservation.total_amount).toBe(180);
  });
  it("moves only reserved bookings into conflict-free rooms and dates", () => {
    write(keys.rooms("TEST"), [
      { number: "1", status: "Available" },
      { number: "2", status: "Available" },
    ]);
    const reservation = addReservation({
      guest_name: "Move guest",
      check_in_date: "2030-08-01",
      check_out_date: "2030-08-03",
      num_guests: 1,
      total_amount: 100,
      preferred_room: "1",
      payment_plan: "Full",
      amount_paid: 100,
    });
    const moved = moveReservation(reservation, "2", "2030-08-10");
    expect(moved).toMatchObject({
      preferred_room: "2",
      check_in_date: "2030-08-10",
      check_out_date: "2030-08-12",
    });
  });
  it("moves a reserved booking to another room without changing its dates", () => {
    write(keys.rooms("TEST"), [
      { number: "1", status: "Available" },
      { number: "2", status: "Available" },
    ]);
    const reservation = addReservation({
      guest_name: "Room move guest",
      check_in_date: "2030-08-01",
      check_out_date: "2030-08-03",
      num_guests: 1,
      total_amount: 100,
      preferred_room: "1",
      payment_plan: "Full",
      amount_paid: 100,
    });

    const moved = moveReservation(reservation, "2", reservation.check_in_date);

    expect(moved).toMatchObject({
      preferred_room: "2",
      check_in_date: "2030-08-01",
      check_out_date: "2030-08-03",
    });
  });
  it("relocates an in-house guest and marks the vacated room dirty", () => {
    write(keys.rooms("TEST"), [
      { number: "1", status: "Available" },
      { number: "2", status: "Available" },
    ]);
    const reservation = addReservation({
      guest_name: "In-house guest",
      check_in_date: "2030-08-01",
      check_out_date: "2030-08-03",
      num_guests: 2,
      total_amount: 100,
      preferred_room: "1",
      payment_plan: "Full",
      amount_paid: 100,
    });
    confirmCheckIn(reservation, "1");
    const checkedIn = (
      JSON.parse(localStorage.getItem(keys.reservations("TEST")) ?? "[]") as Reservation[]
    ).find((item) => item.id === reservation.id);
    if (!checkedIn) throw new Error("Checked-in reservation was not saved.");

    const moved = relocateCheckedInGuest(checkedIn, "2");
    const rooms = JSON.parse(localStorage.getItem(keys.rooms("TEST")) ?? "[]") as Array<
      Record<string, unknown>
    >;

    expect(moved).toMatchObject({
      status: "Confirmed Check-In",
      room_number: "2",
      preferred_room: "2",
    });
    expect(rooms.find((room) => room["number"] === "1")).toMatchObject({
      status: "Dirty",
      reservationId: null,
      guestName: null,
    });
    expect(rooms.find((room) => room["number"] === "2")).toMatchObject({
      status: "Occupied",
      reservationId: reservation.id,
      guestName: "In-house guest",
      pax: 2,
    });
  });
  it("requires confirmation before relocating into a room with an overlapping booking", () => {
    write(keys.rooms("TEST"), [
      { number: "1", status: "Available" },
      { number: "2", status: "Available" },
    ]);
    const reservation = addReservation({
      guest_name: "In-house guest",
      check_in_date: "2030-08-01",
      check_out_date: "2030-08-03",
      num_guests: 1,
      total_amount: 100,
      preferred_room: "1",
      payment_plan: "Full",
      amount_paid: 100,
    });
    confirmCheckIn(reservation, "1");
    const checkedIn = (
      JSON.parse(localStorage.getItem(keys.reservations("TEST")) ?? "[]") as Reservation[]
    ).find((item) => item.id === reservation.id);
    if (!checkedIn) throw new Error("Checked-in reservation was not saved.");
    addReservation({
      guest_name: "Next guest",
      check_in_date: "2030-08-02",
      check_out_date: "2030-08-04",
      num_guests: 1,
      total_amount: 100,
      preferred_room: "2",
      payment_plan: "Full",
      amount_paid: 100,
    });

    expect(() => relocateCheckedInGuest(checkedIn, "2")).toThrow("has a booking for Next guest");

    const moved = relocateCheckedInGuest(checkedIn, "2", true);
    expect(moved).toMatchObject({
      room_number: "2",
      preferred_room: "2",
      room_conflict_override: true,
    });
  });
  it("allows a reserved booking move through an overlap only after confirmation", () => {
    write(keys.rooms("TEST"), [
      { number: "1", status: "Available" },
      { number: "2", status: "Available" },
    ]);
    const moving = addReservation({
      guest_name: "Moving guest",
      check_in_date: "2030-08-01",
      check_out_date: "2030-08-03",
      num_guests: 1,
      total_amount: 100,
      preferred_room: "1",
      payment_plan: "Full",
      amount_paid: 100,
    });
    addReservation({
      guest_name: "Room 2 guest",
      check_in_date: "2030-08-02",
      check_out_date: "2030-08-04",
      num_guests: 1,
      total_amount: 100,
      preferred_room: "2",
      payment_plan: "Full",
      amount_paid: 100,
    });

    expect(() => moveReservation(moving, "2", moving.check_in_date)).toThrow(
      "has a booking for Room 2 guest",
    );
    expect(moveReservation(moving, "2", moving.check_in_date, true)).toMatchObject({
      preferred_room: "2",
      room_conflict_override: true,
    });
  });
  it("swaps a checked-in guest with a reserved booking", () => {
    write(keys.rooms("TEST"), [
      { number: "1", status: "Available" },
      { number: "2", status: "Available" },
    ]);
    const checkedInReservation = addReservation({
      guest_name: "In-house guest",
      check_in_date: "2030-08-01",
      check_out_date: "2030-08-03",
      num_guests: 1,
      total_amount: 100,
      preferred_room: "1",
      payment_plan: "Full",
      amount_paid: 100,
    });
    const reservedBooking = addReservation({
      guest_name: "Arriving guest",
      check_in_date: "2030-08-02",
      check_out_date: "2030-08-04",
      num_guests: 2,
      total_amount: 100,
      preferred_room: "2",
      payment_plan: "Full",
      amount_paid: 100,
    });
    confirmCheckIn(checkedInReservation, "1");
    const checkedIn = (
      JSON.parse(localStorage.getItem(keys.reservations("TEST")) ?? "[]") as Reservation[]
    ).find((item) => item.id === checkedInReservation.id);
    if (!checkedIn) throw new Error("Checked-in reservation was not saved.");

    const swapped = swapReservationRooms(checkedIn, reservedBooking);
    const reservations = JSON.parse(
      localStorage.getItem(keys.reservations("TEST")) ?? "[]",
    ) as Reservation[];
    const rooms = JSON.parse(localStorage.getItem(keys.rooms("TEST")) ?? "[]") as Array<
      Record<string, unknown>
    >;

    expect(swapped.first).toMatchObject({ room_number: "2", preferred_room: "2" });
    expect(swapped.second).toMatchObject({ room_number: null, preferred_room: "1" });
    expect(reservations.find((item) => item.id === reservedBooking.id)).toMatchObject({
      status: "Reserved",
      preferred_room: "1",
    });
    expect(rooms.find((room) => room["number"] === "1")).toMatchObject({
      status: "Dirty",
      reservationId: null,
    });
    expect(rooms.find((room) => room["number"] === "2")).toMatchObject({
      status: "Occupied",
      reservationId: checkedInReservation.id,
      guestName: "In-house guest",
    });
  });
  it("swaps the rooms of two checked-in guests", () => {
    write(keys.rooms("TEST"), [
      { number: "1", status: "Available" },
      { number: "2", status: "Available" },
    ]);
    const first = addReservation({
      guest_name: "Guest One",
      check_in_date: "2030-08-01",
      check_out_date: "2030-08-04",
      num_guests: 1,
      total_amount: 100,
      preferred_room: "1",
      payment_plan: "Full",
      amount_paid: 100,
    });
    const second = addReservation({
      guest_name: "Guest Two",
      check_in_date: "2030-08-02",
      check_out_date: "2030-08-05",
      num_guests: 1,
      total_amount: 100,
      preferred_room: "2",
      payment_plan: "Full",
      amount_paid: 100,
    });
    confirmCheckIn(first, "1");
    confirmCheckIn(second, "2");
    const checkedIn = JSON.parse(
      localStorage.getItem(keys.reservations("TEST")) ?? "[]",
    ) as Reservation[];

    swapReservationRooms(checkedIn[0]!, checkedIn[1]!);

    const rooms = JSON.parse(localStorage.getItem(keys.rooms("TEST")) ?? "[]") as Array<
      Record<string, unknown>
    >;
    expect(rooms.find((room) => room["number"] === "1")).toMatchObject({
      status: "Occupied",
      reservationId: second.id,
      guestName: "Guest Two",
    });
    expect(rooms.find((room) => room["number"] === "2")).toMatchObject({
      status: "Occupied",
      reservationId: first.id,
      guestName: "Guest One",
    });
  });
  it("blocks room swaps that would conflict with another booking", () => {
    write(keys.rooms("TEST"), [
      { number: "1", status: "Available" },
      { number: "2", status: "Available" },
    ]);
    const checkedInReservation = addReservation({
      guest_name: "In-house guest",
      check_in_date: "2030-08-01",
      check_out_date: "2030-08-06",
      num_guests: 1,
      total_amount: 100,
      preferred_room: "1",
      payment_plan: "Full",
      amount_paid: 100,
    });
    const reservedBooking = addReservation({
      guest_name: "Arriving guest",
      check_in_date: "2030-08-06",
      check_out_date: "2030-08-08",
      num_guests: 1,
      total_amount: 100,
      preferred_room: "2",
      payment_plan: "Full",
      amount_paid: 100,
    });
    addReservation({
      guest_name: "Earlier guest",
      check_in_date: "2030-08-01",
      check_out_date: "2030-08-06",
      num_guests: 1,
      total_amount: 100,
      preferred_room: "2",
      payment_plan: "Full",
      amount_paid: 100,
    });
    confirmCheckIn(checkedInReservation, "1");
    const checkedIn = (
      JSON.parse(localStorage.getItem(keys.reservations("TEST")) ?? "[]") as Reservation[]
    ).find((item) => item.id === checkedInReservation.id);
    if (!checkedIn) throw new Error("Checked-in reservation was not saved.");

    expect(() => swapReservationRooms(checkedIn, reservedBooking)).toThrow(
      "has another booking during the first stay",
    );
  });
  it("tracks company accommodation payments separately from guest balances", () => {
    const reservation = addReservation({
      guest_name: "Company guest",
      check_in_date: "2030-09-01",
      check_out_date: "2030-09-02",
      num_guests: 1,
      total_amount: 100,
      preferred_room: null,
      payment_plan: "Pay Later",
      amount_paid: 0,
      payment_due_date: "2030-09-30",
      payment_reason: "Company invoice",
      company_room_bill: true,
      company_name: "Example Corp",
    });
    expect(reservationBalance(reservation)).toBe(100);
    recordCompanyPayment([reservation], 100, "Bank", "");
    const updated = JSON.parse(
      localStorage.getItem(keys.reservations("TEST")) ?? "[]",
    )[0] as Reservation;
    expect(updated.company_amount_paid).toBe(100);
    expect(updated.amount_paid).toBe(0);
    expect(reservationBalance(updated)).toBe(0);
    expect(() => recordCompanyPayment([updated], 1, "Bank", "")).toThrow(
      "cannot exceed the outstanding company bill",
    );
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

  it("saves a registered guest's National ID to their guest profile", () => {
    write(keys.guestProfiles("TEST"), []);
    const reservation = addReservation({
      guest_name: "ID Guest",
      id_number: "NRC-12345",
      phone: "0977000000",
      check_in_date: "2026-11-25",
      check_out_date: "2026-11-26",
      num_guests: 1,
      total_amount: 0,
      preferred_room: null,
      payment_plan: "Full",
    });

    expect(reservation).not.toHaveProperty("id_number");
    const profiles = read<GuestProfile[]>(keys.guestProfiles("TEST"), []);
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({
      full_name: "ID Guest",
      phone: "0977000000",
      id_number: "NRC-12345",
    });
  });

  it("saves a group registration's lead guest ID once in guest details", () => {
    write(keys.guestProfiles("TEST"), []);
    write(keys.rooms("TEST"), [
      { number: "1", type: "Standard", status: "Available" },
      { number: "2", type: "Standard", status: "Available" },
    ]);

    const reservations = addReservationGroup({
      group_name: "Falcons",
      phone: "0977000000",
      id_number: "NRC-67890",
      check_in_date: "2026-11-25",
      check_out_date: "2026-11-26",
      num_guests: 2,
      rooms: [
        { room_number: "1", total_amount: 100 },
        { room_number: "2", total_amount: 100 },
      ],
      amount_paid: 200,
      payment_method: "Cash",
    });

    expect(reservations).toHaveLength(2);
    expect(reservations.every((reservation) => !("id_number" in reservation))).toBe(true);
    const profiles = read<GuestProfile[]>(keys.guestProfiles("TEST"), []);
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({
      full_name: "Falcons",
      phone: "0977000000",
      id_number: "NRC-67890",
    });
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
  it("lets Admins update a room's type, floor, and default rate", () => {
    write(keys.rooms("TEST"), [
      { number: "4", type: "Standard", floor: "1", price: 100, status: "Available" },
    ]);

    updateRoomDetails("4", { type: "Deluxe", floor: "2", price: 175.5 });

    expect(JSON.parse(localStorage.getItem(keys.rooms("TEST")) ?? "[]")[0]).toMatchObject({
      number: "4",
      type: "Deluxe",
      floor: "2",
      price: 175.5,
      status: "Available",
    });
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
    expect(JSON.parse(localStorage.getItem(keys.payments("TEST")) ?? "[]")).toMatchObject([
      { amount: 75, invoice_no: "TEST-002", balance_after: 75 },
      { amount: 50, invoice_no: "TEST-001", balance_after: 150 },
    ]);
  });
  it("records late room payments against closed audit dates with an entry trail", () => {
    const reservation: Reservation = {
      id: "late-payment-stay",
      property_code: "TEST",
      guest_name: "Guest",
      room_number: "12",
      preferred_room: null,
      check_in_date: "2026-12-25",
      check_out_date: "2026-12-26",
      num_guests: 1,
      status: "Checked-Out",
      payment_status: "Unpaid",
      total_amount: 100,
      confirmed_by: "Tester",
      confirmed_at: "2026-12-25T10:00:00.000Z",
      checked_out_at: "2026-12-26T10:00:00.000Z",
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2026-12-25T09:00:00.000Z",
    };
    write(keys.reservations("TEST"), [reservation]);
    write(keys.nightAuditReports("TEST"), [
      {
        id: "closed-late-payment",
        date: "2026-12-25",
        rooms_sold: 1,
        occupancy: 100,
        revenue: 100,
        check_ins: 1,
        check_outs: 0,
        expected: { Cash: 0, Mobile: 0, Card: 0, Bank: 0 },
        actual: { Cash: 25, Mobile: 0, Card: 0, Bank: 0 },
        variance: { Cash: 25, Mobile: 0, Card: 0, Bank: 0 },
        status: "Closed",
      },
    ]);

    recordPayment(reservation, 50, "Cash", "LATE-001", {
      total: 100,
      payment_due_date: "2026-12-30",
      payment_reason: "Balance due later",
      late_entry: {
        order_date: "2026-12-25",
        payment_date: "2026-12-25T12:00:00.000Z",
      },
    });

    expect(read<PaymentRecord[]>(keys.payments("TEST"), [])[0]).toMatchObject({
      amount: 50,
      date: "2026-12-25T12:00:00.000Z",
      order_date: "2026-12-25",
      entered_by: "Tester",
      late_entry_note: expect.stringContaining("Late entry"),
    });
    expect(
      read<import("@/lib/types").NightAuditReport[]>(keys.nightAuditReports("TEST"), [])[0],
    ).toMatchObject({
      expected: { Cash: 50, Mobile: 0, Card: 0, Bank: 0 },
      variance: { Cash: -25, Mobile: 0, Card: 0, Bank: 0 },
      late_entries: [expect.stringContaining("by Tester")],
    });
  });
  it("refunds a cancelled stay after its cancellation date has been closed", () => {
    const reservation: Reservation = {
      id: "cancelled-refund-stay",
      property_code: "TEST",
      guest_name: "Guest",
      room_number: "12",
      preferred_room: null,
      check_in_date: "2026-12-24",
      check_out_date: "2026-12-25",
      num_guests: 1,
      status: "Cancelled",
      payment_status: "Paid",
      total_amount: 100,
      amount_paid: 100,
      confirmed_by: "Tester",
      confirmed_at: "2026-12-24T10:00:00.000Z",
      cancelled_at: "2026-12-25T10:00:00.000Z",
      cancellation_reason: "Guest cancelled",
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2026-12-24T09:00:00.000Z",
    };
    write(keys.reservations("TEST"), [reservation]);
    write(keys.nightAuditReports("TEST"), [
      {
        id: "closed-cancel-day",
        date: "2026-12-25",
        rooms_sold: 0,
        occupancy: 0,
        revenue: 0,
        check_ins: 0,
        check_outs: 0,
        status: "Closed",
      },
    ]);

    refundCancelledStay(reservation.id, 30, "Cash", "Guest", "Guest cancelled booking");

    expect(read<Reservation[]>(keys.reservations("TEST"), [])[0]?.amount_paid).toBe(70);
    expect(read<PaymentRecord[]>(keys.payments("TEST"), [])[0]).toMatchObject({
      amount: -30,
      correction_type: "refund",
      correction_reason: "Guest cancelled booking",
    });
  });
  it("rejects group booking refunds without individual payment allocations", () => {
    const reservation: Reservation = {
      id: "cancelled-group-refund-stay",
      property_code: "TEST",
      guest_name: "Guest",
      room_number: "12",
      preferred_room: null,
      check_in_date: "2026-12-24",
      check_out_date: "2026-12-25",
      num_guests: 1,
      status: "Cancelled",
      payment_status: "Paid",
      total_amount: 100,
      amount_paid: 100,
      confirmed_by: "Tester",
      confirmed_at: "2026-12-24T10:00:00.000Z",
      cancelled_at: "2026-12-25T10:00:00.000Z",
      cancellation_reason: "Guest cancelled",
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2026-12-24T09:00:00.000Z",
      group_id: "group-1",
    };
    write(keys.reservations("TEST"), [reservation]);

    expect(() =>
      refundCancelledStay(reservation.id, 30, "Cash", "Guest", "Guest cancelled booking"),
    ).toThrow("Group booking refunds require individual payment allocations.");
    expect(read<Reservation[]>(keys.reservations("TEST"), [])[0]?.amount_paid).toBe(100);
    expect(read<PaymentRecord[]>(keys.payments("TEST"), [])).toEqual([]);
  });
  it("voids a false room payment with a reason and restores the room balance", () => {
    const reservation: Reservation = {
      id: "void-payment-stay",
      property_code: "TEST",
      guest_name: "Guest",
      room_number: "12",
      preferred_room: null,
      check_in_date: "2030-10-01",
      check_out_date: "2030-10-03",
      num_guests: 1,
      status: "Checked-Out",
      payment_status: "Partial",
      total_amount: 100,
      amount_paid: 40,
      confirmed_by: "Tester",
      confirmed_at: "2030-10-01T10:00:00.000Z",
      checked_out_at: "2030-10-03T10:00:00.000Z",
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2030-10-01T10:00:00.000Z",
    };
    const originalPayment: PaymentRecord = {
      id: "false-payment",
      property_code: "TEST",
      guest_id: reservation.id,
      reservation_id: reservation.id,
      guest_name: reservation.guest_name,
      room_number: "12",
      amount: 40,
      method: "Cash",
      invoice_no: "TEST-VOID-1",
      date: "2030-10-03T10:00:00.000Z",
      received_by: "Tester",
    };
    write(keys.reservations("TEST"), [reservation]);
    write(keys.payments("TEST"), [originalPayment]);

    const voidEntry = voidNightAuditPayment(originalPayment.id, "Duplicate false payment");

    expect(voidEntry).toMatchObject({
      amount: 0,
      correction_of: originalPayment.id,
      correction_type: "void",
      correction_reason: "Duplicate false payment",
    });
    expect(read<Reservation[]>(keys.reservations("TEST"), [])[0]).toMatchObject({
      amount_paid: 0,
      payment_status: "Unpaid",
    });
    expect(read<PaymentRecord[]>(keys.payments("TEST"), [])).toEqual([voidEntry, originalPayment]);

    const replacementPayment = recordPayment(
      read<Reservation[]>(keys.reservations("TEST"), [])[0]!,
      40,
      "Mobile",
      "TEST-VOID-REPLACEMENT",
      {
        total: 100,
        payment_due_date: "2030-10-04",
        payment_reason: "Balance after actual payment",
        audit_replacement_for: originalPayment.id,
      },
    );
    expect(replacementPayment).toMatchObject({
      amount: 40,
      method: "Mobile",
      audit_replacement_for: originalPayment.id,
      audit_verified_by: "Tester",
    });
    expect(replacementPayment.audit_verified_at).toBeTruthy();
    expect(() =>
      recordPayment(
        read<Reservation[]>(keys.reservations("TEST"), [])[0]!,
        10,
        "Cash",
        "TEST-VOID-REPLACEMENT-2",
        {
          total: 100,
          payment_due_date: "2030-10-04",
          payment_reason: "Balance after actual payment",
          audit_replacement_for: originalPayment.id,
        },
      ),
    ).toThrow("A true replacement payment has already been added.");
  });
  it("persists Night Audit confirmation for a genuine payment", () => {
    const payment: PaymentRecord = {
      id: "true-payment",
      property_code: "TEST",
      guest_id: "true-payment-stay",
      room_number: "12",
      amount: 40,
      method: "Cash",
      date: "2030-10-03T10:00:00.000Z",
      received_by: "Tester",
    };
    write(keys.payments("TEST"), [payment]);

    const confirmed = confirmNightAuditPayment(payment.id);

    expect(confirmed).toMatchObject({
      id: payment.id,
      audit_verified_by: "Tester",
    });
    expect(confirmed.audit_verified_at).toBeTruthy();
    expect(read<PaymentRecord[]>(keys.payments("TEST"), [])).toEqual([confirmed]);
    expect(confirmNightAuditPayment(payment.id)).toEqual(confirmed);
  });
  it("reverses a voided company payment from the company-paid balance", () => {
    const reservation: Reservation = {
      id: "void-company-payment-stay",
      property_code: "TEST",
      guest_name: "Guest",
      room_number: "13",
      preferred_room: null,
      check_in_date: "2030-10-01",
      check_out_date: "2030-10-03",
      num_guests: 1,
      status: "Checked-Out",
      payment_status: "Paid",
      total_amount: 100,
      amount_paid: 0,
      company_room_bill: true,
      company_amount_paid: 100,
      confirmed_by: "Tester",
      confirmed_at: "2030-10-01T10:00:00.000Z",
      checked_out_at: "2030-10-03T10:00:00.000Z",
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2030-10-01T10:00:00.000Z",
    };
    const originalPayment: PaymentRecord = {
      id: "false-company-payment",
      property_code: "TEST",
      guest_id: reservation.id,
      reservation_id: reservation.id,
      guest_name: reservation.guest_name,
      room_number: "13",
      amount: 100,
      method: "Bank",
      billing_party: "Company",
      invoice_no: "TEST-VOID-COMPANY-1",
      date: "2030-10-03T10:00:00.000Z",
      received_by: "Tester",
    };
    write(keys.reservations("TEST"), [reservation]);
    write(keys.payments("TEST"), [originalPayment]);

    const voidEntry = voidNightAuditPayment(originalPayment.id, "Duplicate company payment");

    expect(voidEntry).toMatchObject({
      amount: 0,
      correction_of: originalPayment.id,
      correction_type: "void",
    });
    expect(read<Reservation[]>(keys.reservations("TEST"), [])[0]).toMatchObject({
      company_amount_paid: 0,
      payment_status: "Unpaid",
    });
    expect(voidEntry.balance_after).toBe(100);
  });
  it("removes false sales from the open audit and restores tracked stock", () => {
    write(keys.menu("TEST"), [
      { id: "m-audit", name: "Water", category: "Bar", price: 10, stock: 5 },
    ]);
    const sale = settleOrder(
      [{ name: "Water", menu_item_id: "m-audit", price: 10, quantity: 2 }],
      "Cash",
      "TEST-AUDIT-SALE",
    );
    expect(read<MenuItem[]>(keys.menu("TEST"), [])[0]?.stock).toBe(3);

    expect(() => cancelNightAuditSale(sale.id, "No")).toThrow("cancellation reason");
    cancelNightAuditSale(sale.id, "Duplicate false entry");

    expect(read<Sale[]>(keys.sales("TEST"), [])).toEqual([]);
    expect(read<MenuItem[]>(keys.menu("TEST"), [])[0]?.stock).toBe(5);
  });
  it("includes extended nights in legacy stay totals without a stored nightly rate", () => {
    const reservation: Reservation = {
      id: "legacy-extension",
      property_code: "TEST",
      guest_name: "Guest",
      room_number: "12",
      preferred_room: null,
      check_in_date: "2030-10-01",
      check_out_date: "2030-10-03",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Unpaid",
      total_amount: 200,
      discount: 20,
      confirmed_by: "Tester",
      confirmed_at: "2030-10-01T10:00:00.000Z",
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2030-10-01T10:00:00.000Z",
    };
    const room: Room = {
      number: "12",
      type: "Standard",
      status: "Occupied",
      price: 110,
      reservationId: reservation.id,
    };
    write(keys.reservations("TEST"), [reservation]);
    write(keys.rooms("TEST"), [room]);

    extendStay(room, "2030-10-05", "11:00", "Guest requested two more nights", "2030-10-05");

    const updated = read<Reservation[]>(keys.reservations("TEST"), [])[0];
    expect(updated).toMatchObject({
      check_out_date: "2030-10-05",
      total_amount: 420,
      stay_extensions: [{ reason: "Guest requested two more nights" }],
    });
  });
  it("reverses and reapplies a misapplied payment with an auditable reason", () => {
    const source = addReservation({
      guest_name: "Wrong guest",
      check_in_date: "2030-10-01",
      check_out_date: "2030-10-02",
      num_guests: 1,
      total_amount: 100,
      preferred_room: null,
      payment_plan: "Pay Later",
      amount_paid: 0,
      payment_due_date: "2030-10-02",
      payment_reason: "Balance on arrival",
    });
    const target = addReservation({
      guest_name: "Correct guest",
      check_in_date: "2030-10-03",
      check_out_date: "2030-10-04",
      num_guests: 1,
      total_amount: 120,
      preferred_room: null,
      payment_plan: "Pay Later",
      amount_paid: 0,
      payment_due_date: "2030-10-04",
      payment_reason: "Balance on arrival",
    });
    const original = recordPayment(source, 40, "Cash", "TEST-CORRECTION-001", {
      total: 100,
      payment_due_date: "2030-10-02",
      payment_reason: "Balance on arrival",
    });

    const result = correctMisappliedPayment(
      original.id,
      target.id,
      "Payment recorded under the wrong guest",
    );
    const savedReservations = JSON.parse(
      localStorage.getItem(keys.reservations("TEST")) ?? "[]",
    ) as Reservation[];
    const savedPayments = JSON.parse(localStorage.getItem(keys.payments("TEST")) ?? "[]") as Array<{
      amount: number;
      correction_id?: string;
      correction_of?: string;
      correction_reason?: string;
      correction_type?: string;
      guest_id: string;
    }>;

    expect(savedReservations.find((reservation) => reservation.id === source.id)?.amount_paid).toBe(
      0,
    );
    expect(savedReservations.find((reservation) => reservation.id === target.id)?.amount_paid).toBe(
      40,
    );
    expect(
      savedPayments.filter((payment) => payment.correction_id === result.correctionId),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          amount: -40,
          correction_of: original.id,
          correction_reason: "Payment recorded under the wrong guest",
          correction_type: "reversal",
          guest_id: source.id,
        }),
        expect.objectContaining({
          amount: 40,
          correction_of: original.id,
          correction_reason: "Payment recorded under the wrong guest",
          correction_type: "reallocation",
          guest_id: target.id,
        }),
      ]),
    );
    expect(() => correctMisappliedPayment(original.id, target.id, "Duplicate correction")).toThrow(
      "already been corrected",
    );
  });
  it("rejects a payment correction that exceeds the destination guest balance", () => {
    const source = addReservation({
      guest_name: "Source guest",
      check_in_date: "2030-10-05",
      check_out_date: "2030-10-06",
      num_guests: 1,
      total_amount: 100,
      preferred_room: null,
      payment_plan: "Pay Later",
      amount_paid: 0,
      payment_due_date: "2030-10-06",
      payment_reason: "Balance on arrival",
    });
    const target = addReservation({
      guest_name: "Destination guest",
      check_in_date: "2030-10-07",
      check_out_date: "2030-10-08",
      num_guests: 1,
      total_amount: 30,
      preferred_room: null,
      payment_plan: "Pay Later",
      amount_paid: 0,
      payment_due_date: "2030-10-08",
      payment_reason: "Balance on arrival",
    });
    const original = recordPayment(source, 40, "Cash", "TEST-CORRECTION-002", {
      total: 100,
      payment_due_date: "2030-10-06",
      payment_reason: "Balance on arrival",
    });

    expect(() => correctMisappliedPayment(original.id, target.id, "Wrong guest selected")).toThrow(
      "exceeds the destination guest's outstanding balance",
    );
    const savedReservations = JSON.parse(
      localStorage.getItem(keys.reservations("TEST")) ?? "[]",
    ) as Reservation[];
    expect(savedReservations.find((reservation) => reservation.id === source.id)?.amount_paid).toBe(
      40,
    );
    expect(savedReservations.find((reservation) => reservation.id === target.id)?.amount_paid).toBe(
      0,
    );
  });
  it("records the initial partial reservation payment with its invoice number", () => {
    const reservation = addReservation({
      guest_name: "Partial guest",
      check_in_date: "2026-11-25",
      check_out_date: "2026-11-26",
      num_guests: 1,
      total_amount: 100,
      amount_paid: 25,
      payment_plan: "Partial",
      payment_method: "Bank",
      receipt_no: "INIT-001",
      payment_due_date: "2026-11-30",
      payment_reason: "Balance due after arrival",
      preferred_room: null,
    });
    expect(reservation.receipt_no).toBe("INIT-001");
    expect(JSON.parse(localStorage.getItem(keys.payments("TEST")) ?? "[]")).toMatchObject([
      {
        guest_name: "Partial guest",
        amount: 25,
        method: "Bank",
        invoice_no: "INIT-001",
        balance_after: 75,
      },
    ]);
  });

  it("checks a room group in together and keeps multiple occupants with leader roles", () => {
    write(
      keys.rooms("TEST"),
      ["1", "2"].map((number) => ({
        number,
        type: "Standard",
        status: "Available" as const,
        price: 100,
      })),
    );
    const group = addReservationGroup({
      group_name: "Falcons Team",
      phone: "0977000000",
      check_in_date: "2026-11-25",
      check_out_date: "2026-11-27",
      num_guests: 3,
      rooms: [
        { room_number: "1", total_amount: 200 },
        { room_number: "2", total_amount: 200 },
      ],
      amount_paid: 0,
      payment_due_date: "2026-11-30",
      payment_reason: "Team payment due at check-out",
      team_members: [
        {
          id: "coach-1",
          name: "Alex Coach",
          title: "Coach",
          isLeader: true,
          room_number: "1",
        },
        {
          id: "captain-1",
          name: "Sam Captain",
          title: "Captain",
          isLeader: false,
          room_number: "1",
        },
        {
          id: "physio-1",
          name: "Lee Physio",
          title: "Physio",
          isLeader: false,
          room_number: "2",
        },
      ],
    });

    confirmCheckInGroup(group[0]!.group_id!);

    const saved = JSON.parse(localStorage.getItem(keys.reservations("TEST")) ?? "[]");
    expect(saved).toHaveLength(2);
    expect(
      saved.find((reservation: Reservation) => reservation.preferred_room === "1"),
    ).toMatchObject({
      status: "Confirmed Check-In",
      team_members: [
        { name: "Alex Coach", title: "Coach", isLeader: true },
        { name: "Sam Captain", title: "Captain", isLeader: false },
      ],
    });
    expect(JSON.parse(localStorage.getItem(keys.rooms("TEST")) ?? "[]")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ number: "1", status: "Occupied" }),
        expect.objectContaining({ number: "2", status: "Occupied" }),
      ]),
    );
  });

  it("records group installments as one invoice per payment", () => {
    write(
      keys.rooms("TEST"),
      ["1", "2"].map((number) => ({
        number,
        type: "Standard",
        status: "Available" as const,
        price: 100,
      })),
    );
    const group = addReservationGroup({
      group_name: "Visitors",
      phone: "0977000000",
      check_in_date: "2026-11-25",
      check_out_date: "2026-11-26",
      num_guests: 2,
      rooms: [
        { room_number: "1", total_amount: 100 },
        { room_number: "2", total_amount: 100 },
      ],
      amount_paid: 0,
      payment_due_date: "2026-11-30",
      payment_reason: "Pay by departure",
    });

    recordGroupPayment(group, 150, "Cash", "GROUP-001", {
      totals: group.map((reservation) => ({
        reservation_id: reservation.id,
        total: reservation.total_amount,
      })),
      payment_due_date: "2026-11-30",
      payment_reason: "Final balance",
    });
    const firstRecords = JSON.parse(localStorage.getItem(keys.payments("TEST")) ?? "[]");
    expect(firstRecords).toHaveLength(1);
    expect(firstRecords[0]).toMatchObject({
      amount: 150,
      group_name: "Visitors",
      room_numbers: ["1", "2"],
      reservation_ids: group.map((reservation) => reservation.id),
      invoice_no: "GROUP-001",
      balance_after: 50,
    });

    const updatedGroup = JSON.parse(
      localStorage.getItem(keys.reservations("TEST")) ?? "[]",
    ) as Reservation[];
    recordGroupPayment(updatedGroup, 50, "Cash", "GROUP-002", {
      totals: updatedGroup.map((reservation) => ({
        reservation_id: reservation.id,
        total: reservation.total_amount,
      })),
    });
    expect(JSON.parse(localStorage.getItem(keys.payments("TEST")) ?? "[]")).toHaveLength(2);
    expect(
      JSON.parse(localStorage.getItem(keys.reservations("TEST")) ?? "[]").reduce(
        (sum: number, reservation: Reservation) => sum + (reservation.amount_paid ?? 0),
        0,
      ),
    ).toBe(200);
  });

  it("allocates room payments to restaurant charges and records the clearing date", () => {
    const reservation = addReservation({
      guest_name: "Room charge guest",
      check_in_date: "2026-11-25",
      check_out_date: "2026-11-26",
      num_guests: 1,
      total_amount: 200,
      payment_plan: "Pay Later",
      payment_due_date: "2026-11-30",
      payment_reason: "Pay at check-out",
      preferred_room: "1",
    });
    write(keys.rooms("TEST"), [
      {
        number: "1",
        type: "Standard",
        status: "Occupied",
        reservationId: reservation.id,
      },
    ]);
    const roomReservation = {
      ...reservation,
      room_number: "1",
      status: "Confirmed Check-In" as const,
    };
    write(keys.reservations("TEST"), [roomReservation]);
    const charge = settleOrder([{ name: "Meal", price: 50, quantity: 1 }], "Room Charge", "1", {
      confirmed_guest_name: roomReservation.guest_name,
    });

    recordPayment(roomReservation, 225, "Cash", "ROOM-PAY-1", {
      total: 250,
      payment_due_date: "2026-11-30",
      payment_reason: "Final balance due",
    });
    const partiallySettled = JSON.parse(localStorage.getItem(keys.sales("TEST")) ?? "[]")[0];
    expect(partiallySettled).toMatchObject({ settled_amount: 25, settled_at: null });

    const afterFirst = JSON.parse(
      localStorage.getItem(keys.reservations("TEST")) ?? "[]",
    )[0] as Reservation;
    recordPayment(afterFirst, 25, "Cash", "ROOM-PAY-2", { total: 250 });
    const clearedCharge = JSON.parse(localStorage.getItem(keys.sales("TEST")) ?? "[]")[0];
    expect(clearedCharge).toMatchObject({
      id: charge.id,
      settled_amount: 50,
      settlement_receipt_no: "ROOM-PAY-2",
    });
    expect(clearedCharge.settled_at).toBeTruthy();
  });
  it("rejects duplicate room numbers and limits room creation to Admin and Front Desk", () => {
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
      "Only Admin or Front Desk",
    );
    expect(can("Manager", "room_admin")).toBe(true);
    expect(can("property_admin", "room_admin")).toBe(true);
    expect(can("super_admin", "room_admin")).toBe(true);
    write(keys.session, {
      property_code: "TEST",
      user_name: "Desk",
      user_email: "desk@example.com",
      role: "Front Desk",
      remember: true,
      login_time: new Date().toISOString(),
      token: "desk",
    });
    expect(addRoom({ number: "16", type: "Standard", floor: "1", price: 0 }).status).toBe(
      "Available",
    );
    expect(can("Front Desk", "room_add")).toBe(true);
    expect(can("Front Desk", "room_admin")).toBe(false);
  });
  it("does not allow Front Desk to manage users", () =>
    expect(can("Front Desk", "users")).toBe(false));
  it("allows Admin to manage users", () => expect(can("Admin", "users")).toBe(true));
  it("limits unpaid checkout overrides to management roles", () => {
    expect(can("Front Desk", "checkout_override")).toBe(true);
    expect(can("Housekeeping", "checkout_override")).toBe(false);
    expect(can("Supervisor", "checkout_override")).toBe(false);
    expect(can("Manager", "checkout_override")).toBe(true);
    expect(can("Admin", "checkout_override")).toBe(true);
  });
  it("allows Front Desk to check out an unpaid guest and saves the balance reason", () => {
    const reservation: Reservation = {
      id: "unpaid-checkout",
      property_code: "TEST",
      guest_name: "Guest",
      room_number: "12",
      preferred_room: null,
      check_in_date: "2030-01-01",
      check_out_date: "2030-01-03",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Unpaid",
      total_amount: 200,
      amount_paid: 100,
      payment_method: "Cash",
      confirmed_by: "Tester",
      confirmed_at: null,
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2030-01-01T00:00:00.000Z",
    };
    const room = {
      number: "12",
      type: "Standard",
      status: "Occupied" as const,
      guestName: "Guest",
      reservationId: reservation.id,
    };
    write(keys.session, {
      property_code: "TEST",
      user_name: "Front Desk Agent",
      user_email: "desk@example.com",
      role: "Front Desk",
      remember: true,
      login_time: new Date().toISOString(),
      token: "desk",
    });
    write(keys.rooms("TEST"), [room]);
    write(keys.reservations("TEST"), [reservation]);

    expect(() => checkOut(room, "Unpaid", { total: 200 })).toThrow("valid payment due date");
    expect(() =>
      checkOut(room, "Unpaid", {
        total: 200,
        payment_due_date: "2020-01-01",
        payment_reason: "Company transfer pending",
      }),
    ).toThrow("on or after check-out");
    checkOut(room, "Unpaid", {
      total: 200,
      payment_due_date: "2030-01-05",
      payment_reason: "Company transfer pending",
    });

    const savedReservation = JSON.parse(
      localStorage.getItem(keys.reservations("TEST")) ?? "[]",
    )[0] as Reservation;
    expect(savedReservation).toMatchObject({
      status: "Checked-Out",
      payment_status: "Unpaid",
      payment_due_date: "2030-01-05",
      payment_reason: "Company transfer pending",
      checked_out_role: "Front Desk",
    });
  });
  it("checks out early using the actual stay dates and room rate", () => {
    const originalTime = new Date();
    vi.setSystemTime(new Date("2030-01-03T08:30:00.000Z"));
    try {
      const reservation: Reservation = {
        id: "early-checkout",
        property_code: "TEST",
        guest_name: "Early Guest",
        room_number: "13",
        preferred_room: null,
        check_in_date: "2030-01-01",
        check_out_date: "2030-01-06",
        num_guests: 1,
        status: "Confirmed Check-In",
        payment_status: "Unpaid",
        total_amount: 500,
        rate: 100,
        amount_paid: 0,
        payment_method: "Cash",
        confirmed_by: "Tester",
        confirmed_at: null,
        cancellation_reason: null,
        noShowReason: null,
        noShowFee: null,
        noShowAt: null,
        created_at: "2030-01-01T00:00:00.000Z",
      };
      const room: Room = {
        number: "13",
        type: "Standard",
        status: "Occupied",
        guestName: reservation.guest_name,
        reservationId: reservation.id,
      };
      write(keys.rooms("TEST"), [room]);
      write(keys.reservations("TEST"), [reservation]);

      checkOut(room, "Unpaid", {
        payment_due_date: "2030-01-05",
        payment_reason: "Balance after early check-out",
      });

      expect(read<Reservation[]>(keys.reservations("TEST"), [])[0]).toMatchObject({
        status: "Checked-Out",
        check_out_date: "2030-01-03",
        total_amount: 200,
        payment_plan: "Pay Later",
      });
    } finally {
      vi.setSystemTime(originalTime);
    }
  });
  it("requires a guest selection when multiple active stays share a room", () => {
    const firstStay: Reservation = {
      id: "room-two-stay-1",
      property_code: "TEST",
      guest_name: "Guest One",
      room_number: "02",
      preferred_room: null,
      check_in_date: "2030-01-01",
      check_out_date: "2030-01-03",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Paid",
      total_amount: 200,
      amount_paid: 200,
      payment_method: "Cash",
      confirmed_by: "Tester",
      confirmed_at: null,
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2030-01-01T00:00:00.000Z",
    };
    const secondStay = {
      ...firstStay,
      id: "room-two-stay-2",
      guest_name: "Guest Two",
      room_number: "2",
    };
    const room = {
      number: "2",
      type: "Standard",
      status: "Occupied" as const,
      guestName: "Guest One, Guest Two",
      reservationId: null,
    };
    write(keys.rooms("TEST"), [room]);
    write(keys.reservations("TEST"), [firstStay, secondStay]);

    expect(() => checkOut(room, "Paid", { total: 0 })).toThrow(
      "Room 2 has multiple active stays. Select the guest to check out.",
    );
    expect(JSON.parse(localStorage.getItem(keys.reservations("TEST")) ?? "[]")).toMatchObject([
      { id: firstStay.id, status: "Confirmed Check-In" },
      { id: secondStay.id, status: "Confirmed Check-In" },
    ]);
  });
  it("checks out only the explicitly selected active stay in a shared room", () => {
    const firstStay: Reservation = {
      id: "room-two-stay-1",
      property_code: "TEST",
      guest_name: "Guest One",
      room_number: "02",
      preferred_room: null,
      check_in_date: "2030-01-01",
      check_out_date: "2030-01-03",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Paid",
      total_amount: 200,
      amount_paid: 200,
      payment_method: "Cash",
      confirmed_by: "Tester",
      confirmed_at: null,
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2030-01-01T00:00:00.000Z",
    };
    const secondStay = {
      ...firstStay,
      id: "room-two-stay-2",
      guest_name: "Guest Two",
      room_number: "2",
    };
    const room = {
      number: "2",
      type: "Standard",
      status: "Occupied" as const,
      guestName: "Guest One, Guest Two",
      reservationId: firstStay.id,
    };
    write(keys.rooms("TEST"), [room]);
    write(keys.reservations("TEST"), [firstStay, secondStay]);

    checkOut(room, "Paid", { total: 200 });

    expect(JSON.parse(localStorage.getItem(keys.reservations("TEST")) ?? "[]")).toMatchObject([
      { id: firstStay.id, status: "Checked-Out" },
      { id: secondStay.id, status: "Confirmed Check-In" },
    ]);
    expect(JSON.parse(localStorage.getItem(keys.rooms("TEST")) ?? "[]")).toMatchObject([
      {
        number: "2",
        status: "Occupied",
        guestName: "Guest Two",
        reservationId: secondStay.id,
      },
    ]);

    checkOut(read<Room[]>(keys.rooms("TEST"), [])[0], "Paid", { total: 200 });

    expect(read<Reservation[]>(keys.reservations("TEST"), [])).toMatchObject([
      { id: firstStay.id, status: "Checked-Out" },
      { id: secondStay.id, status: "Checked-Out" },
    ]);
    expect(read<Room[]>(keys.rooms("TEST"), [])).toMatchObject([
      { number: "2", status: "Dirty", guestName: null, reservationId: null },
    ]);
  });
  it("calculates restaurant quantities", () =>
    expect(orderTotal([{ name: "Meal", price: 25, quantity: 3 }])).toBe(75));
  it("records food and beverages together on one restaurant order sheet", () => {
    const order = settleOrder(
      [
        { name: "Meal", price: 80, quantity: 1 },
        { name: "Juice", price: 15, quantity: 2 },
      ],
      "Pending",
      "",
      { service: "Restaurant", table_number: "3" },
    );

    expect(order.items.map((item) => item.name)).toEqual(["Meal", "Juice"]);
    expect(order.total).toBe(110);
    expect(serviceDisplayName(order.service)).toBe("Food & Beverage");
  });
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
    write(keys.reservations("TEST"), [
      {
        id: "r1",
        property_code: "TEST",
        guest_name: "Laundry guest",
        room_number: "1",
        preferred_room: null,
        check_in_date: "2030-01-01",
        check_out_date: "2030-01-02",
        num_guests: 1,
        status: "Confirmed Check-In",
        payment_status: "Paid",
        total_amount: 0,
        confirmed_by: "Desk",
        confirmed_at: "2030-01-01",
        cancellation_reason: null,
        noShowReason: null,
        noShowFee: null,
        noShowAt: null,
        created_at: "2030-01-01",
      },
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
    const reservation: Reservation = {
      id: "r1",
      property_code: "TEST",
      guest_name: "In-house Guest",
      room_number: "1",
      preferred_room: null,
      check_in_date: "2030-01-01",
      check_out_date: "2030-01-02",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Paid",
      total_amount: 100,
      confirmed_by: "Desk",
      confirmed_at: "2030-01-01",
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2030-01-01",
    };
    write(keys.rooms("TEST"), [
      { number: "1", type: "Standard", status: "Occupied", reservationId: "r1" },
    ]);
    write(keys.reservations("TEST"), [reservation]);
    expect(() =>
      settleOrder([{ name: "Meal", price: 25, quantity: 1 }], "Room Charge", "1"),
    ).toThrow("Confirm the active guest");
    const sale = settleOrder([{ name: "Meal", price: 25, quantity: 2 }], "Room Charge", "1", {
      confirmed_guest_name: reservation.guest_name,
    });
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
      items: [{ stock_tracked: true, stock_department: "Restaurant" }],
    });
    expect(JSON.parse(localStorage.getItem(keys.menu("TEST")) ?? "[]")[0].stock).toBe(3);
  });
  it("cancels an active table order, records a reason, and restores stock", () => {
    write(keys.menu("TEST"), [
      { id: "cancel-item", name: "Chicken", category: "Restaurant", price: 120, stock: 5 },
    ]);
    const sale = settleOrder([{ name: "Chicken", price: 120, quantity: 2 }], "Pending", "", {
      service: "Restaurant",
      table_number: "3",
      order_status: "Ordered",
    });

    cancelActiveTableOrder(sale.id, "Guest changed the order");

    expect(read<Sale[]>(keys.sales("TEST"), [])).toEqual([]);
    expect(read<MenuItem[]>(keys.menu("TEST"), [])[0]?.stock).toBe(5);
    expect(activeTableBills(read<Sale[]>(keys.sales("TEST"), []))).toEqual([]);
  });
  it("requires the active guest name before settling a table to a room", () => {
    const reservation: Reservation = {
      id: "room-stay",
      property_code: "TEST",
      guest_name: "Table Guest",
      room_number: "8",
      preferred_room: null,
      check_in_date: "2030-01-01",
      check_out_date: "2030-01-02",
      num_guests: 1,
      status: "Confirmed Check-In",
      payment_status: "Paid",
      total_amount: 0,
      confirmed_by: "Desk",
      confirmed_at: "2030-01-01",
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: "2030-01-01",
    };
    write(keys.reservations("TEST"), [reservation]);
    write(keys.rooms("TEST"), [
      { number: "8", type: "Standard", status: "Occupied", reservationId: reservation.id },
    ]);
    const order = settleOrder([{ name: "Meal", price: 40, quantity: 1 }], "Pending", "8", {
      service: "Restaurant",
      table_number: "2",
    });

    expect(() => settleTableOrders([order.id], "Room Charge")).toThrow("Confirm the active guest");
    expect(settleTableOrders([order.id], "Room Charge", reservation.guest_name).method).toBe(
      "Room Charge",
    );
  });
  it("keeps Restaurant and Bar items on one unpaid table bill until settlement", () => {
    write(keys.session, {
      property_code: "TEST",
      user_name: "Waiter",
      user_email: "waiter@example.com",
      role: "Restaurant",
      remember: true,
      login_time: new Date().toISOString(),
      token: "waiter",
    });
    const restaurantOrder = settleOrder([{ name: "Meal", price: 80, quantity: 1 }], "Pending", "", {
      service: "Restaurant",
      table_number: "4",
    });
    const barOrder = settleOrder([{ name: "Juice", price: 20, quantity: 2 }], "Pending", "", {
      service: "Bar",
      table_number: "4",
    });

    expect(saleRevenue(restaurantOrder)).toBe(0);
    expect(
      activeTableBills(JSON.parse(localStorage.getItem(keys.sales("TEST")) ?? "[]") as Sale[]),
    ).toMatchObject([
      {
        table_number: "4",
        orders: expect.arrayContaining([restaurantOrder, barOrder]),
        total: 120,
      },
    ]);
    expect(updateTableOrderStatus(restaurantOrder.id, "Served").order_status).toBe("Served");

    expect(settleTableBill("4", "Mobile")).toMatchObject({
      table_number: "4",
      total: 120,
      method: "Mobile",
    });
    const sales = JSON.parse(localStorage.getItem(keys.sales("TEST")) ?? "[]") as Sale[];
    expect(sales).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: restaurantOrder.id,
          method: "Mobile",
          order_status: "Paid",
          table_closed_at: expect.any(String),
        }),
        expect.objectContaining({
          id: barOrder.id,
          method: "Mobile",
          order_status: "Paid",
          table_closed_at: expect.any(String),
        }),
      ]),
    );
    expect(activeTableBills(sales)).toEqual([]);
    expect(sales.reduce((total, sale) => total + saleRevenue(sale), 0)).toBe(120);
  });
  it("requires a table for an unpaid table order", () => {
    expect(() => settleOrder([{ name: "Meal", price: 80, quantity: 1 }], "Pending", "")).toThrow(
      "Pending orders must belong to a Restaurant or Bar table.",
    );
  });
  it("supports settling part of a table bill and transferring its remaining orders", () => {
    const first = settleOrder([{ name: "Meal", price: 80, quantity: 1 }], "Pending", "", {
      service: "Restaurant",
      table_number: "4",
    });
    const second = settleOrder([{ name: "Drink", price: 20, quantity: 1 }], "Pending", "", {
      service: "Bar",
      table_number: "4",
    });

    expect(settleTableOrders([first.id], "Cash").total).toBe(80);
    expect(
      activeTableBills(JSON.parse(localStorage.getItem(keys.sales("TEST")) ?? "[]")),
    ).toMatchObject([{ table_number: "4", total: 20 }]);
    expect(transferTableOrders("4", "5").orders).toBe(1);
    expect(
      activeTableBills(JSON.parse(localStorage.getItem(keys.sales("TEST")) ?? "[]")),
    ).toMatchObject([{ table_number: "5", total: 20 }]);
    expect(second.table_number).toBe("4");
  });
  it("splits a table order by item quantity and leaves the remaining amount open", () => {
    const order = settleOrder(
      [
        { name: "Meal", price: 25, quantity: 2 },
        { name: "Juice", price: 10, quantity: 1 },
      ],
      "Pending",
      "",
      { service: "Restaurant", table_number: "6" },
    );

    const result = splitTableOrder(order.id, [{ item_index: 0, quantity: 1 }], "Cash");
    const sales = read<Sale[]>(keys.sales("TEST"), []);
    const settledSale = sales.find((sale) => sale.id !== order.id);

    expect(result).toMatchObject({
      table_number: "6",
      total: 25,
      remaining_total: 35,
      receipt_no: "TESTL-0002",
    });
    expect(settledSale).toMatchObject({
      method: "Cash",
      total: 25,
      order_status: "Paid",
      items: [{ name: "Meal", quantity: 1 }],
    });
    expect(sales.find((sale) => sale.id === order.id)).toMatchObject({
      method: "Pending",
      total: 35,
      items: [
        { name: "Meal", quantity: 1 },
        { name: "Juice", quantity: 1 },
      ],
    });
    expect(activeTableBills(sales)).toMatchObject([{ table_number: "6", total: 35 }]);
    expect(saleRevenue(settledSale!)).toBe(25);
  });
  it("rejects split quantities that exceed the items on the open order", () => {
    const order = settleOrder([{ name: "Meal", price: 25, quantity: 1 }], "Pending", "", {
      service: "Restaurant",
      table_number: "6",
    });

    expect(() => splitTableOrder(order.id, [{ item_index: 0, quantity: 2 }], "Cash")).toThrow(
      "valid item quantities",
    );
    expect(read<Sale[]>(keys.sales("TEST"), [])).toHaveLength(1);
  });
  it("keeps POS locked after Night Audit while allowing paid room reservations", () => {
    const closedDate = businessDate();
    write(keys.nightAuditReports("TEST"), [{ id: "close-1", date: closedDate, status: "Closed" }]);

    expect(() =>
      settleOrder([{ name: "Meal", price: 80, quantity: 1 }], "Cash", "", {
        date: closedDate,
      }),
    ).toThrow("locked by Night Audit");

    const checkOut = new Date(`${closedDate}T12:00:00`);
    checkOut.setDate(checkOut.getDate() + 1);
    const reservation = addReservation({
      guest_name: "Late room sale",
      check_in_date: closedDate,
      check_out_date: checkOut.toISOString().slice(0, 10),
      num_guests: 1,
      total_amount: 80,
      preferred_room: "1",
      payment_plan: "Full",
      amount_paid: 80,
      payment_method: "Cash",
    });

    expect(reservation.status).toBe("Reserved");
    expect(read(keys.payments("TEST"), [])).toHaveLength(1);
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
    const movements = JSON.parse(
      localStorage.getItem(keys.menuStockMovements("TEST")) ?? "[]",
    ) as Array<Record<string, unknown>>;
    expect(movements).toHaveLength(2);
    expect(movements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          item_id: item.id,
          quantity: 2,
          item_name: "Water",
          department: "Bar",
          created_at: expect.any(String),
        }),
        expect.objectContaining({
          item_id: item.id,
          quantity: 5,
          item_name: "Water",
          department: "Bar",
          created_at: expect.any(String),
        }),
      ]),
    );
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
    expect(JSON.parse(localStorage.getItem(keys.sales("TEST")) ?? "[]")[0].items).toMatchObject([
      { stock_tracked: true, stock_department: "Restaurant" },
    ]);

    deleteSale(sale.id);
    expect(JSON.parse(localStorage.getItem(keys.menu("TEST")) ?? "[]")[0].stock).toBe(5);
  });
  it("lets Restaurant and Front Desk correct sale prices with a recorded reason", () => {
    const sale = settleOrder(
      [
        { name: "Meal", price: 25, quantity: 2 },
        { name: "Juice", price: 10, quantity: 1 },
      ],
      "Cash",
      "",
    );

    write(keys.session, {
      property_code: "TEST",
      user_name: "Desk",
      user_email: "desk@example.com",
      role: "Front Desk",
      remember: true,
      login_time: new Date().toISOString(),
      token: "desk",
    });
    const corrected = correctSaleAmount(
      sale.id,
      [30, 12],
      "The menu price was entered incorrectly.",
    );

    expect(corrected).toMatchObject({
      method: "Cash",
      total: 72,
      items: [
        { name: "Meal", quantity: 2, price: 30 },
        { name: "Juice", quantity: 1, price: 12 },
      ],
    });
    expect(corrected.comments).toContain("The menu price was entered incorrectly.");
    expect(can("Front Desk", "sale_price_edit")).toBe(true);
    expect(can("Restaurant", "sale_price_edit")).toBe(true);
    expect(can("Housekeeping", "sale_price_edit")).toBe(false);
  });
  it("requires a correction reason and rejects unauthorized sale amount edits", () => {
    const sale = settleOrder([{ name: "Meal", price: 25, quantity: 1 }], "Cash", "");
    expect(() => correctSaleAmount(sale.id, [30], "")).toThrow("correction reason");

    write(keys.session, {
      property_code: "TEST",
      user_name: "Housekeeping",
      user_email: "housekeeping@example.com",
      role: "Housekeeping",
      remember: true,
      login_time: new Date().toISOString(),
      token: "housekeeping",
    });
    expect(() => correctSaleAmount(sale.id, [30], "Wrong amount")).toThrow(
      "cannot correct sale amounts",
    );
  });
  it("deducts recipe ingredients per sold quantity and restores them when a sale is voided", () => {
    const steak = createMenuItem({
      name: "T-bone steak",
      category: "Restaurant",
      price: 0,
      stock: 4,
      is_ingredient: true,
    });
    const oil = createMenuItem({
      name: "Cooking oil (ml)",
      category: "Restaurant",
      price: 0,
      stock: 100,
      is_ingredient: true,
    });
    const plate = createMenuItem({
      name: "T-bone plate",
      category: "Restaurant",
      price: 300,
      stock: 0,
    });
    updateMenuItem(plate.id, {
      name: plate.name,
      category: plate.category,
      price: plate.price,
      recipe: [
        { ingredient_id: steak.id, quantity: 1 },
        { ingredient_id: oil.id, quantity: 20 },
      ],
    });

    const sale = settleOrder(
      [{ name: plate.name, menu_item_id: plate.id, price: plate.price, quantity: 2 }],
      "Cash",
      "",
    );
    const menuAfterSale = JSON.parse(localStorage.getItem(keys.menu("TEST")) ?? "[]") as Array<{
      id: string;
      stock: number;
    }>;
    expect(menuAfterSale.find((item) => item.id === steak.id)?.stock).toBe(2);
    expect(menuAfterSale.find((item) => item.id === oil.id)?.stock).toBe(60);

    deleteSale(sale.id);
    const menuAfterVoid = JSON.parse(localStorage.getItem(keys.menu("TEST")) ?? "[]") as Array<{
      id: string;
      stock: number;
    }>;
    expect(menuAfterVoid.find((item) => item.id === steak.id)?.stock).toBe(4);
    expect(menuAfterVoid.find((item) => item.id === oil.id)?.stock).toBe(100);
  });
  it("does not partially deduct recipe stock when an ingredient is insufficient", () => {
    const first = createMenuItem({
      name: "First ingredient",
      category: "Restaurant",
      price: 0,
      stock: 1,
      is_ingredient: true,
    });
    const missing = createMenuItem({
      name: "Missing ingredient",
      category: "Restaurant",
      price: 0,
      stock: 0,
      is_ingredient: true,
    });
    const dish = createMenuItem({
      name: "Recipe dish",
      category: "Restaurant",
      price: 50,
      stock: 0,
    });
    updateMenuItem(dish.id, {
      name: dish.name,
      category: dish.category,
      price: dish.price,
      recipe: [
        { ingredient_id: first.id, quantity: 1 },
        { ingredient_id: missing.id, quantity: 1 },
      ],
    });

    expect(() =>
      settleOrder(
        [{ name: dish.name, menu_item_id: dish.id, price: dish.price, quantity: 1 }],
        "Cash",
        "",
      ),
    ).toThrow("Not enough stock");
    const menu = JSON.parse(localStorage.getItem(keys.menu("TEST")) ?? "[]") as Array<{
      id: string;
      stock: number;
    }>;
    expect(menu.find((item) => item.id === first.id)?.stock).toBe(1);
    expect(menu.find((item) => item.id === missing.id)?.stock).toBe(0);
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
  it("verifies and posts a housekeeping minibar report once to the active guest folio", () => {
    const today = new Date().toISOString().slice(0, 10);
    write(keys.rooms("TEST"), [{ number: "12", status: "Occupied", reservationId: "stay-1" }]);
    write(keys.reservations("TEST"), [
      {
        id: "stay-1",
        property_code: "TEST",
        guest_name: "Taylor Guest",
        room_number: "12",
        preferred_room: null,
        check_in_date: today,
        check_out_date: today,
        num_guests: 1,
        status: "Confirmed Check-In",
        payment_status: "Paid",
        total_amount: 0,
        confirmed_by: "Tester",
        confirmed_at: today,
        cancellation_reason: null,
        noShowReason: null,
        noShowFee: null,
        noShowAt: null,
        created_at: today,
      },
    ]);
    write(keys.menu("TEST"), [
      {
        id: "water",
        name: "Bottled water",
        category: "Minibar",
        price: 15,
        stock: 5,
        is_minibar: true,
      },
    ]);
    write(keys.housekeepingReports("TEST"), [
      {
        id: "hk-1",
        property_code: "TEST",
        room_number: "12",
        work_date: today,
        shift: "Morning",
        stay_type: "Service",
        assigned_to: "Alex",
        worked_by: "Alex",
        completed_tasks: ["Check minibar"],
        amenities: {},
        room_issues: [],
        minibar_consumed: [
          { menu_item_id: "water", item_name: "Bottled water", quantity: 2, unit_price: 15 },
        ],
        recorded_at: today,
      },
    ]);

    expect(() => postHousekeepingMinibar("hk-1", "12", "Wrong Guest")).toThrow(
      "active guest or group name",
    );
    expect(() => postHousekeepingMinibar("hk-1", "12", "Taylor Guest")).not.toThrow();
    const sale = JSON.parse(localStorage.getItem(keys.sales("TEST")) ?? "[]")[0] as Sale;
    expect(sale).toMatchObject({
      service: "Minibar",
      method: "Room Charge",
      room_number: "12",
      source_housekeeping_report_id: "hk-1",
      total: 30,
    });
    expect(JSON.parse(localStorage.getItem(keys.menu("TEST")) ?? "[]")[0].stock).toBe(3);

    postHousekeepingMinibar("hk-1", "12", "Taylor Guest");
    expect(JSON.parse(localStorage.getItem(keys.sales("TEST")) ?? "[]")).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(keys.menu("TEST")) ?? "[]")[0].stock).toBe(3);
  });
});
