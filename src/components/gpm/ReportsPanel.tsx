import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Download, FileSpreadsheet, FileText, Printer } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RecordsArchive } from "@/components/gpm/RecordsArchive";
import { can, useSession } from "@/lib/auth";
import { keys, useStored } from "@/lib/db";
import { createDailyReport } from "@/lib/report";
import {
  SALES_HEADERS,
  buildSalesRows,
  downloadSalesExcel,
  generateSalesReportPdf,
  type SalesRow,
} from "@/lib/salesReport";
import {
  buildRestaurantSalesRows,
  downloadRestaurantSalesExcel,
  generateRestaurantSalesReportPdf,
  type RestaurantSalesScope,
} from "@/lib/restaurantSalesReport";
import { money } from "@/lib/payments";
import type { HousekeepingShiftReport, Notice, Property, Reservation, Room } from "@/lib/types";
import type { Sale } from "@/lib/restaurant";

function useReportData() {
  const s = useSession();
  const c = s?.property_code ?? "";
  return {
    session: s,
    property: useStored<Property | null>(keys.property(c), null),
    rooms: useStored<Room[]>(keys.rooms(c), []),
    reservations: useStored<Reservation[]>(keys.reservations(c), []),
    notices: useStored<Notice[]>(keys.notices(c), []),
    sales: useStored<Sale[]>(keys.sales(c), []),
    housekeepingReports: useStored<HousekeepingShiftReport[]>(keys.housekeepingReports(c), []),
  };
}

export function ReportButton() {
  const d = useReportData();
  const printedBy = `${d.session?.user_name ?? "Unknown"} (${d.session?.role ?? "Unknown"})`;
  return (
    <Button
      variant="outline"
      onClick={() =>
        createDailyReport(
          d.property,
          d.rooms,
          d.reservations,
          d.notices,
          d.sales,
          undefined,
          printedBy,
          d.housekeepingReports,
        ).save(`GILNET-Report-${new Date().toISOString().slice(0, 10)}.pdf`)
      }
    >
      <Download className="h-4 w-4" /> Export
    </Button>
  );
}

const today = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

function salesPreviewValues(row: SalesRow): (string | number)[] {
  return [
    row.date,
    row.guest,
    row.pax,
    row.room,
    row.type,
    row.checkIn,
    row.checkOut,
    row.nights,
    money(row.rate),
    money(row.laundryPrice),
    row.laundryQty,
    money(row.revenue),
    row.method,
    row.status,
    money(row.amountPaid),
    money(row.balance),
    row.receipt,
    row.occupancy,
    row.actualCheckIn,
    [row.checkedInBy, row.checkInRole].filter(Boolean).join(" / "),
    row.scheduledCheckOutTime,
    row.actualCheckOut,
    [row.checkedOutBy, row.checkOutRole].filter(Boolean).join(" / "),
    row.paymentPlan,
    row.dueDate,
    row.balanceReason,
    row.extensionHistory,
  ];
}

export function ReportsPanel() {
  const d = useReportData();
  const name = d.property?.name ?? d.session?.property_code ?? "Property";
  const printedBy = `${d.session?.user_name ?? "Unknown"} (${d.session?.role ?? "Unknown"})`;
  const [sFrom, setSFrom] = useState(today());
  const [sTo, setSTo] = useState(today());
  const [reportsExpanded, setReportsExpanded] = useState(true);
  const [reportType, setReportType] = useState<"room-status" | "restaurant-sales" | "bar-sales">(
    typeof window !== "undefined" && window.location.hash === "#restaurant-summary"
      ? "restaurant-sales"
      : "room-status",
  );
  useEffect(() => {
    if (window.location.hash === "#restaurant-summary") {
      setReportType("restaurant-sales");
    }
  }, []);
  const restaurantScope: RestaurantSalesScope = reportType === "bar-sales" ? "bar" : "restaurant";
  const restaurantTitle = reportType === "bar-sales" ? "Bar Sales" : "Restaurant Sales";
  const restaurantReport = useMemo(() => {
    try {
      return {
        rows: buildRestaurantSalesRows(d.sales, sFrom, sTo, restaurantScope),
        error: "",
      };
    } catch (error) {
      return {
        rows: [],
        error:
          error instanceof Error ? error.message : "Could not prepare the restaurant sales report.",
      };
    }
  }, [d.sales, restaurantScope, sFrom, sTo]);
  const salesReport = useMemo(() => {
    try {
      return { rows: buildSalesRows(d.rooms, d.reservations, d.sales, sFrom, sTo), error: "" };
    } catch (error) {
      return {
        rows: [],
        error: error instanceof Error ? error.message : "Could not prepare the sales report.",
      };
    }
  }, [d.rooms, d.reservations, d.sales, sFrom, sTo]);
  if (!can(d.session?.role, "reports"))
    return (
      <p className="text-sm text-muted-foreground">
        Reports are available to front desk, supervisors and managers.
      </p>
    );
  const getSalesRows = () => {
    if (!sFrom || !sTo || sFrom > sTo) {
      toast.error("Choose a valid report start date and end date.");
      return null;
    }
    if (salesReport.error) {
      toast.error(salesReport.error);
      return null;
    }
    return salesReport.rows;
  };
  const exportSalesExcel = async () => {
    const rows = getSalesRows();
    if (!rows) return;
    try {
      await downloadSalesExcel(name, rows, sFrom, sTo, printedBy);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not export the Excel report.");
    }
  };
  const exportSalesPdf = (print = false) => {
    const rows = getSalesRows();
    if (!rows) return;
    const report = generateSalesReportPdf(name, rows, sFrom, sTo, printedBy);
    if (print) {
      report.doc.autoPrint();
      window.open(report.doc.output("bloburl"), "_blank");
    } else {
      report.doc.save(report.filename);
    }
  };
  const exportRestaurantExcel = async () => {
    if (restaurantReport.error) {
      toast.error(restaurantReport.error);
      return;
    }
    try {
      await downloadRestaurantSalesExcel(
        name,
        restaurantReport.rows,
        sFrom,
        sTo,
        printedBy,
        restaurantTitle,
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not export the Excel report.");
    }
  };
  const exportRestaurantPdf = (print = false) => {
    if (restaurantReport.error) {
      toast.error(restaurantReport.error);
      return;
    }
    const report = generateRestaurantSalesReportPdf(
      name,
      restaurantReport.rows,
      sFrom,
      sTo,
      printedBy,
      restaurantTitle,
    );
    if (print) {
      report.doc.autoPrint();
      window.open(report.doc.output("bloburl"), "_blank");
    } else {
      report.doc.save(report.filename);
    }
  };
  return (
    <div className={`space-y-6 ${reportsExpanded ? "" : "[&>*:not(:first-child)]:hidden"}`}>
      <div className="flex items-center justify-between gap-3 rounded-2xl border bg-card p-4">
        <h2 className="text-lg font-semibold">Reports folder</h2>
        <Button
          type="button"
          variant="outline"
          aria-expanded={reportsExpanded}
          onClick={() => setReportsExpanded((expanded) => !expanded)}
        >
          <ChevronDown
            className={`h-4 w-4 transition-transform ${reportsExpanded ? "" : "-rotate-90"}`}
          />
          {reportsExpanded ? "Fold reports" : "Unfold reports"}
        </Button>
      </div>
      <div role="group" aria-label="Report type" className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant={reportType === "room-status" ? "default" : "outline"}
          aria-pressed={reportType === "room-status"}
          onClick={() => setReportType("room-status")}
        >
          Room Status
        </Button>
        <Button
          type="button"
          variant={reportType === "restaurant-sales" ? "default" : "outline"}
          aria-pressed={reportType === "restaurant-sales"}
          onClick={() => setReportType("restaurant-sales")}
        >
          Restaurant Sales
        </Button>
        <Button
          type="button"
          variant={reportType === "bar-sales" ? "default" : "outline"}
          aria-pressed={reportType === "bar-sales"}
          onClick={() => setReportType("bar-sales")}
        >
          Bar Sales
        </Button>
      </div>
      <RecordsArchive
        propertyCode={d.session?.property_code ?? ""}
        rooms={d.rooms}
        reservations={d.reservations}
        sales={d.sales}
      />
      {reportType === "room-status" ? (
        <>
          <section className="rounded-2xl border bg-card p-5 shadow-sm">
            <h2 className="flex items-center gap-2 text-lg font-bold">
              <FileSpreadsheet className="h-5 w-5 text-primary" /> Room Status Sales Report
            </h2>
            <div className="mt-4 flex flex-wrap items-end gap-3">
              <div>
                <Label htmlFor="sales-from">Date from</Label>
                <Input
                  id="sales-from"
                  required
                  type="date"
                  value={sFrom}
                  onChange={(e) => setSFrom(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="sales-to">Date to</Label>
                <Input
                  id="sales-to"
                  required
                  type="date"
                  value={sTo}
                  onChange={(e) => setSTo(e.target.value)}
                />
              </div>
              <Button
                disabled={!sFrom || !sTo || sFrom > sTo}
                onClick={() => void exportSalesExcel()}
              >
                <Download /> Export Excel
              </Button>
              <Button
                disabled={!sFrom || !sTo || sFrom > sTo}
                variant="outline"
                onClick={() => exportSalesPdf()}
              >
                <FileText /> Export PDF
              </Button>
              <Button
                disabled={!sFrom || !sTo || sFrom > sTo}
                variant="outline"
                onClick={() => exportSalesPdf(true)}
              >
                <Printer /> Print PDF
              </Button>
            </div>
          </section>
          <section id="restaurant-summary" className="rounded-2xl border bg-card p-5 shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[2500px] text-left text-xs">
                <thead className="bg-report-blue text-primary-foreground">
                  <tr>
                    {SALES_HEADERS.map((header) => (
                      <th key={header} className="whitespace-nowrap p-2">
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {salesReport.rows.map((row, index) => (
                    <tr
                      key={`${row.room}-${row.guest}-${row.checkIn}-${index}`}
                      className={index % 2 ? "bg-muted" : "bg-card"}
                    >
                      {salesPreviewValues(row).map((value, cellIndex) => (
                        <td
                          key={`${SALES_HEADERS[cellIndex]}-${cellIndex}`}
                          className={`p-2 ${cellIndex === 26 ? "whitespace-pre-wrap" : "whitespace-nowrap"}`}
                        >
                          {value}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {!salesReport.rows.length && !salesReport.error && (
                    <tr>
                      <td
                        colSpan={SALES_HEADERS.length}
                        className="p-6 text-center text-muted-foreground"
                      >
                        No room stays recorded for this period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {salesReport.error ? (
              <p role="alert" className="mt-4 text-sm text-destructive">
                {salesReport.error}
              </p>
            ) : (
              <p className="mt-3 text-sm font-bold">
                Stays: {salesReport.rows.length} · Nights:{" "}
                {salesReport.rows.reduce((sum, row) => sum + row.nights, 0)} · Revenue:{" "}
                {money(salesReport.rows.reduce((sum, row) => sum + row.revenue, 0))} · Payments:{" "}
                {money(salesReport.rows.reduce((sum, row) => sum + row.amountPaid, 0))} ·
                Outstanding: {money(salesReport.rows.reduce((sum, row) => sum + row.balance, 0))} ·
                Printed by {printedBy}
              </p>
            )}
          </section>
        </>
      ) : (
        <section className="rounded-2xl border bg-card p-5 shadow-sm">
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <FileSpreadsheet className="h-5 w-5 text-primary" /> {restaurantTitle} Report
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {reportType === "bar-sales"
              ? "Bar sales only. Laundry is excluded."
              : "Includes restaurant and room-service sales. Bar transactions are in Bar Sales."}
          </p>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <div>
              <Label htmlFor="restaurant-sales-from">Date from</Label>
              <Input
                id="restaurant-sales-from"
                required
                type="date"
                value={sFrom}
                onChange={(e) => setSFrom(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="restaurant-sales-to">Date to</Label>
              <Input
                id="restaurant-sales-to"
                required
                type="date"
                value={sTo}
                onChange={(e) => setSTo(e.target.value)}
              />
            </div>
            <Button
              disabled={!sFrom || !sTo || sFrom > sTo}
              onClick={() => void exportRestaurantExcel()}
            >
              <Download /> Export Excel
            </Button>
            <Button
              disabled={!sFrom || !sTo || sFrom > sTo}
              variant="outline"
              onClick={() => exportRestaurantPdf()}
            >
              <FileText /> Export PDF
            </Button>
            <Button
              disabled={!sFrom || !sTo || sFrom > sTo}
              variant="outline"
              onClick={() => exportRestaurantPdf(true)}
            >
              <Printer /> Print PDF
            </Button>
          </div>
          {restaurantReport.error ? (
            <p role="alert" className="mt-4 text-sm text-destructive">
              {restaurantReport.error}
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[1500px] text-left text-xs">
                <thead className="bg-report-blue text-primary-foreground">
                  <tr>
                    {(reportType === "bar-sales"
                      ? [
                          "Date",
                          "Room Number",
                          "Item Name",
                          "Qty",
                          "Price",
                          "Total Sales",
                          "Payment Method",
                          "Status",
                          "Comments",
                          "Receipt Number",
                        ]
                      : [
                          "Date",
                          "Room Number",
                          "Item Name",
                          "Qty",
                          "Price",
                          "Beverages and Other",
                          "Bev. and Other Price",
                          "Qty",
                          "Room Service",
                          "Room Service Qty",
                          "Total Sales Qty",
                          "Total Sales",
                          "Payment Method",
                          "Status",
                          "Comments",
                          "Receipt Number",
                        ]
                    ).map((header, index) => (
                      <th key={`${header}-${index}`} className="p-2">
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {restaurantReport.rows.map((row, index) => {
                    const values =
                      reportType === "bar-sales"
                        ? [
                            row.date,
                            row.roomNumber,
                            row.itemName,
                            row.quantity || "",
                            row.quantity ? money(row.price) : "",
                            money(row.totalSales),
                            row.paymentMethod,
                            row.status,
                            row.comments,
                            row.receiptNumber,
                          ]
                        : [
                            row.date,
                            row.roomNumber,
                            row.itemName,
                            row.quantity || "",
                            row.quantity ? money(row.price) : "",
                            row.beveragesAndOther,
                            row.beveragesQuantity ? money(row.beveragesPrice) : "",
                            row.beveragesQuantity || "",
                            row.roomService,
                            row.roomServiceQuantity || "",
                            row.totalQuantity,
                            money(row.totalSales),
                            row.paymentMethod,
                            row.status,
                            row.comments,
                            row.receiptNumber,
                          ];
                    return (
                      <tr key={row.receiptNumber} className={index % 2 ? "bg-muted" : "bg-card"}>
                        {values.map((value, valueIndex) => (
                          <td key={`${row.receiptNumber}-${valueIndex}`} className="p-2">
                            {value}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                  {!restaurantReport.rows.length && (
                    <tr>
                      <td
                        colSpan={reportType === "bar-sales" ? 10 : 16}
                        className="p-6 text-center text-muted-foreground"
                      >
                        No {reportType === "bar-sales" ? "bar" : "restaurant"} sales recorded for
                        this period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
              <p className="mt-3 text-sm font-bold">
                Transactions: {restaurantReport.rows.length} · Total quantity:{" "}
                {restaurantReport.rows.reduce((sum, row) => sum + row.totalQuantity, 0)} · Total
                sales: {money(restaurantReport.rows.reduce((sum, row) => sum + row.totalSales, 0))}{" "}
                · Printed by {printedBy}
              </p>
            </div>
          )}
        </section>
      )}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-card p-5 shadow-sm">
        <div>
          <h2 className="text-lg font-bold">Daily operations report (PDF)</h2>
          <p className="text-sm text-muted-foreground">
            Occupancy, arrivals, tasks and restaurant sales.
          </p>
        </div>
        <ReportButton />
      </section>
    </div>
  );
}
