-- ============================================================================
-- MIGRATION: 003_security_invoker_e_rls_admin.sql
-- DESCRIÇÃO: Hardening de search_path, bloqueio de auto-promoção/rebaixamento,
--            security_invoker = true e filtro explícito de tenant nas views.
-- ============================================================================

BEGIN;

-- 1. Hardening de search_path (public, pg_temp) preservando RETURNS TABLE (organizacao_id UUID)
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

-- 2. Policy exata em public.perfis: leitura restrita ao próprio usuário ou equipe sob gestão/admin
DROP POLICY IF EXISTS "Perfis visiveis pelo proprio usuario ou gestao" ON public.perfis;
CREATE POLICY "Perfis visiveis pelo proprio usuario ou gestao"
ON public.perfis
FOR SELECT
TO authenticated
USING (
  id = auth.uid()
  OR id IN (SELECT public.fn_obter_tripulantes_sob_minha_gestao())
);

-- 3. Impedir auto-promoção de RH para admin_org e auto-rebaixamento de admin_org
DROP POLICY IF EXISTS "Gestores de RH podem gerenciar membros" ON public.membros_organizacao;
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

-- 4. Views com security_invoker = true e filtro explícito de tenant
CREATE OR REPLACE VIEW public.vw_escalas_frota
WITH (security_invoker = true) AS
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

REVOKE ALL ON TABLE public.vw_escalas_frota FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.vw_equipe_organizacao FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.vw_escalas_frota TO authenticated;
GRANT SELECT ON TABLE public.vw_equipe_organizacao TO authenticated;

GRANT EXECUTE ON FUNCTION public.fn_obter_minhas_organizacoes_gestao() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_eh_admin_organizacao(UUID) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';