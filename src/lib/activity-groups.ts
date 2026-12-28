import { archiveWeekDays, archiveWeekStart } from "@/lib/records-archive";
import { propertyLocalDate } from "@/lib/stockCheck";
import type { ActivityLog } from "@/lib/types";

export type ActivityDayGroup = {
  date: string;
  activities: ActivityLog[];
};

export type ActivityWeekGroup = {
  start: string;
  end: string;
  days: ActivityDayGroup[];
};

export function groupActivityByWeek(activities: ActivityLog[]): ActivityWeekGroup[] {
  const weeks = new Map<string, Map<string, ActivityLog[]>>();

  for (const activity of activities) {
    const date = propertyLocalDate(new Date(activity.timestamp));
    const weekStart = archiveWeekStart(date);
    const days = weeks.get(weekStart) ?? new Map<string, ActivityLog[]>();
    days.set(date, [...(days.get(date) ?? []), activity]);
    weeks.set(weekStart, days);
  }

  return Array.from(weeks, ([start, days]) => ({
    start,
    end: archiveWeekDays(start)[6],
    days: Array.from(days, ([date, dayActivities]) => ({
      date,
      activities: dayActivities,
    })).sort((left, right) => right.date.localeCompare(left.date)),
  })).sort((left, right) => right.start.localeCompare(left.start));
}
