import { useState } from "react";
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
  WEEKDAY_NAMES,
  workedHours,
} from "@/lib/attendance-rules";
import { STAFF_DEPARTMENTS } from "@/lib/types";

const ALL_DEPARTMENTS = "all";

function isMonthlyShift(value: string): value is AttendanceShiftPattern {
  return value === "Morning" || value === "Afternoon" || value === "Night";
}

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
  const [selectedStaffId, setSelectedStaffId] = useState(staffId);
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  });
  const [monthlyShiftSelections, setMonthlyShiftSelections] = useState<
    Record<
      string,
      { shift_pattern: AttendanceShiftPattern | "mixed" | ""; off_day_indices: number[] }
    >
  >({});
  const [savingMonth, setSavingMonth] = useState(false);
  const weeks = monthWeekStarts(month);
  const scheduleStaffId = data?.canManageShifts ? selectedStaffId : attendanceStaffId;
  const monthlyQuery = useQuery({
    queryKey: ["staff-monthly-shifts", month, scheduleStaffId],
    enabled: !!scheduleStaffId && weeks.length > 0,
    queryFn: async () => {
      const assignments = await Promise.all(
        weeks.map(({ week_start }) => listWeeklyShiftAssignments({ data: { week_start } })),
      );
      return assignments.flat();
    },
  });
  const selectedMonthlyWeeks = weeks.map((week) => {
    const savedDays =
      monthlyQuery.data?.filter(
        (assignment) =>
          assignment.staff_user_id === scheduleStaffId && assignment.week_start === week.week_start,
      ) ?? [];
    const savedPatterns = new Set(
      savedDays.flatMap((assignment) =>
        assignment.shift_pattern === "Off" ? [] : [assignment.shift_pattern],
      ),
    );
    const savedPattern =
      savedDays.length === 0
        ? ""
        : savedPatterns.size > 1
          ? "mixed"
          : ([...savedPatterns][0] ?? "Morning");
    const savedOffDays = savedDays
      .filter((assignment) => assignment.shift_pattern === "Off")
      .map((assignment) => assignment.day_index)
      .sort((left, right) => left - right);
    const key = `${scheduleStaffId}:${week.week_start}`;
    const selection = monthlyShiftSelections[key];
    return {
      ...week,
      key,
      shift_pattern: selection?.shift_pattern ?? savedPattern,
      off_day_indices: selection?.off_day_indices ?? savedOffDays,
      has_saved_schedule: savedDays.length > 0,
    };
  });
  const saveMonth = async () => {
    const plannedWeeks: Array<{
      week_start: string;
      shift_pattern: AttendanceShiftPattern;
      off_day_indices: number[];
    }> = [];
    for (const week of selectedMonthlyWeeks) {
      if (!isMonthlyShift(week.shift_pattern)) {
        toast.error("Choose one working shift for every week in this month.");
        return;
      }
      if (!week.off_day_indices.length) {
        toast.error("Select one or more rest days for every week in this month.");
        return;
      }
      plannedWeeks.push({
        week_start: week.week_start,
        shift_pattern: week.shift_pattern,
        off_day_indices: week.off_day_indices,
      });
    }
    if (!scheduleStaffId || !plannedWeeks.length) return;
    setSavingMonth(true);
    try {
      await saveMonthlyWeeklyShiftPlan({
        data: {
          staff_user_id: scheduleStaffId,
          weeks: plannedWeeks,
        },
      });
      await monthlyQuery.refetch();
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
          <AccordionTrigger className="text-left">
            Monthly shifts and rest days · {month}
          </AccordionTrigger>
          <AccordionContent>
            <section className="rounded-xl border border-brand-border bg-card p-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="font-bold">
                    {data?.canManageShifts
                      ? "Allocate monthly shifts and rest days"
                      : "Your monthly shifts and rest days"}
                  </h2>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {data?.canManageShifts
                      ? "Choose each week's shift and select any number of rest days. Save once for the month."
                      : "Your scheduled shifts and rest days are listed by week below."}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Morning 07:00–17:00 · Afternoon 14:00–22:00 · Night 17:00–07:00 next day
                  </p>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  {data?.canManageShifts && (
                    <Select value={selectedStaffId} onValueChange={setSelectedStaffId}>
                      <SelectTrigger
                        aria-label="Staff member for monthly shift plan"
                        className="w-52"
                      >
                        <SelectValue placeholder="Select staff" />
                      </SelectTrigger>
                      <SelectContent>
                        {scheduleRoster.map((member) => (
                          <SelectItem key={member.id} value={member.id}>
                            {member.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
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
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {selectedMonthlyWeeks.map((week, index) => (
                  <div key={week.week_start} className="rounded-xl border border-brand-border p-3">
                    <p className="text-sm font-semibold">Week {index + 1}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{week.label}</p>
                    {data?.canManageShifts ? (
                      <>
                        <Select
                          value={week.shift_pattern}
                          onValueChange={(value) => {
                            if (value === "Morning" || value === "Afternoon" || value === "Night") {
                              setMonthlyShiftSelections((current) => ({
                                ...current,
                                [week.key]: {
                                  shift_pattern: value,
                                  off_day_indices: week.off_day_indices,
                                },
                              }));
                            }
                          }}
                        >
                          <SelectTrigger
                            aria-label={`Working shift for week ${index + 1}`}
                            className="mt-3"
                          >
                            <SelectValue placeholder="Choose a working shift" />
                          </SelectTrigger>
                          <SelectContent>
                            {week.shift_pattern === "mixed" && (
                              <SelectItem value="mixed">Existing daily shifts differ</SelectItem>
                            )}
                            <SelectItem value="Morning">Morning · 07–17</SelectItem>
                            <SelectItem value="Afternoon">Afternoon · 14–22</SelectItem>
                            <SelectItem value="Night">Night · 17–07</SelectItem>
                          </SelectContent>
                        </Select>
                        <div className="mt-3 grid grid-cols-2 gap-2">
                          {WEEKDAY_NAMES.map((day, dayIndex) => {
                            const isRestDay = week.off_day_indices.includes(dayIndex);
                            const label = weekDayLabel(week.week_start, dayIndex);
                            return (
                              <Button
                                key={day}
                                type="button"
                                variant={isRestDay ? "secondary" : "outline"}
                                aria-pressed={isRestDay}
                                aria-label={`${label} rest day`}
                                className={`justify-start ${isRestDay ? "border-amber-400 bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-50" : ""}`}
                                onClick={() => {
                                  const offDayIndices = isRestDay
                                    ? week.off_day_indices.filter((item) => item !== dayIndex)
                                    : [...week.off_day_indices, dayIndex].sort(
                                        (left, right) => left - right,
                                      );
                                  setMonthlyShiftSelections((current) => ({
                                    ...current,
                                    [week.key]: {
                                      shift_pattern: week.shift_pattern,
                                      off_day_indices: offDayIndices,
                                    },
                                  }));
                                }}
                              >
                                {label} · {isRestDay ? "Rest" : "Work"}
                              </Button>
                            );
                          })}
                        </div>
                      </>
                    ) : (
                      <p className="mt-3 text-sm">
                        Shift:{" "}
                        {week.off_day_indices.length === 7
                          ? "Off all week"
                          : isMonthlyShift(week.shift_pattern)
                            ? week.shift_pattern
                            : week.has_saved_schedule
                              ? "Mixed"
                              : "Not scheduled"}
                      </p>
                    )}
                    <p className="mt-3 text-sm font-medium">
                      Rest days:{" "}
                      {week.off_day_indices.length
                        ? week.off_day_indices
                            .map((dayIndex) => weekDayLabel(week.week_start, dayIndex))
                            .join(", ")
                        : week.has_saved_schedule
                          ? "None assigned"
                          : "Not scheduled yet"}
                    </p>
                  </div>
                ))}
              </div>
              {data?.canManageShifts && (
                <Button
                  className="mt-4"
                  disabled={
                    savingMonth ||
                    monthlyQuery.isPending ||
                    !scheduleStaffId ||
                    selectedMonthlyWeeks.some(
                      (week) => !isMonthlyShift(week.shift_pattern) || !week.off_day_indices.length,
                    )
                  }
                  onClick={() => void saveMonth()}
                >
                  {savingMonth ? "Saving month…" : `Save ${month} shift plan`}
                </Button>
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
