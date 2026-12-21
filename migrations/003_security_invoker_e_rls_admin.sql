-- ============================================================================
-- MIGRATION: 003_security_invoker_e_rls_admin.sql
-- DESCRIÇÃO: Hardening de search_path e privilégios de funções SECURITY DEFINER,
--            garantia idempotente do papel admin_org, bloqueio de auto-promoção/
--            rebaixamento, security_invoker = true e filtro explícito de tenant.
-- ============================================================================

BEGIN;

-- 1. Garantia idempotente do papel 'admin_org' em public.membros_organizacao
ALTER TABLE public.membros_organizacao
  DROP CONSTRAINT IF EXISTS membros_organizacao_papel_check,
  ADD CONSTRAINT membros_organizacao_papel_check CHECK (
    papel IN ('tripulante', 'comandante', 'rh', 'admin_org')
  );

-- 2. Hardening de search_path (public, pg_temp) preservando RETURNS TABLE (organizacao_id UUID)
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

CREATE OR REPLACE FUNCTION public.fn_eh_admin_organizacao(p_org_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.membros_organizacao
    WHERE organizacao_id = p_org_id
      AND user_id = auth.uid()
      AND papel = 'admin_org'
  );
$$;

-- 3. Policy exata em public.perfis: leitura restrita ao próprio usuário ou equipe sob gestão/admin
DROP POLICY IF EXISTS "Perfis visiveis pelo proprio usuario ou gestao" ON public.perfis;
CREATE POLICY "Perfis visiveis pelo proprio usuario ou gestao"
ON public.perfis
FOR SELECT
TO authenticated
USING (
  id = auth.uid()
  OR id IN (SELECT public.fn_obter_tripulantes_sob_minha_gestao())
);

-- 4. Impedir auto-promoção de RH para admin_org, auto-rebaixamento de admin_org
--    e consolidar em uma única policy de SELECT em public.membros_organizacao
DROP POLICY IF EXISTS "Gestores de RH podem gerenciar membros" ON public.membros_organizacao;
DROP POLICY IF EXISTS "Leitura de membros por auto-vinculo ou gestao" ON public.membros_organizacao;
DROP POLICY IF EXISTS "Admins podem visualizar membros de sua organizacao" ON public.membros_organizacao;
DROP POLICY IF EXISTS "Admins podem atualizar membros de sua organizacao" ON public.membros_organizacao;
DROP POLICY IF EXISTS "Admins podem atualizar outros membros de sua organizacao" ON public.membros_organizacao;

CREATE POLICY "Admins podem visualizar membros de sua organizacao"
ON public.membros_organizacao
FOR SELECT
TO authenticated
USING (
  public.fn_eh_admin_organizacao(organizacao_id)
  OR user_id = auth.uid()
);

CREATE POLICY "Admins podem atualizar outros membros de sua organizacao"
ON public.membros_organizacao
FOR UPDATE
TO authenticated
USING (
  public.fn_eh_admin_organizacao(organizacao_id)
  AND user_id <> auth.uid()
)
WITH CHECK (
  public.fn_eh_admin_organizacao(organizacao_id)
  AND user_id <> auth.uid()
);

-- 5. Função SECURITY DEFINER da frota (LGPD Art. 11) + Views com security_invoker = true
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

CREATE OR REPLACE VIEW public.vw_equipe_organizacao
WITH (security_invoker = true) AS
SELECT
  m.id AS membro_id,
  m.organizacao_id,
  m.user_id,
  m.papel,
  m.embarcacao,
  p.nome_exibicao,
  p.posto,
  p.empresa
FROM public.membros_organizacao m
LEFT JOIN public.perfis p ON p.id = m.user_id
WHERE public.fn_eh_admin_organizacao(m.organizacao_id);

-- 6. Princípio do menor privilégio em tabelas, views e funções SECURITY DEFINER
REVOKE ALL ON TABLE public.membros_organizacao FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON TABLE public.membros_organizacao TO authenticated;

REVOKE ALL ON TABLE public.vw_escalas_frota FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.vw_equipe_organizacao FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.vw_escalas_frota TO authenticated;
GRANT SELECT ON TABLE public.vw_equipe_organizacao TO authenticated;

REVOKE ALL ON FUNCTION public.fn_obter_minhas_organizacoes() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_obter_minhas_organizacoes_gestao() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_obter_minhas_organizacoes_rh() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_obter_tripulantes_sob_minha_gestao() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_eh_admin_organizacao(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_listar_escalas_frota() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.fn_obter_minhas_organizacoes() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_obter_minhas_organizacoes_gestao() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_obter_minhas_organizacoes_rh() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_obter_tripulantes_sob_minha_gestao() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_eh_admin_organizacao(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_listar_escalas_frota() TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';