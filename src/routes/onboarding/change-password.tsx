import { createFileRoute } from "@tanstack/react-router";
import { ChangePasswordOnboarding } from "@/components/gpm/RoleScreens";

export const Route = createFileRoute("/onboarding/change-password")({
  component: ChangePasswordOnboarding,
});
