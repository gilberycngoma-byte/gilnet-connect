import { XMLParser } from "fast-xml-parser";
import { describe, expect, it } from "vitest";
import { parseBookingComReservations } from "../../supabase/functions/gpm-booking-com/ota";

const parser = new XMLParser({
  attributeNamePrefix: "@_",
  ignoreAttributes: false,
  parseAttributeValue: false,
  removeNSPrefix: true,
  trimValues: true,
});

const newReservation = `<?xml version="1.0"?>
<OTA_HotelResNotifRQ xmlns="http://www.opentravel.org/OTA/2003/05">
  <HotelReservations>
    <HotelReservation>
      <RoomStays>
        <RoomStay IndexNumber="4">
          <RoomTypes><RoomType RoomTypeCode="123"/></RoomTypes>
          <TimeSpan Start="2026-12-04" End="2026-12-06"/>
          <GuestCounts><GuestCount Count="2" AgeQualifyingCode="10"/></GuestCounts>
          <Total AmountAfterTax="12550" DecimalPlaces="2" CurrencyCode="ZMW"/>
          <BasicPropertyInfo HotelCode="98765"/>
          <ResGuestRPHs><ResGuestRPH RPH="2"/></ResGuestRPHs>
        </RoomStay>
      </RoomStays>
      <ResGuests>
        <ResGuest ResGuestRPH="1">
          <Profiles><ProfileInfo><Profile><Customer><PersonName>
            <GivenName>Other</GivenName><Surname>Guest</Surname>
          </PersonName></Customer></Profile></ProfileInfo></Profiles>
        </ResGuest>
        <ResGuest ResGuestRPH="2">
          <Profiles><ProfileInfo><Profile><Customer><PersonName>
            <GivenName>Jane</GivenName><Surname>Doe</Surname>
          </PersonName></Customer></Profile></ProfileInfo></Profiles>
        </ResGuest>
      </ResGuests>
      <ResGlobalInfo>
        <HotelReservationIDs>
          <HotelReservationID ResID_Value="456789" ResID_Date="2026-11-25T10:00:00"/>
        </HotelReservationIDs>
      </ResGlobalInfo>
    </HotelReservation>
  </HotelReservations>
</OTA_HotelResNotifRQ>`;

describe("Booking.com OTA reservation parsing", () => {
  it("normalizes names, dates, room identity, amounts, and acknowledgement IDs", () => {
    const [event] = parseBookingComReservations(parser.parse(newReservation), "new", "98765");

    expect(event).toMatchObject({
      action: "new",
      hotelId: "98765",
      reservationId: "456789",
      acknowledgementIds: [
        {
          value: "456789",
          date: "2026-11-25T10:00:00",
        },
      ],
      roomStays: [
        {
          index: "4",
          roomTypeId: "123",
          checkIn: "2026-12-04",
          checkOut: "2026-12-06",
          guestName: "Jane Doe",
          guestCount: 2,
          amount: 125.5,
          currency: "ZMW",
        },
      ],
    });
  });

  it("accepts a cancellation message without room details", () => {
    const xml = `<?xml version="1.0"?>
    <OTA_HotelResModifyNotifRQ xmlns="http://www.opentravel.org/OTA/2003/05">
      <HotelResModifies>
        <HotelResModify ResStatus="Cancelled">
          <ResGlobalInfo><HotelReservationIDs>
            <HotelReservationID ResID_Value="456789"/>
          </HotelReservationIDs></ResGlobalInfo>
        </HotelResModify>
      </HotelResModifies>
    </OTA_HotelResModifyNotifRQ>`;
    const [event] = parseBookingComReservations(parser.parse(xml), "modified", "98765");

    expect(event).toMatchObject({
      action: "cancelled",
      hotelId: "98765",
      reservationId: "456789",
      roomStays: [],
    });
  });

  it("rejects a response for a different property instead of importing it", () => {
    expect(() => parseBookingComReservations(parser.parse(newReservation), "new", "12345")).toThrow(
      "unexpected property",
    );
  });

  it("rejects invalid reservation dates", () => {
    const invalidXml = newReservation.replace('Start="2026-12-04"', 'Start="2026-02-31"');
    expect(() => parseBookingComReservations(parser.parse(invalidXml), "new", "98765")).toThrow(
      "valid check-in date",
    );
  });

  it("rejects incomplete price information", () => {
    const invalidXml = newReservation.replace('CurrencyCode="ZMW"', 'CurrencyCode=""');
    expect(() => parseBookingComReservations(parser.parse(invalidXml), "new", "98765")).toThrow(
      "invalid or incomplete price details",
    );
  });
});
