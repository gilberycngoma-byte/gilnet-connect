import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LogIn, LogOut } from "lucide-react";
import { toast } from "sonner";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSession } from "@/lib/auth";
import { addNotice } from "@/lib/actions";
import {
  attendanceBoard,
  attendanceNetworkStatus,
  checkOutFrontDeskOperator,
  checkIn,
  checkOut,
  currentAttendanceDate,
  frontDeskOperatorAttendance,
  frontDeskOperatorStaffId,
  listWeeklyShiftAssignments,
  saveMonthlyWeeklyShiftPlan,
  type AttendanceShiftPattern,
  type AttendanceRow,
} from "@/lib/attendance.functions";
import { markCurrentFrontDeskOperatorOnDuty } from "@/lib/frontdesk-operators";
import {
  attendanceForDateOrOpenShift,
  attendanceState,
  DEFAULT_GRACE_MINUTES,
  DEFAULT_REPORTING_TIME,
  defaultDepartmentForRole,
  monthWeekStarts,
  SHIFT_WINDOWS,
  WEEKDAY_NAMES,
  workedHours,
  type MonthlyShiftDayPlan,
} from "@/lib/attendance-rules";
import { STAFF_DEPARTMENTS } from "@/lib/types";

const ALL_DEPARTMENTS = "all";

function weekDayLabel(weekStart: string, dayIndex: number) {
  const dayName = WEEKDAY_NAMES[dayIndex];
  if (!dayName) throw new RangeError("Choose a valid weekday.");
  const date = new Date(`${weekStart}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + dayIndex);
  return `${dayName.slice(0, 3)} ${date.getUTCDate()}`;
}

function clock(iso: string | null | undefined) {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString([], {
    timeZone: "Africa/Lusaka",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function AttendancePanel() {
  const session = useSession();
  const queryClient = useQueryClient();
  const staffId = session?.staff_id ?? session?.token ?? "";
  const [date, setDate] = useState(currentAttendanceDate);
  const [department, setDepartment] = useState(ALL_DEPARTMENTS);
  const [busy, setBusy] = useState(false);
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ["staff-attendance", date, department],
    queryFn: () =>
      attendanceBoard({
        data: {
          date,
          ...(department === ALL_DEPARTMENTS ? {} : { department }),
        },
      }),
  });
  const networkStatus = useQuery({
    queryKey: ["attendance-network-status"],
    queryFn: attendanceNetworkStatus,
  });
  const sharedFrontDesk = session?.role === "Front Desk" && !!session.frontdesk_operator_id;
  const operatorStaffQuery = useQuery({
    queryKey: ["frontdesk-operator-staff", session?.frontdesk_operator_id],
    queryFn: () => frontDeskOperatorStaffId(session?.frontdesk_operator_id ?? ""),
    enabled: sharedFrontDesk,
  });
  const operatorAttendanceQuery = useQuery({
    queryKey: ["frontdesk-operator-attendance", session?.frontdesk_operator_id, date],
    queryFn: () => frontDeskOperatorAttendance(date),
    enabled: sharedFrontDesk,
  });
  const attendanceStaffId = sharedFrontDesk ? (operatorStaffQuery.data ?? staffId) : staffId;
  const ownAttendance = sharedFrontDesk
    ? (operatorAttendanceQuery.data ?? undefined)
    : data
      ? attendanceForDateOrOpenShift(data.rows, attendanceStaffId, date)
      : undefined;
  const isToday = date === currentAttendanceDate();
  const ownDepartment =
    ownAttendance?.department ??
    data?.roster.find((member) => member.id === attendanceStaffId)?.department ??
    defaultDepartmentForRole(session?.role);
  const reportTime = data?.shifts.find((shift) => shift.department === ownDepartment);
  const canPunch = isToday && (department === ALL_DEPARTMENTS || department === ownDepartment);
  const roster = data?.canManage
    ? data.roster
    : session
      ? [
          {
            id: attendanceStaffId,
            name: sharedFrontDesk
              ? (session.frontdesk_operator_name ?? session.user_name)
              : session.user_name,
            department: ownDepartment,
            role: session.role,
          },
        ]
      : [];
  const scheduleRoster = data?.canManageShifts ? data.roster : roster;
  const visibleRows = roster.map((member) => ({
    member,
    attendance:
      (ownAttendance?.user_id === member.id ? ownAttendance : undefined) ??
      (data ? (attendanceForDateOrOpenShift(data.rows, member.id, date) ?? null) : null),
    shift: data?.shifts.find((shift) => shift.department === member.department),
  }));
  const visibleStaffIds = new Set(roster.map((member) => member.id));
  const archivedRows = data?.canManage
    ? data.rows
        .filter((row) => !row.user_id || !visibleStaffIds.has(row.user_id))
        .map((row) => ({
          member: {
            id: `history-${row.id}`,
            name: row.staff_name,
            department: row.department,
            role: "Former staff",
          },
          attendance: row,
          shift: undefined,
        }))
    : [];
  visibleRows.push(...archivedRows);
  const reportedCount = data?.canManage
    ? visibleRows.filter(({ attendance }) => attendance?.check_in).length
    : null;
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  });
  const [selectedScheduleDepartment, setSelectedScheduleDepartment] = useState("");
  const [selectedScheduleWeek, setSelectedScheduleWeek] = useState(0);
  const [monthlyShiftSelections, setMonthlyShiftSelections] = useState<
    Record<string, MonthlyShiftDayPlan>
  >({});
  const [savingMonth, setSavingMonth] = useState(false);
  const weeks = monthWeekStarts(month);
  const scheduleStaffId = attendanceStaffId;
  const scheduleDepartments = data?.canManageShifts
    ? STAFF_DEPARTMENTS.filter(
        (department) =>
          scheduleRoster.some((member) => member.department === department) ||
          department === "Front Office" ||
          department === "Housekeeping" ||
          department === "Food and Beverage" ||
          department === "Maintenance" ||
          department === "Security",
      )
    : [...new Set(scheduleRoster.map((member) => member.department))].sort((a, b) =>
        a.localeCompare(b),
      );
  const departmentLabel = (department: string) =>
    department === "Front Office"
      ? "Front Desk"
      : department === "Food and Beverage"
        ? "F&B"
        : department;
  const scheduleDepartment = scheduleDepartments.includes(selectedScheduleDepartment)
    ? selectedScheduleDepartment
    : (scheduleDepartments[0] ?? "");
  const scheduleDepartmentStaff = scheduleRoster.filter(
    (member) => member.department === scheduleDepartment,
  );
  const visibleWeek = weeks[Math.min(selectedScheduleWeek, Math.max(weeks.length - 1, 0))];
  const monthlyQuery = useQuery({
    queryKey: [
      "staff-monthly-shifts",
      month,
      data?.canManageShifts ? "all-staff" : scheduleStaffId,
    ],
    enabled:
      weeks.length > 0 &&
      (!!scheduleStaffId || (data?.canManageShifts === true && scheduleRoster.length > 0)),
    queryFn: async () => {
      const assignments = await Promise.all(
        weeks.map(({ week_start }) => listWeeklyShiftAssignments({ data: { week_start } })),
      );
      return assignments.flat();
    },
  });
  const savedAssignmentMap = useMemo(
    () =>
      new Map(
        (monthlyQuery.data ?? []).map((assignment) => [
          `${assignment.staff_user_id}:${assignment.week_start}:${assignment.day_index}`,
          assignment,
        ]),
      ),
    [monthlyQuery.data],
  );
  const getRosterDay = (staffUserId: string, weekStart: string, dayIndex: number) => {
    const key = `${staffUserId}:${weekStart}:${dayIndex}`;
    const saved = savedAssignmentMap.get(key);
    return (
      monthlyShiftSelections[key] ??
      (saved
        ? {
            shift_pattern: saved.shift_pattern,
            day_status: saved.day_status ?? (saved.shift_pattern === "Off" ? "Off" : "Scheduled"),
          }
        : { shift_pattern: "Morning", day_status: "Scheduled" })
    );
  };
  const scheduleSelection = (value: string): MonthlyShiftDayPlan => {
    if (value === "Morning" || value === "Afternoon" || value === "Night") {
      return { shift_pattern: value, day_status: "Scheduled" };
    }
    if (value === "Sick" || value === "Leave") {
      return { shift_pattern: "Off", day_status: value };
    }
    return { shift_pattern: "Off", day_status: "Off" };
  };
  const setRosterDay = (
    staffUserId: string,
    weekStart: string,
    dayIndex: number,
    value: string,
  ) => {
    const selection = scheduleSelection(value);
    const key = `${staffUserId}:${weekStart}:${dayIndex}`;
    setMonthlyShiftSelections((current) => ({ ...current, [key]: selection }));
    if (scheduleDepartment !== "Front Office" || !["Morning", "Night"].includes(value)) return;
    const partner = scheduleDepartmentStaff.find((member) => member.id !== staffUserId);
    if (!partner) return;
    const partnerSelection = scheduleSelection(value === "Morning" ? "Night" : "Morning");
    const partnerKey = `${partner.id}:${weekStart}:${dayIndex}`;
    setMonthlyShiftSelections((current) => ({
      ...current,
      [key]: selection,
      [partnerKey]: partnerSelection,
    }));
  };
  const applyRosterWeek = (staffUserId: string, value: string) => {
    if (!visibleWeek) return;
    const selection = scheduleSelection(value);
    const nextSelections: Record<string, MonthlyShiftDayPlan> = {};
    for (let dayIndex = 0; dayIndex < 7; dayIndex += 1) {
      nextSelections[`${staffUserId}:${visibleWeek.week_start}:${dayIndex}`] = selection;
    }
    const partner =
      scheduleDepartment === "Front Office" && ["Morning", "Night"].includes(value)
        ? scheduleDepartmentStaff.find((member) => member.id !== staffUserId)
        : undefined;
    if (partner) {
      const partnerSelection = scheduleSelection(value === "Morning" ? "Night" : "Morning");
      for (let dayIndex = 0; dayIndex < 7; dayIndex += 1) {
        nextSelections[`${partner.id}:${visibleWeek.week_start}:${dayIndex}`] = partnerSelection;
      }
    }
    setMonthlyShiftSelections((current) => ({ ...current, ...nextSelections }));
  };
  const saveMonth = async () => {
    if (!scheduleRoster.length || !weeks.length) return;
    setSavingMonth(true);
    try {
      await Promise.all(
        scheduleRoster.map((member) =>
          saveMonthlyWeeklyShiftPlan({
            data: {
              staff_user_id: member.id,
              weeks: weeks.map((week) => ({
                week_start: week.week_start,
                shift_pattern: "Morning",
                off_day_indices: [],
                day_assignments: WEEKDAY_NAMES.map((_, dayIndex) =>
                  getRosterDay(member.id, week.week_start, dayIndex),
                ),
              })),
            },
          }),
        ),
      );
      await monthlyQuery.refetch();
      setMonthlyShiftSelections({});
      toast.success("Monthly shifts and rest days saved.");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not save monthly shift plan.");
    } finally {
      setSavingMonth(false);
    }
  };

  const run = async (action: "checkIn" | "checkOut") => {
    setBusy(true);
    try {
      let updatedAttendance: Pick<AttendanceRow, "check_in" | "check_out"> | null = null;
      if (action === "checkIn") {
        const attendance = await checkIn();
        updatedAttendance = attendance;
        if (
          !attendanceForDateOrOpenShift(
            [attendance],
            attendance.user_id ?? "",
            currentAttendanceDate(),
          )
        ) {
          throw new Error(
            "The attendance service returned an older open shift. Apply the latest attendance migration before checking in again.",
          );
        }
        let onDutyWarning = "";
        if (session?.role === "Front Desk" && session.frontdesk_operator_id) {
          try {
            const updated = await markCurrentFrontDeskOperatorOnDuty();
            if (!updated) onDutyWarning = " No Front Desk operator is currently on duty.";
          } catch (cause) {
            onDutyWarning = ` The on-duty name could not be synced: ${
              cause instanceof Error ? cause.message : "unknown error"
            }`;
          }
        }
        const staffName =
          session?.role === "Front Desk" ? session.user_name : attendance.staff_name;
        if (!ownAttendance) {
          addNotice({
            id: `staff-check-in-${attendance.id}`,
            title: `Staff Check-In: ${staffName}`,
            message: `${staffName} checked in to ${attendance.department} on ${attendance.shift_date} at ${clock(attendance.check_in)}.`,
            type: "Info",
            to_department: "All Staff",
            priority: "Low",
            silent: true,
            suppressChatAlert: true,
            is_check_in_notice: true,
          });
        }
        toast.success(
          attendance.check_in_method === "Wi-Fi"
            ? "Attendance recorded on registered office Wi-Fi."
            : "Attendance recorded manually.",
        );
        if (onDutyWarning) toast.error(`Attendance was recorded.${onDutyWarning}`);
      } else if (sharedFrontDesk) {
        updatedAttendance = await checkOutFrontDeskOperator();
      } else updatedAttendance = await checkOut();
      await refetch();
      if (updatedAttendance) {
        queryClient.setQueriesData(
          {
            queryKey: ["attendance-edit-lock", session?.property_code ?? "", staffId],
          },
          updatedAttendance,
        );
      }
      await queryClient.invalidateQueries({
        queryKey: ["attendance-edit-lock", session?.property_code ?? "", staffId],
      });
      if (sharedFrontDesk) {
        await operatorAttendanceQuery.refetch();
      }
      if (action === "checkOut") toast.success("Check-out recorded.");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not update attendance.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="flex flex-wrap items-end gap-3 rounded-2xl border border-brand-border bg-brand-soft p-4">
        <div>
          <label htmlFor="attendance-date" className="text-xs font-semibold text-muted-foreground">
            Attendance date
          </label>
          <Input
            id="attendance-date"
            type="date"
            value={date}
            onChange={(event) => setDate(event.target.value)}
            className="mt-1 w-44"
          />
        </div>
        {data?.canManage && (
          <div>
            <label
              htmlFor="attendance-department"
              className="text-xs font-semibold text-muted-foreground"
            >
              Department
            </label>
            <Select value={department} onValueChange={setDepartment}>
              <SelectTrigger id="attendance-department" className="mt-1 w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_DEPARTMENTS}>All departments</SelectItem>
                {[...STAFF_DEPARTMENTS].sort().map((item) => (
                  <SelectItem key={item} value={item}>
                    {item}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        {data?.canManage && reportedCount !== null && (
          <p className="pb-2 text-sm font-semibold">
            {reportedCount} of {visibleRows.length} staff reported
          </p>
        )}
        <div className="ml-auto flex gap-2">
          <Button
            className="rounded-full"
            disabled={busy || isPending || !canPunch || !!ownAttendance || sharedFrontDesk}
            onClick={() => void run("checkIn")}
          >
            <LogIn className="mr-1 h-4 w-4" />
            {ownAttendance
              ? ownAttendance.shift_date === date
                ? "Reported today"
                : ownAttendance.shift_pattern === "Night"
                  ? "Night shift in progress"
                  : "Shift in progress"
              : sharedFrontDesk
                ? "Check in when operator signs in"
                : "Check In"}
          </Button>
          <Button
            variant="outline"
            className="rounded-full"
            disabled={busy || !canPunch || !ownAttendance || !!ownAttendance.check_out}
            onClick={() => void run("checkOut")}
          >
            <LogOut className="mr-1 h-4 w-4" />
            Check Out
          </Button>
        </div>
        {ownAttendance && !ownAttendance.check_out && ownAttendance.shift_date !== date && (
          <p role="status" className="w-full text-sm text-muted-foreground">
            Your open shift started on {ownAttendance.shift_date}. Checking out will finish this
            same record.
          </p>
        )}
        {!data?.canManage && !sharedFrontDesk && (
          <p className="w-full text-xs text-muted-foreground">
            {networkStatus.data?.allowed
              ? "Registered office Wi-Fi detected; this check-in will be marked Wi-Fi."
              : networkStatus.error
                ? "Wi-Fi status is unavailable; manual check-in is still available."
                : "Manual check-in is available when you are away from registered office Wi-Fi."}
          </p>
        )}
      </section>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          Could not load attendance. {error.message}
        </p>
      )}
      {sharedFrontDesk && (operatorStaffQuery.error || operatorAttendanceQuery.error) && (
        <p role="alert" className="text-sm text-destructive">
          Could not load the verified Front Desk operator&apos;s attendance.{" "}
          {(operatorStaffQuery.error ?? operatorAttendanceQuery.error)?.message}
        </p>
      )}
      {!data?.canManage && (
        <p className="rounded-xl border border-brand-border bg-card px-4 py-3 text-sm text-muted-foreground">
          {session?.role === "Front Desk"
            ? "Your verified Front Desk operator profile determines your shift and attendance."
            : `Your shift: ${reportTime?.shift_pattern ?? "Morning"} · ${
                reportTime?.reporting_time ?? DEFAULT_REPORTING_TIME
              }–${reportTime?.shift_end ?? "17:00"}.`}{" "}
          Night shifts end 07:00 the next day. Grace:{" "}
          {reportTime?.grace_minutes ?? DEFAULT_GRACE_MINUTES} minutes.
        </p>
      )}

      <Accordion
        type="multiple"
        defaultValue={["weekly-shift", "attendance-log"]}
        className="space-y-3"
      >
        <AccordionItem value="weekly-shift" className="rounded-2xl border border-brand-border px-4">
          <AccordionTrigger className="text-left">Monthly staff roster · {month}</AccordionTrigger>
          <AccordionContent>
            <section className="rounded-xl border border-brand-border bg-card p-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="font-bold">
                    {data?.canManageShifts
                      ? "Allocate the monthly staff roster"
                      : "Your monthly shift roster"}
                  </h2>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {data?.canManageShifts
                      ? "Choose a department and week, assign each day, then save the month."
                      : "Your scheduled shifts and days off are listed by week below."}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Morning 07:00–17:00 · Afternoon 14:00–22:00 · Night 17:00–07:00 next day
                  </p>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <Input
                    type="month"
                    aria-label="Schedule month"
                    value={month}
                    onChange={(event) => setMonth(event.target.value)}
                    className="w-48"
                  />
                </div>
              </div>
              {monthlyQuery.error && (
                <p role="alert" className="mt-3 text-sm text-destructive">
                  Could not load the saved monthly shifts. {monthlyQuery.error.message}
                </p>
              )}
              {data?.canManageShifts && scheduleDepartments.length > 0 && (
                <div
                  className="mt-4 flex gap-2 overflow-x-auto pb-2"
                  role="tablist"
                  aria-label="Staff departments"
                >
                  {scheduleDepartments.map((item) => (
                    <Button
                      key={item}
                      type="button"
                      role="tab"
                      aria-selected={scheduleDepartment === item}
                      variant={scheduleDepartment === item ? "default" : "outline"}
                      className="shrink-0 rounded-full"
                      onClick={() => setSelectedScheduleDepartment(item)}
                    >
                      {departmentLabel(item)} (
                      {scheduleRoster.filter((member) => member.department === item).length})
                    </Button>
                  ))}
                </div>
              )}
              {weeks.length > 0 && (
                <div
                  className="mt-3 flex gap-2 overflow-x-auto pb-2"
                  role="tablist"
                  aria-label="Roster weeks"
                >
                  {weeks.map((week, index) => (
                    <Button
                      key={week.week_start}
                      type="button"
                      role="tab"
                      aria-selected={Math.min(selectedScheduleWeek, weeks.length - 1) === index}
                      variant={
                        Math.min(selectedScheduleWeek, weeks.length - 1) === index
                          ? "default"
                          : "outline"
                      }
                      className="shrink-0"
                      onClick={() => setSelectedScheduleWeek(index)}
                    >
                      Week {index + 1}{" "}
                      <span className="ml-1 text-xs font-normal">{week.label}</span>
                    </Button>
                  ))}
                </div>
              )}
              {visibleWeek && monthlyQuery.isPending ? (
                <p className="mt-4 text-sm text-muted-foreground">Loading saved roster…</p>
              ) : visibleWeek && scheduleDepartmentStaff.length > 0 ? (
                <div className="mt-3 grid gap-3 xl:grid-cols-2">
                  {scheduleDepartmentStaff.map((member) => {
                    const counts = new Map<string, number>();
                    const weekDays = WEEKDAY_NAMES.map((_, dayIndex) => {
                      const assignment = getRosterDay(member.id, visibleWeek.week_start, dayIndex);
                      const label =
                        assignment.day_status === "Scheduled"
                          ? assignment.shift_pattern
                          : assignment.day_status;
                      counts.set(label, (counts.get(label) ?? 0) + 1);
                      return {
                        assignment,
                        dayIndex,
                        label: weekDayLabel(visibleWeek.week_start, dayIndex),
                      };
                    });
                    return (
                      <article
                        key={member.id}
                        className="rounded-2xl border border-brand-border bg-brand-soft/40 p-3 sm:p-4"
                      >
                        <header className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h3 className="font-bold">{member.name}</h3>
                            <p className="text-xs text-muted-foreground">
                              {member.department} · Week{" "}
                              {Math.min(selectedScheduleWeek, weeks.length - 1) + 1} ·{" "}
                              {visibleWeek.label}
                            </p>
                          </div>
                          <span className="text-xs text-muted-foreground">{member.role}</span>
                        </header>
                        {data?.canManageShifts && (
                          <div className="mt-3 flex flex-wrap gap-1.5">
                            {["Morning", "Afternoon", "Night", "Sick", "Leave"].map((shift) => (
                              <Button
                                key={shift}
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => applyRosterWeek(member.id, shift)}
                              >
                                {shift === "Morning"
                                  ? "All week: Morning"
                                  : shift === "Afternoon"
                                    ? "All week: Afternoon"
                                    : shift === "Night"
                                      ? "All week: Night"
                                      : `All week: ${shift}`}
                              </Button>
                            ))}
                          </div>
                        )}
                        {data?.canManageShifts && (
                          <p className="mt-2 text-xs text-muted-foreground">
                            Set days off in each day&apos;s selector below. An off day applies only
                            to that date.
                          </p>
                        )}
                        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-4 2xl:grid-cols-7">
                          {weekDays.map(({ assignment, dayIndex, label }) => (
                            <label
                              key={dayIndex}
                              className={`grid gap-1 rounded-xl border bg-background p-2 text-xs ${
                                assignment.day_status === "Sick"
                                  ? "border-red-400"
                                  : assignment.day_status === "Leave"
                                    ? "border-amber-400"
                                    : assignment.day_status === "Off"
                                      ? "border-dashed"
                                      : assignment.shift_pattern === "Morning"
                                        ? "border-emerald-500/60"
                                        : assignment.shift_pattern === "Afternoon"
                                          ? "border-sky-500/60"
                                          : "border-violet-500/60"
                              }`}
                            >
                              <span className="font-semibold">{label}</span>
                              {data?.canManageShifts ? (
                                <select
                                  aria-label={`${member.name} ${label} shift`}
                                  className="h-9 min-w-0 rounded-md border bg-background px-2 text-xs"
                                  value={
                                    assignment.day_status === "Scheduled"
                                      ? assignment.shift_pattern
                                      : assignment.day_status
                                  }
                                  onChange={(event) =>
                                    setRosterDay(
                                      member.id,
                                      visibleWeek.week_start,
                                      dayIndex,
                                      event.currentTarget.value,
                                    )
                                  }
                                >
                                  <option value="Morning">Morning · 07–17</option>
                                  <option value="Afternoon">Afternoon · 14–22</option>
                                  <option value="Night">Night · 17–07</option>
                                  <option value="Off">Day off</option>
                                  <option value="Sick">Sick</option>
                                  <option value="Leave">Leave</option>
                                </select>
                              ) : (
                                <span>
                                  {assignment.day_status === "Scheduled"
                                    ? assignment.shift_pattern === "Off"
                                      ? assignment.day_status
                                      : `${assignment.shift_pattern} · ${SHIFT_WINDOWS[assignment.shift_pattern].start}–${SHIFT_WINDOWS[assignment.shift_pattern].end}`
                                    : assignment.day_status}
                                </span>
                              )}
                            </label>
                          ))}
                        </div>
                        <div className="mt-3 flex flex-wrap gap-1.5">
                          {[...counts.entries()].map(([label, count]) => (
                            <span
                              key={label}
                              className="rounded-full border bg-background px-2.5 py-1 text-xs"
                            >
                              {label}: <strong>{count}</strong>
                            </span>
                          ))}
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <p className="mt-4 rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                  {data?.canManageShifts
                    ? "No active staff are listed for this department."
                    : "No roster is available for this week."}
                </p>
              )}
              {data?.canManageShifts && scheduleRoster.length > 0 && (
                <div className="sticky bottom-3 z-10 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card/95 p-3 shadow-lg backdrop-blur">
                  <span className="text-sm text-muted-foreground">
                    {Object.keys(monthlyShiftSelections).length
                      ? `${Object.keys(monthlyShiftSelections).length} daily changes not saved`
                      : "Roster changes save for all departments"}
                  </span>
                  <Button
                    type="button"
                    disabled={savingMonth || monthlyQuery.isPending || !!monthlyQuery.error}
                    onClick={() => void saveMonth()}
                  >
                    {savingMonth ? "Saving month…" : `Save ${month} roster`}
                  </Button>
                </div>
              )}
            </section>
          </AccordionContent>
        </AccordionItem>
        <AccordionItem
          value="attendance-log"
          className="rounded-2xl border border-brand-border px-4"
        >
          <AccordionTrigger className="text-left">
            Attendance log · {visibleRows.length} staff · {date}
          </AccordionTrigger>
          <AccordionContent>
            <div className="overflow-x-auto rounded-xl border border-brand-border bg-card">
              <table className="w-full text-left text-sm">
                <thead className="border-b bg-brand-soft text-xs uppercase tracking-wider text-muted-foreground">
                  <tr>
                    {[
                      "Staff",
                      "Department",
                      "Shift Date",
                      "Check In",
                      "Check Out",
                      "Recorded Via",
                      "Hours",
                      "Late",
                      "Status",
                      "Reporting",
                    ].map((heading) => (
                      <th key={heading} className="whitespace-nowrap px-3 py-2 font-semibold">
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {isPending && (
                    <tr>
                      <td colSpan={10} className="px-3 py-6 text-center text-muted-foreground">
                        Loading attendance…
                      </td>
                    </tr>
                  )}
                  {!isPending && visibleRows.length === 0 && (
                    <tr>
                      <td colSpan={10} className="px-3 py-6 text-center text-muted-foreground">
                        No staff are registered for this property.
                      </td>
                    </tr>
                  )}
                  {!isPending &&
                    visibleRows.map(({ member, attendance, shift }) => (
                      <tr
                        key={member.id}
                        className={`border-b last:border-0 ${attendance?.is_late ? "bg-status-cancelled text-destructive" : ""}`}
                      >
                        <td className="px-3 py-2 font-semibold">{member.name}</td>
                        <td className="px-3 py-2">{member.department}</td>
                        <td className="whitespace-nowrap px-3 py-2">
                          {attendance?.shift_date ?? date}
                        </td>
                        <td className="px-3 py-2">{clock(attendance?.check_in)}</td>
                        <td className="px-3 py-2">{clock(attendance?.check_out)}</td>
                        <td className="whitespace-nowrap px-3 py-2">
                          {attendance?.check_in_method ?? "—"}
                        </td>
                        <td className="px-3 py-2">
                          {attendance
                            ? workedHours(attendance.check_in, attendance.check_out) || "—"
                            : "—"}
                        </td>
                        <td className="px-3 py-2">
                          {!attendance
                            ? "—"
                            : attendance.is_late
                              ? `Late ${attendance.late_minutes}m`
                              : "On time"}
                        </td>
                        <td className="px-3 py-2">
                          {attendanceState({
                            check_in: attendance?.check_in ?? null,
                            check_out: attendance?.check_out ?? null,
                          })}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          {attendance?.shift_pattern ?? shift?.shift_pattern ?? "Morning"} ·{" "}
                          {attendance?.reporting_time ??
                            shift?.reporting_time ??
                            DEFAULT_REPORTING_TIME}{" "}
                          (+
                          {attendance?.grace_minutes ??
                            shift?.grace_minutes ??
                            DEFAULT_GRACE_MINUTES}
                          m)
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  );
}
