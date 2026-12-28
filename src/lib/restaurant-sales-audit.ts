import { supabase } from "@/integrations/supabase/client";
import {
  emptyTenderTotals,
  tenderChannel,
  tenderVariance,
  type TenderChannel,
} from "@/lib/financialClose";
import { propertySaleDate } from "@/lib/stockCheck";
import type { TenderTotals } from "@/lib/types";
import type { Sale } from "@/lib/restaurant";

export type RestaurantSalesAuditReport = {
  id: string;
  property_code: string;
  audit_date: string;
  expected: TenderTotals;
  actual: TenderTotals;
  variance: TenderTotals;
  status: string;
  closed_at: string;
  closed_by: string;
  updated_at: string | null;
  updated_by: string | null;
};

const AUDIT_COLUMNS =
  "id, property_code, audit_date, expected, actual, variance, status, closed_at, closed_by, updated_at, updated_by";

export function expectedRestaurantSalesTenderTotals(sales: Sale[], date: string): TenderTotals {
  const totals = emptyTenderTotals();
  for (const sale of sales) {
    const service = sale.service ?? "Restaurant";
    if (
      propertySaleDate(sale) !== date ||
      !["Restaurant", "Room Service", "Bar"].includes(service)
    ) {
      continue;
    }
    const channel: TenderChannel | null = tenderChannel(sale.method);
    if (!channel) continue;
    if (!Number.isFinite(sale.total) || sale.total < 0) {
      throw new Error(`Sale ${sale.id} has an invalid total and cannot be audited.`);
    }
    totals[channel] = Math.round((totals[channel] + sale.total) * 100) / 100;
  }
  return totals;
}

export async function listRestaurantSalesAudits(
  propertyCode: string,
): Promise<RestaurantSalesAuditReport[]> {
  if (!propertyCode) return [];
  const { data, error } = await supabase
    .from("restaurant_sales_audits")
    .select(AUDIT_COLUMNS)
    .eq("property_code", propertyCode)
    .order("audit_date", { ascending: false });
  if (error) throw error;
  return data;
}

export async function closeRestaurantSalesAudit({
  propertyCode,
  date,
  expected,
  actual,
  closedBy,
}: {
  propertyCode: string;
  date: string;
  expected: TenderTotals;
  actual: TenderTotals;
  closedBy: string;
}): Promise<RestaurantSalesAuditReport> {
  const { data, error } = await supabase
    .from("restaurant_sales_audits")
    .insert({
      property_code: propertyCode,
      audit_date: date,
      expected,
      actual,
      variance: tenderVariance(expected, actual),
      closed_by: closedBy,
    })
    .select(AUDIT_COLUMNS)
    .single();
  if (error) throw error;
  return data;
}

export async function updateRestaurantSalesAudit({
  propertyCode,
  reportId,
  expected,
  actual,
}: {
  propertyCode: string;
  reportId: string;
  expected: TenderTotals;
  actual: TenderTotals;
}): Promise<RestaurantSalesAuditReport> {
  const { data, error } = await supabase
    .from("restaurant_sales_audits")
    .update({
      expected,
      actual,
      variance: tenderVariance(expected, actual),
    })
    .eq("property_code", propertyCode)
    .eq("id", reportId)
    .select(AUDIT_COLUMNS)
    .single();
  if (error) throw error;
  return data;
}
