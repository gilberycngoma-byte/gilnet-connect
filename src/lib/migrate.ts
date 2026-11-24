import { keys, read, write } from "./db";
import { APP_VERSION } from "./version";
import type { Reservation, Room } from "./types";

/** Adds missing fields to older local data without creating sample property records. */
export function migrateLocalData(code: string) {
  try {
    const rooms = read<Room[]>(keys.rooms(code), []);
    const realRooms = rooms.filter((room) => room.reservationId !== "gilbert-demo-stay");
    if (realRooms.length !== rooms.length) write(keys.rooms(code), realRooms);

    const reservations = read<Partial<Reservation>[]>(keys.reservations(code), []);
    const realReservations = reservations
      .filter(
        (reservation) =>
          !["gilbert-demo-stay", "demo-reservation-1", "demo-reservation-2"].includes(
            String(reservation.id),
          ),
      )
      .map((reservation) => ({
        status: "Reserved",
        confirmed_by: null,
        confirmed_at: null,
        cancellation_reason: null,
        noShowReason: null,
        noShowFee: null,
        noShowAt: null,
        preferred_room: null,
        payment_status: "Pending",
        total_amount: 0,
        num_guests: 1,
        ...reservation,
      }));
    if (JSON.stringify(realReservations) !== JSON.stringify(reservations)) {
      write(keys.reservations(code), realReservations);
    }

    const guests = read<Array<{ id: string }>>(keys.guestProfiles(code), []);
    const realGuests = guests.filter(
      (guest) => guest.id !== "gilbert-profile" && guest.id !== "mary-profile",
    );
    if (realGuests.length !== guests.length) write(keys.guestProfiles(code), realGuests);

    const sales = read<Array<{ id: string }>>(keys.sales(code), []);
    const realSales = sales.filter(
      (sale) => sale.id !== "demo-sale-1" && sale.id !== "demo-sale-2",
    );
    if (realSales.length !== sales.length) write(keys.sales(code), realSales);

    write(keys.appVersion(code), APP_VERSION);
  } catch (error) {
    console.warn("GILNET migration skipped", error);
  }
}
