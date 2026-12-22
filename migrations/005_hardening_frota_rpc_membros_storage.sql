-- ============================================================================
-- MIGRATION: 005_hardening_frota_rpc_membros_storage.sql
-- DESCRIÇÃO: Parametriza public.fn_listar_escalas_frota(p_limite_inicio, p_limite)
--            para pushdown de filtro/limite sob SECURITY DEFINER (LGPD Art. 11),
--            bloqueia escalada cross-tenant em public.membros_organizacao
--            (GRANT por coluna + trigger BEFORE UPDATE) e endurece regex/pasta
--            nas policies de storage.objects (bucket avatars).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. FUNÇÃO RPC PARAMETRIZADA DA FROTA (LGPD ART. 11 + FILTRO/LIMITE INTERNOS)
-- ----------------------------------------------------------------------------

DROP VIEW IF EXISTS public.vw_escalas_frota;
DROP FUNCTION IF EXISTS public.fn_listar_escalas_frota();

CREATE OR REPLACE FUNCTION public.fn_listar_escalas_frota(
  p_limite_inicio DATE DEFAULT (timezone('utc'::text, now())::date - 180),
  p_limite INTEGER DEFAULT 500
)
RETURNS TABLE (
  escala_id BIGINT,
  user_id UUID,
  nome_exibicao TEXT,
  posto TEXT,
  organizacao_id UUID,
  organizacao_nome TEXT,
  embarcacao TEXT,
  tipo TEXT,
  data_inicio DATE,
  data_fim DATE,
  dias_totais INTEGER,
  observacao TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    e.id AS escala_id,
    e.user_id,
    p.nome_exibicao,
    p.posto,
    m.organizacao_id,
    o.nome AS organizacao_nome,
    COALESCE(m.embarcacao, p.embarcacao) AS embarcacao,
    e.tipo,
    e.data_inicio,
    e.data_fim,
    e.dias_totais,
    -- Blindagem LGPD Art. 11: motivos clínicos e CIDs são omitidos da visão da frota
    CASE
      WHEN e.tipo = 'Atestado' THEN NULL
      ELSE e.observacao
    END AS observacao,
    e.created_at,
    e.updated_at
  FROM public.escalas e
  JOIN public.perfis p ON p.id = e.user_id
  JOIN public.membros_organizacao m ON m.user_id = e.user_id
  JOIN public.organizacoes o ON o.id = m.organizacao_id
  WHERE m.organizacao_id IN (SELECT public.fn_obter_minhas_organizacoes_gestao())
    AND (p_limite_inicio IS NULL OR e.data_fim >= p_limite_inicio)
  ORDER BY e.data_inicio DESC, e.id DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limite, 500), 1), 1000);
$$;

REVOKE ALL ON FUNCTION public.fn_listar_escalas_frota(DATE, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_listar_escalas_frota(DATE, INTEGER) TO authenticated;

-- View de compatibilidade mantendo security_invoker = true e delegando para a RPC com defaults
CREATE OR REPLACE VIEW public.vw_escalas_frota
WITH (security_invoker = true) AS
SELECT
  escala_id,
  user_id,
  nome_exibicao,
  posto,
  organizacao_id,
  organizacao_nome,
  embarcacao,
  tipo,
  data_inicio,
  data_fim,
  dias_totais,
  observacao,
  created_at,
  updated_at
FROM public.fn_listar_escalas_frota();

REVOKE ALL ON TABLE public.vw_escalas_frota FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.vw_escalas_frota TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. BLOQUEIO DE ESCALADA CROSS-TENANT EM public.membros_organizacao
-- ----------------------------------------------------------------------------
-- Defesa em profundidade: privilégio UPDATE restrito apenas às colunas
-- (papel, embarcacao) + trigger BEFORE UPDATE impedindo mutação de id,
-- user_id, organizacao_id ou criado_em.

REVOKE ALL ON TABLE public.membros_organizacao FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.membros_organizacao TO authenticated;
GRANT UPDATE (papel, embarcacao) ON TABLE public.membros_organizacao TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_membros_organizacao_bloquear_escalada_tenant()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.organizacao_id IS DISTINCT FROM OLD.organizacao_id
     OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
    RAISE EXCEPTION 'Alteração de vínculo estrutural (id, user_id, organizacao_id ou criado_em) em membros_organizacao não é permitida.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_membros_organizacao_bloquear_escalada_tenant ON public.membros_organizacao;
CREATE TRIGGER trg_membros_organizacao_bloquear_escalada_tenant
BEFORE UPDATE ON public.membros_organizacao
FOR EACH ROW
EXECUTE FUNCTION public.fn_membros_organizacao_bloquear_escalada_tenant();

REVOKE ALL ON FUNCTION public.fn_membros_organizacao_bloquear_escalada_tenant() FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. ENDURECIMENTO DAS POLICIES DE storage.objects (BUCKET avatars)
-- ----------------------------------------------------------------------------
-- Exige exatamente 1 nível de pasta (array_length = 1) e caminho estrito
-- <uuid>/avatar.(jpg|jpeg|png|webp), bloqueando subpastas arbitrárias e traversal.

DROP POLICY IF EXISTS "Leitura de avatares protegida" ON storage.objects;
DROP POLICY IF EXISTS "Upload de avatar pelo proprio usuario" ON storage.objects;
DROP POLICY IF EXISTS "Atualizacao de avatar pelo proprio usuario" ON storage.objects;
DROP POLICY IF EXISTS "Remocao de avatar pelo proprio usuario" ON storage.objects;

CREATE POLICY "Leitura de avatares protegida"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'avatars'
  AND array_length(storage.foldername(name), 1) = 1
  AND (
    name ~ ('^' || auth.uid()::text || '/avatar\.(jpg|jpeg|png|webp)$')
    OR (
      (storage.foldername(name))[1] IN (
        SELECT user_id::text FROM public.fn_obter_tripulantes_sob_minha_gestao()
      )
      AND name ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/avatar\.(jpg|jpeg|png|webp)$'
    )
  )
);

CREATE POLICY "Upload de avatar pelo proprio usuario"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'avatars'
  AND array_length(storage.foldername(name), 1) = 1
  AND name ~ ('^' || auth.uid()::text || '/avatar\.(jpg|jpeg|png|webp)$')
);

CREATE POLICY "Atualizacao de avatar pelo proprio usuario"
ON storage.objects
FOR UPDATE
TO authenticated
USING (
  bucket_id = 'avatars'
  AND array_length(storage.foldername(name), 1) = 1
  AND name ~ ('^' || auth.uid()::text || '/avatar\.(jpg|jpeg|png|webp)$')
)
WITH CHECK (
  bucket_id = 'avatars'
  AND array_length(storage.foldername(name), 1) = 1
  AND name ~ ('^' || auth.uid()::text || '/avatar\.(jpg|jpeg|png|webp)$')
);

CREATE POLICY "Remocao de avatar pelo proprio usuario"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'avatars'
  AND array_length(storage.foldername(name), 1) = 1
  AND name ~ ('^' || auth.uid()::text || '/avatar\.(jpg|jpeg|png|webp)$')
);

COMMIT;

NOTIFY pgrst, 'reload schema';
