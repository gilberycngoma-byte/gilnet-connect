import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { manageStaff, resetStaffPin, generateTemporaryStaffPin } = vi.hoisted(() => ({
  manageStaff: vi.fn(),
  resetStaffPin: vi.fn(),
  generateTemporaryStaffPin: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => options,
}));
vi.mock("@/components/gpm/AppShell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/gpm/AttendancePanel", () => ({ AttendancePanel: () => null }));
vi.mock("@/components/gpm/FrontDeskOperatorManagement", () => ({
  FrontDeskOperatorManagement: () => null,
}));
vi.mock("@/components/gpm/AttendanceShiftSettings", () => ({
  AttendanceShiftSettings: () => null,
}));
vi.mock("@/components/gpm/AttendanceNetworkSettings", () => ({
  AttendanceNetworkSettings: () => null,
}));
vi.mock("@/lib/auth", () => ({
  useSession: () => ({ property_code: "TEST001", role: "Admin", token: "admin-id" }),
}));
vi.mock("@/lib/staff.functions", () => ({
  manageStaff,
  resetStaffPin,
  generateTemporaryStaffPin,
}));

import { StaffPage } from "@/routes/staff";

beforeEach(() => {
  manageStaff.mockReset();
  resetStaffPin.mockReset();
  resetStaffPin.mockResolvedValue("654321");
  generateTemporaryStaffPin.mockReturnValue("123456");
  manageStaff.mockImplementation(({ data }: { data: { action: string } }) =>
    data.action === "list"
      ? Promise.resolve([])
      : Promise.reject(new Error("Staff service unavailable")),
  );
});

describe("staff management form", () => {
  it("submits the temporary PIN with new staff details and shows failures beside the form", async () => {
    render(<StaffPage />);

    fireEvent.change(screen.getByLabelText("Staff full name"), {
      target: { value: "Amina Banda" },
    });
    fireEvent.change(screen.getByLabelText("Staff email"), {
      target: { value: "staff@company.example" },
    });
    fireEvent.change(screen.getByLabelText("Temporary six-digit PIN"), {
      target: { value: "123456" },
    });

    const addButton = screen.getByRole("button", { name: "Add staff" });
    const form = addButton.closest("form");
    if (!form) throw new Error("The Add staff button must be inside a form.");

    fireEvent.click(addButton);

    await waitFor(() => {
      expect(manageStaff).toHaveBeenCalledWith({
        data: {
          action: "create",
          name: "Amina Banda",
          email: "staff@company.example",
          pin: "123456",
          role: "Maintenance",
          department: "Maintenance",
          shift_pattern: "Morning",
        },
      });
      expect(within(form).getByRole("alert")).toHaveTextContent("Staff service unavailable");
    });
  });

  it("shows staff their one-time temporary PIN and first-login instructions", async () => {
    manageStaff.mockImplementation(({ data }: { data: { action: string } }) =>
      Promise.resolve(data.action === "list" ? [] : {}),
    );
    render(<StaffPage />);

    fireEvent.change(screen.getByLabelText("Staff full name"), {
      target: { value: "Amina Banda" },
    });
    fireEvent.change(screen.getByLabelText("Staff email"), {
      target: { value: "staff@company.example" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate PIN" }));
    fireEvent.click(screen.getByRole("button", { name: "Add staff" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Temporary PIN: 123456");
    expect(screen.getByRole("status")).toHaveTextContent("property code TEST001");
    expect(screen.getByRole("status")).toHaveTextContent("must choose a new PIN at first sign-in");
  });

  it("resets a staff PIN and reveals the temporary PIN only after success", async () => {
    manageStaff.mockImplementation(({ data }: { data: { action: string } }) =>
      Promise.resolve(
        data.action === "list"
          ? [
              {
                id: "staff-user-id",
                name: "Amina Banda",
                email: "staff@company.example",
                loginIdentifier: "staff@company.example",
                role: "Maintenance",
                department: "Maintenance",
                shift_pattern: "Morning",
              },
            ]
          : [],
      ),
    );
    render(<StaffPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Property staff · 1 records" }));
    fireEvent.click(await screen.findByRole("button", { name: "Reset PIN for Amina Banda" }));

    expect(resetStaffPin).toHaveBeenCalledWith("staff-user-id");
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Temporary PIN for Amina Banda: 654321",
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "property code TEST001 and their name, then choose a new PIN",
    );
  });

  it("does not submit a malformed staff email address", async () => {
    render(<StaffPage />);

    fireEvent.change(screen.getByLabelText("Staff full name"), {
      target: { value: "Amina Banda" },
    });
    fireEvent.change(screen.getByLabelText("Staff email"), {
      target: { value: "staff@company" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Add staff" }));

    await waitFor(() => {
      expect(manageStaff).toHaveBeenCalledWith({ data: { action: "list" } });
    });
    expect(manageStaff).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: "create" }) }),
    );
  });
});
