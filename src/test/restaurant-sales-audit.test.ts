import { describe, expect, it } from "vitest";
import { expectedRestaurantSalesTenderTotals } from "@/lib/restaurant-sales-audit";
import type { Sale } from "@/lib/restaurant";

const sale = (overrides: Partial<Sale>): Sale => ({
  id: "sale-1",
  items: [],
  total: 0,
  method: "Cash",
  room_number: null,
  reservation_id: null,
  created_at: "2026-11-27T10:00:00.000Z",
  date: "2026-11-27",
  staff: "Front Desk",
  ...overrides,
});

describe("Restaurant and Bar sales audit", () => {
  it("counts only collected Restaurant, Room Service, and Bar tenders on the selected date", () => {
    expect(
      expectedRestaurantSalesTenderTotals(
        [
          sale({ id: "restaurant-cash", service: "Restaurant", total: 100 }),
          sale({ id: "room-service-mobile", service: "Room Service", method: "Mobile", total: 25 }),
          sale({ id: "bar-card", service: "Bar", method: "Visa/Card", total: 50 }),
          sale({ id: "bank", service: "Restaurant", method: "Bank", total: 10 }),
          sale({ id: "laundry", service: "Laundry", total: 80 }),
          sale({ id: "pending", method: "Pending", total: 30 }),
          sale({ id: "room-charge", method: "Room Charge", total: 40 }),
          sale({ id: "other-date", date: "2026-11-28", total: 60 }),
        ],
        "2026-11-27",
      ),
    ).toEqual({ Cash: 100, Mobile: 25, Card: 50, Bank: 10 });
  });
});
