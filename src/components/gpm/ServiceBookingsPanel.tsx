import { useMemo, useState } from "react";
import { CalendarDays, Check, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { can, useSession } from "@/lib/auth";
import { keys, read, uid, useStored, write } from "@/lib/db";
import { findServiceBookingConflict } from "@/lib/serviceBookings";
import {
  OTHER_BOOKING_TYPES,
  type OtherBookingType,
  type ServiceBooking,
  type ServiceBookingStatus,
} from "@/lib/types";
import { money } from "@/lib/payments";

function today() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function formatBookingDate(date: string) {
  return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function ServiceBookingsPanel() {
  const session = useSession();
  const propertyCode = session?.property_code ?? "";
  const storageKey = keys.serviceBookings(propertyCode);
  const bookings = useStored<ServiceBooking[]>(storageKey, []);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [bookingType, setBookingType] = useState<OtherBookingType>("Conference hall");
  const [eventName, setEventName] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [phone, setPhone] = useState("");
  const [bookingDate, setBookingDate] = useState(today);
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("10:00");
  const [attendees, setAttendees] = useState("1");
  const [quotedPrice, setQuotedPrice] = useState("");
  const [notes, setNotes] = useState("");
  const canManage = can(session?.role, "reservation_add");
  const sortedBookings = useMemo(
    () =>
      [...bookings].sort((left, right) =>
        `${left.booking_date}T${left.start_time}`.localeCompare(
          `${right.booking_date}T${right.start_time}`,
        ),
      ),
    [bookings],
  );

  const saveBooking = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const price = Number(quotedPrice);
    const guestCount = Number(attendees);
    if (!eventName.trim() || !customerName.trim()) {
      toast.error("Enter the event name and customer name.");
      return;
    }
    if (endTime <= startTime) {
      toast.error("The booking end time must be after its start time.");
      return;
    }
    if (!Number.isFinite(price) || price < 0 || !Number.isInteger(guestCount) || guestCount < 1) {
      toast.error("Enter a valid quoted price and attendee count.");
      return;
    }

    const currentBookings = read<ServiceBooking[]>(storageKey, []);
    const candidate = {
      booking_type: bookingType,
      booking_date: bookingDate,
      start_time: startTime,
      end_time: endTime,
    };
    const conflict = findServiceBookingConflict(currentBookings, candidate);
    if (conflict) {
      toast.error(
        `${bookingType} is already booked from ${conflict.start_time} to ${conflict.end_time} on this date.`,
      );
      return;
    }

    const booking: ServiceBooking = {
      id: uid(),
      property_code: propertyCode,
      ...candidate,
      event_name: eventName.trim(),
      customer_name: customerName.trim(),
      phone: phone.trim(),
      attendees: guestCount,
      quoted_price: price,
      status: "Reserved",
      notes: notes.trim(),
      created_at: new Date().toISOString(),
      created_by: session?.user_name ?? "Staff",
    };
    write(storageKey, [booking, ...currentBookings]);
    toast.success(`${bookingType} booking saved.`);
    setDialogOpen(false);
    setEventName("");
    setCustomerName("");
    setPhone("");
    setBookingDate(today());
    setStartTime("09:00");
    setEndTime("10:00");
    setAttendees("1");
    setQuotedPrice("");
    setNotes("");
  };

  const updateStatus = (booking: ServiceBooking, status: ServiceBookingStatus) => {
    write(
      storageKey,
      bookings.map((item) => (item.id === booking.id ? { ...item, status } : item)),
    );
    toast.success(`Booking marked ${status.toLowerCase()}.`);
  };

  return (
    <section
      id="other-bookings"
      className="mb-6 rounded-2xl border bg-card p-5 shadow-sm"
      aria-labelledby="other-bookings-title"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-primary">
            Events & services
          </p>
          <h2 id="other-bookings-title" className="mt-1 text-xl font-bold">
            Conference hall & other bookings
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Reserve the conference hall, garden, catering, or meeting room. Enter a custom quote in
            ZMW for each booking.
          </p>
        </div>
        {canManage && (
          <Button onClick={() => setDialogOpen(true)}>
            <Plus className="h-4 w-4" /> Add booking
          </Button>
        )}
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[850px] text-left text-sm">
          <thead className="border-b bg-muted/50 text-xs uppercase text-muted-foreground">
            <tr>
              {[
                "Date & time",
                "Service",
                "Event / customer",
                "Guests",
                "Quoted price",
                "Status",
                "Actions",
              ].map((heading) => (
                <th key={heading} className="whitespace-nowrap px-3 py-2 font-semibold">
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedBookings.map((booking) => (
              <tr key={booking.id} className="border-b last:border-0">
                <td className="whitespace-nowrap px-3 py-2">
                  {formatBookingDate(booking.booking_date)} · {booking.start_time}–
                  {booking.end_time}
                </td>
                <td className="px-3 py-2">{booking.booking_type}</td>
                <td className="px-3 py-2">
                  <span className="font-medium">{booking.event_name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {booking.customer_name}
                    {booking.phone ? ` · ${booking.phone}` : ""}
                  </span>
                </td>
                <td className="px-3 py-2">{booking.attendees}</td>
                <td className="whitespace-nowrap px-3 py-2 font-semibold">
                  {money(booking.quoted_price)}
                </td>
                <td className="px-3 py-2">{booking.status}</td>
                <td className="px-3 py-2">
                  {canManage && booking.status === "Reserved" && (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`Mark ${booking.event_name} completed`}
                        onClick={() => updateStatus(booking, "Completed")}
                      >
                        <Check className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`Cancel ${booking.event_name}`}
                        onClick={() => updateStatus(booking, "Cancelled")}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
            {sortedBookings.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">
                  No conference hall or other bookings recorded yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto rounded-3xl">
          <DialogHeader>
            <DialogTitle>Add conference hall or other booking</DialogTitle>
          </DialogHeader>
          <form className="space-y-4" onSubmit={saveBooking}>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="service-booking-type">Service or venue</Label>
                <select
                  id="service-booking-type"
                  className="mt-1 w-full rounded-md border bg-card px-3 py-2 text-sm"
                  value={bookingType}
                  onChange={(event) => {
                    const selected = OTHER_BOOKING_TYPES.find(
                      (type) => type === event.target.value,
                    );
                    if (selected) setBookingType(selected);
                  }}
                >
                  {OTHER_BOOKING_TYPES.map((type) => (
                    <option key={type}>{type}</option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="service-event-name">Event / booking name</Label>
                <Input
                  id="service-event-name"
                  required
                  maxLength={120}
                  value={eventName}
                  onChange={(event) => setEventName(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="service-customer-name">Customer name</Label>
                <Input
                  id="service-customer-name"
                  required
                  maxLength={120}
                  value={customerName}
                  onChange={(event) => setCustomerName(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="service-customer-phone">Phone number</Label>
                <Input
                  id="service-customer-phone"
                  type="tel"
                  maxLength={40}
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="service-booking-date">Booking date</Label>
                <Input
                  id="service-booking-date"
                  type="date"
                  min={today()}
                  required
                  value={bookingDate}
                  onChange={(event) => setBookingDate(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="service-attendees">Number of guests</Label>
                <Input
                  id="service-attendees"
                  type="number"
                  min={1}
                  max={99999}
                  required
                  value={attendees}
                  onChange={(event) => setAttendees(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="service-start-time">Start time</Label>
                <Input
                  id="service-start-time"
                  type="time"
                  required
                  value={startTime}
                  onChange={(event) => setStartTime(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="service-end-time">End time</Label>
                <Input
                  id="service-end-time"
                  type="time"
                  required
                  value={endTime}
                  onChange={(event) => setEndTime(event.target.value)}
                />
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="service-quoted-price">Custom quote (ZMW)</Label>
                <Input
                  id="service-quoted-price"
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  value={quotedPrice}
                  onChange={(event) => setQuotedPrice(event.target.value)}
                />
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="service-booking-notes">Notes</Label>
                <Input
                  id="service-booking-notes"
                  maxLength={500}
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                />
              </div>
            </div>
            <p className="flex items-start gap-2 text-xs text-muted-foreground">
              <CalendarDays className="mt-0.5 h-4 w-4 shrink-0" />A service or venue cannot be
              booked for overlapping times on the same date.
            </p>
            <Button className="w-full" type="submit">
              Save booking
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
