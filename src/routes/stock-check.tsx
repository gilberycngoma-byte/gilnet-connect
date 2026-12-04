import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { AlertTriangle, Package } from "lucide-react";
import { AppShell } from "@/components/gpm/AppShell";
import { MenuInventoryDialog } from "@/components/gpm/MenuInventoryDialog";
import { RestaurantStockTrackingTable } from "@/components/gpm/RestaurantStockTrackingTable";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { canManageStock, canViewStockCheck, useSession } from "@/lib/auth";
import { keys, useStored } from "@/lib/db";
import { money } from "@/lib/payments";
import { departmentPayments, stockDepartment, type PaymentDepartment } from "@/lib/stockCheck";
import { SERVICES, type MenuItem, type MenuStockMovement, type Sale } from "@/lib/restaurant";
import type { PaymentRecord } from "@/lib/types";

export const Route = createFileRoute("/stock-check")({
  component: StockCheck,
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

function StockCheck() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const menu = useStored<MenuItem[]>(keys.menu(code), []);
  const movements = useStored<MenuStockMovement[]>(keys.menuStockMovements(code), []);
  const sales = useStored<Sale[]>(keys.sales(code), []);
  const payments = useStored<PaymentRecord[]>(keys.payments(code), []);
  const [paymentDepartmentFilter, setPaymentDepartmentFilter] = useState<"All" | PaymentDepartment>(
    "All",
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const hasAccess = canViewStockCheck(session);
  const hasManagementAccess = canManageStock(session);
  const isAdmin = session?.role === "property_admin" || session?.role === "Admin";
  const availableItems = useMemo(
    () =>
      menu.filter(
        (item) =>
          (item.is_ingredient || !item.recipe?.length) && (item.stock == null || item.stock > 0),
      ),
    [menu],
  );

  const stockItems = useMemo(
    () =>
      (["Bar", "Restaurant"] as const).map((department) => {
        const items = menu.filter(
          (item) =>
            item.stock != null &&
            (item.is_ingredient || !item.recipe?.length) &&
            stockDepartment(item.category) === department,
        );
        return {
          department,
          itemCount: items.length,
          units: items.reduce((total, item) => total + (item.stock ?? 0), 0),
        };
      }),
    [menu],
  );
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
          <h1 className="mt-4 text-2xl font-bold">Stock access is restricted</h1>
        </section>
      </AppShell>
    );
  }

  if (!hasManagementAccess) {
    return (
      <AppShell title="Available Items">
        <section className="space-y-4 rounded-2xl border bg-card p-5 shadow-sm">
          <div className="flex items-start gap-3">
            <Package className="mt-1 h-6 w-6 text-primary" aria-hidden="true" />
            <div>
              <h2 className="text-xl font-bold">Items currently available</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Only item names and availability are shown here. Stock movements and payment records
                are restricted.
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-left text-sm">
              <thead className="border-b bg-brand-soft text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-semibold">Item</th>
                  <th className="px-3 py-2 font-semibold">Department</th>
                  <th className="px-3 py-2 font-semibold">Availability</th>
                </tr>
              </thead>
              <tbody>
                {availableItems.map((item) => (
                  <tr key={item.id} className="border-b last:border-0">
                    <td className="px-3 py-2 font-medium">{item.name}</td>
                    <td className="px-3 py-2">{stockDepartment(item.category)}</td>
                    <td className="px-3 py-2">
                      {item.stock == null ? "Stock not tracked" : `${item.stock} available`}
                    </td>
                  </tr>
                ))}
                {!availableItems.length && (
                  <tr>
                    <td colSpan={3} className="px-3 py-8 text-center text-muted-foreground">
                      No items are currently available.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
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

        <Accordion
          type="multiple"
          defaultValue={["restaurant-stock", "payments"]}
          className="space-y-3"
        >
          <AccordionItem
            value="restaurant-stock"
            className="rounded-2xl border bg-card px-5 shadow-sm"
          >
            <AccordionTrigger className="text-left">
              <span>
                <span className="block font-bold">Restaurant stock tracking</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  Food and beverage inventory, matching the Restaurant report
                </span>
              </span>
            </AccordionTrigger>
            <AccordionContent>
              <RestaurantStockTrackingTable
                menu={menu}
                sales={sales}
                movements={movements}
                onEditStock={() => setMenuOpen(true)}
              />
            </AccordionContent>
          </AccordionItem>
          {isAdmin && (
            <AccordionItem value="payments" className="rounded-2xl border bg-card px-5 shadow-sm">
              <AccordionTrigger className="text-left">
                <span>
                  <span className="block font-bold">All payments by department</span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    Accommodation, Restaurant, Bar, and other paid sales ·{" "}
                    {paymentsForDisplay.length} records
                  </span>
                </span>
              </AccordionTrigger>
              <AccordionContent>
                <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
                  <p className="text-sm text-muted-foreground">
                    Guest payments and settled point-of-sale transactions.
                  </p>
                  <label className="text-xs font-medium text-muted-foreground">
                    Department
                    <select
                      aria-label="Filter payment department"
                      className="mt-1 min-w-48 rounded-md border bg-card px-3 py-2 text-sm"
                      value={paymentDepartmentFilter}
                      onChange={(event) =>
                        setPaymentDepartmentFilter(event.target.value as "All" | PaymentDepartment)
                      }
                    >
                      <option value="All">All departments</option>
                      <option value="Accommodation">Accommodation</option>
                      <option value="Restaurant">Restaurant</option>
                      <option value="Bar">Bar</option>
                      <option value="Laundry">Laundry</option>
                      <option value="Other">Other</option>
                    </select>
                  </label>
                </div>
                <div className="max-h-[28rem] overflow-auto">
                  <table className="w-full min-w-[780px] text-left text-sm">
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
                  <p className="mt-2 text-xs text-muted-foreground">
                    Showing the latest 100 payments for this department.
                  </p>
                )}
              </AccordionContent>
            </AccordionItem>
          )}
        </Accordion>
        {hasManagementAccess && (
          <MenuInventoryDialog
            open={menuOpen}
            onOpenChange={setMenuOpen}
            menu={menu}
            categories={[...SERVICES, "Soft Drink"]}
          />
        )}
      </div>
    </AppShell>
  );
}
