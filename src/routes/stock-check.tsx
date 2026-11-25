import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { AlertTriangle, Package } from "lucide-react";
import { AppShell } from "@/components/gpm/AppShell";
import { Input } from "@/components/ui/input";
import { useSession } from "@/lib/auth";
import { keys, useStored } from "@/lib/db";
import { money } from "@/lib/payments";
import {
  departmentPayments,
  stockDepartment,
  stockLedger,
  type StockDepartment,
} from "@/lib/stockCheck";
import type { MenuItem, MenuStockMovement, Sale } from "@/lib/restaurant";
import type { PaymentRecord } from "@/lib/types";

export const Route = createFileRoute("/stock-check")({
  component: StockCheck,
});

const fieldClass = "w-full rounded-md border bg-card px-3 py-2 text-sm";
const dateTime = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || "Unknown time";
  return new Intl.DateTimeFormat("en-ZM", {
    timeZone: "Africa/Lusaka",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
};

function StockCheck() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const menu = useStored<MenuItem[]>(keys.menu(code), []);
  const movements = useStored<MenuStockMovement[]>(keys.menuStockMovements(code), []);
  const sales = useStored<Sale[]>(keys.sales(code), []);
  const payments = useStored<PaymentRecord[]>(keys.payments(code), []);
  const [stockDepartmentFilter, setStockDepartmentFilter] = useState<"All" | StockDepartment>(
    "All",
  );
  const [stockSearch, setStockSearch] = useState("");
  const [paymentDepartmentFilter, setPaymentDepartmentFilter] = useState("All");
  const hasAccess = session?.role === "property_admin" || session?.role === "Admin";

  const stockItems = useMemo(
    () =>
      (["Bar", "Restaurant"] as const).map((department) => {
        const items = menu.filter(
          (item) => item.stock != null && stockDepartment(item.category) === department,
        );
        return {
          department,
          itemCount: items.length,
          units: items.reduce((total, item) => total + (item.stock ?? 0), 0),
        };
      }),
    [menu],
  );
  const movementsForDisplay = useMemo(() => {
    const query = stockSearch.trim().toLocaleLowerCase();
    return stockLedger(menu, movements, sales).filter(
      (movement) =>
        (stockDepartmentFilter === "All" || movement.department === stockDepartmentFilter) &&
        (!query ||
          `${movement.item} ${movement.staff} ${movement.receipt} ${movement.action}`
            .toLocaleLowerCase()
            .includes(query)),
    );
  }, [menu, movements, sales, stockDepartmentFilter, stockSearch]);
  const paymentsForDisplay = useMemo(
    () =>
      departmentPayments(payments, sales).filter(
        (payment) =>
          paymentDepartmentFilter === "All" || payment.department === paymentDepartmentFilter,
      ),
    [payments, sales, paymentDepartmentFilter],
  );

  if (!hasAccess) {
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
    <AppShell title="Stock Check">
      <div className="space-y-6">
        <section className="rounded-2xl border bg-card p-5 shadow-sm">
          <div className="flex items-start gap-3">
            <Package className="mt-1 h-6 w-6 text-primary" aria-hidden="true" />
            <div>
              <h2 className="text-xl font-bold">Live stock check</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Stock receipts and item sales update automatically as restaurant and bar records
                arrive.
              </p>
            </div>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {stockItems.map((item) => (
              <article key={item.department} className="rounded-xl border bg-brand-soft p-4">
                <p className="text-sm font-semibold">{item.department}</p>
                <p className="mt-1 text-2xl font-bold">{item.units} units</p>
                <p className="text-xs text-muted-foreground">{item.itemCount} tracked items</p>
              </article>
            ))}
          </div>
        </section>

        <section className="overflow-hidden rounded-2xl border bg-card shadow-sm">
          <div className="flex flex-wrap items-end justify-between gap-3 border-b p-5">
            <div>
              <h2 className="text-xl font-bold">Stock movements</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Shows stock received and each tracked sale, with the department, time and staff.
              </p>
            </div>
            <span className="text-sm text-muted-foreground">
              {movementsForDisplay.length} matching movements
            </span>
          </div>
          <div className="grid gap-3 border-b p-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
            <Input
              aria-label="Search stock movements"
              placeholder="Search item, staff, receipt"
              value={stockSearch}
              onChange={(event) => setStockSearch(event.target.value)}
            />
            <select
              aria-label="Filter stock department"
              className={fieldClass}
              value={stockDepartmentFilter}
              onChange={(event) =>
                setStockDepartmentFilter(event.target.value as "All" | StockDepartment)
              }
            >
              <option value="All">All departments</option>
              <option value="Bar">Bar</option>
              <option value="Restaurant">Restaurant</option>
            </select>
          </div>
          <div className="max-h-[28rem] overflow-auto">
            <table className="w-full min-w-[780px] text-left text-sm">
              <thead className="sticky top-0 border-b bg-brand-soft text-xs uppercase text-muted-foreground">
                <tr>
                  {["Time", "Department", "Movement", "Item", "Quantity", "Staff", "Receipt"].map(
                    (heading) => (
                      <th key={heading} className="whitespace-nowrap px-3 py-2 font-semibold">
                        {heading}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {movementsForDisplay.slice(0, 100).map((movement) => (
                  <tr key={movement.id} className="border-b last:border-0">
                    <td className="whitespace-nowrap px-3 py-2">{dateTime(movement.date)}</td>
                    <td className="px-3 py-2">{movement.department}</td>
                    <td className="px-3 py-2">{movement.action}</td>
                    <td className="px-3 py-2">{movement.item}</td>
                    <td className="px-3 py-2 font-semibold">
                      {movement.quantity > 0 ? "+" : ""}
                      {movement.quantity}
                    </td>
                    <td className="px-3 py-2">{movement.staff}</td>
                    <td className="px-3 py-2 font-mono">{movement.receipt}</td>
                  </tr>
                ))}
                {!movementsForDisplay.length && (
                  <tr>
                    <td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">
                      No stock movements match this department and search.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {movementsForDisplay.length > 100 && (
            <p className="border-t px-4 py-2 text-xs text-muted-foreground">
              Showing the latest 100 matches. Search or filter to find older movements.
            </p>
          )}
        </section>

        <section className="overflow-hidden rounded-2xl border bg-card shadow-sm">
          <div className="flex flex-wrap items-end justify-between gap-3 border-b p-5">
            <div>
              <h2 className="text-xl font-bold">Payments by department</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Room payments and paid restaurant, bar, room-service, and laundry sales.
              </p>
            </div>
            <label className="text-xs font-medium text-muted-foreground">
              Department
              <select
                aria-label="Filter payment department"
                className={`${fieldClass} mt-1 min-w-48`}
                value={paymentDepartmentFilter}
                onChange={(event) => setPaymentDepartmentFilter(event.target.value)}
              >
                <option value="All">All departments</option>
                <option value="Front Desk">Front Desk</option>
                <option value="Restaurant">Restaurant</option>
                <option value="Bar">Bar</option>
                <option value="Room Service">Room Service</option>
                <option value="Laundry">Laundry</option>
              </select>
            </label>
          </div>
          <div className="max-h-[28rem] overflow-auto">
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead className="sticky top-0 border-b bg-brand-soft text-xs uppercase text-muted-foreground">
                <tr>
                  {[
                    "Time",
                    "Department",
                    "Entered by",
                    "Details",
                    "Method",
                    "Amount",
                    "Receipt",
                  ].map((heading) => (
                    <th key={heading} className="whitespace-nowrap px-3 py-2 font-semibold">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {paymentsForDisplay.slice(0, 100).map((payment) => (
                  <tr key={payment.id} className="border-b last:border-0">
                    <td className="whitespace-nowrap px-3 py-2">{dateTime(payment.date)}</td>
                    <td className="px-3 py-2">{payment.department}</td>
                    <td className="px-3 py-2">{payment.staff}</td>
                    <td className="px-3 py-2">{payment.purpose}</td>
                    <td className="px-3 py-2">{payment.method}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-semibold">
                      {money(payment.amount)}
                    </td>
                    <td className="px-3 py-2 font-mono">{payment.receipt}</td>
                  </tr>
                ))}
                {!paymentsForDisplay.length && (
                  <tr>
                    <td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">
                      No payment records for this department.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {paymentsForDisplay.length > 100 && (
            <p className="border-t px-4 py-2 text-xs text-muted-foreground">
              Showing the latest 100 payments for this department.
            </p>
          )}
        </section>
      </div>
    </AppShell>
  );
}
