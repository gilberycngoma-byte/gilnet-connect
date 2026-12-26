import { beforeEach, describe, expect, it } from "vitest";
import { keys, read, write } from "@/lib/db";
import { mergeRoomLayoutCache, queueRoomLayoutChange } from "@/lib/room-layout";

const propertyCode = "HOTEL1";

describe("room layout cache", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps queued layout changes local and overlays them without losing operations", () => {
    write(
      keys.roomLayoutCache(propertyCode),
      [
        {
          property_code: propertyCode,
          room_number: "101",
          room_type: "Standard",
          floor: "1",
          display_order: 3,
          revision: 4,
          deleted: false,
          updated_at: "2026-01-01T00:00:00.000Z",
        },
      ],
      false,
    );
    queueRoomLayoutChange(propertyCode, {
      number: "101",
      type: "Suite",
      floor: "2",
    });

    expect(read(keys.roomLayoutOutbox(propertyCode), {})).toEqual({
      "101": {
        roomNumber: "101",
        roomType: "Suite",
        floor: "2",
        displayOrder: 3,
        expectedRevision: 4,
        deleted: false,
      },
    });

    const merged = mergeRoomLayoutCache(propertyCode, [
      { number: "101", type: "Standard", floor: "1", status: "Occupied", price: 120 },
    ]);
    expect(merged).toEqual([
      {
        number: "101",
        type: "Suite",
        floor: "2",
        display_order: 3,
        status: "Occupied",
        price: 120,
      },
    ]);
  });

  it("hides rooms with locally queued tombstones", () => {
    queueRoomLayoutChange(
      propertyCode,
      { number: "201", type: "Standard", floor: "2", display_order: 0 },
      true,
    );

    expect(
      mergeRoomLayoutCache(propertyCode, [
        { number: "201", type: "Standard", floor: "2", status: "Available", price: 90 },
      ]),
    ).toEqual([]);
  });
});
