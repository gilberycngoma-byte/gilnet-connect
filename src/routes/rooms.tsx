import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/rooms")({
  component: () => <Navigate to="/dashboard" replace />,
});
