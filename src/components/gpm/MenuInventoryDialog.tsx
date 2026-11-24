import { useState } from "react";
import { PackagePlus, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  addMenuStock,
  createMenuItem,
  deleteMenuItem,
  updateMenuItem,
  type MenuItem,
} from "@/lib/restaurant";
import { money } from "@/lib/payments";

export function MenuInventoryDialog({
  open,
  onOpenChange,
  menu,
  categories,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  menu: MenuItem[];
  categories: string[];
}) {
  const [editing, setEditing] = useState<MenuItem | null>(null);
  const [name, setName] = useState("");
  const [category, setCategory] = useState(categories[0] ?? "Restaurant");
  const [price, setPrice] = useState("");
  const [openingStock, setOpeningStock] = useState("0");
  const [restocking, setRestocking] = useState<string | null>(null);
  const [restockAmount, setRestockAmount] = useState("1");
  const availableCategories = Array.from(
    new Set([...categories, ...menu.map((item) => item.category)]),
  );

  const resetForm = () => {
    setEditing(null);
    setName("");
    setCategory(categories[0] ?? "Restaurant");
    setPrice("");
    setOpeningStock("0");
  };

  const editItem = (item: MenuItem) => {
    setEditing(item);
    setName(item.name);
    setCategory(item.category);
    setPrice(String(item.price));
  };

  const saveItem = () => {
    try {
      const itemData = { name, category, price: Number(price) };
      if (editing) {
        updateMenuItem(editing.id, itemData);
        toast.success("Menu item updated.");
      } else {
        createMenuItem({ ...itemData, stock: Number(openingStock) });
        toast.success("Menu item added.");
      }
      resetForm();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save menu item.");
    }
  };

  const addStock = (id: string) => {
    try {
      addMenuStock(id, Number(restockAmount));
      toast.success("Stock added.");
      setRestocking(null);
      setRestockAmount("1");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not add stock.");
    }
  };

  const validPrice = price !== "" && Number.isFinite(Number(price)) && Number(price) >= 0;
  const validOpeningStock = Number.isInteger(Number(openingStock)) && Number(openingStock) >= 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) resetForm();
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-y-auto rounded-3xl">
        <DialogHeader>
          <DialogTitle>Manage menu and stock</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <h3 className="font-semibold">{editing ? "Edit item" : "Add menu item"}</h3>
          <div>
            <Label htmlFor="inventory-name">Item name</Label>
            <Input
              id="inventory-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="inventory-category">Service</Label>
              <select
                id="inventory-category"
                className="mt-1 w-full rounded-md border bg-card px-3 py-2 text-sm"
                value={category}
                onChange={(event) => setCategory(event.target.value)}
              >
                {availableCategories.map((itemCategory) => (
                  <option key={itemCategory} value={itemCategory}>
                    {itemCategory}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="inventory-price">Price (K)</Label>
              <Input
                id="inventory-price"
                type="number"
                min="0"
                step="0.01"
                value={price}
                onChange={(event) => setPrice(event.target.value)}
              />
            </div>
          </div>
          {!editing && (
            <div>
              <Label htmlFor="inventory-opening-stock">Starting stock</Label>
              <Input
                id="inventory-opening-stock"
                type="number"
                min="0"
                step="1"
                value={openingStock}
                onChange={(event) => setOpeningStock(event.target.value)}
              />
            </div>
          )}
          <Button
            type="button"
            disabled={!name.trim() || !validPrice || (!editing && !validOpeningStock)}
            onClick={saveItem}
          >
            {editing ? (
              "Save item changes"
            ) : (
              <>
                <Plus /> Add item
              </>
            )}
          </Button>
          {editing && (
            <Button type="button" variant="outline" onClick={resetForm}>
              Cancel edit
            </Button>
          )}
        </div>

        <div className="border-t pt-4">
          <h3 className="mb-2 font-semibold">Current items</h3>
          <ul className="space-y-2">
            {menu.map((item) => (
              <li key={item.id} className="rounded-xl border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <b>{item.name}</b> · {item.category} · {money(item.price)} · Stock:{" "}
                    {item.stock ?? "Not tracked"}
                    {item.stock != null && item.stock <= 5 && (
                      <strong className="ml-2 text-destructive">Low stock</strong>
                    )}
                  </span>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => editItem(item)}
                      aria-label={`Edit ${item.name}`}
                    >
                      <Pencil /> Edit
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setRestocking(restocking === item.id ? null : item.id);
                        setRestockAmount("1");
                      }}
                    >
                      <PackagePlus /> Add stock
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={`Delete ${item.name}`}
                      onClick={() => {
                        if (!window.confirm(`Delete ${item.name} from the menu?`)) return;
                        try {
                          deleteMenuItem(item.id);
                          if (editing?.id === item.id) resetForm();
                        } catch (error) {
                          toast.error(
                            error instanceof Error ? error.message : "Could not delete menu item.",
                          );
                        }
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
                {restocking === item.id && (
                  <div className="mt-3 flex items-end gap-2">
                    <div className="max-w-40">
                      <Label htmlFor={`restock-${item.id}`}>Quantity to add</Label>
                      <Input
                        id={`restock-${item.id}`}
                        type="number"
                        min="1"
                        step="1"
                        value={restockAmount}
                        onChange={(event) => setRestockAmount(event.target.value)}
                      />
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      disabled={
                        !Number.isInteger(Number(restockAmount)) || Number(restockAmount) < 1
                      }
                      onClick={() => addStock(item.id)}
                    >
                      Confirm stock
                    </Button>
                  </div>
                )}
              </li>
            ))}
            {!menu.length && <li className="text-sm text-muted-foreground">No menu items yet.</li>}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  );
}
