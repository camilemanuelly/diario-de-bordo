-- ============================================================================
-- MIGRATION: 004_storage_hardening_e_indices.sql
-- DESCRIÇÃO: Hardening server-side do bucket avatars (limite de tamanho e MIME)
--            e índice composto para acelerar consultas e joins de escalas.
-- ============================================================================

BEGIN;

UPDATE storage.buckets
SET
  public = false,
  file_size_limit = 2097152, -- 2 MB
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
WHERE id = 'avatars';

CREATE INDEX IF NOT EXISTS idx_escalas_user_data_inicio_desc
  ON public.escalas (user_id, data_inicio DESC);

COMMIT;

NOTIFY pgrst, 'reload schema';