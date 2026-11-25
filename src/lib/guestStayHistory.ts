import type { Reservation } from "./types";

export type GuestStayHistoryFilters = {
  search?: string;
  from?: string;
  to?: string;
};

function isStayHistoryRecord(reservation: Reservation) {
  return (
    reservation.status === "Confirmed Check-In" ||
    reservation.status === "Checked-Out" ||
    !!reservation.confirmed_at ||
    !!reservation.checked_out_at
  );
}

function historyTimestamp(reservation: Reservation) {
  const timestamp =
    reservation.checked_out_at ??
    reservation.confirmed_at ??
    `${reservation.check_in_date}T00:00:00`;
  return Date.parse(timestamp);
}

export function searchGuestStayHistory(
  reservations: Reservation[],
  filters: GuestStayHistoryFilters,
) {
  const query = filters.search?.trim().toLocaleLowerCase() ?? "";

  return reservations
    .filter(isStayHistoryRecord)
    .filter((reservation) => {
      if (filters.from && reservation.check_in_date < filters.from) return false;
      if (filters.to && reservation.check_in_date > filters.to) return false;
      if (!query) return true;

      const searchable = [
        reservation.guest_name,
        reservation.group_name,
        reservation.phone,
        reservation.room_number,
        reservation.preferred_room,
        reservation.confirmed_by,
        reservation.confirmed_role,
        reservation.checked_out_by,
        reservation.checked_out_role,
        ...(reservation.team_members?.map((member) => member.name) ?? []),
      ]
        .filter((value): value is string => typeof value === "string")
        .join(" ")
        .toLocaleLowerCase();

      return searchable.includes(query);
    })
    .sort((left, right) => historyTimestamp(right) - historyTimestamp(left));
}
