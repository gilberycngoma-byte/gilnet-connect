import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  PackagePlus,
  Plus,
  Search,
  ShieldAlert,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/gpm/AppShell";
import { AccommodationRefundDialog } from "@/components/gpm/AccommodationRefundDialog";
import { MenuInventoryDialog } from "@/components/gpm/MenuInventoryDialog";
import { SaleAmountCorrectionDialog } from "@/components/gpm/SaleAmountCorrectionDialog";
import { ExpandableText } from "@/components/ui/expandable-text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { can, canEditNightAudit, canManageStock, useSession } from "@/lib/auth";
import { keys, uid, useStored, write } from "@/lib/db";
import { manageStaff } from "@/lib/staff.functions";
import {
  checkoutClearanceSummary,
  emptyTenderTotals,
  expectedTenderTotals,
  nightAuditStaysForDate,
  parseTenderTotals,
  tenderVariance,
  TENDER_CHANNELS,
  unclosedNightAuditDates,
  type TenderChannel,
} from "@/lib/financialClose";
import {
  money,
  nightsBetween,
  PAYMENT_METHODS,
  reservationPaid,
  reservationTotal,
} from "@/lib/payments";
import {
  BOOKING_SOURCES,
  type BookingSource,
  type GateLog,
  type GuestProfile,
  type MaintenanceRequest,
  type NightAuditReport,
  type PaymentRecord,
  type Reservation,
  type Room,
  type User,
} from "@/lib/types";
import {
  cancelNightAuditSale,
  refundNightAuditSale,
  roomFolio,
  saleRevenue,
  settleOrder,
  type MenuItem,
  type Sale,
} from "@/lib/restaurant";
import {
  addReservation,
  moveReservation,
  recordCompanyPayment,
  recordPayment,
  reservationMoveCheckoutDate,
  reservationOverlaps,
  confirmNightAuditPayment,
  voidNightAuditPayment,
} from "@/lib/actions";
import { usePropertyActivity } from "@/lib/activity";
import { propertyLocalDate, propertySaleDate } from "@/lib/stockCheck";
import { businessDate, isAfterBusinessDayStart, previousCalendarDate } from "@/lib/financialLedger";
import { archiveWeekDays, archiveWeekStart } from "@/lib/records-archive";
import {
  closeRestaurantSalesAudit,
  expectedRestaurantSalesTenderTotals,
  listRestaurantSalesAudits,
  updateRestaurantSalesAudit,
  type RestaurantSalesAuditReport,
} from "@/lib/restaurant-sales-audit";
import { groupActivityByWeek } from "@/lib/activity-groups";
import { supabase } from "@/integrations/supabase/client";
import { normalizeRoomNumber } from "@/lib/room-occupancy";

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function dateTimeLocalValue(value = new Date()) {
  const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function CalendarModule() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const rooms = useStored<Room[]>(keys.rooms(code), []);
  const reservations = useStored<Reservation[]>(keys.reservations(code), []);
  const [rangeStart, setRangeStart] = useState(todayIso());
  const [booking, setBooking] = useState<{ room: string; date: string } | null>(null);
  const [guestName, setGuestName] = useState("");
  const [checkIn, setCheckIn] = useState(todayIso());
  const [checkOut, setCheckOut] = useState(
    new Date(Date.now() + 86400000).toISOString().slice(0, 10),
  );
  const [guests, setGuests] = useState("1");
  const [amount, setAmount] = useState("0");
  const [bookingSource, setBookingSource] = useState<BookingSource>("Phone");
  const [draggedReservation, setDraggedReservation] = useState<Reservation | null>(null);
  const days = useMemo(
    () =>
      Array.from({ length: 30 }, (_, index) => {
        const date = new Date(`${rangeStart}T12:00:00`);
        date.setDate(date.getDate() + index);
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      }),
    [rangeStart],
  );
  const bookingsFor = (room: string, date: string) =>
    reservations.filter(
      (reservation) =>
        (reservation.status === "Reserved" || reservation.status === "Confirmed Check-In") &&
        (reservation.room_number ?? reservation.preferred_room) === room &&
        reservation.check_in_date <= date &&
        (reservation.check_out_date > date ||
          (reservation.rate_plan === "Day Rest" && reservation.check_in_date === date)),
    );
  const booked = (room: string, date: string) => bookingsFor(room, date)[0];
  const occupiedToday = days.filter((day) => rooms.some((room) => booked(room.number, day))).length;
  const occupancyByDay = (day: string) => {
    if (!rooms.length) return 0;
    return Math.round(
      (rooms.filter((room) => booked(room.number, day)).length / rooms.length) * 100,
    );
  };

  const moveRange = (daysToMove: number) => {
    const date = new Date(`${rangeStart}T12:00:00`);
    date.setDate(date.getDate() + daysToMove);
    setRangeStart(
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`,
    );
  };

  const openBooking = (room: string, date: string) => {
    const nextDate = new Date(`${date}T12:00:00`);
    nextDate.setDate(nextDate.getDate() + 1);
    const nextIso = `${nextDate.getFullYear()}-${String(nextDate.getMonth() + 1).padStart(2, "0")}-${String(nextDate.getDate()).padStart(2, "0")}`;
    if (reservationOverlaps(room, date, nextIso)) {
      return;
    }
    setBooking({ room, date });
    setCheckIn(date);
    setCheckOut(nextIso);
  };

  const saveBooking = () => {
    if (!booking) return;
    try {
      addReservation({
        guest_name: guestName.trim(),
        check_in_date: checkIn,
        check_out_date: checkOut,
        num_guests: Math.max(1, Number(guests) || 1),
        total_amount: Math.max(0, Number(amount) || 0),
        preferred_room: booking.room,
        payment_plan: "Pay Later",
        amount_paid: 0,
        booking_source: bookingSource,
      });
      toast.success(`Booking saved for Room ${booking.room}`);
      setBooking(null);
      setGuestName("");
      setGuests("1");
      setAmount("0");
      setBookingSource("Phone");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save booking.");
    }
  };

  return (
    <AppShell title="Reservation Calendar" allow="frontdesk" hidePageHeading>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">30-day view</p>
          <h1 className="mt-2 text-3xl font-semibold">Reservation Calendar</h1>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={() => moveRange(-30)}>
            Previous 30 days
          </Button>
          <Button variant="outline" onClick={() => setRangeStart(todayIso())}>
            Today
          </Button>
          <Button variant="outline" onClick={() => moveRange(30)}>
            Next 30 days
          </Button>
        </div>
      </div>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border bg-card p-3">
          <p className="text-xs text-muted-foreground">Rooms</p>
          <p className="mt-1 text-2xl font-bold">{rooms.length}</p>
        </div>
        <div className="rounded-xl border bg-card p-3">
          <p className="text-xs text-muted-foreground">Booked dates</p>
          <p className="mt-1 text-2xl font-bold">{occupiedToday}</p>
        </div>
        <div className="rounded-xl border bg-card p-3 sm:col-span-2">
          <p className="text-xs text-muted-foreground">Today&apos;s occupancy</p>
          <p className="mt-1 text-2xl font-bold">{occupancyByDay(todayIso())}%</p>
        </div>
      </div>
      <p className="mb-3 text-sm text-muted-foreground">
        Drag a Reserved booking to another room/date to move it, or use Move Booking and Swap Room
        in the Reservations list for precise changes. Conflicts and past-date changes are blocked.
      </p>
      <div className="overflow-auto rounded-2xl border bg-card">
        <table className="min-w-[1180px] border-collapse text-xs">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 bg-card p-3 text-left">Room</th>
              {days.map((day) => (
                <th key={day} className="border-l p-2 text-center font-medium">
                  {new Date(`${day}T12:00:00`).toLocaleDateString(undefined, {
                    day: "numeric",
                    month: "short",
                  })}
                  <span className="mt-1 block text-[10px] text-muted-foreground">
                    {occupancyByDay(day)}% occupied
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rooms.map((room) => (
              <tr key={room.number} className="border-t">
                <th className="sticky left-0 z-10 bg-card p-3 text-left">Room {room.number}</th>
                {days.map((day) => {
                  const dayBookings = bookingsFor(room.number, day);
                  const reservation = dayBookings[0];
                  const hasConflict = dayBookings.length > 1;
                  return (
                    <td
                      key={day}
                      draggable={!!reservation && reservation.status === "Reserved"}
                      onDragStart={(event) => {
                        if (!reservation || reservation.status !== "Reserved") return;
                        setDraggedReservation(reservation);
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("text/plain", reservation.id);
                      }}
                      onDragEnd={() => setDraggedReservation(null)}
                      onDragOver={(event) => {
                        if (draggedReservation) event.preventDefault();
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        const reservation =
                          draggedReservation ??
                          reservations.find(
                            (item) => item.id === event.dataTransfer.getData("text/plain"),
                          );
                        setDraggedReservation(null);
                        if (!reservation) return;
                        try {
                          const movedCheckoutDate = reservationMoveCheckoutDate(reservation, day);
                          const conflict = reservationOverlaps(
                            room.number,
                            day,
                            movedCheckoutDate,
                            reservation.id,
                          );
                          if (
                            conflict &&
                            !window.confirm(
                              `Room ${room.number} is also booked for ${conflict.guest_name} from ${conflict.check_in_date} to ${conflict.check_out_date}. Move this booking anyway? Front Desk must review and reassign one stay.`,
                            )
                          )
                            return;
                          moveReservation(reservation, room.number, day, !!conflict);
                          toast.success(
                            conflict
                              ? "Booking moved with a room conflict. Front Desk must review the overlapping stay."
                              : `${reservation.guest_name} moved to Room ${room.number}.`,
                          );
                        } catch (error) {
                          toast.error(
                            error instanceof Error ? error.message : "Could not move reservation.",
                          );
                        }
                      }}
                      onClick={() => {
                        if (!reservation && !draggedReservation) openBooking(room.number, day);
                      }}
                      className={`h-12 min-w-10 cursor-pointer border-l p-1 text-center ${
                        reservation
                          ? reservation.status === "Confirmed Check-In"
                            ? "bg-emerald-100 text-emerald-900"
                            : "bg-sky-100 text-sky-900"
                          : room.status === "Out of Order"
                            ? "bg-red-100 text-red-900"
                            : room.status === "Dirty"
                              ? "bg-amber-100 text-amber-900"
                              : room.status === "Cleaning"
                                ? "bg-orange-100 text-orange-900"
                                : room.status === "Ready for Inspection"
                                  ? "bg-violet-100 text-violet-900"
                                  : room.status === "Inspected" || room.status === "Available"
                                    ? "bg-background hover:bg-brand-soft"
                                    : "bg-violet-100 text-violet-900"
                      } ${hasConflict ? "outline outline-2 outline-amber-500" : ""}`}
                      title={
                        reservation
                          ? `${reservation.guest_name} · ${reservation.status} · ${reservation.booking_source ?? "Not specified"}${hasConflict ? ` · CONFLICT: ${dayBookings.map((item) => item.guest_name).join(", ")}` : ""}`
                          : `Room ${room.number} · ${room.status} · Click to book`
                      }
                    >
                      {reservation ? (
                        <span className="inline-flex items-center gap-1">
                          {day === reservation.check_in_date
                            ? reservation.guest_name.slice(0, 8)
                            : ""}
                          {hasConflict && (
                            <span className="inline-flex items-center text-amber-800">
                              <AlertTriangle className="h-3 w-3" />
                              {dayBookings.length}
                            </span>
                          )}
                        </span>
                      ) : day === todayIso() && room.status !== "Available" ? (
                        room.status
                      ) : (
                        ""
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Dialog
        open={!!booking}
        onOpenChange={(open) => {
          if (!open) setBooking(null);
        }}
      >
        <DialogContent className="rounded-3xl">
          <DialogHeader>
            <DialogTitle>Book Room {booking?.room}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label htmlFor="calendar-guest">Guest name</Label>
              <Input
                id="calendar-guest"
                className="mt-1"
                value={guestName}
                onChange={(event) => setGuestName(event.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="calendar-checkin">Check-in</Label>
                <Input
                  id="calendar-checkin"
                  type="date"
                  className="mt-1"
                  value={checkIn}
                  onChange={(event) => setCheckIn(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="calendar-checkout">Check-out</Label>
                <Input
                  id="calendar-checkout"
                  type="date"
                  className="mt-1"
                  min={checkIn}
                  value={checkOut}
                  onChange={(event) => setCheckOut(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="calendar-guests">Guests</Label>
                <Input
                  id="calendar-guests"
                  type="number"
                  min={1}
                  className="mt-1"
                  value={guests}
                  onChange={(event) => setGuests(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="calendar-total">Total (K)</Label>
                <Input
                  id="calendar-total"
                  type="number"
                  min={0}
                  className="mt-1"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                />
              </div>
              <div className="col-span-2">
                <Label htmlFor="calendar-booking-source">Booking source</Label>
                <Select
                  value={bookingSource}
                  onValueChange={(value) => {
                    const source = BOOKING_SOURCES.find((item) => item === value);
                    if (source) setBookingSource(source);
                  }}
                >
                  <SelectTrigger id="calendar-booking-source" className="mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {BOOKING_SOURCES.map((source) => (
                      <SelectItem key={source} value={source}>
                        {source}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {booking && reservationOverlaps(booking.room, checkIn, checkOut) && (
              <p
                role="alert"
                className="rounded-lg bg-red-50 p-3 text-sm font-semibold text-red-700"
              >
                Room {booking.room} already booked for these dates.
              </p>
            )}
            <Button
              className="w-full rounded-full"
              disabled={
                !guestName.trim() ||
                checkOut <= checkIn ||
                !!reservationOverlaps(booking?.room ?? "", checkIn, checkOut)
              }
              onClick={saveBooking}
            >
              Save reservation
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}

export function GuestMemoryModule() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const guests = useStored<GuestProfile[]>(keys.guestProfiles(code), []);
  const reservations = useStored<Reservation[]>(keys.reservations(code), []);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [signedDocumentUrl, setSignedDocumentUrl] = useState<string | null>(null);
  const shown = guests.filter((guest) =>
    `${guest.full_name} ${guest.phone} ${guest.id_number ?? ""}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const selected = shown.find((guest) => guest.id === selectedId) ?? shown[0];
  const stays = selected
    ? reservations.filter(
        (reservation) => reservation.guest_name.toLowerCase() === selected.full_name.toLowerCase(),
      )
    : [];

  useEffect(() => {
    let active = true;
    setSignedDocumentUrl(null);
    if (!selected?.document_path)
      return () => {
        active = false;
      };
    void supabase.storage
      .from("gilnet-guest-documents")
      .createSignedUrl(selected.document_path, 60)
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          console.error("Could not create a signed guest-document link.", error);
          toast.error("Guest document could not be opened.");
          return;
        }
        setSignedDocumentUrl(data.signedUrl);
      })
      .catch((error: unknown) => {
        if (!active) return;
        console.error("Could not create a signed guest-document link.", error);
        toast.error("Guest document could not be opened.");
      });
    return () => {
      active = false;
    };
  }, [selected?.document_path, selected?.id]);

  const addNote = () => {
    if (!selected || !note.trim()) return;
    write(
      keys.guestProfiles(code),
      guests.map((guest) =>
        guest.id === selected.id ? { ...guest, notes: [...guest.notes, note.trim()] } : guest,
      ),
    );
    setNote("");
    toast.success("Guest note saved");
  };

  const updateGuest = (patch: Partial<GuestProfile>) => {
    if (!selected) return;
    write(
      keys.guestProfiles(code),
      guests.map((guest) => (guest.id === selected.id ? { ...guest, ...patch } : guest)),
    );
  };

  const uploadGuestDocument = async () => {
    if (!selected || !documentFile) return;
    const acceptedTypes = new Map([
      ["application/pdf", "pdf"],
      ["image/jpeg", "jpg"],
      ["image/png", "png"],
      ["image/webp", "webp"],
    ]);
    const extension = acceptedTypes.get(documentFile.type);
    if (!extension) {
      toast.error("Upload an NRC or passport as PDF, JPG, PNG or WebP.");
      return;
    }
    if (documentFile.size > 10 * 1024 * 1024) {
      toast.error("Guest documents must be 10 MB or smaller.");
      return;
    }
    const path = `${code}/${selected.id}/${uid()}.${extension}`;
    const uploadResult = await supabase.storage
      .from("gilnet-guest-documents")
      .upload(path, documentFile, { contentType: documentFile.type, upsert: false })
      .catch((error: unknown) => {
        console.error("Could not upload the guest document.", error);
        toast.error(
          error instanceof Error ? error.message : "Could not upload the guest document.",
        );
        return null;
      });
    if (!uploadResult) return;
    const { data, error } = uploadResult;
    if (error) {
      console.error("Could not upload the guest document.", error);
      toast.error(error.message);
      return;
    }
    updateGuest({ document_path: data.path, document_url: null });
    setDocumentFile(null);
    toast.success("Guest document stored privately.");
  };

  return (
    <AppShell title="Guest Memory" allow="frontdesk" hidePageHeading>
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-primary">
          Permanent guest records
        </p>
        <Accordion type="single" collapsible defaultValue="guest-memory-records">
          <AccordionItem value="guest-memory-records" className="border-0">
            <AccordionTrigger className="text-left hover:no-underline">
              <h1 className="mt-2 text-3xl font-semibold">Guest Memory</h1>
            </AccordionTrigger>
            <AccordionContent>
              <div className="grid gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
                <section className="rounded-2xl border bg-card p-4">
                  <div className="relative">
                    <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      className="pl-9"
                      placeholder="Search name or phone"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                    />
                  </div>
                  <div className="mt-4 space-y-2">
                    {shown.map((guest) => (
                      <button
                        key={guest.id}
                        type="button"
                        onClick={() => setSelectedId(guest.id)}
                        className={`w-full rounded-xl border p-3 text-left ${
                          selected?.id === guest.id
                            ? "border-primary bg-brand-soft"
                            : "bg-background"
                        }`}
                      >
                        <span className="flex items-center gap-2 font-semibold">
                          {guest.full_name}
                          {guest.vip && (
                            <span className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
                              VIP
                            </span>
                          )}
                          {guest.blacklist && (
                            <span className="rounded bg-red-100 px-2 py-0.5 text-xs text-red-800">
                              Blacklisted
                            </span>
                          )}
                        </span>
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {guest.phone} · {guest.total_stays} stays · {money(guest.total_spent)}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
                {selected ? (
                  <section className="rounded-2xl border bg-card p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h2 className="text-2xl font-bold">{selected.full_name}</h2>
                        <p className="text-sm text-muted-foreground">
                          {selected.phone} · {selected.address ?? "Address not recorded"}
                        </p>
                      </div>
                      {selected.blacklist && (
                        <span className="flex items-center gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">
                          <AlertTriangle className="h-4 w-4" /> Manager approval required
                        </span>
                      )}
                    </div>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant={selected.vip ? "default" : "outline"}
                        onClick={() => updateGuest({ vip: !selected.vip })}
                      >
                        {selected.vip ? "VIP Guest" : "Mark as VIP"}
                      </Button>
                      <Button
                        size="sm"
                        variant={selected.blacklist ? "destructive" : "outline"}
                        onClick={() => updateGuest({ blacklist: !selected.blacklist })}
                      >
                        {selected.blacklist ? "Remove Blacklist" : "Blacklist Guest"}
                      </Button>
                    </div>
                    <div className="mt-5 grid gap-3 sm:grid-cols-3">
                      <div className="rounded-xl bg-brand-soft p-4">
                        <p className="text-xs text-muted-foreground">Total stays</p>
                        <p className="text-2xl font-bold">{selected.total_stays}</p>
                      </div>
                      <div className="rounded-xl bg-brand-soft p-4">
                        <p className="text-xs text-muted-foreground">Total spent</p>
                        <p className="text-2xl font-bold">{money(selected.total_spent)}</p>
                      </div>
                      <div className="rounded-xl bg-brand-soft p-4">
                        <p className="text-xs text-muted-foreground">Preferences</p>
                        <p className="mt-1 text-sm">{selected.preferences.join(", ") || "None"}</p>
                      </div>
                    </div>
                    <Accordion
                      type="multiple"
                      defaultValue={["guest-stays", "guest-documents", "guest-notes"]}
                      className="mt-6 space-y-3"
                    >
                      <AccordionItem value="guest-stays" className="rounded-xl border px-4">
                        <AccordionTrigger className="text-left">
                          Stay history · {stays.length}
                        </AccordionTrigger>
                        <AccordionContent>
                          {!stays.length ? (
                            <p className="text-sm text-muted-foreground">
                              No stays recorded in this workspace.
                            </p>
                          ) : (
                            stays.map((stay) => (
                              <div
                                key={stay.id}
                                className="mt-2 flex justify-between rounded-xl border p-3 text-sm"
                              >
                                <span>
                                  Room {stay.room_number ?? stay.preferred_room ?? "—"} ·{" "}
                                  {stay.check_in_date} → {stay.check_out_date}
                                </span>
                                <span className="font-semibold">{stay.status}</span>
                              </div>
                            ))
                          )}
                        </AccordionContent>
                      </AccordionItem>
                      <AccordionItem value="guest-documents" className="rounded-xl border px-4">
                        <AccordionTrigger className="text-left">Guest documents</AccordionTrigger>
                        <AccordionContent>
                          {signedDocumentUrl ? (
                            <a
                              className="block text-sm font-semibold text-primary underline"
                              href={signedDocumentUrl}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Open NRC / Passport document
                            </a>
                          ) : selected.document_path ? (
                            <p className="text-sm text-muted-foreground">
                              Creating a private document link…
                            </p>
                          ) : selected.document_url ? (
                            <p className="text-sm text-amber-700">
                              A legacy external link is recorded. Re-upload it to store the document
                              privately.
                            </p>
                          ) : (
                            <p className="text-sm text-muted-foreground">
                              No NRC or passport document recorded.
                            </p>
                          )}
                          <p className="mt-2 text-xs text-muted-foreground">
                            Private PDF, JPG, PNG or WebP · 10 MB max. Access links expire after 60
                            seconds.
                          </p>
                          <div className="mt-3 flex flex-wrap gap-2">
                            <Input
                              aria-label="Choose NRC or passport document"
                              type="file"
                              accept="application/pdf,image/jpeg,image/png,image/webp"
                              onChange={(event) => setDocumentFile(event.target.files?.[0] ?? null)}
                            />
                            <Button
                              variant="outline"
                              disabled={!documentFile}
                              onClick={() => void uploadGuestDocument()}
                            >
                              Upload privately
                            </Button>
                          </div>
                        </AccordionContent>
                      </AccordionItem>
                      <AccordionItem value="guest-notes" className="rounded-xl border px-4">
                        <AccordionTrigger className="text-left">
                          Permanent notes · {selected.notes.length}
                        </AccordionTrigger>
                        <AccordionContent>
                          <ul className="space-y-2">
                            {selected.notes.map((item, index) => (
                              <li key={index} className="rounded-lg bg-muted/50 p-3 text-sm">
                                <ExpandableText text={item} />
                              </li>
                            ))}
                          </ul>
                          <div className="mt-3 flex gap-2">
                            <Textarea
                              aria-label="Guest note"
                              placeholder="Add a guest note"
                              value={note}
                              onChange={(event) => setNote(event.target.value)}
                            />
                            <Button onClick={addNote}>Add note</Button>
                          </div>
                        </AccordionContent>
                      </AccordionItem>
                    </Accordion>
                  </section>
                ) : (
                  <section className="grid min-h-64 place-items-center rounded-2xl border text-muted-foreground">
                    No guest selected
                  </section>
                )}
              </div>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </div>
    </AppShell>
  );
}

export function MaintenanceModule() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const maintenance = useStored<MaintenanceRequest[]>(keys.maintenanceRequests(code), []);
  const rooms = useStored<Room[]>(keys.rooms(code), []);
  const schedules = useStored<
    Array<{
      id: string;
      room_number: string;
      area: MaintenanceRequest["area"];
      due_date: string;
      task: string;
    }>
  >(keys.preventiveMaintenance(code), []);
  const [room, setRoom] = useState("");
  const [area, setArea] = useState<MaintenanceRequest["area"]>("AC");
  const [issue, setIssue] = useState("");
  const [priority, setPriority] = useState<MaintenanceRequest["priority"]>("Medium");
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [scheduleRoom, setScheduleRoom] = useState("");
  const [scheduleArea, setScheduleArea] = useState<MaintenanceRequest["area"]>("AC");
  const [scheduleDue, setScheduleDue] = useState(todayIso());
  const [scheduleTask, setScheduleTask] = useState("");

  const report = () => {
    if (!room.trim() || !issue.trim()) return;
    const request: MaintenanceRequest = {
      id: uid(),
      property_code: code,
      room_number: room.trim(),
      area,
      issue: issue.trim(),
      reported_by: session?.user_name ?? "Staff",
      priority,
      status: "Reported",
      created_at: new Date().toISOString(),
    };
    write(keys.maintenanceRequests(code), [request, ...maintenance]);
    const affectedRoom = rooms.find((item) => item.number === room.trim());
    let roomBlocked = false;
    if (priority === "Urgent") {
      if (affectedRoom?.status === "Occupied") {
        toast.error(
          "Issue reported. Front Desk must check out the guest before blocking this room.",
        );
      } else if (affectedRoom && affectedRoom.status !== "Out of Order") {
        write(
          keys.rooms(code),
          rooms.map((item) =>
            item.number === room.trim() ? { ...item, status: "Out of Order" } : item,
          ),
        );
        roomBlocked = true;
      }
    }
    setRoom("");
    setIssue("");
    if (priority !== "Urgent" || affectedRoom?.status !== "Occupied") {
      toast.success(
        roomBlocked ? "Urgent issue reported · Room blocked" : "Maintenance request reported",
      );
    }
  };

  const updateStatus = (id: string, status: MaintenanceRequest["status"]) => {
    const request = maintenance.find((item) => item.id === id);
    const cost = request ? Number(costs[id] ?? request.cost ?? 0) : 0;
    write(
      keys.maintenanceRequests(code),
      maintenance.map((item) =>
        item.id === id
          ? {
              ...item,
              status,
              cost,
              cost_approved: status === "Fixed" ? item.cost_approved : false,
              fixed_date: status === "Fixed" ? todayIso() : item.fixed_date,
            }
          : item,
      ),
    );
    if (status === "Fixed" && request) {
      write(
        keys.rooms(code),
        rooms.map((item) =>
          item.number === request.room_number && item.status === "Out of Order"
            ? { ...item, status: "Dirty" }
            : item,
        ),
      );
    }
  };

  const approveCost = (id: string) => {
    if (!["Admin", "Manager", "Supervisor"].includes(session?.role ?? "")) return;
    write(
      keys.maintenanceRequests(code),
      maintenance.map((item) => (item.id === id ? { ...item, cost_approved: true } : item)),
    );
    toast.success("Maintenance cost approved");
  };

  const addSchedule = () => {
    if (!scheduleRoom.trim() || !scheduleTask.trim()) return;
    write(keys.preventiveMaintenance(code), [
      {
        id: uid(),
        property_code: code,
        room_number: scheduleRoom.trim(),
        area: scheduleArea,
        due_date: scheduleDue,
        task: scheduleTask.trim(),
      },
      ...schedules,
    ]);
    setScheduleRoom("");
    setScheduleTask("");
    toast.success("Preventive maintenance scheduled");
  };

  return (
    <AppShell title="Maintenance" allow="rooms" hidePageHeading>
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-primary">
          Room faults and preventive work
        </p>
        <h1 className="mt-2 text-3xl font-semibold">Maintenance Board</h1>
      </div>
      <section className="grid gap-3 rounded-2xl border bg-card p-5 md:grid-cols-[120px_160px_minmax(200px,1fr)_150px_auto]">
        <div>
          <Label htmlFor="maint-room">Room</Label>
          <Input
            id="maint-room"
            className="mt-1"
            value={room}
            onChange={(event) => setRoom(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="maint-area">Area</Label>
          <select
            id="maint-area"
            className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
            value={area}
            onChange={(event) => setArea(event.target.value as MaintenanceRequest["area"])}
          >
            {["Room", "Bathroom", "TV", "AC", "Plumbing", "Electrical", "WiFi"].map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="maint-issue">Issue</Label>
          <Input
            id="maint-issue"
            className="mt-1"
            value={issue}
            onChange={(event) => setIssue(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="maint-priority">Priority</Label>
          <select
            id="maint-priority"
            className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
            value={priority}
            onChange={(event) => setPriority(event.target.value as MaintenanceRequest["priority"])}
          >
            {["Low", "Medium", "High", "Urgent"].map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </div>
        <div className="flex items-end">
          <Button className="w-full" onClick={report}>
            <Plus className="h-4 w-4" /> Report
          </Button>
        </div>
      </section>
      <section className="mt-5 rounded-2xl border bg-card p-5">
        <h2 className="font-bold">Preventive maintenance schedule</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-[120px_150px_150px_minmax(180px,1fr)_auto]">
          <div>
            <Label htmlFor="schedule-room">Room</Label>
            <Input
              id="schedule-room"
              className="mt-1"
              value={scheduleRoom}
              onChange={(event) => setScheduleRoom(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="schedule-area">Area</Label>
            <select
              id="schedule-area"
              className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
              value={scheduleArea}
              onChange={(event) =>
                setScheduleArea(event.target.value as MaintenanceRequest["area"])
              }
            >
              {["Room", "Bathroom", "TV", "AC", "Plumbing", "Electrical", "WiFi"].map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="schedule-due">Due date</Label>
            <Input
              id="schedule-due"
              type="date"
              className="mt-1"
              value={scheduleDue}
              onChange={(event) => setScheduleDue(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="schedule-task">Task</Label>
            <Input
              id="schedule-task"
              className="mt-1"
              placeholder="e.g. AC Service"
              value={scheduleTask}
              onChange={(event) => setScheduleTask(event.target.value)}
            />
          </div>
          <div className="flex items-end">
            <Button onClick={addSchedule}>Schedule</Button>
          </div>
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {schedules.map((schedule) => (
            <article
              key={schedule.id}
              className={`rounded-xl border p-3 text-sm ${schedule.due_date <= todayIso() ? "border-red-300 bg-red-50" : "bg-brand-soft"}`}
            >
              <p className="font-semibold">
                Room {schedule.room_number} · {schedule.area}
              </p>
              <p className="mt-1">{schedule.task}</p>
              <p
                className={`mt-2 text-xs ${schedule.due_date <= todayIso() ? "font-semibold text-red-700" : "text-muted-foreground"}`}
              >
                Due {schedule.due_date}
                {schedule.due_date <= todayIso() ? " · Overdue" : ""}
              </p>
            </article>
          ))}
          {!schedules.length && (
            <p className="text-sm text-muted-foreground">No preventive maintenance scheduled.</p>
          )}
        </div>
      </section>
      <div className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {!maintenance.length && (
          <p className="col-span-full rounded-2xl border p-10 text-center text-muted-foreground">
            No maintenance requests.
          </p>
        )}
        {maintenance.map((item) => (
          <article key={item.id} className="rounded-2xl border bg-card p-5 shadow-sm">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs text-muted-foreground">
                  Room {item.room_number} · {item.area}
                </p>
                <h2 className="mt-1 font-semibold">{item.issue}</h2>
              </div>
              <ShieldAlert
                className={item.priority === "Urgent" ? "text-red-600" : "text-amber-600"}
              />
            </div>
            <p className="mt-3 text-sm">
              Status: <span className="font-semibold">{item.status}</span>
            </p>
            {item.status === "Fixed" && (
              <p className="mt-2 text-xs">
                Cost: <b>{money(item.cost ?? 0)}</b> ·{" "}
                {item.cost_approved ? "Approved" : "Approval required"}
              </p>
            )}
            {item.status !== "Fixed" && (
              <div className="mt-3">
                <Label htmlFor={`maint-cost-${item.id}`}>Repair cost (K)</Label>
                <Input
                  id={`maint-cost-${item.id}`}
                  type="number"
                  min={0}
                  className="mt-1"
                  value={costs[item.id] ?? String(item.cost ?? "")}
                  onChange={(event) =>
                    setCosts((current) => ({ ...current, [item.id]: event.target.value }))
                  }
                />
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              {item.status === "Reported" && (
                <Button size="sm" onClick={() => updateStatus(item.id, "In Progress")}>
                  Start
                </Button>
              )}
              {item.status === "In Progress" && (
                <Button size="sm" onClick={() => updateStatus(item.id, "Waiting Parts")}>
                  Waiting parts
                </Button>
              )}
              {item.status !== "Fixed" && (
                <Button size="sm" variant="outline" onClick={() => updateStatus(item.id, "Fixed")}>
                  <CheckCircle2 className="h-4 w-4" /> Fixed
                </Button>
              )}
              {item.status === "Fixed" &&
                !item.cost_approved &&
                ["Admin", "Manager", "Supervisor"].includes(session?.role ?? "") && (
                  <Button size="sm" onClick={() => approveCost(item.id)}>
                    Approve cost
                  </Button>
                )}
            </div>
          </article>
        ))}
      </div>
    </AppShell>
  );
}

export function BarModule() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const menu = useStored<MenuItem[]>(keys.menu(code), []);
  const rooms = useStored<Room[]>(keys.rooms(code), []);
  const barItems = menu.filter(
    (item) => !item.is_ingredient && (item.category === "Bar" || item.category === "Soft Drink"),
  );
  const occupied = rooms.filter((room) => room.status === "Occupied");
  const [room, setRoom] = useState("");
  const [inventoryOpen, setInventoryOpen] = useState(false);

  const sell = (item: MenuItem) => {
    try {
      settleOrder(
        [{ name: item.name, menu_item_id: item.id, price: item.price, quantity: 1 }],
        room ? "Room Charge" : "Cash",
        room,
        { service: "Bar" },
      );
      toast.success(`${item.name} sold`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record the bar sale.");
    }
  };

  return (
    <AppShell title="Bar POS" allow="restaurant" hidePageHeading>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">
            Fast bar service
          </p>
          <h1 className="mt-2 text-3xl font-semibold">Bar POS</h1>
        </div>
        {canManageStock(session) && (
          <Button type="button" variant="outline" onClick={() => setInventoryOpen(true)}>
            <PackagePlus /> Manage bar items / stock
          </Button>
        )}
        <label className="text-sm">
          Room charge
          <select
            className="mt-1 block min-w-48 rounded-md border bg-card px-3 py-2"
            value={room}
            onChange={(event) => setRoom(event.target.value)}
          >
            <option value="">Cash / walk-in</option>
            {occupied.map((entry) => (
              <option key={entry.number} value={entry.number}>
                Room {entry.number} · {entry.guestName}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {barItems.map((item) => (
          <button
            key={item.id}
            type="button"
            disabled={item.stock === 0}
            onClick={() => sell(item)}
            className="rounded-2xl border bg-card p-5 text-left shadow-sm transition hover:border-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span className="block font-semibold">{item.name}</span>
            <span className="mt-2 block text-2xl font-bold text-primary">{money(item.price)}</span>
            <span
              className={`mt-2 block text-xs ${(item.stock ?? 0) <= 5 ? "font-semibold text-red-600" : "text-muted-foreground"}`}
            >
              Stock: {item.stock ?? "—"}
            </span>
          </button>
        ))}
      </div>
      <MenuInventoryDialog
        open={inventoryOpen}
        onOpenChange={setInventoryOpen}
        menu={menu}
        categories={["Bar", "Soft Drink"]}
      />
    </AppShell>
  );
}

export function SecurityModule() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const gateLogs = useStored<GateLog[]>(keys.gateLogs(code), []);
  const patrolLogs = useStored<import("@/lib/types").PatrolLog[]>(keys.patrolLogs(code), []);
  const incidentLogs = useStored<import("@/lib/types").IncidentReport[]>(keys.incidents(code), []);
  const keyRecords = useStored<import("@/lib/types").KeyRecord[]>(keys.keys(code), []);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [idNumber, setIdNumber] = useState("");
  const [vehiclePlate, setVehiclePlate] = useState("");
  const [room, setRoom] = useState("");
  const [purpose, setPurpose] = useState("");
  const [patrolArea, setPatrolArea] = useState<"Parking" | "Corridor" | "Pool">("Parking");
  const [patrolNote, setPatrolNote] = useState("");
  const [incidentRoom, setIncidentRoom] = useState("");
  const [incidentType, setIncidentType] = useState<
    "Theft" | "Noise" | "Damage" | "Fight" | "Suspicious Activity"
  >("Suspicious Activity");
  const [incidentDescription, setIncidentDescription] = useState("");
  const [incidentAction, setIncidentAction] = useState("");
  const [incidentPhoto, setIncidentPhoto] = useState<string | null>(null);
  const [keyRoom, setKeyRoom] = useState("");
  const [keyNumber, setKeyNumber] = useState("");

  const createLog = () => {
    if (!name.trim() || !room.trim()) {
      toast.error("Enter the visitor name and visiting room.");
      return;
    }
    const log: GateLog = {
      id: uid(),
      property_code: code,
      visitor_name: name.trim(),
      phone: phone.trim(),
      id_number: idNumber.trim() || null,
      vehicle_plate: vehiclePlate.trim() || null,
      visiting_room: room.trim(),
      purpose: purpose.trim() || "Visit",
      check_in_time: new Date().toISOString(),
      security_officer: session?.user_name ?? "Security",
    };
    write(keys.gateLogs(code), [log, ...gateLogs]);
    setName("");
    setPhone("");
    setIdNumber("");
    setVehiclePlate("");
    setRoom("");
    setPurpose("");
    toast.success("Visitor added to gate log");
  };

  const checkout = (id: string) => {
    write(
      keys.gateLogs(code),
      gateLogs.map((log) =>
        log.id === id ? { ...log, check_out_time: new Date().toISOString() } : log,
      ),
    );
  };

  const recordPatrol = () => {
    write(keys.patrolLogs(code), [
      {
        id: uid(),
        property_code: code,
        officer: session?.user_name ?? "Security",
        area: patrolArea,
        time: new Date().toISOString(),
        note: patrolNote.trim() || "Patrol completed",
      },
      ...patrolLogs,
    ]);
    setPatrolNote("");
    toast.success("Night patrol recorded");
  };

  const reportIncident = () => {
    if (!incidentDescription.trim()) {
      toast.error("Describe the incident before saving the report.");
      return;
    }
    write(keys.incidents(code), [
      {
        id: uid(),
        property_code: code,
        date: new Date().toISOString(),
        room: incidentRoom.trim() || null,
        type: incidentType,
        reported_by: session?.user_name ?? "Security",
        description: incidentDescription.trim(),
        action_taken: incidentAction.trim(),
        ...(incidentPhoto ? { photo_url: incidentPhoto } : {}),
      },
      ...incidentLogs,
    ]);
    setIncidentRoom("");
    setIncidentDescription("");
    setIncidentAction("");
    setIncidentPhoto(null);
    toast.success("Incident report recorded");
  };

  const recordKey = () => {
    if (!keyRoom.trim() || !keyNumber.trim()) return;
    write(keys.keys(code), [
      {
        id: uid(),
        property_code: code,
        room_number: keyRoom.trim(),
        key_number: keyNumber.trim(),
        status: "At Reception",
        updated_at: new Date().toISOString(),
        updated_by: session?.user_name ?? "Security",
      },
      ...keyRecords,
    ]);
    setKeyRoom("");
    setKeyNumber("");
    toast.success("Key recorded");
  };

  return (
    <AppShell title="Gate Security" allow="rooms" hidePageHeading>
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-primary">
          Visitor control
        </p>
        <h1 className="mt-2 text-3xl font-semibold">Gate Log</h1>
      </div>
      <section className="grid gap-3 rounded-2xl border bg-card p-5 md:grid-cols-4">
        <div>
          <Label htmlFor="visitor-name">Visitor name</Label>
          <Input
            id="visitor-name"
            className="mt-1"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="visitor-phone">Phone</Label>
          <Input
            id="visitor-phone"
            className="mt-1"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="visitor-id-number">ID number</Label>
          <Input
            id="visitor-id-number"
            className="mt-1"
            value={idNumber}
            onChange={(event) => setIdNumber(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="visitor-vehicle-plate">Vehicle plate</Label>
          <Input
            id="visitor-vehicle-plate"
            className="mt-1"
            value={vehiclePlate}
            onChange={(event) => setVehiclePlate(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="visitor-room">Visiting room</Label>
          <Input
            id="visitor-room"
            className="mt-1"
            value={room}
            onChange={(event) => setRoom(event.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="visitor-purpose">Purpose</Label>
          <Input
            id="visitor-purpose"
            className="mt-1"
            value={purpose}
            onChange={(event) => setPurpose(event.target.value)}
          />
        </div>
        <div className="flex items-end">
          <Button className="w-full" onClick={createLog}>
            <Plus className="h-4 w-4" /> Log visitor
          </Button>
        </div>
      </section>
      <Accordion type="single" collapsible className="mt-6">
        <AccordionItem value="visitor-log" className="rounded-2xl border bg-card px-4">
          <AccordionTrigger className="text-left">
            Visitor log · {gateLogs.length} records
          </AccordionTrigger>
          <AccordionContent>
            <div className="overflow-x-auto pb-2">
              <table className="w-full min-w-[1000px] text-left text-sm">
                <thead className="border-b text-muted-foreground">
                  <tr>
                    {[
                      "Visitor",
                      "Vehicle plate",
                      "Room",
                      "Purpose",
                      "Check-in",
                      "Officer",
                      "Status",
                      "",
                    ].map((heading) => (
                      <th key={heading} className="p-3">
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {gateLogs.map((log) => (
                    <tr key={log.id} className="border-b">
                      <td className="p-3 font-medium">
                        {log.visitor_name}
                        <span className="block text-xs text-muted-foreground">
                          {log.phone}
                          {log.id_number ? ` · ID ${log.id_number}` : ""}
                        </span>
                      </td>
                      <td className="p-3">{log.vehicle_plate ?? "—"}</td>
                      <td className="p-3">{log.visiting_room}</td>
                      <td className="p-3">
                        <ExpandableText text={log.purpose} />
                      </td>
                      <td className="p-3">{new Date(log.check_in_time).toLocaleTimeString()}</td>
                      <td className="p-3">{log.security_officer}</td>
                      <td className="p-3">{log.check_out_time ? "Checked out" : "On property"}</td>
                      <td className="p-3">
                        {!log.check_out_time && (
                          <Button size="sm" variant="outline" onClick={() => checkout(log.id)}>
                            Check-out
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!gateLogs.length && (
                    <tr>
                      <td colSpan={8} className="p-4 text-center text-muted-foreground">
                        No visitor records found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
      <div className="mt-6 grid gap-5 lg:grid-cols-2">
        <section className="rounded-2xl border bg-card p-5">
          <h2 className="font-bold">Night patrol</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="patrol-area">Area</Label>
              <select
                id="patrol-area"
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={patrolArea}
                onChange={(event) =>
                  setPatrolArea(event.target.value as "Parking" | "Corridor" | "Pool")
                }
              >
                {["Parking", "Corridor", "Pool"].map((area) => (
                  <option key={area}>{area}</option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="patrol-note">Note</Label>
              <Input
                id="patrol-note"
                className="mt-1"
                value={patrolNote}
                onChange={(event) => setPatrolNote(event.target.value)}
              />
            </div>
          </div>
          <Button className="mt-3" onClick={recordPatrol}>
            Patrol Done
          </Button>
          <div className="mt-4 space-y-2">
            {patrolLogs.slice(0, 8).map((patrol) => (
              <article key={patrol.id} className="rounded-xl border p-3 text-sm">
                <p className="font-semibold">
                  {patrol.area} · {new Date(patrol.time).toLocaleString()}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {patrol.officer}: {patrol.note}
                </p>
              </article>
            ))}
          </div>
        </section>
        <section className="rounded-2xl border bg-card p-5">
          <h2 className="font-bold">Key management</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <div>
              <Label htmlFor="key-room">Room</Label>
              <Input
                id="key-room"
                className="mt-1"
                value={keyRoom}
                onChange={(event) => setKeyRoom(event.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="key-number">Key number</Label>
              <Input
                id="key-number"
                className="mt-1"
                value={keyNumber}
                onChange={(event) => setKeyNumber(event.target.value)}
              />
            </div>
            <div className="flex items-end">
              <Button onClick={recordKey}>Record Key</Button>
            </div>
          </div>
          <div className="mt-4 space-y-2">
            {keyRecords.map((key) => (
              <article
                key={key.id}
                className="flex items-center justify-between rounded-xl border p-3 text-sm"
              >
                <span>
                  <b>Room {key.room_number}</b> · Key {key.key_number}
                </span>
                <select
                  aria-label={`Key ${key.key_number} status`}
                  className="rounded-md border bg-background px-2 py-1 text-xs"
                  value={key.status}
                  onChange={(event) =>
                    write(
                      keys.keys(code),
                      keyRecords.map((entry) =>
                        entry.id === key.id
                          ? {
                              ...entry,
                              status: event.target.value as import("@/lib/types").KeyRecordStatus,
                              updated_at: new Date().toISOString(),
                              updated_by: session?.user_name ?? "Security",
                            }
                          : entry,
                      ),
                    )
                  }
                >
                  {["At Reception", "With Guest", "With Cleaner", "Lost"].map((status) => (
                    <option key={status}>{status}</option>
                  ))}
                </select>
              </article>
            ))}
          </div>
        </section>
      </div>
      <section className="mt-6 rounded-2xl border bg-card p-5">
        <h2 className="font-bold">Incident reports</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="incident-room">Room (optional)</Label>
            <Input
              id="incident-room"
              className="mt-1"
              value={incidentRoom}
              onChange={(event) => setIncidentRoom(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="incident-type">Type</Label>
            <select
              id="incident-type"
              className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
              value={incidentType}
              onChange={(event) =>
                setIncidentType(
                  event.target.value as
                    "Theft" | "Noise" | "Damage" | "Fight" | "Suspicious Activity",
                )
              }
            >
              {["Suspicious Activity", "Theft", "Noise", "Damage", "Fight"].map((type) => (
                <option key={type}>{type}</option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="incident-description">Description</Label>
            <Input
              id="incident-description"
              className="mt-1"
              value={incidentDescription}
              onChange={(event) => setIncidentDescription(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="incident-action">Action taken</Label>
            <Input
              id="incident-action"
              className="mt-1"
              value={incidentAction}
              onChange={(event) => setIncidentAction(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="incident-photo">Capture suspicious activity</Label>
            <Input
              id="incident-photo"
              type="file"
              accept="image/*"
              capture="environment"
              className="mt-1"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                  if (typeof reader.result === "string") setIncidentPhoto(reader.result);
                  else toast.error("Could not read the incident photo.");
                };
                reader.onerror = () => toast.error("Could not read the incident photo.");
                reader.readAsDataURL(file);
              }}
            />
            {incidentPhoto && (
              <img
                src={incidentPhoto}
                alt="Incident evidence preview"
                className="mt-2 h-28 rounded-xl object-cover"
              />
            )}
          </div>
        </div>
        <Button className="mt-3" onClick={reportIncident}>
          Record Incident
        </Button>
        <div className="mt-4 space-y-2">
          {incidentLogs.map((incident) => (
            <article key={incident.id} className="rounded-xl border p-3 text-sm">
              <p className="font-semibold">
                {incident.type} · {new Date(incident.date).toLocaleString()} · Room{" "}
                {incident.room ?? "—"}
              </p>
              <ExpandableText text={incident.description} className="mt-1" />
              {incident.photo_url && (
                <img
                  src={incident.photo_url}
                  alt="Incident evidence"
                  className="mt-2 h-32 rounded-xl object-cover"
                />
              )}
              <p className="mt-1 text-xs text-muted-foreground">
                Action: {incident.action_taken || "None recorded"} · {incident.reported_by}
              </p>
            </article>
          ))}
        </div>
      </section>
    </AppShell>
  );
}

export function ActivityModule() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const { activities: logs, connection, error } = usePropertyActivity(code);
  const [query, setQuery] = useState("");
  const shown = logs.filter((log) =>
    `${log.user_name} ${log.role} ${log.action} ${log.room_number ?? ""}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const activityWeeks = groupActivityByWeek(shown);

  return (
    <AppShell title="Activity Log" allow="reports" hidePageHeading>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">
            Property activity ·{" "}
            {connection === "live"
              ? "Live"
              : connection === "connecting"
                ? "Connecting"
                : "Offline"}
          </p>
          <h1 className="mt-2 text-3xl font-semibold">Activity Log</h1>
        </div>
        <Input
          aria-label="Filter activity"
          className="w-full max-w-sm"
          placeholder="Filter by user, role or room"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {error && (
        <p
          role="status"
          className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          {error}
        </p>
      )}
      <Accordion type="single" collapsible defaultValue="activity-log">
        <AccordionItem value="activity-log" className="rounded-2xl border bg-card px-4">
          <AccordionTrigger className="text-left">
            Activity entries · {shown.length}
          </AccordionTrigger>
          <AccordionContent>
            {!activityWeeks.length ? (
              <p className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">
                No activity recorded.
              </p>
            ) : (
              <Accordion type="multiple" className="space-y-2">
                {activityWeeks.map((week) => (
                  <AccordionItem
                    key={week.start}
                    value={`activity-week-${week.start}`}
                    className="rounded-xl border px-4"
                  >
                    <AccordionTrigger className="text-left">
                      Week folder · {week.start} – {week.end} ·{" "}
                      {week.days.reduce((total, day) => total + day.activities.length, 0)} entries
                    </AccordionTrigger>
                    <AccordionContent>
                      <Accordion type="multiple" className="space-y-2">
                        {week.days.map((day) => (
                          <AccordionItem
                            key={day.date}
                            value={`activity-day-${day.date}`}
                            className="rounded-xl border px-4"
                          >
                            <AccordionTrigger className="text-left">
                              Day folder · {day.date} · {day.activities.length} entries
                            </AccordionTrigger>
                            <AccordionContent>
                              <div className="overflow-x-auto rounded-xl border">
                                <table className="w-full min-w-[720px] text-left text-sm">
                                  <thead className="border-b text-muted-foreground">
                                    <tr>
                                      {["Time", "User", "Role", "Action", "Room", "Amount"].map(
                                        (heading) => (
                                          <th key={heading} className="p-3">
                                            {heading}
                                          </th>
                                        ),
                                      )}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {day.activities.map((log) => (
                                      <tr key={log.id} className="border-b">
                                        <td className="p-3">
                                          {new Date(log.timestamp).toLocaleString()}
                                        </td>
                                        <td className="p-3 font-medium">{log.user_name}</td>
                                        <td className="p-3">{log.role}</td>
                                        <td className="p-3">{log.action}</td>
                                        <td className="p-3">{log.room_number ?? "—"}</td>
                                        <td className="p-3">
                                          {log.amount == null ? "—" : money(log.amount)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </AccordionContent>
                          </AccordionItem>
                        ))}
                      </Accordion>
                    </AccordionContent>
                  </AccordionItem>
                ))}
              </Accordion>
            )}
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </AppShell>
  );
}

export function ChannelManagerModule() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const storedConnections = useStored<
    Record<string, { lastSync: string | null; enabled: boolean }>
  >(keys.channelConnections(code), {
    "Booking.com": { lastSync: null, enabled: false },
    Airbnb: { lastSync: null, enabled: false },
    Expedia: { lastSync: null, enabled: false },
    Agoda: { lastSync: null, enabled: false },
  });
  const [connections, setConnections] = useState(storedConnections);
  const rooms = useStored<Room[]>(keys.rooms(code), []);
  const reservations = useStored<Reservation[]>(keys.reservations(code), []);
  const syncLog = useStored<
    Array<{ id: string; channel: string; action: string; status: string; created_at: string }>
  >(keys.channelSyncLogs(code), []);

  const toggle = (channel: string) => {
    const now = new Date().toISOString();
    const next = {
      ...connections,
      [channel]: {
        lastSync: connections[channel].enabled ? connections[channel].lastSync : now,
        enabled: !connections[channel].enabled,
      },
    };
    setConnections(next);
    write(keys.channelConnections(code), next);
  };

  return (
    <AppShell title="Channel Manager" allow="updates" hidePageHeading>
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-primary">{code}</p>
        <h1 className="mt-2 text-3xl font-semibold">Channel Manager</h1>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {Object.entries(connections).map(([channel, connection]) => (
          <section key={channel} className="rounded-2xl border bg-card p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-semibold">{channel}</h2>
              <span
                className={`rounded-full px-3 py-1 text-xs font-semibold ${connection.enabled ? "bg-emerald-100 text-emerald-800" : "bg-muted text-muted-foreground"}`}
              >
                {connection.enabled ? "Connected" : "Disconnected"}
              </span>
            </div>
            <p className="mt-3 text-sm text-muted-foreground">
              Property and API credentials are managed server-side.
            </p>
            <p className="mt-2 text-xs text-muted-foreground">
              Last sync:{" "}
              {connection.lastSync ? new Date(connection.lastSync).toLocaleString() : "Never"}
            </p>
            <Button
              className="mt-4"
              variant={connection.enabled ? "outline" : "default"}
              onClick={() => toggle(channel)}
            >
              {connection.enabled ? "Disconnect" : "Configure and connect"}
            </Button>
          </section>
        ))}
      </div>
      <section className="mt-6 rounded-2xl border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-bold">Mock channel booking</h2>
            <p className="text-xs text-muted-foreground">
              Simulate an incoming reservation and block the room.
            </p>
          </div>
          <Button
            variant="outline"
            onClick={() => {
              const room = rooms.find((item) => item.status === "Available");
              if (!room) {
                toast.error("No vacant room is available.");
                return;
              }
              const checkIn = todayIso();
              const next = new Date(`${checkIn}T12:00:00`);
              next.setDate(next.getDate() + 1);
              const checkOut = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;
              write(keys.reservations(code), [
                {
                  id: uid(),
                  property_code: code,
                  guest_name: "Channel Booking",
                  room_number: room.number,
                  preferred_room: room.number,
                  check_in_date: checkIn,
                  check_out_date: checkOut,
                  num_guests: 1,
                  status: "Reserved",
                  payment_status: "Unpaid",
                  total_amount: room.price ?? 0,
                  confirmed_by: null,
                  confirmed_at: null,
                  cancellation_reason: null,
                  noShowReason: null,
                  noShowFee: null,
                  noShowAt: null,
                  created_at: new Date().toISOString(),
                },
                ...reservations,
              ]);
              write(keys.channelSyncLogs(code), [
                {
                  id: uid(),
                  channel: "Booking.com",
                  action: `Mock reservation blocked Room ${room.number}`,
                  status: "Success",
                  created_at: new Date().toISOString(),
                },
                ...syncLog,
              ]);
              toast.success(`Channel booking blocked Room ${room.number}`);
            }}
          >
            Simulate Booking
          </Button>
        </div>
        {syncLog.length > 0 && (
          <div className="mt-4 space-y-2">
            {syncLog.slice(0, 8).map((log) => (
              <article key={log.id} className="rounded-xl border p-3 text-sm">
                <p className="font-semibold">
                  {log.channel} · {log.status}
                </p>
                <p className="text-xs text-muted-foreground">
                  {log.action} · {new Date(log.created_at).toLocaleString()}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>
    </AppShell>
  );
}

export function NightAuditModule() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const rooms = useStored<Room[]>(keys.rooms(code), []);
  const reservations = useStored<Reservation[]>(keys.reservations(code), []);
  const sales = useStored<Sale[]>(keys.sales(code), []);
  const payments = useStored<PaymentRecord[]>(keys.payments(code), []);
  const reports = useStored<NightAuditReport[]>(keys.nightAuditReports(code), []);
  const restaurantSalesAuditQuery = useQuery({
    queryKey: ["restaurant-sales-audits", code],
    queryFn: () => listRestaurantSalesAudits(code),
    enabled: !!code,
  });
  const restaurantSalesAuditReports = restaurantSalesAuditQuery.data ?? [];
  const canEditClosedAudits = canEditNightAudit(session?.role);
  const canAssignNightAudit = ["Admin", "property_admin", "super_admin"].includes(
    session?.role ?? "",
  );
  const [nightAuditStaff, setNightAuditStaff] = useState<User[]>([]);
  const [assignedStaffIds, setAssignedStaffIds] = useState<[string, string]>(["none", "none"]);
  const [loadingAssignments, setLoadingAssignments] = useState(false);
  const [savingAssignments, setSavingAssignments] = useState(false);
  const [assignmentError, setAssignmentError] = useState("");
  const [auditNow, setAuditNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setAuditNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const now = auditNow;
  const auditDate = previousCalendarDate(now);
  const [restaurantAuditDate, setRestaurantAuditDate] = useState(auditDate);
  const [restaurantAuditInputs, setRestaurantAuditInputs] = useState<Record<TenderChannel, string>>(
    {
      Cash: "",
      Mobile: "",
      Card: "",
      Bank: "",
    },
  );
  const [restaurantAuditSearch, setRestaurantAuditSearch] = useState("");
  const [savingRestaurantAudit, setSavingRestaurantAudit] = useState(false);
  const restaurantAuditReport = restaurantSalesAuditReports.find(
    (report) => report.audit_date === restaurantAuditDate,
  );
  const restaurantAuditCalculation = useMemo(() => {
    try {
      return {
        expected: expectedRestaurantSalesTenderTotals(sales, restaurantAuditDate),
        error: "",
      };
    } catch (error) {
      return {
        expected: emptyTenderTotals(),
        error:
          error instanceof Error ? error.message : "Could not calculate restaurant sales totals.",
      };
    }
  }, [restaurantAuditDate, sales]);
  const actualRestaurantAudit = parseTenderTotals(restaurantAuditInputs);
  const restaurantAuditVariance =
    actualRestaurantAudit && restaurantAuditCalculation.expected
      ? tenderVariance(restaurantAuditCalculation.expected, actualRestaurantAudit)
      : null;
  const visibleRestaurantSalesAudits = restaurantSalesAuditReports.filter((report) =>
    report.audit_date.includes(restaurantAuditSearch.trim()),
  );
  const restaurantAuditWeeks = Array.from(
    visibleRestaurantSalesAudits.reduce((weeks, report) => {
      const weekStart = archiveWeekStart(report.audit_date);
      weeks.set(weekStart, [...(weeks.get(weekStart) ?? []), report]);
      return weeks;
    }, new Map<string, RestaurantSalesAuditReport[]>()),
    ([weekStart, weekReports]) => ({ weekStart, reports: weekReports }),
  );
  const pendingAuditDates = unclosedNightAuditDates(
    sales,
    payments,
    reservations,
    reports,
    auditDate,
  );
  const closedAuditReports = reports
    .filter((report) => report.status === "Closed")
    .sort((left, right) => right.date.localeCompare(left.date));
  const [closedAuditDateFilter, setClosedAuditDateFilter] = useState("");
  const visibleAuditReports = !closedAuditDateFilter.trim()
    ? closedAuditReports
    : closedAuditReports.filter((report) => report.date.includes(closedAuditDateFilter.trim()));
  const closedAuditWeeks = Array.from(
    visibleAuditReports.reduce((weeks, report) => {
      const weekStart = archiveWeekStart(report.date);
      weeks.set(weekStart, [...(weeks.get(weekStart) ?? []), report]);
      return weeks;
    }, new Map<string, NightAuditReport[]>()),
    ([weekStart, weekReports]) => ({ weekStart, reports: weekReports }),
  );
  const [selectedAuditDate, setSelectedAuditDate] = useState(auditDate);
  const reviewDate = pendingAuditDates.includes(selectedAuditDate)
    ? selectedAuditDate
    : (pendingAuditDates[0] ?? auditDate);
  const withinCloseWindow = isAfterBusinessDayStart(now);
  useEffect(() => {
    setRestaurantAuditInputs({
      Cash:
        restaurantAuditReport?.actual.Cash == null ? "" : String(restaurantAuditReport.actual.Cash),
      Mobile:
        restaurantAuditReport?.actual.Mobile == null
          ? ""
          : String(restaurantAuditReport.actual.Mobile),
      Card:
        restaurantAuditReport?.actual.Card == null ? "" : String(restaurantAuditReport.actual.Card),
      Bank:
        restaurantAuditReport?.actual.Bank == null ? "" : String(restaurantAuditReport.actual.Bank),
    });
  }, [
    restaurantAuditDate,
    restaurantAuditReport?.id,
    restaurantAuditReport?.updated_at,
    restaurantAuditReport?.actual.Bank,
    restaurantAuditReport?.actual.Card,
    restaurantAuditReport?.actual.Cash,
    restaurantAuditReport?.actual.Mobile,
  ]);
  const [actualInputs, setActualInputs] = useState<Record<TenderChannel, string>>({
    Cash: "",
    Mobile: "",
    Card: "",
    Bank: "",
  });
  useEffect(() => {
    setActualInputs({ Cash: "", Mobile: "", Card: "", Bank: "" });
  }, [reviewDate]);
  const [editingAuditId, setEditingAuditId] = useState<string | null>(null);
  const [expandedAuditDate, setExpandedAuditDate] = useState<string | null>(null);
  const [paymentReservationId, setPaymentReservationId] = useState<string | null>(null);
  const [paymentOrderDate, setPaymentOrderDate] = useState(auditDate);
  const [lateEntryDate, setLateEntryDate] = useState<string | null>(null);
  const [lateEntryReservationId, setLateEntryReservationId] = useState("");
  const [auditReplacementForPaymentId, setAuditReplacementForPaymentId] = useState<string | null>(
    null,
  );
  const [correctingAuditSale, setCorrectingAuditSale] = useState<Sale | null>(null);
  const [cancellingAuditSale, setCancellingAuditSale] = useState<Sale | null>(null);
  const [refundingAuditSale, setRefundingAuditSale] = useState<Sale | null>(null);
  const [refundingCancelledStay, setRefundingCancelledStay] = useState<Reservation | null>(null);
  const [voidingAuditPayment, setVoidingAuditPayment] = useState<PaymentRecord | null>(null);
  const [editActualInputs, setEditActualInputs] = useState<Record<TenderChannel, string>>({
    Cash: "",
    Mobile: "",
    Card: "",
    Bank: "",
  });
  const expected = expectedTenderTotals(sales, payments, reviewDate);
  const actual = parseTenderTotals(actualInputs);
  const variance = actual ? tenderVariance(expected, actual) : null;
  const checkoutClearance = checkoutClearanceSummary(reservations, sales, reviewDate);
  const pendingAuditDatesKey = pendingAuditDates.join("|");
  const paymentReservation = reservations.find((item) => item.id === paymentReservationId) ?? null;
  const lateEntryStays = lateEntryDate
    ? nightAuditStaysForDate(reservations, lateEntryDate).filter((stay) => {
        const total = roomFolio(stay, sales);
        const paid = reservationPaid(stay) + (stay.company_amount_paid ?? 0);
        return total - paid > 0.005;
      })
    : [];
  const lateEntryReservation = lateEntryStays.find((stay) => stay.id === lateEntryReservationId);
  const openTruePayment = (payment: PaymentRecord) => {
    const reservationId = payment.reservation_id ?? payment.guest_id;
    if (!reservations.some((reservation) => reservation.id === reservationId)) {
      toast.error("The room stay for this payment could not be found.");
      return;
    }
    setVoidingAuditPayment(null);
    setAuditReplacementForPaymentId(payment.id);
    setLateEntryDate(null);
    setPaymentReservationId(reservationId);
  };
  useEffect(() => {
    const dates = pendingAuditDatesKey ? pendingAuditDatesKey.split("|") : [];
    setExpandedAuditDate((current) =>
      current && dates.includes(current) ? current : (dates[0] ?? null),
    );
  }, [pendingAuditDatesKey]);
  const occupiedRoomNumbers = new Set(
    reservations
      .filter((reservation) => {
        const hasCheckedIn =
          !!reservation.confirmed_at ||
          reservation.status === "Confirmed Check-In" ||
          reservation.status === "Checked-Out" ||
          (reservation.status === "Cancelled" && !!reservation.confirmed_by);
        if (!hasCheckedIn) return false;
        const checkInDate = reservation.confirmed_at
          ? businessDate(reservation.confirmed_at)
          : reservation.check_in_date;
        const checkOutDate = reservation.cancelled_at
          ? businessDate(reservation.cancelled_at)
          : reservation.checked_out_at
            ? businessDate(reservation.checked_out_at)
            : reservation.check_out_date;
        return (
          checkInDate <= reviewDate &&
          (reviewDate < checkOutDate ||
            (reservation.rate_plan === "Day Rest" && reviewDate === checkInDate))
        );
      })
      .map((reservation) =>
        normalizeRoomNumber(reservation.room_number ?? reservation.preferred_room ?? ""),
      )
      .filter(Boolean),
  );
  const occupied = occupiedRoomNumbers.size;
  const revenue = sales
    .filter((sale) => propertySaleDate(sale) === reviewDate)
    .reduce((total, sale) => total + saleRevenue(sale), 0);
  const checkIns = reservations.filter((reservation) =>
    reservation.confirmed_at
      ? businessDate(new Date(reservation.confirmed_at)) === reviewDate
      : (reservation.status === "Confirmed Check-In" ||
          reservation.status === "Checked-Out" ||
          (reservation.status === "Cancelled" && !!reservation.confirmed_by)) &&
        reservation.check_in_date === reviewDate,
  ).length;
  const checkOuts = reservations.filter((reservation) =>
    reservation.checked_out_at
      ? businessDate(new Date(reservation.checked_out_at)) === reviewDate
      : reservation.status === "Checked-Out" && reservation.check_out_date === reviewDate,
  ).length;
  const auditAlreadyClosed = reports.some(
    (report) => report.date === reviewDate && report.status === "Closed",
  );

  useEffect(() => {
    if (!canAssignNightAudit || !code) return;
    let active = true;
    const loadAssignments = async () => {
      setLoadingAssignments(true);
      setAssignmentError("");
      try {
        const [staff, assignments] = await Promise.all([
          manageStaff({ data: { action: "list" } }),
          supabase
            .from("night_audit_assignees")
            .select("user_id")
            .eq("property_code", code)
            .order("assigned_at"),
        ]);
        if (assignments.error) throw assignments.error;
        if (!active) return;
        const eligibleStaff = staff.filter(
          (member) =>
            member.isStaffMember &&
            ![
              "Admin",
              "Manager",
              "Supervisor",
              "super_admin",
              "property_admin",
              "property_manager",
            ].includes(member.role),
        );
        setNightAuditStaff(eligibleStaff);
        const eligibleIds = new Set(eligibleStaff.map((member) => member.id));
        const assignedIds = assignments.data
          .map((assignment) => assignment.user_id)
          .filter((userId) => eligibleIds.has(userId))
          .slice(0, 2);
        setAssignedStaffIds([assignedIds[0] ?? "none", assignedIds[1] ?? "none"]);
      } catch (error) {
        if (!active) return;
        setAssignmentError(
          error instanceof Error ? error.message : "Could not load Night Audit assignments.",
        );
      } finally {
        if (active) setLoadingAssignments(false);
      }
    };
    void loadAssignments();
    return () => {
      active = false;
    };
  }, [canAssignNightAudit, code]);

  const saveNightAuditAssignments = async () => {
    setSavingAssignments(true);
    setAssignmentError("");
    try {
      const { error } = await supabase.rpc("gpm_set_night_audit_assignees", {
        p_user_ids: assignedStaffIds.filter((id) => id !== "none"),
      });
      if (error) throw error;
      toast.success("Night Audit assignments saved.");
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Could not save Night Audit assignments.";
      setAssignmentError(message);
      toast.error(message);
    } finally {
      setSavingAssignments(false);
    }
  };

  const changeNightAuditAssignee = (index: 0 | 1, userId: string) => {
    const otherIndex = index === 0 ? 1 : 0;
    if (userId !== "none" && assignedStaffIds[otherIndex] === userId) {
      toast.error("Choose a different staff member for each assignment.");
      return;
    }
    setAssignedStaffIds((current) => {
      const next: [string, string] = [...current];
      next[index] = userId;
      return next;
    });
  };

  const runAudit = () => {
    if (!withinCloseWindow) {
      toast.error("Night Audit can close unclosed business dates from 10:00 AM onward.");
      return;
    }
    if (auditAlreadyClosed) {
      toast.error(`Night audit for ${reviewDate} has already been closed.`);
      return;
    }
    if (checkoutClearance.unpaidAmount > 0.005) {
      toast.error("Clear all checked-out guest folio balances before closing this business date.");
      return;
    }
    if (!actual) {
      toast.error("Enter actual cash, mobile, card and bank totals before closing the day.");
      return;
    }
    write(keys.nightAuditReports(code), [
      {
        id: uid(),
        property_code: code,
        date: reviewDate,
        rooms_sold: occupied,
        occupancy: rooms.length ? Math.round((occupied / rooms.length) * 100) : 0,
        revenue,
        check_ins: checkIns,
        check_outs: checkOuts,
        expected,
        actual,
        variance: tenderVariance(expected, actual),
        status: "Closed",
        closed_at: new Date().toISOString(),
        closed_by: session?.user_name ?? "Manager",
      },
      ...reports,
    ]);
    setActualInputs({ Cash: "", Mobile: "", Card: "", Bank: "" });
    toast.success(`Business date ${reviewDate} closed. Today's financial records remain open.`);
  };

  const saveRestaurantSalesAudit = async () => {
    if (!withinCloseWindow) {
      toast.error("Restaurant Sales Audit can close business dates from 10:00 AM onward.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(restaurantAuditDate) || restaurantAuditDate > auditDate) {
      toast.error("Choose a valid past business date for the Restaurant Sales Audit.");
      return;
    }
    if (restaurantAuditCalculation.error) {
      toast.error(restaurantAuditCalculation.error);
      return;
    }
    if (!actualRestaurantAudit) {
      toast.error("Enter valid non-negative actual totals for all tender channels.");
      return;
    }
    if (restaurantAuditReport && !canEditClosedAudits) {
      toast.error("Only a Front Desk Supervisor or management can edit a closed sales audit.");
      return;
    }

    setSavingRestaurantAudit(true);
    try {
      if (restaurantAuditReport) {
        await updateRestaurantSalesAudit({
          propertyCode: code,
          reportId: restaurantAuditReport.id,
          expected: restaurantAuditCalculation.expected,
          actual: actualRestaurantAudit,
        });
        toast.success("Restaurant and Bar Sales Audit totals updated.");
      } else {
        await closeRestaurantSalesAudit({
          propertyCode: code,
          date: restaurantAuditDate,
          expected: restaurantAuditCalculation.expected,
          actual: actualRestaurantAudit,
          closedBy: session?.user_name ?? "Night Audit",
        });
        toast.success(`Restaurant and Bar Sales Audit for ${restaurantAuditDate} closed.`);
      }
      await restaurantSalesAuditQuery.refetch();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Could not save the Restaurant and Bar Sales Audit.",
      );
    } finally {
      setSavingRestaurantAudit(false);
    }
  };

  const beginAuditEdit = (report: NightAuditReport) => {
    setEditingAuditId(report.id);
    setEditActualInputs({
      Cash: report.actual?.Cash == null ? "" : String(report.actual.Cash),
      Mobile: report.actual?.Mobile == null ? "" : String(report.actual.Mobile),
      Card: report.actual?.Card == null ? "" : String(report.actual.Card),
      Bank: report.actual?.Bank == null ? "" : String(report.actual.Bank),
    });
  };

  const saveAuditEdit = (report: NightAuditReport) => {
    if (!canEditClosedAudits) {
      toast.error("Only a Front Desk Supervisor or management can edit a closed Night Audit.");
      return;
    }
    const updatedActual = parseTenderTotals(editActualInputs);
    if (!updatedActual) {
      toast.error("Enter valid non-negative actual totals for all tender channels.");
      return;
    }
    const updatedExpected = expectedTenderTotals(sales, payments, report.date);
    write(
      keys.nightAuditReports(code),
      reports.map((item) =>
        item.id === report.id
          ? {
              ...item,
              expected: updatedExpected,
              actual: updatedActual,
              variance: tenderVariance(updatedExpected, updatedActual),
              updated_at: new Date().toISOString(),
              updated_by: session?.user_name ?? "Authorized manager",
            }
          : item,
      ),
    );
    setEditingAuditId(null);
    toast.success("Night Audit tender totals updated.");
  };

  return (
    <AppShell title="Night Audit" allow="night_audit" hidePageHeading>
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-primary">
          End-of-day close
        </p>
        <h1 className="mt-2 text-3xl font-semibold">Night Audit</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Review and close each unclosed business date. Audits are available from 10:00 AM;
          today&apos;s financial records stay open.
        </p>
      </div>
      <section className="rounded-2xl border bg-card p-6">
        {canAssignNightAudit && (
          <section className="mb-6 rounded-xl border p-4">
            <h2 className="font-semibold">Night Audit staff assignments</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Assign up to two active staff members as primary and backup. Either may close the
              Night Audit.
            </p>
            {assignmentError && (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {assignmentError}
              </p>
            )}
            {loadingAssignments ? (
              <p className="mt-3 text-sm text-muted-foreground">Loading assignments…</p>
            ) : (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {(["Primary staff member", "Backup staff member"] as const).map((label, index) => {
                  const slot = index as 0 | 1;
                  const otherId = assignedStaffIds[slot === 0 ? 1 : 0];
                  return (
                    <div key={label} className="space-y-1">
                      <Label>{label}</Label>
                      <Select
                        value={assignedStaffIds[slot]}
                        onValueChange={(value) => changeNightAuditAssignee(slot, value)}
                      >
                        <SelectTrigger aria-label={label}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">Not assigned</SelectItem>
                          {nightAuditStaff
                            .filter(
                              (member) =>
                                member.id === assignedStaffIds[slot] || member.id !== otherId,
                            )
                            .map((member) => (
                              <SelectItem key={member.id} value={member.id}>
                                {member.name} · {member.role}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    </div>
                  );
                })}
              </div>
            )}
            <Button
              className="mt-4"
              onClick={() => void saveNightAuditAssignments()}
              disabled={loadingAssignments || savingAssignments || !!assignmentError}
            >
              {savingAssignments ? "Saving assignments…" : "Save Night Audit assignments"}
            </Button>
          </section>
        )}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["Rooms sold", occupied],
            ["Occupancy", `${rooms.length ? Math.round((occupied / rooms.length) * 100) : 0}%`],
            ["Revenue", money(revenue)],
            ["Check-ins / Check-outs", `${checkIns} / ${checkOuts}`],
          ].map(([label, value]) => (
            <div key={String(label)} className="rounded-xl bg-brand-soft p-4">
              <p className="text-xs text-muted-foreground">{label}</p>
              <p className="mt-2 text-2xl font-bold">{value}</p>
            </div>
          ))}
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["Checkout folios", money(checkoutClearance.amountDue)],
            ["Amount paid", money(checkoutClearance.amountPaid)],
            ["Unpaid amount", money(checkoutClearance.unpaidAmount)],
            ["Rooms remaining to clear", checkoutClearance.remainingRooms.length],
          ].map(([label, value]) => (
            <div key={String(label)} className="rounded-xl border p-4">
              <p className="text-xs text-muted-foreground">{label}</p>
              <p
                className={`mt-2 text-xl font-bold ${
                  label === "Unpaid amount" && checkoutClearance.unpaidAmount > 0
                    ? "text-destructive"
                    : ""
                }`}
              >
                {value}
              </p>
            </div>
          ))}
        </div>
        {checkoutClearance.remainingRooms.length > 0 && (
          <p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            Outstanding folios: Rooms {checkoutClearance.remainingRooms.join(", ")}. This daily
            audit stays open until the full amount is paid.
          </p>
        )}
        <section
          className="mt-6 rounded-xl border p-4"
          aria-labelledby="daily-audit-folder-heading"
        >
          <div className="mb-3">
            <h2 id="daily-audit-folder-heading" className="font-semibold">
              Daily audit folder
            </h2>
            <p className="text-sm text-muted-foreground">
              {pendingAuditDates.length
                ? `${pendingAuditDates.length} business date${pendingAuditDates.length === 1 ? "" : "s"} awaiting review and closure. Select a date to review its figures.`
                : "All previous business dates are closed."}
            </p>
          </div>
          {pendingAuditDates.length > 0 && (
            <Accordion
              type="single"
              collapsible
              value={expandedAuditDate ?? undefined}
              onValueChange={(date) => {
                setExpandedAuditDate(date || null);
                if (date) setSelectedAuditDate(date);
              }}
              className="space-y-2"
            >
              {pendingAuditDates.map((date) => {
                const clearance = checkoutClearanceSummary(reservations, sales, date);
                const daySales = sales
                  .filter((sale) => propertySaleDate(sale) === date)
                  .sort((left, right) => right.created_at.localeCompare(left.created_at));
                const dayPayments = payments
                  .filter(
                    (payment) =>
                      (payment.correction_type === "refund" ||
                        (!payment.correction_type && !payment.correction_of)) &&
                      businessDate(payment.date) === date,
                  )
                  .sort((left, right) => right.date.localeCompare(left.date));
                const dayStays = nightAuditStaysForDate(reservations, date).sort((left, right) =>
                  normalizeRoomNumber(left.room_number ?? left.preferred_room ?? "").localeCompare(
                    normalizeRoomNumber(right.room_number ?? right.preferred_room ?? ""),
                    undefined,
                    { numeric: true },
                  ),
                );
                return (
                  <AccordionItem
                    key={date}
                    value={date}
                    className="rounded-xl border bg-background px-4"
                  >
                    <AccordionTrigger className="text-left hover:no-underline">
                      <span className="w-full pr-3">
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold">{date}</span>
                          <span
                            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                              clearance.unpaidAmount > 0
                                ? "bg-amber-100 text-amber-900"
                                : "bg-emerald-100 text-emerald-900"
                            }`}
                          >
                            {clearance.unpaidAmount > 0 ? "Balance to clear" : "Folios settled"}
                          </span>
                        </span>
                        <span className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs font-normal text-muted-foreground sm:grid-cols-4">
                          <span>Paid {money(clearance.amountPaid)}</span>
                          <span>Unpaid {money(clearance.unpaidAmount)}</span>
                          <span>Rooms remaining {clearance.remainingRooms.length}</span>
                          <span>{dayStays.length} room stays</span>
                        </span>
                      </span>
                    </AccordionTrigger>
                    <AccordionContent>
                      <p className="mb-3 text-xs text-muted-foreground">
                        Room folios show the total for the full stay, including extended nights and
                        room-charge items. Payments are recorded with their actual receipt time.
                      </p>
                      {!dayStays.length ? (
                        <p className="rounded-lg border p-4 text-sm text-muted-foreground">
                          No checked-in stays or departures were recorded on this date.
                        </p>
                      ) : (
                        <div className="grid gap-3 lg:grid-cols-2">
                          {dayStays.map((stay) => {
                            const roomNumber =
                              stay.room_number ?? stay.preferred_room ?? "Unassigned";
                            const room = rooms.find(
                              (item) =>
                                normalizeRoomNumber(item.number) ===
                                normalizeRoomNumber(roomNumber),
                            );
                            const fullFolio = roomFolio(stay, sales);
                            const paid = reservationPaid(stay) + (stay.company_amount_paid ?? 0);
                            const unpaid = Math.max(0, fullFolio - paid);
                            const extensionCount = stay.stay_extensions?.length ?? 0;
                            return (
                              <article
                                key={stay.id}
                                className="rounded-xl border bg-card p-4 shadow-sm"
                              >
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <div>
                                    <h3 className="font-semibold">
                                      Room {roomNumber} · {stay.guest_name}
                                    </h3>
                                    <p className="mt-1 text-xs text-muted-foreground">
                                      {room?.type ?? "Guest stay"} · {stay.check_in_date} →{" "}
                                      {stay.check_out_date} ·{" "}
                                      {nightsBetween(stay.check_in_date, stay.check_out_date)}{" "}
                                      night(s)
                                      {extensionCount > 0 &&
                                        ` · ${extensionCount} extension${extensionCount === 1 ? "" : "s"}`}
                                    </p>
                                  </div>
                                  <span
                                    className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                                      unpaid > 0.005
                                        ? "bg-amber-100 text-amber-900"
                                        : "bg-emerald-100 text-emerald-900"
                                    }`}
                                  >
                                    {unpaid > 0.005 ? "Payment due" : "Settled"}
                                  </span>
                                </div>
                                <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                                  <div className="rounded-lg bg-brand-soft p-3">
                                    <p className="text-xs text-muted-foreground">
                                      Accommodation · full period
                                    </p>
                                    <p className="mt-1 font-semibold">
                                      {money(reservationTotal(stay))}
                                    </p>
                                  </div>
                                  <div className="rounded-lg bg-brand-soft p-3">
                                    <p className="text-xs text-muted-foreground">
                                      Room folio · charges included
                                    </p>
                                    <p className="mt-1 font-semibold">{money(fullFolio)}</p>
                                  </div>
                                  <div className="rounded-lg border p-3">
                                    <p className="text-xs text-muted-foreground">Amount paid</p>
                                    <p className="mt-1 font-semibold">{money(paid)}</p>
                                  </div>
                                  <div className="rounded-lg border p-3">
                                    <p className="text-xs text-muted-foreground">Unpaid amount</p>
                                    <p
                                      className={`mt-1 font-semibold ${unpaid > 0.005 ? "text-destructive" : ""}`}
                                    >
                                      {money(unpaid)}
                                    </p>
                                  </div>
                                </div>
                                {!!extensionCount && (
                                  <div className="mt-3 rounded-lg border p-3">
                                    <p className="text-xs font-semibold">Stay extensions</p>
                                    <ul className="mt-2 space-y-2 text-xs text-muted-foreground">
                                      {(stay.stay_extensions ?? []).map((extension, index) => (
                                        <li key={`${extension.changed_at}-${index}`}>
                                          {extension.from_date} → {extension.to_date} ·{" "}
                                          <ExpandableText text={extension.reason} />
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                )}
                                {unpaid > 0.005 && can(session?.role, "frontdesk") && (
                                  <Button
                                    className="mt-4 w-full"
                                    onClick={() => {
                                      setLateEntryDate(null);
                                      setPaymentOrderDate(date);
                                      setPaymentReservationId(stay.id);
                                    }}
                                  >
                                    Record or settle room payment
                                  </Button>
                                )}
                                {stay.status === "Cancelled" &&
                                  paid > 0.005 &&
                                  can(session?.role, "night_audit") && (
                                    <Button
                                      className="mt-3 w-full"
                                      variant="outline"
                                      onClick={() => setRefundingCancelledStay(stay)}
                                    >
                                      Refund cancelled stay
                                    </Button>
                                  )}
                              </article>
                            );
                          })}
                        </div>
                      )}
                      <Accordion
                        type="multiple"
                        defaultValue={["audit-sales", "audit-payments"]}
                        className="mt-4 space-y-2"
                      >
                        <AccordionItem
                          value="audit-sales"
                          className="rounded-xl border bg-background px-3"
                        >
                          <AccordionTrigger className="text-left">
                            Sales and room charges · {daySales.length}
                          </AccordionTrigger>
                          <AccordionContent>
                            {!daySales.length ? (
                              <p className="rounded-lg border p-3 text-sm text-muted-foreground">
                                No sales or room-charge entries for this date.
                              </p>
                            ) : (
                              <ul className="space-y-2">
                                {daySales.map((sale) => (
                                  <li
                                    key={sale.id}
                                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
                                  >
                                    <div className="min-w-0">
                                      <p className="font-semibold">
                                        {sale.items
                                          .map((item) => `${item.quantity}× ${item.name}`)
                                          .join(", ") || "Sale"}
                                      </p>
                                      <p className="mt-1 text-xs text-muted-foreground">
                                        {sale.method} · Room {sale.room_number ?? "—"} ·{" "}
                                        {new Date(sale.date ?? sale.created_at).toLocaleString()} ·{" "}
                                        Receipt {sale.receipt_no ?? sale.id.slice(0, 8)}
                                      </p>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-semibold">{money(sale.total)}</span>
                                      {(can(session?.role, "sale_price_edit") ||
                                        can(session?.role, "sale_edit")) && (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          onClick={() => setCorrectingAuditSale(sale)}
                                        >
                                          Correct amount
                                        </Button>
                                      )}
                                      {can(session?.role, "night_audit") && (
                                        <Button
                                          size="sm"
                                          variant="destructive"
                                          onClick={() => setCancellingAuditSale(sale)}
                                        >
                                          Cancel false entry
                                        </Button>
                                      )}
                                      {can(session?.role, "night_audit") &&
                                        !["Room Charge", "Pending", "Complimentary"].includes(
                                          sale.method,
                                        ) && (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => setRefundingAuditSale(sale)}
                                          >
                                            Refund sale
                                          </Button>
                                        )}
                                    </div>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </AccordionContent>
                        </AccordionItem>
                        <AccordionItem
                          value="audit-payments"
                          className="rounded-xl border bg-background px-3"
                        >
                          <AccordionTrigger className="text-left">
                            Room payments · {dayPayments.length}
                          </AccordionTrigger>
                          <AccordionContent>
                            {!dayPayments.length ? (
                              <p className="rounded-lg border p-3 text-sm text-muted-foreground">
                                No room payments were received on this date.
                              </p>
                            ) : (
                              <ul className="space-y-2">
                                {dayPayments.map((payment) => {
                                  const corrections = payments.filter(
                                    (entry) => entry.correction_of === payment.id,
                                  );
                                  const voidEntry = corrections.find(
                                    (entry) => entry.correction_type === "void",
                                  );
                                  const wasReallocated = corrections.some(
                                    (entry) => entry.correction_type === "reallocation",
                                  );
                                  const replacementPayment = payments.find(
                                    (entry) => entry.audit_replacement_for === payment.id,
                                  );
                                  const canAuditPayment = can(session?.role, "night_audit");
                                  const canVoid =
                                    !corrections.length &&
                                    payment.amount > 0 &&
                                    !payment.group_id &&
                                    !(payment.reservation_ids?.length ?? 0);
                                  return (
                                    <li
                                      key={payment.id}
                                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
                                    >
                                      <div>
                                        <p className="font-semibold">
                                          {money(payment.amount)} · {payment.method} ·{" "}
                                          {payment.billing_party ?? "Guest"}
                                        </p>
                                        <p className="mt-1 text-xs text-muted-foreground">
                                          {payment.guest_name ?? "Guest"} · Room{" "}
                                          {payment.room_number || "—"} ·{" "}
                                          {new Date(payment.date).toLocaleString()} · Invoice{" "}
                                          {payment.invoice_no ?? payment.reference ?? payment.id}
                                          {payment.order_date
                                            ? ` · Order/stay ${payment.order_date}`
                                            : ""}
                                          {payment.correction_type === "refund" ? " · Refund" : ""}
                                          {voidEntry
                                            ? " · Voided"
                                            : wasReallocated
                                              ? " · Reallocated"
                                              : ""}
                                        </p>
                                        {voidEntry?.correction_reason && (
                                          <p className="mt-1 text-xs text-muted-foreground">
                                            Void reason: {voidEntry.correction_reason}
                                          </p>
                                        )}
                                        {payment.late_entry_note && (
                                          <p className="mt-1 text-xs text-amber-800">
                                            {payment.late_entry_note}
                                          </p>
                                        )}
                                      </div>
                                      <div className="flex flex-wrap items-center gap-2">
                                        {payment.audit_verified_at && !voidEntry && (
                                          <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-900">
                                            True payment confirmed
                                          </span>
                                        )}
                                        {!payment.audit_verified_at &&
                                          !corrections.length &&
                                          payment.amount > 0 &&
                                          canAuditPayment && (
                                            <Button
                                              size="sm"
                                              variant="outline"
                                              onClick={() => {
                                                try {
                                                  confirmNightAuditPayment(payment.id);
                                                  toast.success("Payment confirmed as true.");
                                                } catch (error) {
                                                  toast.error(
                                                    error instanceof Error
                                                      ? error.message
                                                      : "Could not confirm this payment.",
                                                  );
                                                }
                                              }}
                                            >
                                              Confirm true payment
                                            </Button>
                                          )}
                                        {voidEntry && !replacementPayment && canAuditPayment && (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => openTruePayment(payment)}
                                          >
                                            Add true payment
                                          </Button>
                                        )}
                                        {replacementPayment && (
                                          <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-900">
                                            True payment added ·{" "}
                                            {replacementPayment.invoice_no ??
                                              replacementPayment.reference ??
                                              replacementPayment.id}
                                          </span>
                                        )}
                                        {canVoid && canAuditPayment && (
                                          <Button
                                            size="sm"
                                            variant="destructive"
                                            onClick={() => setVoidingAuditPayment(payment)}
                                          >
                                            Void false payment
                                          </Button>
                                        )}
                                      </div>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </AccordionContent>
                        </AccordionItem>
                      </Accordion>
                    </AccordionContent>
                  </AccordionItem>
                );
              })}
            </Accordion>
          )}
        </section>
        <div className="mt-6 rounded-xl border p-4">
          <div className="mb-3">
            <h2 className="font-semibold">Tender reconciliation · {reviewDate}</h2>
            <p className="text-sm text-muted-foreground">
              Review this business date&apos;s activity and recorded tenders. New transactions for
              today remain available.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {TENDER_CHANNELS.map((channel) => (
              <div key={channel}>
                <Label htmlFor={`audit-actual-${channel}`}>Actual {channel}</Label>
                <Input
                  id={`audit-actual-${channel}`}
                  type="number"
                  min="0"
                  step="0.01"
                  value={actualInputs[channel]}
                  onChange={(event) =>
                    setActualInputs((current) => ({ ...current, [channel]: event.target.value }))
                  }
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Expected {money(expected[channel])}
                  {variance && (
                    <span className={variance[channel] === 0 ? "" : "font-semibold text-amber-700"}>
                      {" · "}Variance {money(variance[channel])}
                    </span>
                  )}
                </p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Closing locks only {auditDate} POS sales and payments, leaving today open. Authorized
            Front Desk Supervisors and management can update closed audit tender totals. Assigned
            staff receive a reminder if an audit remains unclosed for 24 hours.
          </p>
        </div>
        <Button
          className="mt-6"
          disabled={
            auditAlreadyClosed ||
            !actual ||
            !withinCloseWindow ||
            checkoutClearance.unpaidAmount > 0.005
          }
          onClick={runAudit}
        >
          {auditAlreadyClosed
            ? `${reviewDate} already closed`
            : !withinCloseWindow
              ? "Available from 10:00 AM"
              : checkoutClearance.unpaidAmount > 0.005
                ? "Clear guest folios before closing"
                : `Close ${reviewDate} and leave today open`}
        </Button>
        {closedAuditReports.length > 0 && (
          <div className="mt-6">
            <div className="mb-3 grid gap-2">
              <Label htmlFor="closed-audit-date-filter">Find closed audit by date</Label>
              <Input
                id="closed-audit-date-filter"
                type="search"
                placeholder="Search a date or year (YYYY-MM-DD)"
                value={closedAuditDateFilter}
                onChange={(event) => setClosedAuditDateFilter(event.currentTarget.value)}
              />
            </div>
            {closedAuditWeeks.length ? (
              <Accordion type="multiple" className="space-y-2">
                {closedAuditWeeks.map(({ weekStart, reports: weekReports }) => {
                  const weekDays = archiveWeekDays(weekStart);
                  return (
                    <AccordionItem
                      key={weekStart}
                      value={weekStart}
                      className="rounded-xl border bg-background px-4"
                    >
                      <AccordionTrigger className="text-left hover:no-underline">
                        Week folder · {weekStart} – {weekDays[6]} · {weekReports.length} closed
                        audit
                        {weekReports.length === 1 ? "" : "s"}
                      </AccordionTrigger>
                      <AccordionContent>
                        <div className="space-y-3">
                          {weekDays.map((date) => {
                            const report = weekReports.find((item) => item.date === date);
                            if (!report) {
                              return (
                                <div
                                  key={date}
                                  className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground"
                                >
                                  <p className="font-semibold">{date}</p>
                                  <p className="mt-1">No closed audit recorded for this day.</p>
                                </div>
                              );
                            }
                            return (
                              <article key={report.id} className="rounded-xl border p-4">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <h4 className="font-semibold">{report.date}</h4>
                                  <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-900">
                                    Closed
                                  </span>
                                </div>
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {[
                                    report.closed_by ? `Closed by ${report.closed_by}` : null,
                                    report.closed_at ? `Closed at ${report.closed_at}` : null,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ") || "Audit complete"}
                                </p>
                                <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-muted-foreground sm:grid-cols-3 lg:grid-cols-4">
                                  <span>{report.rooms_sold} rooms sold</span>
                                  <span>{report.occupancy}% occupancy</span>
                                  <span>Revenue {money(report.revenue)}</span>
                                  <span>{report.check_ins} check-ins</span>
                                  <span>{report.check_outs} check-outs</span>
                                  <span>
                                    Tender variance{" "}
                                    {report.variance
                                      ? money(
                                          TENDER_CHANNELS.reduce(
                                            (total, channel) =>
                                              total + Math.abs(report.variance?.[channel] ?? 0),
                                            0,
                                          ),
                                        )
                                      : "—"}
                                  </span>
                                </div>
                                {!!report.late_entries?.length && (
                                  <div className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-950">
                                    <p className="font-semibold">Late entries</p>
                                    <ul className="mt-1 space-y-1">
                                      {report.late_entries.map((entry, index) => (
                                        <li key={`${report.id}-late-${index}`}>{entry}</li>
                                      ))}
                                    </ul>
                                  </div>
                                )}
                                {(canEditClosedAudits || can(session?.role, "night_audit")) && (
                                  <div className="mt-3 flex flex-wrap gap-2">
                                    {canEditClosedAudits &&
                                      (editingAuditId === report.id ? (
                                        <>
                                          <Button size="sm" onClick={() => saveAuditEdit(report)}>
                                            Save totals
                                          </Button>
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => setEditingAuditId(null)}
                                          >
                                            Cancel
                                          </Button>
                                        </>
                                      ) : (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          onClick={() => beginAuditEdit(report)}
                                        >
                                          Edit totals
                                        </Button>
                                      ))}
                                    {can(session?.role, "night_audit") && (
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => {
                                          setLateEntryDate(report.date);
                                          setLateEntryReservationId("");
                                          setPaymentOrderDate(report.date);
                                          setPaymentReservationId(null);
                                          setAuditReplacementForPaymentId(null);
                                        }}
                                      >
                                        Record late room payment
                                      </Button>
                                    )}
                                  </div>
                                )}
                                {canEditClosedAudits && editingAuditId === report.id && (
                                  <div className="mt-3 grid gap-3 rounded-lg bg-muted/30 p-3 sm:grid-cols-2 lg:grid-cols-4">
                                    {TENDER_CHANNELS.map((channel) => (
                                      <div key={channel}>
                                        <Label htmlFor={`audit-edit-${report.id}-${channel}`}>
                                          Actual {channel}
                                        </Label>
                                        <Input
                                          id={`audit-edit-${report.id}-${channel}`}
                                          type="number"
                                          min="0"
                                          step="0.01"
                                          value={editActualInputs[channel]}
                                          onChange={(event) =>
                                            setEditActualInputs((current) => ({
                                              ...current,
                                              [channel]: event.currentTarget.value,
                                            }))
                                          }
                                        />
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </article>
                            );
                          })}
                        </div>
                      </AccordionContent>
                    </AccordionItem>
                  );
                })}
              </Accordion>
            ) : (
              <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
                No closed audits match that date.
              </p>
            )}
          </div>
        )}
      </section>
      <section className="mt-6 rounded-2xl border bg-card p-6">
        <div>
          <h2 className="text-lg font-bold">Restaurant and Bar Sales Audit</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Close restaurant, room-service, and bar tenders separately from the room Night Audit.
            Room charges and unsettled orders are excluded from these tender totals.
          </p>
        </div>
        {restaurantSalesAuditQuery.error && (
          <p role="alert" className="mt-4 text-sm text-destructive">
            Could not load Restaurant and Bar audits. {restaurantSalesAuditQuery.error.message}
          </p>
        )}
        {restaurantAuditCalculation.error && (
          <p role="alert" className="mt-4 text-sm text-destructive">
            {restaurantAuditCalculation.error}
          </p>
        )}
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <div>
            <Label htmlFor="restaurant-audit-date">Business date</Label>
            <Input
              id="restaurant-audit-date"
              type="date"
              max={auditDate}
              value={restaurantAuditDate}
              onChange={(event) => setRestaurantAuditDate(event.currentTarget.value)}
            />
          </div>
          {restaurantAuditReport && (
            <p className="rounded-full bg-emerald-100 px-3 py-1.5 text-xs font-semibold text-emerald-900">
              Closed · {restaurantAuditReport.closed_at.slice(0, 16).replace("T", " ")}
            </p>
          )}
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {TENDER_CHANNELS.map((channel) => (
            <div key={channel} className="rounded-xl border p-3">
              <Label htmlFor={`restaurant-audit-actual-${channel}`}>Actual {channel}</Label>
              <Input
                id={`restaurant-audit-actual-${channel}`}
                type="number"
                min="0"
                step="0.01"
                value={restaurantAuditInputs[channel]}
                disabled={
                  savingRestaurantAudit ||
                  (restaurantAuditReport !== undefined && !canEditClosedAudits)
                }
                onChange={(event) =>
                  setRestaurantAuditInputs((current) => ({
                    ...current,
                    [channel]: event.currentTarget.value,
                  }))
                }
              />
              <p className="mt-2 text-xs text-muted-foreground">
                Expected {money(restaurantAuditCalculation.expected[channel])}
                {restaurantAuditVariance && (
                  <span
                    className={
                      restaurantAuditVariance[channel] === 0 ? "" : "font-semibold text-amber-700"
                    }
                  >
                    {" · "}Variance {money(restaurantAuditVariance[channel])}
                  </span>
                )}
              </p>
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button
            disabled={
              savingRestaurantAudit ||
              restaurantSalesAuditQuery.isPending ||
              !withinCloseWindow ||
              !restaurantAuditDate ||
              restaurantAuditDate > auditDate ||
              !actualRestaurantAudit ||
              !!restaurantAuditCalculation.error ||
              (!!restaurantAuditReport && !canEditClosedAudits)
            }
            onClick={() => void saveRestaurantSalesAudit()}
          >
            {savingRestaurantAudit
              ? "Saving audit…"
              : restaurantAuditReport
                ? canEditClosedAudits
                  ? "Save adjusted totals"
                  : "Closed audit · View only"
                : "Close Restaurant and Bar Audit"}
          </Button>
          {!withinCloseWindow && (
            <span className="text-xs text-muted-foreground">
              Available from 10:00 AM, as with the room Night Audit.
            </span>
          )}
        </div>
        <div className="mt-6">
          <div className="mb-3 grid gap-2">
            <Label htmlFor="restaurant-audit-search">Find closed restaurant audit by date</Label>
            <Input
              id="restaurant-audit-search"
              type="search"
              placeholder="Search a date or year (YYYY-MM-DD)"
              value={restaurantAuditSearch}
              onChange={(event) => setRestaurantAuditSearch(event.currentTarget.value)}
            />
          </div>
          {restaurantAuditWeeks.length ? (
            <Accordion type="multiple" className="space-y-2">
              {restaurantAuditWeeks.map(({ weekStart, reports: weekReports }) => {
                const weekDays = archiveWeekDays(weekStart);
                return (
                  <AccordionItem
                    key={weekStart}
                    value={`restaurant-${weekStart}`}
                    className="rounded-xl border px-4"
                  >
                    <AccordionTrigger className="text-left">
                      Week folder · {weekStart} – {weekDays[6]}
                    </AccordionTrigger>
                    <AccordionContent>
                      <div className="space-y-2">
                        {weekDays.map((date) => {
                          const report = weekReports.find((item) => item.audit_date === date);
                          if (!report) {
                            return (
                              <div
                                key={date}
                                className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground"
                              >
                                {date} · No closed restaurant audit
                              </div>
                            );
                          }
                          return (
                            <article key={report.id} className="rounded-xl border p-4">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                  <h3 className="font-semibold">{report.audit_date} · Closed</h3>
                                  <p className="text-xs text-muted-foreground">
                                    Closed by {report.closed_by} ·{" "}
                                    {report.closed_at.slice(0, 16).replace("T", " ")}
                                  </p>
                                </div>
                                {canEditClosedAudits && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setRestaurantAuditDate(report.audit_date)}
                                  >
                                    Review / edit totals
                                  </Button>
                                )}
                              </div>
                              <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                                {TENDER_CHANNELS.map((channel) => (
                                  <div key={channel} className="rounded-lg bg-muted/40 p-3 text-xs">
                                    <p className="font-semibold">{channel}</p>
                                    <p>Expected {money(report.expected[channel])}</p>
                                    <p>Actual {money(report.actual[channel])}</p>
                                    <p>Variance {money(report.variance[channel])}</p>
                                  </div>
                                ))}
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </AccordionContent>
                  </AccordionItem>
                );
              })}
            </Accordion>
          ) : restaurantSalesAuditQuery.isPending ? (
            <p className="text-sm text-muted-foreground">
              Loading closed Restaurant and Bar audits…
            </p>
          ) : (
            <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
              No closed restaurant audits match that date.
            </p>
          )}
        </div>
      </section>
      <NightAuditPaymentDialog
        reservation={paymentReservation}
        sales={sales}
        replacementForPaymentId={auditReplacementForPaymentId}
        orderDate={paymentOrderDate}
        lateEntryDate={lateEntryDate}
        onOpenChange={(open) => {
          if (!open) {
            setPaymentReservationId(null);
            setAuditReplacementForPaymentId(null);
            setLateEntryDate(null);
            setLateEntryReservationId("");
          }
        }}
      />
      <Dialog
        open={!!lateEntryDate && !paymentReservationId}
        onOpenChange={(open) => {
          if (!open) {
            setLateEntryDate(null);
            setLateEntryReservationId("");
          }
        }}
      >
        <DialogContent className="rounded-3xl">
          <DialogHeader>
            <DialogTitle>Choose a stay for the late entry</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">Closed audit date: {lateEntryDate}</p>
          {lateEntryStays.length ? (
            <>
              <Label htmlFor="late-entry-stay">Guest / room</Label>
              <Select value={lateEntryReservationId} onValueChange={setLateEntryReservationId}>
                <SelectTrigger id="late-entry-stay">
                  <SelectValue placeholder="Select a stay" />
                </SelectTrigger>
                <SelectContent>
                  {lateEntryStays.map((stay) => (
                    <SelectItem key={stay.id} value={stay.id}>
                      {stay.guest_name} · Room {stay.room_number ?? stay.preferred_room ?? "—"} ·
                      Balance{" "}
                      {money(
                        roomFolio(stay, sales) -
                          reservationPaid(stay) -
                          (stay.company_amount_paid ?? 0),
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                disabled={!lateEntryReservation}
                onClick={() => {
                  if (!lateEntryReservation || !lateEntryDate) return;
                  setPaymentOrderDate(lateEntryDate);
                  setPaymentReservationId(lateEntryReservation.id);
                }}
              >
                Continue to payment
              </Button>
            </>
          ) : (
            <p className="rounded-lg border p-3 text-sm text-muted-foreground">
              No stays with an outstanding balance were recorded on this audit date.
            </p>
          )}
        </DialogContent>
      </Dialog>
      <SaleAmountCorrectionDialog
        sale={correctingAuditSale}
        onClose={() => setCorrectingAuditSale(null)}
      />
      <NightAuditSaleCancellationDialog
        sale={cancellingAuditSale}
        onClose={() => setCancellingAuditSale(null)}
      />
      <NightAuditSaleRefundDialog
        sale={refundingAuditSale}
        onClose={() => setRefundingAuditSale(null)}
      />
      <AccommodationRefundDialog
        reservation={refundingCancelledStay}
        onClose={() => setRefundingCancelledStay(null)}
      />
      <NightAuditPaymentVoidDialog
        payment={voidingAuditPayment}
        onClose={() => setVoidingAuditPayment(null)}
        onAddTruePayment={openTruePayment}
      />
    </AppShell>
  );
}

function NightAuditPaymentDialog({
  reservation,
  sales,
  replacementForPaymentId,
  orderDate: defaultOrderDate,
  lateEntryDate,
  onOpenChange,
}: {
  reservation: Reservation | null;
  sales: Sale[];
  replacementForPaymentId: string | null;
  orderDate: string;
  lateEntryDate: string | null;
  onOpenChange: (open: boolean) => void;
}) {
  const session = useSession();
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<string>("Cash");
  const [receipt, setReceipt] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [reason, setReason] = useState("");
  const [billingParty, setBillingParty] = useState<"Guest" | "Company">("Guest");
  const [orderDate, setOrderDate] = useState(defaultOrderDate);
  const [paymentMadeAt, setPaymentMadeAt] = useState(dateTimeLocalValue);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setAmount("");
    setMethod(replacementForPaymentId ? "" : "Cash");
    setReceipt("");
    setDueDate("");
    setReason("");
    setBillingParty("Guest");
    setOrderDate(lateEntryDate ?? defaultOrderDate);
    setPaymentMadeAt(dateTimeLocalValue());
  }, [reservation?.id, replacementForPaymentId, lateEntryDate, defaultOrderDate]);

  if (!reservation) return null;

  const folioTotal = roomFolio(reservation, sales);
  const companyTotal = reservation.company_room_bill ? reservationTotal(reservation) : 0;
  const companyDue = Math.max(0, companyTotal - (reservation.company_amount_paid ?? 0));
  const guestDue = Math.max(0, folioTotal - companyTotal - reservationPaid(reservation));
  const overallBalance = guestDue + companyDue;
  const selectedParty =
    billingParty === "Company" && companyDue <= 0
      ? "Guest"
      : billingParty === "Guest" && guestDue <= 0 && companyDue > 0
        ? "Company"
        : billingParty;
  const due = selectedParty === "Company" ? companyDue : guestDue;
  const numericAmount = Number(amount);
  const remainingAfterPayment = Math.max(0, overallBalance - (numericAmount || 0));
  const canRecordLateEntry = can(session?.role, "night_audit");
  const canRecordPayment =
    can(session?.role, "frontdesk") || (!!lateEntryDate && canRecordLateEntry);

  const savePayment = () => {
    if (
      !canRecordPayment ||
      !Number.isFinite(numericAmount) ||
      numericAmount <= 0 ||
      numericAmount > due ||
      !method
    ) {
      return;
    }
    if (lateEntryDate && (!orderDate || !paymentMadeAt || !canRecordLateEntry)) {
      toast.error("Choose the order/stay date and the actual payment date and time.");
      return;
    }
    if (remainingAfterPayment > 0 && (!dueDate || !reason.trim())) {
      toast.error("Enter a due date and reason for the remaining folio balance.");
      return;
    }
    setSaving(true);
    try {
      let payment: PaymentRecord;
      if (selectedParty === "Company") {
        payment = recordCompanyPayment([reservation], numericAmount, method, receipt.trim(), {
          payment_due_date: dueDate,
          payment_reason: reason,
          ...(replacementForPaymentId ? { audit_replacement_for: replacementForPaymentId } : {}),
          ...(lateEntryDate
            ? {
                late_entry: {
                  order_date: orderDate,
                  payment_date: new Date(paymentMadeAt).toISOString(),
                },
              }
            : {}),
        });
      } else {
        payment = recordPayment(reservation, numericAmount, method, receipt.trim(), {
          total: folioTotal,
          payment_due_date: dueDate,
          payment_reason: reason,
          ...(replacementForPaymentId ? { audit_replacement_for: replacementForPaymentId } : {}),
          ...(lateEntryDate
            ? {
                late_entry: {
                  order_date: orderDate,
                  payment_date: new Date(paymentMadeAt).toISOString(),
                },
              }
            : {}),
        });
      }
      toast.success(
        `Payment recorded for Room ${reservation.room_number ?? reservation.preferred_room ?? "—"} · Invoice ${payment.invoice_no}.`,
      );
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record the room payment.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={!!reservation} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-3xl">
        <DialogHeader>
          <DialogTitle>
            {replacementForPaymentId ? "Add true room payment" : "Room payment"} ·{" "}
            {reservation.room_number ?? reservation.preferred_room ?? "Unassigned"} ·{" "}
            {reservation.guest_name}
          </DialogTitle>
        </DialogHeader>
        {replacementForPaymentId && (
          <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">
            Enter the actual amount received and its payment method. This new payment will be linked
            to the voided false entry.
          </p>
        )}
        {lateEntryDate && (
          <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
            Late entry for closed audit {lateEntryDate}. The order/stay date and actual payment date
            are saved separately, with the entry time and user recorded. If the payment date is also
            closed, that audit&apos;s expected totals and variance will be recalculated.
          </p>
        )}
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 rounded-xl bg-brand-soft p-3 text-sm">
            <p>
              Full-stay folio: <b>{money(folioTotal)}</b>
            </p>
            <p>
              Paid: <b>{money(overallBalance >= 0 ? folioTotal - overallBalance : 0)}</b>
            </p>
            <p>
              Guest balance: <b>{money(guestDue)}</b>
            </p>
            <p>
              Company balance: <b>{money(companyDue)}</b>
            </p>
          </div>
          {companyDue > 0 && (
            <div>
              <Label htmlFor="audit-payment-party">Payment from</Label>
              <Select
                value={selectedParty}
                onValueChange={(value) =>
                  setBillingParty(value === "Company" ? "Company" : "Guest")
                }
              >
                <SelectTrigger id="audit-payment-party">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {guestDue > 0 && (
                    <SelectItem value="Guest">Guest · {money(guestDue)} due</SelectItem>
                  )}
                  <SelectItem value="Company">Company · {money(companyDue)} due</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          <div>
            <Label htmlFor="audit-payment-amount">Payment amount (K)</Label>
            <Input
              id="audit-payment-amount"
              type="number"
              min="0"
              max={due}
              step="0.01"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="audit-payment-method">Payment method</Label>
            <Select value={method} onValueChange={setMethod}>
              <SelectTrigger id="audit-payment-method">
                <SelectValue placeholder="Select payment method" />
              </SelectTrigger>
              <SelectContent>
                {PAYMENT_METHODS.filter((item) => item !== "Complimentary").map((item) => (
                  <SelectItem key={item} value={item}>
                    {item}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {lateEntryDate && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="audit-late-order-date">Order / stay date</Label>
                <Input
                  id="audit-late-order-date"
                  type="date"
                  value={orderDate}
                  onChange={(event) => setOrderDate(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="audit-late-payment-date">Payment received date and time</Label>
                <Input
                  id="audit-late-payment-date"
                  type="datetime-local"
                  value={paymentMadeAt}
                  onChange={(event) => setPaymentMadeAt(event.target.value)}
                />
              </div>
            </div>
          )}
          <div>
            <Label htmlFor="audit-payment-receipt">Receipt number (optional)</Label>
            <Input
              id="audit-payment-receipt"
              value={receipt}
              onChange={(event) => setReceipt(event.target.value)}
            />
          </div>
          {remainingAfterPayment > 0 && (
            <>
              <div>
                <Label htmlFor="audit-payment-due-date">Remaining balance due date</Label>
                <Input
                  id="audit-payment-due-date"
                  type="date"
                  min={todayIso()}
                  value={dueDate}
                  onChange={(event) => setDueDate(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="audit-payment-reason">Reason for remaining balance</Label>
                <Input
                  id="audit-payment-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </div>
            </>
          )}
          <p className="text-xs text-muted-foreground">
            The payment is recorded now and will use its actual receipt time in tender
            reconciliation.
          </p>
          <Button
            className="w-full"
            disabled={
              !canRecordPayment ||
              saving ||
              !method ||
              !Number.isFinite(numericAmount) ||
              numericAmount <= 0 ||
              numericAmount > due ||
              (remainingAfterPayment > 0 && (!dueDate || !reason.trim()))
            }
            onClick={savePayment}
          >
            {saving ? "Recording payment…" : `Record ${amount ? money(numericAmount) : "payment"}`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function NightAuditSaleRefundDialog({ sale, onClose }: { sale: Sale | null; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => setReason(""), [sale?.id]);
  if (!sale) return null;

  return (
    <Dialog open={!!sale} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-3xl">
        <DialogHeader>
          <DialogTitle>Refund restaurant sale?</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          This refunds {money(sale.total)} by {sale.method}, removes the sale from expected audit
          revenue and tender totals, and restores tracked stock.
        </p>
        <p className="rounded-lg bg-muted/50 p-3 text-sm">
          {sale.items.map((item) => `${item.quantity}× ${item.name}`).join(", ") || "Sale"} ·{" "}
          Receipt {sale.receipt_no ?? sale.id.slice(0, 8)}
        </p>
        <div>
          <Label htmlFor="audit-sale-refund-reason">Refund reason (required)</Label>
          <Textarea
            id="audit-sale-refund-reason"
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={saving || reason.trim().length < 5}
            onClick={() => {
              setSaving(true);
              try {
                refundNightAuditSale(sale.id, reason);
                toast.success("Restaurant sale refunded and removed from audit totals.");
                onClose();
              } catch (error) {
                toast.error(error instanceof Error ? error.message : "Could not refund this sale.");
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "Refunding…" : `Refund ${money(sale.total)}`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function NightAuditSaleCancellationDialog({
  sale,
  onClose,
}: {
  sale: Sale | null;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setReason("");
  }, [sale?.id]);

  if (!sale) return null;

  return (
    <Dialog
      open={!!sale}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-3xl">
        <DialogHeader>
          <DialogTitle>Cancel false sale entry?</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          This removes {money(sale.total)} from the selected date&apos;s sales and tenders and
          restores tracked stock. Only use this for a false or duplicate entry. It does not issue a
          refund if money was actually collected.
        </p>
        <p className="rounded-lg bg-muted/50 p-3 text-sm">
          {sale.items.map((item) => `${item.quantity}× ${item.name}`).join(", ") || "Sale"} ·{" "}
          {sale.method} · Room {sale.room_number ?? "—"}
        </p>
        <div>
          <Label htmlFor="audit-sale-cancel-reason">Reason (required)</Label>
          <Textarea
            id="audit-sale-cancel-reason"
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Keep entry
          </Button>
          <Button
            variant="destructive"
            disabled={saving || reason.trim().length < 5}
            onClick={() => {
              setSaving(true);
              try {
                cancelNightAuditSale(sale.id, reason);
                toast.success("False sale entry cancelled and removed from the audit totals.");
                onClose();
              } catch (error) {
                toast.error(error instanceof Error ? error.message : "Could not cancel this sale.");
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "Cancelling…" : "Cancel entry"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function NightAuditPaymentVoidDialog({
  payment,
  onClose,
  onAddTruePayment,
}: {
  payment: PaymentRecord | null;
  onClose: () => void;
  onAddTruePayment: (payment: PaymentRecord) => void;
}) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setReason("");
  }, [payment?.id]);

  if (!payment) return null;

  return (
    <Dialog
      open={!!payment}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-3xl">
        <DialogHeader>
          <DialogTitle>Void false payment and add the true payment?</DialogTitle>
        </DialogHeader>
        <p className="rounded-lg bg-muted/50 p-3 text-sm">
          {money(payment.amount)} · {payment.method} · {payment.guest_name ?? "Guest"} · Room{" "}
          {payment.room_number || "—"} · Invoice{" "}
          {payment.invoice_no ?? payment.reference ?? payment.id}
        </p>
        <p className="text-sm text-muted-foreground">
          Voiding restores the room balance and removes this false amount from tender totals while
          keeping a correction record. It does not issue a refund. If money was received but
          assigned to the wrong guest, correct it from Front Desk instead. After voiding, enter the
          actual replacement payment details.
        </p>
        <div>
          <Label htmlFor="audit-payment-void-reason">Reason (required)</Label>
          <Textarea
            id="audit-payment-void-reason"
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Keep payment
          </Button>
          <Button
            variant="destructive"
            disabled={saving || reason.trim().length < 5}
            onClick={() => {
              setSaving(true);
              try {
                voidNightAuditPayment(payment.id, reason);
                toast.success("False payment voided. Enter the actual replacement payment.");
                onAddTruePayment(payment);
              } catch (error) {
                toast.error(
                  error instanceof Error ? error.message : "Could not void this payment.",
                );
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "Voiding…" : "Void & add true payment"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
