import type { ServiceBooking, OtherBookingType } from "./types";

type BookingTimeRange = {
  id?: string;
  booking_type: OtherBookingType;
  booking_date: string;
  start_time: string;
  end_time: string;
};

export function findServiceBookingConflict(
  bookings: ServiceBooking[],
  candidate: BookingTimeRange,
): ServiceBooking | undefined {
  return bookings.find(
    (booking) =>
      booking.id !== candidate.id &&
      booking.status === "Reserved" &&
      booking.booking_type === candidate.booking_type &&
      booking.booking_date === candidate.booking_date &&
      booking.start_time < candidate.end_time &&
      booking.end_time > candidate.start_time,
  );
}
