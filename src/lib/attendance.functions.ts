import { createServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { invokeGpmMobileApi, usesGpmMobileApi } from "@/lib/gpmMobileApi";
import { STAFF_DEPARTMENTS } from "./types";
import { defaultDepartmentForRole, lusakaParts } from "./attendance-rules";
import { z } from "zod";
import { getCurrentUser } from "./auth";

export const ATTENDANCE_SHIFT_PATTERNS = ["Morning", "Afternoon", "Night"] as const;
export type AttendanceShiftPattern = (typeof ATTENDANCE_SHIFT_PATTERNS)[number];

function isAttendanceShiftPattern(value: string): value is AttendanceShiftPattern {
  return ATTENDANCE_SHIFT_PATTERNS.includes(value as AttendanceShiftPattern);
}

function isAttendanceCheckInMethod(value: string): value is AttendanceRow["check_in_method"] {
  return value === "Wi-Fi" || value === "Manual";
}

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a valid date.");
const TIME = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose a valid reporting time.");
const MANAGERS = ["property_admin", "property_manager", "Admin", "Manager", "Supervisor"];

async function getCaller(
  supabase: typeof import("@/integrations/supabase/client").supabase,
  userId: string,
) {
  const { data, error } = await supabase
    .from("user_roles")
    .select("property_code, role")
    .eq("user_id", userId)
    .single();
  if (error) throw error;
  return data;
}

export type AttendanceRow = {
  id: string;
  user_id: string | null;
  staff_name: string;
  department: string;
  shift_date: string;
  check_in: string;
  check_out: string | null;
  check_in_method: "Wi-Fi" | "Manual";
  reporting_time: string;
  grace_minutes: number;
  shift_pattern: AttendanceShiftPattern;
  is_late: boolean;
  late_minutes: number;
};

export type AttendanceRosterMember = {
  id: string;
  name: string;
  department: string;
  role: string;
};

export type WorkShift = {
  id: string;
  shift_date: string;
  department: string;
  shift_pattern: AttendanceShiftPattern;
  reporting_time: string;
  shift_start: string;
  shift_end: string;
  grace_minutes: number;
};

export type AttendanceBoard = {
  date: string;
  rows: AttendanceRow[];
  roster: AttendanceRosterMember[];
  shifts: WorkShift[];
  canManage: boolean;
};

export type WeeklyShiftAssignment = {
  staff_user_id: string;
  week_start: string;
  day_index: number;
  shift_pattern: AttendanceShiftPattern | "Off";
  start_time: string;
  end_time: string;
};

const attendanceSelect =
  "id, user_id, staff_name, department, shift_pattern, shift_date, check_in, check_out, check_in_method, reporting_time, grace_minutes, is_late, late_minutes";
const shiftSelect =
  "id, shift_date, department, shift_pattern, reporting_time, shift_start, shift_end, grace_minutes";

const attendanceBoardServer = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((input) => z.object({ date: DATE, department: z.string().optional() }).parse(input))
  .handler(async ({ data, context }): Promise<AttendanceBoard> => {
    const caller = await getCaller(context.supabase, context.userId);
    const canManage = MANAGERS.includes(caller.role);
    let rowsQuery = context.supabase
      .from("staff_attendance")
      .select(attendanceSelect)
      .eq("property_code", caller.property_code)
      .order("check_in");
    if (!canManage) {
      rowsQuery = rowsQuery.eq("user_id", context.userId);
    }
    if (data.date === currentAttendanceDate()) {
      const previousDate = new Date(`${data.date}T00:00:00.000Z`);
      previousDate.setUTCDate(previousDate.getUTCDate() - 1);
      rowsQuery = rowsQuery.or(
        `shift_date.eq.${data.date},and(check_out.is.null,shift_date.eq.${previousDate.toISOString().slice(0, 10)},shift_pattern.eq.Night)`,
      );
    } else {
      rowsQuery = rowsQuery.eq("shift_date", data.date);
    }
    if (canManage && data.department) rowsQuery = rowsQuery.eq("department", data.department);

    const shiftsQuery = context.supabase
      .from("work_shifts")
      .select(shiftSelect)
      .eq("property_code", caller.property_code)
      .eq("shift_date", data.date)
      .order("department");
    const [attendance, shifts] = await Promise.all([rowsQuery, shiftsQuery]);
    if (attendance.error) throw attendance.error;
    if (shifts.error) throw shifts.error;

    const [profiles, roles, staff] = canManage
      ? await Promise.all([
          context.supabase
            .from("profiles")
            .select("id, name")
            .eq("property_code", caller.property_code)
            .order("name"),
          context.supabase
            .from("user_roles")
            .select("user_id, role")
            .eq("property_code", caller.property_code),
          context.supabase
            .from("staff_members")
            .select("auth_user_id, department")
            .eq("property_code", caller.property_code)
            .eq("active", true),
        ])
      : await Promise.all([
          context.supabase
            .from("profiles")
            .select("id, name")
            .eq("id", context.userId)
            .eq("property_code", caller.property_code),
          context.supabase
            .from("user_roles")
            .select("user_id, role")
            .eq("user_id", context.userId)
            .eq("property_code", caller.property_code),
          context.supabase
            .from("staff_members")
            .select("auth_user_id, department")
            .eq("auth_user_id", context.userId)
            .eq("property_code", caller.property_code)
            .eq("active", true),
        ]);
    if (profiles.error) throw profiles.error;
    if (roles.error) throw roles.error;
    if (staff.error) throw staff.error;

    const roleById = new Map(roles.data.map((row) => [row.user_id, row.role]));
    const departmentById = new Map(staff.data.map((row) => [row.auth_user_id, row.department]));
    const roster = profiles.data.map((profile) => {
      const role = roleById.get(profile.id) ?? "Front Desk";
      return {
        id: profile.id,
        name: profile.name,
        role,
        department: departmentById.get(profile.id) ?? defaultDepartmentForRole(role),
      };
    });

    return {
      date: data.date,
      rows: attendance.data as AttendanceRow[],
      roster: canManage
        ? data.department
          ? roster.filter((member) => member.department === data.department)
          : roster
        : roster,
      shifts: shifts.data as WorkShift[],
      canManage,
    };
  });

const listWorkShiftsServer = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((input) => z.object({ date: DATE }).parse(input))
  .handler(async ({ data, context }): Promise<WorkShift[]> => {
    const caller = await getCaller(context.supabase, context.userId);
    const { data: shifts, error } = await context.supabase
      .from("work_shifts")
      .select(shiftSelect)
      .eq("property_code", caller.property_code)
      .eq("shift_date", data.date)
      .order("department");
    if (error) throw error;
    return shifts as WorkShift[];
  });

const saveWorkShiftServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input) =>
    z
      .object({
        date: DATE,
        department: z.enum(STAFF_DEPARTMENTS),
        shift_pattern: z.enum(ATTENDANCE_SHIFT_PATTERNS),
        reporting_time: TIME,
        shift_start: TIME,
        shift_end: TIME,
        grace_minutes: z.number().int().min(0).max(240),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const caller = await getCaller(context.supabase, context.userId);
    if (
      !["property_admin", "property_manager", "Admin", "Manager", "Supervisor"].includes(
        caller.role,
      )
    ) {
      throw new Error("Only an administrator, manager or supervisor can change reporting times.");
    }
    const { error } = await context.supabase.from("work_shifts").upsert(
      {
        property_code: caller.property_code,
        shift_date: data.date,
        department: data.department,
        shift_pattern: data.shift_pattern,
        reporting_time: data.reporting_time,
        shift_start: data.shift_start,
        shift_end: data.shift_end,
        grace_minutes: data.grace_minutes,
        created_by: context.userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "property_code,shift_date,department,shift_pattern" },
    );
    if (error) throw error;
    return { ok: true };
  });

const deleteWorkShiftServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const caller = await getCaller(context.supabase, context.userId);
    if (
      !["property_admin", "property_manager", "Admin", "Manager", "Supervisor"].includes(
        caller.role,
      )
    ) {
      throw new Error("Only an administrator, manager or supervisor can change reporting times.");
    }
    const { error } = await context.supabase
      .from("work_shifts")
      .delete()
      .eq("id", data.id)
      .eq("property_code", caller.property_code);
    if (error) throw error;
    return { ok: true };
  });

export async function attendanceBoard({
  data,
}: {
  data: { date: string; department?: string };
}): Promise<AttendanceBoard> {
  if (usesGpmMobileApi()) {
    return invokeGpmMobileApi<AttendanceBoard>({ action: "attendance_board", data });
  }
  return attendanceBoardServer({ data });
}

export async function checkIn(): Promise<AttendanceRow> {
  return recordAttendance("attendance_check_in", "gpm_check_in");
}

export async function checkOut(): Promise<AttendanceRow> {
  return recordAttendance("attendance_check_out", "gpm_check_out");
}

async function recordAttendance(
  action: "attendance_check_in" | "attendance_check_out",
  rpc: "gpm_check_in" | "gpm_check_out",
): Promise<AttendanceRow> {
  try {
    return await invokeGpmMobileApi<AttendanceRow>({ action });
  } catch (error) {
    if (
      !(error instanceof Error) ||
      error.message !== "The requested GILNET action is not supported."
    ) {
      throw error;
    }

    const { data, error: rpcError } = await supabase.rpc(rpc, {});
    if (rpcError) throw rpcError;
    if (!data) throw new Error("The attendance record could not be returned.");
    if (!isAttendanceShiftPattern(data.shift_pattern)) {
      throw new Error("The attendance record contains an unsupported shift pattern.");
    }
    if (!isAttendanceCheckInMethod(data.check_in_method)) {
      throw new Error("The attendance record contains an unsupported check-in method.");
    }
    return {
      ...data,
      shift_pattern: data.shift_pattern,
      check_in_method: data.check_in_method,
    };
  }
}

export type AttendanceNetwork = {
  id: string;
  label: string;
  ip_address: string;
  created_at: string;
};

export type AttendanceNetworkStatus = {
  ip: string | null;
  configured: boolean;
  allowed: boolean;
};

export async function attendanceNetworkStatus(): Promise<AttendanceNetworkStatus> {
  return invokeGpmMobileApi<AttendanceNetworkStatus>({ action: "attendance_network_status" });
}

export async function listAttendanceNetworks(): Promise<AttendanceNetwork[]> {
  return invokeGpmMobileApi<AttendanceNetwork[]>({ action: "list_attendance_networks" });
}

export async function currentAttendanceNetworkIp(): Promise<string | null> {
  const result = await invokeGpmMobileApi<{ ip: string | null }>({
    action: "current_attendance_network_ip",
  });
  return result.ip;
}

export async function addAttendanceNetwork({ data }: { data: { label: string } }) {
  return invokeGpmMobileApi<{ id: string }>({ action: "add_attendance_network", data });
}

export async function deleteAttendanceNetwork({ data }: { data: { id: string } }) {
  return invokeGpmMobileApi<{ ok: true }>({ action: "delete_attendance_network", data });
}

export async function listWorkShifts({ data }: { data: { date: string } }): Promise<WorkShift[]> {
  if (usesGpmMobileApi()) {
    return invokeGpmMobileApi<WorkShift[]>({ action: "list_work_shifts", data });
  }
  return listWorkShiftsServer({ data });
}

export async function saveWorkShift({
  data,
}: {
  data: {
    date: string;
    department: (typeof STAFF_DEPARTMENTS)[number];
    shift_pattern: AttendanceShiftPattern;
    reporting_time: string;
    shift_start: string;
    shift_end: string;
    grace_minutes: number;
  };
}): Promise<{ ok: true }> {
  if (usesGpmMobileApi()) {
    return invokeGpmMobileApi<{ ok: true }>({ action: "save_work_shift", data });
  }
  return saveWorkShiftServer({ data });
}

export async function deleteWorkShift({ data }: { data: { id: string } }): Promise<{ ok: true }> {
  if (usesGpmMobileApi()) {
    return invokeGpmMobileApi<{ ok: true }>({ action: "delete_work_shift", data });
  }
  return deleteWorkShiftServer({ data });
}

const weeklyAssignmentSchema = z.object({
  staff_user_id: z.string().uuid(),
  week_start: DATE,
  day_index: z.number().int().min(0).max(6),
  shift_pattern: z.enum(["Morning", "Afternoon", "Night", "Off"]),
  start_time: TIME,
  end_time: TIME,
});

const listWeeklyShiftsServer = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((input) => z.object({ week_start: DATE }).parse(input))
  .handler(async ({ data, context }): Promise<WeeklyShiftAssignment[]> => {
    const caller = await getCaller(context.supabase, context.userId);
    let query = context.supabase
      .from("staff_shift_assignments")
      .select("staff_user_id, week_start, day_index, shift_pattern, start_time, end_time")
      .eq("property_code", caller.property_code)
      .eq("week_start", data.week_start);
    if (
      !["property_admin", "property_manager", "Admin", "Manager", "Supervisor"].includes(
        caller.role,
      )
    ) {
      query = query.eq("staff_user_id", context.userId);
    }
    const { data: rows, error } = await query;
    if (error) throw error;
    return rows as WeeklyShiftAssignment[];
  });

const saveWeeklyShiftServer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(weeklyAssignmentSchema)
  .handler(async ({ data, context }): Promise<{ ok: true }> => {
    const caller = await getCaller(context.supabase, context.userId);
    const canManage = [
      "property_admin",
      "property_manager",
      "Admin",
      "Manager",
      "Supervisor",
    ].includes(caller.role);
    if (!canManage && data.staff_user_id !== context.userId) {
      throw new Error("Staff can only indicate their own weekly shift.");
    }
    const { error } = await context.supabase.from("staff_shift_assignments").upsert(
      {
        property_code: caller.property_code,
        staff_user_id: data.staff_user_id,
        week_start: data.week_start,
        day_index: data.day_index,
        shift_pattern: data.shift_pattern,
        start_time: data.start_time,
        end_time: data.end_time,
        confirmed_by: canManage ? context.userId : null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "property_code,staff_user_id,week_start,day_index" },
    );
    if (error) throw error;
    return { ok: true };
  });

export async function listWeeklyShiftAssignments({
  data,
}: {
  data: { week_start: string };
}): Promise<WeeklyShiftAssignment[]> {
  if (usesGpmMobileApi()) {
    try {
      return await invokeGpmMobileApi<WeeklyShiftAssignment[]>({
        action: "list_weekly_shift_assignments",
        data,
      });
    } catch (error) {
      if (
        !(error instanceof Error) ||
        error.message !== "The requested GILNET action is not supported."
      ) {
        throw error;
      }
      const session = getCurrentUser();
      if (!session) throw new Error("Please sign in again to view shifts.");
      let query = supabase
        .from("staff_shift_assignments")
        .select("staff_user_id, week_start, day_index, shift_pattern, start_time, end_time")
        .eq("property_code", session.property_code)
        .eq("week_start", data.week_start);
      if (
        !["property_admin", "property_manager", "Admin", "Manager", "Supervisor"].includes(
          session.role,
        )
      ) {
        query = query.eq("staff_user_id", session.staff_id ?? session.token);
      }
      const { data: rows, error: queryError } = await query;
      if (queryError) throw queryError;
      return (rows ?? []) as unknown as WeeklyShiftAssignment[];
    }
  }
  return listWeeklyShiftsServer({ data });
}

export async function saveWeeklyShiftAssignment({
  data,
}: {
  data: WeeklyShiftAssignment;
}): Promise<{ ok: true }> {
  if (usesGpmMobileApi()) {
    try {
      return await invokeGpmMobileApi<{ ok: true }>({
        action: "save_weekly_shift_assignment",
        data,
      });
    } catch (error) {
      if (
        !(error instanceof Error) ||
        error.message !== "The requested GILNET action is not supported."
      ) {
        throw error;
      }
      const session = getCurrentUser();
      if (!session) throw new Error("Please sign in again to save shifts.");
      const canManage = [
        "property_admin",
        "property_manager",
        "Admin",
        "Manager",
        "Supervisor",
      ].includes(session.role);
      if (!canManage && data.staff_user_id !== (session.staff_id ?? session.token)) {
        throw new Error("Staff can only indicate their own weekly shift.");
      }
      const { error: upsertError } = await supabase.from("staff_shift_assignments").upsert(
        {
          property_code: session.property_code,
          staff_user_id: data.staff_user_id,
          week_start: data.week_start,
          day_index: data.day_index,
          shift_pattern: data.shift_pattern,
          start_time: data.start_time,
          end_time: data.end_time,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "property_code,staff_user_id,week_start,day_index" },
      );
      if (upsertError) throw upsertError;
      return { ok: true };
    }
  }
  return saveWeeklyShiftServer({ data });
}

export const currentAttendanceDate = () => lusakaParts(new Date().toISOString()).date;
