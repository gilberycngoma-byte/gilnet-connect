import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/properties")({
  component: () => <Navigate to="/settings" replace />,
});
