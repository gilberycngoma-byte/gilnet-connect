import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, ClipboardCheck, Search } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/gpm/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSession } from "@/lib/auth";
import { keys, uid, useStored, write } from "@/lib/db";
import {
  ASSIGNABLE_TASKS,
  inspectRoomCleaningTasks,
  partitionHousekeepingTasks,
  ROOM_TASKS,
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
  { title: "Inspected", status: "Inspected", tone: "bg-violet-50 border-violet-200" },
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
  const [taskRoom, setTaskRoom] = useState("");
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

  const setRoomStatus = (roomNumber: string, status: RoomStatus) => {
    write(
      keys.rooms(code),
      rooms.map((room) => (room.number === roomNumber ? { ...room, status } : room)),
    );
    if (status === "Available") {
      const completedAt = new Date().toISOString();
      const updatedTasks = inspectRoomCleaningTasks(tasks, roomNumber, completedAt);
      if (updatedTasks.some((task, index) => task !== tasks[index])) {
        write(keys.housekeepingTasks(code), updatedTasks);
      }
    }
  };

  const addTask = () => {
    if (!taskRoom.trim() || !assignedTo.trim()) return;
    const task: HousekeepingTask = {
      id: uid(),
      property_code: code,
      room_number: taskRoom.trim(),
      task: taskText,
      assigned_to: assignedTo.trim(),
      status: "Reported",
      priority,
      created_at: new Date().toISOString(),
    };
    write(keys.housekeepingTasks(code), [task, ...tasks]);
    setTaskRoom("");
    setAssignedTo("");
    toast.success("Housekeeping task assigned");
  };

  const updateTask = (id: string, status: HousekeepingTask["status"]) => {
    write(
      keys.housekeepingTasks(code),
      tasks.map((task) =>
        task.id === id
          ? {
              ...task,
              status,
              done_at:
                status === "Done" || status === "Inspected"
                  ? new Date().toISOString()
                  : task.done_at,
            }
          : task,
      ),
    );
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

      <div className="grid gap-3 overflow-x-auto lg:grid-cols-5">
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
                    {room.status === "Dirty" && (
                      <Button
                        size="sm"
                        className="mt-3 w-full"
                        onClick={() => setRoomStatus(room.number, "Cleaning")}
                      >
                        Start Cleaning
                      </Button>
                    )}
                    {room.status === "Cleaning" && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="mt-3 w-full"
                        onClick={() => setRoomStatus(room.number, "Inspected")}
                      >
                        <ClipboardCheck className="h-4 w-4" /> Done
                      </Button>
                    )}
                    {room.status === "Inspected" && (
                      <Button
                        size="sm"
                        className="mt-3 w-full"
                        onClick={() => setRoomStatus(room.number, "Available")}
                      >
                        <CheckCircle2 className="h-4 w-4" /> Inspect / Vacant
                      </Button>
                    )}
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
          <div className="space-y-3">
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
              <p className="rounded-lg bg-muted p-3 text-sm">
                Room {workRoom} is a <b>{selectedWorkRoom.stayType}</b> today.
              </p>
            )}
            <fieldset>
              <legend className="mb-2 text-sm font-medium">
                Completed work (tick each task done)
              </legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {ROOM_TASKS.map((item) => (
                  <label key={item} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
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
            <Button onClick={saveShiftReport} disabled={!workRoom}>
              Save room shift report
            </Button>
          </div>
          <div className="space-y-5">
            <fieldset>
              <legend className="mb-2 text-sm font-medium">
                Room amenities stocked (select quantity)
              </legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {ROOM_AMENITIES.map((item) => (
                  <label key={item} className="flex items-center justify-between gap-2 text-sm">
                    {item}
                    <select
                      aria-label={`${item} quantity`}
                      className="h-8 rounded-md border bg-background px-2"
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
            <fieldset>
              <legend className="mb-2 text-sm font-medium">
                Minibar check (items to review at Front Desk)
              </legend>
              {!menu.some((item) => item.is_minibar) ? (
                <p className="text-sm text-muted-foreground">
                  No minibar items are configured in menu and stock.
                </p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {menu
                    .filter((item) => item.is_minibar)
                    .map((item) => (
                      <label
                        key={item.id}
                        className="flex items-center justify-between gap-2 text-sm"
                      >
                        <span>
                          {item.name} · {money(item.price)}
                          {item.stock != null ? ` · stock ${item.stock}` : ""}
                        </span>
                        <Input
                          aria-label={`${item.name} consumed quantity`}
                          className="h-8 w-20"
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
            <fieldset>
              <legend className="mb-2 text-sm font-medium">Missing or damaged room items</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {ROOM_INVENTORY.map((item) => (
                  <label key={item} className="flex items-center justify-between gap-2 text-sm">
                    {item}
                    <select
                      aria-label={`${item} condition`}
                      className="h-8 rounded-md border bg-background px-2"
                      value={roomIssueStatuses[item] ?? ""}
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
                ))}
              </div>
              {roomIssueStatuses["Other item"] && (
                <Input
                  aria-label="Other room item"
                  className="mt-2"
                  value={otherIssueName}
                  onChange={(event) => setOtherIssueName(event.target.value)}
                  placeholder="Name the missing or damaged item"
                />
              )}
            </fieldset>
          </div>
        </div>
        <div className="mt-6 border-t pt-4">
          <h3 className="font-semibold">Housekeeping shift reports</h3>
          <div className="mt-3 space-y-2">
            {shiftReports.slice(0, 20).map((report) => (
              <article key={report.id} className="rounded-xl border p-3 text-sm">
                <p className="font-semibold">
                  Room {report.room_number} · {report.stay_type} · {report.work_date} ·{" "}
                  {report.shift}
                </p>
                <p className="text-xs text-muted-foreground">
                  Assigned to {report.assigned_to} · Worked by {report.worked_by}
                </p>
                <p className="mt-1">Completed: {report.completed_tasks.join(", ")}</p>
                <p className="mt-1">
                  Amenities:{" "}
                  {Object.entries(report.amenities)
                    .map(([item, quantity]) => `${item} × ${quantity}`)
                    .join(", ") || "None recorded"}
                </p>
                {report.room_issues.length > 0 && (
                  <p className="mt-1 text-destructive">
                    Room issues:{" "}
                    {report.room_issues
                      .map((issue) => `${issue.item} — ${issue.condition}`)
                      .join(", ")}
                  </p>
                )}
              </article>
            ))}
            {!shiftReports.length && (
              <p className="text-sm text-muted-foreground">No shift reports recorded.</p>
            )}
          </div>
        </div>
      </section>

      <div className="mt-8 grid gap-5 lg:grid-cols-2">
        <section className="rounded-2xl border bg-card p-5">
          <h2 className="font-bold">Assign housekeeping task</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Inspected tasks clear from the daily list; completed records stay saved below.
          </p>
          {staffLoadError && (
            <p role="alert" className="mt-2 text-sm text-destructive">
              Could not load staff names: {staffLoadError}
            </p>
          )}
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="task-room">Room</Label>
              <Input
                id="task-room"
                className="mt-1"
                value={taskRoom}
                onChange={(event) => setTaskRoom(event.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="task-assignee">Assigned to</Label>
              <Input
                id="task-assignee"
                className="mt-1"
                value={assignedTo}
                onChange={(event) => setAssignedTo(event.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="task-type">Task</Label>
              <select
                id="task-type"
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={taskText}
                onChange={(event) => setTaskText(event.target.value as HousekeepingTask["task"])}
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
          <Button className="mt-4" onClick={addTask}>
            Assign task
          </Button>
          <div className="mt-5 space-y-2">
            {activeTasks.map((task) => (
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
                {task.status === "Reported" && (
                  <Button size="sm" onClick={() => updateTask(task.id, "In Progress")}>
                    Start
                  </Button>
                )}
                {task.status === "In Progress" && (
                  <Button size="sm" variant="outline" onClick={() => updateTask(task.id, "Done")}>
                    Done
                  </Button>
                )}
                {task.status === "Done" && (
                  <Button size="sm" onClick={() => updateTask(task.id, "Inspected")}>
                    Inspect
                  </Button>
                )}
              </article>
            ))}
            {!activeTasks.length && (
              <p className="text-sm text-muted-foreground">No open housekeeping tasks.</p>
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
          <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_140px_160px_auto]">
            <div>
              <Label htmlFor="lost-item">Item</Label>
              <select
                id="lost-item"
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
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
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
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
                className="mt-1"
                type="date"
                value={foundDate}
                onChange={(event) => setFoundDate(event.target.value)}
              />
            </div>
            <div className="flex items-end">
              <Button onClick={addLostFound}>Record</Button>
            </div>
          </div>
          <div className="mt-5 space-y-2">
            {lostFound.map((item) => (
              <article
                key={item.id}
                className="flex items-center justify-between rounded-xl border p-3 text-sm"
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
              <p className="text-sm text-muted-foreground">No lost &amp; found items.</p>
            )}
          </div>
        </section>
      </div>
    </AppShell>
  );
}
