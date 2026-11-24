import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { keys, read, useStored, write } from "./db";
import { getCurrentUser } from "./auth";
import { ROLES, type ActivityLog, type Role } from "./types";

type ActivityConnection = "connecting" | "live" | "offline";
type PendingActivity = { activity: ActivityLog; staffId: string };
type ActivityRow = {
  action: string;
  amount: number | null;
  created_at: string;
  id: string;
  property_code: string;
  role: string;
  room_number: string | null;
  user_id: string | null;
  user_name: string;
};

const outboxKey = (code: string) => `gilnet_pms_activity_outbox_${code}`;

function toActivityLog(row: ActivityRow): ActivityLog | null {
  if (!ROLES.includes(row.role as Role) || !Number.isFinite(Date.parse(row.created_at))) {
    console.warn("GILNET received an invalid property activity record", row.id);
    return null;
  }
  return {
    id: row.id,
    property_code: row.property_code,
    user_name: row.user_name,
    role: row.role as Role,
    action: row.action,
    room_number: row.room_number,
    amount: row.amount,
    timestamp: row.created_at,
  };
}

function mergeActivityLogs(code: string, incoming: ActivityLog[]) {
  const merged = new Map(
    read<ActivityLog[]>(keys.activityLogs(code), []).map((activity) => [activity.id, activity]),
  );
  for (const activity of incoming) merged.set(activity.id, activity);
  const latest = [...merged.values()]
    .sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp))
    .slice(0, 200);
  write(keys.activityLogs(code), latest, false);
}

export function savePropertyActivity(activity: ActivityLog, staffId: string) {
  mergeActivityLogs(activity.property_code, [activity]);
  const queue = read<PendingActivity[]>(outboxKey(activity.property_code), []);
  if (!queue.some((entry) => entry.activity.id === activity.id)) {
    write(outboxKey(activity.property_code), [...queue, { activity, staffId }], false);
  }
  void flushPendingPropertyActivities(activity.property_code);
}

export async function flushPendingPropertyActivities(code: string) {
  const session = getCurrentUser();
  if (
    !session ||
    session.property_code !== code ||
    (typeof navigator !== "undefined" && !navigator.onLine)
  ) {
    return;
  }

  const staffId = session.staff_id ?? session.token;
  const queue = read<PendingActivity[]>(outboxKey(code), []);
  for (const pending of queue) {
    if (pending.staffId !== staffId) continue;
    const activity = pending.activity;
    const { error } = await supabase.rpc("gpm_record_activity", {
      p_id: activity.id,
      p_action: activity.action,
      p_room_number: activity.room_number ?? null,
      p_amount: activity.amount ?? null,
    });
    if (error) {
      console.error("Could not sync property activity.", error);
      return;
    }
    const remaining = read<PendingActivity[]>(outboxKey(code), []).filter(
      (entry) => entry.activity.id !== activity.id,
    );
    write(outboxKey(code), remaining, false);
  }
}

export function usePropertyActivity(code: string) {
  const activities = useStored<ActivityLog[]>(keys.activityLogs(code), []);
  const [connection, setConnection] = useState<ActivityConnection>("connecting");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!code) {
      setConnection("offline");
      setError("Sign in to view this property's activity.");
      return;
    }

    let active = true;
    setConnection("connecting");
    setError("");

    const load = async () => {
      const { data, error: loadError } = await supabase
        .from("activity_logs")
        .select("*")
        .eq("property_code", code)
        .order("created_at", { ascending: false })
        .limit(200);
      if (!active) return;
      if (loadError) {
        console.error("Could not load property activity.", loadError);
        setConnection("offline");
        setError("Cloud activity is unavailable. Showing activity saved on this device.");
        return;
      }
      mergeActivityLogs(
        code,
        data.map((row) => toActivityLog(row)).filter((row): row is ActivityLog => row !== null),
      );
      setConnection("live");
      void flushPendingPropertyActivities(code);
    };

    const channel = supabase
      .channel(`property-activity-${code}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "activity_logs",
          filter: `property_code=eq.${code}`,
        },
        (event) => {
          const activity = toActivityLog(event.new as ActivityRow);
          if (activity?.property_code === code) mergeActivityLogs(code, [activity]);
        },
      )
      .subscribe((state) => {
        if (!active) return;
        if (state === "SUBSCRIBED") {
          setConnection("live");
          setError("");
        } else if (state === "CHANNEL_ERROR" || state === "TIMED_OUT" || state === "CLOSED") {
          setConnection("offline");
          setError("Live activity updates disconnected. Reconnect to see new activity.");
        }
      });

    void load();
    const retryPending = () => void flushPendingPropertyActivities(code);
    window.addEventListener("online", retryPending);
    return () => {
      active = false;
      window.removeEventListener("online", retryPending);
      void supabase.removeChannel(channel);
    };
  }, [code]);

  return { activities, connection, error };
}
