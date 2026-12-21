-- ============================================================================
-- MIGRATION: 002_multiusuario_rls_e_avatars.sql
-- DESCRIÇÃO: Modelo multiusuário (incluindo papel admin_org), RLS granular sem
--            recursão, view de frota blindada para LGPD (Art. 11) com
--            security_invoker = true e bucket avatars privado.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. TABELAS: ORGANIZAÇÕES E MEMBROS DA FROTA
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.organizacoes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  nome TEXT NOT NULL,
  cnpj TEXT UNIQUE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.membros_organizacao (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organizacao_id UUID NOT NULL REFERENCES public.organizacoes(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  papel TEXT NOT NULL,
  embarcacao TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_membros_org_user UNIQUE (organizacao_id, user_id),
  CONSTRAINT membros_organizacao_papel_check CHECK (
    papel IN ('tripulante', 'comandante', 'rh', 'admin_org')
  )
);

-- Garante idempotência do CHECK de papel (incorporando admin_org antes da 003)
ALTER TABLE public.membros_organizacao
  DROP CONSTRAINT IF EXISTS membros_organizacao_papel_check,
  ADD CONSTRAINT membros_organizacao_papel_check CHECK (
    papel IN ('tripulante', 'comandante', 'rh', 'admin_org')
  );

CREATE INDEX IF NOT EXISTS idx_membros_org_user_id ON public.membros_organizacao (user_id);
CREATE INDEX IF NOT EXISTS idx_membros_org_id_papel ON public.membros_organizacao (organizacao_id, papel);

-- Trigger de updated_at em organizacoes
CREATE OR REPLACE FUNCTION public.fn_organizacoes_atualiza_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.atualizado_em := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_organizacoes_atualiza_timestamp ON public.organizacoes;
CREATE TRIGGER trg_organizacoes_atualiza_timestamp
BEFORE UPDATE ON public.organizacoes
FOR EACH ROW
EXECUTE FUNCTION public.fn_organizacoes_atualiza_timestamp();

-- ----------------------------------------------------------------------------
-- 2. FUNÇÕES AUXILIARES COM SECURITY DEFINER (ANTI-RECURSÃO EM RLS)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_obter_minhas_organizacoes()
RETURNS TABLE (organizacao_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT organizacao_id
  FROM public.membros_organizacao
  WHERE user_id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.fn_obter_minhas_organizacoes_gestao()
RETURNS TABLE (organizacao_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT organizacao_id
  FROM public.membros_organizacao
  WHERE user_id = auth.uid()
    AND papel IN ('comandante', 'rh', 'admin_org');
$$;

CREATE OR REPLACE FUNCTION public.fn_obter_minhas_organizacoes_rh()
RETURNS TABLE (organizacao_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT organizacao_id
  FROM public.membros_organizacao
  WHERE user_id = auth.uid()
    AND papel = 'rh';
$$;

CREATE OR REPLACE FUNCTION public.fn_obter_tripulantes_sob_minha_gestao()
RETURNS TABLE (user_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT m.user_id
  FROM public.membros_organizacao m
  WHERE m.organizacao_id IN (SELECT public.fn_obter_minhas_organizacoes_gestao());
$$;

-- ----------------------------------------------------------------------------
-- 3. POLÍTICAS RLS: organizacoes E membros_organizacao
-- ----------------------------------------------------------------------------

ALTER TABLE public.organizacoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.membros_organizacao ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Membros podem ver suas organizacoes" ON public.organizacoes;
CREATE POLICY "Membros podem ver suas organizacoes"
ON public.organizacoes
FOR SELECT
TO authenticated
USING (
  id IN (SELECT public.fn_obter_minhas_organizacoes())
);

DROP POLICY IF EXISTS "Leitura de membros por auto-vinculo ou gestao" ON public.membros_organizacao;
CREATE POLICY "Leitura de membros por auto-vinculo ou gestao"
ON public.membros_organizacao
FOR SELECT
TO authenticated
USING (
  user_id = auth.uid()
  OR organizacao_id IN (SELECT public.fn_obter_minhas_organizacoes_gestao())
);

-- Remove política permissiva legada que permitia auto-promoção de RH para admin_org;
-- atualização de papéis fica restrita a admin_org sem auto-alteração na migration 003.
DROP POLICY IF EXISTS "Gestores de RH podem gerenciar membros" ON public.membros_organizacao;

-- ----------------------------------------------------------------------------
-- 4. POLÍTICAS RLS ATUALIZADAS: perfis E escalas
-- ----------------------------------------------------------------------------

-- Em public.perfis: usuário lê o próprio perfil; Comandantes, RH e Admin leem perfis da equipe
DROP POLICY IF EXISTS "perfis_select_proprio" ON public.perfis;
DROP POLICY IF EXISTS "Perfis visiveis pelo proprio usuario ou gestao" ON public.perfis;
CREATE POLICY "Perfis visiveis pelo proprio usuario ou gestao"
ON public.perfis
FOR SELECT
TO authenticated
USING (
  id = auth.uid()
  OR id IN (SELECT public.fn_obter_tripulantes_sob_minha_gestao())
);

-- Em public.escalas: tabela base permanece estritamente individual (evita vazamento
-- de observacao de Atestado via API REST e preserva listagem individual do app).
-- A gestão consulta exclusivamente a view blindada vw_escalas_frota.
DROP POLICY IF EXISTS "Leitura de escalas pelo proprio tripulante ou gestao" ON public.escalas;
DROP POLICY IF EXISTS "escalas_select_proprio" ON public.escalas;
CREATE POLICY "escalas_select_proprio"
ON public.escalas
FOR SELECT
TO authenticated
USING (
  user_id = auth.uid()
);

-- ----------------------------------------------------------------------------
-- 5. FUNÇÃO SECURITY DEFINER E VIEW SEGURA DE GESTÃO DA FROTA (LGPD ART. 11)
-- ----------------------------------------------------------------------------
-- A tabela public.escalas permanece fechada para o próprio usuário (evitando
-- vazamento de observacao de Atestado via REST direto). A função abaixo realiza
-- o join com filtro explícito de tenant e mascaramento LGPD, permitindo que
-- vw_escalas_frota mantenha security_invoker = true sem bloqueio silencioso.

CREATE OR REPLACE FUNCTION public.fn_listar_escalas_frota()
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
  WHERE m.organizacao_id IN (SELECT public.fn_obter_minhas_organizacoes_gestao());
$$;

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

-- ----------------------------------------------------------------------------
-- 6. PRIVACIDADE DO BUCKET AVATARS NO SUPABASE STORAGE
-- ----------------------------------------------------------------------------

UPDATE storage.buckets
SET public = false
WHERE id = 'avatars';

-- Remove TODAS as políticas antigas (incluindo as da migration 000/001)
DROP POLICY IF EXISTS "Qualquer um pode ver avatares" ON storage.objects;
DROP POLICY IF EXISTS "Usuario envia propria foto" ON storage.objects;
DROP POLICY IF EXISTS "Usuario atualiza propria foto" ON storage.objects;
DROP POLICY IF EXISTS "avatars_select_publico" ON storage.objects;
DROP POLICY IF EXISTS "avatars_insert_proprio" ON storage.objects;
DROP POLICY IF EXISTS "avatars_update_proprio" ON storage.objects;
DROP POLICY IF EXISTS "avatars_delete_proprio" ON storage.objects;
DROP POLICY IF EXISTS "Avatares publicos para leitura" ON storage.objects;
DROP POLICY IF EXISTS "Leitura de avatares protegida" ON storage.objects;
DROP POLICY IF EXISTS "Upload de avatar pelo proprio usuario" ON storage.objects;
DROP POLICY IF EXISTS "Atualizacao de avatar pelo proprio usuario" ON storage.objects;
DROP POLICY IF EXISTS "Remocao de avatar pelo proprio usuario" ON storage.objects;

-- Leitura: usuário lê seu próprio avatar ou de colegas sob sua gestão (sem cast ::uuid inseguro)
CREATE POLICY "Leitura de avatares protegida"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'avatars'
  AND (
    (storage.foldername(name))[1] = auth.uid()::text
    OR (storage.foldername(name))[1] IN (
      SELECT user_id::text FROM public.fn_obter_tripulantes_sob_minha_gestao()
    )
  )
);

-- Upload: usuário só grava na sua própria pasta (/userId/avatar.ext)
CREATE POLICY "Upload de avatar pelo proprio usuario"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'avatars'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

-- Atualização/Upsert: usuário só atualiza na sua própria pasta
CREATE POLICY "Atualizacao de avatar pelo proprio usuario"
ON storage.objects
FOR UPDATE
TO authenticated
USING (
  bucket_id = 'avatars'
  AND (storage.foldername(name))[1] = auth.uid()::text
)
WITH CHECK (
  bucket_id = 'avatars'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

-- Deleção: usuário só apaga da sua própria pasta
CREATE POLICY "Remocao de avatar pelo proprio usuario"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'avatars'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

-- ----------------------------------------------------------------------------
-- 7. PRINCÍPIO DO MENOR PRIVILÉGIO (GRANT / REVOKE)
-- ----------------------------------------------------------------------------

REVOKE ALL ON TABLE public.organizacoes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.membros_organizacao FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.vw_escalas_frota FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.organizacoes TO authenticated;
GRANT SELECT, UPDATE ON TABLE public.membros_organizacao TO authenticated;
GRANT SELECT ON TABLE public.vw_escalas_frota TO authenticated;

REVOKE ALL ON FUNCTION public.fn_organizacoes_atualiza_timestamp() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.fn_obter_minhas_organizacoes() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_obter_minhas_organizacoes_gestao() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_obter_minhas_organizacoes_rh() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_obter_tripulantes_sob_minha_gestao() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_listar_escalas_frota() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.fn_obter_minhas_organizacoes() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_obter_minhas_organizacoes_gestao() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_obter_minhas_organizacoes_rh() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_obter_tripulantes_sob_minha_gestao() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_listar_escalas_frota() TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
