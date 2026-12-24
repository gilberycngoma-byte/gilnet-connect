import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUser, invoke, channel, removeChannel } = vi.hoisted(() => ({
  getUser: vi.fn(),
  invoke: vi.fn(),
  channel: vi.fn(),
  removeChannel: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser },
    functions: { invoke },
    channel,
    removeChannel,
  },
}));

vi.mock("@/components/gpm/AppShell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

import { AdminHubPage } from "@/components/gpm/AdminHub";

beforeEach(() => {
  const realtimeChannel = {
    on: vi.fn(() => realtimeChannel),
    subscribe: vi.fn((callback?: (status: string) => void) => {
      callback?.("SUBSCRIBED");
      return realtimeChannel;
    }),
  };
  getUser.mockReset().mockResolvedValue({
    data: { user: { app_metadata: { super_admin: true } } },
    error: null,
  });
  invoke.mockReset().mockResolvedValue({
    data: {
      overview: {
        total_properties: 12,
        active_properties: 9,
        pending_properties: 2,
        suspended_properties: 1,
        total_accounts: 32,
        backup_properties: 8,
      },
    },
    error: null,
  });
  channel.mockReset().mockReturnValue(realtimeChannel);
  removeChannel.mockReset().mockResolvedValue("ok");
});

describe("GILNET Admin Hub", () => {
  it("denies ordinary users without requesting privileged Hub data", async () => {
    getUser.mockResolvedValue({
      data: { user: { app_metadata: { super_admin: false, technical_admin: false } } },
      error: null,
    });

    render(<AdminHubPage />);

    expect(await screen.findByText("Admin Hub access required")).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("loads the overview for Super Admins", async () => {
    render(<AdminHubPage />);

    expect(await screen.findByText("12")).toBeInTheDocument();
    expect(screen.getByText("Pending approvals")).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("gpm-admin-hub", { body: { action: "overview" } });
  });

  it("shows searchable property and Admin Hub audit activity with live subscriptions", async () => {
    invoke.mockImplementation((_functionName: string, request: { body: { action: string } }) =>
      Promise.resolve({
        data:
          request.body.action === "audit_logs"
            ? {
                logs: [
                  {
                    id: "property:CH1:activity-1",
                    source: "property",
                    action: "check_in",
                    summary: "Check-in confirmed",
                    actor: "Chaniche reception",
                    role: "Front Desk",
                    property_code: "CH1",
                    property_name: "CHANICHE NDOLA",
                    room_number: "9",
                    amount: null,
                    created_at: "2026-12-18T03:49:05.000Z",
                  },
                  {
                    id: "admin:admin-1",
                    source: "admin",
                    action: "property_sync_signal_sent",
                    summary: "Requested a sync for property CHANICHE NDOLA.",
                    actor: "admin@gilnet.app",
                    role: null,
                    property_code: "CH1",
                    property_name: "CHANICHE NDOLA",
                    room_number: null,
                    amount: null,
                    created_at: "2026-12-18T16:31:44.000Z",
                  },
                ],
              }
            : { overview: null },
        error: null,
      }),
    );

    render(<AdminHubPage />);
    fireEvent.click(await screen.findByRole("tab", { name: "Audit Logs" }));

    expect(
      await screen.findByText("Requested a sync for property CHANICHE NDOLA."),
    ).toBeInTheDocument();
    expect(screen.getByText("Check-in confirmed")).toBeInTheDocument();
    expect(
      screen.getByText(/Chaniche reception · Front Desk · CHANICHE NDOLA · Room 9/),
    ).toBeInTheDocument();
    expect(screen.getByText("Live", { exact: true })).toBeInTheDocument();
    expect(channel).toHaveBeenCalledWith("admin-hub-live-audit-logs");

    fireEvent.change(screen.getByRole("searchbox", { name: "Search audit logs by user" }), {
      target: { value: "admin@gilnet.app" },
    });

    expect(screen.getByText("Requested a sync for property CHANICHE NDOLA.")).toBeInTheDocument();
    expect(screen.queryByText("Check-in confirmed")).not.toBeInTheDocument();
  });

  it("limits Technical Admin navigation to granted capabilities", async () => {
    getUser.mockResolvedValue({
      data: {
        user: {
          app_metadata: {
            technical_admin: true,
            technical_admin_permissions: ["manage_billing_and_payouts"],
          },
        },
      },
      error: null,
    });
    invoke.mockImplementation((_functionName: string, request: { body: { action: string } }) =>
      Promise.resolve({
        data:
          request.body.action === "payout"
            ? { payout: null }
            : { plans: [], subscriptions: [], properties: [] },
        error: null,
      }),
    );

    render(<AdminHubPage />);

    expect(await screen.findByRole("tab", { name: "Subscriptions" })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Subscriptions" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    expect(screen.getByRole("tab", { name: "Payout" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Invitations" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Accounts" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Payout" }));
    expect(await screen.findByText("Payout account")).toBeInTheDocument();
  });
});
