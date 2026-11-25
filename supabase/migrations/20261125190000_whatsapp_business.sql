BEGIN;

CREATE TABLE IF NOT EXISTS public.whatsapp_business_connections (
  property_code text PRIMARY KEY REFERENCES public.properties(code) ON DELETE CASCADE,
  phone_number_id text NOT NULL UNIQUE,
  messaging_account_id text NOT NULL,
  display_phone text NOT NULL,
  verified_name text,
  access_token_encrypted text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.whatsapp_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  provider_message_id text NOT NULL UNIQUE,
  guest_phone text NOT NULL,
  guest_name text,
  direction text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  message_type text NOT NULL DEFAULT 'text',
  body text NOT NULL,
  status text NOT NULL DEFAULT 'received',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS whatsapp_messages_property_created_idx
  ON public.whatsapp_messages (property_code, created_at DESC);
CREATE INDEX IF NOT EXISTS whatsapp_messages_property_guest_created_idx
  ON public.whatsapp_messages (property_code, guest_phone, created_at DESC);

CREATE TABLE IF NOT EXISTS public.whatsapp_guest_preferences (
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  guest_phone text NOT NULL,
  status text NOT NULL CHECK (status IN ('opted_in', 'opted_out')),
  consent_source text,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (property_code, guest_phone)
);

ALTER TABLE public.whatsapp_business_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_guest_preferences ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.whatsapp_business_connections FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_messages FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_guest_preferences FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.whatsapp_business_connections TO service_role;
GRANT ALL ON TABLE public.whatsapp_messages TO service_role;
GRANT ALL ON TABLE public.whatsapp_guest_preferences TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
