import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type ComponentProps } from "react";
import { toast } from "sonner";
import { BedDouble, Download, History, LogIn, LogOut, Phone, Users } from "lucide-react";
import { AppShell, ViaFooter } from "@/components/gpm/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  cancelReservation,
  checkOut,
  getRooms,
  recordPayment,
  recordGroupPayment,
  updateReservationGuestDetails,
  walkInCheckIn,
  walkInTeamCheckIn,
} from "@/lib/actions";
import { useSession } from "@/lib/auth";
import { keys, read, uid, useStored, write } from "@/lib/db";
import { generateGuestPaymentInvoicePdf } from "@/lib/guestPaymentInvoice";
import {
  PAYMENT_METHODS,
  daysRemaining,
  money,
  nextReceiptNo,
  nightsBetween,
  paymentPlanFor,
  paidNights,
  reservationPaid,
  reservationTotal,
  roomLabel,
  scheduledCheckout,
  sortRooms,
  stayTotal,
} from "@/lib/payments";
import {
  roomFolio,
  settleOrder,
  type MenuItem,
  type Sale,
  type SaleMethod,
} from "@/lib/restaurant";
import { searchGuestStayHistory } from "@/lib/guestStayHistory";
import { APP_NAME } from "@/lib/version";
import type {
  GuestProfile,
  PaymentRecord,
  Property,
  Reservation,
  Room,
  SavedTeamRoster,
  TeamMember,
} from "@/lib/types";

export const Route = createFileRoute("/frontdesk")({
  validateSearch: (s: Record<string, unknown>): { room?: string } =>
    typeof s["room"] === "string" ? { room: s["room"] } : {},
  head: () => ({
    meta: [
      { title: `Front Desk - ${APP_NAME}` },
      {
        name: "description",
        content: "Check in guests, take payments and see who is staying tonight.",
      },
      { property: "og:title", content: `Front Desk - ${APP_NAME}` },
      { property: "og:description", content: "Guest check-in, payments, PAX and current guests." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: FrontDesk,
});

const iso = (d: Date) => d.toISOString().slice(0, 10);
const FD_METHODS = [...PAYMENT_METHODS, "Pending"] as const;
const field = "mt-1 w-full rounded-md border bg-card px-3 py-2 text-sm";
const formatHistoryDateTime = (value: string | null | undefined, fallback: string) => {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lusaka",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
};

type GuestDetails = {
  guest_name: string;
  phone: string;
  num_guests: number;
  notes: string;
  email: string;
  address: string;
  id_number: string;
};

function findGuestProfile(profiles: GuestProfile[], phone: string, name: string) {
  const normalizedPhone = phone.trim().toLowerCase();
  const normalizedName = name.trim().toLowerCase();
  return profiles.find(
    (profile) =>
      (normalizedPhone && profile.phone.trim().toLowerCase() === normalizedPhone) ||
      profile.full_name.trim().toLowerCase() === normalizedName,
  );
}

function FrontDesk() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const { room: preset } = Route.useSearch();
  const property = useStored<Property | null>(keys.property(code), null);
  const rooms = sortRooms(useStored<Room[]>(keys.rooms(code), []));
  const reservations = useStored<Reservation[]>(keys.reservations(code), []);
  const profiles = useStored<GuestProfile[]>(keys.guestProfiles(code), []);
  const sales = useStored<Sale[]>(keys.sales(code), []);
  const payments = useStored<PaymentRecord[]>(keys.payments(code), []);
  const teamRosters = useStored<SavedTeamRoster[]>(keys.teamRosters(code), []);
  const menu = useStored<MenuItem[]>(keys.menu(code), []);
  const vacant = rooms.filter((r) => r.status === "Available");
  const occupied = rooms.filter((r) => r.status === "Occupied");
  const today = iso(new Date());

  const [guest, setGuest] = useState("");
  const [phone, setPhone] = useState("");
  const [room, setRoom] = useState("");
  const [method, setMethod] = useState<string>("Cash");
  const [inD, setIn] = useState(today);
  const [outD, setOut] = useState(iso(new Date(Date.now() + 86400000)));
  const [outTime, setOutTime] = useState("11:00");
  const [rate, setRate] = useState("0");
  const [pax, setPax] = useState("1");
  const [paid, setPaid] = useState("0");
  const [receipt, setReceipt] = useState("");
  const [notes, setNotes] = useState("");
  const [paymentDueDate, setPaymentDueDate] = useState("");
  const [paymentReason, setPaymentReason] = useState("");
  const [payFor, setPayFor] = useState<Reservation | null>(null);
  const [paymentGroup, setPaymentGroup] = useState<Reservation[]>([]);
  const [editFor, setEditFor] = useState<Reservation | null>(null);
  const [outFor, setOutFor] = useState<Reservation | null>(null);
  const [checkoutGroup, setCheckoutGroup] = useState<Reservation[]>([]);
  const [teamCheckInOpen, setTeamCheckInOpen] = useState(false);
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [contactSearch, setContactSearch] = useState("");
  const [historySearch, setHistorySearch] = useState("");
  const [historyFromDate, setHistoryFromDate] = useState("");
  const [historyToDate, setHistoryToDate] = useState("");
  const [checkoutDueDate, setCheckoutDueDate] = useState("");
  const [checkoutReason, setCheckoutReason] = useState("");
  const [laundryRoom, setLaundryRoom] = useState("");
  const [laundryItem, setLaundryItem] = useState("");
  const [laundryCustom, setLaundryCustom] = useState("");
  const [laundryQty, setLaundryQty] = useState("1");
  const [laundryPrice, setLaundryPrice] = useState("0");
  const [laundryMethod, setLaundryMethod] = useState<SaleMethod>("Cash");

  useEffect(() => {
    if (preset && vacant.some((r) => r.number === preset)) pickRoom(preset);
  }, [preset, vacant.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickRoom = (n: string) => {
    setRoom(n);
    const r = rooms.find((x) => x.number === n);
    if (r?.price) setRate(String(r.price));
  };

  const nights = nightsBetween(inD, outD);
  const total = stayTotal(Number(rate) || 0, nights, method);
  const paidNow = method === "Complimentary" || method === "Pending" ? 0 : Number(paid) || 0;
  const balance = Math.max(0, total - paidNow);
  const suggest = () =>
    nextReceiptNo(property?.name ?? code, [
      ...reservations.map((r) => r.receipt_no),
      ...payments.map((payment) => payment.invoice_no),
      ...sales.map((sale) => sale.receipt_no),
    ]);

  const inHouse = reservations.filter((r) => r.status === "Confirmed Check-In");
  const checkoutReservations = checkoutGroup.length ? checkoutGroup : outFor ? [outFor] : [];
  const checkoutTotal = checkoutReservations.reduce(
    (sum, reservation) => sum + roomFolio(reservation, sales),
    0,
  );
  const checkoutPaid = checkoutReservations.reduce(
    (sum, reservation) => sum + reservationPaid(reservation),
    0,
  );
  const checkoutBalance = Math.max(0, checkoutTotal - checkoutPaid);
  const groupFor = (reservation: Reservation) =>
    reservation.group_id
      ? reservations.filter((item) => item.group_id === reservation.group_id)
      : [reservation];
  const shownGuestContacts = useMemo(() => {
    const query = contactSearch.trim().toLowerCase();
    return [...profiles]
      .filter(
        (profile) =>
          !query || `${profile.full_name} ${profile.phone}`.toLowerCase().includes(query),
      )
      .sort((left, right) => left.full_name.localeCompare(right.full_name));
  }, [profiles, contactSearch]);
  const guestStayHistory = useMemo(
    () =>
      searchGuestStayHistory(reservations, {
        search: historySearch,
        from: historyFromDate,
        to: historyToDate,
      }),
    [reservations, historySearch, historyFromDate, historyToDate],
  );
  const stats = useMemo(
    () => [
      {
        label: "Guests in house (PAX)",
        value: inHouse.reduce((s, r) => s + (r.num_guests || 1), 0),
        icon: Users,
      },
      {
        label: "Occupied rooms",
        value: rooms.filter((r) => r.status === "Occupied").length,
        icon: BedDouble,
      },
      {
        label: "Check-ins today",
        value: reservations.filter(
          (r) => r.status === "Confirmed Check-In" && r.check_in_date === today,
        ).length,
        icon: LogIn,
      },
      {
        label: "Check-outs today",
        value: inHouse.filter((r) => r.check_out_date === today).length,
        icon: LogOut,
      },
    ],
    [inHouse, rooms, reservations, today],
  );

  const submit = () => {
    try {
      if (!guest.trim()) throw new Error("Enter the guest name.");
      if (!room) throw new Error("Select a vacant room.");
      if ((Number(pax) || 0) < 1) throw new Error("PAX must be at least 1.");
      if (paidNow > 0 && !receipt.trim())
        throw new Error("Enter a receipt number for the payment.");
      const profile = findGuestProfile(profiles, phone, guest);
      if (profile?.blacklist) {
        const approved = window.confirm(
          "This guest is blacklisted. Manager approval is required before check-in. Continue anyway?",
        );
        if (!approved) throw new Error("Check-in cancelled. Manager approval is required.");
      }
      if (profile) {
        toast.success(
          `Returning guest: ${profile.full_name} · ${profile.total_stays} stays · K ${profile.total_spent.toFixed(2)} · ${profile.preferences.join(", ") || "No preferences"}`,
          { duration: 5000 },
        );
      }
      walkInCheckIn({
        guest_name: guest.trim(),
        phone: phone.trim(),
        room_number: room,
        pax: Number(pax) || 1,
        check_in_date: inD,
        check_out_date: outD,
        check_out_time: outTime,
        rate: Number(rate) || 0,
        amount_paid: paidNow,
        payment_plan: paymentPlanFor(paidNow, total),
        payment_due_date: paymentDueDate,
        payment_reason: paymentReason,
        payment_method: method,
        receipt_no: receipt.trim(),
        notes: notes.trim(),
      });
      const existing = read<GuestProfile[]>(keys.guestProfiles(code), []);
      const matched = findGuestProfile(existing, phone, guest);
      if (matched) {
        write(
          keys.guestProfiles(code),
          existing.map((item) =>
            item.id === matched.id
              ? {
                  ...item,
                  last_stay_date: inD,
                  notes: notes.trim() ? [...item.notes, notes.trim()] : item.notes,
                }
              : item,
          ),
        );
      } else {
        write(keys.guestProfiles(code), [
          {
            id: uid(),
            property_code: code,
            full_name: guest.trim(),
            phone: phone.trim() || "Not recorded",
            address: null,
            id_number: null,
            email: null,
            total_stays: 0,
            total_spent: 0,
            last_stay_date: inD,
            preferences: [],
            notes: notes.trim() ? [notes.trim()] : [],
            blacklist: false,
            vip: false,
            created_at: new Date().toISOString(),
          },
          ...existing,
        ]);
      }
      toast.success(`${guest.trim()} checked in to Room ${roomLabel(room)}`);
      setGuest("");
      setPhone("");
      setRoom("");
      setPaid("0");
      setReceipt("");
      setNotes("");
      setPax("1");
      setMethod("Cash");
      setPaymentDueDate("");
      setPaymentReason("");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const saveGuestContact = () => {
    const name = contactName.trim();
    const number = contactPhone.trim();
    if (!name || !number) {
      toast.error("Enter the guest name and contact number.");
      return;
    }

    const existing = findGuestProfile(profiles, number, name);
    if (existing) {
      write(
        keys.guestProfiles(code),
        profiles.map((profile) =>
          profile.id === existing.id ? { ...profile, full_name: name, phone: number } : profile,
        ),
      );
    } else {
      write(keys.guestProfiles(code), [
        {
          id: uid(),
          property_code: code,
          full_name: name,
          phone: number,
          address: null,
          id_number: null,
          email: null,
          total_stays: 0,
          total_spent: 0,
          preferences: [],
          notes: [],
          blacklist: false,
          vip: false,
          created_at: new Date().toISOString(),
        },
        ...profiles,
      ]);
    }
    toast.success("Guest contact saved.");
    setContactName("");
    setContactPhone("");
  };
  const saveGuestDetails = (details: GuestDetails) => {
    if (!editFor) return;
    try {
      updateReservationGuestDetails(editFor, details);
      const profile = findGuestProfile(profiles, editFor.phone ?? "", editFor.guest_name);
      if (profile) {
        write(
          keys.guestProfiles(code),
          profiles.map((item) =>
            item.id === profile.id
              ? {
                  ...item,
                  full_name: details.guest_name.trim(),
                  phone: details.phone.trim() || "Not recorded",
                  email: details.email.trim() || null,
                  address: details.address.trim() || null,
                  id_number: details.id_number.trim() || null,
                }
              : item,
          ),
        );
      } else {
        write(keys.guestProfiles(code), [
          {
            id: uid(),
            property_code: code,
            full_name: details.guest_name.trim(),
            phone: details.phone.trim() || "Not recorded",
            email: details.email.trim() || null,
            address: details.address.trim() || null,
            id_number: details.id_number.trim() || null,
            total_stays: 0,
            total_spent: 0,
            preferences: [],
            notes: [],
            blacklist: false,
            vip: false,
            created_at: new Date().toISOString(),
          },
          ...profiles,
        ]);
      }
      toast.success("Guest details updated.");
      setEditFor(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update guest details.");
    }
  };
  const addLaundry = () => {
    try {
      if (!laundryRoom) throw new Error("Select an occupied guest room.");
      const itemName =
        laundryItem === "custom"
          ? laundryCustom.trim()
          : (menu.find((item) => item.id === laundryItem)?.name ?? "");
      const quantity = Math.floor(Number(laundryQty));
      const price = Number(laundryPrice);
      settleOrder([{ name: itemName, quantity, price }], laundryMethod, laundryRoom, {
        service: "Laundry",
      });
      toast.success("Laundry charge recorded.");
      setLaundryRoom("");
      setLaundryItem("");
      setLaundryCustom("");
      setLaundryQty("1");
      setLaundryPrice("0");
      setLaundryMethod("Cash");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const laundryTotal =
    laundryMethod === "Complimentary"
      ? 0
      : Math.round((Number(laundryQty) || 0) * (Number(laundryPrice) || 0) * 100) / 100;

  return (
    <AppShell title="Front Desk" allow="frontdesk">
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="rounded-2xl border bg-card p-4 shadow-sm">
            <s.icon className="h-5 w-5 text-primary" />
            <p className="mt-2 text-3xl font-extrabold">{s.value}</p>
            <p className="text-xs text-muted-foreground">{s.label}</p>
          </div>
        ))}
      </div>
      <div className="mb-4 flex justify-end">
        <Button type="button" variant="outline" onClick={() => setTeamCheckInOpen(true)}>
          Team check-in · select multiple rooms
        </Button>
      </div>

      <section className="rounded-3xl border bg-card p-5 shadow-sm md:p-6">
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <div className="md:col-span-2 xl:col-span-1">
            <FieldLabel htmlFor="g">Guest name</FieldLabel>
            <Input
              id="g"
              className="mt-1"
              value={guest}
              onChange={(e) => setGuest(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="ph">Phone</FieldLabel>
            <Input
              id="ph"
              className="mt-1"
              placeholder="e.g. 0977 000 000"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="rm">Room</FieldLabel>
            <select
              id="rm"
              className={field}
              value={room}
              onChange={(e) => pickRoom(e.target.value)}
            >
              <option value="">Select vacant room</option>
              {vacant.map((r) => (
                <option key={r.number} value={r.number}>
                  Room {roomLabel(r.number)} · {r.type}
                </option>
              ))}
            </select>
          </div>
          <div>
            <FieldLabel htmlFor="pm">Payment method</FieldLabel>
            <select
              id="pm"
              className={field}
              value={method}
              onChange={(e) => setMethod(e.target.value)}
            >
              {FD_METHODS.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </div>
          <div>
            <FieldLabel htmlFor="ci">Check-in</FieldLabel>
            <Input
              id="ci"
              className="mt-1"
              type="date"
              value={inD}
              onChange={(e) => setIn(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="co">Check-out</FieldLabel>
            <Input
              id="co"
              className="mt-1"
              type="date"
              min={inD}
              value={outD}
              onChange={(e) => setOut(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="co-time">Scheduled check-out time</FieldLabel>
            <Input
              id="co-time"
              className="mt-1"
              type="time"
              value={outTime}
              onChange={(e) => setOutTime(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="rt">Rate / night (K)</FieldLabel>
            <Input
              id="rt"
              className="mt-1"
              type="number"
              min="0"
              value={rate}
              onChange={(e) => setRate(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="px">PAX (number of guests)</FieldLabel>
            <Input
              id="px"
              className="mt-1"
              type="number"
              min="1"
              value={pax}
              onChange={(e) => setPax(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="ap">Amount paid (K)</FieldLabel>
            <Input
              id="ap"
              className="mt-1"
              type="number"
              min="0"
              disabled={method === "Complimentary" || method === "Pending"}
              value={method === "Complimentary" || method === "Pending" ? "0" : paid}
              onChange={(e) => setPaid(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="rc">Receipt number (optional if unpaid)</FieldLabel>
            <div className="mt-1 flex gap-2">
              <Input
                id="rc"
                placeholder={suggest()}
                value={receipt}
                onChange={(e) => setReceipt(e.target.value)}
              />
              <Button type="button" variant="outline" onClick={() => setReceipt(suggest())}>
                Suggest Next Number
              </Button>
            </div>
          </div>
          <div className="md:col-span-2">
            <FieldLabel htmlFor="nt">Special requests / notes</FieldLabel>
            <Textarea
              id="nt"
              className="mt-1"
              placeholder="e.g. extra towels, early breakfast"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-4 rounded-2xl bg-brand-soft p-4 sm:grid-cols-4">
          {[
            ["Nights", String(nights)],
            ["Room revenue", money(total)],
            ["Payment plan", paymentPlanFor(paidNow, total)],
            ["Balance", money(balance)],
          ].map(([l, v]) => (
            <div key={l}>
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {l}
              </p>
              <p className="mt-1 text-lg font-bold">{v}</p>
            </div>
          ))}
        </div>
        {balance > 0 && (
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <FieldLabel htmlFor="payment-due-date">Balance due date</FieldLabel>
              <Input
                id="payment-due-date"
                className="mt-1"
                type="date"
                min={today}
                value={paymentDueDate}
                onChange={(e) => setPaymentDueDate(e.target.value)}
              />
            </div>
            <div>
              <FieldLabel htmlFor="payment-reason">Reason for balance</FieldLabel>
              <Input
                id="payment-reason"
                className="mt-1"
                value={paymentReason}
                onChange={(e) => setPaymentReason(e.target.value)}
              />
            </div>
          </div>
        )}
        <Button className="mt-5 rounded-full px-8" onClick={submit}>
          Check in guest
        </Button>
      </section>

      <section className="mt-8 rounded-3xl border bg-card p-5 shadow-sm">
        <h2 className="mb-4 text-xl font-bold">Laundry service</h2>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <div>
            <FieldLabel htmlFor="laundry-room">Guest room</FieldLabel>
            <select
              id="laundry-room"
              className={field}
              value={laundryRoom}
              onChange={(e) => setLaundryRoom(e.target.value)}
            >
              <option value="">Select occupied room</option>
              {occupied.map((r) => (
                <option key={r.number} value={r.number}>
                  Room {roomLabel(r.number)} · {r.guestName}
                </option>
              ))}
            </select>
          </div>
          <div>
            <FieldLabel htmlFor="laundry-item">Laundry item</FieldLabel>
            <select
              id="laundry-item"
              className={field}
              value={laundryItem}
              onChange={(e) => {
                const value = e.target.value;
                setLaundryItem(value);
                const selected = menu.find((item) => item.id === value);
                if (selected) setLaundryPrice(String(selected.price));
              }}
            >
              <option value="">Choose laundry item…</option>
              {menu
                .filter((item) => item.category === "Laundry")
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {money(item.price)}
                  </option>
                ))}
              <option value="custom">Other laundry item…</option>
            </select>
            {laundryItem === "custom" && (
              <Input
                aria-label="Custom laundry item"
                className="mt-2"
                placeholder="Item name"
                value={laundryCustom}
                onChange={(e) => setLaundryCustom(e.target.value)}
              />
            )}
          </div>
          <div>
            <FieldLabel htmlFor="laundry-qty">Quantity</FieldLabel>
            <Input
              id="laundry-qty"
              className="mt-1"
              type="number"
              min="1"
              step="1"
              value={laundryQty}
              onChange={(e) => setLaundryQty(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="laundry-price">Price (K)</FieldLabel>
            <Input
              id="laundry-price"
              className="mt-1"
              type="number"
              min="0"
              step="0.01"
              value={laundryPrice}
              onChange={(e) => setLaundryPrice(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="laundry-payment">Payment</FieldLabel>
            <select
              id="laundry-payment"
              className={field}
              value={laundryMethod}
              onChange={(e) => setLaundryMethod(e.target.value as SaleMethod)}
            >
              {PAYMENT_METHODS.map((m) => (
                <option key={m}>{m}</option>
              ))}
              <option value="Room Charge">Charge to room bill</option>
            </select>
          </div>
          <div className="flex items-end gap-4 xl:col-span-3">
            <p className="pb-2 font-semibold">Total: {money(laundryTotal)}</p>
            <Button
              className="rounded-full px-6"
              disabled={
                !laundryItem || (laundryItem === "custom" && !laundryCustom.trim()) || !laundryRoom
              }
              onClick={addLaundry}
            >
              Record laundry
            </Button>
          </div>
        </div>
      </section>

      <section className="mt-8 rounded-3xl border bg-card p-5 shadow-sm">
        <h2 className="mb-4 text-xl font-bold">Current guests</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] text-left text-sm">
            <thead className="border-b text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                {[
                  "Guest / team",
                  "Room",
                  "Dates",
                  "Nights",
                  "Days left",
                  "Nights paid",
                  "PAX",
                  "Total",
                  "Paid",
                  "Balance",
                  "",
                ].map((h) => (
                  <th key={h} className="p-3">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!inHouse.length && (
                <tr>
                  <td colSpan={11} className="p-6 text-center text-muted-foreground">
                    No guests checked in.
                  </td>
                </tr>
              )}
              {inHouse.map((r) => {
                const folio = roomFolio(r, sales);
                const p = reservationPaid(r);
                return (
                  <tr key={r.id} className="border-b">
                    <td className="p-3">
                      <p className="font-semibold">{r.group_name ?? r.guest_name}</p>
                      {r.group_id && (
                        <p className="text-xs text-primary">Team · {groupFor(r).length} rooms</p>
                      )}
                      {r.team_members?.map((member) => (
                        <p key={member.id} className="text-xs text-muted-foreground">
                          {member.name} · {member.title}
                          {member.isLeader ? " · Team leader" : ""}
                        </p>
                      ))}
                      <p className="text-xs text-muted-foreground">{r.phone ?? ""}</p>
                    </td>
                    <td className="p-3">{roomLabel(r.room_number ?? "-")}</td>
                    <td className="p-3">
                      {r.check_in_date} → {scheduledCheckout(r.check_out_date, r.check_out_time)}
                    </td>
                    <td className="p-3">{nightsBetween(r.check_in_date, r.check_out_date)}</td>
                    <td className="p-3">
                      {daysRemaining(r.check_out_date, today) === 0
                        ? r.check_out_date < today
                          ? "Overdue"
                          : "Today"
                        : daysRemaining(r.check_out_date, today)}
                    </td>
                    <td className="p-3">
                      {paidNights(r)}/{nightsBetween(r.check_in_date, r.check_out_date)}
                    </td>
                    <td className="p-3">{r.num_guests}</td>
                    <td className="p-3">{money(folio)}</td>
                    <td className="p-3">{money(p)}</td>
                    <td className="p-3 font-bold">{money(Math.max(0, folio - p))}</td>
                    <td className="p-3">
                      <div className="flex justify-end gap-2">
                        <Button size="sm" variant="outline" onClick={() => setEditFor(r)}>
                          Edit guest
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setPaymentGroup(groupFor(r));
                            setPayFor(r);
                          }}
                        >
                          {r.group_id ? "Team payment" : "Payment"}
                        </Button>
                        <Button
                          size="sm"
                          className="bg-brand-navy text-primary-foreground hover:bg-brand-navy/90"
                          onClick={() => {
                            setCheckoutGroup(groupFor(r));
                            setOutFor(r);
                          }}
                        >
                          {r.group_id ? "Check out team" : "Check-Out"}
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section
        className="mt-8 rounded-3xl border bg-card p-5 shadow-sm"
        aria-labelledby="guest-stay-history-heading"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-primary" aria-hidden="true" />
            <div>
              <h2 id="guest-stay-history-heading" className="text-xl font-bold">
                Guest check-in/out history
              </h2>
              <p className="text-sm text-muted-foreground">
                Search retained stays by guest, phone, room, or the staff who checked them in or
                out.
              </p>
            </div>
          </div>
          <Link
            to="/attendance"
            className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium hover:bg-accent"
          >
            <Users className="h-4 w-4" aria-hidden="true" />
            Staff check-in/out log
          </Link>
        </div>
        <div className="mb-4 grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_auto]">
          <Input
            aria-label="Search guest check-in/out history"
            placeholder="Guest, phone, room, team, or staff"
            value={historySearch}
            onChange={(event) => setHistorySearch(event.target.value)}
          />
          <label className="text-xs font-medium text-muted-foreground">
            Check-in from
            <Input
              aria-label="History check-in from"
              type="date"
              className="mt-1"
              value={historyFromDate}
              onChange={(event) => setHistoryFromDate(event.target.value)}
            />
          </label>
          <label className="text-xs font-medium text-muted-foreground">
            Check-in to
            <Input
              aria-label="History check-in to"
              type="date"
              className="mt-1"
              value={historyToDate}
              onChange={(event) => setHistoryToDate(event.target.value)}
            />
          </label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1400px] text-left text-sm">
            <thead className="border-b text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                {[
                  "Guest / team",
                  "Phone",
                  "Room",
                  "Check-in date / time",
                  "Checked in by",
                  "Check-out date / time",
                  "Checked out by",
                  "Status",
                  "Corrections",
                ].map((heading) => (
                  <th key={heading} className="p-3">
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!guestStayHistory.length ? (
                <tr>
                  <td colSpan={9} className="p-6 text-center text-muted-foreground">
                    {reservations.some(
                      (reservation) =>
                        reservation.confirmed_at ||
                        reservation.checked_out_at ||
                        reservation.status === "Confirmed Check-In" ||
                        reservation.status === "Checked-Out",
                    )
                      ? "No guest stays match these filters."
                      : "No guest check-in/out history has been recorded yet."}
                  </td>
                </tr>
              ) : (
                guestStayHistory.map((reservation) => (
                  <tr key={reservation.id} className="border-b last:border-0">
                    <td className="p-3">
                      <p className="font-semibold">
                        {reservation.group_name ?? reservation.guest_name}
                      </p>
                      {reservation.team_members?.map((member) => (
                        <p key={member.id} className="text-xs text-muted-foreground">
                          {member.name} · {member.title}
                          {member.isLeader ? " · Team leader" : ""}
                        </p>
                      ))}
                    </td>
                    <td className="p-3">{reservation.phone || "—"}</td>
                    <td className="p-3">
                      {reservation.room_number || reservation.preferred_room
                        ? roomLabel(reservation.room_number ?? reservation.preferred_room ?? "")
                        : "—"}
                    </td>
                    <td className="p-3">
                      {formatHistoryDateTime(
                        reservation.confirmed_at,
                        `${reservation.check_in_date} · time not recorded`,
                      )}
                    </td>
                    <td className="p-3">
                      {reservation.confirmed_by ?? "Not recorded"}
                      {reservation.confirmed_role ? ` · ${reservation.confirmed_role}` : ""}
                    </td>
                    <td className="p-3">
                      {formatHistoryDateTime(
                        reservation.checked_out_at,
                        reservation.status === "Checked-Out"
                          ? `${reservation.check_out_date} · time not recorded`
                          : "Not checked out",
                      )}
                    </td>
                    <td className="p-3">
                      {reservation.checked_out_by ?? "Not recorded"}
                      {reservation.checked_out_role ? ` · ${reservation.checked_out_role}` : ""}
                    </td>
                    <td className="p-3">{reservation.status}</td>
                    <td className="p-3">
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" onClick={() => setEditFor(reservation)}>
                          Edit guest
                        </Button>
                        {reservation.status === "Checked-Out" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              if (
                                !window.confirm(
                                  "Mark this stay as a duplicate or incorrect entry? It will remain in history as Cancelled; no payments or records will be deleted.",
                                )
                              ) {
                                return;
                              }
                              try {
                                cancelReservation(
                                  reservation,
                                  "Duplicate or incorrect check-in/out history entry",
                                );
                                toast.success("Entry marked as cancelled and retained in history.");
                              } catch (error) {
                                toast.error(
                                  error instanceof Error
                                    ? error.message
                                    : "Could not update the history entry.",
                                );
                              }
                            }}
                          >
                            Mark duplicate
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          Showing {guestStayHistory.length} stay{guestStayHistory.length === 1 ? "" : "s"}. Check-in
          dates can be filtered across previous years.
        </p>
      </section>

      <section
        className="mt-8 rounded-3xl border bg-card p-5 shadow-sm"
        aria-labelledby="guest-contacts-heading"
      >
        <div className="mb-4 flex items-center gap-2">
          <Phone className="h-5 w-5 text-primary" aria-hidden="true" />
          <div>
            <h2 id="guest-contacts-heading" className="text-xl font-bold">
              Guest contact numbers
            </h2>
            <p className="text-sm text-muted-foreground">
              Save and find guest phone numbers for follow-up and communications.
            </p>
          </div>
        </div>
        <div className="grid gap-3 md:grid-cols-[1fr_1fr_auto]">
          <div>
            <FieldLabel htmlFor="contact-guest-name">Guest name</FieldLabel>
            <Input
              id="contact-guest-name"
              className="mt-1"
              value={contactName}
              onChange={(event) => setContactName(event.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="contact-guest-phone">Contact number</FieldLabel>
            <Input
              id="contact-guest-phone"
              className="mt-1"
              type="tel"
              autoComplete="tel"
              value={contactPhone}
              onChange={(event) => setContactPhone(event.target.value)}
            />
          </div>
          <Button className="self-end" onClick={saveGuestContact}>
            Save guest number
          </Button>
        </div>
        <div className="mt-5">
          <Input
            aria-label="Search guest contacts"
            placeholder="Search saved guest names or numbers"
            value={contactSearch}
            onChange={(event) => setContactSearch(event.target.value)}
          />
          <div className="mt-3 divide-y rounded-xl border">
            {!shownGuestContacts.length ? (
              <p className="p-4 text-center text-sm text-muted-foreground">
                {profiles.length
                  ? "No guest contacts match your search."
                  : "No guest contacts saved yet."}
              </p>
            ) : (
              shownGuestContacts.map((profile) => {
                const hasNumber = profile.phone.trim() && profile.phone !== "Not recorded";
                return (
                  <div
                    key={profile.id}
                    className="flex flex-wrap items-center justify-between gap-3 p-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{profile.full_name}</p>
                      <p className="text-sm text-muted-foreground">
                        {hasNumber ? profile.phone : "No number saved"}
                      </p>
                    </div>
                    {hasNumber && (
                      <a
                        className="inline-flex items-center gap-2 rounded-full border px-3 py-2 text-sm font-medium text-primary hover:bg-muted"
                        href={`tel:${profile.phone.replace(/[^\d+]/g, "")}`}
                        aria-label={`Call ${profile.full_name}`}
                      >
                        <Phone className="h-4 w-4" aria-hidden="true" />
                        Call
                      </a>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </section>

      <PaymentDialog
        res={payFor}
        groupReservations={paymentGroup}
        sales={sales}
        payments={payments}
        propertyName={property?.name ?? code}
        suggest={suggest}
        onClose={() => {
          setPayFor(null);
          setPaymentGroup([]);
        }}
      />
      <TeamCheckInDialog
        open={teamCheckInOpen}
        propertyCode={code}
        propertyName={property?.name ?? code}
        rooms={vacant}
        savedRosters={teamRosters}
        onClose={() => setTeamCheckInOpen(false)}
      />
      {editFor && (
        <GuestDetailsDialog
          key={editFor.id}
          res={editFor}
          profile={findGuestProfile(profiles, editFor.phone ?? "", editFor.guest_name)}
          onClose={() => setEditFor(null)}
          onSave={saveGuestDetails}
        />
      )}
      <Dialog
        open={!!outFor}
        onOpenChange={(o) => {
          if (!o) {
            setOutFor(null);
            setCheckoutGroup([]);
          }
        }}
      >
        <DialogContent className="rounded-3xl">
          <DialogHeader>
            <DialogTitle>
              Check out {outFor?.group_name ?? outFor?.guest_name}
              {checkoutReservations.length > 1 ? ` · ${checkoutReservations.length} rooms` : ""}?
            </DialogTitle>
          </DialogHeader>
          {outFor && (
            <p className="text-sm">
              Rooms{" "}
              <b>
                {checkoutReservations
                  .map((reservation) =>
                    roomLabel(reservation.room_number ?? reservation.preferred_room ?? "-"),
                  )
                  .join(", ")}
              </b>{" "}
              · Balance <b>{money(checkoutBalance)}</b>. All selected rooms will be marked Needs
              Cleaning.
            </p>
          )}
          {outFor && (
            <div className="rounded-xl border bg-brand-soft p-4 text-sm">
              <p className="mb-2 font-semibold">Folio breakdown</p>
              {[
                [
                  "Room",
                  checkoutReservations.reduce(
                    (sum, reservation) => sum + reservationTotal(reservation),
                    0,
                  ),
                ],
                [
                  "Bar / Restaurant / Extras",
                  checkoutTotal -
                    checkoutReservations.reduce(
                      (sum, reservation) => sum + reservationTotal(reservation),
                      0,
                    ),
                ],
                ["Paid", checkoutPaid],
              ].map(([label, value]) => (
                <div
                  key={String(label)}
                  className="flex justify-between border-t py-2 first:border-t-0"
                >
                  <span>{label}</span>
                  <b>{money(Number(value))}</b>
                </div>
              ))}
            </div>
          )}
          {outFor && checkoutBalance > 0 && (
            <>
              <Label htmlFor="checkout-due-date">Balance due date</Label>
              <Input
                id="checkout-due-date"
                type="date"
                min={today}
                value={checkoutDueDate}
                onChange={(e) => setCheckoutDueDate(e.target.value)}
              />
              <Label htmlFor="checkout-reason">Reason for remaining balance</Label>
              <Input
                id="checkout-reason"
                value={checkoutReason}
                onChange={(e) => setCheckoutReason(e.target.value)}
              />
            </>
          )}
          <Button
            className="rounded-full"
            disabled={
              !!outFor && checkoutBalance > 0 && (!checkoutDueDate || !checkoutReason.trim())
            }
            onClick={() => {
              try {
                if (outFor) {
                  const currentRooms = getRooms();
                  const roomsToCheckOut = checkoutReservations.map((reservation) => {
                    const room = currentRooms.find((item) => item.reservationId === reservation.id);
                    if (!room)
                      throw new Error(
                        `Room for ${reservation.group_name ?? reservation.guest_name} was not found.`,
                      );
                    return { reservation, room };
                  });
                  for (const { reservation, room } of roomsToCheckOut) {
                    const total = roomFolio(reservation, sales);
                    checkOut(room, total > reservationPaid(reservation) ? "Unpaid" : "Paid", {
                      total,
                      payment_due_date: checkoutDueDate,
                      payment_reason: checkoutReason,
                    });
                  }
                  toast.success(
                    checkoutReservations.length > 1
                      ? `${outFor.group_name ?? outFor.guest_name} checked out of all rooms.`
                      : `${outFor.guest_name} checked out.`,
                  );
                }
                setOutFor(null);
                setCheckoutGroup([]);
                setCheckoutDueDate("");
                setCheckoutReason("");
              } catch (error) {
                toast.error(
                  error instanceof Error ? error.message : "Could not check out the guest.",
                );
              }
            }}
          >
            Confirm Check-Out
          </Button>
          <ViaFooter />
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}

function FieldLabel(props: ComponentProps<typeof Label>) {
  return (
    <Label
      {...props}
      className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
    />
  );
}

function GuestDetailsDialog({
  res,
  profile,
  onClose,
  onSave,
}: {
  res: Reservation;
  profile: GuestProfile | undefined;
  onClose: () => void;
  onSave: (details: GuestDetails) => void;
}) {
  const [guestName, setGuestName] = useState(res.guest_name);
  const [phone, setPhone] = useState(res.phone ?? "");
  const [numGuests, setNumGuests] = useState(String(res.num_guests || 1));
  const [notes, setNotes] = useState(res.notes ?? "");
  const [email, setEmail] = useState(profile?.email ?? "");
  const [address, setAddress] = useState(profile?.address ?? "");
  const [idNumber, setIdNumber] = useState(profile?.id_number ?? "");

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="rounded-3xl">
        <DialogHeader>
          <DialogTitle>Edit guest details</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <FieldLabel htmlFor="edit-guest-name">Guest name</FieldLabel>
            <Input
              id="edit-guest-name"
              className="mt-1"
              value={guestName}
              onChange={(event) => setGuestName(event.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="edit-guest-phone">Phone</FieldLabel>
            <Input
              id="edit-guest-phone"
              className="mt-1"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="edit-guest-count">Number of guests (PAX)</FieldLabel>
            <Input
              id="edit-guest-count"
              className="mt-1"
              type="number"
              min="1"
              step="1"
              value={numGuests}
              onChange={(event) => setNumGuests(event.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="edit-guest-email">Email</FieldLabel>
            <Input
              id="edit-guest-email"
              className="mt-1"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="edit-guest-id">ID / NRC number</FieldLabel>
            <Input
              id="edit-guest-id"
              className="mt-1"
              value={idNumber}
              onChange={(event) => setIdNumber(event.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="edit-guest-address">Address</FieldLabel>
            <Input
              id="edit-guest-address"
              className="mt-1"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <FieldLabel htmlFor="edit-guest-notes">Stay notes</FieldLabel>
            <Textarea
              id="edit-guest-notes"
              className="mt-1"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={
              !guestName.trim() || !Number.isInteger(Number(numGuests)) || Number(numGuests) < 1
            }
            onClick={() =>
              onSave({
                guest_name: guestName,
                phone,
                num_guests: Number(numGuests),
                notes,
                email,
                address,
                id_number: idNumber,
              })
            }
          >
            Save guest details
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TeamCheckInDialog({
  open,
  propertyCode,
  propertyName,
  rooms,
  savedRosters,
  onClose,
}: {
  open: boolean;
  propertyCode: string;
  propertyName: string;
  rooms: Room[];
  savedRosters: SavedTeamRoster[];
  onClose: () => void;
}) {
  const [teamName, setTeamName] = useState("");
  const [phone, setPhone] = useState("");
  const [selectedRooms, setSelectedRooms] = useState<string[]>([]);
  const [rates, setRates] = useState<Record<string, string>>({});
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [inDate, setInDate] = useState(iso(new Date()));
  const [outDate, setOutDate] = useState(iso(new Date(Date.now() + 86400000)));
  const [outTime, setOutTime] = useState("11:00");
  const [method, setMethod] = useState<string>("Cash");
  const [amountPaid, setAmountPaid] = useState("0");
  const [receiptNo, setReceiptNo] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [reason, setReason] = useState("");
  const nights = nightsBetween(inDate, outDate);
  const total = selectedRooms.reduce(
    (sum, roomNumber) =>
      sum +
      (method === "Complimentary"
        ? 0
        : (Number(rates[roomNumber] ?? rooms.find((room) => room.number === roomNumber)?.price) ||
            0) * nights),
    0,
  );
  const paid = method === "Pending" || method === "Complimentary" ? 0 : Number(amountPaid) || 0;
  const balance = Math.max(0, total - paid);
  const rosterValid =
    members.length >= selectedRooms.length &&
    members.every(
      (member) =>
        member.name.trim() && member.title.trim() && selectedRooms.includes(member.room_number),
    ) &&
    members.some((member) => member.isLeader);

  useEffect(() => {
    if (!open) return;
    setTeamName("");
    setPhone("");
    setSelectedRooms([]);
    setRates({});
    setMembers([]);
    setInDate(iso(new Date()));
    setOutDate(iso(new Date(Date.now() + 86400000)));
    setOutTime("11:00");
    setMethod("Cash");
    setAmountPaid("0");
    setReceiptNo("");
    setDueDate("");
    setReason("");
  }, [open]);

  const loadRoster = (name: string) => {
    setTeamName(name);
    const saved = savedRosters.find(
      (roster) => roster.group_name.trim().toLowerCase() === name.trim().toLowerCase(),
    );
    if (saved) {
      setMembers(
        saved.members.map((member) => ({
          ...member,
          id: uid(),
          room_number: "",
        })),
      );
    }
  };

  const submit = async () => {
    try {
      if (!teamName.trim() || !phone.trim())
        throw new Error("Enter the team name and phone number.");
      if (selectedRooms.length < 2) throw new Error("Select at least two vacant rooms.");
      if (outDate <= inDate) throw new Error("Check-out must be after check-in.");
      if (!rosterValid)
        throw new Error("Assign every team member to a room and mark a team leader.");
      if (paid > total) throw new Error("Payment cannot exceed the combined room total.");
      if (balance > 0 && (!dueDate || !reason.trim()))
        throw new Error("Enter a due date and reason for the remaining group balance.");
      const created = walkInTeamCheckIn({
        group_name: teamName.trim(),
        phone: phone.trim(),
        check_in_date: inDate,
        check_out_date: outDate,
        check_out_time: outTime,
        num_guests: members.length,
        rooms: selectedRooms.map((room_number) => ({
          room_number,
          rate:
            Number(
              rates[room_number] ?? rooms.find((room) => room.number === room_number)?.price,
            ) || 0,
        })),
        amount_paid: paid,
        payment_method: method,
        receipt_no: receiptNo.trim(),
        payment_due_date: dueDate,
        payment_reason: reason,
        team_members: members,
      });
      const firstReservation = created[0];
      const payment = read<PaymentRecord[]>(keys.payments(propertyCode), []).find(
        (entry) => entry.group_id === firstReservation?.group_id,
      );
      let invoiceError: unknown;
      if (payment && firstReservation) {
        try {
          const invoice = await generateGuestPaymentInvoicePdf(
            propertyName,
            firstReservation,
            payment,
          );
          invoice.doc.save(invoice.filename);
        } catch (error) {
          invoiceError = error;
        }
      }
      const savedRoster: SavedTeamRoster = {
        group_name: teamName.trim(),
        members: members.map(({ name, title, isLeader }) => ({
          name: name.trim(),
          title: title.trim(),
          isLeader,
        })),
        updated_at: new Date().toISOString(),
      };
      const rosters = read<SavedTeamRoster[]>(keys.teamRosters(propertyCode), []);
      write(keys.teamRosters(propertyCode), [
        savedRoster,
        ...rosters.filter(
          (roster) => roster.group_name.trim().toLowerCase() !== teamName.trim().toLowerCase(),
        ),
      ]);
      toast.success(`${teamName.trim()} checked in to ${selectedRooms.length} rooms.`);
      if (invoiceError) {
        toast.error(
          invoiceError instanceof Error
            ? `Team checked in, but invoice could not be generated: ${invoiceError.message}`
            : "Team checked in, but invoice could not be generated.",
        );
      }
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not check in the team.");
    }
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto rounded-3xl">
        <DialogHeader>
          <DialogTitle>Team check-in · multiple rooms</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <FieldLabel htmlFor="team-name">Team name</FieldLabel>
            <Input
              id="team-name"
              className="mt-1"
              list="saved-team-rosters"
              value={teamName}
              onChange={(event) => loadRoster(event.target.value)}
            />
            <datalist id="saved-team-rosters">
              {savedRosters.map((roster) => (
                <option key={roster.group_name} value={roster.group_name} />
              ))}
            </datalist>
          </div>
          <div>
            <FieldLabel htmlFor="team-phone">Team contact phone</FieldLabel>
            <Input
              id="team-phone"
              className="mt-1"
              type="tel"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
            />
          </div>
          <div>
            <FieldLabel>Vacant rooms and rate per night</FieldLabel>
            <div className="mt-1 max-h-36 space-y-2 overflow-y-auto rounded-lg border p-3">
              {rooms.map((room) => (
                <label key={room.number} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={selectedRooms.includes(room.number)}
                    onChange={(event) => {
                      const next = event.target.checked
                        ? [...selectedRooms, room.number]
                        : selectedRooms.filter((number) => number !== room.number);
                      setSelectedRooms(next);
                      if (event.target.checked)
                        setRates((current) => ({
                          ...current,
                          [room.number]: String(room.price ?? 0),
                        }));
                      else
                        setMembers((current) =>
                          current.map((member) =>
                            member.room_number === room.number
                              ? { ...member, room_number: next[0] ?? "" }
                              : member,
                          ),
                        );
                    }}
                  />
                  <span className="min-w-24">Room {roomLabel(room.number)}</span>
                  <Input
                    aria-label={`Rate per night for room ${room.number}`}
                    className="h-8 max-w-32"
                    type="number"
                    min="0"
                    step="0.01"
                    disabled={!selectedRooms.includes(room.number)}
                    value={rates[room.number] ?? String(room.price ?? 0)}
                    onChange={(event) =>
                      setRates((current) => ({ ...current, [room.number]: event.target.value }))
                    }
                  />
                </label>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="team-checkin-date">Check-in</FieldLabel>
              <Input
                id="team-checkin-date"
                className="mt-1"
                type="date"
                value={inDate}
                onChange={(event) => setInDate(event.target.value)}
              />
            </div>
            <div>
              <FieldLabel htmlFor="team-checkout-date">Check-out</FieldLabel>
              <Input
                id="team-checkout-date"
                className="mt-1"
                type="date"
                min={inDate}
                value={outDate}
                onChange={(event) => setOutDate(event.target.value)}
              />
            </div>
          </div>
          <div>
            <FieldLabel htmlFor="team-out-time">Check-out time</FieldLabel>
            <Input
              id="team-out-time"
              className="mt-1"
              type="time"
              value={outTime}
              onChange={(event) => setOutTime(event.target.value)}
            />
          </div>
          <section className="space-y-3 rounded-xl border p-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="font-semibold">Team members and room assignment</h3>
                <p className="text-xs text-muted-foreground">
                  Multiple people can share one room. Mark the team leader.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  setMembers((current) => [
                    ...current,
                    {
                      id: uid(),
                      name: "",
                      title: "Team member",
                      isLeader: false,
                      room_number: selectedRooms[0] ?? "",
                    },
                  ])
                }
              >
                Add member
              </Button>
            </div>
            {members.map((member, index) => (
              <div key={member.id} className="grid gap-2 rounded-lg bg-muted/40 p-3 sm:grid-cols-2">
                <Input
                  aria-label={`Team member ${index + 1} name`}
                  placeholder="Member name"
                  value={member.name}
                  onChange={(event) =>
                    setMembers((current) =>
                      current.map((item) =>
                        item.id === member.id ? { ...item, name: event.target.value } : item,
                      ),
                    )
                  }
                />
                <Input
                  aria-label={`Team member ${index + 1} role`}
                  placeholder="Role (Coach, Captain, Doctor, Manager, Physio...)"
                  value={member.title}
                  onChange={(event) =>
                    setMembers((current) =>
                      current.map((item) =>
                        item.id === member.id ? { ...item, title: event.target.value } : item,
                      ),
                    )
                  }
                />
                <select
                  aria-label={`Room for team member ${index + 1}`}
                  className={field}
                  value={member.room_number}
                  onChange={(event) =>
                    setMembers((current) =>
                      current.map((item) =>
                        item.id === member.id ? { ...item, room_number: event.target.value } : item,
                      ),
                    )
                  }
                >
                  <option value="">Select room</option>
                  {selectedRooms.map((roomNumber) => (
                    <option key={roomNumber} value={roomNumber}>
                      Room {roomLabel(roomNumber)}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={member.isLeader}
                    onChange={(event) =>
                      setMembers((current) =>
                        current.map((item) =>
                          item.id === member.id
                            ? { ...item, isLeader: event.target.checked }
                            : item,
                        ),
                      )
                    }
                  />
                  Team leader
                </label>
              </div>
            ))}
          </section>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="team-payment-method">Payment method</FieldLabel>
              <select
                id="team-payment-method"
                className={field}
                value={method}
                onChange={(event) => setMethod(event.target.value)}
              >
                {FD_METHODS.map((paymentMethod) => (
                  <option key={paymentMethod}>{paymentMethod}</option>
                ))}
              </select>
            </div>
            <div>
              <FieldLabel htmlFor="team-amount-paid">Amount paid</FieldLabel>
              <Input
                id="team-amount-paid"
                className="mt-1"
                type="number"
                min="0"
                max={total}
                step="0.01"
                disabled={method === "Pending" || method === "Complimentary"}
                value={paid}
                onChange={(event) => setAmountPaid(event.target.value)}
              />
            </div>
          </div>
          <p className="text-sm font-semibold">
            {selectedRooms.length} rooms · {nights} nights · Total {money(total)} · Balance{" "}
            {money(balance)}
          </p>
          {paid > 0 && (
            <div>
              <FieldLabel htmlFor="team-receipt">Receipt / invoice number</FieldLabel>
              <Input
                id="team-receipt"
                className="mt-1"
                value={receiptNo}
                onChange={(event) => setReceiptNo(event.target.value)}
                placeholder="Leave blank to generate"
              />
            </div>
          )}
          {balance > 0 && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <FieldLabel htmlFor="team-due-date">Balance due date</FieldLabel>
                <Input
                  id="team-due-date"
                  className="mt-1"
                  type="date"
                  value={dueDate}
                  onChange={(event) => setDueDate(event.target.value)}
                />
              </div>
              <div>
                <FieldLabel htmlFor="team-due-reason">Reason for balance</FieldLabel>
                <Input
                  id="team-due-reason"
                  className="mt-1"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </div>
            </div>
          )}
          <Button
            type="button"
            className="w-full"
            disabled={
              !teamName.trim() ||
              !phone.trim() ||
              selectedRooms.length < 2 ||
              !rosterValid ||
              outDate <= inDate ||
              paid > total ||
              (balance > 0 && (!dueDate || !reason.trim()))
            }
            onClick={submit}
          >
            Check in team
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PaymentDialog({
  res,
  groupReservations,
  sales,
  payments,
  propertyName,
  suggest,
  onClose,
}: {
  res: Reservation | null;
  groupReservations: Reservation[];
  sales: Sale[];
  payments: PaymentRecord[];
  propertyName: string;
  suggest: () => string;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<string>("Cash");
  const [receipt, setReceipt] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [reason, setReason] = useState("");
  const stayGroup = res ? (groupReservations.length ? groupReservations : [res]) : [];
  const folioTotal = stayGroup.reduce((sum, reservation) => sum + roomFolio(reservation, sales), 0);
  const due = Math.max(
    0,
    stayGroup.reduce(
      (sum, reservation) => sum + roomFolio(reservation, sales) - reservationPaid(reservation),
      0,
    ),
  );
  const alreadyPaid = stayGroup.reduce((sum, reservation) => sum + reservationPaid(reservation), 0);
  const remaining = Math.max(0, due - (Number(amount) || 0));
  const groupId = stayGroup[0]?.group_id;
  const paymentHistory = payments
    .filter((payment) =>
      groupId
        ? payment.group_id === groupId ||
          stayGroup.some((reservation) => payment.reservation_id === reservation.id)
        : payment.reservation_id === res?.id || payment.guest_id === res?.id,
    )
    .sort((left, right) => right.date.localeCompare(left.date));
  return (
    <Dialog
      open={!!res}
      onOpenChange={(o) => {
        if (!o) {
          onClose();
          setAmount("");
          setReceipt("");
          setDueDate("");
          setReason("");
        }
      }}
    >
      <DialogContent className="rounded-3xl">
        <DialogHeader>
          <DialogTitle>
            Record {groupId ? "team payment" : "payment"} ·{" "}
            {groupId ? (stayGroup[0]?.group_name ?? res?.guest_name) : res?.guest_name}
          </DialogTitle>
        </DialogHeader>
        {res && (
          <div className="rounded-xl border bg-brand-soft p-3 text-sm">
            <p className="mb-2 font-semibold">Payment balance</p>
            {[
              [
                "Accommodation total",
                stayGroup.reduce((sum, reservation) => sum + reservationTotal(reservation), 0),
              ],
              [
                "Additional room charges",
                folioTotal -
                  stayGroup.reduce((sum, reservation) => sum + reservationTotal(reservation), 0),
              ],
              ["Already paid", alreadyPaid],
              ["Balance before this payment", due],
              ["Balance after this payment", remaining],
            ].map(([label, value]) => (
              <div
                key={String(label)}
                className="flex justify-between border-t py-2 first:border-t-0"
              >
                <span>{label}</span>
                <b>{money(Number(value))}</b>
              </div>
            ))}
          </div>
        )}
        {res && (
          <section className="space-y-2">
            <h3 className="font-semibold">Payment history and invoices</h3>
            {!paymentHistory.length ? (
              <p className="rounded-lg border p-3 text-sm text-muted-foreground">
                No payment history recorded for this stay yet.
              </p>
            ) : (
              <ul className="max-h-48 space-y-2 overflow-y-auto">
                {paymentHistory.map((payment) => (
                  <li
                    key={payment.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
                  >
                    <div>
                      <p className="font-semibold">
                        {money(payment.amount)} · {payment.method}
                      </p>
                      <p className="text-muted-foreground">
                        {new Date(payment.date).toLocaleString()} · Invoice{" "}
                        {payment.invoice_no ?? payment.reference ?? payment.id} · Balance{" "}
                        {money(payment.balance_after ?? 0)}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        if (!res) return;
                        try {
                          const invoice = await generateGuestPaymentInvoicePdf(
                            propertyName,
                            res,
                            payment,
                          );
                          invoice.doc.save(invoice.filename);
                        } catch (error) {
                          toast.error(
                            error instanceof Error
                              ? error.message
                              : "Could not generate the invoice.",
                          );
                        }
                      }}
                    >
                      <Download className="h-4 w-4" /> Invoice
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        <Label htmlFor="pay-amt">Payment amount (K)</Label>
        <Input
          id="pay-amt"
          type="number"
          min="0"
          max={due}
          step="0.01"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <Label htmlFor="pay-m">Payment method</Label>
        <select
          id="pay-m"
          className={field}
          value={method}
          onChange={(e) => setMethod(e.target.value)}
        >
          {PAYMENT_METHODS.filter((m) => m !== "Complimentary").map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        <Label htmlFor="pay-r">Receipt number</Label>
        <div className="flex gap-2">
          <Input id="pay-r" value={receipt} onChange={(e) => setReceipt(e.target.value)} />
          <Button variant="outline" onClick={() => setReceipt(suggest())}>
            Suggest
          </Button>
        </div>
        {remaining > 0 && (
          <>
            <Label htmlFor="payment-due-date">Remaining balance due date</Label>
            <Input
              id="payment-due-date"
              type="date"
              min={iso(new Date())}
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
            <Label htmlFor="payment-reason">Reason for remaining balance</Label>
            <Input id="payment-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          </>
        )}
        <Button
          className="rounded-full"
          disabled={
            !res ||
            !(Number(amount) > 0) ||
            Number(amount) > due ||
            !receipt.trim() ||
            (remaining > 0 && (!dueDate || !reason.trim()))
          }
          onClick={async () => {
            if (!res) return;
            let payment: PaymentRecord;
            try {
              payment =
                stayGroup.length > 1
                  ? recordGroupPayment(stayGroup, Number(amount), method, receipt.trim(), {
                      totals: stayGroup.map((reservation) => ({
                        reservation_id: reservation.id,
                        total: roomFolio(reservation, sales),
                      })),
                      payment_due_date: dueDate,
                      payment_reason: reason,
                    })
                  : recordPayment(res, Number(amount), method, receipt.trim(), {
                      total: folioTotal,
                      payment_due_date: dueDate,
                      payment_reason: reason,
                    });
            } catch (error) {
              toast.error(error instanceof Error ? error.message : "Could not record payment.");
              return;
            }
            onClose();
            setAmount("");
            setReceipt("");
            setDueDate("");
            setReason("");
            try {
              const invoice = await generateGuestPaymentInvoicePdf(propertyName, res, payment);
              invoice.doc.save(invoice.filename);
              toast.success(`Payment recorded · Invoice ${invoice.invoiceNumber}`);
            } catch (error) {
              toast.error(
                error instanceof Error
                  ? `Payment recorded, but invoice could not be generated: ${error.message}`
                  : "Payment recorded, but invoice could not be generated.",
              );
            }
          }}
        >
          Save Payment
        </Button>
      </DialogContent>
    </Dialog>
  );
}
