import { keys, read, uid, write } from "./db";
import { getCurrentUser, can, canManageStock } from "./auth";
import { nextReceiptNo } from "./payments";
import { recordActivity } from "./actions";
import { assertFinancialDateOpen, businessDate } from "./financialLedger";
import type { HousekeepingShiftReport, Property, Reservation, Room } from "./types";
import { reservationTotal } from "./payments";
import type { PaymentRecord } from "./types";
export type MenuItem = {
  id: string;
  name: string;
  category: string;
  price: number;
  stock?: number;
  is_ingredient?: boolean;
  is_minibar?: boolean;
  recipe?: Array<{ ingredient_id: string; quantity: number }>;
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
export type Service = (typeof SERVICES)[number] | "Laundry" | "Minibar";
export function serviceDisplayName(service?: Service) {
  return service === "Restaurant" || !service ? "Food & Beverage" : service;
}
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
  stock_deductions?: Array<{
    item_id: string;
    quantity: number;
    item_name: string;
    department: "Bar" | "Restaurant";
  }>;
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
  source_housekeeping_report_id?: string | null;
};
export type ActiveTableBill = {
  table_number: string;
  orders: Sale[];
  total: number;
};
export function orderTotal(items: Sale["items"]) {
  return Math.round(items.reduce((sum, i) => sum + i.price * i.quantity, 0) * 100) / 100;
}
export const saleDate = (s: Sale) => (s.date ? businessDate(s.date) : businessDate(s.created_at));
export const saleRevenue = (s: Sale) =>
  s.method === "Complimentary" || s.method === "Pending" ? 0 : s.total;
export const withoutLaundrySales = (sales: Sale[]) =>
  sales.filter((sale) => sale.service !== "Laundry");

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
function confirmedGuestMatches(reservation: Reservation | undefined, confirmedName: string) {
  const confirmation = confirmedName.trim().toLowerCase();
  return (
    !!confirmation &&
    [reservation?.guest_name, reservation?.group_name]
      .filter((name): name is string => !!name)
      .some((name) => name.trim().toLowerCase() === confirmation)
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
function validateMenuRecipe(recipe: NonNullable<MenuItem["recipe"]>, menu: MenuItem[]) {
  const seenIngredients = new Set<string>();
  for (const component of recipe) {
    const ingredient = menu.find((item) => item.id === component.ingredient_id);
    if (
      !ingredient?.is_ingredient ||
      ingredient.stock == null ||
      !Number.isFinite(component.quantity) ||
      component.quantity <= 0 ||
      seenIngredients.has(component.ingredient_id)
    ) {
      throw new Error("Choose valid stock ingredients and positive recipe quantities.");
    }
    seenIngredients.add(component.ingredient_id);
  }
}
function recordInventoryTracking(items: Sale["items"], menu: MenuItem[]): Sale["items"] {
  return items.map((item) => {
    const menuItem = menuItemForSaleItem(item, menu);
    if (!menuItem) return item;
    const stockDeductions = menuItem.recipe?.length
      ? menuItem.recipe.map((component) => {
          const ingredient = menu.find(
            (entry) => entry.id === component.ingredient_id && entry.is_ingredient,
          );
          if (!ingredient || ingredient.stock == null) {
            throw new Error(`Recipe ingredient for ${menuItem.name} is missing from inventory.`);
          }
          return {
            item_id: ingredient.id,
            quantity: component.quantity,
            item_name: ingredient.name,
            department: departmentForCategory(ingredient.category),
          };
        })
      : menuItem.stock != null && !menuItem.is_ingredient
        ? [
            {
              item_id: menuItem.id,
              quantity: 1,
              item_name: menuItem.name,
              department: departmentForCategory(menuItem.category),
            },
          ]
        : [];
    const firstDeduction = stockDeductions[0];
    return {
      ...item,
      stock_tracked: !!firstDeduction,
      ...(firstDeduction
        ? {
            stock_deductions: stockDeductions,
            stock_department: firstDeduction.department,
          }
        : {}),
    };
  });
}
function inventoryDeltas(items: SaleItem[], menu: MenuItem[], direction: 1 | -1) {
  const deltas = new Map<string, number>();
  for (const item of items) {
    if (item.stock_deductions) {
      for (const deduction of item.stock_deductions) {
        deltas.set(
          deduction.item_id,
          (deltas.get(deduction.item_id) ?? 0) + item.quantity * deduction.quantity * direction,
        );
      }
      continue;
    }
    const menuItem = menuItemForSaleItem(item, menu);
    if (
      menuItem &&
      (item.stock_tracked === true ||
        (item.stock_tracked === undefined && menuItem.stock != null && !menuItem.recipe?.length))
    ) {
      deltas.set(menuItem.id, (deltas.get(menuItem.id) ?? 0) + item.quantity * direction);
    }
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
  is_ingredient?: boolean;
  is_minibar?: boolean;
  recipe?: MenuItem["recipe"];
}) {
  const session = getCurrentUser();
  if (!session || !canManageStock(session)) throw new Error("You cannot manage menu items.");
  const name = input.name.trim();
  if (!name || !input.category) throw new Error("Enter an item name and service.");
  if (!Number.isFinite(input.price) || input.price < 0)
    throw new Error("Enter a valid non-negative price.");
  if (input.is_ingredient && input.price !== 0)
    throw new Error("Stock ingredients cannot be sold as menu items.");
  if (input.is_ingredient && input.is_minibar)
    throw new Error("Stock ingredients cannot be minibar sale items.");
  if (input.is_ingredient && input.recipe?.length)
    throw new Error("Stock ingredients cannot have recipes.");
  if (!Number.isInteger(input.stock) || input.stock < 0)
    throw new Error("Stock must be a whole number of zero or more.");
  const menu = read<MenuItem[]>(keys.menu(session.property_code), []);
  if (input.recipe) validateMenuRecipe(input.recipe, menu);
  if (menu.some((item) => item.name.trim().toLowerCase() === name.toLowerCase()))
    throw new Error("That menu item already exists.");
  const item = {
    id: uid(),
    name,
    category: input.category,
    price: input.price,
    stock: input.stock,
    ...(input.is_ingredient ? { is_ingredient: true } : {}),
    ...(input.is_minibar ? { is_minibar: true } : {}),
    ...(input.recipe?.length ? { recipe: input.recipe } : {}),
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
export function updateMenuItem(
  id: string,
  patch: Pick<MenuItem, "name" | "category" | "price"> &
    Partial<Pick<MenuItem, "recipe" | "is_minibar">>,
) {
  const session = getCurrentUser();
  if (!session || !canManageStock(session)) throw new Error("You cannot manage menu items.");
  const name = patch.name.trim();
  if (!name || !patch.category) throw new Error("Enter an item name and service.");
  if (!Number.isFinite(patch.price) || patch.price < 0)
    throw new Error("Enter a valid non-negative price.");
  const menu = read<MenuItem[]>(keys.menu(session.property_code), []);
  const existing = menu.find((item) => item.id === id);
  if (!existing) throw new Error("Menu item not found.");
  if (existing.is_ingredient && patch.is_minibar)
    throw new Error("Stock ingredients cannot be minibar sale items.");
  if (patch.is_minibar && existing.stock == null)
    throw new Error("Add and track stock before marking an item for the minibar.");
  if (patch.recipe !== undefined) {
    if (existing.is_ingredient) throw new Error("Stock ingredients cannot have recipes.");
    validateMenuRecipe(patch.recipe, menu);
  }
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
  if (!session || !canManageStock(session)) throw new Error("You cannot manage menu stock.");
  if (!Number.isInteger(quantity) || quantity < 1)
    throw new Error("Stock quantity must be a whole number greater than zero.");
  const menu = read<MenuItem[]>(keys.menu(session.property_code), []);
  const existing = menu.find((item) => item.id === id);
  if (!existing) throw new Error("Menu item not found.");
  if (existing.recipe?.length)
    throw new Error("Recipe-based menu items consume ingredient stock, not direct stock.");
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
  if (!session || !canManageStock(session)) throw new Error("You cannot manage menu items.");
  const menu = read<MenuItem[]>(keys.menu(session.property_code), []);
  const existing = menu.find((item) => item.id === id);
  if (!existing) throw new Error("Menu item not found.");
  if (
    existing.is_ingredient &&
    menu.some((item) => item.recipe?.some((part) => part.ingredient_id === id))
  )
    throw new Error("Remove this ingredient from menu recipes before deleting it.");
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
    source_housekeeping_report_id?: string;
    confirmed_guest_name?: string;
  } = {},
) {
  const s = getCurrentUser();
  const permitted =
    extra.service === "Laundry" || extra.service === "Minibar"
      ? can(s?.role, "frontdesk")
      : can(s?.role, "restaurant");
  if (!s || !permitted) throw new Error("You cannot record sales.");
  const service = extra.service ?? "Restaurant";
  if (service === "Minibar" && !extra.source_housekeeping_report_id) {
    throw new Error("Minibar sales must come from a housekeeping report.");
  }
  assertFinancialDateOpen(s.property_code, extra.date ?? businessDate());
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
  if (
    extra.source_housekeeping_report_id &&
    existingSales.some(
      (sale) => sale.source_housekeeping_report_id === extra.source_housekeeping_report_id,
    )
  ) {
    throw new Error("This housekeeping minibar report has already been posted.");
  }
  const reservations = read<Reservation[]>(keys.reservations(s.property_code), []);
  const chargedReservation = reservations.find(
    (reservation) => reservation.id === room?.reservationId,
  );
  if (
    method === "Room Charge" &&
    (!room ||
      !chargedReservation ||
      chargedReservation.status !== "Confirmed Check-In" ||
      chargedReservation.room_number !== room.number)
  ) {
    throw new Error("Room charges require an active in-house reservation.");
  }
  if (
    method === "Room Charge" &&
    service !== "Laundry" &&
    !confirmedGuestMatches(chargedReservation, extra.confirmed_guest_name ?? "")
  ) {
    throw new Error("Confirm the active guest or group name before charging the room.");
  }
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
  const recordedItems = recordInventoryTracking(items, menu);
  applyInventoryDeltas(s.property_code, inventoryDeltas(recordedItems, menu, -1));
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
    ...(extra.source_housekeeping_report_id
      ? { source_housekeeping_report_id: extra.source_housekeeping_report_id }
      : {}),
  };
  write(keys.sales(s.property_code), [sale, ...existingSales]);
  recordActivity("Sale recorded", { roomNumber: sale.room_number, amount: sale.total });
  return sale;
}

export function postHousekeepingMinibar(
  reportId: string,
  confirmedRoom: string,
  confirmedGuest: string,
) {
  const session = getCurrentUser();
  if (!session || !can(session.role, "frontdesk")) {
    throw new Error("Front Desk permission is required to post minibar charges.");
  }
  const reports = read<HousekeepingShiftReport[]>(
    keys.housekeepingReports(session.property_code),
    [],
  );
  const report = reports.find((entry) => entry.id === reportId);
  if (!report?.minibar_consumed?.length) {
    throw new Error("This housekeeping report has no minibar items to post.");
  }
  const existingSale = read<Sale[]>(keys.sales(session.property_code), []).find(
    (sale) => sale.source_housekeeping_report_id === report.id,
  );
  if (existingSale) {
    write(
      keys.housekeepingReports(session.property_code),
      reports.map((entry) =>
        entry.id === report.id
          ? {
              ...entry,
              minibar_sale_id: existingSale.id,
              minibar_posted_at: entry.minibar_posted_at ?? existingSale.created_at,
              minibar_posted_by: entry.minibar_posted_by ?? existingSale.staff,
            }
          : entry,
      ),
    );
    return existingSale;
  }
  if (report.minibar_sale_id) throw new Error("This minibar report has already been posted.");
  if (confirmedRoom.trim() !== report.room_number) {
    throw new Error("Confirm the room number recorded on the housekeeping report.");
  }
  const room = occupied(session.property_code, report.room_number);
  const reservation = room
    ? read<Reservation[]>(keys.reservations(session.property_code), []).find(
        (entry) => entry.id === room.reservationId,
      )
    : undefined;
  if (
    !room ||
    !reservation ||
    reservation.status !== "Confirmed Check-In" ||
    reservation.room_number !== room.number
  ) {
    throw new Error("The recorded room no longer has an active guest.");
  }
  if (!confirmedGuestMatches(reservation, confirmedGuest)) {
    throw new Error("The confirmation must match the active guest or group name.");
  }
  const menu = read<MenuItem[]>(keys.menu(session.property_code), []);
  const items = report.minibar_consumed.map((item) => {
    const menuItem = menu.find((entry) => entry.id === item.menu_item_id);
    if (
      !menuItem?.is_minibar ||
      menuItem.stock == null ||
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      !Number.isFinite(item.unit_price) ||
      item.unit_price < 0
    ) {
      throw new Error(`Minibar item ${item.item_name} is no longer valid in inventory.`);
    }
    return {
      name: item.item_name,
      menu_item_id: item.menu_item_id,
      quantity: item.quantity,
      price: item.unit_price,
    };
  });
  const sale = settleOrder(items, "Room Charge", report.room_number, {
    service: "Minibar",
    comments: `Housekeeping report ${report.id}`,
    source_housekeeping_report_id: report.id,
    confirmed_guest_name: confirmedGuest,
  });
  write(
    keys.housekeepingReports(session.property_code),
    reports.map((entry) =>
      entry.id === report.id
        ? {
            ...entry,
            minibar_sale_id: sale.id,
            minibar_posted_at: sale.created_at,
            minibar_posted_by: session.user_name,
          }
        : entry,
    ),
  );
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
  assertFinancialDateOpen(session.property_code, sale.date ?? sale.created_at);
  const updated = { ...sale, order_status: status };
  write(
    keys.sales(session.property_code),
    sales.map((item) => (item.id === id ? updated : item)),
  );
  recordActivity("Table order status updated", { roomNumber: sale.room_number });
  return updated;
}

export function cancelActiveTableOrder(id: string, reason: string) {
  const session = getCurrentUser();
  if (!session || !can(session.role, "restaurant"))
    throw new Error("Restaurant access is required to cancel a table order.");
  const note = reason.trim();
  if (note.length < 5 || note.length > 500)
    throw new Error("Enter a cancellation reason between 5 and 500 characters.");

  const sales = read<Sale[]>(keys.sales(session.property_code), []);
  const sale = sales.find((item) => item.id === id);
  if (!sale?.table_number || sale.method !== "Pending")
    throw new Error("This order is not part of an active table bill.");
  assertFinancialDateOpen(session.property_code, sale.date ?? sale.created_at);
  applyInventoryDeltas(
    session.property_code,
    inventoryDeltas(sale.items, read<MenuItem[]>(keys.menu(session.property_code), []), 1),
  );
  write(
    keys.sales(session.property_code),
    sales.filter((item) => item.id !== id),
  );
  recordActivity(`Active table order cancelled (${sale.id}): ${note}`, {
    roomNumber: sale.room_number,
    amount: sale.total,
  });
  return sale;
}

export function settleTableBill(
  tableNumber: string,
  method: Exclude<SaleMethod, "Pending">,
  confirmedGuestName = "",
) {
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
  return settleTableOrders(
    orders.map((order) => order.id),
    method,
    confirmedGuestName,
  );
}
export function settleTableOrders(
  orderIds: string[],
  method: Exclude<SaleMethod, "Pending">,
  confirmedGuestName = "",
) {
  const session = getCurrentUser();
  if (!session || !can(session.role, "restaurant")) {
    throw new Error("You cannot settle table bills.");
  }
  const selectedIds = new Set(orderIds);
  if (!selectedIds.size) throw new Error("Choose at least one order to settle.");
  const sales = read<Sale[]>(keys.sales(session.property_code), []);
  const orders = sales.filter((sale) => selectedIds.has(sale.id) && sale.method === "Pending");
  if (orders.length !== selectedIds.size)
    throw new Error("One or more selected orders are no longer open.");
  for (const order of orders)
    assertFinancialDateOpen(session.property_code, order.date ?? order.created_at);
  if (method === "Room Charge") {
    const roomNumber = orders[0]?.room_number;
    const reservationId = orders[0]?.reservation_id;
    const activeRoom = roomNumber ? occupied(session.property_code, roomNumber) : undefined;
    if (
      !roomNumber ||
      !reservationId ||
      orders.some(
        (order) => order.room_number !== roomNumber || order.reservation_id !== reservationId,
      ) ||
      activeRoom?.reservationId !== reservationId
    ) {
      throw new Error(
        "Room charges require the selected orders to belong to the same occupied room.",
      );
    }
    const reservation = read<Reservation[]>(keys.reservations(session.property_code), []).find(
      (entry) => entry.id === reservationId,
    );
    if (
      !reservation ||
      reservation.status !== "Confirmed Check-In" ||
      reservation.room_number !== roomNumber ||
      !confirmedGuestMatches(reservation, confirmedGuestName)
    ) {
      throw new Error("Confirm the active guest or group name before charging the room.");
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
  const table = orders[0]?.table_number?.trim() ?? "";
  recordActivity(`Table order${orders.length === 1 ? "" : "s"} settled: Table ${table}`, {
    amount: total,
  });
  return { table_number: table, total, method, settled_at: settledAt };
}
export function splitTableOrder(
  orderId: string,
  selections: Array<{ item_index: number; quantity: number }>,
  method: Exclude<SaleMethod, "Pending">,
  confirmedGuestName = "",
) {
  const session = getCurrentUser();
  if (!session || !can(session.role, "restaurant")) {
    throw new Error("You cannot split table orders.");
  }
  const sales = read<Sale[]>(keys.sales(session.property_code), []);
  const sale = sales.find((item) => item.id === orderId);
  if (!sale?.table_number || sale.method !== "Pending") {
    throw new Error("This order is not part of an active table bill.");
  }
  assertFinancialDateOpen(session.property_code, sale.date ?? sale.created_at);
  if (!selections.length) throw new Error("Choose at least one item quantity to settle.");

  const selectedQuantities = new Map<number, number>();
  for (const selection of selections) {
    if (
      !Number.isInteger(selection.item_index) ||
      selection.item_index < 0 ||
      selection.item_index >= sale.items.length ||
      selectedQuantities.has(selection.item_index) ||
      !Number.isInteger(selection.quantity) ||
      selection.quantity < 1 ||
      selection.quantity > sale.items[selection.item_index].quantity
    ) {
      throw new Error("Choose valid item quantities from this order.");
    }
    selectedQuantities.set(selection.item_index, selection.quantity);
  }

  const selectedItems = sale.items.flatMap((item, index) => {
    const quantity = selectedQuantities.get(index);
    return quantity ? [{ ...item, quantity }] : [];
  });
  const remainingItems = sale.items.flatMap((item, index) => {
    const quantity = item.quantity - (selectedQuantities.get(index) ?? 0);
    return quantity ? [{ ...item, quantity }] : [];
  });

  if (method === "Room Charge") {
    const roomNumber = sale.room_number;
    const reservationId = sale.reservation_id;
    const activeRoom = roomNumber ? occupied(session.property_code, roomNumber) : undefined;
    const reservation = read<Reservation[]>(keys.reservations(session.property_code), []).find(
      (entry) => entry.id === reservationId,
    );
    if (
      !roomNumber ||
      !reservationId ||
      activeRoom?.reservationId !== reservationId ||
      !reservation ||
      reservation.status !== "Confirmed Check-In" ||
      reservation.room_number !== roomNumber ||
      !confirmedGuestMatches(reservation, confirmedGuestName)
    ) {
      throw new Error("Confirm the active guest or group name before charging the room.");
    }
  }

  const settledAt = new Date().toISOString();
  const settledTotal = method === "Complimentary" ? 0 : orderTotal(selectedItems);
  let receiptNo = sale.receipt_no ?? sale.id;
  let nextSales: Sale[];

  if (remainingItems.length) {
    const property = read<Property | null>(keys.property(session.property_code), null);
    const usedReceiptNumbers = [
      ...read<Reservation[]>(keys.reservations(session.property_code), []).map(
        (reservation) => reservation.receipt_no,
      ),
      ...sales.map((existingSale) => existingSale.receipt_no),
    ];
    receiptNo = nextReceiptNo(property?.name ?? session.property_code, usedReceiptNumbers);
    const settledSale: Sale = {
      ...sale,
      id: uid(),
      items: selectedItems,
      total: settledTotal,
      method,
      created_at: settledAt,
      staff: session.user_name,
      receipt_no: receiptNo,
      order_status: "Paid",
      table_closed_at: settledAt,
      comments: `Split from ${sale.receipt_no ?? sale.id}.`,
    };
    const remainingSale = { ...sale, items: remainingItems, total: orderTotal(remainingItems) };
    nextSales = sales.flatMap((item) =>
      item.id === sale.id ? [remainingSale, settledSale] : [item],
    );
  } else {
    nextSales = sales.map((item) =>
      item.id === sale.id
        ? {
            ...sale,
            items: selectedItems,
            total: settledTotal,
            method,
            order_status: "Paid",
            table_closed_at: settledAt,
          }
        : item,
    );
  }

  write(keys.sales(session.property_code), nextSales);
  recordActivity(`Table order items settled: Table ${sale.table_number}`, {
    roomNumber: sale.room_number,
    amount: settledTotal,
  });
  const remainingTotal = remainingItems.length ? orderTotal(remainingItems) : 0;
  return {
    table_number: sale.table_number,
    total: settledTotal,
    remaining_total: remainingTotal,
    receipt_no: receiptNo,
    settled_at: settledAt,
  };
}
export function transferTableOrders(fromTable: string, toTable: string) {
  const session = getCurrentUser();
  if (!session || !can(session.role, "restaurant")) {
    throw new Error("You cannot transfer table orders.");
  }
  const from = fromTable.trim();
  const to = toTable.trim();
  if (!from || !to || from === to) throw new Error("Choose a different destination table.");
  const sales = read<Sale[]>(keys.sales(session.property_code), []);
  const orders = sales.filter(
    (sale) => sale.table_number?.trim() === from && sale.method === "Pending",
  );
  if (!orders.length) throw new Error("This table has no active orders to transfer.");
  for (const order of orders)
    assertFinancialDateOpen(session.property_code, order.date ?? order.created_at);
  write(
    keys.sales(session.property_code),
    sales.map((sale) =>
      orders.some((order) => order.id === sale.id) ? { ...sale, table_number: to } : sale,
    ),
  );
  recordActivity(`Table orders transferred: ${from} to ${to}`);
  return { from_table: from, to_table: to, orders: orders.length };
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
  assertFinancialDateOpen(s.property_code, sale.date ?? sale.created_at);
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
export function correctSaleAmount(id: string, prices: number[], reason: string) {
  const session = getCurrentUser();
  if (!session || (!can(session.role, "sale_price_edit") && !can(session.role, "sale_edit"))) {
    throw new Error("You cannot correct sale amounts.");
  }
  const note = reason.trim();
  if (note.length < 3 || note.length > 500) {
    throw new Error("Enter a correction reason between 3 and 500 characters.");
  }
  const sales = read<Sale[]>(keys.sales(session.property_code), []);
  const sale = sales.find((item) => item.id === id);
  if (!sale) throw new Error("Sale not found.");
  if (
    prices.length !== sale.items.length ||
    prices.some((price) => !Number.isFinite(price) || price < 0)
  ) {
    throw new Error("Enter a valid non-negative price for every sale item.");
  }
  if (prices.every((price, index) => price === sale.items[index].price)) {
    throw new Error("Change at least one item price before saving.");
  }
  assertFinancialDateOpen(session.property_code, sale.date ?? sale.created_at);
  const items = sale.items.map((item, index) => ({ ...item, price: prices[index] }));
  const total = sale.method === "Complimentary" ? 0 : orderTotal(items);
  const correctionNote = `Amount correction by ${session.user_name} (${session.role}) at ${new Date().toISOString()}: ${note}`;
  const updated: Sale = {
    ...sale,
    items,
    total,
    comments: [sale.comments?.trim(), correctionNote].filter(Boolean).join("\n"),
  };
  write(
    keys.sales(session.property_code),
    sales.map((item) => (item.id === id ? updated : item)),
  );
  recordActivity(`Sale amount corrected from ${sale.total} to ${total}: ${note}`, {
    roomNumber: sale.room_number,
    amount: total,
  });
  return updated;
}
export function deleteSale(id: string) {
  const s = getCurrentUser();
  if (!s || !can(s.role, "sale_edit"))
    throw new Error("Only a manager or supervisor can delete sales.");
  const sales = read<Sale[]>(keys.sales(s.property_code), []);
  const sale = sales.find((x) => x.id === id);
  if (sale) assertFinancialDateOpen(s.property_code, sale.date ?? sale.created_at);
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
export function refundNightAuditSale(id: string, reason: string) {
  const session = getCurrentUser();
  if (!session || !can(session.role, "night_audit"))
    throw new Error("Night Audit access is required to refund a sale.");
  const note = reason.trim();
  if (note.length < 5 || note.length > 500)
    throw new Error("Enter a refund reason between 5 and 500 characters.");

  const sales = read<Sale[]>(keys.sales(session.property_code), []);
  const sale = sales.find((item) => item.id === id);
  if (!sale) throw new Error("Sale not found; refresh the audit and try again.");
  if (sale.method === "Room Charge" || sale.method === "Pending" || sale.method === "Complimentary")
    throw new Error("Only paid restaurant sales can be refunded from Night Audit.");
  assertFinancialDateOpen(session.property_code, sale.date ?? sale.created_at);
  applyInventoryDeltas(
    session.property_code,
    inventoryDeltas(sale.items, read<MenuItem[]>(keys.menu(session.property_code), []), 1),
  );

  const payments = read<PaymentRecord[]>(keys.payments(session.property_code), []);
  const refund: PaymentRecord = {
    id: uid(),
    property_code: session.property_code,
    guest_id: sale.reservation_id ?? sale.room_number ?? "walk-in",
    ...(sale.reservation_id ? { reservation_id: sale.reservation_id } : {}),
    guest_name: sale.room_number ? `Room ${sale.room_number}` : "Walk-in guest",
    room_number: sale.room_number ?? "",
    amount: -Math.round(sale.total * 100) / 100,
    method: sale.method,
    date: new Date().toISOString(),
    received_by: session.user_name,
    correction_id: uid(),
    correction_of: sale.id,
    correction_type: "refund",
    correction_reason: note,
  };
  write(
    keys.sales(session.property_code),
    sales.filter((item) => item.id !== id),
  );
  write(keys.payments(session.property_code), [refund, ...payments]);
  recordActivity(`Night Audit restaurant sale refunded (${sale.id}): ${note}`, {
    roomNumber: sale.room_number,
    amount: sale.total,
  });
  return refund;
}

export function cancelNightAuditSale(id: string, reason: string) {
  const session = getCurrentUser();
  if (!session || !can(session.role, "night_audit"))
    throw new Error("Night Audit access is required to cancel a sale entry.");
  const note = reason.trim();
  if (note.length < 5 || note.length > 500)
    throw new Error("Enter a cancellation reason between 5 and 500 characters.");
  const sales = read<Sale[]>(keys.sales(session.property_code), []);
  const sale = sales.find((item) => item.id === id);
  if (!sale) throw new Error("Sale not found; refresh the audit and try again.");
  assertFinancialDateOpen(session.property_code, sale.date ?? sale.created_at);
  applyInventoryDeltas(
    session.property_code,
    inventoryDeltas(sale.items, read<MenuItem[]>(keys.menu(session.property_code), []), 1),
  );
  write(
    keys.sales(session.property_code),
    sales.filter((item) => item.id !== id),
  );
  recordActivity(`Night Audit sale entry cancelled (${sale.id}): ${note}`, {
    roomNumber: sale.room_number,
    amount: sale.total,
  });
  return sale;
}
export function roomFolio(reservation: Reservation, sales: Sale[]) {
  return (
    reservationTotal(reservation) +
    sales
      .filter((s) => s.method === "Room Charge" && s.reservation_id === reservation.id)
      .reduce((sum, s) => sum + s.total, 0)
  );
}
