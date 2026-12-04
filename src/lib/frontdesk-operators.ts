import { supabase } from "@/integrations/supabase/client";

export type FrontDeskOperator = {
  id: string;
  property_code: string;
  operator_name: string;
  is_on_duty: boolean;
  last_shift_started_at: string | null;
};

export const frontDeskOperatorsQueryKey = (propertyCode: string) =>
  ["frontdesk-operators", propertyCode] as const;

export async function listFrontDeskOperators(propertyCode: string) {
  const { data, error } = await supabase
    .from("frontdesk_operator_profiles")
    .select("id, property_code, operator_name, is_on_duty, last_shift_started_at")
    .eq("property_code", propertyCode)
    .order("operator_name");
  if (error) throw error;
  return data;
}

export async function saveFrontDeskOperator(input: {
  id?: string;
  name: string;
  pin: string | null;
}) {
  const { data, error } = await supabase.rpc("gpm_save_frontdesk_operator", {
    p_operator_id: input.id ?? null,
    p_name: input.name,
    p_pin: input.pin,
  });
  if (error) throw error;
  if (!data) throw new Error("The Front Desk operator was not saved.");
  return data;
}

export async function deleteFrontDeskOperator(id: string) {
  const { data, error } = await supabase.rpc("gpm_delete_frontdesk_operator", {
    p_operator_id: id,
  });
  if (error) throw error;
  if (!data) throw new Error("The Front Desk operator was not deleted.");
}

export async function authenticateFrontDeskOperator(id: string, pin: string) {
  const { data, error } = await supabase.rpc("gpm_authenticate_frontdesk_operator", {
    p_operator_id: id,
    p_pin: pin,
  });
  if (error) throw error;
  if (!data) throw new Error("The PIN was incorrect or the operator is unavailable.");
}

export async function markCurrentFrontDeskOperatorOnDuty() {
  const { data, error } = await supabase.rpc("gpm_mark_frontdesk_operator_on_duty");
  if (error) throw error;
  return data;
}
