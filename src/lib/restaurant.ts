import { keys, read, uid, write } from "./db";
import { getCurrentUser, can } from "./auth";
import { nextReceiptNo } from "./payments";
import { recordActivity } from "./actions";
import type { Property, Reservation, Room } from "./types";
import { reservationTotal } from "./payments";
import type { PaymentRecord } from "./types";
export type MenuItem = {
  id: string;
  name: string;
  category: string;
  price: number;
  stock?: number;
};
export type MenuStockMovement = {
  id: string;
  item_id: string;
  quantity: number;
  date: string;
  staff: string;
  created_at?: string;
  item_name?: string;
  department?: "Bar" | "Restaurant";
};
export const SERVICES = ["Restaurant", "Bar", "Room Service"] as const;
export type Service = (typeof SERVICES)[number] | "Laundry";
/** 'Room Charge' adds to the guest bill; other methods are settled immediately. 'Card' is kept for older sales. */
export type SaleMethod =
  "Cash" | "Mobile" | "Visa/Card" | "Bank" | "Complimentary" | "Room Charge" | "Card" | "Pending";
export type OrderStatus = "Ordered" | "Preparing" | "Served" | "Paid";
export type SaleItem = {
  name: string;
  price: number;
  quantity: number;
  menu_item_id?: string;
  stock_tracked?: boolean;
  stock_department?: "Bar" | "Restaurant";
};
export type Sale = {
  id: string;
  items: SaleItem[];
  total: number;
  method: SaleMethod;
  room_number: string | null;
  reservation_id: string | null;
  created_at: string;
  staff: string;
  service?: Service;
  date?: string;
  receipt_no?: string | null;
  comments?: string | null;
  table_number?: string | null;
  order_status?: OrderStatus | null;
  settled_amount?: number;
  settled_at?: string | null;
  settlement_receipt_no?: string | null;
  table_closed_at?: string | null;
};
export type ActiveTableBill = {
  table_number: string;
  orders: Sale[];
  total: number;
};
export function orderTotal(items: Sale["items"]) {
  return Math.round(items.reduce((sum, i) => sum + i.price * i.quantity, 0) * 100) / 100;
}
export const saleDate = (s: Sale) => s.date ?? s.created_at.slice(0, 10);
export const saleRevenue = (s: Sale) =>
  s.method === "Complimentary" || s.method === "Pending" ? 0 : s.total;
export function activeTableBills(sales: Sale[]): ActiveTableBill[] {
  const grouped = new Map<string, Sale[]>();
  for (const sale of sales) {
    const table = sale.table_number?.trim();
    if (!table || sale.method !== "Pending") continue;
    const orders = grouped.get(table) ?? [];
    orders.push(sale);
    grouped.set(table, orders);
  }
  return Array.from(grouped, ([table_number, orders]) => ({
    table_number,
    orders: orders.sort((left, right) => left.created_at.localeCompare(right.created_at)),
    total: orders.reduce((sum, order) => sum + order.total, 0),
  })).sort((left, right) =>
    left.table_number.localeCompare(right.table_number, undefined, { numeric: true }),
  );
}
function occupied(code: string, roomNumber: string) {
  return read<Room[]>(keys.rooms(code), []).find(
    (r) => r.number === roomNumber && r.status === "Occupied" && r.reservationId,
  );
}
function validItems(items: Sale["items"]) {
  return (
    items.length > 0 &&
    items.every(
      (i) =>
        typeof i.name === "string" &&
        !!i.name.trim() &&
        Number.isFinite(i.quantity) &&
        Number.isInteger(i.quantity) &&
        i.quantity >= 1 &&
        Number.isFinite(i.price) &&
        i.price >= 0,
    )
  );
}
function menuItemForSaleItem(item: SaleItem, menu: MenuItem[]) {
  return (
    (item.menu_item_id && menu.find((entry) => entry.id === item.menu_item_id)) ??
    menu.find((entry) => entry.name.trim().toLowerCase() === item.name.trim().toLowerCase())
  );
}
function departmentForCategory(category: string): "Bar" | "Restaurant" {
  return /beverage|drink|bar|soft|juice|water/i.test(category) ? "Bar" : "Restaurant";
}
function recordInventoryTracking(items: Sale["items"], menu: MenuItem[]): Sale["items"] {
  return items.map((item) => {
    const menuItem = menuItemForSaleItem(item, menu);
    if (!menuItem) return item;
    return {
      ...item,
      stock_tracked: menuItem.stock != null,
      ...(menuItem.stock != null
        ? { stock_department: departmentForCategory(menuItem.category) }
        : {}),
    };
  });
}
function inventoryDeltas(items: SaleItem[], menu: MenuItem[], direction: 1 | -1) {
  const deltas = new Map<string, number>();
  for (const item of items) {
    const menuItem = menuItemForSaleItem(item, menu);
    if (menuItem)
      deltas.set(menuItem.id, (deltas.get(menuItem.id) ?? 0) + item.quantity * direction);
  }
  return deltas;
}
function applyInventoryDeltas(code: string, deltas: Map<string, number>) {
  const menu = read<MenuItem[]>(keys.menu(code), []);
  const next = menu.map((item) => {
    const delta = deltas.get(item.id) ?? 0;
    if (!delta || item.stock == null) return item;
    const stock = item.stock + delta;
    if (stock < 0) throw new Error(`Not enough stock for ${item.name}. ${item.stock} remaining.`);
    return { ...item, stock };
  });
  if (next.some((item, index) => item !== menu[index])) write(keys.menu(code), next);
}
function combineInventoryDeltas(...deltas: Map<string, number>[]) {
  const combined = new Map<string, number>();
  for (const delta of deltas)
    for (const [id, quantity] of delta) combined.set(id, (combined.get(id) ?? 0) + quantity);
  return combined;
}
export function createMenuItem(input: {
  name: string;
  category: string;
  price: number;
  stock: number;
}) {
  const session = getCurrentUser();
  if (!session || !can(session.role, "menu_manage"))
    throw new Error("You cannot manage menu items.");
  const name = input.name.trim();
  if (!name || !input.category) throw new Error("Enter an item name and service.");
  if (!Number.isFinite(input.price) || input.price < 0)
    throw new Error("Enter a valid non-negative price.");
  if (!Number.isInteger(input.stock) || input.stock < 0)
    throw new Error("Stock must be a whole number of zero or more.");
  const menu = read<MenuItem[]>(keys.menu(session.property_code), []);
  if (menu.some((item) => item.name.trim().toLowerCase() === name.toLowerCase()))
    throw new Error("That menu item already exists.");
  const item = {
    id: uid(),
    name,
    category: input.category,
    price: input.price,
    stock: input.stock,
  };
  write(keys.menu(session.property_code), [...menu, item]);
  if (item.stock > 0) {
    const createdAt = new Date().toISOString();
    const movements = read<MenuStockMovement[]>(keys.menuStockMovements(session.property_code), []);
    write(keys.menuStockMovements(session.property_code), [
      {
        id: uid(),
        item_id: item.id,
        quantity: item.stock,
        date: createdAt.slice(0, 10),
        staff: session.user_name,
        created_at: createdAt,
        item_name: item.name,
        department: departmentForCategory(item.category),
      },
      ...movements,
    ]);
  }
  recordActivity(`Menu item added: ${name}`);
  return item;
}
export function updateMenuItem(id: string, patch: Pick<MenuItem, "name" | "category" | "price">) {
  const session = getCurrentUser();
  if (!session || !can(session.role, "menu_manage"))
    throw new Error("You cannot manage menu items.");
  const name = patch.name.trim();
  if (!name || !patch.category) throw new Error("Enter an item name and service.");
  if (!Number.isFinite(patch.price) || patch.price < 0)
    throw new Error("Enter a valid non-negative price.");
  const menu = read<MenuItem[]>(keys.menu(session.property_code), []);
  const existing = menu.find((item) => item.id === id);
  if (!existing) throw new Error("Menu item not found.");
  if (menu.some((item) => item.id !== id && item.name.trim().toLowerCase() === name.toLowerCase()))
    throw new Error("That menu item already exists.");
  const updated = { ...existing, ...patch, name };
  write(
    keys.menu(session.property_code),
    menu.map((item) => (item.id === id ? updated : item)),
  );
  recordActivity(`Menu item updated: ${name}`);
  return updated;
}
export function addMenuStock(id: string, quantity: number) {
  const session = getCurrentUser();
  if (!session || !can(session.role, "menu_manage"))
    throw new Error("You cannot manage menu stock.");
  if (!Number.isInteger(quantity) || quantity < 1)
    throw new Error("Stock quantity must be a whole number greater than zero.");
  const menu = read<MenuItem[]>(keys.menu(session.property_code), []);
  const existing = menu.find((item) => item.id === id);
  if (!existing) throw new Error("Menu item not found.");
  const updated = { ...existing, stock: (existing.stock ?? 0) + quantity };
  write(
    keys.menu(session.property_code),
    menu.map((item) => (item.id === id ? updated : item)),
  );
  const createdAt = new Date().toISOString();
  const movements = read<MenuStockMovement[]>(keys.menuStockMovements(session.property_code), []);
  write(keys.menuStockMovements(session.property_code), [
    {
      id: uid(),
      item_id: id,
      quantity,
      date: createdAt.slice(0, 10),
      staff: session.user_name,
      created_at: createdAt,
      item_name: existing.name,
      department: departmentForCategory(existing.category),
    },
    ...movements,
  ]);
  recordActivity(`Stock added: ${quantity} x ${existing.name}`);
  return updated;
}
export function deleteMenuItem(id: string) {
  const session = getCurrentUser();
  if (!session || !can(session.role, "menu_manage"))
    throw new Error("You cannot manage menu items.");
  const menu = read<MenuItem[]>(keys.menu(session.property_code), []);
  if (!menu.some((item) => item.id === id)) throw new Error("Menu item not found.");
  write(
    keys.menu(session.property_code),
    menu.filter((item) => item.id !== id),
  );
  recordActivity(`Menu item removed: ${menu.find((item) => item.id === id)?.name ?? "menu item"}`);
}
export function settleOrder(
  items: Sale["items"],
  method: SaleMethod,
  roomNumber: string,
  extra: {
    service?: Service;
    date?: string;
    comments?: string;
    receipt_no?: string;
    table_number?: string;
    order_status?: OrderStatus;
  } = {},
) {
  const s = getCurrentUser();
  const permitted =
    extra.service === "Laundry" ? can(s?.role, "frontdesk") : can(s?.role, "restaurant");
  if (!s || !permitted) throw new Error("You cannot record sales.");
  const service = extra.service ?? "Restaurant";
  if (
    method === "Pending" &&
    (!extra.table_number?.trim() || (service !== "Restaurant" && service !== "Bar"))
  ) {
    throw new Error("Pending orders must belong to a Restaurant or Bar table.");
  }
  if (!validItems(items)) throw new Error("Add valid items to the order.");
  const room = roomNumber ? occupied(s.property_code, roomNumber) : undefined;
  if (method === "Room Charge" && !room) throw new Error("Select an occupied guest room.");
  const total = method === "Complimentary" ? 0 : orderTotal(items);
  const existingSales = read<Sale[]>(keys.sales(s.property_code), []);
  const reservations = read<Reservation[]>(keys.reservations(s.property_code), []);
  const property = read<Property | null>(keys.property(s.property_code), null);
  const manualReceiptNo = extra.receipt_no?.trim() ?? "";
  if (manualReceiptNo.length > 64)
    throw new Error("Receipt numbers must be 64 characters or fewer.");
  const usedReceiptNumbers = [
    ...reservations.map((reservation) => reservation.receipt_no),
    ...existingSales.map((existingSale) => existingSale.receipt_no),
  ];
  if (
    manualReceiptNo &&
    usedReceiptNumbers.some(
      (receipt) => receipt?.trim().toLowerCase() === manualReceiptNo.toLowerCase(),
    )
  )
    throw new Error("That receipt number has already been used.");
  const receiptNo =
    manualReceiptNo || nextReceiptNo(property?.name ?? s.property_code, usedReceiptNumbers);
  const menu = read<MenuItem[]>(keys.menu(s.property_code), []);
  applyInventoryDeltas(s.property_code, inventoryDeltas(items, menu, -1));
  const recordedItems = recordInventoryTracking(items, menu);
  const sale: Sale = {
    id: uid(),
    items: recordedItems,
    total,
    method,
    room_number: room ? roomNumber : null,
    reservation_id: room?.reservationId ?? null,
    created_at: new Date().toISOString(),
    staff: s.user_name,
    service,
    receipt_no: receiptNo,
    ...(extra.date ? { date: extra.date } : {}),
    ...(extra.comments?.trim() ? { comments: extra.comments.trim() } : {}),
    ...(extra.table_number?.trim()
      ? { table_number: extra.table_number.trim(), order_status: extra.order_status ?? "Ordered" }
      : {}),
  };
  write(keys.sales(s.property_code), [sale, ...existingSales]);
  recordActivity("Sale recorded", { roomNumber: sale.room_number, amount: sale.total });
  return sale;
}
export function updateTableOrderStatus(id: string, status: Exclude<OrderStatus, "Paid">) {
  const session = getCurrentUser();
  if (!session || (!can(session.role, "restaurant") && !can(session.role, "sale_edit"))) {
    throw new Error("You cannot update table orders.");
  }
  const sales = read<Sale[]>(keys.sales(session.property_code), []);
  const sale = sales.find((item) => item.id === id);
  if (!sale?.table_number || sale.method !== "Pending") {
    throw new Error("This order is not part of an active table bill.");
  }
  const updated = { ...sale, order_status: status };
  write(
    keys.sales(session.property_code),
    sales.map((item) => (item.id === id ? updated : item)),
  );
  recordActivity("Table order status updated", { roomNumber: sale.room_number });
  return updated;
}
export function settleTableBill(tableNumber: string, method: Exclude<SaleMethod, "Pending">) {
  const session = getCurrentUser();
  if (!session || !can(session.role, "restaurant")) {
    throw new Error("You cannot settle table bills.");
  }
  const table = tableNumber.trim();
  if (!table) throw new Error("Choose a table before settling its bill.");
  const sales = read<Sale[]>(keys.sales(session.property_code), []);
  const orders = sales.filter(
    (sale) => sale.table_number?.trim() === table && sale.method === "Pending",
  );
  if (!orders.length) throw new Error("This table has no active bill to settle.");
  if (method === "Room Charge") {
    const roomNumber = orders[0]?.room_number;
    const reservationId = orders[0]?.reservation_id;
    if (
      !roomNumber ||
      !reservationId ||
      orders.some(
        (order) => order.room_number !== roomNumber || order.reservation_id !== reservationId,
      ) ||
      !occupied(session.property_code, roomNumber)
    ) {
      throw new Error(
        "Room charges require every table order to belong to the same occupied room.",
      );
    }
  }
  const settledAt = new Date().toISOString();
  const updatedOrders = new Map(
    orders.map((order) => [
      order.id,
      { ...order, method, order_status: "Paid" as const, table_closed_at: settledAt },
    ]),
  );
  write(
    keys.sales(session.property_code),
    sales.map((sale) => updatedOrders.get(sale.id) ?? sale),
  );
  const total = orders.reduce((sum, order) => sum + order.total, 0);
  recordActivity(`Table bill settled: Table ${table}`, { amount: total });
  return { table_number: table, total, method, settled_at: settledAt };
}
export function updateSale(id: string, patch: Partial<Sale>) {
  const s = getCurrentUser();
  if (!s || !can(s.role, "sale_edit"))
    throw new Error("Only a manager or supervisor can edit sales.");
  if (patch.items && !validItems(patch.items)) throw new Error("Add valid items to the order.");
  const list = read<Sale[]>(keys.sales(s.property_code), []);
  if (!list.some((x) => x.id === id)) throw new Error("Sale not found.");
  const sale = list.find((x) => x.id === id);
  if (!sale) throw new Error("Sale not found.");
  const menu = read<MenuItem[]>(keys.menu(s.property_code), []);
  const updatedItems = recordInventoryTracking(patch.items ?? sale.items, menu);
  const next = {
    ...sale,
    ...patch,
    items: updatedItems,
    total: (patch.method ?? sale.method) === "Complimentary" ? 0 : orderTotal(updatedItems),
  };
  if (
    patch.receipt_no?.trim() &&
    patch.receipt_no.trim().toLowerCase() !== sale.receipt_no?.trim().toLowerCase()
  ) {
    const used = [
      ...read<Reservation[]>(keys.reservations(s.property_code), []).map(
        (reservation) => reservation.receipt_no,
      ),
      ...list.filter((item) => item.id !== id).map((item) => item.receipt_no),
    ];
    if (
      used.some(
        (receipt) => receipt?.trim().toLowerCase() === patch.receipt_no?.trim().toLowerCase(),
      )
    )
      throw new Error("That receipt number has already been used.");
  }
  applyInventoryDeltas(
    s.property_code,
    combineInventoryDeltas(
      inventoryDeltas(sale.items, menu, 1),
      inventoryDeltas(next.items, menu, -1),
    ),
  );
  write(
    keys.sales(s.property_code),
    list.map((item) => (item.id === id ? next : item)),
  );
  recordActivity("Sale updated", { roomNumber: sale.room_number });
}
export function deleteSale(id: string) {
  const s = getCurrentUser();
  if (!s || !can(s.role, "sale_edit"))
    throw new Error("Only a manager or supervisor can delete sales.");
  const sales = read<Sale[]>(keys.sales(s.property_code), []);
  const sale = sales.find((x) => x.id === id);
  if (sale)
    applyInventoryDeltas(
      s.property_code,
      inventoryDeltas(sale.items, read<MenuItem[]>(keys.menu(s.property_code), []), 1),
    );
  write(
    keys.sales(s.property_code),
    sales.filter((x) => x.id !== id),
  );
  if (sale) recordActivity("Sale deleted", { roomNumber: sale.room_number, amount: sale.total });
}
export function roomFolio(reservation: Reservation, sales: Sale[]) {
  return (
    reservationTotal(reservation) +
    sales
      .filter((s) => s.method === "Room Charge" && s.reservation_id === reservation.id)
      .reduce((sum, s) => sum + s.total, 0)
  );
}
