import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/checkout")({
  component: () => <Navigate to="/frontdesk" search={{}} replace />,
});
