import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import {
  deleteFrontDeskOperator,
  frontDeskOperatorsQueryKey,
  listFrontDeskOperators,
  saveFrontDeskOperator,
  type FrontDeskOperator,
} from "@/lib/frontdesk-operators";

export function FrontDeskOperatorManagement({ propertyCode }: { propertyCode: string }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<FrontDeskOperator | null>(null);
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const {
    data: operators = [],
    isPending,
    error: loadError,
  } = useQuery({
    queryKey: frontDeskOperatorsQueryKey(propertyCode),
    queryFn: () => listFrontDeskOperators(propertyCode),
    enabled: !!propertyCode,
  });
  const invalidPin = pin.length > 0 && !/^\d{6}$/.test(pin);

  const resetForm = () => {
    setEditing(null);
    setName("");
    setPin("");
  };

  const save = async () => {
    if (!name.trim() || (!editing && !/^\d{6}$/.test(pin)) || invalidPin) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await saveFrontDeskOperator({
        ...(editing ? { id: editing.id } : {}),
        name: name.trim(),
        pin: pin || null,
      });
      resetForm();
      setStatus(editing ? "Front Desk operator updated." : "Front Desk operator added.");
      await queryClient.invalidateQueries({
        queryKey: frontDeskOperatorsQueryKey(propertyCode),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the operator.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (operator: FrontDeskOperator) => {
    if (!window.confirm(`Remove ${operator.operator_name} from Front Desk operators?`)) return;
    setError("");
    setStatus("");
    try {
      await deleteFrontDeskOperator(operator.id);
      if (editing?.id === operator.id) resetForm();
      setStatus(`${operator.operator_name} was removed.`);
      await queryClient.invalidateQueries({
        queryKey: frontDeskOperatorsQueryKey(propertyCode),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove the operator.");
    }
  };

  return (
    <Accordion type="single" collapsible>
      <AccordionItem
        value="shared-frontdesk-operators"
        className="rounded-2xl border border-brand-border bg-card px-4"
      >
        <AccordionTrigger className="text-left">
          <span>
            <span className="block font-bold">
              Shared Front Desk operators · {operators.length}/4
            </span>
            <span className="mt-1 block text-xs font-normal text-muted-foreground">
              Individual secure PINs and on-duty operator management
            </span>
          </span>
        </AccordionTrigger>
        <AccordionContent>
          <section className="space-y-4 pb-4">
            {loadError && (
              <p role="alert" className="text-sm text-destructive">
                Could not load Front Desk operators:{" "}
                {loadError instanceof Error ? loadError.message : "Unknown error"}
              </p>
            )}
            <ul className="divide-y">
              {operators.map((operator) => (
                <li key={operator.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold">{operator.operator_name}</p>
                    <p className="text-xs text-muted-foreground">
                      {operator.is_on_duty ? "On duty" : "Not on duty"}
                      {operator.last_shift_started_at
                        ? ` · Last shift ${new Date(operator.last_shift_started_at).toLocaleString()}`
                        : ""}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setEditing(operator);
                      setName(operator.operator_name);
                      setPin("");
                      setError("");
                      setStatus("");
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => void remove(operator)}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
            {!isPending && operators.length === 0 && !loadError && (
              <p className="text-sm text-muted-foreground">No operator profiles have been added.</p>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="operator-name">Operator name</Label>
                <Input
                  id="operator-name"
                  className="mt-1"
                  maxLength={80}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Full name"
                />
              </div>
              <div>
                <Label htmlFor="operator-pin">
                  {editing ? "New PIN (leave blank to keep current)" : "Six-digit PIN"}
                </Label>
                <Input
                  id="operator-pin"
                  className="mt-1"
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={pin}
                  onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="••••••"
                />
              </div>
            </div>
            {invalidPin && (
              <p role="alert" className="text-sm text-destructive">
                PINs must contain exactly six digits.
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            {status && (
              <p role="status" className="text-sm text-primary">
                {status}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                disabled={
                  busy ||
                  !name.trim() ||
                  invalidPin ||
                  (!editing && (!/^\d{6}$/.test(pin) || operators.length >= 4))
                }
                onClick={() => void save()}
              >
                {busy ? "Saving…" : editing ? "Save operator" : "Add operator"}
              </Button>
              {editing && (
                <Button type="button" variant="outline" onClick={resetForm}>
                  Cancel edit
                </Button>
              )}
              {!editing && operators.length >= 4 && (
                <p className="self-center text-xs text-muted-foreground">
                  The four-operator limit has been reached.
                </p>
              )}
            </div>
          </section>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}
