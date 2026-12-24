import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { AlertTriangle, Package } from "lucide-react";
import { AppShell } from "@/components/gpm/AppShell";
import { MenuInventoryDialog } from "@/components/gpm/MenuInventoryDialog";
import { RestaurantStockTrackingTable } from "@/components/gpm/RestaurantStockTrackingTable";
import { canManageStock, canViewStockCheck, useSession } from "@/lib/auth";
import { keys, useStored } from "@/lib/db";
import { stockDepartment } from "@/lib/stockCheck";
import { SERVICES, type MenuItem, type MenuStockMovement, type Sale } from "@/lib/restaurant";

export const Route = createFileRoute("/stock-check")({
  component: StockCheck,
});

function StockCheck() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const menu = useStored<MenuItem[]>(keys.menu(code), []);
  const movements = useStored<MenuStockMovement[]>(keys.menuStockMovements(code), []);
  const sales = useStored<Sale[]>(keys.sales(code), []);
  const [menuOpen, setMenuOpen] = useState(false);
  const hasAccess = canViewStockCheck(session);
  const hasManagementAccess = canManageStock(session);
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
                Only item names and availability are shown here. Stock movements are restricted.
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
        <section className="rounded-2xl border bg-card px-5 shadow-sm">
          <div className="py-4">
            <span className="block font-bold">Restaurant stock tracking</span>
            <span className="mt-1 block text-xs text-muted-foreground">
              Food and beverage inventory, matching the Restaurant report
            </span>
          </div>
          <RestaurantStockTrackingTable
            menu={menu}
            sales={sales}
            movements={movements}
            onEditStock={() => setMenuOpen(true)}
          />
        </section>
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
