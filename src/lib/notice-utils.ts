import { deptForRole, type Department, type Notice, type Priority } from "@/lib/types";

const DAY_MS = 24 * 60 * 60 * 1000;

export const NOTICE_DEPTS: Department[] = [
  "All Staff",
  "Housekeeping",
  "Maintenance",
  "Front Desk",
  "Restaurant",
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

export function isNoticeVisible(notice: Notice, now = Date.now()) {
  if (notice.is_pinned || notice.type === "Event") return true;
  const createdAt = Date.parse(notice.created_at);
  if (!Number.isFinite(createdAt)) return true;
  let expiresAt = createdAt + DAY_MS;
  if (notice.expiry_date) {
    const explicitExpiry = Date.parse(notice.expiry_date) + DAY_MS;
    if (Number.isFinite(explicitExpiry)) expiresAt = Math.min(expiresAt, explicitExpiry);
  }
  return expiresAt > now;
}

export function visibleNoticesFor(
  list: Notice[],
  role?: string,
  receiveCheckInNotices = false,
  now = Date.now(),
) {
  const alive = list.filter(
    (notice) =>
      isNoticeVisible(notice, now) && (!notice.is_check_in_notice || receiveCheckInNotices),
  );
  if (!role) return [];

  const department = deptForRole(role);
  return alive.filter(
    (notice) => notice.to_department === department || notice.to_department === "All Staff",
  );
}
