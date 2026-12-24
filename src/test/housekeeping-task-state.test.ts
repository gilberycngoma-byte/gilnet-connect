import { describe, expect, it } from "vitest";
import {
  inspectRoomCleaningTasks,
  partitionHousekeepingTasks,
  tasksAssignedToHousekeeper,
} from "@/lib/housekeepingTaskState";
import type { HousekeepingTask } from "@/lib/types";

const makeTask = (
  id: string,
  room_number: string,
  task: HousekeepingTask["task"],
  status: HousekeepingTask["status"] = "Reported",
): HousekeepingTask => ({
  id,
  property_code: "CHANICHE",
  room_number,
  task,
  assigned_to: "Martha",
  status,
  priority: "Medium",
  created_at: "2026-12-05T08:00:00Z",
});

describe("housekeeping task daily state", () => {
  it("archives inspected tasks and retains unfinished tasks in the active list", () => {
    const tasks = [
      makeTask("clean", "02", "Clean Room", "Inspected"),
      makeTask("linen", "2", "Change bed linen", "In Progress"),
    ];

    expect(partitionHousekeepingTasks(tasks)).toEqual({
      active: [tasks[1]],
      archived: [tasks[0]],
    });
  });

  it("completes cleaning tasks for a room but leaves repair tasks and other rooms open", () => {
    const tasks = [
      makeTask("clean", "02", "Clean Room", "In Progress"),
      makeTask("linen", "2", "Change bed linen", "Done"),
      makeTask("repair", "2", "Fix Tap"),
      makeTask("other-room", "3", "Clean Room"),
    ];

    const updated = inspectRoomCleaningTasks(tasks, "2", "2026-12-05T10:00:00Z");

    expect(updated[0]).toMatchObject({ status: "Inspected", done_at: "2026-12-05T10:00:00Z" });
    expect(updated[1]).toMatchObject({ status: "Inspected", done_at: "2026-12-05T10:00:00Z" });
    expect(updated[2]).toMatchObject({ status: "Reported" });
    expect(updated[3]).toMatchObject({ status: "Reported" });
  });

  it("shows staff only tasks assigned to their name, ignoring case and whitespace", () => {
    const tasks = [
      makeTask("assigned", "101", "Clean Room"),
      { ...makeTask("other", "102", "Clean Room"), assigned_to: "John" },
    ];

    expect(tasksAssignedToHousekeeper(tasks, "  MARTHA ")).toEqual([tasks[0]]);
    expect(tasksAssignedToHousekeeper(tasks, "")).toEqual([]);
  });
});
