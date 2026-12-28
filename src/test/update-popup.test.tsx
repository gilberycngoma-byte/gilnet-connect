import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { updateState } = vi.hoisted(() => ({
  updateState: {
    session: null as { property_code: string } | null,
    update: {
      version: "2.6.6",
      message: "A new app update is ready.",
      force_update: false,
      target: "android-bundle" as const,
      bundle_url: "https://gilnet-gpm-connect.vercel.app/ota/android.zip",
      bundle_version: "2.6.6-build-id",
      bundle_checksum: "a".repeat(64),
    },
    dismissUpdate: vi.fn(),
  },
}));

vi.mock("@/hooks/useAppUpdate", () => ({
  useAppUpdate: () => ({
    update: updateState.update,
    showUpdate: true,
    dismissUpdate: updateState.dismissUpdate,
  }),
}));

vi.mock("@/lib/auth", () => ({
  useSession: () => updateState.session,
}));

import { UpdatePopup } from "@/components/gpm/UpdatePopup";

describe("Android bundle update prompt", () => {
  beforeEach(() => {
    updateState.session = null;
  });

  it("does not block the pre-login agreement screen", () => {
    render(<UpdatePopup />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows the update after a property session is available", () => {
    updateState.session = { property_code: "GILNET" };
    render(<UpdatePopup />);

    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
