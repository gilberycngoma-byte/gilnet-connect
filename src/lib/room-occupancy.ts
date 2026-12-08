import type { Reservation, Room } from "@/lib/types";

export function normalizeRoomNumber(roomNumber: string): string {
  const normalized = roomNumber.trim().toUpperCase();
  return /^\d+$/.test(normalized) ? normalized.replace(/^0+(?=\d)/, "") : normalized;
}

export function roomNumbersMatch(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  return !!left && !!right && normalizeRoomNumber(left) === normalizeRoomNumber(right);
}

export function activeReservationsForRoom(
  roomNumber: string,
  reservations: Reservation[],
): Reservation[] {
  return reservations.filter(
    (reservation) =>
      reservation.status === "Confirmed Check-In" &&
      roomNumbersMatch(reservation.room_number ?? reservation.preferred_room, roomNumber),
  );
}

export function roomsWithActiveReservations(rooms: Room[], reservations: Reservation[]): Room[] {
  const reservationsByRoom = new Map<string, Reservation[]>();

  for (const reservation of reservations) {
    if (reservation.status !== "Confirmed Check-In") continue;
    const assignedRoom = reservation.room_number ?? reservation.preferred_room;
    const roomNumber = assignedRoom ? normalizeRoomNumber(assignedRoom) : "";
    if (!roomNumber) continue;

    const current = reservationsByRoom.get(roomNumber) ?? [];
    current.push(reservation);
    reservationsByRoom.set(roomNumber, current);
  }

  return rooms.map((room) => {
    const activeStays = reservationsByRoom.get(normalizeRoomNumber(room.number));
    if (!activeStays?.length) return room;

    const reservation = activeStays.length === 1 ? activeStays[0] : undefined;
    return {
      ...room,
      status: "Occupied",
      guestName: reservation?.guest_name ?? activeStays.map((stay) => stay.guest_name).join(", "),
      checkIn: reservation?.check_in_date ?? null,
      checkOut: reservation?.check_out_date ?? null,
      reservationId: reservation?.id ?? null,
      pax:
        reservation?.num_guests ?? activeStays.reduce((total, stay) => total + stay.num_guests, 0),
    };
  });
}
