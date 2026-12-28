import { describe, expect, it } from "vitest";
import {
  archiveMonthDays,
  archiveWeekDays,
  archiveWeekStart,
  archiveWeeksForYear,
} from "@/lib/records-archive";

describe("records archive folders", () => {
  it("creates Monday-to-Sunday weekly folders across year boundaries", () => {
    expect(archiveWeekStart("2027-01-01")).toBe("2026-12-28");
    expect(archiveWeekDays("2026-12-28")).toEqual([
      "2026-12-28",
      "2026-12-29",
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
      "2027-01-03",
    ]);
    expect(archiveWeeksForYear(2027)[0]).toEqual({
      start: "2026-12-28",
      end: "2027-01-03",
    });
  });

  it("creates every valid calendar day, including leap day", () => {
    expect(archiveMonthDays("2024-02")).toHaveLength(29);
    expect(archiveMonthDays("2026-02")).toHaveLength(28);
    expect(archiveMonthDays("2026-13")).toEqual([]);
  });

  it("rejects malformed or non-Monday week folders", () => {
    expect(() => archiveWeekStart("2026-02-30")).toThrow("valid archive date");
    expect(() => archiveWeekDays("2026-12-29")).toThrow("valid Monday");
  });
});
