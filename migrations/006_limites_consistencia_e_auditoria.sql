-- ============================================================================
-- MIGRATION: 006_limites_consistencia_e_auditoria.sql
-- DESCRIÇÃO: Teto consistente de 366 dias em public.escalas, CHECKs de tamanho
--            de texto e formato de perfis.avatar_url, integridade referencial
--            e política de retenção LGPD em public.escalas_auditoria_exclusao,
--            e deduplicação (DISTINCT ON) + filtro opcional p_organizacao_id
--            em public.fn_listar_escalas_frota.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. TETO DE 366 DIAS E LIMITES DE TEXTO EM public.escalas
-- ----------------------------------------------------------------------------

ALTER TABLE public.escalas
  DROP CONSTRAINT IF EXISTS chk_escalas_dias_totais_limite,
  ADD CONSTRAINT chk_escalas_dias_totais_limite CHECK (dias_totais BETWEEN 1 AND 366),
  DROP CONSTRAINT IF EXISTS chk_escalas_observacao_tamanho,
  ADD CONSTRAINT chk_escalas_observacao_tamanho CHECK (
    observacao IS NULL OR char_length(observacao) <= 500
  );

CREATE OR REPLACE FUNCTION public.fn_escalas_calcula_dias_e_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.user_id IS NULL THEN
    NEW.user_id := auth.uid();
  END IF;

  IF NEW.data_fim < NEW.data_inicio THEN
    RAISE EXCEPTION 'A data final (%) não pode ser anterior à data inicial (%).', NEW.data_fim, NEW.data_inicio;
  END IF;

  NEW.dias_totais := (NEW.data_fim - NEW.data_inicio) + 1;

  IF NEW.dias_totais > 366 THEN
    RAISE EXCEPTION 'O período máximo por lançamento é de 366 dias (recebido: % dias).', NEW.dias_totais
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.created_at := COALESCE(NEW.created_at, timezone('utc'::text, now()));
    NEW.updated_at := timezone('utc'::text, now());
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.created_at := OLD.created_at;
    NEW.updated_at := timezone('utc'::text, now());
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_escalas_calcula_dias_e_timestamp() FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. LIMITES DE TEXTO E FORMATO DE avatar_url EM perfis / organizacoes / membros
-- ----------------------------------------------------------------------------

-- Saneamento idempotente de avatar_url legado (string vazia ou URL completa do bucket avatars)
UPDATE public.perfis
SET avatar_url = NULL
WHERE avatar_url IS NOT NULL
  AND btrim(avatar_url) = '';

UPDATE public.perfis
SET avatar_url = substring(
  avatar_url
  FROM '/storage/v1/object/(?:public|sign|authenticated)/avatars/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/avatar\.(?:jpg|jpeg|png|webp))'
)
WHERE avatar_url IS NOT NULL
  AND avatar_url ~ '^https?://[^/]+/storage/v1/object/(?:public|sign|authenticated)/avatars/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/avatar\.(?:jpg|jpeg|png|webp)(\?.*)?$';

ALTER TABLE public.perfis
  DROP CONSTRAINT IF EXISTS chk_perfis_nome_exibicao_tamanho,
  ADD CONSTRAINT chk_perfis_nome_exibicao_tamanho CHECK (char_length(nome_exibicao) <= 120),
  DROP CONSTRAINT IF EXISTS chk_perfis_empresa_tamanho,
  ADD CONSTRAINT chk_perfis_empresa_tamanho CHECK (char_length(empresa) <= 120),
  DROP CONSTRAINT IF EXISTS chk_perfis_embarcacao_tamanho,
  ADD CONSTRAINT chk_perfis_embarcacao_tamanho CHECK (
    embarcacao IS NULL OR char_length(embarcacao) <= 120
  ),
  DROP CONSTRAINT IF EXISTS chk_perfis_avatar_url_tamanho,
  ADD CONSTRAINT chk_perfis_avatar_url_tamanho CHECK (
    avatar_url IS NULL OR char_length(avatar_url) <= 255
  ),
  DROP CONSTRAINT IF EXISTS chk_perfis_avatar_url_formato,
  ADD CONSTRAINT chk_perfis_avatar_url_formato CHECK (
    avatar_url IS NULL
    OR avatar_url ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/avatar\.(jpg|jpeg|png|webp)$'
  );

ALTER TABLE public.organizacoes
  DROP CONSTRAINT IF EXISTS chk_organizacoes_nome_tamanho,
  ADD CONSTRAINT chk_organizacoes_nome_tamanho CHECK (char_length(btrim(nome)) BETWEEN 1 AND 160),
  DROP CONSTRAINT IF EXISTS chk_organizacoes_cnpj_tamanho,
  ADD CONSTRAINT chk_organizacoes_cnpj_tamanho CHECK (
    cnpj IS NULL OR char_length(cnpj) <= 32
  );

ALTER TABLE public.membros_organizacao
  DROP CONSTRAINT IF EXISTS chk_membros_org_embarcacao_tamanho,
  ADD CONSTRAINT chk_membros_org_embarcacao_tamanho CHECK (
    embarcacao IS NULL OR char_length(embarcacao) <= 120
  );

-- ----------------------------------------------------------------------------
-- 3. INTEGRIDADE REFERENCIAL (CASCADE) E RETENÇÃO LGPD NA AUDITORIA DE EXCLUSÕES
-- ----------------------------------------------------------------------------

-- Limpa eventuais órfãos antes de aplicar FKs com CASCADE / SET NULL
DELETE FROM public.escalas_auditoria_exclusao a
WHERE NOT EXISTS (
  SELECT 1 FROM auth.users u WHERE u.id = a.user_id
);

UPDATE public.escalas_auditoria_exclusao a
SET excluido_por = NULL
WHERE excluido_por IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM auth.users u WHERE u.id = a.excluido_por
  );

ALTER TABLE public.escalas_auditoria_exclusao
  DROP CONSTRAINT IF EXISTS fk_escalas_auditoria_user_id,
  ADD CONSTRAINT fk_escalas_auditoria_user_id
    FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  DROP CONSTRAINT IF EXISTS fk_escalas_auditoria_excluido_por,
  ADD CONSTRAINT fk_escalas_auditoria_excluido_por
    FOREIGN KEY (excluido_por) REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_escalas_auditoria_excluido_em
  ON public.escalas_auditoria_exclusao (excluido_em);

-- Função administrativa (exclusiva para service_role / pg_cron) para expurgo
-- periódico da auditoria conforme janela mínima de retenção (padrão: 365 dias).
CREATE OR REPLACE FUNCTION public.fn_expurgar_auditoria_exclusao_expirada(
  p_dias_retencao INTEGER DEFAULT 365
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_dias INTEGER := GREATEST(COALESCE(p_dias_retencao, 365), 30);
  v_removidos BIGINT := 0;
BEGIN
  DELETE FROM public.escalas_auditoria_exclusao
  WHERE excluido_em < timezone('utc'::text, now()) - make_interval(days => v_dias);

  GET DIAGNOSTICS v_removidos = ROW_COUNT;
  RETURN v_removidos;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_expurgar_auditoria_exclusao_expirada(INTEGER) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 4. DEDUPLICAÇÃO (DISTINCT ON) + FILTRO OPCIONAL p_organizacao_id NA FROTA
-- ----------------------------------------------------------------------------

DROP VIEW IF EXISTS public.vw_escalas_frota;
DROP FUNCTION IF EXISTS public.fn_listar_escalas_frota(DATE, INTEGER);

CREATE OR REPLACE FUNCTION public.fn_listar_escalas_frota(
  p_limite_inicio DATE DEFAULT (timezone('utc'::text, now())::date - 180),
  p_limite INTEGER DEFAULT 500,
  p_organizacao_id UUID DEFAULT NULL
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
    sub.escala_id,
    sub.user_id,
    sub.nome_exibicao,
    sub.posto,
    sub.organizacao_id,
    sub.organizacao_nome,
    sub.embarcacao,
    sub.tipo,
    sub.data_inicio,
    sub.data_fim,
    sub.dias_totais,
    sub.observacao,
    sub.created_at,
    sub.updated_at
  FROM (
    SELECT DISTINCT ON (e.id)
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
      AND (p_organizacao_id IS NULL OR m.organizacao_id = p_organizacao_id)
      AND (p_limite_inicio IS NULL OR e.data_fim >= p_limite_inicio)
    ORDER BY e.id, m.criado_em DESC
  ) AS sub
  ORDER BY sub.data_inicio DESC, sub.escala_id DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limite, 500), 1), 1000);
$$;

REVOKE ALL ON FUNCTION public.fn_listar_escalas_frota(DATE, INTEGER, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_listar_escalas_frota(DATE, INTEGER, UUID) TO authenticated;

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

COMMIT;

NOTIFY pgrst, 'reload schema';
