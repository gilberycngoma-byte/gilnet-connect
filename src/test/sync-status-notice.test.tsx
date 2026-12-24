import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SyncStatusNotice } from "@/components/gpm/SyncStatusNotice";
import { keys, write } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  synchronizeNow: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/lib/supabaseSync", () => ({
  synchronizeNow: mocks.synchronizeNow,
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));

describe("sync status notice", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.synchronizeNow.mockReset();
    mocks.toast.error.mockReset();
    mocks.toast.success.mockReset();
    mocks.toast.warning.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("collapses the sign-in-required notice after five seconds", () => {
    write("gilnet_sync_status", "Sign in again to sync changes.", false);
    const onSignIn = vi.fn();
    render(<SyncStatusNotice code="P1" onSignIn={onSignIn} />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Cloud sync is paused until you sign in again.",
    );
    act(() => vi.advanceTimersByTime(4999));
    expect(screen.getByRole("alert")).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(1));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Sync paused");
    expect(screen.getByRole("button", { name: "Sync now" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    expect(onSignIn).toHaveBeenCalledOnce();
  });

  it("does not display routine background sync progress", () => {
    const onSignIn = vi.fn();
    for (const status of ["Connecting…", "Pending sync", "Cloud synced"]) {
      write("gilnet_sync_status", status, false);
      const { unmount } = render(<SyncStatusNotice code="P1" onSignIn={onSignIn} />);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Sign in again" })).not.toBeInTheDocument();
      expect(screen.queryByText(status)).not.toBeInTheDocument();
      unmount();
    }
  });

  it("pushes pending entries silently without changing the button label", async () => {
    const onSignIn = vi.fn();
    write(keys.outbox("P1"), { "rooms:01": { kind: "rooms" } }, false);
    let finishSync = () => {};
    mocks.synchronizeNow.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishSync = () => {
            write(keys.outbox("P1"), {}, false);
            write("gilnet_sync_status", "Cloud synced", false);
            resolve("Cloud synced");
          };
        }),
    );

    render(<SyncStatusNotice code="P1" onSignIn={onSignIn} />);
    const button = screen.getByRole("button", { name: "Push changes (1)" });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(button).not.toHaveTextContent("Pushing");

    await act(async () => {
      finishSync();
      await Promise.resolve();
    });

    expect(mocks.synchronizeNow).toHaveBeenCalledOnce();
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("keeps a fully offline push silent while changes remain saved locally", async () => {
    const onSignIn = vi.fn();
    write(keys.outbox("P1"), { "rooms:01": { kind: "rooms" } }, false);
    mocks.synchronizeNow.mockResolvedValue("Offline · changes saved on this device");

    render(<SyncStatusNotice code="P1" onSignIn={onSignIn} />);
    fireEvent.click(screen.getByRole("button", { name: "Push changes (1)" }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.toast.error).not.toHaveBeenCalled();
    expect(mocks.toast.warning).not.toHaveBeenCalled();
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("silently pushes eligible changes and warns about restricted Night Audit entries", async () => {
    const onSignIn = vi.fn();
    const auditChange = { kind: "night_audit_reports" };
    write(
      keys.outbox("P1"),
      { "rooms:01": { kind: "rooms" }, "night_audit_reports:audit-1": auditChange },
      false,
    );
    mocks.synchronizeNow.mockImplementation(async () => {
      write(keys.outbox("P1"), { "night_audit_reports:audit-1": auditChange }, false);
      write(
        "gilnet_sync_status",
        "Pending sync · Night Audit requires management or assignment",
        false,
      );
      return "Pending sync · Night Audit requires management or assignment";
    });

    render(<SyncStatusNotice code="P1" onSignIn={onSignIn} />);
    fireEvent.click(screen.getByRole("button", { name: "Push changes (2)" }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.toast.warning).toHaveBeenCalledWith(
      "1 change remains queued; Night Audit requires management or an assignment.",
    );
    expect(
      screen.getByText("1 change waiting · Night Audit needs management or assignment"),
    ).toBeInTheDocument();
  });

  it("warns when a Night Audit report needs correction", async () => {
    const onSignIn = vi.fn();
    const auditChange = { kind: "night_audit_reports" };
    const validationStatus =
      "Pending sync · Night Audit needs attention: A night audit must be closed for a valid business date.";
    write(
      keys.outbox("P1"),
      { "rooms:01": { kind: "rooms" }, "night_audit_reports:audit-1": auditChange },
      false,
    );
    mocks.synchronizeNow.mockImplementation(async () => {
      write(keys.outbox("P1"), { "night_audit_reports:audit-1": auditChange }, false);
      write("gilnet_sync_status", validationStatus, false);
      return validationStatus;
    });

    render(<SyncStatusNotice code="P1" onSignIn={onSignIn} />);
    fireEvent.click(screen.getByRole("button", { name: "Push changes (2)" }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.toast.warning).toHaveBeenCalledWith(
      "1 change remains queued. Night Audit needs attention: A night audit must be closed for a valid business date.",
    );
    expect(screen.getByText("1 change waiting · Night Audit needs attention")).toBeInTheDocument();
  });

  it("warns when changes require another role", async () => {
    const onSignIn = vi.fn();
    write(
      keys.outbox("P1"),
      { "rooms:01": { kind: "rooms" }, "guest_profiles:guest-1": { kind: "guest_profiles" } },
      false,
    );
    mocks.synchronizeNow.mockImplementation(async () => {
      write(keys.outbox("P1"), { "guest_profiles:guest-1": { kind: "guest_profiles" } }, false);
      write("gilnet_sync_status", "Pending sync · some changes require role access", false);
      return "Pending sync · some changes require role access";
    });

    render(<SyncStatusNotice code="P1" onSignIn={onSignIn} />);
    fireEvent.click(screen.getByRole("button", { name: "Push changes (2)" }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.toast.warning).toHaveBeenCalledWith(
      "1 restricted change remains queued for an authorized role.",
    );
    expect(screen.getByText("1 change waiting · some need role access")).toBeInTheDocument();
  });

  it("shows the reason a queued record could not sync", () => {
    const syncError = "Pending sync · rooms: Invalid room status.";
    write(keys.outbox("P1"), { "rooms:01": { kind: "rooms" } }, false);
    write("gilnet_sync_status", syncError, false);

    render(<SyncStatusNotice code="P1" onSignIn={vi.fn()} />);

    expect(screen.getByText(syncError)).toBeInTheDocument();
  });
});
