import type { Department, Notice, Priority } from "@/lib/types";

export const NOTICE_DEPTS: Department[] = [
  "All Staff",
  "Housekeeping",
  "Maintenance",
  "Front Desk",
  "Management",
];

export const PRIORITY_BAR: Record<Priority, string> = {
  Low: "bg-muted-foreground/40",
  Medium: "bg-primary",
  High: "bg-brand-amber",
  Urgent: "bg-destructive",
};

export function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function visibleNoticesFor(list: Notice[], role?: string, receiveCheckInNotices = false) {
  const now = Date.now();
  const alive = list.filter(
    (notice) =>
      (!notice.expiry_date || new Date(notice.expiry_date).getTime() + 86400000 > now) &&
      (!notice.is_check_in_notice || receiveCheckInNotices),
  );
  if (role === "Housekeeping" || role === "Maintenance") {
    return alive.filter(
      (notice) => notice.to_department === role || notice.to_department === "All Staff",
    );
  }
  return alive;
}
