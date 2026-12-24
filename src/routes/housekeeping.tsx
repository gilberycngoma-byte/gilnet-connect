import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, ClipboardCheck, Search } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/gpm/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { can, useSession } from "@/lib/auth";
import { keys, uid, useStored, write } from "@/lib/db";
import {
  ASSIGNABLE_TASKS,
  inspectRoomCleaningTasks,
  isRoomCleaningTask,
  partitionHousekeepingTasks,
  ROOM_TASKS,
  tasksAssignedToHousekeeper,
} from "@/lib/housekeepingTaskState";
import { money } from "@/lib/payments";
import { roomsWithActiveReservations } from "@/lib/room-occupancy";
import { listStaffRecipients } from "@/lib/staff.functions";
import type { StaffRecipient } from "@/lib/staffRecipients";
import type { MenuItem } from "@/lib/restaurant";
import type {
  HousekeepingTask,
  HousekeepingShiftReport,
  LostFoundItem,
  Priority,
  Property,
  Reservation,
  Room,
  RoomStatus,
} from "@/lib/types";
import { APP_NAME } from "@/lib/version";

export const Route = createFileRoute("/housekeeping")({
  head: () => ({
    meta: [{ title: `Housekeeping - ${APP_NAME}` }],
  }),
  component: Housekeeping,
});

type KanbanColumn = {
  title: string;
  status: RoomStatus;
  tone: string;
};

const COLUMNS: KanbanColumn[] = [
  { title: "Dirty", status: "Dirty", tone: "bg-amber-50 border-amber-200" },
  { title: "Cleaning", status: "Cleaning", tone: "bg-sky-50 border-sky-200" },
  {
    title: "Ready for inspection",
    status: "Ready for Inspection",
    tone: "bg-violet-50 border-violet-200",
  },
  { title: "Inspected", status: "Inspected", tone: "bg-emerald-50 border-emerald-200" },
  { title: "Vacant", status: "Available", tone: "bg-emerald-50 border-emerald-200" },
  { title: "Maintenance", status: "Out of Order", tone: "bg-red-50 border-red-200" },
];

const ROOM_AMENITIES = [
  "Soap",
  "Shampoo",
  "Bath towels",
  "Hand towels",
  "Toilet paper",
  "Bottled water",
  "Coffee sachets",
  "Tea bags",
  "Sugar sachets",
  "Milk portions",
];
const ROOM_INVENTORY = [
  "TV remote",
  "Mirror",
  "Lamp / lamp stand",
  "Television",
  "Kettle",
  "Hair dryer",
  "Towel",
  "Bed linen",
  "Pillow",
  "Chair",
  "Table",
  "Door lock",
  "Bathroom fixture",
  "Other item",
];
const LOST_FOUND_ITEMS = [
  "Phone",
  "Wallet",
  "Keys",
  "Jewelry",
  "Clothing",
  "Bag",
  "Electronics",
  "Documents",
  "Other",
];

function localDate() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function Housekeeping() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const property = useStored<Property | null>(keys.property(code), null);
  const rooms = useStored<Room[]>(keys.rooms(code), []);
  const reservations = useStored<Reservation[]>(keys.reservations(code), []);
  const tasks = useStored<HousekeepingTask[]>(keys.housekeepingTasks(code), []);
  const shiftReports = useStored<HousekeepingShiftReport[]>(keys.housekeepingReports(code), []);
  const lostFound = useStored<LostFoundItem[]>(keys.lostFound(code), []);
  const menu = useStored<MenuItem[]>(keys.menu(code), []);
  const [search, setSearch] = useState("");
  const [selectedTaskRooms, setSelectedTaskRooms] = useState<string[]>([]);
  const [taskText, setTaskText] = useState<HousekeepingTask["task"]>("Clean Room");
  const [assignedTo, setAssignedTo] = useState("");
  const [priority, setPriority] = useState<Priority>("Medium");
  const [staffRecipients, setStaffRecipients] = useState<StaffRecipient[]>([]);
  const [staffLoadError, setStaffLoadError] = useState("");
  const [lostItem, setLostItem] = useState("");
  const [lostOtherItem, setLostOtherItem] = useState("");
  const [lostRoom, setLostRoom] = useState("");
  const [foundDate, setFoundDate] = useState(localDate());
  const [workRoom, setWorkRoom] = useState("");
  const [workDate, setWorkDate] = useState(localDate());
  const [shift, setShift] = useState<HousekeepingShiftReport["shift"]>("Morning");
  const [assignedHousekeeper, setAssignedHousekeeper] = useState("");
  const [workedBy, setWorkedBy] = useState(
    session?.role === "Housekeeping" ? (session.user_name ?? "") : "",
  );
  const [completedTasks, setCompletedTasks] = useState<string[]>([]);
  const [amenityQuantities, setAmenityQuantities] = useState<Record<string, number>>({});
  const [minibarQuantities, setMinibarQuantities] = useState<Record<string, number>>({});
  const [otherIssueName, setOtherIssueName] = useState("");
  const [roomIssueStatuses, setRoomIssueStatuses] = useState<
    Record<string, "" | "Damaged" | "Missing">
  >({});

  useEffect(() => {
    let active = true;
    if (!code) return;

    void listStaffRecipients()
      .then((recipients) => {
        if (active) setStaffRecipients(recipients);
      })
      .catch((cause: unknown) => {
        console.error("Could not load housekeeping staff.", cause);
        if (active) {
          setStaffLoadError(
            cause instanceof Error ? cause.message : "Could not load housekeeping staff.",
          );
        }
      });

    return () => {
      active = false;
    };
  }, [code]);

  const housekeeperNames = [
    ...staffRecipients
      .filter((recipient) => recipient.department.toLowerCase().includes("housekeeping"))
      .map((recipient) => recipient.name),
    ...(session?.role === "Housekeeping" && session.user_name ? [session.user_name] : []),
  ].filter((name, index, names) => names.indexOf(name) === index);
  const { active: activeTasks, archived: archivedTasks } = partitionHousekeepingTasks(tasks);
  const isHousekeeper = session?.role === "Housekeeping";
  const canAssignTasks = can(session?.role, "room_admin");
  const canInspectTasks = canAssignTasks || session?.role === "Front Desk Supervisor";
  const visibleTasks = isHousekeeper
    ? tasksAssignedToHousekeeper(activeTasks, session.user_name)
    : activeTasks;
  const displayRooms = useMemo(
    () => roomsWithActiveReservations(rooms, reservations),
    [rooms, reservations],
  );
  const filteredRooms = useMemo(
    () => displayRooms.filter((room) => room.number.includes(search.trim())),
    [displayRooms, search],
  );
  const occupiedRooms = useMemo(
    () =>
      displayRooms
        .filter((room) => room.status === "Occupied")
        .map((room) => {
          const reservation = reservations.find((item) => item.id === room.reservationId);
          const checkOut = reservation?.check_out_date ?? room.checkOut ?? "";
          return {
            room,
            stayType:
              checkOut && checkOut <= localDate() ? ("Check-out" as const) : ("Service" as const),
          };
        }),
    [displayRooms, reservations],
  );
  const selectedWorkRoom = occupiedRooms.find((entry) => entry.room.number === workRoom);
  const occupiedRoomNumbers = new Set(occupiedRooms.map(({ room }) => room.number));
  const assignableRooms = displayRooms.filter((room) => room.status !== "Out of Order");
  const readyRooms = displayRooms.filter(
    (room) =>
      (room.status === "Inspected" || room.status === "Available") &&
      !occupiedRoomNumbers.has(room.number),
  );
  const frontDeskRooms = displayRooms.filter(
    (room) =>
      room.status !== "Out of Order" &&
      room.status !== "Occupied" &&
      !occupiedRoomNumbers.has(room.number),
  );
  const tasksToday = tasks.filter((task) => task.created_at.slice(0, 10) === localDate());
  const completedTasksToday = tasksToday.filter(
    (task) => task.status === "Done" || task.status === "Inspected",
  ).length;
  const checkoutsToday = occupiedRooms.filter((entry) => entry.stayType === "Check-out").length;
  const stayoversToday = occupiedRooms.length - checkoutsToday;
  const vacantRooms = displayRooms.filter(
    (room) => !occupiedRoomNumbers.has(room.number) && room.status !== "Out of Order",
  ).length;

  const setRoomStatus = (roomNumber: string, status: RoomStatus) => {
    const isInspectionDecision = status === "Inspected" || status === "Available";
    if (isInspectionDecision && !canInspectTasks) {
      toast.error("Only a supervisor can pass inspection or mark a room vacant.");
      return;
    }
    if (!isInspectionDecision && !isHousekeeper && !canAssignTasks && !canInspectTasks) {
      toast.error("Housekeeping staff or a supervisor must update room cleaning status.");
      return;
    }
    write(
      keys.rooms(code),
      rooms.map((room) => (room.number === roomNumber ? { ...room, status } : room)),
    );
    if (status === "Inspected" || status === "Available") {
      const completedAt = new Date().toISOString();
      const updatedTasks = inspectRoomCleaningTasks(tasks, roomNumber, completedAt);
      if (updatedTasks.some((task, index) => task !== tasks[index])) {
        write(keys.housekeepingTasks(code), updatedTasks);
      }
    }
  };

  const addTask = () => {
    const roomNumbers = selectedTaskRooms.filter((number) =>
      assignableRooms.some((room) => room.number === number),
    );
    if (!roomNumbers.length || !assignedTo.trim()) {
      toast.error("Select at least one room and a housekeeper.");
      return;
    }
    const createdAt = new Date().toISOString();
    const newTasks: HousekeepingTask[] = roomNumbers.map((room_number) => ({
      id: uid(),
      property_code: code,
      room_number,
      task: taskText,
      assigned_to: assignedTo.trim(),
      status: "Reported",
      priority,
      created_at: createdAt,
    }));
    write(keys.housekeepingTasks(code), [...newTasks, ...tasks]);
    setSelectedTaskRooms([]);
    setAssignedTo("");
    toast.success(
      `Assigned ${taskText} to ${newTasks.length} room${newTasks.length === 1 ? "" : "s"}`,
    );
  };

  const updateTask = (id: string, status: HousekeepingTask["status"]) => {
    const task = tasks.find((item) => item.id === id);
    if (!task) return;
    const ownsTask =
      isHousekeeper &&
      task.assigned_to.trim().toLocaleLowerCase() ===
        (session?.user_name ?? "").trim().toLocaleLowerCase();
    if (
      (status === "Inspected" && !canInspectTasks) ||
      (status !== "Inspected" && !canAssignTasks && !ownsTask && !canInspectTasks)
    ) {
      toast.error("You do not have permission to change this housekeeping task.");
      return;
    }
    const completedAt = new Date().toISOString();
    const updatedTasks = tasks.map((item) =>
      item.id === id
        ? {
            ...item,
            status,
            done_at:
              status === "Reported"
                ? null
                : status === "Done" || status === "Inspected"
                  ? completedAt
                  : item.done_at,
          }
        : item,
    );
    write(keys.housekeepingTasks(code), updatedTasks);
    if (isRoomCleaningTask(task.task) && !occupiedRoomNumbers.has(task.room_number)) {
      const room = rooms.find((item) => item.number === task.room_number);
      if (status === "In Progress" && room?.status === "Dirty") {
        setRoomStatus(task.room_number, "Cleaning");
      } else if (status === "Done") {
        const unfinishedCleaningTasks = updatedTasks.filter(
          (item) =>
            item.room_number === task.room_number &&
            isRoomCleaningTask(item.task) &&
            item.status !== "Done" &&
            item.status !== "Inspected",
        );
        if (!unfinishedCleaningTasks.length) {
          setRoomStatus(task.room_number, "Ready for Inspection");
        }
      } else if (status === "Reported") {
        setRoomStatus(task.room_number, "Cleaning");
      } else if (status === "Inspected") {
        const uninspectedCleaningTasks = updatedTasks.filter(
          (item) =>
            item.room_number === task.room_number &&
            isRoomCleaningTask(item.task) &&
            item.status !== "Inspected",
        );
        if (!uninspectedCleaningTasks.length) {
          setRoomStatus(task.room_number, "Inspected");
        }
      }
    }
  };

  const addLostFound = () => {
    const itemName = lostItem === "Other" ? lostOtherItem.trim() : lostItem.trim();
    if (!itemName) {
      toast.error("Choose an item or enter the found item name.");
      return;
    }
    const item: LostFoundItem = {
      id: uid(),
      property_code: code,
      item: itemName,
      room_number: lostRoom.trim(),
      found_by: session?.user_name ?? "Staff",
      date: new Date(`${foundDate}T12:00:00`).toISOString(),
      status: "Kept",
    };
    write(keys.lostFound(code), [item, ...lostFound]);
    setLostItem("");
    setLostOtherItem("");
    setLostRoom("");
    toast.success("Lost & found item recorded");
  };

  const saveShiftReport = () => {
    if (!selectedWorkRoom || !assignedHousekeeper.trim() || !workedBy.trim()) {
      toast.error("Choose an occupied room and enter the assigned and working housekeepers.");
      return;
    }
    if (!completedTasks.length) {
      toast.error("Tick at least one completed housekeeping task before saving.");
      return;
    }
    if (roomIssueStatuses["Other item"] && !otherIssueName.trim()) {
      toast.error("Name the missing or damaged item.");
      return;
    }
    const report: HousekeepingShiftReport = {
      id: uid(),
      property_code: code,
      room_number: workRoom,
      work_date: workDate,
      shift,
      stay_type: selectedWorkRoom.stayType,
      assigned_to: assignedHousekeeper.trim(),
      worked_by: workedBy.trim(),
      completed_tasks: completedTasks,
      amenities: Object.fromEntries(
        ROOM_AMENITIES.map((item) => [item, amenityQuantities[item] ?? 0]),
      ),
      room_issues: Object.entries(roomIssueStatuses)
        .filter((entry): entry is [string, "Damaged" | "Missing"] => entry[1] !== "")
        .map(([item, condition]) => ({
          item: item === "Other item" && otherIssueName.trim() ? otherIssueName.trim() : item,
          condition,
        })),
      minibar_consumed: menu.flatMap((item) => {
        const quantity = minibarQuantities[item.id] ?? 0;
        return item.is_minibar && quantity > 0
          ? [
              {
                menu_item_id: item.id,
                item_name: item.name,
                quantity,
                unit_price: item.price,
              },
            ]
          : [];
      }),
      recorded_at: new Date().toISOString(),
    };
    write(keys.housekeepingReports(code), [report, ...shiftReports]);
    if (selectedWorkRoom.stayType === "Service") {
      write(
        keys.rooms(code),
        rooms.map((room) => (room.number === workRoom ? { ...room, serviced_at: workDate } : room)),
      );
    }
    setCompletedTasks([]);
    setAmenityQuantities({});
    setMinibarQuantities({});
    setRoomIssueStatuses({});
    setOtherIssueName("");
    toast.success(`Room ${workRoom} shift report saved`);
  };

  return (
    <AppShell title="Housekeeping" allow="housekeeping" hidePageHeading>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">
            Room turnaround
          </p>
          <h1 className="mt-2 text-3xl font-semibold">Housekeeping Board</h1>
          <p className="mt-1 text-sm text-muted-foreground">{property?.name ?? code}</p>
        </div>
        <div className="relative w-full max-w-xs">
          <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
          <Input
            className="pl-9"
            aria-label="Search room"
            placeholder="Search room"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      </div>

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {[
          { label: "Check-outs", value: checkoutsToday, tone: "text-red-600" },
          { label: "Stayovers / service", value: stayoversToday, tone: "text-amber-600" },
          { label: "Vacant rooms", value: vacantRooms, tone: "text-emerald-600" },
          {
            label: "Tasks completed today",
            value: `${completedTasksToday} / ${tasksToday.length}`,
            tone: "text-primary",
          },
          { label: "Ready to sell", value: readyRooms.length, tone: "text-emerald-600" },
        ].map((item) => (
          <article key={item.label} className="rounded-xl border bg-card p-4 shadow-sm">
            <p className={`text-2xl font-bold ${item.tone}`}>{item.value}</p>
            <p className="text-xs text-muted-foreground">{item.label}</p>
          </article>
        ))}
      </div>

      <div className="grid gap-3 overflow-x-auto lg:grid-cols-6">
        {COLUMNS.map((column) => {
          const columnRooms = filteredRooms.filter((room) => room.status === column.status);
          return (
            <section
              key={column.status}
              className={`min-w-48 rounded-2xl border p-3 ${column.tone}`}
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-semibold text-slate-900">{column.title}</h2>
                <span className="rounded-full bg-white px-2 py-1 text-xs font-bold text-slate-900">
                  {columnRooms.length}
                </span>
              </div>
              <div className="space-y-2">
                {columnRooms.map((room) => (
                  <article key={room.number} className="rounded-xl border bg-card p-3 shadow-sm">
                    <p className="font-bold">Room {room.number}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {room.type} · {room.floor ?? "Floor 1"}
                    </p>
                    {room.status === "Dirty" && (isHousekeeper || canAssignTasks) && (
                      <Button
                        size="sm"
                        className="mt-3 w-full"
                        onClick={() => setRoomStatus(room.number, "Cleaning")}
                      >
                        Start Cleaning
                      </Button>
                    )}
                    {room.status === "Cleaning" && (isHousekeeper || canAssignTasks) && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="mt-3 w-full"
                        onClick={() => setRoomStatus(room.number, "Ready for Inspection")}
                      >
                        <ClipboardCheck className="h-4 w-4" /> Request inspection
                      </Button>
                    )}
                    {room.status === "Cleaning" && !isHousekeeper && !canAssignTasks && (
                      <p className="mt-3 text-xs text-muted-foreground">Cleaning in progress.</p>
                    )}
                    {room.status === "Ready for Inspection" && canInspectTasks && (
                      <div className="mt-3 grid gap-2">
                        <Button
                          size="sm"
                          className="w-full"
                          onClick={() => setRoomStatus(room.number, "Inspected")}
                        >
                          <ClipboardCheck className="h-4 w-4" /> Pass inspection
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="w-full"
                          onClick={() => setRoomStatus(room.number, "Cleaning")}
                        >
                          Fail · Return to cleaning
                        </Button>
                      </div>
                    )}
                    {room.status === "Ready for Inspection" && !canInspectTasks && (
                      <p className="mt-3 text-xs font-medium text-violet-700">
                        Waiting for supervisor inspection.
                      </p>
                    )}
                    {room.status === "Inspected" &&
                      (canInspectTasks ? (
                        <Button
                          size="sm"
                          className="mt-3 w-full"
                          onClick={() => setRoomStatus(room.number, "Available")}
                        >
                          <CheckCircle2 className="h-4 w-4" /> Mark vacant
                        </Button>
                      ) : (
                        <p className="mt-3 text-xs font-medium text-emerald-700">
                          Passed inspection · Ready to sell
                        </p>
                      ))}
                    {room.status === "Out of Order" && (
                      <p className="mt-3 text-xs text-muted-foreground">
                        Maintenance must release this room before cleaning.
                      </p>
                    )}
                  </article>
                ))}
                {!columnRooms.length && (
                  <p className="py-6 text-center text-xs text-slate-600">No rooms</p>
                )}
              </div>
            </section>
          );
        })}
      </div>

      <section className="mt-6 rounded-2xl border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-bold">Front Desk · Ready to Sell</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Rooms become ready only after a supervisor passes inspection.
            </p>
          </div>
          <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800">
            {readyRooms.length} ready
          </span>
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {frontDeskRooms.map((room) => {
            const ready = room.status === "Inspected" || room.status === "Available";
            return (
              <article
                key={room.number}
                className={`rounded-xl border p-3 ${ready ? "border-emerald-300 bg-emerald-50" : "border-red-200 bg-red-50"}`}
              >
                <p className="font-semibold">Room {room.number}</p>
                <p
                  className={`mt-1 text-xs font-bold ${ready ? "text-emerald-700" : "text-red-700"}`}
                >
                  {ready ? "READY TO SELL" : "NOT READY"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {ready
                    ? "Passed inspection"
                    : room.status === "Ready for Inspection"
                      ? "Waiting for inspection"
                      : room.status}
                </p>
              </article>
            );
          })}
          {!frontDeskRooms.length && (
            <p className="text-sm text-muted-foreground">No vacant rooms are available to sell.</p>
          )}
        </div>
      </section>

      <section className="mt-8 rounded-2xl border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-bold">Occupied rooms · Housekeeping shift</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Rooms due out today are marked Check-out; guests staying beyond today are marked
              Service.
            </p>
          </div>
          <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold">
            {localDate()} · {occupiedRooms.length} occupied
          </span>
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {occupiedRooms.map(({ room, stayType }) => (
            <button
              key={room.number}
              type="button"
              onClick={() => setWorkRoom(room.number)}
              className={`rounded-xl border p-3 text-left ${workRoom === room.number ? "border-primary bg-primary/5" : "bg-background"}`}
            >
              <span className="font-semibold">Room {room.number}</span>
              <span
                className={`mt-1 block text-xs font-semibold ${stayType === "Check-out" ? "text-amber-700" : "text-sky-700"}`}
              >
                {stayType}
              </span>
              <span className="mt-1 block text-xs text-muted-foreground">
                {room.guestName ?? "Guest"} · due {room.checkOut ?? "not recorded"}
              </span>
            </button>
          ))}
          {!occupiedRooms.length && (
            <p className="text-sm text-muted-foreground">No occupied rooms to service today.</p>
          )}
        </div>
        <div className="mt-6 grid gap-5 lg:grid-cols-2">
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="report-room">Assigned room</Label>
                <select
                  id="report-room"
                  className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                  value={workRoom}
                  onChange={(event) => setWorkRoom(event.target.value)}
                >
                  <option value="">Select occupied room</option>
                  {occupiedRooms.map(({ room, stayType }) => (
                    <option key={room.number} value={room.number}>
                      Room {room.number} · {stayType}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="assigned-housekeeper">Assigned housekeeper</Label>
                <Input
                  id="assigned-housekeeper"
                  className="mt-1"
                  list="housekeeping-staff-list"
                  placeholder="Select or enter a housekeeper"
                  value={assignedHousekeeper}
                  onChange={(event) => setAssignedHousekeeper(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="work-staff">Housekeeper who worked in room</Label>
                <Input
                  id="work-staff"
                  className="mt-1"
                  list="housekeeping-staff-list"
                  placeholder="Select or enter the person who cleaned"
                  value={workedBy}
                  onChange={(event) => setWorkedBy(event.target.value)}
                />
              </div>
              <datalist id="housekeeping-staff-list">
                {housekeeperNames.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              <div>
                <Label htmlFor="work-date">Work date</Label>
                <Input
                  id="work-date"
                  type="date"
                  className="mt-1"
                  value={workDate}
                  onChange={(event) => setWorkDate(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="work-shift">Shift</Label>
                <select
                  id="work-shift"
                  className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                  value={shift}
                  onChange={(event) =>
                    setShift(event.target.value as HousekeepingShiftReport["shift"])
                  }
                >
                  {["Morning", "Afternoon", "Night"].map((item) => (
                    <option key={item}>{item}</option>
                  ))}
                </select>
              </div>
            </div>
            {selectedWorkRoom && (
              <p className="rounded-xl border border-primary/20 bg-primary/5 p-3 text-sm">
                Selected: <b>Room {workRoom}</b> · {selectedWorkRoom.stayType} today
              </p>
            )}
            <fieldset className="rounded-xl border bg-background p-4">
              <legend className="px-2 text-sm font-semibold">Completed work</legend>
              <p className="mb-3 text-xs text-muted-foreground">
                Tick each task completed in this room.
                {completedTasks.length ? ` ${completedTasks.length} selected.` : ""}
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {ROOM_TASKS.map((item) => (
                  <label
                    key={item}
                    className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm transition-colors hover:bg-muted/50 ${
                      completedTasks.includes(item) ? "border-primary/50 bg-primary/5" : ""
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                      checked={completedTasks.includes(item)}
                      onChange={(event) =>
                        setCompletedTasks((current) =>
                          event.target.checked
                            ? [...current, item]
                            : current.filter((task) => task !== item),
                        )
                      }
                    />
                    {item}
                  </label>
                ))}
              </div>
            </fieldset>
            <Button className="w-full sm:w-auto" onClick={saveShiftReport} disabled={!workRoom}>
              Save room shift report
            </Button>
          </div>
          <div className="space-y-5">
            <fieldset className="rounded-xl border bg-background p-4">
              <legend className="px-2 text-sm font-semibold">Room amenities stocked</legend>
              <p className="mb-3 text-xs text-muted-foreground">
                Select the quantity left in the room.
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {ROOM_AMENITIES.map((item) => (
                  <label
                    key={item}
                    className="flex min-h-11 items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm"
                  >
                    <span className="min-w-0">{item}</span>
                    <select
                      aria-label={`${item} quantity`}
                      className="h-9 w-36 shrink-0 rounded-md border bg-background px-2 text-sm"
                      value={amenityQuantities[item] ?? 0}
                      onChange={(event) =>
                        setAmenityQuantities((current) => ({
                          ...current,
                          [item]: Number(event.target.value),
                        }))
                      }
                    >
                      {[0, 1, 2, 3, 4, 5].map((quantity) => (
                        <option key={quantity} value={quantity}>
                          {quantity === 0 ? "Not stocked" : quantity}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="rounded-xl border bg-background p-4">
              <legend className="px-2 text-sm font-semibold">Minibar check</legend>
              <p className="mb-3 text-xs text-muted-foreground">
                Record consumed quantities for Front Desk review.
              </p>
              {!menu.some((item) => item.is_minibar) ? (
                <p className="rounded-lg bg-muted/50 p-3 text-sm text-muted-foreground">
                  No minibar items are configured in menu and stock.
                </p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {menu
                    .filter((item) => item.is_minibar)
                    .map((item) => (
                      <label
                        key={item.id}
                        className="flex min-h-14 items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm"
                      >
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{item.name}</span>
                          <span className="block text-xs text-muted-foreground">
                            {money(item.price)}
                            {item.stock != null ? ` · stock ${item.stock}` : ""}
                          </span>
                        </span>
                        <Input
                          aria-label={`${item.name} consumed quantity`}
                          className="h-9 w-20 shrink-0"
                          type="number"
                          min="0"
                          step="1"
                          value={minibarQuantities[item.id] ?? 0}
                          onChange={(event) =>
                            setMinibarQuantities((current) => ({
                              ...current,
                              [item.id]: Math.max(0, Math.floor(Number(event.target.value) || 0)),
                            }))
                          }
                        />
                      </label>
                    ))}
                </div>
              )}
            </fieldset>
            <fieldset className="rounded-xl border bg-background p-4">
              <legend className="px-2 text-sm font-semibold">Missing or damaged items</legend>
              <p className="mb-3 text-xs text-muted-foreground">
                Leave items set to OK unless something needs attention.
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {ROOM_INVENTORY.map((item) => {
                  const condition = roomIssueStatuses[item] ?? "";
                  return (
                    <label
                      key={item}
                      className="flex min-h-11 items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm"
                    >
                      <span className="min-w-0">{item}</span>
                      <select
                        aria-label={`${item} condition`}
                        className={`h-9 w-32 shrink-0 rounded-md border bg-background px-2 text-sm ${
                          condition ? "border-amber-500 text-amber-700" : ""
                        }`}
                        value={condition}
                        onChange={(event) =>
                          setRoomIssueStatuses((current) => ({
                            ...current,
                            [item]: event.target.value as "" | "Damaged" | "Missing",
                          }))
                        }
                      >
                        <option value="">OK</option>
                        <option value="Damaged">Damaged</option>
                        <option value="Missing">Missing</option>
                      </select>
                    </label>
                  );
                })}
              </div>
              {roomIssueStatuses["Other item"] && (
                <Input
                  aria-label="Other room item"
                  className="mt-3"
                  value={otherIssueName}
                  onChange={(event) => setOtherIssueName(event.target.value)}
                  placeholder="Name the missing or damaged item"
                />
              )}
            </fieldset>
          </div>
        </div>
        <details className="mt-6 rounded-xl border p-4">
          <summary className="cursor-pointer font-semibold">
            Housekeeping shift reports
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {shiftReports.length}
            </span>
          </summary>
          <div className="mt-4 space-y-2">
            {shiftReports.slice(0, 20).map((report) => (
              <article key={report.id} className="rounded-xl border bg-background p-3 text-sm">
                <p className="font-semibold">
                  Room {report.room_number} · {report.stay_type} · {report.work_date} ·{" "}
                  {report.shift}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Assigned to {report.assigned_to} · Worked by {report.worked_by}
                </p>
                <p className="mt-2">Completed: {report.completed_tasks.join(", ")}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Amenities:{" "}
                  {Object.entries(report.amenities)
                    .map(([item, quantity]) => `${item} × ${quantity}`)
                    .join(", ") || "None recorded"}
                </p>
                {report.room_issues.length > 0 && (
                  <p className="mt-1 text-sm text-destructive">
                    Room issues:{" "}
                    {report.room_issues
                      .map((issue) => `${issue.item} — ${issue.condition}`)
                      .join(", ")}
                  </p>
                )}
              </article>
            ))}
            {!shiftReports.length && (
              <p className="rounded-lg bg-muted/50 p-3 text-sm text-muted-foreground">
                No shift reports recorded.
              </p>
            )}
          </div>
        </details>
      </section>

      <div className="mt-8 grid gap-5 lg:grid-cols-2">
        <section className="rounded-2xl border bg-card p-5">
          <h2 className="font-bold">
            {isHousekeeper ? "My assigned rooms" : "Supervisor live task board"}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Cleaning tasks stay open until a supervisor passes inspection.
          </p>
          {staffLoadError && (
            <p role="alert" className="mt-2 text-sm text-destructive">
              Could not load staff names: {staffLoadError}
            </p>
          )}
          {canAssignTasks && (
            <div className="mt-4 rounded-xl border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label>Assign rooms</Label>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setSelectedTaskRooms(assignableRooms.map((room) => room.number))}
                  >
                    Select all
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setSelectedTaskRooms([])}
                  >
                    Clear
                  </Button>
                </div>
              </div>
              <div className="mt-2 grid max-h-48 gap-2 overflow-y-auto rounded-lg bg-muted/40 p-3 sm:grid-cols-2">
                {assignableRooms.map((room) => (
                  <label key={room.number} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={selectedTaskRooms.includes(room.number)}
                      onChange={(event) =>
                        setSelectedTaskRooms((current) =>
                          event.target.checked
                            ? [...current, room.number]
                            : current.filter((number) => number !== room.number),
                        )
                      }
                    />
                    <span>
                      Room {room.number} · {room.status}
                    </span>
                  </label>
                ))}
                {!assignableRooms.length && (
                  <p className="text-sm text-muted-foreground">No rooms can be assigned.</p>
                )}
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="task-assignee">Assigned to</Label>
                  <Input
                    id="task-assignee"
                    className="mt-1"
                    list="housekeeping-staff-list"
                    value={assignedTo}
                    onChange={(event) => setAssignedTo(event.target.value)}
                    placeholder="Select a housekeeper"
                  />
                </div>
                <div>
                  <Label htmlFor="task-type">Task</Label>
                  <select
                    id="task-type"
                    className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                    value={taskText}
                    onChange={(event) =>
                      setTaskText(event.target.value as HousekeepingTask["task"])
                    }
                  >
                    {ASSIGNABLE_TASKS.map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label htmlFor="task-priority">Priority</Label>
                  <select
                    id="task-priority"
                    className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                    value={priority}
                    onChange={(event) => setPriority(event.target.value as Priority)}
                  >
                    {["Low", "Medium", "High", "Urgent"].map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                </div>
              </div>
              <Button className="mt-4" onClick={addTask} disabled={!selectedTaskRooms.length}>
                Assign to {selectedTaskRooms.length || "selected"} room
                {selectedTaskRooms.length === 1 ? "" : "s"}
              </Button>
            </div>
          )}
          <div className="mt-5 space-y-2">
            {visibleTasks.map((task) => {
              const ownsTask =
                isHousekeeper &&
                task.assigned_to.trim().toLocaleLowerCase() ===
                  (session?.user_name ?? "").trim().toLocaleLowerCase();
              const canWorkTask = canAssignTasks || ownsTask;
              return (
                <article
                  key={task.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-sm"
                >
                  <div>
                    <p className="font-semibold">
                      Room {task.room_number} · {task.task}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {task.assigned_to} · {task.priority} · {task.status}
                    </p>
                  </div>
                  {task.status === "Reported" && canWorkTask && (
                    <Button size="sm" onClick={() => updateTask(task.id, "In Progress")}>
                      Start
                    </Button>
                  )}
                  {task.status === "In Progress" && canWorkTask && (
                    <Button size="sm" variant="outline" onClick={() => updateTask(task.id, "Done")}>
                      Done
                    </Button>
                  )}
                  {task.status === "Done" && canInspectTasks && (
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => updateTask(task.id, "Inspected")}>
                        Pass inspection
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => updateTask(task.id, "Reported")}
                      >
                        Fail · Reassign
                      </Button>
                    </div>
                  )}
                  {task.status === "Done" && !canInspectTasks && (
                    <span className="text-xs text-amber-700">Waiting for inspection</span>
                  )}
                </article>
              );
            })}
            {!visibleTasks.length && (
              <p className="text-sm text-muted-foreground">
                {isHousekeeper ? "No rooms are assigned to you." : "No open housekeeping tasks."}
              </p>
            )}
          </div>
          {!!archivedTasks.length && (
            <details className="mt-4 rounded-lg border p-3">
              <summary className="cursor-pointer text-sm font-medium">
                Completed task history ({archivedTasks.length})
              </summary>
              <div className="mt-3 space-y-2">
                {archivedTasks.map((task) => (
                  <p key={task.id} className="text-xs text-muted-foreground">
                    Room {task.room_number} · {task.task} · {task.assigned_to}
                  </p>
                ))}
              </div>
            </details>
          )}
        </section>

        <section className="rounded-2xl border bg-card p-5">
          <h2 className="font-bold">Lost &amp; Found</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Log found belongings, then mark them claimed when returned.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-[1.2fr_0.8fr_0.9fr_auto]">
            <div>
              <Label htmlFor="lost-item">Item</Label>
              <select
                id="lost-item"
                className="mt-1 h-10 w-full rounded-md border bg-background px-3 text-sm"
                value={lostItem}
                onChange={(event) => setLostItem(event.target.value)}
              >
                <option value="">Select item</option>
                {LOST_FOUND_ITEMS.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
              {lostItem === "Other" && (
                <Input
                  aria-label="Other lost and found item"
                  className="mt-2"
                  value={lostOtherItem}
                  onChange={(event) => setLostOtherItem(event.target.value)}
                  placeholder="Describe the item"
                />
              )}
            </div>
            <div>
              <Label htmlFor="lost-room">Room</Label>
              <select
                id="lost-room"
                className="mt-1 h-10 w-full rounded-md border bg-background px-3 text-sm"
                value={lostRoom}
                onChange={(event) => setLostRoom(event.target.value)}
              >
                <option value="">Select room</option>
                {rooms.map((room) => (
                  <option key={room.number}>{room.number}</option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="found-date">Found date</Label>
              <Input
                id="found-date"
                className="mt-1 h-10"
                type="date"
                value={foundDate}
                onChange={(event) => setFoundDate(event.target.value)}
              />
            </div>
            <div className="flex items-end">
              <Button className="h-10 w-full" onClick={addLostFound}>
                Record item
              </Button>
            </div>
          </div>
          <div className="mt-5 space-y-2">
            {lostFound.map((item) => (
              <article
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background p-3 text-sm"
              >
                <div>
                  <p className="font-semibold">{item.item}</p>
                  <p className="text-xs text-muted-foreground">
                    Room {item.room_number || "—"} · Found by {item.found_by} ·{" "}
                    {item.date.slice(0, 10)} · {item.status}
                  </p>
                </div>
                {item.status === "Kept" && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      write(
                        keys.lostFound(code),
                        lostFound.map((entry) =>
                          entry.id === item.id ? { ...entry, status: "Claimed" } : entry,
                        ),
                      )
                    }
                  >
                    Mark Claimed
                  </Button>
                )}
              </article>
            ))}
            {!lostFound.length && (
              <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                No lost &amp; found items yet.
              </p>
            )}
          </div>
        </section>
      </div>
    </AppShell>
  );
}
