import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import {
  AlertTriangle,
  BedDouble,
  CalendarDays,
  FolderArchive,
  UtensilsCrossed,
} from "lucide-react";
import { AppShell } from "@/components/gpm/AppShell";
import { ExpandableText } from "@/components/ui/expandable-text";
import { Input } from "@/components/ui/input";
import { useSession } from "@/lib/auth";
import { keys, useStored } from "@/lib/db";
import { money } from "@/lib/payments";
import { departmentPayments, propertyLocalDate, type DepartmentPayment } from "@/lib/stockCheck";
import type { Sale } from "@/lib/restaurant";
import type { PaymentRecord } from "@/lib/types";

export const Route = createFileRoute("/payments")({
  component: PaymentsPage,
});

const dateTime = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || "Unknown time";
  return new Intl.DateTimeFormat("en-ZM", {
    timeZone: "Africa/Lusaka",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
};

const paymentDay = (value: string) => propertyLocalDate(new Date(value));

const formatPaymentDay = (value: string) =>
  new Intl.DateTimeFormat("en-ZM", {
    timeZone: "Africa/Lusaka",
    dateStyle: "full",
  }).format(new Date(`${value}T12:00:00.000Z`));

function PaymentLedgerSection({
  id,
  title,
  description,
  records,
  icon: Icon,
  departmentColumn,
  emptyMessage,
}: {
  id: string;
  title: string;
  description: string;
  records: DepartmentPayment[];
  icon: typeof BedDouble;
  departmentColumn: boolean;
  emptyMessage: string;
}) {
  const total = records.reduce((sum, payment) => sum + payment.amount, 0);
  const headings = departmentColumn
    ? ["Date", "Department", "Entered by", "Sale details", "Method", "Amount", "Receipt"]
    : ["Date", "Guest / rooms", "Received by", "Method", "Amount", "Receipt"];

  return (
    <section
      aria-labelledby={id}
      className="overflow-hidden rounded-2xl border border-brand-border bg-card shadow-sm"
    >
      <div className="flex flex-col gap-4 border-b bg-gradient-to-r from-brand-soft to-card p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
            <Icon className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-primary">
              Payment records
            </p>
            <h2 id={id} className="mt-1 text-xl font-bold">
              {title}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">{description}</p>
          </div>
        </div>
        <div className="flex items-center sm:justify-end">
          <div className="min-w-48 rounded-xl border bg-card px-4 py-2">
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-medium text-muted-foreground">Total received</p>
              <p className="text-xs text-muted-foreground">{records.length} records</p>
            </div>
            <p className="text-lg font-bold">{money(total)}</p>
          </div>
        </div>
      </div>
      <div className="space-y-3 p-4 pr-20 lg:hidden">
        {records.map((payment) => (
          <article key={payment.id} className="rounded-xl border bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">{dateTime(payment.date)}</p>
                <ExpandableText text={payment.purpose} className="mt-1 text-sm font-semibold" />
              </div>
              <p className="shrink-0 whitespace-nowrap text-sm font-bold">
                {money(payment.amount)}
              </p>
            </div>
            <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {departmentColumn && <span>{payment.department}</span>}
              <span>{payment.method}</span>
              <span>
                {departmentColumn ? "Entered by" : "Received by"}: {payment.staff}
              </span>
              {payment.order_date && <span>Order / stay date: {payment.order_date}</span>}
            </div>
            <p className="mt-2 break-all text-xs text-muted-foreground">
              Receipt: {payment.receipt}
            </p>
            {payment.late_entry_note && (
              <p className="mt-2 text-xs text-amber-800">{payment.late_entry_note}</p>
            )}
          </article>
        ))}
        {records.length === 0 && (
          <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            {emptyMessage}
          </p>
        )}
      </div>
      <div className="hidden max-h-[32rem] overflow-auto lg:block lg:pr-20">
        <table className="w-full min-w-[760px] table-fixed text-left text-sm">
          <thead className="sticky top-0 border-b bg-brand-soft text-xs uppercase tracking-wider text-muted-foreground">
            <tr>
              {headings.map((heading) => (
                <th key={heading} className="px-4 py-3 font-semibold">
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {records.map((payment) => (
              <tr key={payment.id} className="border-b last:border-0 hover:bg-brand-soft/50">
                <td className="whitespace-nowrap px-4 py-3">{dateTime(payment.date)}</td>
                {departmentColumn ? (
                  <>
                    <td className="px-4 py-3">{payment.department}</td>
                    <td className="px-4 py-3">{payment.staff}</td>
                    <td className="max-w-sm px-4 py-3">
                      <ExpandableText text={payment.purpose} className="text-sm" />
                      {payment.order_date && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Order / stay date: {payment.order_date}
                        </p>
                      )}
                      {payment.late_entry_note && (
                        <p className="mt-1 text-xs text-amber-800">{payment.late_entry_note}</p>
                      )}
                    </td>
                  </>
                ) : (
                  <>
                    <td className="max-w-sm px-4 py-3">
                      <ExpandableText text={payment.purpose} className="text-sm" />
                      {payment.order_date && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Order / stay date: {payment.order_date}
                        </p>
                      )}
                      {payment.late_entry_note && (
                        <p className="mt-1 text-xs text-amber-800">{payment.late_entry_note}</p>
                      )}
                    </td>
                    <td className="px-4 py-3">{payment.staff}</td>
                  </>
                )}
                <td className="whitespace-nowrap px-4 py-3">{payment.method}</td>
                <td className="whitespace-nowrap px-4 py-3 font-semibold">
                  {money(payment.amount)}
                </td>
                <td className="break-all px-4 py-3 font-mono text-xs">{payment.receipt}</td>
              </tr>
            ))}
            {records.length === 0 && (
              <tr>
                <td
                  colSpan={headings.length}
                  className="px-4 py-10 text-center text-muted-foreground"
                >
                  {emptyMessage}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function PaymentsPage() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const payments = useStored<PaymentRecord[]>(keys.payments(code), []);
  const sales = useStored<Sale[]>(keys.sales(code), []);
  const isAdmin = session?.role === "property_admin" || session?.role === "Admin";
  const today = propertyLocalDate(new Date());
  const [selectedDay, setSelectedDay] = useState(today);
  const paymentLedger = useMemo(() => departmentPayments(payments, sales), [payments, sales]);
  const paymentsByDay = useMemo(() => {
    const records = new Map<string, DepartmentPayment[]>();
    for (const payment of paymentLedger) {
      const day = paymentDay(payment.date);
      records.set(day, [...(records.get(day) ?? []), payment]);
    }
    return records;
  }, [paymentLedger]);
  const archivedDays = Array.from(paymentsByDay.keys())
    .filter((day) => day < today)
    .sort((left, right) => right.localeCompare(left));
  const dayPayments = paymentsByDay.get(selectedDay) ?? [];
  const accommodationPayments = dayPayments.filter(
    (payment) => payment.department === "Accommodation",
  );
  const departmentSalesPayments = dayPayments.filter(
    (payment) => payment.department !== "Accommodation",
  );
  const dayTotal = dayPayments.reduce((sum, payment) => sum + payment.amount, 0);

  if (!isAdmin) {
    return (
      <AppShell title="Access denied" hidePageHeading>
        <section className="mx-auto max-w-md rounded-2xl border bg-card p-8 text-center">
          <AlertTriangle className="mx-auto h-10 w-10 text-destructive" />
          <h1 className="mt-4 text-2xl font-bold">Payment access is restricted</h1>
        </section>
      </AppShell>
    );
  }

  return (
    <AppShell title="Payments">
      <div className="space-y-5">
        <section
          aria-labelledby="daily-payments-title"
          className="rounded-2xl border border-brand-border bg-gradient-to-r from-brand-soft to-card p-5 shadow-sm"
        >
          <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
            <div className="flex items-start gap-3">
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                <CalendarDays className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-primary">
                  Daily payment audit
                </p>
                <h2 id="daily-payments-title" className="mt-1 text-xl font-bold">
                  {selectedDay === today
                    ? "Today's payments"
                    : `Payments for ${formatPaymentDay(selectedDay)}`}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {formatPaymentDay(selectedDay)} · {dayPayments.length} records · {money(dayTotal)}{" "}
                  received
                </p>
              </div>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <label className="min-w-56 text-sm font-medium">
                Search payments by day
                <Input
                  type="date"
                  aria-label="Search payments by day"
                  value={selectedDay}
                  onChange={(event) => setSelectedDay(event.target.value || today)}
                  className="mt-1 bg-card"
                />
              </label>
              {selectedDay !== today && (
                <button
                  type="button"
                  onClick={() => setSelectedDay(today)}
                  className="h-9 rounded-md border bg-card px-3 text-sm font-medium hover:bg-brand-soft"
                >
                  Today
                </button>
              )}
            </div>
          </div>
        </section>

        <details className="group rounded-2xl border border-brand-border bg-card shadow-sm">
          <summary className="flex cursor-pointer list-none items-center gap-3 p-4 [&::-webkit-details-marker]:hidden">
            <FolderArchive className="h-5 w-5 text-primary" aria-hidden="true" />
            <span className="font-semibold">Previous days archive</span>
            <span className="text-sm text-muted-foreground">
              {archivedDays.length} {archivedDays.length === 1 ? "day" : "days"}
            </span>
          </summary>
          <div className="max-h-80 space-y-2 overflow-y-auto border-t p-3">
            {archivedDays.length === 0 ? (
              <p className="p-3 text-sm text-muted-foreground">
                Previous payment days will appear here.
              </p>
            ) : (
              archivedDays.map((day) => {
                const records = paymentsByDay.get(day) ?? [];
                const total = records.reduce((sum, payment) => sum + payment.amount, 0);
                return (
                  <button
                    key={day}
                    type="button"
                    aria-label={`Open ${day} payment folder`}
                    aria-pressed={selectedDay === day}
                    onClick={() => setSelectedDay(day)}
                    className="flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition-colors hover:bg-brand-soft aria-pressed:border-primary aria-pressed:bg-brand-soft"
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <FolderArchive
                        className="h-5 w-5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span className="min-w-0">
                        <span className="block font-medium">{formatPaymentDay(day)}</span>
                        <span className="block text-xs text-muted-foreground">
                          {records.length} {records.length === 1 ? "record" : "records"}
                        </span>
                      </span>
                    </span>
                    <span className="shrink-0 text-sm font-semibold">{money(total)}</span>
                  </button>
                );
              })
            )}
          </div>
        </details>

        <PaymentLedgerSection
          id="accommodation-payments-title"
          title="Accommodation payments"
          description={`Guest room payments and receipts for ${formatPaymentDay(selectedDay)}.`}
          records={accommodationPayments}
          icon={BedDouble}
          departmentColumn={false}
          emptyMessage="No accommodation payments have been recorded yet."
        />
        <PaymentLedgerSection
          id="department-payments-title"
          title="Restaurant, Bar & Other Department Payments"
          description={`Restaurant, bar, Laundry and other department payments for ${formatPaymentDay(selectedDay)}.`}
          records={departmentSalesPayments}
          icon={UtensilsCrossed}
          departmentColumn
          emptyMessage="No department sales have been recorded yet."
        />
      </div>
    </AppShell>
  );
}
