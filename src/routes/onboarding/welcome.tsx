import { createFileRoute } from "@tanstack/react-router";
import { WelcomeOnboarding } from "@/components/gpm/RoleScreens";

export const Route = createFileRoute("/onboarding/welcome")({
  component: WelcomeOnboarding,
});
