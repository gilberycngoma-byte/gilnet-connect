import { describe, expect, it } from "vitest";
import {
  departmentPayments,
  propertyLocalDate,
  restaurantStockReport,
  stockLedger,
} from "@/lib/stockCheck";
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

  it("uses Lusaka business dates for timestamps near midnight UTC", () => {
    expect(propertyLocalDate(new Date("2026-11-25T23:30:00.000Z"))).toBe("2026-11-26");
  });

  it("calculates the Restaurant stock table and excludes unpaid table bills from revenue", () => {
    const pendingBarSale: Sale = { ...barSale, id: "sale-pending", method: "Pending" };
    const [row] = restaurantStockReport(
      menu,
      [received],
      [barSale, pendingBarSale],
      "2026-11",
      "Beverage",
    );

    expect(row).toMatchObject({
      item: { id: "cola" },
      openingStock: 0,
      receivedThisMonth: 12,
      totalStock: 12,
      soldThisMonth: 4,
      revenueThisMonth: 40,
      closingStock: 8,
    });
  });

  it("reports recipe ingredient consumption instead of tracking a recipe dish as stock", () => {
    const recipeMenu: MenuItem[] = [
      {
        id: "dish",
        name: "Grilled steak",
        category: "Food",
        price: 250,
        stock: 0,
        recipe: [{ ingredient_id: "steak", quantity: 1 }],
      },
      {
        id: "steak",
        name: "Steak portion",
        category: "Food",
        price: 0,
        stock: 4,
        is_ingredient: true,
      },
    ];
    const recipeSale: Sale = {
      ...barSale,
      items: [
        {
          name: "Grilled steak",
          price: 250,
          quantity: 2,
          menu_item_id: "dish",
          stock_tracked: true,
          stock_deductions: [
            {
              item_id: "steak",
              quantity: 1,
              item_name: "Steak portion",
              department: "Restaurant",
            },
          ],
        },
      ],
      total: 500,
      service: "Restaurant",
      date: "2026-11-25",
    };

    expect(restaurantStockReport(recipeMenu, [], [recipeSale], "2026-11", "Restaurant")).toEqual([
      expect.objectContaining({
        item: expect.objectContaining({ id: "steak" }),
        soldThisMonth: 2,
        closingStock: 4,
      }),
    ]);
    expect(stockLedger(recipeMenu, [], [recipeSale])).toContainEqual(
      expect.objectContaining({
        item: "Steak portion",
        quantity: -2,
        department: "Restaurant",
      }),
    );
  });

  it("labels accommodation and point-of-sale payments by department", () => {
    const pendingTableSale: Sale = { ...barSale, id: "sale-pending", method: "Pending" };
    const roomServiceSale: Sale = {
      ...barSale,
      id: "sale-room-service",
      method: "Cash",
      service: "Room Service",
    };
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

    const rows = departmentPayments([guestPayment], [barSale, pendingTableSale, roomServiceSale]);
    expect(rows).toHaveLength(3);
    expect(rows).toMatchObject([
      {
        id: "sale-sale-1",
        department: "Bar",
        staff: "Joseph",
        date: "2026-11-25T10:20:00.000Z",
        amount: 40,
      },
      {
        id: "sale-sale-room-service",
        department: "Restaurant",
      },
      {
        id: "payment-payment-1",
        department: "Accommodation",
        staff: "Front Desk Staff",
        date: "2026-11-25T10:00:00.000Z",
        amount: 100,
      },
    ]);
  });

  it("omits voided payment entries and their corrections from collected payment totals", () => {
    const original: PaymentRecord = {
      id: "payment-void",
      property_code: "TEST",
      guest_id: "guest-1",
      room_number: "4",
      amount: 100,
      method: "Cash",
      date: "2026-11-25T10:00:00.000Z",
      received_by: "Front Desk Staff",
    };
    const voidRecord: PaymentRecord = {
      ...original,
      id: "payment-void-correction",
      amount: 0,
      correction_id: "void-1",
      correction_of: original.id,
      correction_type: "void",
      correction_reason: "Duplicate false payment",
    };

    expect(departmentPayments([original, voidRecord], [])).toEqual([]);
  });
});
