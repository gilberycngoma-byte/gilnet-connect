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
  const [isIngredient, setIsIngredient] = useState(false);
  const [isMinibar, setIsMinibar] = useState(false);
  const [recipe, setRecipe] = useState<Array<{ ingredient_id: string; quantity: string }>>([]);
  const [recipeIngredientId, setRecipeIngredientId] = useState("");
  const [restocking, setRestocking] = useState<string | null>(null);
  const [restockAmount, setRestockAmount] = useState("1");
  const ingredients = menu.filter((item) => item.is_ingredient);
  const availableCategories = Array.from(
    new Set([...categories, ...menu.map((item) => item.category)]),
  );

  const resetForm = () => {
    setEditing(null);
    setName("");
    setCategory(categories[0] ?? "Restaurant");
    setPrice("");
    setOpeningStock("0");
    setIsIngredient(false);
    setIsMinibar(false);
    setRecipe([]);
    setRecipeIngredientId("");
  };

  const editItem = (item: MenuItem) => {
    setEditing(item);
    setName(item.name);
    setCategory(item.category);
    setPrice(String(item.price));
    setIsIngredient(!!item.is_ingredient);
    setIsMinibar(!!item.is_minibar);
    setRecipe(
      (item.recipe ?? []).map((part) => ({
        ingredient_id: part.ingredient_id,
        quantity: String(part.quantity),
      })),
    );
  };

  const saveItem = () => {
    try {
      const itemData = { name, category, price: Number(price) };
      const recipeData = recipe.map((part) => ({
        ingredient_id: part.ingredient_id,
        quantity: Number(part.quantity),
      }));
      if (editing) {
        updateMenuItem(editing.id, {
          ...itemData,
          is_minibar: isMinibar,
          ...(isIngredient ? {} : { recipe: recipeData }),
        });
        toast.success("Menu item updated.");
      } else {
        createMenuItem({
          ...itemData,
          stock: Number(openingStock),
          is_ingredient: isIngredient,
          is_minibar: isMinibar,
          ...(!isIngredient && recipeData.length ? { recipe: recipeData } : {}),
        });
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
  const selectedRecipeIngredients = new Set(recipe.map((part) => part.ingredient_id));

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
                disabled={isIngredient}
                onChange={(event) => setPrice(event.target.value)}
              />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={isIngredient}
              disabled={!!editing}
              onChange={(event) => {
                setIsIngredient(event.target.checked);
                if (event.target.checked) {
                  setPrice("0");
                  setRecipe([]);
                  setIsMinibar(false);
                }
              }}
            />
            Track as stock ingredient only (not sellable)
          </label>
          {!isIngredient && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={isMinibar}
                onChange={(event) => setIsMinibar(event.target.checked)}
              />
              Track as a guest-room minibar item
            </label>
          )}
          {!isIngredient && (
            <div className="space-y-2 rounded-xl border p-3">
              <div>
                <h4 className="text-sm font-semibold">Recipe stock deduction</h4>
                <p className="text-xs text-muted-foreground">
                  Each sale deducts the listed quantities from ingredient stock.
                </p>
              </div>
              {recipe.map((part, index) => {
                const ingredient = ingredients.find((item) => item.id === part.ingredient_id);
                return (
                  <div
                    key={`${part.ingredient_id}-${index}`}
                    className="grid grid-cols-[1fr_100px_auto] gap-2"
                  >
                    <select
                      aria-label={`Recipe ingredient ${index + 1}`}
                      className="rounded-md border bg-card px-2 py-2 text-sm"
                      value={part.ingredient_id}
                      onChange={(event) =>
                        setRecipe((current) =>
                          current.map((item, itemIndex) =>
                            itemIndex === index
                              ? { ...item, ingredient_id: event.target.value }
                              : item,
                          ),
                        )
                      }
                    >
                      {ingredients.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name} · stock {item.stock ?? 0}
                        </option>
                      ))}
                    </select>
                    <Input
                      aria-label={`${ingredient?.name ?? "Ingredient"} quantity per sale`}
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={part.quantity}
                      onChange={(event) =>
                        setRecipe((current) =>
                          current.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, quantity: event.target.value } : item,
                          ),
                        )
                      }
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setRecipe((current) => current.filter((_, i) => i !== index))}
                    >
                      Remove
                    </Button>
                  </div>
                );
              })}
              <div className="flex gap-2">
                <select
                  aria-label="Choose recipe ingredient"
                  className="min-w-0 flex-1 rounded-md border bg-card px-2 py-2 text-sm"
                  value={recipeIngredientId}
                  onChange={(event) => setRecipeIngredientId(event.target.value)}
                >
                  <option value="">Choose stock ingredient</option>
                  {ingredients
                    .filter((item) => !selectedRecipeIngredients.has(item.id))
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} · stock {item.stock ?? 0}
                      </option>
                    ))}
                </select>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!recipeIngredientId}
                  onClick={() => {
                    setRecipe((current) => [
                      ...current,
                      { ingredient_id: recipeIngredientId, quantity: "1" },
                    ]);
                    setRecipeIngredientId("");
                  }}
                >
                  Add ingredient
                </Button>
              </div>
              {!ingredients.length && (
                <p className="text-xs text-muted-foreground">
                  Add stock ingredient items before building recipes.
                </p>
              )}
            </div>
          )}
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
                    <b>{item.name}</b> ·{" "}
                    {item.is_ingredient
                      ? "Stock ingredient"
                      : item.is_minibar
                        ? "Minibar"
                        : item.category}
                    {!item.is_ingredient && ` · ${money(item.price)}`} · Stock:{" "}
                    {item.stock ?? "Not tracked"}
                    {item.recipe?.length ? " · Recipe-based" : ""}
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
                    {!item.recipe?.length && (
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
                    )}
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
