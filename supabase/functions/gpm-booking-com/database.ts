import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export type BookingComJson =
  | string
  | number
  | boolean
  | null
  | { [key: string]: BookingComJson | undefined }
  | BookingComJson[];

type Table<
  Row extends Record<string, unknown>,
  Insert extends Record<string, unknown>,
  Update extends Record<string, unknown>,
> = {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: [];
};

export type BookingComDatabase = {
  __InternalSupabase: { PostgrestVersion: "14.18" };
  public: {
    Tables: {
      booking_com_connections: Table<
        {
          property_code: string;
          external_property_id: string;
          enabled: boolean;
          last_sync_at: string | null;
          last_success_at: string | null;
          last_error: string | null;
          created_at: string;
          updated_at: string;
          updated_by: string | null;
        },
        {
          property_code: string;
          external_property_id: string;
          enabled?: boolean;
          last_sync_at?: string | null;
          last_success_at?: string | null;
          last_error?: string | null;
          created_at?: string;
          updated_at?: string;
          updated_by?: string | null;
        },
        {
          property_code?: string;
          external_property_id?: string;
          enabled?: boolean;
          last_sync_at?: string | null;
          last_success_at?: string | null;
          last_error?: string | null;
          created_at?: string;
          updated_at?: string;
          updated_by?: string | null;
        }
      >;
      booking_com_token_cache: Table<
        {
          id: boolean;
          token_encrypted: string | null;
          expires_at: string | null;
          refresh_lease_until: string | null;
          updated_at: string;
        },
        {
          id?: boolean;
          token_encrypted?: string | null;
          expires_at?: string | null;
          refresh_lease_until?: string | null;
          updated_at?: string;
        },
        {
          id?: boolean;
          token_encrypted?: string | null;
          expires_at?: string | null;
          refresh_lease_until?: string | null;
          updated_at?: string;
        }
      >;
      booking_com_worker_lease: Table<
        { id: boolean; lease_until: string | null },
        { id?: boolean; lease_until?: string | null },
        { id?: boolean; lease_until?: string | null }
      >;
      operation_rows: Table<
        {
          deleted: boolean;
          id: string;
          kind: string;
          payload: BookingComJson;
          property_code: string;
          receiver_staff_id: string | null;
          receiver_type: string;
          revision: number;
          is_private: boolean;
        },
        {
          deleted?: boolean;
          id: string;
          kind: string;
          payload: BookingComJson;
          property_code: string;
          receiver_staff_id?: string | null;
          receiver_type?: string;
          revision?: number;
          is_private?: boolean;
        },
        {
          deleted?: boolean;
          id?: string;
          kind?: string;
          payload?: BookingComJson;
          property_code?: string;
          receiver_staff_id?: string | null;
          receiver_type?: string;
          revision?: number;
          is_private?: boolean;
        }
      >;
      user_roles: Table<
        { property_code: string; role: string; user_id: string },
        { property_code: string; role: string; user_id: string },
        { property_code?: string; role?: string; user_id?: string }
      >;
    };
    Views: Record<string, never>;
    Functions: {
      gpm_claim_booking_com_token_refresh: {
        Args: { p_lease_seconds: number };
        Returns: boolean;
      };
      gpm_claim_booking_com_worker: {
        Args: { p_lease_seconds: number };
        Returns: boolean;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};

export type BookingAdminClient = SupabaseClient<BookingComDatabase>;
