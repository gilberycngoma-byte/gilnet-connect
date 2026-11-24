import { describe, expect, it } from "vitest";
import { groupRoomsByBlock } from "@/lib/room-blocks";

describe("room block groups", () => {
  it("groups rooms into the requested ranges and leaves later admin rooms separate", () => {
    const grouped = groupRoomsByBlock(
      Array.from({ length: 17 }, (_, index) => ({ number: String(index + 1) })),
    );

    expect(grouped.map(({ label, rooms }) => [label, rooms.map((room) => room.number)])).toEqual([
      ["Block 1", ["1", "2", "3", "4", "5", "6"]],
      ["Block 2", ["7", "8", "9"]],
      ["Block 3", ["10", "11", "12", "13", "14", "15"]],
      ["Additional Rooms", ["16", "17"]],
    ]);
  });
});
