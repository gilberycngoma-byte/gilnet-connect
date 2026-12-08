import { describe, expect, it } from "vitest";
import { activeReservationsForRoom, roomsWithActiveReservations } from "@/lib/room-occupancy";
import type { Reservation, Room } from "@/lib/types";

const makeReservation = (overrides: Partial<Reservation> = {}): Reservation => ({
  id: "stay-1",
  property_code: "CHANICHE",
  guest_name: "Ms Luwiza",
  room_number: "03",
  preferred_room: null,
  check_in_date: "2026-12-01",
  check_out_date: "2026-12-02",
  num_guests: 1,
  status: "Confirmed Check-In",
  payment_status: "Unpaid",
  total_amount: 500,
  confirmed_by: null,
  confirmed_at: null,
  cancellation_reason: null,
  noShowReason: null,
  noShowFee: null,
  noShowAt: null,
  created_at: "2026-12-01T17:26:00Z",
  ...overrides,
});

const makeRoom = (overrides: Partial<Room> = {}): Room => ({
  number: "03",
  type: "Standard",
  status: "Available",
  floor: "1",
  ...overrides,
});

describe("rooms with active reservations", () => {
  it("shows a confirmed guest as occupying a room even when its stored status is vacant", () => {
    expect(roomsWithActiveReservations([makeRoom()], [makeReservation()])[0]).toMatchObject({
      status: "Occupied",
      guestName: "Ms Luwiza",
      checkIn: "2026-12-01",
      checkOut: "2026-12-02",
      reservationId: "stay-1",
      pax: 1,
    });
  });

  it("does not mark rooms occupied for reservations that are no longer checked in", () => {
    const checkedOut = makeReservation({ status: "Checked-Out" });
    const rooms = roomsWithActiveReservations([makeRoom()], [checkedOut]);
    expect(rooms).toHaveLength(1);
    expect(rooms[0]?.status).toBe("Available");
  });

  it("matches numeric room numbers with different zero padding", () => {
    const room = makeRoom({ number: "2" });
    const reservation = makeReservation({ room_number: "02" });
    expect(roomsWithActiveReservations([room], [reservation])[0]).toMatchObject({
      status: "Occupied",
      guestName: "Ms Luwiza",
    });
  });

  it("does not pick an arbitrary reservation when multiple active stays claim one room", () => {
    const secondStay = makeReservation({ id: "stay-2", guest_name: "Mr Kenny" });
    expect(
      roomsWithActiveReservations([makeRoom()], [makeReservation(), secondStay])[0],
    ).toMatchObject({
      status: "Occupied",
      guestName: "Ms Luwiza, Mr Kenny",
      reservationId: null,
    });
  });

  it("returns all active stays for the selected room using normalized room numbers", () => {
    const firstStay = makeReservation({ room_number: "02" });
    const secondStay = makeReservation({ id: "stay-2", room_number: "2" });
    const checkedOut = makeReservation({ id: "stay-3", status: "Checked-Out", room_number: "02" });

    expect(activeReservationsForRoom("02", [firstStay, secondStay, checkedOut])).toEqual([
      firstStay,
      secondStay,
    ]);
  });
});
