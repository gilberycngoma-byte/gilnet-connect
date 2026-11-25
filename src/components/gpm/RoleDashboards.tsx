import { useEffect, useState, type ReactNode } from "react";
import {
  Building2,
  Users,
  BedDouble,
  Wallet,
  Plus,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  CalendarDays,
  CreditCard,
  MessageSquare,
  Package,
  Settings,
  TrendingUp,
  Bell,
  LockKeyhole,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/gpm/AppShell";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSession } from "@/lib/auth";
import { keys, uid, useStored, write } from "@/lib/db";
import { usePropertyActivity } from "@/lib/activity";
import { money } from "@/lib/payments";
import type { PaymentRecord, Property, Reservation, Room } from "@/lib/types";
import { saleDate, saleRevenue, type Sale } from "@/lib/restaurant";

type PaymentLedgerEntry = {
  id: string;
  date: string;
  source: string;
  purpose: string;
  method: string;
  amount: number;
  receipt: string;
};

function propertyDate(date: Date) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Africa/Lusaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function PropertyAdminDashboard() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const property = useStored<Property | null>(keys.property(code), null);
  const rooms = useStored<Room[]>(keys.rooms(code), []);
  const reservations = useStored<Reservation[]>(keys.reservations(code), []);
  const sales = useStored<Sale[]>(keys.sales(code), []);
  const payments = useStored<PaymentRecord[]>(keys.payments(code), []);
  const { activities, connection, error: activityError } = usePropertyActivity(code);

  const today = propertyDate(new Date());
  const inHouse = reservations.filter((item) => item.status === "Confirmed Check-In");
  const occupied = rooms.filter((room) => room.status === "Occupied").length;
  const vacant = rooms.filter((room) => room.status === "Available").length;
  const salesToday = sales.filter(
    (sale) =>
      saleDate(sale) === today &&
      sale.method !== "Room Charge" &&
      sale.method !== "Complimentary" &&
      sale.method !== "Pending",
  );
  const roomPaymentsToday = payments
    .filter((payment) => payment.date.slice(0, 10) === today)
    .reduce((total, payment) => total + payment.amount, 0);
  const paymentLedger: PaymentLedgerEntry[] = [
    ...payments.map((payment) => ({
      id: `payment-${payment.id}`,
      date: payment.date,
      source: `Front Desk · ${payment.received_by || "Staff"}`,
      purpose: payment.group_name
        ? `${payment.group_name} · Rooms ${(payment.room_numbers ?? []).join(", ")}`
        : `${payment.guest_name || "Guest"}${payment.room_number ? ` · Room ${payment.room_number}` : ""}`,
      method: payment.method,
      amount: payment.amount,
      receipt: payment.invoice_no || payment.reference || "—",
    })),
    ...sales
      .filter(
        (sale) =>
          sale.method !== "Room Charge" &&
          sale.method !== "Complimentary" &&
          sale.method !== "Pending",
      )
      .map((sale) => ({
        id: `sale-${sale.id}`,
        date: sale.created_at,
        source: `${sale.service ?? "Restaurant"} · ${sale.staff || "Staff"}`,
        purpose:
          sale.items.map((item) => `${item.quantity}× ${item.name}`).join(", ") ||
          sale.service ||
          "Sale",
        method: sale.method,
        amount: saleRevenue(sale),
        receipt: sale.receipt_no || "—",
      })),
  ].sort((left, right) => right.date.localeCompare(left.date));
  const departments = ["rooms", "restaurant", "bar", "laundry", "other"];
  const departmentSales = departments.map((department) => ({
    department,
    sales:
      department === "rooms"
        ? roomPaymentsToday
        : salesToday
            .filter((sale) => (sale.service ?? "Restaurant").toLowerCase().startsWith(department))
            .reduce((total, sale) => total + saleRevenue(sale), 0),
  }));

  if (session?.role !== "property_admin" && session?.role !== "Admin") {
    return (
      <AppShell title="Access denied" hidePageHeading>
        <section className="mx-auto max-w-md rounded-2xl border bg-card p-8 text-center">
          <AlertTriangle className="mx-auto h-10 w-10 text-destructive" />
          <h1 className="mt-4 text-2xl font-bold">Property Admin access required</h1>
        </section>
      </AppShell>
    );
  }

  return (
    <AppShell title="Property Admin Dashboard" hidePageHeading>
      <div className="mb-5 overflow-hidden rounded-[28px] border border-brand-border bg-[#081b33] text-white shadow-sm">
        <div className="flex flex-col gap-5 px-5 py-6 sm:px-7 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="mb-3 flex items-center gap-2">
              <span className="rounded-full bg-white/10 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.18em] text-cyan-200">
                Property Admin
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/15 px-3 py-1 text-xs font-semibold text-emerald-300">
                <span
                  className={`h-2 w-2 rounded-full ${connection === "live" ? "bg-emerald-400" : "bg-amber-400"}`}
                />
                {connection === "live"
                  ? "Live operations"
                  : connection === "connecting"
                    ? "Connecting"
                    : "Offline"}
              </span>
            </div>
            <h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
              {property?.name ?? "My Property"}
            </h1>
            <p className="mt-2 text-sm text-slate-300">
              Today’s operating overview ·{" "}
              {new Date().toLocaleDateString("en-ZM", {
                weekday: "long",
                day: "numeric",
                month: "long",
              })}
            </p>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          [
            "Guests in-house",
            inHouse.reduce((total, item) => total + (item.num_guests || 1), 0),
            Users,
            "text-cyan-300",
            "bg-cyan-400/10",
          ],
          ["Vacant rooms", vacant, BedDouble, "text-emerald-300", "bg-emerald-400/10"],
          ["Occupied rooms", occupied, Building2, "text-amber-300", "bg-amber-400/10"],
          [
            "Revenue today",
            money(
              roomPaymentsToday + salesToday.reduce((total, sale) => total + saleRevenue(sale), 0),
            ),
            Wallet,
            "text-violet-300",
            "bg-violet-400/10",
          ],
        ].map(([label, value, Icon, iconTone, iconBackground]) => (
          <section
            key={String(label)}
            className="rounded-2xl border border-brand-border bg-card p-4 shadow-sm"
          >
            <div className={`grid h-9 w-9 place-items-center rounded-xl ${String(iconBackground)}`}>
              <Icon className={`h-5 w-5 ${String(iconTone)}`} />
            </div>
            <p className="mt-3 text-xs font-medium text-muted-foreground">{String(label)}</p>
            <p className="mt-1 text-2xl font-extrabold">{value as ReactNode}</p>
          </section>
        ))}
      </div>
      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.55fr)_minmax(280px,0.75fr)]">
        <div className="space-y-5">
          <section className="rounded-2xl border border-brand-border bg-card p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-primary">
                  Live property feed
                </p>
                <h2 className="mt-1 text-xl font-bold">Recent activity</h2>
              </div>
              <button
                type="button"
                className="text-sm font-semibold text-primary"
                onClick={() => window.location.assign("/activity")}
              >
                View all
              </button>
            </div>
            {activityError && (
              <p role="status" className="mt-3 text-xs text-amber-700">
                {activityError}
              </p>
            )}
            <div className="mt-4 space-y-3">
              {activities.slice(0, 5).map((activity) => (
                <article key={activity.id} className="border-b pb-3 last:border-0 last:pb-0">
                  <p className="text-sm font-semibold">{activity.action}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {activity.user_name} · {new Date(activity.timestamp).toLocaleString()}
                    {activity.room_number ? ` · Room ${activity.room_number}` : ""}
                  </p>
                </article>
              ))}
              {activities.length === 0 && !activityError && (
                <p className="text-sm text-muted-foreground">No property activity recorded yet.</p>
              )}
            </div>
          </section>
          <section className="rounded-2xl border border-brand-border bg-card p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-primary">
                  Operations
                </p>
                <h2 className="mt-1 text-xl font-bold">Revenue by department</h2>
              </div>
              <TrendingUp className="h-5 w-5 text-emerald-500" />
            </div>
            <div className="mt-4 space-y-3">
              {departmentSales.map((row) => {
                const max = Math.max(...departmentSales.map((item) => item.sales), 1);
                const width = `${Math.max(8, (row.sales / max) * 100)}%`;
                return (
                  <div key={row.department}>
                    <div className="mb-1.5 flex items-center justify-between text-sm">
                      <span className="capitalize text-muted-foreground">{row.department}</span>
                      <b>{money(row.sales)}</b>
                    </div>
                    <div className="h-2 rounded-full bg-muted">
                      <div className="h-2 rounded-full bg-primary" style={{ width }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
          <section className="overflow-hidden rounded-2xl border border-brand-border bg-card shadow-sm">
            <div className="flex flex-wrap items-end justify-between gap-2 border-b p-5">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-primary">
                  Payment records
                </p>
                <h2 className="mt-1 text-xl font-bold">All payments</h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  Room payments and settled Restaurant, Bar, and Laundry sales.
                </p>
              </div>
              <span className="text-sm font-semibold text-muted-foreground">
                {paymentLedger.length} records
              </span>
            </div>
            <div className="max-h-[32rem] overflow-auto">
              <table className="w-full min-w-[880px] text-left text-sm">
                <thead className="sticky top-0 border-b bg-brand-soft text-xs uppercase tracking-wider text-muted-foreground">
                  <tr>
                    {["Date", "From", "For", "Method", "Amount", "Receipt No."].map((heading) => (
                      <th key={heading} className="whitespace-nowrap px-3 py-2 font-semibold">
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {paymentLedger.map((payment) => (
                    <tr key={payment.id} className="border-b last:border-0">
                      <td className="whitespace-nowrap px-3 py-2">
                        {new Date(payment.date).toLocaleString(undefined, {
                          timeZone: "Africa/Lusaka",
                        })}
                      </td>
                      <td className="px-3 py-2">{payment.source}</td>
                      <td className="max-w-sm px-3 py-2">{payment.purpose}</td>
                      <td className="whitespace-nowrap px-3 py-2">{payment.method}</td>
                      <td className="whitespace-nowrap px-3 py-2 font-semibold">
                        {money(payment.amount)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono">{payment.receipt}</td>
                    </tr>
                  ))}
                  {paymentLedger.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">
                        No payments have been recorded yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
          <section className="rounded-2xl border border-brand-border bg-card p-5 shadow-sm">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-primary">
                  Quick actions
                </p>
                <h2 className="mt-1 text-xl font-bold">Manage the property</h2>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {[
                ["Bookings", CalendarDays, "/reservations"],
                ["Rooms", BedDouble, "/dashboard"],
                ["Staff", Users, "/staff"],
                ["Payments", CreditCard, "/payment"],
                ["Stock Check", Package, "/stock-check"],
                ["Messages", MessageSquare, "/messages"],
                ["Settings", Settings, "/settings"],
              ].map(([label, Icon, href]) => (
                <button
                  key={String(label)}
                  type="button"
                  onClick={() => {
                    window.location.assign(String(href));
                  }}
                  className="flex min-h-24 flex-col items-start justify-between rounded-2xl border border-brand-border bg-brand-soft p-4 text-left transition hover:-translate-y-0.5 hover:border-primary/40"
                >
                  <Icon className="h-5 w-5 text-primary" />
                  <span className="font-bold">{String(label)}</span>
                </button>
              ))}
            </div>
          </section>
        </div>
        <div className="space-y-5">
          <section className="rounded-2xl border border-brand-border bg-card p-5 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-primary">Readiness</p>
                <h2 className="mt-1 text-xl font-bold">Setup progress</h2>
              </div>
              <Bell className="h-5 w-5 text-primary" />
            </div>
            <div className="mt-4 space-y-3 text-sm">
              {[
                ["Property profile", true],
                ["Rooms configured", rooms.length > 0],
                ["Opening bookings", reservations.length > 0],
                ["Payment tested", sales.length > 0],
              ].map(([label, done]) => (
                <div
                  key={String(label)}
                  className="flex items-center justify-between rounded-xl border p-3"
                >
                  <span>{String(label)}</span>
                  {done ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <Plus className="h-4 w-4 text-muted-foreground" />
                  )}
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </AppShell>
  );
}

export function ManagerDashboard() {
  const session = useSession();
  const code = session?.property_code ?? "LUS001";
  const property = useStored<Property | null>(keys.property(code), null);
  const rooms = useStored<Room[]>(keys.rooms(code), []);
  const reservations = useStored<Reservation[]>(keys.reservations(code), []);
  const sales = useStored<Sale[]>(keys.sales(code), []);
  const [handoverNote, setHandoverNote] = useState("");
  const handovers = useStored<
    Array<{ id: string; date: string; cash_total: number; status: string; notes?: string }>
  >(keys.cashHandovers(code), []);
  const cash = sales
    .filter((sale) => sale.method === "Cash")
    .reduce((total, sale) => total + sale.total, 0);

  if (session?.role !== "property_manager" && session?.role !== "Manager") {
    return (
      <AppShell title="Access denied" hidePageHeading>
        <section className="mx-auto max-w-md rounded-2xl border bg-card p-8 text-center">
          <ShieldCheck className="mx-auto h-10 w-10 text-destructive" />
          <h1 className="mt-4 text-2xl font-bold">Manager access required</h1>
        </section>
      </AppShell>
    );
  }

  const closeDay = () => {
    write(keys.cashHandovers(code), [
      {
        id: uid(),
        date: new Date().toISOString().slice(0, 10),
        cash_total: cash,
        status: "pending_admin_confirmation",
        notes: handoverNote,
      },
      ...handovers,
    ]);
    toast.success(`Day closed. Cash handover K${cash.toFixed(2)} submitted.`);
  };

  return (
    <AppShell title="Manager Dashboard" hidePageHeading>
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wider text-primary">
          Manager dashboard
        </p>
        <h1 className="mt-2 text-3xl font-bold">{property?.name ?? code}</h1>
        <span className="mt-2 inline-flex rounded-full border px-3 py-1 text-xs font-semibold">
          <ShieldCheck className="mr-1 h-3 w-3" /> You manage this property only
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ["Guests", reservations.filter((item) => item.status === "Confirmed Check-In").length],
          ["Vacant", rooms.filter((room) => room.status === "Available").length],
          ["Occupied", rooms.filter((room) => room.status === "Occupied").length],
          ["Cash in Hand", money(cash)],
        ].map(([label, value]) => (
          <section key={String(label)} className="rounded-2xl border bg-card p-4">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="mt-1 text-2xl font-bold">{value as ReactNode}</p>
          </section>
        ))}
      </div>
      <section className="mt-6 rounded-2xl border bg-card p-5">
        <h2 className="font-bold">Close Day / Cash Handover</h2>
        <Label htmlFor="handover-note" className="mt-3 block">
          Notes
        </Label>
        <Input
          id="handover-note"
          className="mt-1"
          value={handoverNote}
          onChange={(event) => setHandoverNote(event.target.value)}
        />
        <Button className="mt-4" onClick={closeDay}>
          Close Day / Submit K{cash.toFixed(2)}
        </Button>
        {handovers.length > 0 && (
          <p className="mt-3 text-sm text-muted-foreground">
            Latest handover: {handovers[0]?.status ?? "pending"}
          </p>
        )}
      </section>
    </AppShell>
  );
}

export function SuperAdminPropertyApprovals() {
  const session = useSession();
  type PropertyRow = Pick<
    Database["public"]["Tables"]["properties"]["Row"],
    "code" | "name" | "address" | "status" | "is_approved" | "plan"
  >;
  const [properties, setProperties] = useState<PropertyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [activeTab, setActiveTab] = useState<"pending" | "properties">("pending");
  const pendingProperties = properties.filter(
    (property) => !property.is_approved && property.status !== "rejected",
  );
  const activeProperties = properties.filter(
    (property) => property.is_approved && property.status !== "suspended",
  );

  useEffect(() => {
    let active = true;
    void supabase
      .from("properties")
      .select("code,name,address,status,is_approved,plan")
      .order("created_at", { ascending: false })
      .then(({ data, error }) => {
        if (!active) return;
        if (error) {
          console.error("Could not load Super Admin properties.", error);
          setLoadError(
            "Property records could not be loaded. Check your account access and connection.",
          );
          return;
        }
        setProperties(data ?? []);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (session?.role !== "super_admin") {
    return (
      <AppShell title="Access denied" hidePageHeading>
        <section className="mx-auto max-w-md rounded-2xl border bg-card p-8 text-center">
          <ShieldCheck className="mx-auto h-10 w-10 text-destructive" />
          <h1 className="mt-4 text-2xl font-bold">Super Admin access required</h1>
        </section>
      </AppShell>
    );
  }

  return (
    <AppShell title="Super Admin Properties" hidePageHeading>
      <div className="mb-5 overflow-hidden rounded-[28px] bg-[#081b33] px-5 py-6 text-white sm:px-7">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-cyan-300">
              Super Admin Hub
            </p>
            <h1 className="mt-2 text-3xl font-extrabold">Property Network</h1>
            <p className="mt-2 text-sm text-slate-300">
              Approvals, property status, plans and security controls.
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="border-white/15 bg-white/10 text-white hover:bg-white/20"
              onClick={() => {
                window.location.assign("/security-dashboard");
              }}
            >
              <LockKeyhole className="h-4 w-4" /> Security
            </Button>
            <Button
              variant="outline"
              className="border-white/15 bg-white/10 text-white hover:bg-white/20"
              onClick={() => {
                window.location.assign("/payment");
              }}
            >
              <CreditCard className="h-4 w-4" /> Billing
            </Button>
          </div>
        </div>
      </div>
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ["Active properties", activeProperties.length, Building2],
          ["Pending approvals", pendingProperties.length, AlertTriangle],
          [
            "Suspended properties",
            properties.filter((property) => property.status === "suspended").length,
            ShieldCheck,
          ],
        ].map(([label, value, Icon]) => (
          <section
            key={String(label)}
            className="rounded-2xl border border-brand-border bg-card p-4"
          >
            <Icon className="h-5 w-5 text-primary" />
            <p className="mt-3 text-xs text-muted-foreground">{String(label)}</p>
            <p className="mt-1 text-2xl font-extrabold">{String(value)}</p>
          </section>
        ))}
      </div>
      <section className="rounded-2xl border border-brand-border bg-card shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
          <div className="flex rounded-xl bg-muted p-1">
            {(["pending", "properties"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                className={`rounded-lg px-4 py-2 text-sm font-bold ${activeTab === tab ? "bg-card shadow-sm" : "text-muted-foreground"}`}
                onClick={() => setActiveTab(tab)}
              >
                {tab === "pending"
                  ? `Approvals (${pendingProperties.length})`
                  : `Properties (${activeProperties.length})`}
              </button>
            ))}
          </div>
        </div>
        {loadError && (
          <p role="alert" className="border-b px-5 py-3 text-sm text-destructive">
            {loadError}
          </p>
        )}
        {activeTab === "pending" ? (
          loading ? (
            <p className="py-12 text-center text-sm text-muted-foreground">
              Loading property records…
            </p>
          ) : pendingProperties.length === 0 && !loadError ? (
            <div className="py-12 text-center">
              <Building2 className="mx-auto h-10 w-10 text-muted-foreground" />
              <p className="mt-3 font-semibold">No properties waiting for approval</p>
            </div>
          ) : (
            pendingProperties.map((property) => (
              <article
                key={property.code}
                className="flex flex-wrap items-center justify-between gap-4 border-b p-5 last:border-b-0"
              >
                <div className="flex items-center gap-3">
                  <div className="grid h-11 w-11 place-items-center rounded-xl bg-primary/10">
                    <Building2 className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <p className="font-bold">{String(property.name ?? "Property")}</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {property.code} · {property.address}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded-full border px-3 py-1 text-xs font-bold">
                    {property.status}
                  </span>
                </div>
              </article>
            ))
          )
        ) : loading ? (
          <p className="py-12 text-center text-sm text-muted-foreground">
            Loading property records…
          </p>
        ) : activeProperties.length === 0 && !loadError ? (
          <div className="py-12 text-center">
            <Building2 className="mx-auto h-10 w-10 text-muted-foreground" />
            <p className="mt-3 font-semibold">No active properties</p>
          </div>
        ) : (
          activeProperties.map((property) => (
            <article
              key={property.code}
              className="grid gap-4 border-b p-5 last:border-b-0 md:grid-cols-[minmax(0,1fr)_auto]"
            >
              <div className="flex items-center gap-3">
                <div className="grid h-11 w-11 place-items-center rounded-xl bg-emerald-500/10">
                  <Building2 className="h-5 w-5 text-emerald-600" />
                </div>
                <div>
                  <p className="font-bold">{String(property.name ?? "Property")}</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {property.code} · {property.address} · {property.plan}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">
                  {property.status}
                </span>
              </div>
            </article>
          ))
        )}
      </section>
    </AppShell>
  );
}
