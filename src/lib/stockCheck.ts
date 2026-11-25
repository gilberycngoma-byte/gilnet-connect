import type { MenuItem, MenuStockMovement, Sale } from "./restaurant";
import type { PaymentRecord } from "./types";

export type StockDepartment = "Bar" | "Restaurant";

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
  department: string;
  staff: string;
  purpose: string;
  method: string;
  amount: number;
  receipt: string;
};

export function stockDepartment(category: string): StockDepartment {
  return /beverage|drink|bar|soft|juice|water/i.test(category) ? "Bar" : "Restaurant";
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
  const roomPayments = payments.map((payment) => ({
    id: `payment-${payment.id}`,
    date: payment.date,
    department: "Front Desk",
    staff: payment.received_by || "Staff",
    purpose: payment.group_name
      ? `${payment.group_name} · Rooms ${(payment.room_numbers ?? []).join(", ")}`
      : `${payment.guest_name || "Guest"}${payment.room_number ? ` · Room ${payment.room_number}` : ""}`,
    method: payment.method,
    amount: payment.amount,
    receipt: payment.invoice_no || payment.reference || "—",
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
      department: sale.service ?? "Restaurant",
      staff: sale.staff || "Staff",
      purpose: sale.items.map((item) => `${item.quantity}× ${item.name}`).join(", ") || "Sale",
      method: sale.method,
      amount: sale.total,
      receipt: sale.receipt_no || "—",
    }));

  return [...roomPayments, ...pointOfSalePayments].sort((left, right) =>
    right.date.localeCompare(left.date),
  );
}
