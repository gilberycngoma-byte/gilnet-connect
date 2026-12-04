import { code128, drawingSVG } from "bwip-js";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { money } from "./payments";
import type { PaymentRecord, Reservation } from "./types";

export function createInvoiceBarcodeSvg(invoiceNo: string): string {
  return code128(
    {
      bcid: "code128",
      text: invoiceNo,
      height: 12,
      includetext: true,
      textxalign: "center",
      textsize: 8,
      paddingwidth: 8,
      paddingheight: 2,
    },
    drawingSVG(),
  );
}

export async function generateGuestPaymentInvoicePdf(
  propertyName: string,
  reservation: Reservation,
  payment: PaymentRecord,
) {
  const doc = new jsPDF("portrait", "mm", "a5");
  const pageWidth = doc.internal.pageSize.getWidth();
  const invoiceNo = payment.invoice_no?.trim() || payment.reference?.trim() || payment.id;
  const accommodation =
    payment.accommodation_total ??
    Math.min(payment.folio_total ?? reservation.total_amount, reservation.total_amount);
  const additionalCharges = Math.max(0, (payment.folio_total ?? accommodation) - accommodation);
  const companyPayment = payment.billing_party === "Company";

  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text(propertyName, pageWidth / 2, 16, { align: "center", maxWidth: pageWidth - 24 });
  doc.setFontSize(12);
  doc.text(
    companyPayment ? "COMPANY ACCOMMODATION INVOICE" : "GUEST PAYMENT INVOICE",
    pageWidth / 2,
    25,
    { align: "center" },
  );

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.text(`Invoice No: ${invoiceNo}`, 12, 35);
  doc.text(`Paid on: ${new Date(payment.date).toLocaleString()}`, 12, 41);
  doc.text(
    `${companyPayment ? "Company" : payment.group_id ? "Group" : "Guest"}: ${payment.company_name ?? payment.group_name ?? payment.guest_name ?? reservation.guest_name}`,
    12,
    47,
  );
  doc.text(
    `Room${(payment.room_numbers?.length ?? 0) > 1 ? "s" : ""}: ${payment.room_numbers?.join(", ") || payment.room_number || reservation.room_number || "Not assigned"}`,
    12,
    53,
  );
  doc.text(`Received by: ${payment.received_by}`, 12, 59);

  autoTable(doc, {
    startY: 66,
    head: [["Description", "Amount"]],
    body: [
      ["Accommodation folio", money(accommodation)],
      ...(additionalCharges > 0
        ? [["Restaurant and other room charges", money(additionalCharges)]]
        : []),
      [companyPayment ? "Company payment received" : "Payment received", money(payment.amount)],
      ["Balance after payment", money(payment.balance_after ?? 0)],
    ],
    theme: "grid",
    styles: { font: "helvetica", fontSize: 9, cellPadding: 3 },
    headStyles: { fillColor: [13, 89, 97], textColor: [255, 255, 255], fontStyle: "bold" },
    columnStyles: { 1: { halign: "right", cellWidth: 42 } },
    margin: { left: 12, right: 12, bottom: 20 },
  });

  const paymentY =
    (doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 66;
  doc.setFontSize(9);
  doc.text(`Payment method: ${payment.method}`, 12, paymentY + 9);
  doc.text(`Balance before payment: ${money(payment.balance_before ?? 0)}`, 12, paymentY + 15);
  doc.text("Thank you for your payment.", pageWidth / 2, paymentY + 25, { align: "center" });

  const barcode = createInvoiceBarcodeSvg(invoiceNo);
  await doc.addSvgAsImage(barcode, (pageWidth - 80) / 2, paymentY + 31, 80, 23);

  return {
    doc,
    invoiceNumber: invoiceNo,
    filename: `${invoiceNo.replace(/[^\w-]+/g, "_")}_${companyPayment ? "Company_Invoice" : "Guest_Payment_Invoice"}.pdf`,
  };
}
