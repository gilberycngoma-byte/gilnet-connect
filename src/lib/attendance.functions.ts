import { createServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { invokeGpmMobileApi, usesGpmMobileApi } from "@/lib/gpmMobileApi";
import { STAFF_DEPARTMENTS } from "./types";
import {
  defaultDepartmentForRole,
  expandWeeklyShiftPlan,
  lusakaParts,
  SHIFT_WINDOWS,
  type RosterDayStatus,
  type MonthlyShiftWeekPlan,
} from "./attendance-rules";
import { z } from "zod";
import { getCurrentUser } from "./auth";
import type { Database } from "@/integrations/supabase/types";

export const ATTENDANCE_SHIFT_PATTERNS = ["Morning", "Afternoon", "Night"] as const;
export type AttendanceShiftPattern = (typeof ATTENDANCE_SHIFT_PATTERNS)[number];

function isAttendanceShiftPattern(value: string): value is AttendanceShiftPattern {
  return ATTENDANCE_SHIFT_PATTERNS.includes(value as AttendanceShiftPattern);
}

function isAttendanceCheckInMethod(value: string): value is AttendanceRow["check_in_method"] {
  return value === "Wi-Fi" || value === "Manual";
}

function normalizeAttendanceRow(
  row: Database["public"]["Tables"]["staff_attendance"]["Row"],
): AttendanceRow {
  if (!isAttendanceShiftPattern(row.shift_pattern)) {
    throw new Error("The attendance record contains an unsupported shift pattern.");
  }
  if (!isAttendanceCheckInMethod(row.check_in_method)) {
    throw new Error("The attendance record contains an unsupported check-in method.");
  }
  return {
    ...row,
    shift_pattern: row.shift_pattern,
    check_in_method: row.check_in_method,
  };
}

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a valid date.");
const TIME = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose a valid reporting time.");
const MANAGERS = ["property_admin", "property_manager", "Admin", "Manager", "Supervisor"];
const SCHEDULE_MANAGERS = [...MANAGERS, "Head of Department"];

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
  canManageShifts: boolean;
};

export type WeeklyShiftAssignment = {
  staff_user_id: string;
  week_start: string;
  day_index: number;
  shift_pattern: AttendanceShiftPattern | "Off";
  day_status: RosterDayStatus;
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
    const isDepartmentHead = caller.role === "Head of Department";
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
    let roster = profiles.data.map((profile) => {
      const role = roleById.get(profile.id) ?? "Front Desk";
      return {
        id: profile.id,
        name: profile.name,
        role,
        department: departmentById.get(profile.id) ?? defaultDepartmentForRole(role),
      };
    });
    if (isDepartmentHead) {
      const { data: departmentRoster, error: rosterError } = await context.supabase.rpc(
        "gpm_department_head_schedule_roster",
      );
      if (rosterError) throw rosterError;
      roster = departmentRoster;
    }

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
      canManageShifts: canManage || isDepartmentHead,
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
  day_status: z.enum(["Scheduled", "Off", "Sick", "Leave"]).optional(),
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
      .select(
        "staff_user_id, week_start, day_index, shift_pattern, day_status, start_time, end_time",
      )
      .eq("property_code", caller.property_code)
      .eq("week_start", data.week_start);
    if (!SCHEDULE_MANAGERS.includes(caller.role)) {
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
    const canManage = MANAGERS.includes(caller.role);
    const canManageDepartment = caller.role === "Head of Department";
    let canManageTarget = canManage;
    if (!canManage && canManageDepartment) {
      const { data: allowed, error } = await context.supabase.rpc("gpm_is_department_head_staff", {
        p_staff_user_id: data.staff_user_id,
      });
      if (error) throw error;
      canManageTarget = allowed;
    }
    if (!canManageTarget) {
      throw new Error("Only a supervisor or your Head of Department can assign shifts.");
    }
    const { error } = await context.supabase.from("staff_shift_assignments").upsert(
      {
        property_code: caller.property_code,
        staff_user_id: data.staff_user_id,
        week_start: data.week_start,
        day_index: data.day_index,
        shift_pattern: data.shift_pattern,
        day_status: data.day_status ?? (data.shift_pattern === "Off" ? "Off" : "Scheduled"),
        start_time: data.start_time,
        end_time: data.end_time,
        confirmed_by: canManage || canManageDepartment ? context.userId : null,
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
  const session = getCurrentUser();
  if (session?.role === "Front Desk" && session.frontdesk_operator_id) {
    const { data: staffUserId, error: operatorError } = await supabase.rpc(
      "gpm_frontdesk_operator_staff_id",
      { p_operator_id: session.frontdesk_operator_id },
    );
    if (operatorError) throw operatorError;
    const { data: assignments, error } = await supabase
      .from("staff_shift_assignments")
      .select(
        "staff_user_id, week_start, day_index, shift_pattern, day_status, start_time, end_time",
      )
      .eq("property_code", session.property_code)
      .eq("staff_user_id", staffUserId)
      .eq("week_start", data.week_start);
    if (error) throw error;
    return (assignments ?? []) as unknown as WeeklyShiftAssignment[];
  }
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
        .select(
          "staff_user_id, week_start, day_index, shift_pattern, day_status, start_time, end_time",
        )
        .eq("property_code", session.property_code)
        .eq("week_start", data.week_start);
      if (!SCHEDULE_MANAGERS.includes(session.role)) {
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
      const canManage = MANAGERS.includes(session.role);
      const canManageDepartment = session.role === "Head of Department";
      let canManageTarget = canManage;
      if (!canManage && canManageDepartment) {
        const { data: allowed, error: authorizationError } = await supabase.rpc(
          "gpm_is_department_head_staff",
          { p_staff_user_id: data.staff_user_id },
        );
        if (authorizationError) throw authorizationError;
        canManageTarget = allowed;
      }
      if (!canManageTarget) {
        throw new Error("Only a supervisor or your Head of Department can assign shifts.");
      }
      const { error: upsertError } = await supabase.from("staff_shift_assignments").upsert(
        {
          property_code: session.property_code,
          staff_user_id: data.staff_user_id,
          week_start: data.week_start,
          day_index: data.day_index,
          shift_pattern: data.shift_pattern,
          day_status: data.day_status,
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

export async function saveMonthlyWeeklyShiftPlan({
  data,
}: {
  data: {
    staff_user_id: string;
    weeks: MonthlyShiftWeekPlan[];
  };
}): Promise<void> {
  const session = getCurrentUser();
  if (!session) throw new Error("Please sign in again to save shifts.");
  if (
    !/^[0-9a-f-]{36}$/i.test(data.staff_user_id) ||
    data.weeks.length < 1 ||
    data.weeks.length > 6
  ) {
    throw new Error("Choose a valid staff member and month.");
  }
  const canManage = MANAGERS.includes(session.role);
  const canManageDepartment = session.role === "Head of Department";
  let canManageTarget = canManage;
  if (!canManage && canManageDepartment) {
    const { data: allowed, error } = await supabase.rpc("gpm_is_department_head_staff", {
      p_staff_user_id: data.staff_user_id,
    });
    if (error) throw error;
    canManageTarget = allowed;
  }
  if (!canManageTarget) {
    throw new Error("Only a supervisor or your Head of Department can assign shifts.");
  }
  const seenWeeks = new Set<string>();
  const assignments = data.weeks.flatMap((week) => {
    const { week_start, shift_pattern } = week;
    if (
      !DATE.safeParse(week_start).success ||
      seenWeeks.has(week_start) ||
      (!week.day_assignments && !isAttendanceShiftPattern(shift_pattern))
    ) {
      throw new Error("The monthly shift plan contains an invalid week or shift.");
    }
    seenWeeks.add(week_start);
    return expandWeeklyShiftPlan(week).map((assignment) => ({
      property_code: session.property_code,
      staff_user_id: data.staff_user_id,
      ...assignment,
      confirmed_by: canManage || canManageDepartment ? session.token : null,
      updated_at: new Date().toISOString(),
    }));
  });
  const { error } = await supabase
    .from("staff_shift_assignments")
    .upsert(assignments, { onConflict: "property_code,staff_user_id,week_start,day_index" });
  if (error) throw error;
}

export async function frontDeskOperatorStaffId(operatorId: string): Promise<string> {
  const { data, error } = await supabase.rpc("gpm_frontdesk_operator_staff_id", {
    p_operator_id: operatorId,
  });
  if (error) throw error;
  return data;
}

export async function frontDeskOperatorAttendance(date: string): Promise<AttendanceRow | null> {
  const { data, error } = await supabase.rpc("gpm_frontdesk_operator_attendance", {
    p_date: date,
  });
  if (error) throw error;
  return data[0] ? normalizeAttendanceRow(data[0]) : null;
}

export async function startFrontDeskOperatorShift(
  operatorId: string,
  pin: string,
): Promise<AttendanceRow> {
  const { data, error } = await supabase.rpc("gpm_start_frontdesk_operator_shift", {
    p_operator_id: operatorId,
    p_pin: pin,
  });
  if (error) throw error;
  return normalizeAttendanceRow(data);
}

export async function checkOutFrontDeskOperator(): Promise<AttendanceRow> {
  const { data, error } = await supabase.rpc("gpm_frontdesk_operator_check_out");
  if (error) throw error;
  return normalizeAttendanceRow(data);
}

export const currentAttendanceDate = () => lusakaParts(new Date().toISOString()).date;
