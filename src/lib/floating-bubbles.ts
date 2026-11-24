import type { AppPreferences } from "@/lib/app-preferences";

export const FLOATING_BUBBLE_KEYS = [
  "roomBubble",
  "restaurantBubble",
  "attendanceBubble",
  "bookingBubble",
] as const;

export type FloatingBubbleKey = (typeof FLOATING_BUBBLE_KEYS)[number];
export type FloatingBubbleOptions = Pick<AppPreferences, FloatingBubbleKey>;

export const FLOATING_BUBBLES: {
  key: FloatingBubbleKey;
  label: string;
  route: "/dashboard" | "/restaurant" | "/attendance" | "/reservations";
  shortLabel: string;
}[] = [
  { key: "roomBubble", label: "Rooms", route: "/dashboard", shortLabel: "Rm" },
  { key: "restaurantBubble", label: "Restaurant", route: "/restaurant", shortLabel: "Rs" },
  { key: "attendanceBubble", label: "Staff Attendance", route: "/attendance", shortLabel: "At" },
  { key: "bookingBubble", label: "Bookings", route: "/reservations", shortLabel: "Bk" },
];

export function getFloatingBubbleOptions(
  preferences: Partial<AppPreferences>,
): FloatingBubbleOptions {
  return {
    roomBubble: preferences.roomBubble ?? true,
    restaurantBubble: preferences.restaurantBubble ?? true,
    attendanceBubble: preferences.attendanceBubble ?? true,
    bookingBubble: preferences.bookingBubble ?? true,
  };
}
