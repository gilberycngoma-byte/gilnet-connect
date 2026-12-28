import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Archive, CalendarDays } from "lucide-react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { attendanceBoard } from "@/lib/attendance.functions";
import {
  archiveMonthDays,
  archiveMonthsForYear,
  archiveWeekDays,
  archiveWeeksForYear,
} from "@/lib/records-archive";
import { money } from "@/lib/payments";
import { buildSalesRows, type SalesRow } from "@/lib/salesReport";
import { buildRestaurantSalesRows, type RestaurantSalesRow } from "@/lib/restaurantSalesReport";
import type { Sale } from "@/lib/restaurant";
import type { Reservation, Room } from "@/lib/types";

type ArchiveCategory = "attendance" | "restaurant" | "bar" | "room-sales" | "reservations";
type ArchivePeriod = "weekly" | "monthly" | "yearly";

const categories: Array<{ value: ArchiveCategory; label: string }> = [
  { value: "attendance", label: "Staff Attendance" },
  { value: "restaurant", label: "Restaurant Sales" },
  { value: "bar", label: "Bar Sales" },
  { value: "room-sales", label: "Room Sales" },
  { value: "reservations", label: "Reservations" },
];

const periods: Array<{ value: ArchivePeriod; label: string }> = [
  { value: "weekly", label: "Weekly folders" },
  { value: "monthly", label: "Monthly folders" },
  { value: "yearly", label: "Yearly folders" },
];

function currentYear() {
  return new Date().getFullYear();
}

function monthLabel(month: string) {
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  return new Date(Date.UTC(year, monthNumber - 1, 1)).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function AttendanceRows({ rows }: { rows: Awaited<ReturnType<typeof attendanceBoard>>["rows"] }) {
  if (!rows.length) {
    return <p className="p-4 text-sm text-muted-foreground">No attendance records for this day.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[760px] text-left text-sm">
        <thead className="border-b bg-muted/40">
          <tr>
            {[
              "Staff member",
              "Department",
              "Shift",
              "Check-in",
              "Check-out",
              "Method",
              "Status",
            ].map((heading) => (
              <th key={heading} className="p-2">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-b">
              <td className="p-2">{row.staff_name}</td>
              <td className="p-2">{row.department}</td>
              <td className="p-2">{row.shift_pattern}</td>
              <td className="p-2">{row.check_in || "—"}</td>
              <td className="p-2">{row.check_out || "—"}</td>
              <td className="p-2">{row.check_in_method}</td>
              <td className="p-2">{row.is_late ? `Late · ${row.late_minutes} min` : "On time"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SalesRows({ rows, type }: { rows: RestaurantSalesRow[]; type: "restaurant" | "bar" }) {
  if (!rows.length) {
    return (
      <p className="p-4 text-sm text-muted-foreground">No {type} sales recorded for this day.</p>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[760px] text-left text-sm">
        <thead className="border-b bg-muted/40">
          <tr>
            {["Receipt", "Room / table", "Items", "Quantity", "Total", "Payment", "Status"].map(
              (heading) => (
                <th key={heading} className="p-2">
                  {heading}
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.receiptNumber} className="border-b">
              <td className="p-2">{row.receiptNumber}</td>
              <td className="p-2">{row.roomNumber}</td>
              <td className="p-2">{row.itemName || row.beveragesAndOther || row.roomService}</td>
              <td className="p-2">{row.totalQuantity}</td>
              <td className="p-2">{money(row.totalSales)}</td>
              <td className="p-2">{row.paymentMethod}</td>
              <td className="p-2">{row.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RecordsArchive({
  propertyCode,
  rooms,
  reservations,
  sales,
}: {
  propertyCode: string;
  rooms: Room[];
  reservations: Reservation[];
  sales: Sale[];
}) {
  const [category, setCategory] = useState<ArchiveCategory>("attendance");
  const [period, setPeriod] = useState<ArchivePeriod>("weekly");
  const [year, setYear] = useState(String(currentYear()));
  const [folder, setFolder] = useState("");
  const [openDate, setOpenDate] = useState<string | null>(null);
  const parsedYear = Number(year);
  const validYear = Number.isInteger(parsedYear) && parsedYear >= 1 && parsedYear <= 9999;
  const weeks = validYear ? archiveWeeksForYear(parsedYear) : [];
  const months = validYear ? archiveMonthsForYear(parsedYear) : [];
  const folderChoices =
    period === "weekly"
      ? weeks.map((week, index) => ({
          value: week.start,
          label: `Week ${index + 1} · ${week.start} – ${week.end}`,
        }))
      : months.map((month) => ({ value: month, label: monthLabel(month) }));
  const days =
    folder && period === "weekly"
      ? archiveWeekDays(folder)
      : folder
        ? archiveMonthDays(folder)
        : [];
  const attendanceQuery = useQuery({
    queryKey: ["records-archive-attendance", propertyCode, openDate],
    enabled: category === "attendance" && !!openDate,
    queryFn: () => {
      if (!openDate) throw new Error("Choose an archive date.");
      return attendanceBoard({ data: { date: openDate } });
    },
  });
  const dayRecords = useMemo(() => {
    if (!openDate || category === "attendance") return null;
    try {
      if (category === "restaurant" || category === "bar") {
        return {
          kind: "sales" as const,
          rows: buildRestaurantSalesRows(
            sales,
            openDate,
            openDate,
            category === "bar" ? "bar" : "restaurant",
          ),
          error: "",
        };
      }
      if (category === "room-sales") {
        return {
          kind: "room-sales" as const,
          rows: buildSalesRows(rooms, reservations, sales, openDate, openDate),
          error: "",
        };
      }
      return {
        kind: "reservations" as const,
        rows: reservations.filter(
          (reservation) =>
            reservation.check_in_date === openDate ||
            (reservation.status !== "Cancelled" &&
              reservation.status !== "No-Show" &&
              reservation.check_in_date < openDate &&
              reservation.check_out_date > openDate),
        ),
        error: "",
      };
    } catch (error) {
      return {
        kind:
          category === "room-sales"
            ? ("room-sales" as const)
            : category === "reservations"
              ? ("reservations" as const)
              : ("sales" as const),
        rows: [] as never[],
        error: error instanceof Error ? error.message : "Could not load records for this day.",
      };
    }
  }, [category, openDate, reservations, rooms, sales]);

  const selectCategory = (value: ArchiveCategory) => {
    setCategory(value);
    setOpenDate(null);
  };
  const selectPeriod = (value: ArchivePeriod) => {
    setPeriod(value);
    setFolder("");
    setOpenDate(null);
  };
  const yearInputId = "records-archive-year";

  return (
    <section
      className="rounded-2xl border bg-card p-5 shadow-sm"
      aria-labelledby="records-archive-heading"
    >
      <h2 id="records-archive-heading" className="flex items-center gap-2 text-lg font-bold">
        <Archive className="h-5 w-5 text-primary" /> Records folders
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Open a weekly, monthly, or yearly folder, then choose any day to view its records.
      </p>
      <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Record category">
        {categories.map((item) => (
          <Button
            key={item.value}
            type="button"
            variant={category === item.value ? "default" : "outline"}
            aria-pressed={category === item.value}
            onClick={() => selectCategory(item.value)}
          >
            {item.label}
          </Button>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <div className="grid gap-1">
          <Label htmlFor={yearInputId}>Archive year</Label>
          <Input
            id={yearInputId}
            type="number"
            min="1900"
            max="9999"
            value={year}
            className="w-32"
            onChange={(event) => {
              setYear(event.currentTarget.value);
              setFolder("");
              setOpenDate(null);
            }}
          />
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Folder period">
          {periods.map((item) => (
            <Button
              key={item.value}
              type="button"
              variant={period === item.value ? "default" : "outline"}
              aria-pressed={period === item.value}
              onClick={() => selectPeriod(item.value)}
            >
              {item.label}
            </Button>
          ))}
        </div>
      </div>
      {period === "yearly" && (
        <p className="mt-4 rounded-lg bg-brand-soft p-3 text-sm font-medium">
          Year folder · {year || "Choose a year"} · select a month folder to open its days.
        </p>
      )}
      <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {folderChoices.map((choice) => (
          <Button
            key={choice.value}
            type="button"
            variant={folder === choice.value ? "default" : "outline"}
            className="justify-start"
            aria-pressed={folder === choice.value}
            onClick={() => {
              setFolder(choice.value);
              setOpenDate(null);
            }}
          >
            <CalendarDays className="mr-2 h-4 w-4" />
            {choice.label}
          </Button>
        ))}
      </div>
      {folder && days.length > 0 && (
        <Accordion
          type="single"
          collapsible
          value={openDate ?? undefined}
          onValueChange={(value) => setOpenDate(value || null)}
          className="mt-4 rounded-xl border px-4"
        >
          {days.map((date) => (
            <AccordionItem key={date} value={date}>
              <AccordionTrigger>{date}</AccordionTrigger>
              <AccordionContent>
                {category === "attendance" ? (
                  attendanceQuery.isPending && openDate === date ? (
                    <p className="p-4 text-sm text-muted-foreground">Loading attendance…</p>
                  ) : attendanceQuery.error && openDate === date ? (
                    <p role="alert" className="p-4 text-sm text-destructive">
                      Could not load attendance. {attendanceQuery.error.message}
                    </p>
                  ) : (
                    <AttendanceRows
                      rows={openDate === date ? (attendanceQuery.data?.rows ?? []) : []}
                    />
                  )
                ) : dayRecords?.error ? (
                  <p role="alert" className="p-4 text-sm text-destructive">
                    {dayRecords.error}
                  </p>
                ) : category === "restaurant" || category === "bar" ? (
                  <SalesRows
                    rows={openDate === date && dayRecords?.kind === "sales" ? dayRecords.rows : []}
                    type={category}
                  />
                ) : category === "room-sales" ? (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[780px] text-left text-sm">
                      <thead className="border-b bg-muted/40">
                        <tr>
                          {[
                            "Guest",
                            "Room",
                            "Check-in",
                            "Check-out",
                            "Nights",
                            "Revenue",
                            "Paid",
                            "Balance",
                          ].map((heading) => (
                            <th key={heading} className="p-2">
                              {heading}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {(openDate === date && dayRecords?.kind === "room-sales"
                          ? dayRecords.rows
                          : ([] as SalesRow[])
                        ).map((row, index) => (
                          <tr key={`${row.room}-${row.guest}-${index}`} className="border-b">
                            <td className="p-2">{row.guest}</td>
                            <td className="p-2">{row.room}</td>
                            <td className="p-2">{row.checkIn}</td>
                            <td className="p-2">{row.checkOut}</td>
                            <td className="p-2">{row.nights}</td>
                            <td className="p-2">{money(row.revenue)}</td>
                            <td className="p-2">{money(row.amountPaid)}</td>
                            <td className="p-2">{money(row.balance)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {openDate === date &&
                      dayRecords?.kind === "room-sales" &&
                      !dayRecords.rows.length && (
                        <p className="p-4 text-sm text-muted-foreground">
                          No room sales for this day.
                        </p>
                      )}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[680px] text-left text-sm">
                      <thead className="border-b bg-muted/40">
                        <tr>
                          {[
                            "Guest",
                            "Room",
                            "Status",
                            "Check-in",
                            "Check-out",
                            "Amount",
                            "Payment",
                          ].map((heading) => (
                            <th key={heading} className="p-2">
                              {heading}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {(openDate === date && dayRecords?.kind === "reservations"
                          ? dayRecords.rows
                          : ([] as Reservation[])
                        ).map((reservation) => (
                          <tr key={reservation.id} className="border-b">
                            <td className="p-2">{reservation.guest_name}</td>
                            <td className="p-2">
                              {reservation.room_number ?? reservation.preferred_room ?? "—"}
                            </td>
                            <td className="p-2">{reservation.status}</td>
                            <td className="p-2">{reservation.check_in_date}</td>
                            <td className="p-2">{reservation.check_out_date}</td>
                            <td className="p-2">{money(reservation.total_amount)}</td>
                            <td className="p-2">{reservation.payment_status}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {openDate === date &&
                      dayRecords?.kind === "reservations" &&
                      !dayRecords.rows.length && (
                        <p className="p-4 text-sm text-muted-foreground">
                          No reservations for this day.
                        </p>
                      )}
                  </div>
                )}
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      )}
      {!folder && (
        <p className="mt-4 rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          Choose a folder to view its dates.
        </p>
      )}
    </section>
  );
}
