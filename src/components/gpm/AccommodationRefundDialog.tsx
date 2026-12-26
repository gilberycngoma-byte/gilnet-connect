import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { can, useSession } from "@/lib/auth";
import { refundCancelledStay } from "@/lib/actions";
import { money, reservationPaid } from "@/lib/payments";
import { PAYMENT_METHODS } from "@/lib/payments";
import type { Reservation } from "@/lib/types";

export function AccommodationRefundDialog({
  reservation,
  onClose,
}: {
  reservation: Reservation | null;
  onClose: () => void;
}) {
  const session = useSession();
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("Cash");
  const [billingParty, setBillingParty] = useState<"Guest" | "Company">("Guest");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setAmount("");
    setMethod("Cash");
    setBillingParty("Guest");
    setReason("");
  }, [reservation?.id]);

  if (!reservation) return null;

  const guestPaid = reservationPaid(reservation);
  const companyPaid = reservation.company_amount_paid ?? 0;
  const available = billingParty === "Company" ? companyPaid : guestPaid;
  const numericAmount = Number(amount);
  const canRefund = can(session?.role, "night_audit");

  return (
    <Dialog open={!!reservation} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-3xl">
        <DialogHeader>
          <DialogTitle>Refund cancelled stay</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Room {reservation.room_number ?? reservation.preferred_room ?? "—"} ·{" "}
          {reservation.guest_name}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="stay-refund-party">Paid by</Label>
            <Select
              value={billingParty}
              onValueChange={(value) => setBillingParty(value === "Company" ? "Company" : "Guest")}
            >
              <SelectTrigger id="stay-refund-party">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Guest">Guest · {money(guestPaid)}</SelectItem>
                {companyPaid > 0 && (
                  <SelectItem value="Company">Company · {money(companyPaid)}</SelectItem>
                )}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="stay-refund-method">Refund method</Label>
            <Select value={method} onValueChange={setMethod}>
              <SelectTrigger id="stay-refund-method">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAYMENT_METHODS.map((item) => (
                  <SelectItem key={item} value={item}>
                    {item}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div>
          <Label htmlFor="stay-refund-amount">Refund amount</Label>
          <Input
            id="stay-refund-amount"
            type="number"
            min="0.01"
            step="0.01"
            max={available}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
          <p className="mt-1 text-xs text-muted-foreground">
            Available to refund: {money(available)}
          </p>
        </div>
        <div>
          <Label htmlFor="stay-refund-reason">Refund reason (required)</Label>
          <Textarea
            id="stay-refund-reason"
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={
              !canRefund ||
              saving ||
              !Number.isFinite(numericAmount) ||
              numericAmount <= 0 ||
              numericAmount > available ||
              reason.trim().length < 5
            }
            onClick={() => {
              setSaving(true);
              try {
                refundCancelledStay(reservation.id, numericAmount, method, billingParty, reason);
                toast.success("Cancelled stay refund recorded.");
                onClose();
              } catch (error) {
                toast.error(error instanceof Error ? error.message : "Could not refund this stay.");
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "Refunding…" : "Record refund"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
