-- 1. Aceitar o papel 'admin_org' na tabela membros_organizacao
ALTER TABLE public.membros_organizacao
DROP CONSTRAINT IF EXISTS membros_organizacao_papel_check;

ALTER TABLE public.membros_organizacao
ADD CONSTRAINT membros_organizacao_papel_check
CHECK (papel IN ('tripulante', 'comandante', 'rh', 'admin_org'));

-- 2. Atualizar a função de gestão da frota para incluir 'admin_org'
CREATE OR REPLACE FUNCTION public.fn_obter_minhas_organizacoes_gestao()
RETURNS SETOF UUID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
  SELECT organizacao_id
  FROM public.membros_organizacao
  WHERE user_id = auth.uid()
    AND papel IN ('comandante', 'rh', 'admin_org');
$$;

-- 3. Função segura para checar se o usuário é admin da organização
CREATE OR REPLACE FUNCTION public.fn_eh_admin_organizacao(p_org_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.membros_organizacao
    WHERE organizacao_id = p_org_id
      AND user_id = auth.uid()
      AND papel = 'admin_org'
  );
$$;

-- 4. Políticas RLS para o Admin da Organização gerenciar membros
DROP POLICY IF EXISTS "Admins podem visualizar membros de sua organizacao" ON public.membros_organizacao;
CREATE POLICY "Admins podem visualizar membros de sua organizacao"
ON public.membros_organizacao
FOR SELECT
TO authenticated
USING (
  public.fn_eh_admin_organizacao(organizacao_id)
  OR user_id = auth.uid()
);

DROP POLICY IF EXISTS "Admins podem atualizar membros de sua organizacao" ON public.membros_organizacao;
CREATE POLICY "Admins podem atualizar membros de sua organizacao"
ON public.membros_organizacao
FOR UPDATE
TO authenticated
USING (public.fn_eh_admin_organizacao(organizacao_id))
WITH CHECK (public.fn_eh_admin_organizacao(organizacao_id));

-- 5. View segura para listar a equipe com dados do perfil (sem expor auth.users)
CREATE OR REPLACE VIEW public.vw_equipe_organizacao AS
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
LEFT JOIN public.perfis p ON p.id = m.user_id;

GRANT SELECT ON public.vw_equipe_organizacao TO authenticated;