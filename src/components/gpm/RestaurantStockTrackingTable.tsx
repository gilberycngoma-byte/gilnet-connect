import { useMemo, useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { propertyLocalDate, restaurantStockReport, type StockSection } from "@/lib/stockCheck";
import { money } from "@/lib/payments";
import type { MenuItem, MenuStockMovement, Sale } from "@/lib/restaurant";

export function RestaurantStockTrackingTable({
  menu,
  sales,
  movements,
  onEditStock,
}: {
  menu: MenuItem[];
  sales: Sale[];
  movements: MenuStockMovement[];
  onEditStock?: () => void;
}) {
  const [section, setSection] = useState<StockSection>("Food");
  const [month, setMonth] = useState(() => propertyLocalDate(new Date()).slice(0, 7));
  const rows = useMemo(
    () => restaurantStockReport(menu, movements, sales, month, section),
    [menu, movements, sales, month, section],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Stock decreases automatically as menu items are sold.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Stock report month"
            type="month"
            value={month}
            onChange={(event) => event.target.value && setMonth(event.target.value)}
          />
          {onEditStock && (
            <Button size="sm" variant="outline" onClick={onEditStock}>
              <Pencil className="h-4 w-4" /> Edit / Add stock
            </Button>
          )}
        </div>
      </div>
      <div className="flex gap-2" role="tablist" aria-label="Stock section">
        {(["Food", "Beverage"] as const).map((stockSection) => (
          <Button
            key={stockSection}
            type="button"
            role="tab"
            aria-selected={section === stockSection}
            variant={section === stockSection ? "default" : "outline"}
            onClick={() => setSection(stockSection)}
          >
            {stockSection === "Food" ? "Food stock" : "Beverage stock"}
          </Button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1050px] border-collapse text-left text-sm">
          <thead className="bg-brand-navy text-primary-foreground">
            <tr>
              {[
                "Date",
                "Item name",
                "Opening stock",
                "Qty received",
                "Units",
                "Total stock",
                "Total sold",
                "Price per unit",
                "Total revenue",
                "Closing stock",
                "Comment",
              ].map((heading) => (
                <th key={heading} className="border p-2 font-semibold">
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.item.id} className="border-b bg-muted/40">
                <td className="border p-2">{month}</td>
                <td className="border p-2 font-medium">{row.item.name}</td>
                <td className="border p-2">{row.openingStock}</td>
                <td className="border p-2">{row.receivedThisMonth}</td>
                <td className="border p-2">units</td>
                <td className="border p-2">{row.totalStock}</td>
                <td className="border p-2">{row.soldThisMonth}</td>
                <td className="border p-2">{money(row.item.price)}</td>
                <td className="border p-2">{money(row.revenueThisMonth)}</td>
                <td className="border p-2 font-semibold">{row.closingStock}</td>
                <td className="border p-2">—</td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={11} className="p-6 text-center text-muted-foreground">
                  No {section.toLowerCase()} items yet. Add one using Edit / Add stock.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
