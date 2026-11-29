BEGIN;

CREATE OR REPLACE FUNCTION public.fn_auditar_exclusao_escala()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.escalas_auditoria_exclusao (
    escala_id,
    user_id,
    tipo,
    data_inicio,
    data_fim,
    dias_totais,
    observacao,
    criado_em,
    atualizado_em,
    excluido_em,
    excluido_por
  )
  VALUES (
    OLD.id,
    OLD.user_id,
    OLD.tipo,
    OLD.data_inicio,
    OLD.data_fim,
    OLD.dias_totais,
    CASE
      WHEN OLD.tipo = 'Atestado' THEN '[DADO DE SAÚDE RESGUARDADO - LGPD ART. 11]'
      ELSE OLD.observacao
    END,
    OLD.created_at,
    OLD.updated_at,
    NOW(),
    auth.uid()
  );

  RETURN OLD;
END;
$$;

UPDATE public.escalas_auditoria_exclusao
SET observacao = '[DADO DE SAÚDE RESGUARDADO - LGPD ART. 11]'
WHERE tipo = 'Atestado'
  AND observacao IS DISTINCT FROM '[DADO DE SAÚDE RESGUARDADO - LGPD ART. 11]';

COMMIT;

NOTIFY pgrst, 'reload schema';