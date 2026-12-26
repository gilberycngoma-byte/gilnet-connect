export type Role =
  | "super_admin"
  | "property_admin"
  | "property_manager"
  | "staff"
  | "Admin"
  | "Manager"
  | "Supervisor"
  | "Head of Department"
  | "Front Desk"
  | "Front Desk Supervisor"
  | "Housekeeping"
  | "Maintenance"
  | "Restaurant";
export const STAFF_ROLES = [
  "Admin",
  "Manager",
  "Supervisor",
  "Head of Department",
  "Front Desk",
  "Front Desk Supervisor",
  "Housekeeping",
  "Maintenance",
  "Restaurant",
] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
export const ROLES: Role[] = [
  "super_admin",
  "property_admin",
  "property_manager",
  "staff",
  "Admin",
  "Manager",
  "Supervisor",
  "Head of Department",
  "Front Desk",
  "Front Desk Supervisor",
  "Housekeeping",
  "Maintenance",
  "Restaurant",
];
export const MANAGER_ROLES: Role[] = ["Admin", "Manager", "Supervisor"];
export const DESK_ROLES: Role[] = [
  "Admin",
  "Manager",
  "Supervisor",
  "Front Desk",
  "Front Desk Supervisor",
];
export const STAFF_DEPARTMENTS = [
  "Housekeeping",
  "Food and Beverage",
  "Front Office",
  "Human Resource",
  "Maintenance",
  "Security",
  "Admin",
] as const;
export type StaffDepartment = (typeof STAFF_DEPARTMENTS)[number];
export const STAFF_DEPARTMENT_VALUES = STAFF_DEPARTMENTS;
export const PROPERTY_TYPES = ["Hotel", "Motel", "Lodge", "Guest House", "Apartments"] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];
/** Chat/notice department a role belongs to. */
export const deptForRole = (r?: Role | string): Department =>
  r === "super_admin" ||
  r === "property_admin" ||
  r === "property_manager" ||
  r === "Admin" ||
  r === "Manager" ||
  r === "Supervisor"
    ? "Management"
    : r === "Head of Department"
      ? "Management"
      : r === "Front Desk Supervisor"
        ? "Front Desk"
        : ((r as Department) ?? "Front Desk");

export const DEPARTMENTS = [
  "Front Desk",
  "Housekeeping",
  "Maintenance",
  "Restaurant",
  "Management",
  "All Staff",
  "GILNET Assistant",
] as const;
export type Department = (typeof DEPARTMENTS)[number];

export type User = {
  id: string;
  name: string;
  email: string;
  loginIdentifier?: string;
  username: string;
  password: string; // base64
  role: Role;
  department?: string;
  shift_pattern?: "Morning" | "Afternoon" | "Night";
  isStaffMember?: boolean;
};

export type Property = {
  name: string;
  address: string;
  phone: string;
  owner?: string | null;
  business_date?: string | null;
  checkout_time?: string | null;
  property_type?: string;
  billing_email?: string | null;
  image_url?: string | null;
  profile_image_url?: string | null;
  created_by?: string | null;
  operational_reset_revision?: number;
  operational_sync_revision?: number;
};

export type RoomStatus =
  | "Available"
  | "Occupied"
  | "Dirty"
  | "Cleaning"
  | "Ready for Inspection"
  | "Inspected"
  | "Out of Order";
export type Room = {
  number: string;
  type: string;
  status: RoomStatus;
  floor?: string;
  price?: number;
  guestName?: string | null;
  checkIn?: string | null;
  checkOut?: string | null;
  reservationId?: string | null;
  dnd?: boolean;
  /** Date (YYYY-MM-DD) housekeeping last serviced an occupied room. */
  serviced_at?: string | null;
  pax?: number | null;
  display_order?: number;
};

export type GuestProfile = {
  id: string;
  property_code: string;
  full_name: string;
  phone: string;
  id_number?: string | null;
  id_type?: "NRC" | "Passport" | "Other" | null;
  company_name?: string | null;
  email?: string | null;
  address?: string | null;
  total_stays: number;
  total_spent: number;
  last_stay_date?: string | null;
  preferences: string[];
  notes: string[];
  blacklist: boolean;
  vip: boolean;
  document_url?: string | null;
  document_path?: string | null;
  created_at: string;
};

export type FolioLine = {
  id: string;
  kind: "Room" | "Bar" | "Restaurant" | "Laundry" | "Extra" | "Discount" | "Deposit";
  description: string;
  amount: number;
  date: string;
};

export type PaymentRecord = {
  id: string;
  property_code: string;
  guest_id: string;
  room_number: string;
  amount: number;
  method: string;
  reference?: string | null;
  date: string;
  received_by: string;
  reservation_id?: string;
  guest_name?: string;
  invoice_no?: string;
  folio_total?: number;
  balance_before?: number;
  balance_after?: number;
  group_id?: string;
  group_name?: string;
  reservation_ids?: string[];
  room_numbers?: string[];
  accommodation_total?: number;
  billing_party?: "Guest" | "Company";
  company_name?: string | null;
  correction_id?: string;
  correction_of?: string;
  correction_type?: "reversal" | "reallocation" | "void" | "refund";
  correction_reason?: string;
  order_date?: string;
  entered_at?: string;
  entered_by?: string;
  late_entry_note?: string;
  audit_verified_at?: string;
  audit_verified_by?: string;
  audit_replacement_for?: string;
};

export type TenderTotals = {
  Cash: number;
  Mobile: number;
  Card: number;
  Bank: number;
};

export type CashHandover = {
  id: string;
  property_code?: string;
  date: string;
  shift?: "Morning" | "Afternoon" | "Night";
  staff?: string;
  expected?: TenderTotals;
  actual?: TenderTotals;
  variance?: TenderTotals;
  status: string;
  notes?: string;
  created_at?: string;
  cash_total?: number;
};

export type NightAuditReport = {
  id: string;
  property_code?: string;
  date: string;
  rooms_sold: number;
  occupancy: number;
  revenue: number;
  check_ins: number;
  check_outs: number;
  expected?: TenderTotals;
  actual?: TenderTotals;
  variance?: TenderTotals;
  status?: "Closed";
  closed_at?: string;
  closed_by?: string;
  updated_at?: string;
  updated_by?: string;
  late_entries?: string[];
};

export type TeamMember = {
  id: string;
  name: string;
  title: string;
  isLeader: boolean;
  room_number: string;
};

export type SavedTeamRoster = {
  group_name: string;
  members: Array<Pick<TeamMember, "name" | "title" | "isLeader">>;
  updated_at: string;
};

export type ActivityLog = {
  id: string;
  property_code: string;
  user_name: string;
  role: Role;
  action: string;
  room_number?: string | null;
  amount?: number | null;
  timestamp: string;
};

export type HousekeepingTaskStatus = "Reported" | "In Progress" | "Done" | "Inspected";
export type HousekeepingTaskName =
  | "Clean Room"
  | "Change Linen"
  | "Fix Tap"
  | "General Task"
  | "Clean bedroom"
  | "Clean bathroom"
  | "Change bed linen"
  | "Replace used towels"
  | "Empty bins"
  | "Sweep and mop floor"
  | "Dust surfaces"
  | "Sanitize high-touch surfaces"
  | "Check coffee station"
  | "Inspect lights, TV and remote"
  | "Report damage or missing items";
export type HousekeepingTask = {
  id: string;
  property_code: string;
  room_number: string;
  task: HousekeepingTaskName;
  assigned_to: string;
  status: HousekeepingTaskStatus;
  priority: Priority;
  created_at: string;
  done_at?: string | null;
  photo_url?: string | null;
};

export type HousekeepingShiftReport = {
  id: string;
  property_code: string;
  room_number: string;
  work_date: string;
  shift: "Morning" | "Afternoon" | "Night";
  stay_type: "Service" | "Check-out";
  assigned_to: string;
  worked_by: string;
  completed_tasks: string[];
  amenities: Record<string, number>;
  room_issues: Array<{ item: string; condition: "Damaged" | "Missing" }>;
  minibar_consumed?: Array<{
    menu_item_id: string;
    item_name: string;
    quantity: number;
    unit_price: number;
  }>;
  minibar_sale_id?: string | null;
  minibar_posted_at?: string | null;
  minibar_posted_by?: string | null;
  recorded_at: string;
};

export type MaintenanceStatus = "Reported" | "In Progress" | "Fixed" | "Waiting Parts";
export type MaintenanceRequest = {
  id: string;
  property_code: string;
  room_number: string;
  area: "Room" | "Bathroom" | "TV" | "AC" | "Plumbing" | "Electrical" | "WiFi";
  issue: string;
  reported_by: string;
  priority: Priority;
  status: MaintenanceStatus;
  photo_url?: string | null;
  cost?: number | null;
  cost_approved?: boolean;
  fixed_date?: string | null;
  created_at: string;
};

export type GateLog = {
  id: string;
  property_code: string;
  visitor_name: string;
  phone: string;
  visiting_room: string;
  purpose: string;
  id_number?: string | null;
  vehicle_plate?: string | null;
  check_in_time: string;
  check_out_time?: string | null;
  security_officer: string;
  photo_url?: string | null;
};

export type LostFoundStatus = "Kept" | "Claimed";
export type LostFoundItem = {
  id: string;
  property_code: string;
  item: string;
  room_number: string;
  found_by: string;
  date: string;
  status: LostFoundStatus;
};

export type PatrolLog = {
  id: string;
  property_code: string;
  officer: string;
  area: "Parking" | "Corridor" | "Pool";
  time: string;
  note: string;
  photo_url?: string | null;
};

export type IncidentReport = {
  id: string;
  property_code: string;
  date: string;
  room?: string | null;
  type: "Theft" | "Noise" | "Damage" | "Fight" | "Suspicious Activity";
  reported_by: string;
  description: string;
  action_taken: string;
  photo_url?: string | null;
};

export type KeyRecordStatus = "At Reception" | "With Guest" | "With Cleaner" | "Lost";
export type KeyRecord = {
  id: string;
  property_code: string;
  room_number: string;
  key_number: string;
  status: KeyRecordStatus;
  updated_at: string;
  updated_by: string;
};

export type ReservationStatus =
  "Reserved" | "Confirmed Check-In" | "Cancelled" | "Checked-Out" | "No-Show";
export const BOOKING_SOURCES = ["Phone", "Booking.com", "WhatsApp", "Walk-in", "Other"] as const;
export type BookingSource = (typeof BOOKING_SOURCES)[number];
export type PaymentPlan = "Full" | "Partial" | "Pay Later";
export type RatePlan = "Standard Nightly" | "Corporate" | "Group" | "Day Rest";
export type StayExtension = {
  from_date: string;
  from_time: string | null;
  to_date: string;
  to_time: string;
  changed_at: string;
  changed_by: string;
  changed_role: string;
  reason: string;
};
export type Reservation = {
  id: string;
  property_code: string;
  guest_name: string;
  room_number: string | null;
  preferred_room: string | null;
  check_in_date: string;
  check_out_date: string;
  num_guests: number;
  status: ReservationStatus;
  payment_status: string;
  total_amount: number;
  confirmed_by: string | null;
  confirmed_at: string | null;
  check_out_time?: string | null;
  checked_out_at?: string | null;
  checked_out_by?: string | null;
  checked_out_role?: string | null;
  cancelled_at?: string | null;
  cancelled_by?: string | null;
  rate_corrected_at?: string | null;
  rate_corrected_by?: string | null;
  rate_correction_reason?: string | null;
  stay_extensions?: StayExtension[];
  payment_plan?: PaymentPlan;
  payment_due_date?: string | null;
  payment_reason?: string | null;
  cancellation_reason: string | null;
  noShowReason: string | null;
  noShowFee: number | null;
  noShowAt: string | null;
  created_at: string;
  room_conflict_override?: boolean;
  // Front-desk walk-in details (optional for older records).
  booking_source?: BookingSource;
  rate_plan?: RatePlan;
  company_name?: string | null;
  company_room_bill?: boolean;
  company_amount_paid?: number;
  breakfast_included?: boolean;
  check_in_time?: string | null;
  phone?: string | null;
  rate?: number | null;
  amount_paid?: number | null;
  payment_method?: string | null;
  receipt_no?: string | null;
  notes?: string | null;
  discount?: number | null;
  confirmed_role?: string | null;
  group_id?: string | null;
  group_name?: string | null;
  team_members?: TeamMember[];
  booking_com_hotel_id?: string;
  booking_com_reservation_id?: string;
  booking_com_room_index?: string;
  booking_com_room_type_id?: string | null;
  booking_com_currency?: string;
  booking_com_event_hash?: string;
};

export const OTHER_BOOKING_TYPES = [
  "Conference hall",
  "Garden",
  "Catering",
  "Meeting room",
] as const;
export type OtherBookingType = (typeof OTHER_BOOKING_TYPES)[number];
export type ServiceBookingStatus = "Reserved" | "Completed" | "Cancelled";
export type ServiceBooking = {
  id: string;
  property_code: string;
  booking_type: OtherBookingType;
  event_name: string;
  customer_name: string;
  phone: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  attendees: number;
  quoted_price: number;
  status: ServiceBookingStatus;
  notes: string;
  created_at: string;
  created_by: string;
};

export type NoticeType = "Urgent" | "Maintenance" | "Instruction" | "Info" | "Task" | "Event";
export type Priority = "Low" | "Medium" | "High" | "Urgent";
export type Notice = {
  id: string;
  number: number;
  property_code: string;
  title: string;
  message: string;
  type: NoticeType;
  to_department: Department;
  from_user: string;
  from_department: string;
  priority: Priority;
  is_pinned: boolean;
  is_completed: boolean;
  completed_by: string | null;
  completed_photo: string | null;
  audio_url: string | null;
  photo: string | null;
  expiry_date: string | null;
  seen_by: string[];
  created_at: string;
  is_check_in_notice?: boolean;
};

export type MessageType = "chat" | "notice_alert" | "task" | "bot" | "voice";
export type MessageReceiverType = "all_staffs" | "department" | "individual";
export type Message = {
  id: string;
  property_code: string;
  sender_id?: string | null;
  sender_staff_id?: string | null;
  recipient_type?: MessageReceiverType;
  receiver_type?: MessageReceiverType | "all" | "specific";
  receiver_id?: string | null;
  receiver_staff_id?: string | null;
  receiver_staff_name?: string | null;
  from_department: string;
  to_department: Department;
  from_user: string;
  message: string;
  room_number: string | null;
  notice_id: string | null;
  message_type: MessageType;
  is_read: boolean;
  is_pinned?: boolean;
  audio_url: string | null;
  audio_duration: number | null;
  transcription: string | null;
  image?: string | null;
  created_at: string;
};
