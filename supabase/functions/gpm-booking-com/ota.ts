export type BookingComAcknowledgementId = {
  value: string;
  source?: string;
  type?: string;
  date?: string;
};

export type BookingComRoomStay = {
  index: string;
  roomTypeId: string | null;
  checkIn: string;
  checkOut: string;
  guestName: string;
  guestCount: number;
  amount: number;
  currency: string;
};

export type BookingComReservationEvent = {
  action: "new" | "modified" | "cancelled";
  hotelId: string;
  reservationId: string;
  acknowledgementIds: BookingComAcknowledgementId[];
  roomStays: BookingComRoomStay[];
};

type XmlRecord = Record<string, unknown>;

function isRecord(value: unknown): value is XmlRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function child(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function attr(value: unknown, key: string): string | undefined {
  const found = child(value, `@_${key}`);
  return typeof found === "string" || typeof found === "number" ? String(found) : undefined;
}

function text(value: unknown): string | undefined {
  if (typeof value === "string" || typeof value === "number") {
    const result = String(value).trim();
    return result || undefined;
  }
  if (isRecord(value)) return text(value["#text"]);
  return undefined;
}

function first(value: unknown): unknown {
  return asArray(value)[0];
}

function dateOnly(value: string | undefined, field: string): string {
  const date = value?.slice(0, 10) ?? "";
  const parsedDate = new Date(`${date}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(parsedDate.getTime()) ||
    parsedDate.toISOString().slice(0, 10) !== date
  ) {
    throw new Error(`Booking.com reservation is missing a valid ${field} date.`);
  }
  return date;
}

function reservationIds(value: unknown): BookingComAcknowledgementId[] {
  const identifiers = asArray(
    child(child(value, "HotelReservationIDs"), "HotelReservationID"),
  ).flatMap((item): BookingComAcknowledgementId[] => {
    const idValue = attr(item, "ResID_Value");
    if (!idValue) return [];
    const source = attr(item, "ResID_Source");
    const type = attr(item, "ResID_Type");
    const date = attr(item, "ResID_Date");
    return [
      {
        value: idValue,
        ...(source ? { source } : {}),
        ...(type ? { type } : {}),
        ...(date ? { date } : {}),
      } satisfies BookingComAcknowledgementId,
    ];
  });
  if (!identifiers.some((item) => item.type !== "18")) {
    throw new Error("Booking.com reservation does not contain an acknowledgeable reservation ID.");
  }
  return identifiers;
}

function guestName(profilesValue: unknown): string | undefined {
  const profiles = asArray(profilesValue);
  for (const profile of profiles) {
    const infos = asArray(child(profile, "ProfileInfo"));
    for (const info of infos) {
      const customer = child(child(info, "Profile"), "Customer");
      const name = child(customer, "PersonName");
      const given = text(child(name, "GivenName"));
      const surname = text(child(name, "Surname"));
      const combined = [given, surname].filter(Boolean).join(" ").trim();
      if (combined) return combined;
    }
  }
  return undefined;
}

function nameForRoom(resGuests: unknown, roomStay: unknown, globalInfo: unknown): string {
  const guests = asArray(child(resGuests, "ResGuest"));
  const refs = asArray(child(child(roomStay, "ResGuestRPHs"), "ResGuestRPH"))
    .map((reference) => attr(reference, "RPH"))
    .filter((value): value is string => Boolean(value));
  const linkedGuest = guests.find((guest) => refs.includes(attr(guest, "ResGuestRPH") ?? ""));
  const globalGuest = guests[0];
  return (
    guestName(child(linkedGuest, "Profiles")) ??
    guestName(child(globalGuest, "Profiles")) ??
    guestName(child(globalInfo, "Profiles")) ??
    ""
  );
}

function guestCount(roomStay: unknown): number {
  const counts =
    child(child(roomStay, "GuestCounts"), "GuestCount") ??
    child(child(child(roomStay, "TPA_Extensions"), "GuestCounts"), "GuestCount");
  const total = asArray(counts).reduce<number>((sum, item) => {
    const count = Number(attr(item, "Count"));
    return Number.isSafeInteger(count) && count > 0 ? sum + count : sum;
  }, 0);
  if (total > 0) return total;
  const occupancy = Number(text(child(roomStay, "Occupancy")));
  return Number.isSafeInteger(occupancy) && occupancy > 0 ? occupancy : 1;
}

function roomStayDetails(
  roomStay: unknown,
  resGuests: unknown,
  globalInfo: unknown,
): BookingComRoomStay {
  const index = attr(roomStay, "IndexNumber");
  if (!index || !/^\d+$/.test(index)) {
    throw new Error("Booking.com room stay does not contain a valid room index.");
  }
  const timeSpan = child(roomStay, "TimeSpan");
  const total = child(roomStay, "Total");
  const rawAmount = attr(total, "AmountAfterTax") ?? attr(total, "AmountBeforeTax");
  const decimalPlaces = attr(total, "DecimalPlaces");
  const currency = attr(total, "CurrencyCode")?.toUpperCase();
  const amountValue = Number(rawAmount);
  const decimals = Number(decimalPlaces);
  if (
    !rawAmount ||
    !currency ||
    !Number.isFinite(amountValue) ||
    amountValue < 0 ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 4
  ) {
    throw new Error("Booking.com reservation has invalid or incomplete price details.");
  }
  const givenName = nameForRoom(resGuests, roomStay, globalInfo);
  if (!givenName) {
    throw new Error("Booking.com reservation does not contain a guest name.");
  }
  const roomType = first(
    asArray(child(child(roomStay, "RoomTypes"), "RoomType")).map((item) =>
      attr(item, "RoomTypeCode"),
    ),
  );

  return {
    index,
    roomTypeId: typeof roomType === "string" ? roomType : null,
    checkIn: dateOnly(attr(timeSpan, "Start"), "check-in"),
    checkOut: dateOnly(attr(timeSpan, "End"), "check-out"),
    guestName: givenName.slice(0, 160),
    guestCount: guestCount(roomStay),
    amount: amountValue / 10 ** decimals,
    currency,
  };
}

function normalizeEvent(
  value: unknown,
  kind: "new" | "modified",
  expectedHotelId: string,
): BookingComReservationEvent {
  const info = child(value, "ResGlobalInfo");
  const ids = reservationIds(info);
  const primaryId =
    ids.find((item) => item.type === "14") ?? ids.find((item) => item.type !== "18");
  if (!primaryId || !/^[a-zA-Z0-9_-]{1,60}$/.test(primaryId.value)) {
    throw new Error("Booking.com reservation ID is invalid.");
  }
  const roomStays = asArray(child(child(value, "RoomStays"), "RoomStay"));
  const rawStatus = (attr(value, "ResStatus") ?? attr(value, "Status") ?? "").toLowerCase();
  const action = kind === "modified" && /cancel/.test(rawStatus) ? "cancelled" : kind;
  const roomDetails = roomStays.map((stay) =>
    roomStayDetails(stay, child(value, "ResGuests"), info),
  );
  if (action !== "cancelled" && roomDetails.length === 0) {
    throw new Error("Booking.com reservation does not contain a room stay.");
  }
  const hotelCodes = roomStays
    .map((stay) => attr(child(stay, "BasicPropertyInfo"), "HotelCode"))
    .filter((hotelCode): hotelCode is string => Boolean(hotelCode));
  const hotelId = hotelCodes[0] ?? expectedHotelId;
  if (
    !/^\d{1,20}$/.test(hotelId) ||
    hotelId !== expectedHotelId ||
    hotelCodes.some((hotelCode) => hotelCode !== expectedHotelId)
  ) {
    throw new Error("Booking.com returned a reservation for an unexpected property.");
  }
  return {
    action,
    hotelId,
    reservationId: primaryId.value,
    acknowledgementIds: ids,
    roomStays: roomDetails,
  };
}

export function parseBookingComReservations(
  parsedXml: unknown,
  kind: "new" | "modified",
  expectedHotelId: string,
): BookingComReservationEvent[] {
  if (!isRecord(parsedXml)) throw new Error("Booking.com returned an invalid XML response.");
  const rootName = kind === "new" ? "OTA_HotelResNotifRQ" : "OTA_HotelResModifyNotifRQ";
  const root = parsedXml[rootName];
  if (!isRecord(root)) throw new Error("Booking.com returned an unexpected reservation response.");

  const collection =
    kind === "new"
      ? asArray(child(child(root, "HotelReservations"), "HotelReservation"))
      : asArray(child(child(root, "HotelResModifies"), "HotelResModify"));
  return collection.map((item) => normalizeEvent(item, kind, expectedHotelId));
}
