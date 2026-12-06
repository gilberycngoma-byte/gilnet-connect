BEGIN;

INSERT INTO storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
VALUES (
  'gilnet-guest-documents',
  'gilnet-guest-documents',
  false,
  10485760,
  ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
SET
  name = EXCLUDED.name,
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS gilnet_guest_documents_read ON storage.objects;
CREATE POLICY gilnet_guest_documents_read ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'gilnet-guest-documents'
    AND (storage.foldername(name))[1] = public.gpm_property()
    AND public.gpm_role() IN (
      'Admin', 'Manager', 'Supervisor', 'Front Desk',
      'super_admin', 'property_admin', 'property_manager'
    )
  );

DROP POLICY IF EXISTS gilnet_guest_documents_upload ON storage.objects;
CREATE POLICY gilnet_guest_documents_upload ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'gilnet-guest-documents'
    AND (storage.foldername(name))[1] = public.gpm_property()
    AND public.gpm_role() IN (
      'Admin', 'Manager', 'Supervisor', 'Front Desk',
      'super_admin', 'property_admin', 'property_manager'
    )
  );

COMMIT;
