import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { correctSaleAmount, orderTotal, type Sale } from "@/lib/restaurant";
import { money } from "@/lib/payments";

export function SaleAmountCorrectionDialog({
  sale,
  onClose,
}: {
  sale: Sale | null;
  onClose: () => void;
}) {
  const [prices, setPrices] = useState<string[]>([]);
  const [reason, setReason] = useState("");

  useEffect(() => {
    setPrices(sale?.items.map((item) => String(item.price)) ?? []);
    setReason("");
  }, [sale]);

  const hasValidPrices =
    !!sale &&
    prices.length === sale.items.length &&
    prices.every((price) => price.trim() && Number.isFinite(Number(price)) && Number(price) >= 0);
  const hasChangedPrice =
    !!sale && prices.some((price, index) => Number(price) !== sale.items[index]?.price);
  const correctedTotal =
    sale && hasValidPrices
      ? sale.method === "Complimentary"
        ? 0
        : orderTotal(sale.items.map((item, index) => ({ ...item, price: Number(prices[index]) })))
      : null;
  const canSave =
    hasValidPrices && hasChangedPrice && reason.trim().length >= 3 && reason.trim().length <= 500;

  return (
    <Dialog
      open={!!sale}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto rounded-3xl">
        <DialogHeader>
          <DialogTitle>Correct sale amount</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Update only item prices. Quantities, payment method and receipt stay unchanged.
        </p>
        {sale?.items.map((item, index) => (
          <div key={`${item.name}-${index}`} className="space-y-2 rounded-xl border p-3">
            <Label htmlFor={`correct-sale-price-${index}`}>
              {item.name} · Qty {item.quantity}
            </Label>
            <Input
              id={`correct-sale-price-${index}`}
              aria-label={`Correct price for ${item.name}`}
              type="number"
              min="0"
              step="0.01"
              value={prices[index] ?? ""}
              onChange={(event) =>
                setPrices((current) =>
                  current.map((price, itemIndex) =>
                    itemIndex === index ? event.target.value : price,
                  ),
                )
              }
            />
            <p className="text-xs text-muted-foreground">
              Line total: {money(item.quantity * (Number(prices[index]) || 0))}
            </p>
          </div>
        ))}
        <div className="flex justify-between rounded-lg bg-muted/50 p-3 text-sm">
          <span>Current total</span>
          <b>{money(sale?.total ?? 0)}</b>
        </div>
        <div className="flex justify-between rounded-lg bg-muted/50 p-3 text-sm">
          <span>Corrected total</span>
          <b>{correctedTotal === null ? "—" : money(correctedTotal)}</b>
        </div>
        <div>
          <Label htmlFor="sale-amount-correction-reason">Reason for correction</Label>
          <Textarea
            id="sale-amount-correction-reason"
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <Button
          disabled={!canSave}
          onClick={() => {
            if (!sale) return;
            try {
              correctSaleAmount(sale.id, prices.map(Number), reason);
              toast.success("Sale amount corrected.");
              onClose();
            } catch (error) {
              toast.error(
                error instanceof Error ? error.message : "Could not correct the sale amount.",
              );
            }
          }}
        >
          Save correction
        </Button>
      </DialogContent>
    </Dialog>
  );
}
