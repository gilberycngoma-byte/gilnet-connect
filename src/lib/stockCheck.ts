import {
  saleDate,
  saleRevenue,
  type MenuItem,
  type MenuStockMovement,
  type Sale,
} from "./restaurant";
import type { PaymentRecord } from "./types";

export type StockDepartment = "Bar" | "Restaurant";
export type PaymentDepartment = "Accommodation" | "Restaurant" | "Bar" | "Laundry" | "Other";
export type StockSection = "Food" | "Beverage";

export type RestaurantStockRow = {
  item: MenuItem;
  openingStock: number;
  receivedThisMonth: number;
  totalStock: number;
  soldThisMonth: number;
  revenueThisMonth: number;
  closingStock: number;
};

export type StockLedgerEntry = {
  id: string;
  date: string;
  department: StockDepartment;
  item: string;
  quantity: number;
  action: "Stock received" | "Sold";
  staff: string;
  receipt: string;
};

export type DepartmentPayment = {
  id: string;
  date: string;
  department: PaymentDepartment;
  staff: string;
  purpose: string;
  method: string;
  amount: number;
  receipt: string;
  order_date?: string;
  entered_at?: string;
  entered_by?: string;
  late_entry_note?: string;
};

export function stockDepartment(category: string): StockDepartment {
  return /beverage|drink|bar|soft|juice|water/i.test(category) ? "Bar" : "Restaurant";
}

export function propertyLocalDate(date: Date): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Africa/Lusaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function propertySaleDate(sale: Sale): string {
  return saleDate(sale);
}

export function restaurantStockReport(
  menu: MenuItem[],
  movements: MenuStockMovement[],
  sales: Sale[],
  month: string,
  section: StockSection,
): RestaurantStockRow[] {
  const monthStart = `${month}-01`;
  const monthNumber = Number(month.slice(5, 7));
  const monthEnd = `${month}-${String(
    new Date(Number(month.slice(0, 4)), monthNumber, 0).getDate(),
  ).padStart(2, "0")}`;
  const monthSales = sales.filter((sale) => propertySaleDate(sale).startsWith(month));
  const salesSinceMonthStart = sales.filter((sale) => propertySaleDate(sale) >= monthStart);
  const trackedItems = menu.filter(
    (item) =>
      (item.is_ingredient || !item.recipe?.length) &&
      (section === "Beverage") === (stockDepartment(item.category) === "Bar"),
  );

  return trackedItems.map((item) => {
    const matchesItem = (saleItem: Sale["items"][number]) =>
      saleItem.menu_item_id === item.id ||
      (!saleItem.menu_item_id &&
        saleItem.name.trim().toLowerCase() === item.name.trim().toLowerCase());
    const quantityIn = (sale: Sale) =>
      item.is_ingredient
        ? sale.items.reduce(
            (sum, saleItem) =>
              sum +
              saleItem.quantity *
                (saleItem.stock_deductions
                  ?.filter((deduction) => deduction.item_id === item.id)
                  .reduce((deductionTotal, deduction) => deductionTotal + deduction.quantity, 0) ??
                  0),
            0,
          )
        : sale.items.filter(matchesItem).reduce((sum, saleItem) => sum + saleItem.quantity, 0);
    const soldThisMonth = monthSales.reduce((sum, sale) => sum + quantityIn(sale), 0);
    const revenueThisMonth = item.is_ingredient
      ? 0
      : monthSales.reduce(
          (sum, sale) =>
            sum +
            (sale.method === "Complimentary" || sale.method === "Pending"
              ? 0
              : sale.items
                  .filter(matchesItem)
                  .reduce((itemSum, saleItem) => itemSum + saleItem.price * saleItem.quantity, 0)),
          0,
        );
    const receivedThisMonth = movements
      .filter(
        (movement) =>
          movement.item_id === item.id && movement.date >= monthStart && movement.date <= monthEnd,
      )
      .reduce((sum, movement) => sum + movement.quantity, 0);
    const soldSinceMonthStart = salesSinceMonthStart.reduce(
      (sum, sale) => sum + quantityIn(sale),
      0,
    );
    const receivedSinceMonthStart = movements
      .filter((movement) => movement.item_id === item.id && movement.date >= monthStart)
      .reduce((sum, movement) => sum + movement.quantity, 0);
    const openingStock = Math.max(
      0,
      (item.stock ?? 0) + soldSinceMonthStart - receivedSinceMonthStart,
    );

    return {
      item,
      openingStock,
      receivedThisMonth,
      totalStock: openingStock + receivedThisMonth,
      soldThisMonth,
      revenueThisMonth,
      closingStock: openingStock + receivedThisMonth - soldThisMonth,
    };
  });
}

export function stockLedger(
  menu: MenuItem[],
  movements: MenuStockMovement[],
  sales: Sale[],
): StockLedgerEntry[] {
  const menuById = new Map(menu.map((item) => [item.id, item]));
  const receipts = movements.map((movement) => {
    const item = menuById.get(movement.item_id);
    return {
      id: `stock-${movement.id}`,
      date: movement.created_at ?? `${movement.date}T00:00:00.000Z`,
      department: movement.department ?? stockDepartment(item?.category ?? ""),
      item: movement.item_name ?? item?.name ?? "Removed menu item",
      quantity: movement.quantity,
      action: "Stock received" as const,
      staff: movement.staff || "Staff",
      receipt: "—",
    };
  });
  const sold = sales.flatMap((sale) =>
    sale.items.flatMap((saleItem, index) => {
      const menuItem =
        (saleItem.menu_item_id && menuById.get(saleItem.menu_item_id)) ??
        menu.find((item) => item.name.trim().toLowerCase() === saleItem.name.trim().toLowerCase());
      if (saleItem.stock_deductions?.length) {
        return saleItem.stock_deductions.map((deduction, deductionIndex) => {
          const ingredient = menuById.get(deduction.item_id);
          return {
            id: `sale-${sale.id}-${index}-${deductionIndex}`,
            date: sale.created_at,
            department: deduction.department,
            item: deduction.item_name || ingredient?.name || "Removed ingredient",
            quantity: -saleItem.quantity * deduction.quantity,
            action: "Sold" as const,
            staff: sale.staff || "Staff",
            receipt: sale.receipt_no || "—",
          };
        });
      }
      const tracked =
        saleItem.stock_tracked === true ||
        (saleItem.stock_tracked === undefined && menuItem?.stock != null);
      if (!tracked) return [];

      return [
        {
          id: `sale-${sale.id}-${index}`,
          date: sale.created_at,
          department:
            saleItem.stock_department ??
            (menuItem
              ? stockDepartment(menuItem.category)
              : sale.service === "Bar"
                ? "Bar"
                : "Restaurant"),
          item: saleItem.name,
          quantity: -saleItem.quantity,
          action: "Sold" as const,
          staff: sale.staff || "Staff",
          receipt: sale.receipt_no || "—",
        },
      ];
    }),
  );
  return [...receipts, ...sold].sort((left, right) => right.date.localeCompare(left.date));
}

export function departmentPayments(payments: PaymentRecord[], sales: Sale[]): DepartmentPayment[] {
  const voidedPaymentIds = new Set(
    payments
      .filter((payment) => payment.correction_type === "void" && payment.correction_of)
      .map((payment) => payment.correction_of),
  );
  const roomPayments = payments
    .filter(
      (payment) =>
        (payment.correction_type === "refund" &&
          !sales.some((sale) => sale.id === payment.correction_of)) ||
        (!payment.correction_type && !payment.correction_of && !voidedPaymentIds.has(payment.id)),
    )
    .map((payment) => ({
      id: `payment-${payment.id}`,
      date: payment.date,
      department: "Accommodation" as const,
      staff: payment.received_by || "Staff",
      purpose: [
        payment.group_name
          ? `${payment.group_name} · Rooms ${(payment.room_numbers ?? []).join(", ")}`
          : `${payment.guest_name || "Guest"}${payment.room_number ? ` · Room ${payment.room_number}` : ""}`,
        payment.correction_type === "refund" ? "Refund" : null,
      ]
        .filter(Boolean)
        .join(" · "),
      method: payment.method,
      amount: payment.amount,
      receipt: payment.invoice_no || payment.reference || "—",
      ...(payment.order_date ? { order_date: payment.order_date } : {}),
      ...(payment.entered_at ? { entered_at: payment.entered_at } : {}),
      ...(payment.entered_by ? { entered_by: payment.entered_by } : {}),
      ...(payment.late_entry_note ? { late_entry_note: payment.late_entry_note } : {}),
    }));
  const pointOfSalePayments = sales
    .filter(
      (sale) =>
        sale.method !== "Room Charge" &&
        sale.method !== "Complimentary" &&
        sale.method !== "Pending",
    )
    .map((sale) => ({
      id: `sale-${sale.id}`,
      date: sale.created_at,
      department:
        sale.service === "Bar"
          ? ("Bar" as const)
          : sale.service === "Laundry"
            ? ("Laundry" as const)
            : sale.service === "Restaurant" || sale.service === "Room Service" || !sale.service
              ? ("Restaurant" as const)
              : ("Other" as const),
      staff: sale.staff || "Staff",
      purpose: sale.items.map((item) => `${item.quantity}× ${item.name}`).join(", ") || "Sale",
      method: sale.method,
      amount: saleRevenue(sale),
      receipt: sale.receipt_no || "—",
    }));

  return [...roomPayments, ...pointOfSalePayments].sort((left, right) =>
    right.date.localeCompare(left.date),
  );
}
