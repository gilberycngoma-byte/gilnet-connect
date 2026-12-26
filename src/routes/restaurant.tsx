import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { Download, Printer } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/gpm/AppShell";
import { MenuInventoryDialog } from "@/components/gpm/MenuInventoryDialog";
import { RestaurantStockTrackingTable } from "@/components/gpm/RestaurantStockTrackingTable";
import { SaleAmountCorrectionDialog } from "@/components/gpm/SaleAmountCorrectionDialog";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { can, canManageStock, useSession } from "@/lib/auth";
import { keys, uid, useStored, write } from "@/lib/db";
import { businessDate } from "@/lib/financialLedger";
import {
  expectedTenderTotals,
  parseTenderTotals,
  tenderVariance,
  TENDER_CHANNELS,
  type TenderChannel,
} from "@/lib/financialClose";
import { PAYMENT_METHODS, money, roomLabel, sortRooms } from "@/lib/payments";
import { roomsWithActiveReservations } from "@/lib/room-occupancy";
import {
  SERVICES,
  activeTableBills,
  cancelActiveTableOrder,
  deleteSale,
  saleDate,
  saleRevenue,
  settleTableOrders,
  settleTableBill,
  settleOrder,
  splitTableOrder,
  serviceDisplayName,
  transferTableOrders,
  updateSale,
  updateTableOrderStatus,
  withoutLaundrySales,
  type MenuItem,
  type MenuStockMovement,
  type Sale,
  type SaleMethod,
  type Service,
} from "@/lib/restaurant";
import { generateRestaurantReceiptPdf } from "@/lib/restaurantReceipt";
import { propertyLocalDate } from "@/lib/stockCheck";
import type { CashHandover, Property, Reservation, Room } from "@/lib/types";
import { APP_NAME } from "@/lib/version";

export const Route = createFileRoute("/restaurant")({
  head: () => ({
    meta: [
      { title: `Restaurant / POS - ${APP_NAME}` },
      {
        name: "description",
        content:
          "Record restaurant and bar sales with cash, mobile, card, bank or complimentary payment.",
      },
      { property: "og:title", content: "GILNET Restaurant / POS" },
      { property: "og:description", content: "Daily restaurant sales and guest room charges." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Restaurant,
});

const field = "mt-1 w-full rounded-md border bg-card px-3 py-2 text-sm";
const isBarCategory = (category: string) => /beverage|drink|bar|soft|juice|water/i.test(category);
const L = ({ htmlFor, children }: { htmlFor: string; children: ReactNode }) => (
  <Label
    htmlFor={htmlFor}
    className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
  >
    {children}
  </Label>
);

function guestConfirmationMatches(reservation: Reservation | undefined, name: string) {
  const confirmation = name.trim().toLowerCase();
  return (
    !!confirmation &&
    [reservation?.guest_name, reservation?.group_name]
      .filter((guestName): guestName is string => !!guestName)
      .some((guestName) => guestName.trim().toLowerCase() === confirmation)
  );
}

function Restaurant() {
  const session = useSession();
  const code = session?.property_code ?? "";
  const role = session?.role;
  const stockManagementAccess = canManageStock(session);
  const property = useStored<Property | null>(keys.property(code), null);
  const menu = useStored<MenuItem[]>(keys.menu(code), []);
  const sales = useStored<Sale[]>(keys.sales(code), []);
  const handovers = useStored<CashHandover[]>(keys.cashHandovers(code), []);
  const reservations = useStored<Reservation[]>(keys.reservations(code), []);
  const stockMovements = useStored<MenuStockMovement[]>(keys.menuStockMovements(code), []);
  const rooms = sortRooms(
    roomsWithActiveReservations(useStored<Room[]>(keys.rooms(code), []), reservations),
  );
  const today = propertyLocalDate(new Date());
  const operatingDate = businessDate(new Date());
  const month = today.slice(0, 7);
  const [breakfastDate, setBreakfastDate] = useState(today);
  const [service, setService] = useState<Service>("Restaurant");
  const [date, setDate] = useState(operatingDate);
  const [itemId, setItemId] = useState("");
  const [custom, setCustom] = useState("");
  const [orderItems, setOrderItems] = useState<Sale["items"]>([]);
  const [comment, setComment] = useState("");
  const [qty, setQty] = useState("1");
  const [price, setPrice] = useState("0");
  const [room, setRoom] = useState("");
  const [roomGuestConfirmation, setRoomGuestConfirmation] = useState("");
  const [method, setMethod] = useState<SaleMethod>("Cash");
  const [receiptNo, setReceiptNo] = useState("");
  const [tableNumber, setTableNumber] = useState("");
  const [editing, setEditing] = useState<Sale | null>(null);
  const [editingAmount, setEditingAmount] = useState<Sale | null>(null);
  const [splitting, setSplitting] = useState<Sale | null>(null);
  const [cancellingOrder, setCancellingOrder] = useState<Sale | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tableSettlementMethods, setTableSettlementMethods] = useState<
    Record<string, Exclude<SaleMethod, "Pending">>
  >({});
  const [tableGuestConfirmations, setTableGuestConfirmations] = useState<Record<string, string>>(
    {},
  );
  const [orderSettlementMethods, setOrderSettlementMethods] = useState<
    Record<string, Exclude<SaleMethod, "Pending">>
  >({});
  const [orderGuestConfirmations, setOrderGuestConfirmations] = useState<Record<string, string>>(
    {},
  );
  const [transferTargets, setTransferTargets] = useState<Record<string, string>>({});
  const [shift, setShift] = useState<"Morning" | "Afternoon" | "Night">("Morning");
  const [cashUpInputs, setCashUpInputs] = useState<Record<TenderChannel, string>>({
    Cash: "",
    Mobile: "",
    Card: "",
    Bank: "",
  });
  const shiftSales = sales.filter(
    (sale) =>
      sale.staff === session?.user_name &&
      (!sale.service || sale.service === "Restaurant" || sale.service === "Bar"),
  );
  const expectedCashUp = expectedTenderTotals(
    shiftSales.filter((sale) => saleDate(sale) === operatingDate),
    [],
    operatingDate,
  );
  const actualCashUp = parseTenderTotals(cashUpInputs);
  const cashUpVariance = actualCashUp ? tenderVariance(expectedCashUp, actualCashUp) : null;
  const occupied = rooms.filter((r) => r.status === "Occupied");
  const reservationForRoom = (roomNumber: string) => {
    const activeRoom = occupied.find((entry) => entry.number === roomNumber);
    return reservations.find((entry) => entry.id === activeRoom?.reservationId);
  };
  const openTableBills = activeTableBills(sales);
  const breakfastList = reservations.filter(
    (reservation) =>
      reservation.breakfast_included &&
      reservation.check_in_date <= breakfastDate &&
      (reservation.check_out_date > breakfastDate ||
        (reservation.rate_plan === "Day Rest" && reservation.check_in_date === breakfastDate)) &&
      ["Reserved", "Confirmed Check-In"].includes(reservation.status),
  );
  const isTableOrder = (service === "Restaurant" || service === "Bar") && !!tableNumber;
  const selectedItemTotal =
    method === "Complimentary" && !isTableOrder
      ? 0
      : Math.round((Number(qty) || 0) * (Number(price) || 0) * 100) / 100;
  const total =
    method === "Complimentary" && !isTableOrder
      ? 0
      : orderItems.reduce((sum, item) => sum + item.price * item.quantity, 0) + selectedItemTotal;
  const sum = (list: Sale[]) => list.reduce((t, s) => t + saleRevenue(s), 0);
  const monthSales = withoutLaundrySales(sales)
    .filter((sale) => saleDate(sale).startsWith(month))
    .sort(
      (a, b) => saleDate(b).localeCompare(saleDate(a)) || b.created_at.localeCompare(a.created_at),
    );
  const pickItem = (id: string) => {
    setItemId(id);
    const m = menu.find((i) => i.id === id);
    if (m) setPrice(String(m.price));
  };
  const selectedOrderItem = () => {
    const name =
      itemId === "custom" ? custom.trim() : (menu.find((i) => i.id === itemId)?.name ?? "");
    const quantity = Math.floor(Number(qty)) || 0;
    if (!name || quantity < 1 || !Number.isFinite(Number(price)) || Number(price) < 0) {
      throw new Error("Choose a valid item, quantity, and price.");
    }
    const selected = menu.find((i) => i.id === itemId);
    return {
      name,
      price: Number(price) || 0,
      quantity,
      ...(selected ? { menu_item_id: selected.id } : {}),
    };
  };
  const clearSelectedOrderItem = () => {
    setItemId("");
    setCustom("");
    setQty("1");
    setPrice("0");
  };
  const addSelectedItem = () => {
    try {
      setOrderItems((current) => [...current, selectedOrderItem()]);
      clearSelectedOrderItem();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not add this order item.");
    }
  };
  const add = () => {
    if (
      method === "Room Charge" &&
      !guestConfirmationMatches(reservationForRoom(room), roomGuestConfirmation)
    ) {
      toast.error("Confirm the active guest or group name before charging the room.");
      return;
    }
    try {
      const items = [...orderItems, ...(itemId ? [selectedOrderItem()] : [])];
      if (!items.length) throw new Error("Add at least one food or beverage item to the order.");
      const sale = settleOrder(items, isTableOrder ? "Pending" : method, room, {
        service,
        date,
        comments: comment,
        receipt_no: receiptNo,
        confirmed_guest_name: roomGuestConfirmation,
        ...(service === "Restaurant" && tableNumber ? { table_number: tableNumber } : {}),
        order_status: "Ordered",
      });
      toast.success(
        isTableOrder
          ? `Added to Table ${tableNumber} bill · ${money(sale.total)} outstanding`
          : `Sale added · Receipt ${sale.receipt_no}`,
      );
      setOrderItems([]);
      clearSelectedOrderItem();
      if (!isTableOrder) {
        setRoom("");
        setRoomGuestConfirmation("");
        setTableNumber("");
      }
      setMethod("Cash");
      setReceiptNo("");
      setComment("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not record the sale.");
    }
  };
  const updateTableStatus = (id: string, status: "Preparing" | "Served") => {
    try {
      updateTableOrderStatus(id, status);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the table order.");
    }
  };
  const closeTableBill = (
    tableNumber: string,
    method: Exclude<SaleMethod, "Pending">,
    confirmedGuestName = "",
  ) => {
    try {
      const result = settleTableBill(tableNumber, method, confirmedGuestName);
      toast.success(`Table ${tableNumber} bill settled · ${money(result.total)}`);
      setTableSettlementMethods((current) => {
        const next = { ...current };
        delete next[tableNumber];
        return next;
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not settle this table bill.");
    }
  };
  const settleOneTableOrder = (
    orderId: string,
    method: Exclude<SaleMethod, "Pending">,
    confirmedGuestName = "",
  ) => {
    try {
      const result = settleTableOrders([orderId], method, confirmedGuestName);
      toast.success(`Order settled · ${money(result.total)}`);
      setOrderSettlementMethods((current) => {
        const next = { ...current };
        delete next[orderId];
        return next;
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not settle this order.");
    }
  };
  const transferTable = (fromTable: string) => {
    try {
      const target = transferTargets[fromTable] ?? "";
      const result = transferTableOrders(fromTable, target);
      toast.success(`${result.orders} open orders transferred to Table ${result.to_table}.`);
      setTransferTargets((current) => ({ ...current, [fromTable]: "" }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not transfer these orders.");
    }
  };
  const submitCashUp = () => {
    if (!session) return;
    if (!actualCashUp) {
      toast.error("Enter actual cash, mobile, card and bank totals before submitting.");
      return;
    }
    if (
      handovers.some(
        (handover) =>
          handover.date === today &&
          handover.shift === shift &&
          handover.staff === session.user_name,
      )
    ) {
      toast.error("This shift has already been submitted for today.");
      return;
    }
    const handover: CashHandover = {
      id: uid(),
      property_code: code,
      date: today,
      shift,
      staff: session.user_name,
      expected: expectedCashUp,
      actual: actualCashUp,
      variance: tenderVariance(expectedCashUp, actualCashUp),
      status: "Submitted",
      created_at: new Date().toISOString(),
    };
    write(keys.cashHandovers(code), [handover, ...handovers]);
    toast.success("Shift cash-up submitted with tender variances.");
    setCashUpInputs({ Cash: "", Mobile: "", Card: "", Bank: "" });
  };
  const downloadReceipt = (sale: Sale) => {
    try {
      const receipt = generateRestaurantReceiptPdf(property?.name ?? code, sale);
      receipt.doc.save(receipt.filename);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const printReceipt = (sale: Sale) => {
    try {
      const receipt = generateRestaurantReceiptPdf(property?.name ?? code, sale);
      receipt.doc.autoPrint();
      const opened = window.open(receipt.doc.output("bloburl"), "_blank");
      if (!opened) toast.error("Allow pop-ups to print this receipt.");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <AppShell title="Restaurant" allow="restaurant">
      <div className="mb-6 grid gap-4 sm:grid-cols-2">
        {[
          [
            "Sales today",
            sum(withoutLaundrySales(sales).filter((sale) => saleDate(sale) === today)),
          ],
          ["Sales this month", sum(monthSales)],
        ].map(([l, v]) => (
          <div key={l as string} className="rounded-2xl border bg-card p-5 shadow-sm">
            <p className="text-sm text-muted-foreground">{l}</p>
            <p className="mt-2 text-3xl font-bold">{money(v as number)}</p>
          </div>
        ))}
      </div>
      <style>
        {`@media print {
          body * { visibility: hidden !important; }
          #complimentary-breakfast-list,
          #complimentary-breakfast-list * { visibility: visible !important; }
          #complimentary-breakfast-list {
            position: fixed;
            inset: 0;
            z-index: 9999;
            border: 0;
            padding: 1rem;
            color: #000;
            background: #fff;
          }
          #complimentary-breakfast-list button,
          #complimentary-breakfast-list input { display: none !important; }
        }`}
      </style>
      <section id="complimentary-breakfast-list" className="mb-5 rounded-2xl border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Complimentary breakfast · {breakfastDate}</h2>
            <p className="text-sm text-muted-foreground">
              Kitchen count:{" "}
              {breakfastList.reduce((sum, reservation) => sum + reservation.num_guests, 0)} guest(s)
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Input
              aria-label="Breakfast service date"
              type="date"
              value={breakfastDate}
              onChange={(event) => setBreakfastDate(event.target.value)}
            />
            <Button type="button" variant="outline" onClick={() => window.print()}>
              <Printer className="h-4 w-4" /> Print list
            </Button>
          </div>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b text-xs text-muted-foreground">
              <tr>
                <th className="p-2">Room</th>
                <th className="p-2">Guest / group</th>
                <th className="p-2">Guests</th>
                <th className="p-2">Status</th>
                <th className="p-2">Notes</th>
              </tr>
            </thead>
            <tbody>
              {!breakfastList.length && (
                <tr>
                  <td colSpan={5} className="p-4 text-center text-muted-foreground">
                    No breakfast-included stays for this date.
                  </td>
                </tr>
              )}
              {breakfastList.map((reservation) => (
                <tr key={reservation.id} className="border-b last:border-0">
                  <td className="p-2">
                    {reservation.room_number ?? reservation.preferred_room ?? "—"}
                  </td>
                  <td className="p-2">{reservation.group_name ?? reservation.guest_name}</td>
                  <td className="p-2">{reservation.num_guests}</td>
                  <td className="p-2">{reservation.status}</td>
                  <td className="p-2">{reservation.notes ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="mb-5 rounded-2xl border bg-card p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Shift cash-up · {today}</h2>
            <p className="text-sm text-muted-foreground">
              Reconcile your Restaurant/Bar sales before handing over the shift.
            </p>
          </div>
          <select
            aria-label="Cash-up shift"
            className={field}
            value={shift}
            onChange={(event) => setShift(event.target.value as "Morning" | "Afternoon" | "Night")}
          >
            {["Morning", "Afternoon", "Night"].map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {TENDER_CHANNELS.map((channel) => (
            <div key={channel}>
              <L htmlFor={`cash-up-${channel}`}>Actual {channel}</L>
              <Input
                id={`cash-up-${channel}`}
                className="mt-1"
                type="number"
                min="0"
                step="0.01"
                value={cashUpInputs[channel]}
                onChange={(event) =>
                  setCashUpInputs((current) => ({ ...current, [channel]: event.target.value }))
                }
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Expected {money(expectedCashUp[channel])}
                {cashUpVariance && (
                  <span
                    className={cashUpVariance[channel] === 0 ? "" : "font-semibold text-amber-700"}
                  >
                    {" · "}Variance {money(cashUpVariance[channel])}
                  </span>
                )}
              </p>
            </div>
          ))}
        </div>
        <Button className="mt-4" disabled={!actualCashUp} onClick={submitCashUp}>
          Submit Shift Cash-Up
        </Button>
        {handovers.length > 0 && (
          <div className="mt-4 space-y-2">
            {handovers.slice(0, 5).map((handover) => (
              <div
                key={handover.id}
                className="flex flex-wrap justify-between gap-2 rounded-lg border p-3 text-sm"
              >
                <span>
                  {handover.date} · {handover.shift ?? "Legacy"} · {handover.staff ?? "Manager"} ·{" "}
                  {handover.status}
                </span>
                <b>
                  {handover.variance
                    ? `Variance ${money(
                        TENDER_CHANNELS.reduce(
                          (total, channel) => total + Math.abs(handover.variance?.[channel] ?? 0),
                          0,
                        ),
                      )}`
                    : `Cash recorded ${money(handover.cash_total ?? 0)}`}
                </b>
              </div>
            ))}
          </div>
        )}
      </section>
      <section className="rounded-2xl border bg-card p-5 shadow-sm">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
          <div>
            <L htmlFor="svc">Service</L>
            <select
              id="svc"
              className={field}
              value={service}
              onChange={(e) => {
                const nextService = e.target.value as Service;
                setService(nextService);
                if (nextService !== "Restaurant" && nextService !== "Bar") setTableNumber("");
              }}
            >
              {SERVICES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </div>
          <div>
            <L htmlFor="dt">Date</L>
            <Input
              id="dt"
              className="mt-1"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          <div className="lg:col-span-2">
            <L htmlFor="it">Item</L>
            <select
              id="it"
              className={field}
              value={itemId}
              onChange={(e) => pickItem(e.target.value)}
            >
              <option value="">Choose item…</option>
              {menu
                .filter((item) => !item.is_ingredient && !item.is_minibar)
                .filter((item) => {
                  if (service === "Bar") return isBarCategory(item.category);
                  if (service === "Restaurant") {
                    return !["Room Service", "Laundry"].includes(item.category);
                  }
                  return item.category === service;
                })
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} · {money(m.price)}
                    {m.stock != null ? ` · stock ${m.stock}` : ""}
                  </option>
                ))}
              <option value="custom">Other item…</option>
            </select>
            {itemId === "custom" && (
              <Input
                aria-label="Item name"
                className="mt-2"
                placeholder="Item name"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
              />
            )}
          </div>
          <div>
            <L htmlFor="qt">Qty</L>
            <Input
              id="qt"
              className="mt-1"
              type="number"
              min="1"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
            />
          </div>
          <div>
            <L htmlFor="pr">Price (K)</L>
            <Input
              id="pr"
              className="mt-1"
              type="number"
              min="0"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
          </div>
          <div>
            <L htmlFor="rw">Room / Walk-in</L>
            <select
              id="rw"
              className={field}
              value={room}
              onChange={(e) => {
                setRoom(e.target.value);
                setRoomGuestConfirmation("");
                if (!e.target.value && method === "Room Charge") setMethod("Cash");
              }}
            >
              <option value="">Walk-in</option>
              {occupied.map((r) => (
                <option key={r.number} value={r.number}>
                  Room {roomLabel(r.number)} · {r.guestName}
                </option>
              ))}
            </select>
          </div>
          {(service === "Restaurant" || service === "Bar") && (
            <div>
              <L htmlFor="table">Table</L>
              <select
                id="table"
                className={field}
                value={tableNumber}
                onChange={(e) => setTableNumber(e.target.value)}
              >
                <option value="">No table</option>
                {Array.from({ length: 10 }, (_, index) => index + 1).map((number) => (
                  <option key={number} value={String(number)}>
                    Table {number}
                  </option>
                ))}
              </select>
            </div>
          )}
          {isTableOrder ? (
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Payment
              </p>
              <p className={`${field} text-muted-foreground`}>
                Added to active table bill; payment is due when the table closes.
              </p>
            </div>
          ) : (
            <div>
              <L htmlFor="pay">Payment</L>
              <select
                id="pay"
                className={field}
                value={method}
                onChange={(e) => setMethod(e.target.value as SaleMethod)}
              >
                {PAYMENT_METHODS.map((m) => (
                  <option key={m}>{m}</option>
                ))}
                {room && <option value="Room Charge">Charge to room bill</option>}
              </select>
            </div>
          )}
          {method === "Room Charge" && !isTableOrder && (
            <div className="lg:col-span-2">
              <Label htmlFor="room-guest-confirmation">Verify guest name for room charge</Label>
              <p className="mt-1 text-xs text-muted-foreground">
                Type the active guest or group name for Room {roomLabel(room)}.
              </p>
              <Input
                id="room-guest-confirmation"
                className="mt-1"
                autoComplete="off"
                value={roomGuestConfirmation}
                onChange={(event) => setRoomGuestConfirmation(event.target.value)}
              />
            </div>
          )}
          <div>
            <L htmlFor="receipt">Receipt number (optional)</L>
            <Input
              id="receipt"
              className="mt-1"
              maxLength={64}
              placeholder="Blank uses the next number"
              value={receiptNo}
              onChange={(e) => setReceiptNo(e.target.value)}
            />
          </div>
          <div className="lg:col-span-3">
            <Label htmlFor="sale-comment">Comments (optional)</Label>
            <Textarea
              id="sale-comment"
              className="mt-1"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-end gap-4 lg:col-span-6">
            <p className="pb-2 font-semibold">Total: {money(total)}</p>
            <Button
              type="button"
              variant="outline"
              className="rounded-full"
              disabled={!itemId || (itemId === "custom" && !custom.trim())}
              onClick={addSelectedItem}
            >
              Add item to order sheet
            </Button>
            <Button
              type="button"
              className="rounded-full px-6"
              disabled={
                (!itemId && orderItems.length === 0) ||
                (itemId === "custom" && !custom.trim()) ||
                (method === "Room Charge" &&
                  !isTableOrder &&
                  !guestConfirmationMatches(reservationForRoom(room), roomGuestConfirmation))
              }
              onClick={add}
            >
              {isTableOrder ? "Add to table bill" : "Add sale"}
            </Button>
          </div>
          {orderItems.length > 0 && (
            <div className="space-y-2 rounded-xl border p-3 lg:col-span-6">
              <p className="font-semibold">Food &amp; Beverage order sheet</p>
              {orderItems.map((item, index) => (
                <div
                  key={`${item.name}-${index}`}
                  className="flex items-center justify-between gap-3 text-sm"
                >
                  <span>
                    {item.quantity}× {item.name}
                  </span>
                  <div className="flex items-center gap-3">
                    <span>{money(item.price * item.quantity)}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`Remove ${item.name} from order sheet`}
                      onClick={() =>
                        setOrderItems((current) =>
                          current.filter((_, itemIndex) => itemIndex !== index),
                        )
                      }
                    >
                      Remove
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
      <Accordion
        type="multiple"
        defaultValue={["active-bills", "month-sales"]}
        className="mt-6 space-y-3"
      >
        <AccordionItem value="active-bills" className="rounded-2xl border bg-card px-5 shadow-sm">
          <AccordionTrigger className="text-left">
            <span>
              <span className="block font-bold">Active table bills</span>
              <span className="mt-1 block text-xs text-muted-foreground">
                Restaurant and bar orders stay open until settled · {openTableBills.length} active
                tables
              </span>
            </span>
          </AccordionTrigger>
          <AccordionContent>
            {!openTableBills.length ? (
              <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">
                No active table bills. Select a Restaurant or Bar table when adding an item to open
                one.
              </p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {openTableBills.map((bill) => {
                  const firstOrder = bill.orders[0];
                  const roomNumber = firstOrder?.room_number;
                  const reservationId = firstOrder?.reservation_id;
                  const sameRoom =
                    !!roomNumber &&
                    !!reservationId &&
                    bill.orders.every(
                      (order) =>
                        order.room_number === roomNumber && order.reservation_id === reservationId,
                    );
                  const selectedMethod = tableSettlementMethods[bill.table_number] ?? "Cash";
                  const billMethod =
                    selectedMethod === "Room Charge" && !sameRoom ? "Cash" : selectedMethod;
                  const tableGuestConfirmation = tableGuestConfirmations[bill.table_number] ?? "";
                  const tableGuestConfirmed = guestConfirmationMatches(
                    reservations.find((reservation) => reservation.id === reservationId),
                    tableGuestConfirmation,
                  );

                  return (
                    <article key={bill.table_number} className="rounded-xl border p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h3 className="font-bold">Table {bill.table_number}</h3>
                          <p className="text-xs text-muted-foreground">
                            {bill.orders.length} order{bill.orders.length === 1 ? "" : "s"}
                          </p>
                        </div>
                        <p className="text-right font-bold">
                          {money(bill.total)}
                          <span className="block text-xs font-normal text-muted-foreground">
                            due
                          </span>
                        </p>
                      </div>
                      <div className="mt-3 space-y-3">
                        {bill.orders.map((order) => (
                          <div key={order.id} className="rounded-lg bg-muted/50 p-3">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <p className="text-sm font-medium">
                                  {serviceDisplayName(order.service)}:{" "}
                                  {order.items
                                    .map((item) => `${item.quantity}× ${item.name}`)
                                    .join(", ")}
                                </p>
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {order.staff} · {order.order_status ?? "Ordered"} ·{" "}
                                  {money(order.total)}
                                </p>
                              </div>
                            </div>
                            <div className="mt-2 flex gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setSplitting(order)}
                              >
                                Split items
                              </Button>
                              {(["Preparing", "Served"] as const).map((status) => (
                                <Button
                                  key={status}
                                  type="button"
                                  size="sm"
                                  variant={order.order_status === status ? "default" : "outline"}
                                  disabled={order.order_status === status}
                                  onClick={() => updateTableStatus(order.id, status)}
                                >
                                  {status}
                                </Button>
                              ))}
                              <Button
                                type="button"
                                size="sm"
                                variant="destructive"
                                onClick={() => setCancellingOrder(order)}
                              >
                                Cancel order
                              </Button>
                            </div>
                            <div className="mt-3 flex flex-wrap items-end gap-2">
                              <label className="min-w-40 flex-1 text-xs font-medium text-muted-foreground">
                                Settle this order with
                                <select
                                  aria-label={`Settle order ${order.id} with`}
                                  className={field}
                                  value={orderSettlementMethods[order.id] ?? "Cash"}
                                  onChange={(event) =>
                                    setOrderSettlementMethods((current) => ({
                                      ...current,
                                      [order.id]: event.target.value as Exclude<
                                        SaleMethod,
                                        "Pending"
                                      >,
                                    }))
                                  }
                                >
                                  {PAYMENT_METHODS.map((paymentMethod) => (
                                    <option key={paymentMethod}>{paymentMethod}</option>
                                  ))}
                                  {order.room_number &&
                                    order.reservation_id &&
                                    occupied.some(
                                      (roomItem) =>
                                        roomItem.number === order.room_number &&
                                        roomItem.reservationId === order.reservation_id,
                                    ) && <option value="Room Charge">Charge to room bill</option>}
                                </select>
                              </label>
                              {(orderSettlementMethods[order.id] ?? "Cash") === "Room Charge" && (
                                <Input
                                  aria-label={`Confirm guest name for order ${order.id}`}
                                  className="min-w-40 flex-1"
                                  placeholder="Type guest or group name"
                                  value={orderGuestConfirmations[order.id] ?? ""}
                                  onChange={(event) =>
                                    setOrderGuestConfirmations((current) => ({
                                      ...current,
                                      [order.id]: event.target.value,
                                    }))
                                  }
                                />
                              )}
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={
                                  (orderSettlementMethods[order.id] ?? "Cash") === "Room Charge" &&
                                  !guestConfirmationMatches(
                                    reservations.find(
                                      (reservation) => reservation.id === order.reservation_id,
                                    ),
                                    orderGuestConfirmations[order.id] ?? "",
                                  )
                                }
                                onClick={() =>
                                  settleOneTableOrder(
                                    order.id,
                                    orderSettlementMethods[order.id] ?? "Cash",
                                    orderGuestConfirmations[order.id] ?? "",
                                  )
                                }
                              >
                                Settle this order separately
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="mt-4 flex items-end gap-2">
                        <label className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
                          Transfer all open orders to
                          <Input
                            aria-label={`Transfer Table ${bill.table_number} orders to`}
                            className="mt-1"
                            value={transferTargets[bill.table_number] ?? ""}
                            onChange={(event) =>
                              setTransferTargets((current) => ({
                                ...current,
                                [bill.table_number]: event.target.value,
                              }))
                            }
                          />
                        </label>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => transferTable(bill.table_number)}
                          disabled={!transferTargets[bill.table_number]?.trim()}
                        >
                          Transfer table
                        </Button>
                      </div>
                      {billMethod === "Room Charge" && (
                        <div className="mt-3">
                          <Label htmlFor={`table-guest-confirmation-${bill.table_number}`}>
                            Verify guest name for room charge
                          </Label>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Type the active guest or group name for Room{" "}
                            {roomLabel(roomNumber ?? "")}.
                          </p>
                          <Input
                            id={`table-guest-confirmation-${bill.table_number}`}
                            className="mt-1"
                            value={tableGuestConfirmation}
                            onChange={(event) =>
                              setTableGuestConfirmations((current) => ({
                                ...current,
                                [bill.table_number]: event.target.value,
                              }))
                            }
                          />
                        </div>
                      )}
                      <div className="mt-4 flex items-end gap-2">
                        <label className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
                          Settle with
                          <select
                            aria-label={`Settle Table ${bill.table_number} bill with`}
                            className={field}
                            value={billMethod}
                            onChange={(event) =>
                              setTableSettlementMethods((current) => ({
                                ...current,
                                [bill.table_number]: event.target.value as Exclude<
                                  SaleMethod,
                                  "Pending"
                                >,
                              }))
                            }
                          >
                            {PAYMENT_METHODS.map((paymentMethod) => (
                              <option key={paymentMethod}>{paymentMethod}</option>
                            ))}
                            {sameRoom && <option value="Room Charge">Charge to room bill</option>}
                          </select>
                        </label>
                        <Button
                          type="button"
                          disabled={billMethod === "Room Charge" && !tableGuestConfirmed}
                          onClick={() =>
                            closeTableBill(bill.table_number, billMethod, tableGuestConfirmation)
                          }
                        >
                          {billMethod === "Room Charge" ? "Charge room & close" : "Settle bill"}
                        </Button>
                      </div>
                      {sameRoom && (
                        <p className="mt-2 text-xs text-muted-foreground">
                          Room charge will post to Room {roomLabel(roomNumber)}.
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </AccordionContent>
        </AccordionItem>
        <AccordionItem value="month-sales" className="rounded-2xl border bg-card px-5 shadow-sm">
          <AccordionTrigger className="text-left">
            <span className="font-bold">This month&apos;s sales · {monthSales.length} records</span>
          </AccordionTrigger>
          <AccordionContent>
            <div className="mb-4 flex justify-end">
              {stockManagementAccess && (
                <Button size="sm" variant="outline" onClick={() => setMenuOpen(true)}>
                  Manage menu items
                </Button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] text-left text-sm">
                <thead className="border-b text-muted-foreground">
                  <tr>
                    {[
                      "Date",
                      "Item",
                      "Service",
                      "Qty",
                      "Room",
                      "Payment",
                      "Total",
                      "Receipt No",
                      "Room bill",
                      "Actions",
                    ].map((h) => (
                      <th key={h} className="p-3 font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {!monthSales.length && (
                    <tr>
                      <td colSpan={10} className="p-6 text-center text-muted-foreground">
                        No sales this month yet.
                      </td>
                    </tr>
                  )}
                  {monthSales.map((s) => (
                    <tr key={s.id} className="border-b">
                      <td className="p-3">{saleDate(s)}</td>
                      <td className="p-3">{s.items.map((i) => i.name).join(", ")}</td>
                      <td className="p-3">{s.service ?? "Restaurant"}</td>
                      <td className="p-3">{s.items.reduce((q, i) => q + i.quantity, 0)}</td>
                      <td className="p-3">
                        {s.room_number ? roomLabel(s.room_number) : "Walk-in"}
                      </td>
                      <td className="p-3">{s.method === "Card" ? "Visa/Card" : s.method}</td>
                      <td className="p-3 font-semibold">{money(s.total)}</td>
                      <td className="p-3">{s.receipt_no?.trim() || s.id}</td>
                      <td className="p-3">
                        {s.method === "Pending"
                          ? "Unsettled table bill"
                          : s.method !== "Room Charge"
                            ? "Paid"
                            : s.settled_at && (s.settled_amount ?? 0) >= s.total
                              ? `Cleared ${s.settled_at.slice(0, 10)}`
                              : (s.settled_amount ?? 0) > 0
                                ? `Part paid · ${money(s.settled_amount ?? 0)}`
                                : "Outstanding"}
                      </td>
                      <td className="p-3">
                        <div className="flex flex-wrap justify-end gap-2">
                          <Button size="sm" variant="outline" onClick={() => downloadReceipt(s)}>
                            <Download className="h-4 w-4" /> Receipt PDF
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => printReceipt(s)}>
                            <Printer className="h-4 w-4" /> Print
                          </Button>
                          {can(role, "sale_edit") && (
                            <>
                              <button className="text-primary" onClick={() => setEditing(s)}>
                                Edit
                              </button>
                              <button
                                className="text-destructive"
                                onClick={() => {
                                  if (window.confirm("Delete this sale?")) {
                                    try {
                                      deleteSale(s.id);
                                    } catch (e) {
                                      toast.error((e as Error).message);
                                    }
                                  }
                                }}
                              >
                                Delete
                              </button>
                            </>
                          )}
                          {can(role, "sale_price_edit") && (
                            <Button size="sm" variant="outline" onClick={() => setEditingAmount(s)}>
                              Edit amount
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </AccordionContent>
        </AccordionItem>
        {stockManagementAccess && (
          <AccordionItem
            value="stock-tracking"
            className="rounded-2xl border bg-card px-5 shadow-sm"
          >
            <AccordionTrigger className="text-left">
              <span>
                <span className="block font-bold">Restaurant stock tracking</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  Food and beverage inventory by month
                </span>
              </span>
            </AccordionTrigger>
            <AccordionContent>
              <RestaurantStockTrackingTable
                menu={menu}
                sales={sales}
                movements={stockMovements}
                onEditStock={() => setMenuOpen(true)}
              />
            </AccordionContent>
          </AccordionItem>
        )}
      </Accordion>
      <EditSale sale={editing} onClose={() => setEditing(null)} />
      <SaleAmountCorrectionDialog sale={editingAmount} onClose={() => setEditingAmount(null)} />
      <SplitTableOrderDialog
        sale={splitting}
        rooms={rooms}
        reservations={reservations}
        onClose={() => setSplitting(null)}
      />
      <CancelTableOrderDialog sale={cancellingOrder} onClose={() => setCancellingOrder(null)} />
      <MenuDialog open={menuOpen} onOpenChange={setMenuOpen} menu={menu} />
    </AppShell>
  );
}

function CancelTableOrderDialog({ sale, onClose }: { sale: Sale | null; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setReason("");
  }, [sale?.id]);

  return (
    <Dialog
      open={!!sale}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="rounded-3xl">
        <DialogHeader>
          <DialogTitle>Cancel this table order?</DialogTitle>
        </DialogHeader>
        {sale && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {sale.items.map((item) => `${item.quantity}× ${item.name}`).join(", ")} ·{" "}
              {money(sale.total)}
            </p>
            <div>
              <Label htmlFor="cancel-table-order-reason">Cancellation reason</Label>
              <Textarea
                id="cancel-table-order-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Why is this order being cancelled?"
              />
            </div>
            <Button
              className="w-full"
              variant="destructive"
              disabled={saving || reason.trim().length < 5}
              onClick={() => {
                setSaving(true);
                try {
                  cancelActiveTableOrder(sale.id, reason);
                  toast.success("Table order cancelled and stock restored.");
                  onClose();
                } catch (error) {
                  toast.error(error instanceof Error ? error.message : "Could not cancel order.");
                } finally {
                  setSaving(false);
                }
              }}
            >
              {saving ? "Cancelling…" : "Cancel order"}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditSale({ sale, onClose }: { sale: Sale | null; onClose: () => void }) {
  const [items, setItems] = useState<Sale["items"]>([]);
  const [method, setMethod] = useState<SaleMethod>("Cash");
  const [date, setDate] = useState("");
  const [receiptNo, setReceiptNo] = useState("");
  const [comments, setComments] = useState("");
  const [tableNumber, setTableNumber] = useState("");
  useEffect(() => {
    if (sale) {
      setItems(sale.items.map((item) => ({ ...item })));
      setMethod(sale.method === "Card" ? "Visa/Card" : sale.method);
      setDate(sale.date ?? sale.created_at.slice(0, 10));
      setReceiptNo(sale.receipt_no ?? "");
      setComments(sale.comments ?? "");
      setTableNumber(sale.table_number ?? "");
    }
  }, [sale]);
  const updateItem = (index: number, patch: Partial<Sale["items"][number]>) =>
    setItems((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const valid =
    items.length > 0 &&
    items.every(
      (item) =>
        item.name.trim() &&
        Number.isInteger(item.quantity) &&
        item.quantity >= 1 &&
        Number.isFinite(item.price) &&
        item.price >= 0,
    );
  return (
    <Dialog
      open={!!sale}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent className="rounded-3xl">
        <DialogHeader>
          <DialogTitle>Edit sale</DialogTitle>
        </DialogHeader>
        {items.map((item, index) => (
          <div key={index} className="space-y-2 rounded-xl border p-3">
            <Label htmlFor={`e-n-${index}`}>Item {index + 1}</Label>
            <Input
              id={`e-n-${index}`}
              value={item.name}
              onChange={(e) => updateItem(index, { name: e.target.value })}
            />
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor={`e-q-${index}`}>Qty</Label>
                <Input
                  id={`e-q-${index}`}
                  type="number"
                  min="1"
                  step="1"
                  value={item.quantity}
                  onChange={(e) => updateItem(index, { quantity: Number(e.target.value) })}
                />
              </div>
              <div>
                <Label htmlFor={`e-p-${index}`}>Price (K)</Label>
                <Input
                  id={`e-p-${index}`}
                  type="number"
                  min="0"
                  step="0.01"
                  value={item.price}
                  onChange={(e) => updateItem(index, { price: Number(e.target.value) })}
                />
              </div>
            </div>
          </div>
        ))}
        <Label htmlFor="e-date">Sale date</Label>
        <Input id="e-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        <Label htmlFor="e-receipt">Receipt number</Label>
        <Input
          id="e-receipt"
          maxLength={64}
          value={receiptNo}
          onChange={(e) => setReceiptNo(e.target.value)}
        />
        <Label htmlFor="e-comments">Correction notes</Label>
        <Textarea id="e-comments" value={comments} onChange={(e) => setComments(e.target.value)} />
        {sale?.table_number && sale.method !== "Pending" && (
          <>
            <Label htmlFor="e-table">Table</Label>
            <Input
              id="e-table"
              value={tableNumber}
              onChange={(e) => setTableNumber(e.target.value)}
            />
          </>
        )}
        {sale?.method === "Pending" ? (
          <p className="rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">
            This item remains unpaid until its active table bill is settled.
          </p>
        ) : (
          <>
            <Label htmlFor="e-m">Payment</Label>
            <select
              id="e-m"
              className={field}
              value={method}
              onChange={(e) => setMethod(e.target.value as SaleMethod)}
            >
              {PAYMENT_METHODS.map((m) => (
                <option key={m}>{m}</option>
              ))}
              {sale?.room_number && <option value="Room Charge">Charge to room bill</option>}
            </select>
          </>
        )}
        <Button
          disabled={!valid || !date}
          onClick={() => {
            if (!sale) return;
            try {
              updateSale(sale.id, {
                method: sale.method === "Pending" ? "Pending" : method,
                items: items.map((item) => ({ ...item, name: item.name.trim() })),
                date,
                receipt_no: receiptNo.trim() || null,
                comments: comments.trim() || null,
                table_number:
                  sale.method === "Pending"
                    ? (sale.table_number ?? null)
                    : tableNumber.trim() || null,
              });
              onClose();
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
        >
          Save changes
        </Button>
      </DialogContent>
    </Dialog>
  );
}

function SplitTableOrderDialog({
  sale,
  rooms,
  reservations,
  onClose,
}: {
  sale: Sale | null;
  rooms: Room[];
  reservations: Reservation[];
  onClose: () => void;
}) {
  const [quantities, setQuantities] = useState<string[]>([]);
  const [method, setMethod] = useState<Exclude<SaleMethod, "Pending">>("Cash");
  const [guestConfirmation, setGuestConfirmation] = useState("");

  useEffect(() => {
    setQuantities(sale?.items.map(() => "0") ?? []);
    setMethod("Cash");
    setGuestConfirmation("");
  }, [sale]);

  const reservation = reservations.find((entry) => entry.id === sale?.reservation_id);
  const roomIsActive =
    !!sale?.room_number &&
    rooms.some(
      (room) => room.number === sale.room_number && room.reservationId === sale.reservation_id,
    );
  const canChargeToRoom =
    roomIsActive &&
    reservation?.status === "Confirmed Check-In" &&
    reservation.room_number === sale?.room_number;
  const selectedQuantities = quantities.map((quantity) => (quantity.trim() ? Number(quantity) : 0));
  const validQuantities =
    !!sale &&
    selectedQuantities.length === sale.items.length &&
    selectedQuantities.every(
      (quantity, index) =>
        Number.isInteger(quantity) && quantity >= 0 && quantity <= sale.items[index].quantity,
    );
  const selectedItems = sale
    ? selectedQuantities.flatMap((quantity, index) =>
        quantity > 0 ? [{ item_index: index, quantity }] : [],
      )
    : [];
  const selectedValue = sale
    ? selectedItems.reduce(
        (sum, selection) => sum + sale.items[selection.item_index].price * selection.quantity,
        0,
      )
    : 0;
  const roomConfirmationValid = guestConfirmationMatches(reservation, guestConfirmation);

  return (
    <Dialog
      open={!!sale}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto rounded-3xl">
        <DialogHeader>
          <DialogTitle>Split table order</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Select item quantities to settle now. Any remaining quantity stays on the open table bill.
        </p>
        {sale?.items.map((item, index) => (
          <div
            key={`${item.name}-${index}`}
            className="grid grid-cols-[1fr_6rem] items-center gap-3 rounded-xl border p-3"
          >
            <div>
              <p className="font-medium">{item.name}</p>
              <p className="text-xs text-muted-foreground">
                {money(item.price)} each · {money(item.price * item.quantity)} total ·{" "}
                {item.quantity} available
              </p>
            </div>
            <Input
              aria-label={`Quantity of ${item.name} to settle`}
              type="number"
              min="0"
              max={item.quantity}
              step="1"
              value={quantities[index] ?? "0"}
              onChange={(event) =>
                setQuantities((current) =>
                  current.map((quantity, itemIndex) =>
                    itemIndex === index ? event.target.value : quantity,
                  ),
                )
              }
            />
          </div>
        ))}
        <Label htmlFor="split-payment-method">Settle selected items with</Label>
        <select
          id="split-payment-method"
          className={field}
          value={method}
          onChange={(event) => setMethod(event.target.value as Exclude<SaleMethod, "Pending">)}
        >
          {PAYMENT_METHODS.map((paymentMethod) => (
            <option key={paymentMethod}>{paymentMethod}</option>
          ))}
          {canChargeToRoom && <option value="Room Charge">Charge to room bill</option>}
        </select>
        {method === "Room Charge" && (
          <div>
            <Label htmlFor="split-guest-confirmation">Confirm guest or group name</Label>
            <Input
              id="split-guest-confirmation"
              value={guestConfirmation}
              onChange={(event) => setGuestConfirmation(event.target.value)}
            />
          </div>
        )}
        <div className="flex justify-between rounded-lg bg-muted/50 p-3 text-sm">
          <span>
            Selected value
            {method === "Complimentary" ? " · waived" : ""}
          </span>
          <b>{money(method === "Complimentary" ? 0 : selectedValue)}</b>
        </div>
        <Button
          disabled={
            !validQuantities ||
            selectedItems.length === 0 ||
            (method === "Room Charge" && !roomConfirmationValid)
          }
          onClick={() => {
            if (!sale) return;
            try {
              const result = splitTableOrder(sale.id, selectedItems, method, guestConfirmation);
              toast.success(
                result.remaining_total > 0
                  ? `Settled ${money(result.total)} · ${money(result.remaining_total)} remains due on Table ${result.table_number}.`
                  : `Order settled · ${money(result.total)}.`,
              );
              onClose();
            } catch (error) {
              toast.error(
                error instanceof Error ? error.message : "Could not split this table order.",
              );
            }
          }}
        >
          Settle selected items
        </Button>
      </DialogContent>
    </Dialog>
  );
}

function MenuDialog({
  open,
  onOpenChange,
  menu,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  menu: MenuItem[];
}) {
  return (
    <MenuInventoryDialog
      open={open}
      onOpenChange={onOpenChange}
      menu={menu}
      categories={[...SERVICES, "Minibar", "Soft Drink"]}
    />
  );
}
