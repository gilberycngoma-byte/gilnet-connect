import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/properties")({
  component: () => <Navigate to="/my-properties/dashboard" replace />,
});
