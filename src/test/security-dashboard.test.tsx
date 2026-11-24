import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUser, invoke } = vi.hoisted(() => ({
  getUser: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser },
    functions: { invoke },
  },
}));

import { SecurityDashboardPage } from "@/routes/security-dashboard";

const metrics = {
  checked_at: "2026-11-21T10:00:00.000Z",
  rls: {
    total_tables: 2,
    enabled_tables: 1,
    disabled_tables: ["unsafe_table"],
    tables: [
      { name: "operation_rows", enabled: true, forced: false },
      { name: "unsafe_table", enabled: false, forced: false },
    ],
  },
  backup: {
    tracking_available: true,
    latest: {
      property_code: "TEST01",
      created_at: "2026-11-21T09:00:00.000Z",
      status: "success",
    },
    last_successful_at: "2026-11-21T09:00:00.000Z",
  },
  failed_logins: {
    tracking_available: true,
    window_minutes: 15,
    count: 2,
    active_password_locks: 1,
  },
  rate_limits: { table_detected: false },
  uptime: {
    status: "ok",
    database: "connected",
    checked_at: "2026-11-21T10:00:00.000Z",
    historical_monitoring_configured: false,
  },
};

beforeEach(() => {
  getUser.mockReset().mockResolvedValue({
    data: { user: { app_metadata: { super_admin: true } } },
    error: null,
  });
  invoke.mockReset().mockResolvedValue({ data: metrics, error: null });
});

describe("Super Admin security dashboard", () => {
  it("denies non-Super Admin users without requesting privileged metrics", async () => {
    getUser.mockResolvedValue({
      data: { user: { app_metadata: { super_admin: false } } },
      error: null,
    });

    render(<SecurityDashboardPage />);

    expect(
      await screen.findByText(/Access is restricted to authenticated GILNET Super Admins/),
    ).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("loads the protected status cards for a Super Admin", async () => {
    render(<SecurityDashboardPage />);

    expect(await screen.findByText("1/2 tables enabled")).toBeInTheDocument();
    expect(screen.getByText("RLS disabled: unsafe_table")).toBeInTheDocument();
    expect(screen.getByText("Not configured")).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("gpm-security-dashboard", {
      body: { action: "overview" },
    });
  });
});
