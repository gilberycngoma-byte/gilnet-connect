export type RoomBlock<T> = {
  label: string;
  rooms: T[];
};

const BLOCKS = [
  { label: "Block 1", first: 1, last: 6 },
  { label: "Block 2", first: 7, last: 9 },
  { label: "Block 3", first: 10, last: 15 },
] as const;

export function groupRoomsByBlock<T extends { number: string }>(rooms: T[]): RoomBlock<T>[] {
  const groups: RoomBlock<T>[] = BLOCKS.map(({ label }) => ({ label, rooms: [] }));
  const additionalRooms: T[] = [];

  for (const room of rooms) {
    const number = Number(room.number);
    const blockIndex = BLOCKS.findIndex(
      (block) => Number.isInteger(number) && number >= block.first && number <= block.last,
    );
    if (blockIndex === -1) additionalRooms.push(room);
    else groups[blockIndex]?.rooms.push(room);
  }

  const visibleGroups = groups.filter((group) => group.rooms.length > 0);
  if (additionalRooms.length) {
    visibleGroups.push({ label: "Additional Rooms", rooms: additionalRooms });
  }
  return visibleGroups;
}
