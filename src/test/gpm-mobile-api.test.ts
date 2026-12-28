import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, getSession, rpc } = vi.hoisted(() => ({
  invoke: vi.fn(),
  getSession: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession }, functions: { invoke }, rpc },
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true },
}));

import { invokeGpmMobileApi } from "@/lib/gpmMobileApi";
import {
  attendanceBoard,
  attendanceNetworkStatus,
  addAttendanceNetwork,
  checkIn,
  checkOut,
  currentAttendanceNetworkIp,
  deleteWorkShift,
  deleteAttendanceNetwork,
  listAttendanceNetworks,
  listWorkShifts,
  saveWorkShift,
} from "@/lib/attendance.functions";
import { manageStaff, resetStaffPin } from "@/lib/staff.functions";
import { STAFF_ROLES } from "@/lib/types";
import {
  getStaffRolePermissionError,
  isAssignableStaffRole,
  isPermissionRole,
} from "@/lib/staff-role-permissions";

beforeEach(() => {
  invoke.mockReset();
  rpc.mockReset();
  getSession.mockReset().mockResolvedValue({
    data: { session: { access_token: "test-access-token" } },
    error: null,
  });
});

describe("GILNET mobile API errors", () => {
  it("accepts every staff role defined by the app as a valid permission role", () => {
    expect(STAFF_ROLES.every(isAssignableStaffRole)).toBe(true);
    expect(isPermissionRole("unknown-role")).toBe(false);
    expect(isPermissionRole("super_admin")).toBe(true);
    expect(isAssignableStaffRole("super_admin")).toBe(false);
    expect(isAssignableStaffRole("property_admin")).toBe(false);
  });

  it("limits assigning or changing the Front Desk Supervisor role to admins", () => {
    expect(
      getStaffRolePermissionError({
        callerRole: "Manager",
        action: "create",
        assignedRole: "Front Desk Supervisor",
      }),
    ).toBe("Only an administrator can assign the Front Desk Supervisor role.");
    expect(
      getStaffRolePermissionError({
        callerRole: "Manager",
        action: "update",
        currentRole: "Front Desk Supervisor",
        assignedRole: "Front Desk",
      }),
    ).toBe("Only an administrator can change the Front Desk Supervisor assignment.");
    expect(
      getStaffRolePermissionError({
        callerRole: "Admin",
        action: "delete",
        currentRole: "Front Desk Supervisor",
      }),
    ).toBeUndefined();
  });

  it("surfaces the Supabase gateway message when the Edge Function is unavailable", async () => {
    invoke.mockResolvedValue({
      data: null,
      error: {
        message: "Edge Function returned a non-2xx status code",
        context: new Response(
          JSON.stringify({ code: "NOT_FOUND", message: "Function not found" }),
          {
            status: 404,
          },
        ),
      },
    });

    await expect(invokeGpmMobileApi({ action: "list_private_messages" })).rejects.toThrow(
      "Function not found",
    );
  });

  it("routes native attendance operations through the authenticated Edge Function", async () => {
    invoke.mockResolvedValue({ data: { ok: true }, error: null });
    const boardInput = { date: "2026-11-16", department: "Maintenance" };
    const shiftInput = {
      date: "2026-11-16",
      department: "Maintenance" as const,
      shift_pattern: "Morning" as const,
      reporting_time: "07:00",
      shift_start: "07:00",
      shift_end: "17:00",
      grace_minutes: 10,
    };

    await attendanceBoard({ data: boardInput });
    await checkIn();
    await checkOut();
    await attendanceNetworkStatus();
    await listAttendanceNetworks();
    await currentAttendanceNetworkIp();
    await addAttendanceNetwork({ data: { label: "Office Wi-Fi" } });
    await deleteAttendanceNetwork({ data: { id: "00000000-0000-4000-8000-000000000001" } });
    await listWorkShifts({ data: { date: boardInput.date } });
    await saveWorkShift({ data: shiftInput });
    await deleteWorkShift({ data: { id: "00000000-0000-4000-8000-000000000001" } });

    expect(invoke.mock.calls.map(([, options]) => options.body.action)).toEqual([
      "attendance_board",
      "attendance_check_in",
      "attendance_check_out",
      "attendance_network_status",
      "list_attendance_networks",
      "current_attendance_network_ip",
      "add_attendance_network",
      "delete_attendance_network",
      "list_work_shifts",
      "save_work_shift",
      "delete_work_shift",
    ]);
    expect(invoke).toHaveBeenCalledWith("gpm-mobile-api", {
      body: { action: "save_work_shift", data: shiftInput },
      headers: { Authorization: "Bearer test-access-token" },
    });
  });

  it("uses the authenticated attendance RPC when the Edge Function does not support the action", async () => {
    const attendance = {
      id: "attendance-1",
      user_id: "staff-1",
      staff_name: "Amina Banda",
      department: "Front Office",
      shift_date: "2026-11-22",
      check_in: "2026-11-22T06:55:00.000Z",
      check_out: null,
      check_in_method: "Manual",
      reporting_time: "07:00",
      grace_minutes: 10,
      shift_pattern: "Morning",
      is_late: false,
      late_minutes: 0,
    };
    invoke.mockResolvedValue({
      data: null,
      error: {
        message: "Edge Function returned a non-2xx status code",
        context: new Response(
          JSON.stringify({ error: "The requested GILNET action is not supported." }),
          { status: 400 },
        ),
      },
    });
    rpc.mockResolvedValue({ data: attendance, error: null });

    await expect(checkIn()).resolves.toEqual(attendance);
    expect(rpc).toHaveBeenCalledWith("gpm_check_in", {});
  });

  it("uses the authenticated check-out RPC when the Edge Function does not support the action", async () => {
    const attendance = {
      id: "attendance-1",
      user_id: "staff-1",
      staff_name: "Amina Banda",
      department: "Front Office",
      shift_date: "2026-11-22",
      check_in: "2026-11-22T06:55:00.000Z",
      check_out: "2026-11-22T15:00:00.000Z",
      check_in_method: "Manual",
      reporting_time: "07:00",
      grace_minutes: 10,
      shift_pattern: "Morning",
      is_late: false,
      late_minutes: 0,
    };
    invoke.mockResolvedValue({
      data: null,
      error: {
        message: "Edge Function returned a non-2xx status code",
        context: new Response(
          JSON.stringify({ error: "The requested GILNET action is not supported." }),
          { status: 400 },
        ),
      },
    });
    rpc.mockResolvedValue({ data: attendance, error: null });

    await expect(checkOut()).resolves.toEqual(attendance);
    expect(rpc).toHaveBeenCalledWith("gpm_check_out", {});
  });

  it("does not use the attendance RPC fallback for unrelated Edge Function failures", async () => {
    invoke.mockResolvedValue({
      data: null,
      error: {
        message: "Edge Function returned a non-2xx status code",
        context: new Response(JSON.stringify({ error: "Network access denied." }), {
          status: 403,
        }),
      },
    });

    await expect(checkIn()).rejects.toThrow("Network access denied.");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("uses the authenticated Edge Function for browser staff management", async () => {
    const data = {
      action: "create" as const,
      name: "Amina Banda",
      email: "staff@company.example",
      pin: "123456",
      role: "Maintenance" as const,
    };
    invoke.mockResolvedValue({ data: [], error: null });

    await expect(manageStaff({ data })).resolves.toEqual([]);

    expect(invoke).toHaveBeenCalledWith("gpm-mobile-api", {
      body: { action: "manage_staff", data },
      headers: { Authorization: "Bearer test-access-token" },
    });
  });

  it("generates and submits a six-digit temporary PIN when resetting staff access", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    invoke.mockResolvedValue({ data: [], error: null });

    const pin = await resetStaffPin(id);

    expect(pin).toMatch(/^\d{6}$/);
    expect(invoke).toHaveBeenCalledWith("gpm-mobile-api", {
      body: { action: "manage_staff", data: { action: "reset_pin", id, pin } },
      headers: { Authorization: "Bearer test-access-token" },
    });
  });

  it("requires a signed-in Supabase session before invoking the Edge Function", async () => {
    getSession.mockResolvedValue({ data: { session: null }, error: null });

    await expect(invokeGpmMobileApi({ action: "list_private_messages" })).rejects.toThrow(
      "Please sign in again to continue.",
    );
    expect(invoke).not.toHaveBeenCalled();
  });
});
