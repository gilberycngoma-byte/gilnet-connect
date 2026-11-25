import { describe, expect, it } from "vitest";
import { departmentPayments, stockLedger } from "@/lib/stockCheck";
import type { MenuItem, MenuStockMovement, Sale } from "@/lib/restaurant";
import type { PaymentRecord } from "@/lib/types";

const menu: MenuItem[] = [
  { id: "cola", name: "Cola", category: "Beverage", price: 20, stock: 8 },
  { id: "meal", name: "Meal", category: "Food", price: 80, stock: 5 },
];

const received: MenuStockMovement = {
  id: "movement-1",
  item_id: "cola",
  quantity: 12,
  date: "2026-11-25",
  created_at: "2026-11-25T10:15:00.000Z",
  staff: "Amina",
  item_name: "Cola",
  department: "Bar",
};

const barSale: Sale = {
  id: "sale-1",
  items: [
    {
      name: "Cola",
      price: 20,
      quantity: 2,
      menu_item_id: "cola",
      stock_tracked: true,
      stock_department: "Bar",
    },
  ],
  total: 40,
  method: "Mobile",
  room_number: null,
  reservation_id: null,
  created_at: "2026-11-25T10:20:00.000Z",
  staff: "Joseph",
  service: "Bar",
  receipt_no: "BAR-001",
};

describe("property stock check ledgers", () => {
  it("shows received and sold stock with department, timestamp, and staff", () => {
    expect(stockLedger(menu, [received], [barSale])).toEqual([
      {
        id: "sale-sale-1-0",
        date: "2026-11-25T10:20:00.000Z",
        department: "Bar",
        item: "Cola",
        quantity: -2,
        action: "Sold",
        staff: "Joseph",
        receipt: "BAR-001",
      },
      {
        id: "stock-movement-1",
        date: "2026-11-25T10:15:00.000Z",
        department: "Bar",
        item: "Cola",
        quantity: 12,
        action: "Stock received",
        staff: "Amina",
        receipt: "—",
      },
    ]);
  });

  it("labels direct guest payments and point-of-sale payments by department", () => {
    const pendingTableSale: Sale = { ...barSale, id: "sale-pending", method: "Pending" };
    const guestPayment: PaymentRecord = {
      id: "payment-1",
      property_code: "TEST",
      guest_id: "guest-1",
      guest_name: "Guest One",
      room_number: "4",
      amount: 100,
      method: "Cash",
      date: "2026-11-25T10:00:00.000Z",
      received_by: "Front Desk Staff",
      invoice_no: "ROOM-001",
    };

    const rows = departmentPayments([guestPayment], [barSale, pendingTableSale]);
    expect(rows).toHaveLength(2);
    expect(rows).toMatchObject([
      {
        id: "sale-sale-1",
        department: "Bar",
        staff: "Joseph",
        date: "2026-11-25T10:20:00.000Z",
        amount: 40,
      },
      {
        id: "payment-payment-1",
        department: "Front Desk",
        staff: "Front Desk Staff",
        date: "2026-11-25T10:00:00.000Z",
        amount: 100,
      },
    ]);
  });
});
