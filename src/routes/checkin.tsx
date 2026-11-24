import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/checkin")({
  component: () => <Navigate to="/frontdesk" search={{}} replace />,
});
