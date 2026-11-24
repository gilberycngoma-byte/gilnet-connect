import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { read, remove, useStored, write } from "@/lib/db";
import { migrateLocalData } from "@/lib/migrate";
import { keys } from "@/lib/db";
import type { GuestProfile, Reservation, Room } from "@/lib/types";
import type { MenuItem } from "@/lib/restaurant";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("offline store fallback", () => {
  it("does not seed a new property with sample operational data", () => {
    migrateLocalData("LUS001");

    const rooms = read<Room[]>(keys.rooms("LUS001"), []);
    const reservations = read<Reservation[]>(keys.reservations("LUS001"), []);
    const guests = read<GuestProfile[]>(keys.guestProfiles("LUS001"), []);
    const menu = read<MenuItem[]>(keys.menu("LUS001"), []);

    expect(rooms).toEqual([]);
    expect(reservations).toEqual([]);
    expect(guests).toEqual([]);
    expect(menu).toEqual([]);
  });

  it("removes known sample records without removing actual property records", () => {
    write(keys.rooms("COP001"), [
      { number: "4", type: "Standard", status: "Occupied", reservationId: "gilbert-demo-stay" },
      { number: "5", type: "Deluxe", status: "Available" },
    ]);
    write(keys.reservations("COP001"), [
      { id: "demo-reservation-1", guest_name: "Sample Guest" },
      { id: "real-reservation", guest_name: "Actual Guest" },
    ]);

    migrateLocalData("COP001");

    expect(read<Room[]>(keys.rooms("COP001"), []).map((room) => room.number)).toEqual(["5"]);
    expect(read<Reservation[]>(keys.reservations("COP001"), []).map((row) => row.id)).toEqual([
      "real-reservation",
    ]);
  });
  it("keeps local writes readable when browser storage is full", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("Storage quota exceeded", "QuotaExceededError");
    });

    write("gilnet_offline_test_quota", [{ id: "local-1" }], false);

    expect(read("gilnet_offline_test_quota", [])).toEqual([{ id: "local-1" }]);
    expect(warn).toHaveBeenCalledWith("GILNET localStorage write failed", expect.any(DOMException));
  });

  it("does not resurrect a removed value when local removal fails", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    write("gilnet_offline_test_remove", ["kept"], false);
    vi.spyOn(localStorage, "removeItem").mockImplementation(() => {
      throw new Error("Storage is unavailable");
    });

    remove("gilnet_offline_test_remove");

    expect(read("gilnet_offline_test_remove", [])).toEqual([]);
  });

  it("uses the list fallback when stored data is not an array", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    localStorage.setItem("gilnet_offline_test_shape", JSON.stringify({ unexpected: true }));

    expect(read("gilnet_offline_test_shape", [])).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "GILNET stored list data is invalid",
      "gilnet_offline_test_shape",
    );
  });

  it("keeps stored list hooks from exposing non-array data", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const key = "gilnet_offline_test_hook_shape";
    localStorage.setItem(key, JSON.stringify({ unexpected: true }));
    const fallback: unknown[] = [];

    const { result } = renderHook(() => useStored<unknown[]>(key, fallback));

    expect(result.current).toBe(fallback);
    expect(warn).toHaveBeenCalledWith("GILNET stored list data is invalid", key);
  });
});
