import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { LogIn, LogOut } from "lucide-react";
import { toast } from "sonner";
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
  checkIn,
  checkOut,
  currentAttendanceDate,
  listWeeklyShiftAssignments,
  saveWeeklyShiftAssignment,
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
  SHIFT_WINDOWS,
  workedHours,
} from "@/lib/attendance-rules";
import { STAFF_DEPARTMENTS } from "@/lib/types";

const ALL_DEPARTMENTS = "all";

function mondayIso(value = new Date()) {
  const date = new Date(value);
  const day = date.getDay();
  date.setDate(date.getDate() - ((day + 6) % 7));
  return date.toISOString().slice(0, 10);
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
  const ownAttendance = data ? attendanceForDateOrOpenShift(data.rows, staffId, date) : undefined;
  const isToday = date === currentAttendanceDate();
  const ownDepartment =
    data?.roster.find((member) => member.id === staffId)?.department ??
    defaultDepartmentForRole(session?.role);
  const reportTime = data?.shifts.find((shift) => shift.department === ownDepartment);
  const canPunch = isToday && (department === ALL_DEPARTMENTS || department === ownDepartment);
  const roster = data?.canManage
    ? data.roster
    : data?.roster.length
      ? data.roster
      : session
        ? [
            {
              id: staffId,
              name: session.user_name,
              department: ownDepartment,
              role: session.role,
            },
          ]
        : [];
  const visibleRows = roster.map((member) => ({
    member,
    attendance: data ? (attendanceForDateOrOpenShift(data.rows, member.id, date) ?? null) : null,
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
  const [weekStart, setWeekStart] = useState(mondayIso);
  const [selectedStaffId, setSelectedStaffId] = useState(staffId);
  const weeklyQuery = useQuery({
    queryKey: ["staff-weekly-shifts", weekStart],
    queryFn: () => listWeeklyShiftAssignments({ data: { week_start: weekStart } }),
  });
  const weekDays = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(`${weekStart}T12:00:00`);
    date.setDate(date.getDate() + index);
    return {
      index,
      date,
      iso: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`,
    };
  });

  const run = async (action: "checkIn" | "checkOut") => {
    setBusy(true);
    try {
      if (action === "checkIn") {
        const attendance = await checkIn();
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
      } else await checkOut();
      await refetch();
      if (action === "checkOut") toast.success("Check-out recorded.");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not update attendance.");
    } finally {
      setBusy(false);
    }
  };

  const indicateShift = async (dayIndex: number, shiftPattern: AttendanceShiftPattern | "Off") => {
    const targetStaffId = data?.canManage ? selectedStaffId : staffId;
    if (!targetStaffId) return;
    const window =
      shiftPattern === "Off" ? { start: "00:00", end: "00:00" } : SHIFT_WINDOWS[shiftPattern];
    try {
      await saveWeeklyShiftAssignment({
        data: {
          staff_user_id: targetStaffId,
          week_start: weekStart,
          day_index: dayIndex,
          shift_pattern: shiftPattern,
          start_time: window.start,
          end_time: window.end,
        },
      });
      await weeklyQuery.refetch();
      toast.success(`${shiftPattern} shift saved for the week.`);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not save weekly shift.");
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
            disabled={busy || isPending || !canPunch || !!ownAttendance}
            onClick={() => void run("checkIn")}
          >
            <LogIn className="mr-1 h-4 w-4" />
            {ownAttendance
              ? ownAttendance.shift_date === date
                ? "Reported today"
                : ownAttendance.shift_pattern === "Night"
                  ? "Night shift in progress"
                  : "Shift in progress"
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
        {!data?.canManage && (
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
      {!data?.canManage && (
        <p className="rounded-xl border border-brand-border bg-card px-4 py-3 text-sm text-muted-foreground">
          {session?.role === "Front Desk"
            ? "Front Desk staff can choose their own shift for each day of the week below."
            : `Your shift: ${reportTime?.shift_pattern ?? "Morning"} · ${
                reportTime?.reporting_time ?? DEFAULT_REPORTING_TIME
              }–${reportTime?.shift_end ?? "17:00"}.`}{" "}
          Night shifts end 07:00 the next day. Grace:{" "}
          {reportTime?.grace_minutes ?? DEFAULT_GRACE_MINUTES} minutes.
        </p>
      )}

      <section className="rounded-2xl border border-brand-border bg-card p-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-bold">Weekly shift</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Morning 07:00–17:00 · Afternoon 14:00–22:00 · Night 17:00–07:00 next day · Off
            </p>
            {!data?.canManage && session?.role === "Front Desk" && (
              <p className="mt-2 text-xs font-semibold text-primary">
                Choose one shift for each day of this week.
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {data?.canManage && (
              <Select value={selectedStaffId} onValueChange={setSelectedStaffId}>
                <SelectTrigger aria-label="Staff member for weekly shift" className="w-52">
                  <SelectValue placeholder="Select staff" />
                </SelectTrigger>
                <SelectContent>
                  {roster.map((member) => (
                    <SelectItem key={member.id} value={member.id}>
                      {member.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Input
              type="date"
              aria-label="Week start"
              value={weekStart}
              onChange={(event) =>
                setWeekStart(mondayIso(new Date(`${event.target.value}T12:00:00`)))
              }
              className="w-44"
            />
          </div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          {weekDays.map((day) => {
            const assignment = weeklyQuery.data?.find(
              (item) =>
                item.staff_user_id === (data?.canManage ? selectedStaffId : staffId) &&
                item.day_index === day.index,
            );
            return (
              <div key={day.iso} className="rounded-xl border border-brand-border p-3">
                <p className="text-xs font-semibold">
                  {day.date.toLocaleDateString(undefined, { weekday: "short" })}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {day.date.toLocaleDateString(undefined, { day: "numeric", month: "short" })}
                </p>
                <Select
                  value={assignment?.shift_pattern ?? ""}
                  onValueChange={(value) =>
                    void indicateShift(day.index, value as AttendanceShiftPattern | "Off")
                  }
                >
                  <SelectTrigger aria-label={`Shift for ${day.iso}`} className="mt-3">
                    <SelectValue placeholder="Choose" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Morning">Morning · 07–17</SelectItem>
                    <SelectItem value="Afternoon">Afternoon · 14–22</SelectItem>
                    <SelectItem value="Night">Night · 17–07</SelectItem>
                    <SelectItem value="Off">Off</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            );
          })}
        </div>
      </section>

      <div className="overflow-x-auto rounded-2xl border border-brand-border bg-card">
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
                  <td className="whitespace-nowrap px-3 py-2">{attendance?.shift_date ?? date}</td>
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
                    {attendance?.reporting_time ?? shift?.reporting_time ?? DEFAULT_REPORTING_TIME}{" "}
                    (+
                    {attendance?.grace_minutes ?? shift?.grace_minutes ?? DEFAULT_GRACE_MINUTES}m)
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
