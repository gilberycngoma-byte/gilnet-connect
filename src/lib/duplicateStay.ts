import { roomNumbersMatch } from "./room-occupancy";
import type { Reservation } from "./types";

export function sameCheckedOutStay(left: Reservation, right: Reservation) {
  if (left.id === right.id || left.status !== "Checked-Out" || right.status !== "Checked-Out")
    return false;
  const leftPhone = left.phone?.replace(/\D/g, "") ?? "";
  const rightPhone = right.phone?.replace(/\D/g, "") ?? "";
  const sameGuest =
    leftPhone && rightPhone
      ? leftPhone === rightPhone
      : left.guest_name.trim().toLowerCase() === right.guest_name.trim().toLowerCase();
  return (
    sameGuest &&
    roomNumbersMatch(
      left.room_number ?? left.preferred_room,
      right.room_number ?? right.preferred_room,
    ) &&
    left.check_in_date === right.check_in_date &&
    left.check_out_date === right.check_out_date
  );
}

export function isNewerStayEntry(candidate: Reservation, retained: Reservation) {
  return (
    candidate.created_at > retained.created_at ||
    (candidate.created_at === retained.created_at && candidate.id.localeCompare(retained.id) > 0)
  );
}

export function earlierDuplicateOf(
  candidate: Reservation,
  reservations: Reservation[],
): Reservation | undefined {
  return reservations
    .filter((reservation) => sameCheckedOutStay(candidate, reservation))
    .filter((reservation) => isNewerStayEntry(candidate, reservation))
    .sort(
      (left, right) =>
        left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id),
    )[0];
}
