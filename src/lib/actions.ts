import { toast } from "sonner";
import { keys, read, uid, write } from "./db";
import { syncInBackground } from "./supabaseSync";
import {
  assertFinancialDateOpen,
  assertRoomReservationPaymentAllowed,
  businessDate,
  propertyCalendarDate,
} from "./financialLedger";
import { expectedTenderTotals, nightAuditStaysForDate, tenderVariance } from "./financialClose";
import { can, getCurrentUser } from "./auth";
import { getAppPreferences } from "./app-preferences";
import { APP_NAME } from "./version";
import type {
  BookingSource,
  Department,
  GuestProfile,
  Message,
  NightAuditReport,
  Notice,
  NoticeType,
  PaymentRecord,
  Priority,
  Reservation,
  Room,
  RoomStatus,
  TeamMember,
} from "./types";
import { deptForRole } from "./types";
import { processMessage, registerAddNotice, shouldEngageAssistant } from "./bot";
import { savePropertyActivity } from "./activity";
import { activeReservationsForRoom, roomNumbersMatch } from "./room-occupancy";
import { isNewerStayEntry, sameCheckedOutStay } from "./duplicateStay";
import { queueRoomLayoutChange } from "./room-layout";
import {
  money,
  nightsBetween,
  nextReceiptNo,
  paymentPlanFor,
  reservationPaid,
  reservationAtCheckoutDate,
  reservationTotal,
  stayTotal,
} from "./payments";
import type { Sale } from "./restaurant";

export const VIA = `via ${APP_NAME}`;
const now = () => new Date().toISOString();
const me = () => getCurrentUser();
const code = () => me()?.property_code ?? "LUS001";
type LatePaymentEntry = Pick<
  PaymentRecord,
  "order_date" | "entered_at" | "entered_by" | "late_entry_note"
> & { date: string };

function prepareLatePaymentEntry(
  reservations: Reservation[],
  orderDate: string,
  paymentDate: string,
): LatePaymentEntry {
  const session = me();
  if (!session || !can(session.role, "night_audit"))
    throw new Error("Night Audit access is required to add a late payment.");
  const parsedOrderDate = new Date(`${orderDate}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(orderDate) ||
    Number.isNaN(parsedOrderDate.getTime()) ||
    parsedOrderDate.toISOString().slice(0, 10) !== orderDate
  ) {
    throw new Error("Choose a valid order or stay date.");
  }
  const receivedAt = new Date(paymentDate);
  if (Number.isNaN(receivedAt.getTime()) || receivedAt.getTime() > Date.now())
    throw new Error("Enter a valid payment date and time that is not in the future.");
  const reports = read<NightAuditReport[]>(keys.nightAuditReports(session.property_code), []);
  if (!reports.some((report) => report.date === orderDate && report.status === "Closed"))
    throw new Error("Late entries must reference a closed audit date.");
  if (!nightAuditStaysForDate(reservations, orderDate).length)
    throw new Error("No accommodation stay was recorded on the selected order date.");

  const enteredAt = now();
  const date = receivedAt.toISOString();
  return {
    order_date: orderDate,
    date,
    entered_at: enteredAt,
    entered_by: session.user_name,
    late_entry_note: `Late entry: order/stay date ${orderDate}; payment received ${date}; entered ${enteredAt} by ${session.user_name}.`,
  };
}

function updateClosedAuditForLatePayment(payment: PaymentRecord) {
  const session = me();
  if (!session || !payment.order_date || !payment.late_entry_note) return;
  const paymentDate = businessDate(payment.date);
  const affectedDates = new Set([payment.order_date, paymentDate]);
  const payments = read<PaymentRecord[]>(keys.payments(session.property_code), []);
  const sales = read<Sale[]>(keys.sales(session.property_code), []);
  const reports = read<NightAuditReport[]>(keys.nightAuditReports(session.property_code), []);
  const updatedAt = now();
  write(
    keys.nightAuditReports(session.property_code),
    reports.map((report) => {
      if (report.status !== "Closed" || !affectedDates.has(report.date)) return report;
      const expected =
        report.date === paymentDate
          ? expectedTenderTotals(sales, payments, report.date)
          : undefined;
      return {
        ...report,
        ...(expected
          ? {
              expected,
              ...(report.actual ? { variance: tenderVariance(expected, report.actual) } : {}),
            }
          : {}),
        late_entries: [...(report.late_entries ?? []), payment.late_entry_note!],
        updated_at: updatedAt,
        updated_by: session.user_name,
      };
    }),
  );
}

export function recordActivity(
  action: string,
  options: { roomNumber?: string | null; amount?: number | null } = {},
) {
  const session = me();
  if (!session) return;
  const propertyCode = session.property_code;
  savePropertyActivity(
    {
      id: uid(),
      property_code: propertyCode,
      user_name: session.user_name,
      role: session.role,
      action,
      room_number: options.roomNumber ?? null,
      amount: options.amount ?? null,
      timestamp: now(),
    },
    session.staff_id ?? session.token,
  );
}
function updateGuestStay(reservation: Reservation, folioTotal: number) {
  const propertyCode = reservation.property_code || code();
  const profiles = read<GuestProfile[]>(keys.guestProfiles(propertyCode), []);
  const profile = profiles.find(
    (item) =>
      (!!reservation.phone && item.phone === reservation.phone) ||
      item.full_name.toLowerCase() === reservation.guest_name.toLowerCase(),
  );
  if (profile) {
    write(
      keys.guestProfiles(propertyCode),
      profiles.map((item) =>
        item.id === profile.id
          ? {
              ...item,
              total_stays: item.total_stays + 1,
              total_spent: item.total_spent + folioTotal,
              last_stay_date: reservation.check_out_date,
            }
          : item,
      ),
    );
  }
}
function createPaymentRecord(
  reservation: Reservation,
  amount: number,
  method: string,
  invoiceNo: string,
  folioTotal: number,
  balanceBefore: number,
  balanceAfter: number,
  groupDetails?: Pick<
    PaymentRecord,
    | "group_id"
    | "group_name"
    | "reservation_ids"
    | "room_numbers"
    | "accommodation_total"
    | "billing_party"
    | "company_name"
    | "audit_verified_at"
    | "audit_verified_by"
    | "audit_replacement_for"
  >,
  lateEntry?: LatePaymentEntry,
) {
  if (!lateEntry)
    assertRoomReservationPaymentAllowed(reservation.property_code || code(), reservation);
  const paymentDate = lateEntry?.date ?? now();
  const payment: PaymentRecord = {
    id: uid(),
    property_code: reservation.property_code || code(),
    guest_id: reservation.id,
    reservation_id: reservation.id,
    guest_name: reservation.guest_name,
    room_number: reservation.room_number ?? reservation.preferred_room ?? "",
    amount,
    method,
    reference: invoiceNo,
    invoice_no: invoiceNo,
    date: paymentDate,
    received_by: me()?.user_name ?? "Front Desk",
    folio_total: folioTotal,
    balance_before: balanceBefore,
    balance_after: balanceAfter,
    ...groupDetails,
    ...(lateEntry ?? {}),
  };
  const payments = read<PaymentRecord[]>(keys.payments(payment.property_code), []);
  write(keys.payments(payment.property_code), [payment, ...payments]);
  return payment;
}
function settleRoomCharges(
  reservation: Reservation,
  previousPaid: number,
  paid: number,
  invoiceNo: string,
  paymentDate = now(),
) {
  const chargePayment =
    Math.max(0, paid - reservationTotal(reservation)) -
    Math.max(0, previousPaid - reservationTotal(reservation));
  if (chargePayment <= 0) return;
  const propertyCode = reservation.property_code || code();
  const sales = read<Sale[]>(keys.sales(propertyCode), []);
  let remaining = chargePayment;
  const roomCharges = sales
    .filter((sale) => sale.reservation_id === reservation.id && sale.method === "Room Charge")
    .sort((left, right) => left.created_at.localeCompare(right.created_at));
  const allocations = new Map<string, number>();
  const settledAt = paymentDate;
  for (const sale of roomCharges) {
    if (remaining <= 0) break;
    const alreadySettled = Math.min(sale.total, sale.settled_amount ?? 0);
    const amountToSettle = Math.min(sale.total - alreadySettled, remaining);
    if (amountToSettle > 0) {
      allocations.set(sale.id, Math.round((alreadySettled + amountToSettle) * 100) / 100);
      remaining = Math.round((remaining - amountToSettle) * 100) / 100;
    }
  }
  const updatedSales = sales.map((sale) => {
    const settledAmount = allocations.get(sale.id);
    if (settledAmount == null) return sale;
    const isCleared = settledAmount >= sale.total;
    return {
      ...sale,
      settled_amount: settledAmount,
      settled_at: isCleared ? settledAt : null,
      settlement_receipt_no: isCleared ? invoiceNo : null,
    };
  });
  if (updatedSales.some((sale, index) => sale !== sales[index]))
    write(keys.sales(propertyCode), updatedSales);
}
function reconcileRoomChargeSettlements(
  reservation: Reservation,
  paid: number,
  correctionId: string,
) {
  const propertyCode = reservation.property_code || code();
  const sales = read<Sale[]>(keys.sales(propertyCode), []);
  let remaining = Math.max(0, paid - reservationTotal(reservation));
  let changed = false;
  const updatedSales = sales.map((sale) => {
    if (sale.reservation_id !== reservation.id || sale.method !== "Room Charge") return sale;
    const settledAmount = Math.round(Math.min(sale.total, remaining) * 100) / 100;
    remaining = Math.round((remaining - settledAmount) * 100) / 100;
    if (settledAmount === (sale.settled_amount ?? 0)) return sale;
    changed = true;
    const settled = settledAmount >= sale.total;
    return {
      ...sale,
      settled_amount: settledAmount,
      settled_at: settled ? now() : null,
      settlement_receipt_no: settled ? `Correction ${correctionId}` : null,
    };
  });
  if (changed) write(keys.sales(propertyCode), updatedSales);
}
function paymentInvoiceNo(propertyCode: string, requested?: string | null) {
  const receipts = [
    ...read<PaymentRecord[]>(keys.payments(propertyCode), []).map((payment) => payment.invoice_no),
    ...read<Reservation[]>(keys.reservations(propertyCode), []).map((item) => item.receipt_no),
    ...read<Sale[]>(keys.sales(propertyCode), []).map((sale) => sale.receipt_no),
  ];
  const manual = requested?.trim() ?? "";
  if (manual && receipts.some((receipt) => receipt?.trim().toLowerCase() === manual.toLowerCase()))
    throw new Error("That invoice number has already been used.");
  return (
    manual ||
    nextReceiptNo(
      read<{ name?: string } | null>(keys.property(propertyCode), null)?.name ?? propertyCode,
      receipts,
    )
  );
}
function rememberCheckedInGuest(reservation: Reservation) {
  const propertyCode = reservation.property_code || code();
  const profiles = read<GuestProfile[]>(keys.guestProfiles(propertyCode), []);
  const name = reservation.guest_name.trim();
  const phone = reservation.phone?.trim() ?? "";
  const profile = profiles.find(
    (item) =>
      (!!phone &&
        item.phone !== "Not recorded" &&
        item.phone.trim().toLowerCase() === phone.toLowerCase()) ||
      item.full_name.trim().toLowerCase() === name.toLowerCase(),
  );
  if (profile) {
    write(
      keys.guestProfiles(propertyCode),
      profiles.map((item) =>
        item.id === profile.id
          ? {
              ...item,
              full_name: name || item.full_name,
              phone: phone || item.phone,
              last_stay_date: reservation.check_in_date,
            }
          : item,
      ),
    );
    return;
  }
  write(keys.guestProfiles(propertyCode), [
    {
      id: uid(),
      property_code: propertyCode,
      full_name: name,
      phone: phone || "Not recorded",
      id_number: null,
      email: null,
      address: null,
      total_stays: 0,
      total_spent: 0,
      last_stay_date: reservation.check_in_date,
      preferences: [],
      notes: reservation.notes?.trim() ? [reservation.notes.trim()] : [],
      blacklist: false,
      vip: false,
      created_at: now(),
    },
    ...profiles,
  ]);
}

function saveRegisteredGuestId(
  fullName: string,
  phone: string,
  idNumber: string | null | undefined,
) {
  const nationalId = idNumber?.trim();
  if (!nationalId) return;

  const propertyCode = code();
  const name = fullName.trim();
  const normalizedPhone = phone.trim().toLowerCase();
  const profiles = read<GuestProfile[]>(keys.guestProfiles(propertyCode), []);
  const profile = profiles.find(
    (item) =>
      (!!normalizedPhone &&
        item.phone !== "Not recorded" &&
        item.phone.trim().toLowerCase() === normalizedPhone) ||
      item.full_name.trim().toLowerCase() === name.toLowerCase(),
  );
  if (profile) {
    write(
      keys.guestProfiles(propertyCode),
      profiles.map((item) =>
        item.id === profile.id
          ? {
              ...item,
              full_name: name || item.full_name,
              phone: phone.trim() || item.phone,
              id_number: nationalId,
            }
          : item,
      ),
    );
    return;
  }

  write(keys.guestProfiles(propertyCode), [
    {
      id: uid(),
      property_code: propertyCode,
      full_name: name,
      phone: phone.trim() || "Not recorded",
      id_number: nationalId,
      total_stays: 0,
      total_spent: 0,
      preferences: [],
      notes: [],
      blacklist: false,
      vip: false,
      created_at: now(),
    },
    ...profiles,
  ]);
}

const myDept = () => deptForRole(me()?.role);

export function notify(title: string, body: string) {
  toast(title, { description: body });
  const preferences = getAppPreferences(code(), me()?.staff_id ?? me()?.token ?? "");
  if (!preferences.desktopNotifications) return;
  try {
    if (typeof Notification !== "undefined") {
      if (Notification.permission === "granted")
        new Notification(title, { body, icon: "/gilnet-logo.png" });
    }
  } catch (error) {
    console.warn("Could not display desktop notification", error);
  }
}

// ---------- rooms ----------
export const getRooms = () => read<Room[]>(keys.rooms(code()), []);
export function nextRoomNumber(rooms: Room[]) {
  const used = new Set(rooms.map((room) => room.number.trim()));
  const largest = rooms.reduce((max, room) => {
    const number = Number(room.number);
    if (Number.isSafeInteger(number) && number > max) return number;
    return max;
  }, 0);
  let next = largest + 1;
  while (used.has(String(next))) next += 1;
  return String(next);
}
export function addRoom(input: { number: string; type: string; floor: string; price: number }) {
  const session = me();
  if (!can(session?.role, "room_add")) throw new Error("Only Admin or Front Desk can add rooms.");

  const number = input.number.trim();
  const type = input.type.trim();
  const floor = input.floor.trim();
  if (!number || !type || !floor) throw new Error("Room number, type, and floor are required.");
  if (!Number.isFinite(input.price) || input.price < 0)
    throw new Error("Room rate must be a valid non-negative amount.");

  const rooms = getRooms();
  if (rooms.some((room) => room.number.trim().toLowerCase() === number.toLowerCase())) {
    throw new Error(`Room ${number} already exists.`);
  }
  const room: Room = {
    number,
    type,
    floor,
    price: input.price,
    status: "Available",
  };
  queueRoomLayoutChange(session.property_code, {
    number: room.number,
    type: room.type,
    floor: room.floor,
    display_order: rooms.length,
  });
  write(keys.rooms(code()), [...rooms, room]);
  recordActivity("Room added", { roomNumber: number });
  return room;
}
function updateRoom(num: string, patch: Partial<Room>) {
  const rooms = getRooms().map((r) => (r.number === num ? { ...r, ...patch } : r));
  write(keys.rooms(code()), rooms);
  syncInBackground("rooms", { num, ...patch });
}
export function updateRoomDetails(
  num: string,
  input: { type: string; floor: string; price: number },
) {
  const session = me();
  if (!can(session?.role, "room_admin")) throw new Error("Only Admins can edit room details.");

  const type = input.type.trim();
  const floor = input.floor.trim();
  if (!type || !floor) throw new Error("Room type and floor are required.");
  if (!Number.isFinite(input.price) || input.price < 0)
    throw new Error("Room rate must be a valid non-negative amount.");
  const rooms = getRooms();
  const currentRoom = rooms.find((room) => room.number === num);
  if (!currentRoom) throw new Error(`Room ${num} was not found.`);

  queueRoomLayoutChange(session.property_code, {
    number: currentRoom.number,
    type,
    floor,
    display_order: currentRoom.display_order,
  });
  updateRoom(num, { type, floor, price: input.price });
  recordActivity("Room details updated", { roomNumber: num });
}
export function setRoomStatus(num: string, status: RoomStatus) {
  const previousStatus = getRooms().find((room) => room.number === num)?.status;
  const clear =
    status !== "Occupied"
      ? {
          guestName: null,
          checkIn: null,
          checkOut: null,
          reservationId: null,
          pax: null,
          serviced_at: null,
        }
      : {};
  updateRoom(num, { status, ...clear, dnd: false });
  if (previousStatus && previousStatus !== status && status !== "Occupied" && status !== "Dirty") {
    recordActivity(`Room status changed to ${status}`, { roomNumber: num });
  }
}
/** Housekeeping: record that an occupied room was serviced today. */
export function markServiced(room: Room) {
  const today = new Date().toISOString().slice(0, 10);
  updateRoom(room.number, { serviced_at: today });
  postMessage(
    "Front Desk",
    `Room ${room.number} serviced ✔ by ${me()?.user_name ?? "Housekeeping"} - ${VIA}`,
  );
  notify("Room serviced", `Room ${room.number} ✔ · ${VIA}`);
}

// ---------- messages ----------
export function postMessage(
  to: Department,
  text: string,
  extra: Partial<Message> = {},
  opts: { runBot?: boolean } = {},
): Message {
  const s = me();
  const recipientType =
    extra.receiver_type === "individual" || extra.receiver_type === "specific"
      ? "individual"
      : extra.receiver_type === "department"
        ? "department"
        : extra.receiver_type === "all_staffs" || extra.receiver_type === "all"
          ? "all_staffs"
          : to === "All Staff"
            ? "all_staffs"
            : "department";
  const senderId = s?.staff_id ?? s?.token ?? null;
  const receiverId =
    recipientType === "individual"
      ? (extra.receiver_id ?? extra.receiver_staff_id ?? null)
      : recipientType === "department"
        ? (extra.receiver_id ?? to)
        : null;
  const msg: Message = {
    id: uid(),
    property_code: code(),
    from_department: extra.from_department ?? myDept(),
    from_user: extra.from_user ?? s?.user_name ?? "Staff",
    message: text,
    room_number: extra.room_number ?? text.match(/room\s*(\d+)/i)?.[1] ?? null,
    notice_id: null,
    message_type: "chat",
    is_read: false,
    audio_url: null,
    audio_duration: null,
    transcription: null,
    created_at: now(),
    ...extra,
    sender_id: senderId,
    sender_staff_id: senderId,
    recipient_type: recipientType,
    receiver_type: recipientType === "individual" ? "specific" : "all",
    receiver_id: receiverId,
    receiver_staff_id: recipientType === "individual" ? String(receiverId ?? "") || null : null,
    to_department: to,
  };
  const k = keys.messages(code(), to);
  write(k, [...read<Message[]>(k, []), msg]);
  syncInBackground("department_messages", msg);
  if (opts.runBot && shouldEngageAssistant(to, msg.message_type)) {
    const content = msg.message_type === "voice" ? msg.transcription || "" : text;
    setTimeout(() => {
      const reply = processMessage(content, msg.from_department, msg.room_number, {
        voiceSeconds: msg.message_type === "voice" ? msg.audio_duration : null,
      });
      if (reply) botSay(to, reply);
    }, 400);
  }
  return msg;
}

export function postPrivateMessage(
  recipient: { id: string; name: string; department: string },
  text: string,
  extra: Partial<Message> = {},
): Message {
  const s = me();
  if (!s?.staff_id) throw new Error("Sign in with a staff account to send a private message.");
  const msg: Message = {
    id: uid(),
    property_code: code(),
    receiver_staff_name: recipient.name,
    from_department: s.department ?? myDept(),
    to_department: "All Staff",
    from_user: s.user_name,
    message: text,
    room_number: extra.room_number ?? null,
    notice_id: null,
    message_type: "chat",
    is_read: false,
    audio_url: null,
    audio_duration: null,
    transcription: null,
    created_at: now(),
    ...extra,
    sender_id: s.staff_id,
    sender_staff_id: s.staff_id,
    recipient_type: "individual",
    receiver_type: "specific",
    receiver_id: recipient.id,
    receiver_staff_id: recipient.id,
  };
  const k = keys.directMessages(code(), s.staff_id, recipient.id);
  write(k, [...read<Message[]>(k, []), msg]);
  syncInBackground("messages", msg);
  return msg;
}

export function botSay(to: Department, text: string, notice_id: string | null = null) {
  return postMessage(to, `${text} - ${APP_NAME} Bot`, {
    from_user: "GILNET Assistant",
    from_department: "GILNET Assistant",
    message_type: "bot",
    notice_id,
  });
}

export function markDeptRead(dept: Department) {
  const k = keys.messages(code(), dept);
  const list = read<Message[]>(k, []);
  if (list.some((m) => !m.is_read))
    write(
      k,
      list.map((m) => ({ ...m, is_read: true })),
      false,
    );
}

// ---------- notices ----------
export function addNotice(input: {
  id?: string;
  title: string;
  message: string;
  type: NoticeType;
  to_department: Department;
  priority: Priority;
  is_pinned?: boolean;
  expiry_date?: string | null;
  photo?: string | null;
  audio_url?: string | null;
  from_department?: string;
  from_user?: string;
  silent?: boolean;
  suppressChatAlert?: boolean;
  is_check_in_notice?: boolean;
  assistantEngaged?: boolean;
}): Notice {
  const list = read<Notice[]>(keys.notices(code()), []);
  const existing = input.id ? list.find((notice) => notice.id === input.id) : undefined;
  if (existing) return existing;
  const n: Notice = {
    id: input.id ?? uid(),
    number: (list.reduce((m, x) => Math.max(m, x.number || 0), 100) || 100) + 1,
    property_code: code(),
    title: input.title,
    message: input.message,
    type: input.type,
    to_department: input.to_department,
    from_user: input.from_user ?? me()?.user_name ?? "Staff",
    from_department: input.from_department ?? myDept(),
    priority: input.priority,
    is_pinned: !!input.is_pinned,
    is_completed: false,
    completed_by: null,
    completed_photo: null,
    audio_url: input.audio_url ?? null,
    photo: input.photo ?? null,
    expiry_date: input.expiry_date ?? null,
    seen_by: [],
    created_at: now(),
    ...(input.is_check_in_notice ? { is_check_in_notice: true } : {}),
  };
  write(keys.notices(code()), [n, ...list]);
  syncInBackground("notices", n);
  if (!input.suppressChatAlert) {
    postMessage(
      n.to_department,
      `NEW NOTICE: ${n.title} - ${n.message} - Posted by ${n.from_user} - View in Notice Board`,
      { message_type: "notice_alert", notice_id: n.id },
    );
  }
  if (input.assistantEngaged) {
    botSay(
      n.to_department,
      `NEW NOTICE from ${n.from_department}: ${n.title} - Check Notice Board`,
      n.id,
    );
  }
  if (!input.silent) notify(`New notice: ${n.title}`, `${n.to_department} · ${VIA}`);
  return n;
}

export function updateNotice(id: string, patch: Partial<Notice>) {
  const list = read<Notice[]>(keys.notices(code()), []);
  write(
    keys.notices(code()),
    list.map((n) => (n.id === id ? { ...n, ...patch } : n)),
  );
  syncInBackground("notices", { id, ...patch });
}
export function deleteNotice(id: string) {
  write(
    keys.notices(code()),
    read<Notice[]>(keys.notices(code()), []).filter((n) => n.id !== id),
  );
}
export function completeNotice(n: Notice, photo: string | null) {
  updateNotice(n.id, {
    is_completed: true,
    completed_by: me()?.user_name ?? "Staff",
    completed_photo: photo,
  });
  notify("Notice completed", `${n.title} · ${VIA}`);
}

// ---------- reservations ----------
export const getReservations = () => read<Reservation[]>(keys.reservations(code()), []);

export function reservationDateRangesOverlap(
  checkInA: string,
  checkOutA: string,
  checkInB: string,
  checkOutB: string,
) {
  const endDate = (checkIn: string, checkOut: string) => {
    if (checkOut !== checkIn) return checkOut;
    const date = new Date(`${checkOut}T12:00:00`);
    date.setDate(date.getDate() + 1);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  };
  return checkInA < endDate(checkInB, checkOutB) && endDate(checkInA, checkOutA) > checkInB;
}

export function reservationOverlaps(
  roomNumber: string,
  checkIn: string,
  checkOut: string,
  excludedId?: string,
) {
  return getReservations().find(
    (reservation) =>
      reservation.id !== excludedId &&
      reservation.status !== "Cancelled" &&
      reservation.status !== "No-Show" &&
      reservation.status !== "Checked-Out" &&
      roomNumbersMatch(reservation.room_number ?? reservation.preferred_room, roomNumber) &&
      reservationDateRangesOverlap(
        checkIn,
        checkOut,
        reservation.check_in_date,
        reservation.check_out_date,
      ),
  );
}

export function reservationMoveCheckoutDate(reservation: Reservation, checkInDate: string) {
  const stayDays = Math.max(
    0,
    Math.round(
      (Date.parse(`${reservation.check_out_date}T12:00:00Z`) -
        Date.parse(`${reservation.check_in_date}T12:00:00Z`)) /
        86400000,
    ),
  );
  const date = new Date(`${checkInDate}T12:00:00`);
  date.setDate(date.getDate() + stayDays);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function updateRes(id: string, patch: Partial<Reservation>) {
  write(
    keys.reservations(code()),
    getReservations().map((r) => (r.id === id ? { ...r, ...patch } : r)),
  );
  syncInBackground("reservations", { id, ...patch });
}

export function updateReservationGuestDetails(
  reservation: Reservation,
  details: { guest_name: string; phone: string; num_guests: number; notes: string },
) {
  if (reservation.property_code !== code())
    throw new Error("This reservation belongs to another property.");
  if (!getReservations().some((item) => item.id === reservation.id))
    throw new Error("Reservation not found.");
  const guestName = details.guest_name.trim();
  if (!guestName) throw new Error("Enter the guest name.");
  if (!Number.isInteger(details.num_guests) || details.num_guests < 1)
    throw new Error("The number of guests must be at least one.");

  const patch = {
    guest_name: guestName,
    phone: details.phone.trim() || null,
    num_guests: details.num_guests,
    notes: details.notes.trim() || null,
  };
  updateRes(reservation.id, patch);
  const room = getRooms().find((item) => item.reservationId === reservation.id);
  if (room) updateRoom(room.number, { guestName, pax: details.num_guests });
  return { ...reservation, ...patch };
}

export function correctReservationRoomRate(res: Reservation, rate: number, reason: string) {
  const session = me();
  if (!can(session?.role, "frontdesk"))
    throw new Error("Only Front Desk can correct an in-house room rate.");
  if (res.property_code !== code())
    throw new Error("This reservation belongs to another property.");
  const current = getReservations().find((reservation) => reservation.id === res.id);
  if (!current) throw new Error("Reservation not found.");
  if (current.status !== "Confirmed Check-In")
    throw new Error("Only an in-house stay can have its room rate corrected here.");
  if (!Number.isFinite(rate) || rate < 0) throw new Error("Enter a valid non-negative room rate.");
  if (!reason.trim()) throw new Error("Enter a reason for correcting the room rate.");
  const roomNumber = current.room_number ?? current.preferred_room;
  const room = getRooms().find((item) => roomNumbersMatch(item.number, roomNumber));
  if (!room) throw new Error("The in-house guest's room could not be found.");

  const nights =
    current.rate_plan === "Day Rest"
      ? 1
      : nightsBetween(current.check_in_date, current.check_out_date);
  const total = stayTotal(rate, nights, current.payment_method, current.discount ?? 0);
  const paid = reservationPaid(current);
  const combinedPaid = paid + (current.company_amount_paid ?? 0);
  const roomCharges = read<Sale[]>(keys.sales(code()), [])
    .filter((sale) => sale.method === "Room Charge" && sale.reservation_id === current.id)
    .reduce((sum, sale) => sum + sale.total, 0);
  const folioTotal = total + roomCharges;
  const balance = Math.max(0, Math.round((folioTotal - combinedPaid) * 100) / 100);
  const guestTotal = Math.max(0, folioTotal - (current.company_room_bill ? total : 0));
  const correctedAt = now();
  const patch: Partial<Reservation> = {
    rate,
    total_amount: total,
    amount_paid: paid,
    payment_status: balance === 0 ? "Paid" : "Unpaid",
    payment_plan: paymentPlanFor(paid, guestTotal),
    payment_due_date: balance > 0 ? (current.payment_due_date ?? null) : null,
    payment_reason: balance > 0 ? (current.payment_reason ?? null) : null,
    rate_corrected_at: correctedAt,
    rate_corrected_by: session?.user_name ?? "Front Desk",
    rate_correction_reason: reason.trim(),
  };
  updateRes(current.id, patch);
  reconcileRoomChargeSettlements(
    { ...current, ...patch },
    combinedPaid,
    `rate-${current.id}-${correctedAt}`,
  );
  updateRoom(room.number, { price: rate });
  recordActivity(
    `Room rate corrected: K ${current.rate ?? reservationTotal(current)} → K ${rate}; ${reason.trim()}`,
    {
      roomNumber: room.number,
      amount: total - reservationTotal(current),
    },
  );
  notify("Room rate corrected", `${current.guest_name} · ${VIA}`);
  return { ...current, ...patch };
}

export function moveReservation(
  reservation: Reservation,
  roomNumber: string,
  checkInDate: string,
  allowConflict = false,
) {
  if (reservation.property_code !== code())
    throw new Error("This reservation belongs to another property.");
  if (reservation.status !== "Reserved")
    throw new Error("Only reservations that have not checked in can be moved.");
  if (checkInDate < businessDate())
    throw new Error("Tape-chart moves cannot change a reservation to a past date.");
  const room = getRooms().find((item) => item.number === roomNumber);
  if (!room || room.status === "Out of Order")
    throw new Error("Choose a room that is not out of order.");
  if (checkInDate === businessDate() && room.status !== "Available")
    throw new Error("Same-day arrivals can only be moved into a vacant clean room.");

  const checkOutDate = reservationMoveCheckoutDate(reservation, checkInDate);
  const conflict = reservationOverlaps(roomNumber, checkInDate, checkOutDate, reservation.id);
  if (conflict && !allowConflict)
    throw new Error(
      `Room ${roomNumber} has a booking for ${conflict.guest_name} from ${conflict.check_in_date} to ${conflict.check_out_date}. Confirm the conflict warning to continue.`,
    );

  const updated = {
    preferred_room: roomNumber,
    room_number: null,
    check_in_date: checkInDate,
    check_out_date: checkOutDate,
    room_conflict_override: !!conflict,
  };
  updateRes(reservation.id, updated);
  recordActivity(
    `Reservation moved to Room ${roomNumber}${conflict ? ` despite booking conflict with ${conflict.guest_name}` : ""}`,
    {
      roomNumber,
      amount: reservation.total_amount,
    },
  );
  return { ...reservation, ...updated };
}

export function relocateCheckedInGuest(
  reservation: Reservation,
  destinationRoomNumber: string,
  allowConflict = false,
) {
  const propertyCode = code();
  if (reservation.property_code !== propertyCode)
    throw new Error("This reservation belongs to another property.");
  if (!can(me()?.role, "checkin"))
    throw new Error("You do not have permission to relocate a guest.");
  const currentReservation = getReservations().find((item) => item.id === reservation.id);
  if (!currentReservation || currentReservation.property_code !== propertyCode)
    throw new Error("Reservation not found.");
  if (currentReservation.status !== "Confirmed Check-In")
    throw new Error("Only checked-in guests can be relocated.");

  const rooms = getRooms();
  const sourceRoom = rooms.find(
    (room) =>
      room.reservationId === currentReservation.id &&
      room.number === currentReservation.room_number,
  );
  if (!sourceRoom || sourceRoom.status !== "Occupied")
    throw new Error("The guest's current occupied room could not be verified.");

  const destinationRoom = rooms.find((room) => room.number === destinationRoomNumber.trim());
  if (!destinationRoom) throw new Error("Choose a room that exists.");
  if (destinationRoom.number === sourceRoom.number) throw new Error("Choose a different room.");
  if (destinationRoom.status !== "Available" && destinationRoom.status !== "Inspected")
    throw new Error("Choose a vacant, clean room.");

  const today = businessDate();
  if (currentReservation.check_out_date < today)
    throw new Error("The scheduled check-out date has passed; update the stay before relocating.");
  const conflict = reservationOverlaps(
    destinationRoom.number,
    today,
    currentReservation.check_out_date,
    currentReservation.id,
  );
  if (conflict && !allowConflict)
    throw new Error(
      `Room ${destinationRoom.number} has a booking for ${conflict.guest_name} from ${conflict.check_in_date} to ${conflict.check_out_date}. Confirm the conflict warning to continue.`,
    );

  updateRes(currentReservation.id, {
    room_number: destinationRoom.number,
    preferred_room: destinationRoom.number,
    room_conflict_override: !!conflict,
  });
  setRoomStatus(sourceRoom.number, "Dirty");
  updateRoom(destinationRoom.number, {
    status: "Occupied",
    guestName: currentReservation.guest_name,
    checkIn: currentReservation.check_in_date,
    checkOut: currentReservation.check_out_date,
    reservationId: currentReservation.id,
    pax: currentReservation.num_guests,
    serviced_at: null,
    dnd: false,
  });
  addNotice({
    title: `Clean Room ${sourceRoom.number}`,
    message: `Room ${sourceRoom.number} needs cleaning after ${currentReservation.guest_name} moved to Room ${destinationRoom.number}.`,
    type: "Task",
    to_department: "Housekeeping",
    priority: "High",
    silent: true,
  });
  postMessage(
    "Front Desk",
    `${currentReservation.guest_name} was relocated from Room ${sourceRoom.number} to Room ${destinationRoom.number}.${conflict ? ` Room conflict: ${conflict.guest_name} is booked ${conflict.check_in_date} to ${conflict.check_out_date}; Front Desk review is required.` : ""}`,
  );
  notify(
    "Guest relocated",
    `${currentReservation.guest_name} moved to Room ${destinationRoom.number}; Room ${sourceRoom.number} needs cleaning.${conflict ? ` Room conflict with ${conflict.guest_name}; Front Desk review is required.` : ""}`,
  );
  recordActivity(
    `Guest relocated from Room ${sourceRoom.number} to Room ${destinationRoom.number}${conflict ? ` despite booking conflict with ${conflict.guest_name}` : ""}`,
    {
      roomNumber: destinationRoom.number,
    },
  );
  return {
    ...currentReservation,
    room_number: destinationRoom.number,
    preferred_room: destinationRoom.number,
    room_conflict_override: !!conflict,
  };
}

export function swapReservationRooms(
  firstReservation: Reservation,
  secondReservation: Reservation,
) {
  const propertyCode = code();
  if (!can(me()?.role, "checkin")) throw new Error("You do not have permission to swap rooms.");
  if (firstReservation.id === secondReservation.id)
    throw new Error("Choose two different bookings or guests.");
  if (
    firstReservation.property_code !== propertyCode ||
    secondReservation.property_code !== propertyCode
  )
    throw new Error("Both reservations must belong to this property.");

  const reservations = getReservations();
  const first = reservations.find((item) => item.id === firstReservation.id);
  const second = reservations.find((item) => item.id === secondReservation.id);
  if (!first || !second) throw new Error("One of the reservations could not be found.");
  const swappableStatuses = ["Reserved", "Confirmed Check-In"];
  if (!swappableStatuses.includes(first.status) || !swappableStatuses.includes(second.status))
    throw new Error("Only reserved bookings and checked-in guests can swap rooms.");

  const firstRoomNumber = first.room_number ?? first.preferred_room;
  const secondRoomNumber = second.room_number ?? second.preferred_room;
  if (!firstRoomNumber || !secondRoomNumber)
    throw new Error("Both bookings must have an assigned room before they can be swapped.");
  if (firstRoomNumber === secondRoomNumber)
    throw new Error("These bookings are already assigned to the same room.");

  const rooms = getRooms();
  const firstRoom = rooms.find((room) => room.number === firstRoomNumber);
  const secondRoom = rooms.find((room) => room.number === secondRoomNumber);
  if (!firstRoom || !secondRoom) throw new Error("One of the assigned rooms no longer exists.");
  if (firstRoom.status === "Out of Order" || secondRoom.status === "Out of Order")
    throw new Error("Rooms marked Out of Order cannot be swapped.");

  const firstIsCheckedIn = first.status === "Confirmed Check-In";
  const secondIsCheckedIn = second.status === "Confirmed Check-In";
  if (
    (firstIsCheckedIn &&
      (firstRoom.status !== "Occupied" || firstRoom.reservationId !== first.id)) ||
    (secondIsCheckedIn &&
      (secondRoom.status !== "Occupied" || secondRoom.reservationId !== second.id))
  )
    throw new Error("A checked-in guest's current room could not be verified.");

  if (firstIsCheckedIn !== secondIsCheckedIn) {
    const destinationForCheckedIn = firstIsCheckedIn ? secondRoom : firstRoom;
    if (
      destinationForCheckedIn.status !== "Available" &&
      destinationForCheckedIn.status !== "Inspected"
    )
      throw new Error("A checked-in guest can only move into a vacant, clean room.");
  }

  const today = businessDate();
  const intervalFor = (reservation: Reservation) => {
    if (reservation.check_out_date < today)
      throw new Error(`${reservation.guest_name}'s scheduled check-out date has passed.`);
    return {
      start: reservation.check_in_date < today ? today : reservation.check_in_date,
      end: reservation.check_out_date,
    };
  };
  const firstInterval = intervalFor(first);
  const secondInterval = intervalFor(second);
  const swappedIds = new Set([first.id, second.id]);
  const conflictFor = (roomNumber: string, start: string, end: string) =>
    reservations.find(
      (reservation) =>
        !swappedIds.has(reservation.id) &&
        reservation.status !== "Cancelled" &&
        reservation.status !== "No-Show" &&
        (reservation.room_number ?? reservation.preferred_room) === roomNumber &&
        reservationDateRangesOverlap(
          start,
          end,
          reservation.check_in_date,
          reservation.check_out_date,
        ),
    );
  const firstConflict = conflictFor(secondRoom.number, firstInterval.start, firstInterval.end);
  if (firstConflict)
    throw new Error(`Room ${secondRoom.number} has another booking during the first stay.`);
  const secondConflict = conflictFor(firstRoom.number, secondInterval.start, secondInterval.end);
  if (secondConflict)
    throw new Error(`Room ${firstRoom.number} has another booking during the second stay.`);

  for (const room of [firstRoom, secondRoom]) {
    if (room.status === "Occupied" && !swappedIds.has(room.reservationId ?? "")) {
      const occupant = reservations.find((reservation) => reservation.id === room.reservationId);
      if (!occupant || occupant.status !== "Confirmed Check-In")
        throw new Error(
          `Room ${room.number} is occupied by a guest whose stay cannot be verified.`,
        );
    }
  }

  const firstPatch =
    first.status === "Confirmed Check-In"
      ? { room_number: secondRoom.number, preferred_room: secondRoom.number }
      : { room_number: null, preferred_room: secondRoom.number };
  const secondPatch =
    second.status === "Confirmed Check-In"
      ? { room_number: firstRoom.number, preferred_room: firstRoom.number }
      : { room_number: null, preferred_room: firstRoom.number };
  updateRes(first.id, firstPatch);
  updateRes(second.id, secondPatch);

  if (firstIsCheckedIn && secondIsCheckedIn) {
    updateRoom(firstRoom.number, {
      status: "Occupied",
      guestName: second.guest_name,
      checkIn: second.check_in_date,
      checkOut: second.check_out_date,
      reservationId: second.id,
      pax: second.num_guests,
      dnd: false,
    });
    updateRoom(secondRoom.number, {
      status: "Occupied",
      guestName: first.guest_name,
      checkIn: first.check_in_date,
      checkOut: first.check_out_date,
      reservationId: first.id,
      pax: first.num_guests,
      dnd: false,
    });
  } else if (firstIsCheckedIn || secondIsCheckedIn) {
    const checkedIn = firstIsCheckedIn ? first : second;
    const sourceRoom = firstIsCheckedIn ? firstRoom : secondRoom;
    const destinationRoom = firstIsCheckedIn ? secondRoom : firstRoom;
    setRoomStatus(sourceRoom.number, "Dirty");
    updateRoom(destinationRoom.number, {
      status: "Occupied",
      guestName: checkedIn.guest_name,
      checkIn: checkedIn.check_in_date,
      checkOut: checkedIn.check_out_date,
      reservationId: checkedIn.id,
      pax: checkedIn.num_guests,
      serviced_at: null,
      dnd: false,
    });
    addNotice({
      title: `Clean Room ${sourceRoom.number}`,
      message: `Room ${sourceRoom.number} needs cleaning after ${checkedIn.guest_name} swapped to Room ${destinationRoom.number}.`,
      type: "Task",
      to_department: "Housekeeping",
      priority: "High",
      silent: true,
    });
  }

  const action = `Room swap: ${first.guest_name} (Room ${firstRoom.number}) ↔ ${second.guest_name} (Room ${secondRoom.number})`;
  recordActivity(action, { roomNumber: firstRoom.number });
  notify("Room swap completed", `${first.guest_name} and ${second.guest_name} exchanged rooms.`);
  return {
    first: { ...first, ...firstPatch },
    second: { ...second, ...secondPatch },
  };
}

export function addReservation(input: {
  guest_name: string;
  id_number?: string | null;
  check_in_date: string;
  check_out_date: string;
  check_out_time?: string;
  num_guests: number;
  phone?: string | null;
  rate?: number;
  total_amount: number;
  preferred_room: string | null;
  payment_plan?: "Full" | "Partial" | "Pay Later";
  amount_paid?: number;
  payment_due_date?: string | null;
  payment_reason?: string | null;
  payment_method?: string;
  receipt_no?: string | null;
  booking_source?: BookingSource;
  rate_plan?: Reservation["rate_plan"];
  company_name?: string | null;
  company_room_bill?: boolean;
  breakfast_included?: boolean;
}) {
  const paymentPlan = input.payment_plan ?? "Pay Later";
  const amountPaid = input.amount_paid ?? 0;
  if (
    !Number.isFinite(input.total_amount) ||
    input.total_amount < 0 ||
    !Number.isFinite(amountPaid) ||
    amountPaid < 0 ||
    amountPaid > input.total_amount
  ) {
    throw new Error("Enter valid non-negative reservation and payment amounts.");
  }
  const dayRest = input.rate_plan === "Day Rest";
  if (
    input.check_out_date < input.check_in_date ||
    (input.check_out_date === input.check_in_date && !dayRest) ||
    (dayRest && input.check_out_date !== input.check_in_date)
  ) {
    throw new Error("Day Rest bookings must be same-day; other stays need a later check-out.");
  }
  if (input.company_room_bill && !input.company_name?.trim())
    throw new Error("Enter the company name for company room billing.");
  if (
    input.preferred_room &&
    reservationOverlaps(input.preferred_room, input.check_in_date, input.check_out_date)
  ) {
    throw new Error(
      `Room ${input.preferred_room} already has a booking from ${input.check_in_date} to ${input.check_out_date}.`,
    );
  }
  const balance = Math.max(0, input.total_amount - amountPaid);
  if (balance > 0 && (!input.payment_due_date || !input.payment_reason?.trim())) {
    throw new Error("Enter a payment due date and reason for the outstanding balance.");
  }
  if (
    paymentPlan !== paymentPlanFor(amountPaid, input.total_amount) ||
    amountPaid < 0 ||
    amountPaid > input.total_amount
  ) {
    throw new Error("The payment plan and amount paid do not match the reservation total.");
  }
  const receiptNo = amountPaid > 0 ? paymentInvoiceNo(code(), input.receipt_no) : null;
  const r: Reservation = {
    id: uid(),
    property_code: code(),
    guest_name: input.guest_name,
    room_number: null,
    preferred_room: input.preferred_room,
    check_in_date: input.check_in_date,
    check_out_date: input.check_out_date,
    check_out_time: input.check_out_time ?? "11:00",
    booking_source: input.booking_source ?? "Phone",
    num_guests: input.num_guests,
    status: "Reserved",
    payment_status: balance === 0 ? "Paid" : "Unpaid",
    total_amount: input.total_amount,
    payment_plan: paymentPlan,
    amount_paid: amountPaid,
    phone: input.phone?.trim() || null,
    payment_method: amountPaid > 0 ? (input.payment_method ?? "Cash") : null,
    rate_plan: input.rate_plan ?? "Standard Nightly",
    ...(input.rate != null ? { rate: input.rate } : {}),
    company_name: input.company_room_bill ? (input.company_name?.trim() ?? null) : null,
    company_room_bill: input.company_room_bill ?? false,
    company_amount_paid: 0,
    breakfast_included: input.breakfast_included ?? false,
    receipt_no: receiptNo,
    payment_due_date: balance > 0 ? (input.payment_due_date ?? null) : null,
    payment_reason: balance > 0 ? (input.payment_reason?.trim() ?? null) : null,
    confirmed_by: null,
    confirmed_at: null,
    cancellation_reason: null,
    noShowReason: null,
    noShowFee: null,
    noShowAt: null,
    created_at: now(),
  };
  if (amountPaid > 0) assertRoomReservationPaymentAllowed(code(), r);
  write(keys.reservations(code()), [r, ...getReservations()]);
  saveRegisteredGuestId(r.guest_name, r.phone ?? "", input.id_number);
  if (amountPaid > 0 && receiptNo) {
    createPaymentRecord(
      r,
      amountPaid,
      input.payment_method ?? "Cash",
      receiptNo!,
      input.total_amount,
      input.total_amount,
      balance,
    );
  }
  syncInBackground("reservations", r);
  notify("Reservation added", `${r.guest_name} · ${r.check_in_date} · ${VIA}`);
  recordActivity("Reservation added", { roomNumber: r.preferred_room });
  return r;
}

export function walkInCheckIn(input: {
  guest_name: string;
  phone: string;
  room_number: string;
  pax: number;
  check_in_date: string;
  check_out_date: string;
  check_out_time: string;
  rate: number;
  discount?: number;
  rate_plan?: Reservation["rate_plan"];
  company_name?: string | null;
  company_room_bill?: boolean;
  breakfast_included?: boolean;
  check_in_time?: string;
  amount_paid: number;
  payment_plan: "Full" | "Partial" | "Pay Later";
  payment_due_date: string;
  payment_reason: string;
  payment_method: string;
  receipt_no: string;
  notes: string;
}) {
  const room = getRooms().find((r) => r.number === input.room_number);
  if (!room || room.status !== "Available") throw new Error("Select a vacant room.");
  const dayRest = input.rate_plan === "Day Rest";
  if (
    input.check_out_date < input.check_in_date ||
    (input.check_out_date === input.check_in_date && !dayRest) ||
    (dayRest && input.check_out_date !== input.check_in_date)
  )
    throw new Error("Day Rest bookings must be same-day; other stays need a later check-out.");
  if (input.company_room_bill && !input.company_name?.trim())
    throw new Error("Enter the company name for company room billing.");
  if (input.company_room_bill && input.payment_method === "Complimentary")
    throw new Error("A complimentary stay cannot also be company billed.");
  if (reservationOverlaps(input.room_number, input.check_in_date, input.check_out_date)) {
    throw new Error(`Room ${input.room_number} is already booked for those dates.`);
  }
  if (!/^\d{2}:\d{2}$/.test(input.check_out_time))
    throw new Error("Enter a valid scheduled check-out time.");
  if (
    dayRest &&
    (!input.check_in_time ||
      !/^\d{2}:\d{2}$/.test(input.check_in_time) ||
      input.check_out_time <= input.check_in_time)
  )
    throw new Error("Enter a valid same-day Day Rest check-in and check-out time.");
  if (!Number.isFinite(input.rate) || input.rate < 0)
    throw new Error("Enter a valid non-negative room rate.");
  const discount = input.discount ?? 0;
  const nights = nightsBetween(input.check_in_date, input.check_out_date);
  if (!Number.isFinite(discount) || discount < 0 || discount > input.rate * nights)
    throw new Error("Discount must be between zero and the full room rate.");
  const total = stayTotal(input.rate, nights, input.payment_method, discount);
  const paid = input.payment_method === "Complimentary" ? 0 : input.amount_paid;
  const balance = Math.max(0, total - paid);
  if (!Number.isFinite(paid) || paid < 0 || paid > total) {
    throw new Error("Amount paid must be between zero and the total.");
  }
  if (input.payment_plan !== paymentPlanFor(paid, total)) {
    throw new Error("The payment plan does not match the amount paid.");
  }
  if (balance > 0 && (!input.payment_due_date || !input.payment_reason.trim())) {
    throw new Error("Enter a payment due date and reason for the outstanding balance.");
  }
  const r: Reservation = {
    id: uid(),
    property_code: code(),
    guest_name: input.guest_name,
    room_number: null,
    preferred_room: input.room_number,
    check_in_date: input.check_in_date,
    check_out_date: input.check_out_date,
    check_out_time: input.check_out_time,
    check_in_time: input.check_in_time ?? null,
    num_guests: input.pax,
    status: "Reserved",
    payment_status: balance === 0 ? "Paid" : "Unpaid",
    total_amount: total,
    payment_plan: input.payment_plan,
    rate_plan: input.rate_plan ?? "Standard Nightly",
    company_name: input.company_room_bill ? (input.company_name?.trim() ?? null) : null,
    company_room_bill: input.company_room_bill ?? false,
    company_amount_paid: 0,
    breakfast_included: input.breakfast_included ?? false,
    payment_due_date: balance > 0 ? input.payment_due_date : null,
    payment_reason: balance > 0 ? input.payment_reason.trim() : null,
    confirmed_by: null,
    confirmed_at: null,
    cancellation_reason: null,
    noShowReason: null,
    noShowFee: null,
    noShowAt: null,
    created_at: now(),
    booking_source: "Walk-in",
    phone: input.phone || null,
    rate: input.rate,
    amount_paid: paid,
    payment_method: input.payment_method,
    receipt_no: input.receipt_no || null,
    notes: input.notes || null,
    discount,
  };
  if (paid > 0) assertRoomReservationPaymentAllowed(code(), r);
  const invoiceNo = paid > 0 ? paymentInvoiceNo(code(), input.receipt_no) : null;
  if (invoiceNo) r.receipt_no = invoiceNo;
  write(keys.reservations(code()), [r, ...getReservations()]);
  if (paid > 0 && invoiceNo) {
    createPaymentRecord(r, paid, input.payment_method, invoiceNo, total, total, balance);
  }
  confirmCheckIn(r, input.room_number);
  return r;
}

export function addReservationGroup(input: {
  group_name: string;
  guest_name?: string;
  id_number?: string | null;
  phone: string;
  check_in_date: string;
  check_out_date: string;
  check_out_time?: string;
  num_guests: number;
  rooms: Array<{ room_number: string; total_amount: number; rate?: number }>;
  amount_paid?: number;
  payment_method?: string;
  receipt_no?: string | null;
  payment_due_date?: string | null;
  payment_reason?: string | null;
  booking_source?: BookingSource;
  team_members?: TeamMember[];
  rate_plan?: Reservation["rate_plan"];
  company_name?: string | null;
  company_room_bill?: boolean;
  breakfast_included?: boolean;
}) {
  const groupName = input.group_name.trim();
  const guestName = (input.guest_name ?? groupName).trim();
  const rooms = input.rooms;
  if (!groupName || !guestName) throw new Error("Enter the group and guest name.");
  if (!input.phone.trim()) throw new Error("Enter a contact phone number for the group.");
  if (rooms.length < 2) throw new Error("Select at least two rooms for a group booking.");
  if (new Set(rooms.map((room) => room.room_number)).size !== rooms.length)
    throw new Error("A room can only be selected once.");
  const dayRest = input.rate_plan === "Day Rest";
  if (
    input.check_out_date < input.check_in_date ||
    (input.check_out_date === input.check_in_date && !dayRest) ||
    (dayRest && input.check_out_date !== input.check_in_date)
  )
    throw new Error("Day Rest bookings must be same-day; other stays need a later check-out.");
  if (input.company_room_bill && !input.company_name?.trim())
    throw new Error("Enter the company name for company room billing.");
  if (!Number.isInteger(input.num_guests) || input.num_guests < 1)
    throw new Error("The number of guests must be at least one.");
  if (input.num_guests < rooms.length)
    throw new Error("A group booking needs at least one guest for each selected room.");
  if (
    input.team_members?.some(
      (member) =>
        !member.name.trim() ||
        !member.room_number ||
        !rooms.some((room) => room.room_number === member.room_number),
    )
  )
    throw new Error("Every team member needs a name and a selected room.");
  if (
    input.team_members &&
    rooms.some(
      (room) => !input.team_members?.some((member) => member.room_number === room.room_number),
    )
  )
    throw new Error("Assign at least one team member to each selected room.");
  const availableRooms = getRooms();
  for (const room of rooms) {
    if (!availableRooms.some((item) => item.number === room.room_number))
      throw new Error(`Room ${room.room_number} was not found.`);
    if (!Number.isFinite(room.total_amount) || room.total_amount < 0)
      throw new Error("Enter a valid non-negative amount for every room.");
    if (reservationOverlaps(room.room_number, input.check_in_date, input.check_out_date))
      throw new Error(`Room ${room.room_number} is already booked for those dates.`);
  }
  const groupTotal =
    Math.round(rooms.reduce((sum, room) => sum + room.total_amount, 0) * 100) / 100;
  const amountPaid = input.amount_paid ?? 0;
  if (!Number.isFinite(amountPaid) || amountPaid < 0 || amountPaid > groupTotal)
    throw new Error("Group payment must be between zero and the combined room total.");
  const balance = Math.round((groupTotal - amountPaid) * 100) / 100;
  if (balance > 0 && (!input.payment_due_date || !input.payment_reason?.trim()))
    throw new Error("Enter a payment due date and reason for the outstanding group balance.");
  const groupId = uid();
  const invoiceNo = amountPaid > 0 ? paymentInvoiceNo(code(), input.receipt_no) : null;
  let remainingPaid = amountPaid;
  let remainingGuests = input.num_guests;
  const created = rooms.map((room, index) => {
    const paidForRoom = Math.min(room.total_amount, remainingPaid);
    remainingPaid = Math.round((remainingPaid - paidForRoom) * 100) / 100;
    const roomBalance = Math.round((room.total_amount - paidForRoom) * 100) / 100;
    const assignedMembers = input.team_members?.filter(
      (member) => member.room_number === room.room_number,
    );
    const guestsLeft = rooms.length - index;
    const guestsForRoom = assignedMembers?.length
      ? assignedMembers.length
      : Math.min(remainingGuests, Math.ceil(remainingGuests / guestsLeft));
    remainingGuests = Math.max(0, remainingGuests - guestsForRoom);
    return {
      id: uid(),
      property_code: code(),
      guest_name: guestName,
      phone: input.phone.trim(),
      room_number: null,
      preferred_room: room.room_number,
      check_in_date: input.check_in_date,
      check_out_date: input.check_out_date,
      check_out_time: input.check_out_time ?? "11:00",
      booking_source: input.booking_source ?? "Phone",
      num_guests: guestsForRoom,
      status: "Reserved" as const,
      payment_status: roomBalance === 0 ? "Paid" : "Unpaid",
      total_amount: room.total_amount,
      ...(room.rate != null ? { rate: room.rate } : {}),
      rate_plan: input.rate_plan ?? "Group",
      company_name: input.company_room_bill ? (input.company_name?.trim() ?? null) : null,
      company_room_bill: input.company_room_bill ?? false,
      company_amount_paid: 0,
      breakfast_included: input.breakfast_included ?? false,
      payment_plan: paymentPlanFor(paidForRoom, room.total_amount),
      amount_paid: paidForRoom,
      payment_method: amountPaid > 0 ? (input.payment_method ?? "Cash") : null,
      receipt_no: invoiceNo,
      payment_due_date: roomBalance > 0 ? (input.payment_due_date ?? null) : null,
      payment_reason: roomBalance > 0 ? (input.payment_reason?.trim() ?? null) : null,
      confirmed_by: null,
      confirmed_at: null,
      cancellation_reason: null,
      noShowReason: null,
      noShowFee: null,
      noShowAt: null,
      created_at: now(),
      group_id: groupId,
      group_name: groupName,
      ...(assignedMembers?.length ? { team_members: assignedMembers } : {}),
    } satisfies Reservation;
  });
  if (amountPaid > 0) {
    const firstReservation = created[0];
    if (!firstReservation) throw new Error("The group booking could not be created.");
    assertRoomReservationPaymentAllowed(code(), firstReservation);
  }
  write(keys.reservations(code()), [...created, ...getReservations()]);
  saveRegisteredGuestId(guestName, input.phone, input.id_number);
  if (amountPaid > 0 && invoiceNo) {
    const firstReservation = created[0];
    if (!firstReservation) throw new Error("The group booking could not be created.");
    createPaymentRecord(
      firstReservation,
      amountPaid,
      input.payment_method ?? "Cash",
      invoiceNo,
      groupTotal,
      groupTotal,
      balance,
      {
        group_id: groupId,
        group_name: groupName,
        reservation_ids: created.map((reservation) => reservation.id),
        room_numbers: rooms.map((room) => room.room_number),
        accommodation_total: groupTotal,
      },
    );
  }
  for (const reservation of created) syncInBackground("reservations", reservation);
  notify("Group booking added", `${groupName} · ${rooms.length} rooms · ${VIA}`);
  recordActivity("Group booking added", { amount: groupTotal });
  return created;
}

export function confirmCheckInGroup(groupId: string) {
  const group = getReservations().filter((reservation) => reservation.group_id === groupId);
  if (group.length < 2) throw new Error("The group booking could not be found.");
  if (group.some((reservation) => reservation.status !== "Reserved"))
    throw new Error("All rooms in the group must be reserved before group check-in.");
  const rooms = getRooms();
  for (const reservation of group) {
    const roomNumber = reservation.preferred_room;
    const room = rooms.find((item) => item.number === roomNumber);
    if (!roomNumber || !room || room.status !== "Available")
      throw new Error(`Room ${roomNumber ?? ""} is not available for check-in.`);
    const conflict = reservationOverlaps(
      roomNumber,
      reservation.check_in_date,
      reservation.check_out_date,
      reservation.id,
    );
    if (conflict) throw new Error(`Room ${roomNumber} is booked for those dates.`);
  }
  for (const reservation of group) {
    const roomNumber = reservation.preferred_room;
    if (roomNumber) confirmCheckIn(reservation, roomNumber);
  }
  return group;
}

export function walkInTeamCheckIn(input: {
  group_name: string;
  phone: string;
  check_in_date: string;
  check_out_date: string;
  check_out_time: string;
  num_guests: number;
  rooms: Array<{ room_number: string; rate: number }>;
  amount_paid: number;
  payment_method: string;
  receipt_no: string;
  payment_due_date: string;
  payment_reason: string;
  team_members: TeamMember[];
}) {
  if (!input.team_members.length || !input.team_members.some((member) => member.isLeader))
    throw new Error("Add the team members and mark at least one team leader.");
  if (input.team_members.some((member) => !member.name.trim() || !member.title.trim()))
    throw new Error("Enter a name and role for every team member.");
  const availableRooms = getRooms();
  const stayRooms = input.rooms.map(({ room_number, rate }) => {
    const room = availableRooms.find((item) => item.number === room_number);
    if (!room || room.status !== "Available") throw new Error(`Room ${room_number} is not vacant.`);
    if (!Number.isFinite(rate) || rate < 0)
      throw new Error(`Enter a valid rate for room ${room_number}.`);
    return {
      room_number,
      total_amount: stayTotal(
        rate,
        nightsBetween(input.check_in_date, input.check_out_date),
        input.payment_method,
      ),
      rate,
    };
  });
  if (input.payment_method === "Complimentary" && input.amount_paid !== 0)
    throw new Error("Complimentary group stays cannot have a payment.");
  const reservations = addReservationGroup({
    group_name: input.group_name,
    phone: input.phone,
    check_in_date: input.check_in_date,
    check_out_date: input.check_out_date,
    check_out_time: input.check_out_time,
    num_guests: input.num_guests,
    rooms: stayRooms,
    amount_paid: input.amount_paid,
    payment_method: input.payment_method,
    receipt_no: input.receipt_no,
    payment_due_date: input.payment_due_date,
    payment_reason: input.payment_reason,
    team_members: input.team_members,
    booking_source: "Walk-in",
  });
  const firstReservation = reservations[0];
  if (!firstReservation?.group_id) throw new Error("The group check-in could not be completed.");
  confirmCheckInGroup(firstReservation.group_id);
  return reservations;
}

export function recordCompanyPayment(
  reservations: Reservation[],
  amount: number,
  method: string,
  receipt: string,
  options: {
    payment_due_date?: string;
    payment_reason?: string;
    audit_replacement_for?: string;
    late_entry?: { order_date: string; payment_date: string };
  } = {},
) {
  const session = me();
  const billable = reservations.filter((reservation) => reservation.company_room_bill);
  if (!session || !can(session.role, "frontdesk"))
    throw new Error("Front Desk or management must record company payments.");
  if (!billable.length) throw new Error("No company accommodation bill was found.");
  if (
    billable.some(
      (reservation) =>
        reservation.property_code !== session.property_code || !reservation.company_name?.trim(),
    )
  )
    throw new Error("Company billing details are incomplete.");
  if (!Number.isFinite(amount) || amount <= 0)
    throw new Error("Enter a valid company payment amount greater than zero.");

  const companyTotal = billable.reduce(
    (sum, reservation) => sum + reservationTotal(reservation),
    0,
  );
  const companyPaid = billable.reduce(
    (sum, reservation) => sum + (reservation.company_amount_paid ?? 0),
    0,
  );
  const due = Math.max(0, Math.round((companyTotal - companyPaid) * 100) / 100);
  if (amount > due) throw new Error("Company payment cannot exceed the outstanding company bill.");
  if (
    (amount < due || options.payment_due_date || options.payment_reason) &&
    (!options.payment_due_date || !options.payment_reason?.trim())
  )
    throw new Error("Enter a due date and reason for the outstanding company balance.");
  const firstReservation = billable[0];
  if (!firstReservation) throw new Error("No company accommodation bill was found.");
  const replacementDetails = nightAuditReplacementDetails(
    options.audit_replacement_for,
    firstReservation,
  );
  const lateEntry = options.late_entry
    ? prepareLatePaymentEntry(
        billable,
        options.late_entry.order_date,
        options.late_entry.payment_date,
      )
    : undefined;
  if (!lateEntry) assertRoomReservationPaymentAllowed(session.property_code, firstReservation);
  const companyName = billable[0]?.company_name?.trim() ?? "";
  if (new Set(billable.map((reservation) => reservation.company_name?.trim())).size > 1)
    throw new Error("Settle company bills separately when a group has multiple companies.");
  const invoiceNo = paymentInvoiceNo(session.property_code, receipt);
  let remaining = amount;
  for (const reservation of billable) {
    if (remaining <= 0) break;
    const reservationDue = Math.max(
      0,
      reservationTotal(reservation) - (reservation.company_amount_paid ?? 0),
    );
    const paidForReservation = Math.min(remaining, reservationDue);
    if (paidForReservation <= 0) continue;
    updateRes(reservation.id, {
      company_amount_paid:
        Math.round(((reservation.company_amount_paid ?? 0) + paidForReservation) * 100) / 100,
      ...(options.payment_due_date || options.payment_reason
        ? {
            payment_due_date: options.payment_due_date ?? null,
            payment_reason: options.payment_reason?.trim() ?? null,
          }
        : {}),
    });
    remaining = Math.round((remaining - paidForReservation) * 100) / 100;
  }

  const groupId = firstReservation.group_id ?? undefined;
  const payment = createPaymentRecord(
    firstReservation,
    amount,
    method,
    invoiceNo,
    companyTotal,
    due,
    Math.max(0, due - amount),
    {
      billing_party: "Company",
      company_name: companyName,
      ...replacementDetails,
      ...(groupId
        ? {
            group_id: groupId,
            group_name: firstReservation.group_name ?? companyName,
            reservation_ids: billable.map((reservation) => reservation.id),
            room_numbers: billable.map(
              (reservation) => reservation.room_number ?? reservation.preferred_room ?? "",
            ),
            accommodation_total: companyTotal,
          }
        : {}),
    },
    lateEntry,
  );
  if (lateEntry) updateClosedAuditForLatePayment(payment);
  recordActivity(`Company accommodation payment recorded: ${companyName}`, {
    roomNumber: firstReservation.room_number ?? firstReservation.preferred_room,
    amount,
  });
  return payment;
}

/** Adds a payment to a stay and refreshes its paid status. */
export function recordPayment(
  res: Reservation,
  amount: number,
  method: string,
  receipt: string,
  options: {
    total: number;
    payment_due_date?: string;
    payment_reason?: string;
    audit_replacement_for?: string;
    late_entry?: { order_date: string; payment_date: string };
  },
): PaymentRecord {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Enter a valid payment amount greater than zero.");
  }
  if (!Number.isFinite(options.total) || options.total < 0) {
    throw new Error("The folio total is invalid; refresh the guest record and try again.");
  }
  const replacementDetails = nightAuditReplacementDetails(options.audit_replacement_for, res);
  const previousPaid = reservationPaid(res);
  const companyRoomTotal = res.company_room_bill ? reservationTotal(res) : 0;
  const guestTotal = Math.max(0, options.total - companyRoomTotal);
  const guestBalance = Math.max(0, Math.round((guestTotal - previousPaid) * 100) / 100);
  if (amount > guestBalance)
    throw new Error("Guest payment cannot exceed the guest's outstanding folio balance.");
  const paid = Math.round((previousPaid + amount) * 100) / 100;
  const combinedPaid = paid + (res.company_amount_paid ?? 0);
  const balance = Math.max(0, Math.round((options.total - combinedPaid) * 100) / 100);
  if (balance > 0 && (!options.payment_due_date || !options.payment_reason?.trim())) {
    throw new Error("Enter a payment due date and reason for the outstanding balance.");
  }
  const lateEntry = options.late_entry
    ? prepareLatePaymentEntry([res], options.late_entry.order_date, options.late_entry.payment_date)
    : undefined;
  if (!lateEntry) assertRoomReservationPaymentAllowed(res.property_code || code(), res);
  const invoiceNo = paymentInvoiceNo(res.property_code || code(), receipt);
  updateRes(res.id, {
    amount_paid: paid,
    payment_method: method,
    receipt_no: invoiceNo,
    payment_status: balance === 0 ? "Paid" : "Unpaid",
    payment_plan: paymentPlanFor(paid, guestTotal),
    payment_due_date: balance > 0 ? (options.payment_due_date ?? null) : null,
    payment_reason: balance > 0 ? (options.payment_reason?.trim() ?? null) : null,
  });
  const payment = createPaymentRecord(
    res,
    amount,
    method,
    invoiceNo,
    options.total,
    Math.max(
      0,
      Math.round((options.total - previousPaid - (res.company_amount_paid ?? 0)) * 100) / 100,
    ),
    balance,
    replacementDetails,
    lateEntry,
  );
  if (lateEntry) updateClosedAuditForLatePayment(payment);
  settleRoomCharges(
    res,
    previousPaid + (res.company_amount_paid ?? 0),
    paid + (res.company_amount_paid ?? 0),
    invoiceNo,
    payment.date,
  );
  notify("Payment recorded", `${res.guest_name} · K ${amount.toFixed(2)} · ${VIA}`);
  recordActivity("Payment recorded", { roomNumber: res.room_number, amount });
  return payment;
}

function nightAuditReplacementDetails(
  originalPaymentId: string | undefined,
  reservation: Reservation,
): Pick<PaymentRecord, "audit_verified_at" | "audit_verified_by" | "audit_replacement_for"> {
  if (!originalPaymentId) return {};
  const session = me();
  if (!session || !can(session.role, "night_audit"))
    throw new Error("Night Audit access is required to replace a false payment.");

  const propertyCode = reservation.property_code || session.property_code;
  if (propertyCode !== session.property_code)
    throw new Error("The replacement payment belongs to a different property.");
  const payments = read<PaymentRecord[]>(keys.payments(propertyCode), []);
  const original = payments.find((payment) => payment.id === originalPaymentId);
  if (!original) throw new Error("The false payment could not be found; refresh and try again.");
  if (original.property_code !== propertyCode)
    throw new Error("The false payment belongs to a different property.");
  if (
    original.group_id ||
    (original.reservation_ids?.length ?? 0) > 1 ||
    (original.reservation_id ?? original.guest_id) !== reservation.id
  )
    throw new Error("The replacement payment must belong to the same individual room stay.");
  if (
    !payments.some(
      (payment) => payment.correction_type === "void" && payment.correction_of === original.id,
    )
  )
    throw new Error("Void the false payment before adding its true replacement.");
  if (payments.some((payment) => payment.audit_replacement_for === original.id))
    throw new Error("A true replacement payment has already been added.");

  return {
    audit_replacement_for: original.id,
    audit_verified_at: now(),
    audit_verified_by: session.user_name,
  };
}

export function confirmNightAuditPayment(paymentId: string) {
  const session = me();
  if (!session || !can(session.role, "night_audit"))
    throw new Error("Night Audit access is required to confirm a payment.");

  const propertyCode = session.property_code;
  const payments = read<PaymentRecord[]>(keys.payments(propertyCode), []);
  const original = payments.find((payment) => payment.id === paymentId);
  if (!original) throw new Error("Payment not found; refresh and try again.");
  if (original.property_code !== propertyCode)
    throw new Error("This payment belongs to a different property.");
  if (original.audit_verified_at) return original;
  if (
    original.correction_type ||
    original.correction_of ||
    payments.some((payment) => payment.correction_of === original.id)
  )
    throw new Error("This payment has already been corrected and cannot be confirmed.");
  if (
    !Number.isFinite(original.amount) ||
    original.amount <= 0 ||
    ["Complimentary", "Pending"].includes(original.method)
  )
    throw new Error("Only positive received payments can be confirmed as true.");
  assertFinancialDateOpen(propertyCode, original.date);

  const verified: PaymentRecord = {
    ...original,
    audit_verified_at: now(),
    audit_verified_by: session.user_name,
  };
  write(
    keys.payments(propertyCode),
    payments.map((payment) => (payment.id === original.id ? verified : payment)),
  );
  recordActivity("Night Audit payment confirmed as genuine", {
    roomNumber: original.room_number,
    amount: original.amount,
    invoice: original.invoice_no ?? original.reference,
  });
  return verified;
}

/** Reverses a guest payment from one individual folio and reapplies it to another. */
export function correctMisappliedPayment(
  paymentId: string,
  targetReservationId: string,
  reason: string,
) {
  const session = me();
  if (!session || !can(session.role, "frontdesk"))
    throw new Error("Front Desk or management must correct a payment.");
  const correctionReason = reason.trim();
  if (correctionReason.length < 5)
    throw new Error("Enter a correction reason with at least five characters.");
  assertFinancialDateOpen(session.property_code);

  const propertyCode = session.property_code;
  const payments = read<PaymentRecord[]>(keys.payments(propertyCode), []);
  const original = payments.find((payment) => payment.id === paymentId);
  if (!original) throw new Error("Payment not found; refresh and try again.");
  if (
    original.correction_type ||
    original.correction_of ||
    payments.some((payment) => payment.correction_of === original.id)
  )
    throw new Error("This payment has already been corrected.");
  if (
    original.billing_party === "Company" ||
    original.group_id ||
    (original.reservation_ids?.length ?? 0) > 0
  )
    throw new Error("Only individual guest payments can be corrected here.");
  if (!Number.isFinite(original.amount) || original.amount <= 0)
    throw new Error("This payment cannot be corrected.");

  const reservations = read<Reservation[]>(keys.reservations(propertyCode), []);
  const sourceId = original.reservation_id ?? original.guest_id;
  const source = reservations.find((reservation) => reservation.id === sourceId);
  const target = reservations.find((reservation) => reservation.id === targetReservationId);
  if (!source || !target) throw new Error("The source or destination guest could not be found.");
  if (
    source.property_code !== propertyCode ||
    target.property_code !== propertyCode ||
    source.group_id ||
    target.group_id
  )
    throw new Error("Choose individual stays belonging to this property.");
  if (source.id === target.id) throw new Error("Choose a different guest for the correction.");
  if (target.status === "Cancelled" || target.status === "No-Show")
    throw new Error("A payment cannot be moved to a cancelled or no-show stay.");
  if (original.amount > 0 && ["Complimentary", "Pending"].includes(original.method))
    throw new Error("This payment method cannot be corrected.");

  const sales = read<Sale[]>(keys.sales(propertyCode), []);
  const folioTotal = (reservation: Reservation) =>
    reservationTotal(reservation) +
    sales
      .filter((sale) => sale.reservation_id === reservation.id && sale.method === "Room Charge")
      .reduce((sum, sale) => sum + sale.total, 0);
  const sourceTotal = folioTotal(source);
  const targetTotal = folioTotal(target);
  const sourcePaid = reservationPaid(source);
  const targetPaid = reservationPaid(target);
  const sourceCompanyPaid = source.company_amount_paid ?? 0;
  const targetCompanyPaid = target.company_amount_paid ?? 0;
  if (sourcePaid + 0.001 < original.amount)
    throw new Error("The source guest's current paid balance is too low to reverse this payment.");

  const targetCompanyAccommodation = target.company_room_bill ? reservationTotal(target) : 0;
  const targetGuestTotal = Math.max(0, targetTotal - targetCompanyAccommodation);
  if (original.amount > targetGuestTotal - targetPaid + 0.001)
    throw new Error("The payment exceeds the destination guest's outstanding balance.");

  const roundedAmount = Math.round(original.amount * 100) / 100;
  const sourcePaidAfter = Math.max(0, Math.round((sourcePaid - roundedAmount) * 100) / 100);
  const targetPaidAfter = Math.round((targetPaid + roundedAmount) * 100) / 100;
  const correctionId = uid();
  const correctedAt = now();
  const paymentReason = correctionReason;
  const updatePaymentBalance = (reservation: Reservation, paid: number, total: number) => {
    const companyPaid = reservation.company_amount_paid ?? 0;
    const balance = Math.max(0, Math.round((total - paid - companyPaid) * 100) / 100);
    const companyAccommodation = reservation.company_room_bill ? reservationTotal(reservation) : 0;
    const guestTotal = Math.max(0, total - companyAccommodation);
    return {
      ...reservation,
      amount_paid: paid,
      payment_status: balance === 0 ? "Paid" : "Unpaid",
      payment_plan: paymentPlanFor(paid, guestTotal),
      payment_due_date: balance > 0 ? (reservation.payment_due_date ?? businessDate()) : null,
      payment_reason: balance > 0 ? reservation.payment_reason?.trim() || paymentReason : null,
    };
  };
  const updatedSource = updatePaymentBalance(source, sourcePaidAfter, sourceTotal);
  const updatedTarget = updatePaymentBalance(target, targetPaidAfter, targetTotal);
  const updatedById = new Map([
    [updatedSource.id, updatedSource],
    [updatedTarget.id, updatedTarget],
  ]);
  write(
    keys.reservations(propertyCode),
    reservations.map((reservation) => updatedById.get(reservation.id) ?? reservation),
  );
  syncInBackground("reservations", updatedSource);
  syncInBackground("reservations", updatedTarget);
  reconcileRoomChargeSettlements(source, sourcePaidAfter + sourceCompanyPaid, correctionId);
  reconcileRoomChargeSettlements(target, targetPaidAfter + targetCompanyPaid, correctionId);

  const sourceBalanceBefore = Math.max(
    0,
    Math.round((sourceTotal - sourcePaid - sourceCompanyPaid) * 100) / 100,
  );
  const sourceBalanceAfter = Math.max(
    0,
    Math.round((sourceTotal - sourcePaidAfter - sourceCompanyPaid) * 100) / 100,
  );
  const targetBalanceBefore = Math.max(
    0,
    Math.round((targetTotal - targetPaid - targetCompanyPaid) * 100) / 100,
  );
  const targetBalanceAfter = Math.max(
    0,
    Math.round((targetTotal - targetPaidAfter - targetCompanyPaid) * 100) / 100,
  );
  const correctionDetails = {
    property_code: propertyCode,
    method: original.method,
    reference: original.invoice_no ?? original.reference ?? original.id,
    date: correctedAt,
    received_by: session.user_name,
    correction_id: correctionId,
    correction_of: original.id,
    correction_reason: paymentReason,
  } satisfies Partial<PaymentRecord>;
  const reversal: PaymentRecord = {
    ...correctionDetails,
    id: uid(),
    guest_id: source.id,
    reservation_id: source.id,
    guest_name: source.guest_name,
    room_number: source.room_number ?? source.preferred_room ?? "",
    amount: -roundedAmount,
    correction_type: "reversal",
    billing_party: "Guest",
    folio_total: sourceTotal,
    balance_before: sourceBalanceBefore,
    balance_after: sourceBalanceAfter,
  };
  const reallocation: PaymentRecord = {
    ...correctionDetails,
    id: uid(),
    guest_id: target.id,
    reservation_id: target.id,
    guest_name: target.guest_name,
    room_number: target.room_number ?? target.preferred_room ?? "",
    amount: roundedAmount,
    correction_type: "reallocation",
    billing_party: "Guest",
    folio_total: targetTotal,
    balance_before: targetBalanceBefore,
    balance_after: targetBalanceAfter,
  };
  write(keys.payments(propertyCode), [reallocation, reversal, ...payments]);
  recordActivity(`Guest payment corrected: ${source.guest_name} → ${target.guest_name}`, {
    roomNumber: target.room_number ?? target.preferred_room,
    amount: roundedAmount,
  });
  return { correctionId, reallocation };
}

export function refundCancelledStay(
  reservationId: string,
  amount: number,
  method: string,
  billingParty: "Guest" | "Company",
  reason: string,
) {
  const session = getCurrentUser();
  if (!session || !can(session.role, "night_audit"))
    throw new Error("Night Audit access is required to refund a cancelled stay.");
  const refundAmount = Math.round(amount * 100) / 100;
  if (!Number.isFinite(refundAmount) || refundAmount <= 0)
    throw new Error("Enter a valid refund amount.");
  const note = reason.trim();
  if (note.length < 5 || note.length > 500)
    throw new Error("Enter a refund reason between 5 and 500 characters.");
  if (!method.trim()) throw new Error("Choose a refund tender method.");

  const reservations = read<Reservation[]>(keys.reservations(session.property_code), []);
  const reservation = reservations.find((item) => item.id === reservationId);
  if (!reservation) throw new Error("Stay not found; refresh and try again.");
  if (reservation.status !== "Cancelled")
    throw new Error("Refunds are available only for cancelled stays.");
  const payments = read<PaymentRecord[]>(keys.payments(session.property_code), []);
  if (
    reservation.group_id ||
    payments.some(
      (payment) =>
        payment.reservation_ids?.includes(reservationId) ||
        (payment.group_id && payment.reservation_id === reservationId),
    )
  )
    throw new Error("Group booking refunds require individual payment allocations.");
  assertFinancialDateOpen(session.property_code);

  const paid =
    billingParty === "Company"
      ? (reservation.company_amount_paid ?? 0)
      : reservationPaid(reservation);
  if (refundAmount > paid + 0.005)
    throw new Error(
      `The refundable ${billingParty.toLowerCase()} payment balance is ${money(paid)}.`,
    );

  const guestPaidAfter =
    billingParty === "Guest"
      ? Math.max(0, Math.round((reservationPaid(reservation) - refundAmount) * 100) / 100)
      : reservationPaid(reservation);
  const companyPaidAfter =
    billingParty === "Company"
      ? Math.max(0, Math.round(((reservation.company_amount_paid ?? 0) - refundAmount) * 100) / 100)
      : (reservation.company_amount_paid ?? 0);
  const total = reservationTotal(reservation);
  const balance = Math.max(0, Math.round((total - guestPaidAfter - companyPaidAfter) * 100) / 100);

  const refund: PaymentRecord = {
    id: uid(),
    property_code: session.property_code,
    guest_id: reservationId,
    reservation_id: reservationId,
    guest_name: reservation.guest_name,
    room_number: reservation.room_number ?? reservation.preferred_room ?? "",
    amount: -refundAmount,
    method,
    date: now(),
    received_by: session.user_name,
    billing_party: billingParty,
    correction_id: uid(),
    correction_type: "refund",
    correction_reason: note,
  };
  const updated = {
    ...reservation,
    amount_paid: guestPaidAfter,
    company_amount_paid: companyPaidAfter,
    payment_status: balance === 0 ? "Paid" : "Unpaid",
  };
  write(
    keys.reservations(session.property_code),
    reservations.map((item) => (item.id === reservationId ? updated : item)),
  );
  write(keys.payments(session.property_code), [refund, ...payments]);
  syncInBackground("reservations", updated);
  recordActivity(`Night Audit cancelled stay refunded: ${note}`, {
    roomNumber: reservation.room_number ?? reservation.preferred_room,
    amount: refundAmount,
  });
  return refund;
}

export function voidNightAuditPayment(paymentId: string, reason: string) {
  const session = me();
  if (!session || !can(session.role, "night_audit"))
    throw new Error("Night Audit access is required to void a payment entry.");
  const correctionReason = reason.trim();
  if (correctionReason.length < 5 || correctionReason.length > 500)
    throw new Error("Enter a void reason between 5 and 500 characters.");

  const propertyCode = session.property_code;
  const payments = read<PaymentRecord[]>(keys.payments(propertyCode), []);
  const original = payments.find((payment) => payment.id === paymentId);
  if (!original) throw new Error("Payment not found; refresh and try again.");
  if (
    original.correction_type ||
    original.correction_of ||
    payments.some((payment) => payment.correction_of === original.id)
  )
    throw new Error("This payment entry has already been corrected.");
  if (
    original.group_id ||
    (original.reservation_ids?.length ?? 0) > 1 ||
    !Number.isFinite(original.amount) ||
    original.amount <= 0 ||
    ["Complimentary", "Pending"].includes(original.method)
  )
    throw new Error("Only positive individual room payments can be voided here.");
  assertFinancialDateOpen(propertyCode, original.date);

  const reservations = read<Reservation[]>(keys.reservations(propertyCode), []);
  const reservationId = original.reservation_id ?? original.guest_id;
  const reservation = reservations.find((item) => item.id === reservationId);
  if (!reservation || reservation.property_code !== propertyCode)
    throw new Error("The room stay for this payment could not be found.");

  const sales = read<Sale[]>(keys.sales(propertyCode), []);
  const total =
    reservationTotal(reservation) +
    sales
      .filter((sale) => sale.reservation_id === reservation.id && sale.method === "Room Charge")
      .reduce((sum, sale) => sum + sale.total, 0);
  const paidBefore = reservationPaid(reservation);
  const companyPaidBefore = reservation.company_amount_paid ?? 0;
  const companyPayment = original.billing_party === "Company";
  if (companyPayment && companyPaidBefore + 0.001 < original.amount)
    throw new Error("The current company-paid balance is too low to void this entry.");
  if (!companyPayment && paidBefore + 0.001 < original.amount)
    throw new Error("The current guest-paid balance is too low to void this entry.");

  const amount = Math.round(original.amount * 100) / 100;
  const paidAfter = companyPayment ? paidBefore : Math.max(0, paidBefore - amount);
  const companyPaidAfter = companyPayment
    ? Math.max(0, Math.round((companyPaidBefore - amount) * 100) / 100)
    : companyPaidBefore;
  const balance = Math.max(0, Math.round((total - paidAfter - companyPaidAfter) * 100) / 100);
  const companyAccommodation = reservation.company_room_bill ? reservationTotal(reservation) : 0;
  const guestTotal = Math.max(0, total - companyAccommodation);
  const updatedReservation: Reservation = {
    ...reservation,
    ...(companyPayment ? { company_amount_paid: companyPaidAfter } : { amount_paid: paidAfter }),
    payment_status: balance === 0 ? "Paid" : "Unpaid",
    payment_plan: paymentPlanFor(paidAfter, guestTotal),
    payment_due_date: balance > 0 ? (reservation.payment_due_date ?? businessDate()) : null,
    payment_reason: balance > 0 ? reservation.payment_reason?.trim() || correctionReason : null,
  };
  const correctionId = uid();
  const voidEntry: PaymentRecord = {
    ...original,
    id: uid(),
    amount: 0,
    date: now(),
    received_by: session.user_name,
    reference: original.invoice_no ?? original.reference ?? original.id,
    correction_id: correctionId,
    correction_of: original.id,
    correction_type: "void",
    correction_reason: correctionReason,
    balance_before: Math.max(0, total - paidBefore - companyPaidBefore),
    balance_after: balance,
  };

  write(
    keys.reservations(propertyCode),
    reservations.map((item) => (item.id === reservation.id ? updatedReservation : item)),
  );
  syncInBackground("reservations", updatedReservation);
  if (!companyPayment) {
    reconcileRoomChargeSettlements(reservation, paidAfter + companyPaidAfter, correctionId);
  }
  write(keys.payments(propertyCode), [voidEntry, ...payments]);
  recordActivity(`Night Audit payment voided: ${correctionReason}`, {
    roomNumber: reservation.room_number ?? reservation.preferred_room,
    amount,
  });
  return voidEntry;
}

export function recordGroupPayment(
  reservations: Reservation[],
  amount: number,
  method: string,
  receipt: string,
  options: {
    totals: Array<{ reservation_id: string; total: number }>;
    payment_due_date?: string;
    payment_reason?: string;
  },
) {
  if (reservations.length < 2 || !reservations[0]?.group_id)
    throw new Error("Select a complete group booking.");
  const groupId = reservations[0].group_id;
  if (
    reservations.some(
      (reservation) =>
        reservation.group_id !== groupId ||
        reservation.property_code !== reservations[0]?.property_code,
    )
  )
    throw new Error("All selected rooms must belong to the same group booking.");
  if (!Number.isFinite(amount) || amount <= 0)
    throw new Error("Enter a valid payment amount greater than zero.");
  const totalByReservation = new Map(
    options.totals.map(({ reservation_id, total }) => [reservation_id, total]),
  );
  const groupTotal = reservations.reduce((sum, reservation) => {
    const total = totalByReservation.get(reservation.id);
    if (total == null || !Number.isFinite(total) || total < 0)
      throw new Error("The group folio is invalid; refresh the guest record and try again.");
    return sum + total;
  }, 0);
  const previousPaid = reservations.reduce(
    (sum, reservation) => sum + reservationPaid(reservation),
    0,
  );
  const companyTotal = reservations.reduce(
    (sum, reservation) => sum + (reservation.company_room_bill ? reservationTotal(reservation) : 0),
    0,
  );
  const companyPaid = reservations.reduce(
    (sum, reservation) => sum + (reservation.company_amount_paid ?? 0),
    0,
  );
  const guestTotal = Math.max(0, groupTotal - companyTotal);
  const guestBalance = Math.max(0, Math.round((guestTotal - previousPaid) * 100) / 100);
  if (amount > guestBalance)
    throw new Error("Guest payment cannot exceed the group's guest-payable balance.");
  const paid = Math.round((previousPaid + amount) * 100) / 100;
  const balance = Math.max(0, Math.round((groupTotal - paid - companyPaid) * 100) / 100);
  if (balance > 0 && (!options.payment_due_date || !options.payment_reason?.trim()))
    throw new Error("Enter a due date and reason for the outstanding group balance.");
  const firstReservation = reservations[0];
  if (!firstReservation) throw new Error("The group booking could not be found.");
  assertRoomReservationPaymentAllowed(firstReservation.property_code || code(), firstReservation);
  const invoiceNo = paymentInvoiceNo(firstReservation.property_code || code(), receipt);
  let remaining = amount;
  const previousPaidById = new Map<string, number>();
  const nextReservations = reservations.map((reservation) => {
    const previousRoomPaid = reservationPaid(reservation);
    previousPaidById.set(reservation.id, previousRoomPaid);
    const companyRoomTotal = reservation.company_room_bill ? reservationTotal(reservation) : 0;
    const guestRoomTotal = Math.max(
      0,
      (totalByReservation.get(reservation.id) ?? 0) - companyRoomTotal,
    );
    const roomBalance = Math.max(0, guestRoomTotal - previousRoomPaid);
    const roomPayment = Math.min(roomBalance, remaining);
    remaining = Math.round((remaining - roomPayment) * 100) / 100;
    const roomPaid = Math.round((previousRoomPaid + roomPayment) * 100) / 100;
    const nextBalance = Math.max(
      0,
      (totalByReservation.get(reservation.id) ?? 0) -
        roomPaid -
        (reservation.company_amount_paid ?? 0),
    );
    return {
      ...reservation,
      amount_paid: roomPaid,
      payment_method: method,
      receipt_no: invoiceNo,
      payment_status: nextBalance === 0 ? "Paid" : "Unpaid",
      payment_plan: paymentPlanFor(roomPaid, guestRoomTotal),
      payment_due_date: nextBalance > 0 ? (options.payment_due_date ?? null) : null,
      payment_reason: nextBalance > 0 ? (options.payment_reason?.trim() ?? null) : null,
    };
  });
  const currentReservations = getReservations();
  const nextById = new Map(nextReservations.map((reservation) => [reservation.id, reservation]));
  write(
    keys.reservations(firstReservation.property_code || code()),
    currentReservations.map((reservation) => nextById.get(reservation.id) ?? reservation),
  );
  for (const reservation of nextReservations) {
    syncInBackground("reservations", reservation);
    settleRoomCharges(
      reservation,
      (previousPaidById.get(reservation.id) ?? 0) + (reservation.company_amount_paid ?? 0),
      reservationPaid(reservation) + (reservation.company_amount_paid ?? 0),
      invoiceNo,
    );
  }
  const payment = createPaymentRecord(
    firstReservation,
    amount,
    method,
    invoiceNo,
    groupTotal,
    Math.max(0, groupTotal - previousPaid - companyPaid),
    balance,
    {
      group_id: groupId,
      group_name: firstReservation.group_name ?? firstReservation.guest_name,
      reservation_ids: reservations.map((reservation) => reservation.id),
      room_numbers: reservations.map(
        (reservation) => reservation.room_number ?? reservation.preferred_room ?? "",
      ),
      accommodation_total: reservations.reduce(
        (sum, reservation) => sum + reservationTotal(reservation),
        0,
      ),
    },
  );
  notify(
    "Group payment recorded",
    `${firstReservation.group_name ?? firstReservation.guest_name} · K ${amount.toFixed(2)} · ${VIA}`,
  );
  recordActivity("Group payment recorded", { amount });
  return payment;
}

export function confirmCheckIn(res: Reservation, roomNumber: string) {
  const conflict = reservationOverlaps(roomNumber, res.check_in_date, res.check_out_date, res.id);
  if (conflict) {
    throw new Error(
      `Room ${roomNumber} is already booked from ${conflict.check_in_date} to ${conflict.check_out_date}.`,
    );
  }
  const by = me()?.user_name ?? "Front Desk";
  updateRes(res.id, {
    status: "Confirmed Check-In",
    room_number: roomNumber,
    confirmed_by: by,
    confirmed_at: now(),
    confirmed_role: me()?.role ?? null,
  });
  rememberCheckedInGuest(res);
  updateRoom(roomNumber, {
    status: "Occupied",
    guestName: res.guest_name,
    checkIn: res.check_in_date,
    checkOut: res.check_out_date,
    reservationId: res.id,
    pax: res.num_guests,
    serviced_at: null,
  });
  addNotice({
    id: `guest-check-in-${res.id}`,
    title: `Check-In: Room ${roomNumber}`,
    message: `${res.guest_name} checked in to Room ${roomNumber} until ${res.check_out_date}`,
    type: "Info",
    to_department: "All Staff",
    priority: "Low",
    silent: true,
    suppressChatAlert: true,
    is_check_in_notice: true,
  });
  notify("Check-in confirmed", `${res.guest_name} → Room ${roomNumber} · ${VIA}`);
  recordActivity("Check-in confirmed", { roomNumber });
}

export function cancelReservation(res: Reservation, reason: string) {
  const current = getReservations().find((reservation) => reservation.id === res.id);
  if (!current) throw new Error("Reservation not found.");
  if (!reason.trim()) throw new Error("Enter a reason for cancelling this reservation.");
  const wasCheckedIn = current.status === "Confirmed Check-In";
  const assignedRoom = current.room_number ?? current.preferred_room;
  const room = wasCheckedIn
    ? getRooms().find((item) => roomNumbersMatch(item.number, assignedRoom))
    : undefined;
  if (wasCheckedIn && !room) throw new Error("The in-house guest's room could not be found.");
  const roomNumber = room?.number ?? assignedRoom;
  updateRes(current.id, {
    status: "Cancelled",
    cancellation_reason: reason.trim(),
    ...(wasCheckedIn ? { cancelled_at: now(), cancelled_by: me()?.user_name ?? "Staff" } : {}),
  });
  if (wasCheckedIn && room) {
    const remainingStays = activeReservationsForRoom(room.number, getReservations());
    if (remainingStays.length) {
      const firstStay = remainingStays[0];
      if (!firstStay) throw new Error("Could not reload the remaining in-house guest.");
      updateRoom(room.number, {
        status: "Occupied",
        guestName: remainingStays.map((stay) => stay.guest_name).join(", "),
        checkIn: remainingStays.length === 1 ? firstStay.check_in_date : null,
        checkOut: remainingStays.length === 1 ? firstStay.check_out_date : null,
        reservationId: remainingStays.length === 1 ? firstStay.id : null,
        pax: remainingStays.reduce((total, stay) => total + stay.num_guests, 0),
        serviced_at: null,
      });
    } else {
      setRoomStatus(room.number, "Dirty");
      addNotice({
        title: `Clean Room ${room.number}`,
        message: `Room ${room.number} needs cleaning after the cancelled stay`,
        type: "Task",
        to_department: "Housekeeping",
        priority: "High",
        silent: true,
      });
    }
  }
  notify(
    wasCheckedIn ? "In-house stay cancelled" : "Reservation cancelled",
    `${current.guest_name} · ${VIA}`,
  );
  recordActivity(wasCheckedIn ? "In-house stay cancelled" : "Reservation cancelled", {
    roomNumber,
  });
}

export function removeDuplicateStay(
  duplicateId: string,
  retainedId: string,
): "deleted" | "retained" {
  const session = me();
  if (!can(session?.role, "frontdesk"))
    throw new Error("Only Front Desk can remove duplicate stay entries.");
  const reservations = getReservations();
  const duplicate = reservations.find((reservation) => reservation.id === duplicateId);
  const retained = reservations.find((reservation) => reservation.id === retainedId);
  if (!duplicate || !retained) throw new Error("The duplicate stay could not be found.");
  if (
    duplicate.property_code !== code() ||
    retained.property_code !== code() ||
    !sameCheckedOutStay(duplicate, retained) ||
    !isNewerStayEntry(duplicate, retained)
  ) {
    throw new Error("These entries are not a matching duplicate stay.");
  }

  const payments = read<PaymentRecord[]>(keys.payments(code()), []);
  const sales = read<Sale[]>(keys.sales(code()), []);
  const hasFinancialLinks =
    payments.some(
      (payment) =>
        payment.reservation_id === duplicate.id ||
        payment.guest_id === duplicate.id ||
        payment.reservation_ids?.includes(duplicate.id),
    ) ||
    sales.some((sale) => sale.reservation_id === duplicate.id) ||
    reservationPaid(duplicate) > 0 ||
    (duplicate.company_amount_paid ?? 0) > 0;
  if (hasFinancialLinks) {
    cancelReservation(duplicate, "Duplicate stay entry; financial records are retained.");
    return "retained";
  }

  write(
    keys.reservations(code()),
    reservations.filter((reservation) => reservation.id !== duplicate.id),
    true,
    [duplicate.id],
  );
  recordActivity("Duplicate stay entry deleted", {
    roomNumber: duplicate.room_number ?? duplicate.preferred_room,
  });
  notify("Duplicate stay entry deleted", `${duplicate.guest_name} · ${VIA}`);
  return "deleted";
}

export function markNoShow(
  res: Reservation,
  o: { reason: string; fee: number | null; release: boolean; note: string },
) {
  updateRes(res.id, {
    status: "No-Show",
    noShowAt: now(),
    noShowReason: o.note ? `${o.reason} — ${o.note}` : o.reason,
    noShowFee: o.fee,
  });
  const room = res.room_number ?? res.preferred_room ?? "-";
  if (o.release && res.room_number) setRoomStatus(res.room_number, "Available");
  const feeTxt = o.fee ? ` Fee ${o.fee}` : "";
  addNotice({
    title: `No-Show: ${res.guest_name}`,
    message: `No-Show: ${res.guest_name} Room ${room} Reason ${o.reason}${feeTxt}`,
    type: "Info",
    to_department: "Front Desk",
    priority: "Medium",
    silent: true,
  });
  const txt = `No-Show: ${res.guest_name} - Reservation ${res.check_in_date} - Room ${room} ${o.release ? "released" : "held"} - ${VIA}`;
  postMessage("Front Desk", txt);
  postMessage("Management", txt);
  notify("Marked as No-Show", `${res.guest_name} · ${VIA}`);
  recordActivity("Guest marked as no-show", { roomNumber: res.room_number ?? res.preferred_room });
}

export function undoNoShow(res: Reservation) {
  updateRes(res.id, { status: "Reserved", noShowAt: null, noShowReason: null, noShowFee: null });
  notify("No-Show undone", `${res.guest_name} is Reserved again · ${VIA}`);
  recordActivity("No-show reversed", { roomNumber: res.room_number ?? res.preferred_room });
}

export function checkOut(
  room: Room,
  paymentNote: string,
  deferred?: { payment_due_date?: string; payment_reason?: string; total?: number },
) {
  const activeStays = activeReservationsForRoom(room.number, getReservations());
  const reservation = room.reservationId
    ? activeStays.find((item) => item.id === room.reservationId)
    : undefined;
  if (!reservation && activeStays.length > 0) {
    throw new Error(
      activeStays.length > 1
        ? `Room ${room.number} has multiple active stays. Select the guest to check out.`
        : `The active reservation for Room ${room.number} could not be matched. Reopen the room and try again.`,
    );
  }
  if (reservation) {
    const session = me();
    const checkoutDate = propertyCalendarDate(new Date());
    const checkedOutReservation = reservationAtCheckoutDate(reservation, checkoutDate);
    const total = deferred?.total ?? reservationTotal(checkedOutReservation);
    if (!Number.isFinite(total) || total < 0) {
      throw new Error("The folio total is invalid; refresh the guest record before checking out.");
    }
    const paid = reservationPaid(reservation) + (reservation.company_amount_paid ?? 0);
    const balance = Math.max(0, total - paid);
    if (balance > 0 && !can(session?.role, "checkout_override")) {
      throw new Error(
        "Front Desk, a Manager, or an Admin must approve checkout with an unpaid balance.",
      );
    }
    const dueDate = deferred?.payment_due_date?.trim() ?? "";
    const dueDateTimestamp = /^\d{4}-\d{2}-\d{2}$/.test(dueDate)
      ? Date.parse(`${dueDate}T00:00:00.000Z`)
      : Number.NaN;
    const validDueDate =
      Number.isFinite(dueDateTimestamp) &&
      new Date(dueDateTimestamp).toISOString().slice(0, 10) === dueDate &&
      dueDate >= checkedOutReservation.check_out_date;
    if (balance > 0 && (!validDueDate || !deferred?.payment_reason?.trim())) {
      throw new Error(
        "Enter a valid payment due date on or after check-out and a reason before checking out with a balance.",
      );
    }
    updateRes(reservation.id, {
      check_out_date: checkedOutReservation.check_out_date,
      total_amount: reservationTotal(checkedOutReservation),
      status: "Checked-Out",
      payment_status: paymentNote || "Paid",
      checked_out_at: now(),
      checked_out_by: me()?.user_name ?? "Staff",
      checked_out_role: me()?.role ?? "Unknown",
      payment_plan: paymentPlanFor(paid, total),
      payment_due_date: balance > 0 ? (deferred?.payment_due_date ?? null) : null,
      payment_reason: balance > 0 ? (deferred?.payment_reason?.trim() ?? null) : null,
    });
    updateGuestStay(checkedOutReservation, total);
    if (balance > 0) {
      recordActivity(
        `Unpaid checkout approved by ${me()?.role ?? "Staff"}: balance due ${deferred?.payment_due_date}; ${deferred?.payment_reason?.trim()}`,
        { roomNumber: room.number, amount: balance },
      );
    }
  }
  const remainingStays = activeReservationsForRoom(room.number, getReservations());
  const guest = room.guestName ?? "Guest";
  if (remainingStays.length) {
    const firstStay = remainingStays[0];
    updateRoom(room.number, {
      status: "Occupied",
      guestName: remainingStays.map((stay) => stay.guest_name).join(", "),
      checkIn: remainingStays.length === 1 ? firstStay.check_in_date : null,
      checkOut: remainingStays.length === 1 ? firstStay.check_out_date : null,
      reservationId: remainingStays.length === 1 ? firstStay.id : null,
      pax: remainingStays.reduce((total, stay) => total + stay.num_guests, 0),
      serviced_at: null,
    });
  } else {
    setRoomStatus(room.number, "Dirty");
    addNotice({
      title: `Clean Room ${room.number}`,
      message: `Room ${room.number} needs cleaning after check-out`,
      type: "Task",
      to_department: "Housekeeping",
      priority: "High",
      silent: true,
    });
  }
  postMessage(
    "Front Desk",
    remainingStays.length
      ? `Check-Out: ${guest} left Room ${room.number}. Another active stay remains - ${VIA}`
      : `Check-Out: ${guest} left Room ${room.number}. Room marked Dirty - ${VIA}`,
  );
  notify(
    "Checked out",
    remainingStays.length
      ? `Room ${room.number} remains occupied by another active stay · ${VIA}`
      : `Room ${room.number} needs cleaning · ${VIA}`,
  );
  recordActivity("Check-out completed", { roomNumber: room.number });
}

export function extendStay(
  room: Room,
  newDate: string,
  newTime: string,
  reason: string,
  dueDate: string,
) {
  const reservation = room.reservationId
    ? getReservations().find((item) => item.id === room.reservationId)
    : undefined;
  if (!reservation) throw new Error("The room has no linked reservation to extend.");
  if (!newDate || !newTime || !reason.trim()) {
    throw new Error("Enter the new checkout date/time and extension reason.");
  }
  if (!/^\d{2}:\d{2}$/.test(newTime)) throw new Error("Enter a valid scheduled check-out time.");
  if (
    newDate < reservation.check_out_date ||
    (newDate === reservation.check_out_date && newTime <= (reservation.check_out_time ?? "00:00"))
  ) {
    throw new Error("The new checkout time must be later than the current checkout time.");
  }
  const discount = reservation.discount ?? 0;
  const currentNights = nightsBetween(reservation.check_in_date, reservation.check_out_date);
  const nightlyRate =
    reservation.rate ?? Math.max(0, (reservation.total_amount + discount) / currentNights);
  const updatedTotal = stayTotal(
    nightlyRate,
    nightsBetween(reservation.check_in_date, newDate),
    reservation.payment_method,
    discount,
  );
  const paid = reservationPaid(reservation);
  const balance = Math.max(0, updatedTotal - paid);
  if (balance > 0 && !dueDate) {
    throw new Error("Enter a due date for the balance created by this extension.");
  }
  const user = me();
  const extension = {
    from_date: reservation.check_out_date,
    from_time: reservation.check_out_time ?? null,
    to_date: newDate,
    to_time: newTime,
    changed_at: now(),
    changed_by: user?.user_name ?? "Staff",
    changed_role: user?.role ?? "Unknown",
    reason: reason.trim(),
  };
  updateRoom(room.number, { checkOut: newDate });
  updateRes(reservation.id, {
    check_out_date: newDate,
    check_out_time: newTime,
    ...(reservation.rate == null ? { total_amount: updatedTotal } : {}),
    amount_paid: paid,
    payment_plan: paymentPlanFor(paid, updatedTotal),
    payment_due_date: balance > 0 ? dueDate : null,
    payment_reason: balance > 0 ? reason.trim() : null,
    stay_extensions: [...(reservation.stay_extensions ?? []), extension],
  });
  postMessage(
    "Front Desk",
    `Stay extended: Room ${room.number} until ${newDate} ${newTime}. Reason: ${reason.trim()} - ${VIA}`,
  );
  notify("Stay extended", `Room ${room.number} → ${newDate}`);
  recordActivity("Stay extended", { roomNumber: room.number });
}

export type ServiceKind =
  | "Request Cleaning"
  | "Maintenance Issue"
  | "Guest Request"
  | "Do Not Disturb"
  | "Mark Out of Order";

export function serviceRoom(
  room: Room,
  kind: ServiceKind,
  details: string,
  voice: { audio: string; duration: number; transcript: string } | null,
) {
  const map: Record<ServiceKind, { dept: Department; type: NoticeType; priority: Priority }> = {
    "Request Cleaning": { dept: "Housekeeping", type: "Task", priority: "Medium" },
    "Maintenance Issue": { dept: "Maintenance", type: "Maintenance", priority: "Urgent" },
    "Guest Request": { dept: "Front Desk", type: "Task", priority: "Medium" },
    "Do Not Disturb": { dept: "Housekeeping", type: "Info", priority: "Low" },
    "Mark Out of Order": { dept: "Maintenance", type: "Maintenance", priority: "High" },
  };
  const m = map[kind];
  const text = details || voice?.transcript || kind;
  if (kind === "Do Not Disturb") updateRoom(room.number, { dnd: !room.dnd });
  if (kind === "Mark Out of Order") setRoomStatus(room.number, "Out of Order");
  if (kind === "Request Cleaning" && room.status !== "Occupied")
    setRoomStatus(room.number, "Cleaning");
  addNotice({
    title: `${kind}: Room ${room.number}`,
    message: text,
    type: m.type,
    to_department: m.dept,
    priority: m.priority,
    is_pinned: m.priority === "Urgent",
    audio_url: voice?.audio ?? null,
    silent: true,
  });
  if (voice)
    postMessage(m.dept, `Room ${room.number}: ${kind}`, {
      message_type: "voice",
      audio_url: voice.audio,
      audio_duration: voice.duration,
      transcription: voice.transcript || null,
      room_number: room.number,
    });
  notify(kind, `Room ${room.number} → ${m.dept} · ${VIA}`);
  recordActivity(`Room service request: ${kind}`, { roomNumber: room.number });
}
registerAddNotice(addNotice);
