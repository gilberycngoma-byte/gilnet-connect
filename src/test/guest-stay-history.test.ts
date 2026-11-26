import { describe, expect, it } from "vitest";
import { searchGuestStayHistory } from "@/lib/guestStayHistory";
import type { Reservation } from "@/lib/types";

function stay(overrides: Partial<Reservation>): Reservation {
  return {
    id: "stay-1",
    property_code: "TEST",
    guest_name: "Guest One",
    room_number: "04",
    preferred_room: "04",
    check_in_date: "2024-06-10",
    check_out_date: "2024-06-12",
    num_guests: 1,
    status: "Checked-Out",
    payment_status: "Paid",
    total_amount: 250,
    confirmed_by: "Amina",
    confirmed_at: "2024-06-10T08:00:00.000Z",
    checked_out_at: "2024-06-12T09:00:00.000Z",
    checked_out_by: "Joseph",
    cancellation_reason: null,
    noShowReason: null,
    noShowFee: null,
    noShowAt: null,
    created_at: "2024-06-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("guest stay history", () => {
  it("searches past stays by guest, room, phone, and staff and sorts newest first", () => {
    const older = stay({ id: "older", guest_name: "Grace Moyo", check_in_date: "2022-04-03" });
    const newer = stay({
      id: "newer",
      guest_name: "Sam Banda",
      phone: "0977000011",
      room_number: "12",
      check_in_date: "2025-08-02",
      checked_out_at: "2025-08-04T09:00:00.000Z",
    });

    expect(searchGuestStayHistory([older, newer], { search: "0977000011" })).toEqual([newer]);
    expect(searchGuestStayHistory([older, newer], { search: "amina" })).toHaveLength(2);
    expect(searchGuestStayHistory([older, newer], { search: "12" })).toEqual([newer]);
    expect(searchGuestStayHistory([older, newer], {})).toEqual([newer, older]);
  });

  it("filters by check-in date and excludes reservations that never checked in", () => {
    const stayed = stay({ id: "stayed", check_in_date: "2023-02-01" });
    const cancelled = stay({
      id: "cancelled",
      status: "Cancelled",
      confirmed_at: null,
      checked_out_at: null,
    });

    expect(
      searchGuestStayHistory([stayed, cancelled], { from: "2023-01-01", to: "2023-12-31" }),
    ).toEqual([stayed]);
  });

  it("retains a cancelled duplicate in history when it has a recorded check-in", () => {
    const duplicate = stay({
      id: "duplicate",
      status: "Cancelled",
      cancellation_reason: "Duplicate check-in",
    });

    expect(searchGuestStayHistory([duplicate], {})).toEqual([duplicate]);
  });
});
