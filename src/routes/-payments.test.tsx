import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { propertyLocalDate } from "@/lib/stockCheck";
import type { Sale } from "@/lib/restaurant";
import type { PaymentRecord } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  payments: vi.fn(),
  sales: vi.fn(),
}));

vi.mock("@/components/gpm/AppShell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

vi.mock("@/lib/auth", () => ({
  useSession: () => ({ role: "Admin", property_code: "P001" }),
}));

vi.mock("@/lib/db", () => ({
  keys: {
    payments: () => "payments",
    sales: () => "sales",
  },
  useStored: (key: string) => (key === "payments" ? mocks.payments() : mocks.sales()),
}));

import { PaymentsPage } from "./payments";

const today = propertyLocalDate(new Date());
const previousDayDate = new Date(`${today}T12:00:00.000Z`);
previousDayDate.setUTCDate(previousDayDate.getUTCDate() - 1);
const previousDay = propertyLocalDate(previousDayDate);

const accommodationPayment: PaymentRecord = {
  id: "payment-1",
  property_code: "P001",
  guest_id: "guest-1",
  guest_name: "Guest One",
  room_number: "4",
  amount: 180,
  method: "Cash",
  date: `${today}T10:00:00.000Z`,
  received_by: "Front Desk",
  invoice_no: "ROOM-001",
};

const restaurantSale: Sale = {
  id: "sale-1",
  items: [{ name: "Lunch", price: 60, quantity: 1 }],
  total: 60,
  method: "Cash",
  room_number: null,
  reservation_id: null,
  created_at: `${today}T11:00:00.000Z`,
  staff: "Restaurant Staff",
  service: "Restaurant",
  receipt_no: "POS-001",
};

describe("payments page ledgers", () => {
  beforeEach(() => {
    mocks.payments.mockReset().mockReturnValue([accommodationPayment]);
    mocks.sales.mockReset().mockReturnValue([restaurantSale]);
  });

  it("keeps accommodation and restaurant sales in separate payment sections", () => {
    render(<PaymentsPage />);

    const accommodation = screen.getByRole("region", { name: "Accommodation payments" });
    const departmentSales = screen.getByRole("region", {
      name: "Restaurant, Bar & Other Department Payments",
    });

    expect(within(accommodation).getByText("ROOM-001")).toBeInTheDocument();
    expect(within(accommodation).queryByText("POS-001")).not.toBeInTheDocument();
    expect(within(departmentSales).getByText("POS-001")).toBeInTheDocument();
    expect(within(departmentSales).queryByText("ROOM-001")).not.toBeInTheDocument();
  });

  it("shows today's payments by default and lets admins search archived days", () => {
    mocks.payments.mockReturnValue([
      accommodationPayment,
      {
        ...accommodationPayment,
        id: "payment-old",
        date: `${previousDay}T10:00:00.000Z`,
        invoice_no: "ROOM-OLD",
      },
    ]);
    mocks.sales.mockReturnValue([
      restaurantSale,
      {
        ...restaurantSale,
        id: "sale-old",
        created_at: `${previousDay}T11:00:00.000Z`,
        receipt_no: "POS-OLD",
      },
    ]);

    render(<PaymentsPage />);

    expect(screen.getAllByText("ROOM-001").length).toBeGreaterThan(0);
    expect(screen.queryByText("ROOM-OLD")).not.toBeInTheDocument();
    expect(screen.queryByText("POS-OLD")).not.toBeInTheDocument();

    const archive = screen.getByText("Previous days archive").closest("details");
    expect(archive).not.toBeNull();
    expect(archive).not.toHaveAttribute("open");

    fireEvent.change(screen.getByLabelText("Search payments by day"), {
      target: { value: previousDay },
    });

    expect(screen.getAllByText("ROOM-OLD").length).toBeGreaterThan(0);
    expect(screen.getAllByText("POS-OLD").length).toBeGreaterThan(0);
    expect(screen.queryByText("ROOM-001")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search payments by day"), {
      target: { value: today },
    });
    expect(screen.queryByText("ROOM-OLD")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Previous days archive"));
    fireEvent.click(screen.getByRole("button", { name: `Open ${previousDay} payment folder` }));
    expect(screen.getAllByText("ROOM-OLD").length).toBeGreaterThan(0);
  });
});
