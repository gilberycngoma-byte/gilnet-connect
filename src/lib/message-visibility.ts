import type { Message, Notice } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
export type NoticeMessageMetadata = Pick<Notice, "id" | "type" | "is_pinned" | "created_at">;

export function isNotificationMessageVisible(
  value: unknown,
  notices: readonly NoticeMessageMetadata[] = [],
  now = Date.now(),
) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  if (message["is_pinned"] === true) return true;
  const noticeId = typeof message["notice_id"] === "string" ? message["notice_id"] : null;
  const notice = noticeId ? notices.find((candidate) => candidate.id === noticeId) : undefined;
  if (notice?.is_pinned || notice?.type === "Event") return true;
  if (message["message_type"] !== "notice_alert" && !noticeId) return true;
  const createdAtValue = notice?.created_at ?? message["created_at"];
  const createdAt = typeof createdAtValue === "string" ? Date.parse(createdAtValue) : NaN;
  return !Number.isFinite(createdAt) || createdAt + DAY_MS > now;
}

export function visibleMessagesFor(
  messages: readonly Message[],
  notices: readonly NoticeMessageMetadata[],
  now = Date.now(),
) {
  return messages.filter((message) => isNotificationMessageVisible(message, notices, now));
}
