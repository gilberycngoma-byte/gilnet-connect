import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmCheckIn } from "@/lib/actions";
import { keys, read } from "@/lib/db";
import type { GuestProfile, Reservation } from "@/lib/types";

vi.mock("@/lib/supabaseSync", () => ({ syncInBackground: vi.fn() }));

const reservation = (overrides: Partial<Reservation> = {}): Reservation => ({
  id: "stay-1",
  property_code: "LUS001",
  guest_name: "Guest One",
  phone: "0977000000",
  room_number: null,
  preferred_room: "01",
  check_in_date: "2026-11-24",
  check_out_date: "2026-11-26",
  num_guests: 1,
  status: "Reserved",
  payment_status: "Pending",
  total_amount: 1000,
  confirmed_by: null,
  confirmed_at: null,
  cancellation_reason: null,
  noShowReason: null,
  noShowFee: null,
  noShowAt: null,
  created_at: "2026-11-01T10:00:00.000Z",
  ...overrides,
});

describe("guest memory on reservation check-in", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("remembers a booked guest at check-in and updates the same profile on return", () => {
    confirmCheckIn(reservation(), "01");

    const firstMemory = read<GuestProfile[]>(keys.guestProfiles("LUS001"), []);
    expect(firstMemory).toHaveLength(1);
    expect(firstMemory[0]).toMatchObject({
      full_name: "Guest One",
      phone: "0977000000",
      total_stays: 0,
    });

    confirmCheckIn(
      reservation({
        id: "stay-2",
        guest_name: "GUEST ONE",
        check_in_date: "2026-12-01",
        check_out_date: "2026-12-03",
      }),
      "02",
    );

    const returningMemory = read<GuestProfile[]>(keys.guestProfiles("LUS001"), []);
    expect(returningMemory).toHaveLength(1);
    expect(returningMemory[0]?.last_stay_date).toBe("2026-12-01");
  });
});
