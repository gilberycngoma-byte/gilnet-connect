import type { Notice } from "./types";
import { visibleNoticesFor } from "./notice-utils";

export function countUnreadNotices(
  list: Notice[],
  role: string | undefined,
  receiveCheckInNotices: boolean,
  userEmail: string,
  now = Date.now(),
) {
  const visible = visibleNoticesFor(list, role, receiveCheckInNotices, now);
  return visible.filter((notice) => !notice.is_completed && !notice.seen_by?.includes(userEmail))
    .length;
}
