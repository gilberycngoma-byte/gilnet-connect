import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { UserRound, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getCurrentUser, useSession } from "@/lib/auth";
import { frontDeskOperatorsQueryKey, listFrontDeskOperators } from "@/lib/frontdesk-operators";
import { startFrontDeskOperatorShift } from "@/lib/attendance.functions";
import { getErrorMessage } from "@/lib/error-message";
import { keys, write } from "@/lib/db";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";

export function FrontDeskOperatorSwitcher() {
  const session = useSession();
  const propertyCode = session?.property_code ?? "";
  const isFrontDesk = session?.role === "Front Desk";
  const queryClient = useQueryClient();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const operatorsQuery = useQuery({
    queryKey: frontDeskOperatorsQueryKey(propertyCode),
    queryFn: () => listFrontDeskOperators(propertyCode),
    enabled: !!propertyCode,
  });
  const operators = useMemo(() => operatorsQuery.data ?? [], [operatorsQuery.data]);
  const onDuty = operators.find((operator) => operator.is_on_duty);
  const operatorAuthenticated = !!onDuty && session?.frontdesk_operator_id === onDuty.id;
  const operatorRequired = isFrontDesk && operators.length > 0 && !operatorAuthenticated;

  useEffect(() => {
    if (!propertyCode) return;
    const channel = supabase
      .channel(`frontdesk-operators-${propertyCode}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "frontdesk_operator_profiles",
          filter: `property_code=eq.${propertyCode}`,
        },
        () =>
          void queryClient.invalidateQueries({
            queryKey: frontDeskOperatorsQueryKey(propertyCode),
          }),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [propertyCode, queryClient]);

  useEffect(() => {
    if (!isFrontDesk || !session) return;
    const current = getCurrentUser();
    if (!current || current.token !== session.token) return;
    if (!onDuty || current.frontdesk_operator_id !== onDuty.id) {
      if (!current.frontdesk_operator_id) return;
      const accountName =
        current.shared_account_name ?? current.frontdesk_operator_name ?? current.user_name;
      const {
        frontdesk_operator_id: _operatorId,
        frontdesk_operator_name: _operatorName,
        ...withoutOperator
      } = current;
      write(keys.session, { ...withoutOperator, user_name: accountName }, false);
      return;
    }
    if (
      current.frontdesk_operator_name !== onDuty.operator_name ||
      current.user_name !== onDuty.operator_name
    ) {
      write(
        keys.session,
        {
          ...current,
          frontdesk_operator_name: onDuty.operator_name,
          user_name: onDuty.operator_name,
        },
        false,
      );
    }
  }, [isFrontDesk, onDuty, session]);

  useEffect(() => {
    if (operatorRequired) setDialogOpen(true);
  }, [operatorRequired]);

  useEffect(() => {
    if (!dialogOpen) return;
    setSelectedId(onDuty?.id ?? operators[0]?.id ?? "");
    setPin("");
    setError("");
  }, [dialogOpen, onDuty?.id, operators]);

  if (!onDuty && (!isFrontDesk || operators.length === 0) && !operatorsQuery.error) return null;

  const submit = async () => {
    const operator = operators.find((item) => item.id === selectedId);
    if (!operator) {
      setError("Choose a Front Desk operator.");
      return;
    }
    if (!/^\d{6}$/.test(pin)) {
      setError("Enter the operator's six-digit PIN.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const attendance = await startFrontDeskOperatorShift(operator.id, pin);
      const current = getCurrentUser();
      if (!current || current.role !== "Front Desk")
        throw new Error("Sign in again before selecting the Front Desk operator.");
      const lastShiftStartedAt = new Date().toISOString();
      queryClient.setQueryData(
        frontDeskOperatorsQueryKey(propertyCode),
        operators.map((item) => ({
          ...item,
          is_on_duty: item.id === operator.id,
          ...(item.id === operator.id ? { last_shift_started_at: lastShiftStartedAt } : {}),
        })),
      );
      write(
        keys.session,
        {
          ...current,
          shared_account_name:
            current.shared_account_name ?? current.frontdesk_operator_name ?? current.user_name,
          frontdesk_operator_id: operator.id,
          frontdesk_operator_name: operator.operator_name,
          user_name: operator.operator_name,
        },
        false,
      );
      await queryClient.invalidateQueries({
        queryKey: frontDeskOperatorsQueryKey(propertyCode),
      });
      await queryClient.invalidateQueries({ queryKey: ["staff-attendance"] });
      await queryClient.invalidateQueries({ queryKey: ["frontdesk-operator-attendance"] });
      setDialogOpen(false);
      setPin("");
      toast.success(
        `${operator.operator_name} is on Front Desk duty and checked in for the ${attendance.shift_pattern} shift.`,
      );
    } catch (cause) {
      setError(getErrorMessage(cause, "Could not select the operator."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section
        className={`mb-4 flex flex-wrap items-center gap-3 rounded-xl border p-3 ${
          onDuty
            ? "border-brand-border bg-card"
            : "border-amber-500/50 bg-amber-50 text-amber-950 dark:bg-amber-950 dark:text-amber-50"
        }`}
      >
        <UserRound className="h-4 w-4 shrink-0" />
        <p className="min-w-0 flex-1 text-sm">
          {operatorsQuery.error
            ? "Front Desk operator status could not be loaded."
            : onDuty
              ? `Front Desk on duty: ${onDuty.operator_name}`
              : isFrontDesk && operators.length
                ? "No Front Desk operator is on duty. Select your name and enter your PIN."
                : isFrontDesk
                  ? "No Front Desk operator profiles are set up. Ask a Manager or Admin to add them."
                  : ""}
        </p>
        {isFrontDesk && operators.length > 0 && (
          <Button
            type="button"
            size="sm"
            variant={onDuty ? "outline" : "default"}
            className="rounded-full"
            onClick={() => setDialogOpen(true)}
          >
            <KeyRound className="h-3.5 w-3.5" />
            {onDuty ? "Change operator" : "Select operator"}
          </Button>
        )}
      </section>

      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (operatorRequired && !open) return;
          setDialogOpen(open);
          if (!open) setError("");
        }}
      >
        <DialogContent className="rounded-3xl">
          <DialogHeader>
            <DialogTitle>Start Front Desk shift</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Verifying your PIN will set you on duty and automatically check you in for your
              scheduled shift.
            </p>
            <div>
              <Label htmlFor="frontdesk-operator">Your name</Label>
              <Select value={selectedId} onValueChange={setSelectedId}>
                <SelectTrigger id="frontdesk-operator" className="mt-1">
                  <SelectValue placeholder="Choose your name" />
                </SelectTrigger>
                <SelectContent>
                  {operators.map((operator) => (
                    <SelectItem key={operator.id} value={operator.id}>
                      {operator.operator_name}
                      {operator.is_on_duty ? " · currently on duty" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="frontdesk-operator-pin">Six-digit PIN</Label>
              <Input
                id="frontdesk-operator-pin"
                className="mt-1"
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                maxLength={6}
                value={pin}
                onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 6))}
              />
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button className="w-full rounded-full" disabled={busy} onClick={() => void submit()}>
              {busy ? "Verifying…" : "Sign in for shift"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
