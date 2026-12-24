import { roomNumbersMatch } from "@/lib/room-occupancy";
import type { HousekeepingTask } from "@/lib/types";

export const ROOM_TASKS = [
  "Clean bedroom",
  "Clean bathroom",
  "Change bed linen",
  "Replace used towels",
  "Empty bins",
  "Sweep and mop floor",
  "Dust surfaces",
  "Sanitize high-touch surfaces",
  "Check coffee station",
  "Inspect lights, TV and remote",
  "Report damage or missing items",
] as const;

export const ASSIGNABLE_TASKS: HousekeepingTask["task"][] = [
  "Clean Room",
  "Change Linen",
  "Fix Tap",
  "General Task",
  ...ROOM_TASKS,
];

const ROOM_CLEANING_TASKS = new Set<HousekeepingTask["task"]>(["Clean Room", ...ROOM_TASKS]);

export function isRoomCleaningTask(task: HousekeepingTask["task"]): boolean {
  return ROOM_CLEANING_TASKS.has(task);
}

export function tasksAssignedToHousekeeper(
  tasks: HousekeepingTask[],
  housekeeperName: string,
): HousekeepingTask[] {
  const normalizedName = housekeeperName.trim().toLocaleLowerCase();
  if (!normalizedName) return [];
  return tasks.filter((task) => task.assigned_to.trim().toLocaleLowerCase() === normalizedName);
}

export function partitionHousekeepingTasks(tasks: HousekeepingTask[]) {
  return {
    active: tasks.filter((task) => task.status !== "Inspected"),
    archived: tasks.filter((task) => task.status === "Inspected"),
  };
}

export function inspectRoomCleaningTasks(
  tasks: HousekeepingTask[],
  roomNumber: string,
  completedAt: string,
): HousekeepingTask[] {
  return tasks.map((task) =>
    roomNumbersMatch(task.room_number, roomNumber) &&
    isRoomCleaningTask(task.task) &&
    task.status !== "Inspected"
      ? { ...task, status: "Inspected" as const, done_at: completedAt }
      : task,
  );
}
