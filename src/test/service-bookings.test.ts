import { describe, expect, it } from "vitest";
import { findServiceBookingConflict } from "@/lib/serviceBookings";
import type { ServiceBooking } from "@/lib/types";

const existing: ServiceBooking = {
  id: "booking-1",
  property_code: "LUS001",
  booking_type: "Conference hall",
  event_name: "Annual meeting",
  customer_name: "Guest One",
  phone: "",
  booking_date: "2026-12-10",
  start_time: "09:00",
  end_time: "12:00",
  attendees: 20,
  quoted_price: 1500,
  status: "Reserved",
  notes: "",
  created_at: "2026-11-25T10:00:00.000Z",
  created_by: "Manager",
};

describe("service booking availability", () => {
  it("finds overlapping reservations for the same service and day", () => {
    expect(
      findServiceBookingConflict([existing], {
        booking_type: "Conference hall",
        booking_date: "2026-12-10",
        start_time: "11:30",
        end_time: "13:00",
      }),
    ).toBe(existing);
  });

  it("allows adjacent times and bookings for another service or date", () => {
    expect(
      findServiceBookingConflict([existing], {
        booking_type: "Conference hall",
        booking_date: "2026-12-10",
        start_time: "12:00",
        end_time: "13:00",
      }),
    ).toBeUndefined();
    expect(
      findServiceBookingConflict([existing], {
        booking_type: "Garden",
        booking_date: "2026-12-10",
        start_time: "10:00",
        end_time: "11:00",
      }),
    ).toBeUndefined();
    expect(
      findServiceBookingConflict([existing], {
        booking_type: "Conference hall",
        booking_date: "2026-12-11",
        start_time: "10:00",
        end_time: "11:00",
      }),
    ).toBeUndefined();
  });
});
