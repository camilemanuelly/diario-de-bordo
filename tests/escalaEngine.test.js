// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_DIAS_REGISTRO,
  calcularDias,
  calcularMetricasFolga,
  formatISODateLocal,
  formatarDataBR,
  gerarMapaCalendarioEPrevisao,
  normalizarRegraEscala,
  parseISODateLocal,
  resolverLinhaDoTempoDiaria,
  subtrairUmDiaISO,
  validarSobreposicaoLocal,
  calcularRadarFrota
} from '../js/escalaEngine.js';

test('normalizarRegraEscala usa 10x5 como padrão e aplica mínimo 1 para valores inválidos', () => {
  assert.deepEqual(normalizarRegraEscala({}), {
    diasTrab: 10,
    diasFolg: 5,
    proporcao: 0.5
  });
  assert.deepEqual(normalizarRegraEscala({ dias_trabalho: -2, dias_folga: 0 }), {
    diasTrab: 1,
    diasFolg: 1,
    proporcao: 1
  });
  assert.deepEqual(normalizarRegraEscala({ dias_trabalho: 14, dias_folga: 7 }), {
    diasTrab: 14,
    diasFolg: 7,
    proporcao: 0.5
  });
});

test('calcularDias conta de forma inclusiva e subtrairUmDiaISO recua 1 dia', () => {
  assert.equal(calcularDias('2026-11-01', '2026-11-10'), 10);
  assert.equal(calcularDias('2026-11-10', '2026-11-10'), 1);
  assert.equal(subtrairUmDiaISO('2026-11-01'), '2026-10-31');
});

test('calcularMetricasFolga calcula saldo acumulado na escala 10x5', () => {
  const registros = [
    { tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-10' },
    { tipo: 'Folga', data_inicio: '2026-11-11', data_fim: '2026-11-13' }
  ];

  const metricas = calcularMetricasFolga(registros, {
    diasTrab: 10,
    diasFolg: 5,
    proporcao: 0.5
  });

  assert.equal(metricas.diasTrabalhados, 10);
  assert.equal(metricas.folgasGozadas, 3);
  assert.equal(metricas.folgasGeradas, 5);
  assert.equal(metricas.saldo, 2);
});

test('gerarMapaCalendarioEPrevisao projeta início e fim de folga conforme regra e hojeIso', () => {
  const registros = [
    { id: 1, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-10' }
  ];

  const { mapaDias, previsao } = gerarMapaCalendarioEPrevisao({
    registros,
    regraEscala: { diasTrab: 10, diasFolg: 5, proporcao: 0.5 },
    hojeIso: '2026-11-08'
  });

  assert.equal(previsao.inicioProximaFolga, '2026-11-11');
  assert.equal(previsao.fimProximaFolga, '2026-11-15');
  assert.equal(previsao.retornoAoTrabalho, '2026-11-16');
  assert.equal(previsao.chegouOuPassouPrevisao, false);
  assert.equal(mapaDias['2026-11-09']?.tipo, 'Embarque');
  assert.equal(mapaDias['2026-11-09']?.real, true);
  assert.equal(mapaDias['2026-11-10']?.tipo, 'Embarque');
  assert.equal(mapaDias['2026-11-10']?.real, true);
  assert.equal(mapaDias['2026-11-11']?.tipo, 'PrevFolga');
  assert.equal(mapaDias['2026-11-15']?.tipo, 'PrevFolga');
});

test('gerarMapaCalendarioEPrevisao sinaliza aviso pendente quando chega a data da folga sem registro', () => {
  const registros = [
    { id: 1, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-10' }
  ];

  const { previsao } = gerarMapaCalendarioEPrevisao({
    registros,
    regraEscala: { diasTrab: 10, diasFolg: 5, proporcao: 0.5 },
    hojeIso: '2026-11-11',
    avisoDispensadoData: null,
    continuaTrabalhandoHoje: null
  });

  assert.equal(previsao.chegouOuPassouPrevisao, true);
});

test('Atestado sobreposto suspende contagem de dias trabalhados, congela ciclo e preserva contexto base', () => {
  const registros = [
    { id: 1, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-05' },
    { id: 2, tipo: 'Atestado', data_inicio: '2026-11-04', data_fim: '2026-11-06', observacao: 'Médico' }
  ];

  // Dos 5 dias de Embarque (01 a 05), os dias 04 e 05 têm Atestado: restam 3 dias trabalhados efetivos
  const metricas = calcularMetricasFolga(registros, {
    diasTrab: 10,
    diasFolg: 5,
    proporcao: 0.5
  });

  assert.equal(metricas.diasTrabalhados, 3);
  assert.equal(metricas.folgasGozadas, 0);
  assert.equal(metricas.folgasGeradas, 1); // floor((3 * 5) / 10) = 1
  assert.equal(metricas.saldo, 1);

  const linhaDoTempo = resolverLinhaDoTempoDiaria(registros);
  assert.equal(linhaDoTempo.get('2026-11-03')?.estadoEfetivo, 'Embarque');
  assert.equal(linhaDoTempo.get('2026-11-03')?.contaComoTrabalho, true);
  assert.equal(linhaDoTempo.get('2026-11-04')?.estadoEfetivo, 'Atestado');
  assert.equal(linhaDoTempo.get('2026-11-04')?.estadoOperacionalBase, 'Embarque');
  assert.equal(linhaDoTempo.get('2026-11-04')?.congelaCiclo, true);
  assert.equal(linhaDoTempo.get('2026-11-04')?.contaComoTrabalho, false);

  // Como apenas 3 dias do ciclo de 10 foram cumpridos (04, 05 e 06 congelados), faltam 7 dias de trabalho
  const { mapaDias, previsao } = gerarMapaCalendarioEPrevisao({
    registros,
    regraEscala: { diasTrab: 10, diasFolg: 5, proporcao: 0.5 },
    hojeIso: '2026-11-05'
  });

  assert.equal(mapaDias['2026-11-04']?.tipo, 'Embarque');
  assert.equal(mapaDias['2026-11-04']?.temAtestado, true);
  assert.equal(mapaDias['2026-11-06']?.tipo, 'Atestado');
  assert.equal(mapaDias['2026-11-06']?.temAtestado, true);
  assert.equal(previsao.inicioProximaFolga, '2026-11-14');
});

test('continuaTrabalhandoHoje empurra o início da próxima folga para o dia seguinte', () => {
  const registros = [
    { id: 1, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-10' }
  ];

  const { previsao, mapaDias } = gerarMapaCalendarioEPrevisao({
    registros,
    regraEscala: { diasTrab: 10, diasFolg: 5, proporcao: 0.5 },
    hojeIso: '2026-11-12',
    avisoDispensadoData: '2026-11-12',
    continuaTrabalhandoHoje: '2026-11-12'
  });

  assert.equal(previsao.inicioProximaFolga, '2026-11-13');
  assert.equal(mapaDias['2026-11-12']?.tipo, 'Embarque');
  assert.equal(mapaDias['2026-11-12']?.real, true);
});

test('calcularMetricasFolga suporta regime 30x15 e saldo negativo quando goza mais folga que o acumulado', () => {
  const registros = [
    { tipo: 'Embarque', data_inicio: '2026-10-01', data_fim: '2026-10-10' },
    { tipo: 'Folga', data_inicio: '2026-10-11', data_fim: '2026-10-16' }
  ];

  const metricas = calcularMetricasFolga(registros, {
    diasTrab: 30,
    diasFolg: 15,
    proporcao: 15 / 30
  });

  assert.equal(metricas.diasTrabalhados, 10);
  assert.equal(metricas.folgasGeradas, 5);
  assert.equal(metricas.folgasGozadas, 6);
  assert.equal(metricas.saldo, -1);
});

test('parseISODateLocal e formatISODateLocal preservam a data sem deslocar por fuso horário', () => {
  const dataObj = parseISODateLocal('2026-11-24');
  assert.equal(formatISODateLocal(dataObj), '2026-11-24');

  const dataComHora = parseISODateLocal('2028-02-29T18:45:00.000Z');
  assert.equal(formatISODateLocal(dataComHora), '2028-02-29');
});

test('Porto também entra como dia trabalhado e gera folga proporcional', () => {
  const registros = [
    { id: 1, tipo: 'Porto', data_inicio: '2026-11-13', data_fim: '2026-11-22' }
  ];

  const metricas = calcularMetricasFolga(registros, {
    diasTrab: 10,
    diasFolg: 5,
    proporcao: 0.5
  });

  assert.equal(metricas.diasTrabalhados, 10);
  assert.equal(metricas.folgasGeradas, 5);
  assert.equal(metricas.saldo, 5);
});

test('gerarMapaCalendarioEPrevisao projeta folga através da virada de mês', () => {
  const registros = [
    { id: 1, tipo: 'Embarque', data_inicio: '2026-11-20', data_fim: '2026-11-29' }
  ];

  const { previsao } = gerarMapaCalendarioEPrevisao({
    registros,
    regraEscala: { diasTrab: 10, diasFolg: 5, proporcao: 0.5 },
    hojeIso: '2026-11-28'
  });

  assert.equal(previsao.inicioProximaFolga, '2026-11-30');
  assert.equal(previsao.fimProximaFolga, '2026-12-04');
  assert.equal(previsao.retornoAoTrabalho, '2026-12-05');
});

test('calcularMetricasFolga independe da ordem dos registros no array', () => {
  const ordenados = [
    { tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-10' },
    { tipo: 'Folga', data_inicio: '2026-11-11', data_fim: '2026-11-15' }
  ];
  const embaralhados = [...ordenados].reverse();

  assert.deepEqual(
    calcularMetricasFolga(embaralhados, { diasTrab: 10, diasFolg: 5, proporcao: 0.5 }),
    calcularMetricasFolga(ordenados, { diasTrab: 10, diasFolg: 5, proporcao: 0.5 })
  );
});

test('Aritmética inteira evita imprecisão IEEE-754 em escalas assimétricas (21x7, 14x6)', () => {
  const reg21x7 = [{ tipo: 'Embarque', data_inicio: '2026-01-01', data_fim: '2026-01-21' }];
  const met21x7 = calcularMetricasFolga(reg21x7, { diasTrab: 21, diasFolg: 7 });
  assert.equal(met21x7.folgasGeradas, 7);

  const reg14x6 = [{ tipo: 'Embarque', data_inicio: '2026-01-01', data_fim: '2026-01-07' }];
  const met14x6 = calcularMetricasFolga(reg14x6, { diasTrab: 14, diasFolg: 6 });
  assert.equal(met14x6.folgasGeradas, 3);
});

test('Datas civis atravessam ano bissexto (2028) e virada de ano sem desvio de fuso', () => {
  assert.equal(calcularDias('2028-02-25', '2028-03-05'), 10);
  assert.equal(subtrairUmDiaISO('2028-03-01'), '2028-02-29');
  assert.equal(calcularDias('2026-02-25', '2026-03-06'), 10);
  assert.equal(subtrairUmDiaISO('2026-03-01'), '2026-02-28');

  const { previsao } = gerarMapaCalendarioEPrevisao({
    registros: [{ id: 1, tipo: 'Embarque', data_inicio: '2026-12-22', data_fim: '2026-12-31' }],
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-12-29'
  });
  assert.equal(previsao.inicioProximaFolga, '2027-01-01');
  assert.equal(previsao.fimProximaFolga, '2027-01-05');
  assert.equal(previsao.retornoAoTrabalho, '2027-01-06');
});

test('Múltiplos atestados intercalados suspendem exatamente os dias afastados no ciclo', () => {
  const registros = [
    { id: 1, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-12' },
    { id: 2, tipo: 'Atestado', data_inicio: '2026-11-03', data_fim: '2026-11-04', observacao: 'Odonto' },
    { id: 3, tipo: 'Atestado', data_inicio: '2026-11-08', data_fim: '2026-11-09', observacao: 'Exame' }
  ];

  // 12 dias de embarque menos 4 dias de atestado = 8 dias efetivamente trabalhados
  const metricas = calcularMetricasFolga(registros, { diasTrab: 10, diasFolg: 5 });
  assert.equal(metricas.diasTrabalhados, 8);

  const { mapaDias, previsao } = gerarMapaCalendarioEPrevisao({
    registros,
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-11-10'
  });

  assert.equal(mapaDias['2026-11-03']?.temAtestado, true);
  assert.equal(mapaDias['2026-11-08']?.temAtestado, true);
  assert.equal(previsao.temHistorico, true);
  // Faltam 2 dias após 12/11 (13/11 e 14/11) -> folga inicia 15/11
  assert.equal(previsao.inicioProximaFolga, '2026-11-15');
});

test('IDs provisórios temp_UUID convivem com IDs numéricos na ordenação e previsão', () => {
  const registros = [
    { id: 'temp_550e8400-e29b-41d4-a716-446655440000', tipo: 'Porto', data_inicio: '2026-11-01', data_fim: '2026-11-03' },
    { id: 42, tipo: 'Embarque', data_inicio: '2026-11-04', data_fim: '2026-11-10' }
  ];

  const { previsao } = gerarMapaCalendarioEPrevisao({
    registros,
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-11-08'
  });

  assert.equal(previsao.inicioProximaFolga, '2026-11-11');
  assert.equal(previsao.fimProximaFolga, '2026-11-15');
  assert.equal(previsao.retornoAoTrabalho, '2026-11-16');
});

test('Folga parcialmente cumprida projeta apenas os dias restantes antes do retorno ao trabalho', () => {
  const registros = [
    { id: 1, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-10' },
    { id: 2, tipo: 'Folga', data_inicio: '2026-11-11', data_fim: '2026-11-12' }
  ];

  const { previsao, mapaDias } = gerarMapaCalendarioEPrevisao({
    registros,
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-11-12'
  });

  assert.equal(previsao.inicioProximaFolga, '2026-11-13');
  assert.equal(previsao.fimProximaFolga, '2026-11-15');
  assert.equal(previsao.retornoAoTrabalho, '2026-11-16');
  assert.equal(mapaDias['2026-11-15']?.tipo, 'PrevFolga');
  assert.equal(mapaDias['2026-11-16']?.tipo, 'PrevTrabalho');
});

test('Desempate determinístico na mesma data_inicio entre ID numérico e temp_UUID', () => {
  const registros = [
    { id: 'temp_b4c8e2a0-1111-4000-8000-000000000001', tipo: 'Atestado', data_inicio: '2026-11-10', data_fim: '2026-11-10' },
    { id: 1, tipo: 'Embarque', data_inicio: '2026-11-10', data_fim: '2026-11-10' }
  ];

  const { mapaDias } = gerarMapaCalendarioEPrevisao({
    registros,
    regraEscala: normalizarRegraEscala({ dias_trabalho: 10, dias_folga: 5 }),
    hojeIso: '2026-11-10'
  });

  assert.equal(mapaDias['2026-11-10']?.tipo, 'Embarque');
  assert.equal(mapaDias['2026-11-10']?.temAtestado, true);
});

test('validarSobreposicaoLocal espelha btree_gist: bloqueia colisão operacional e permite Atestado', () => {
  const existentes = [
    { id: 10, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-08' },
    { id: 11, tipo: 'Folga', data_inicio: '2026-11-09', data_fim: '2026-11-12' }
  ];

  // Colisão entre Folga e Embarque existente
  const conflito = validarSobreposicaoLocal(
    { tipo: 'Folga', data_inicio: '2026-11-08', data_fim: '2026-11-10' },
    existentes
  );
  assert.equal(conflito.valido, false);
  assert.equal(conflito.conflitoCom?.id, 10);

  // Edição do próprio registro não acusa conflito consigo mesmo
  const edicaoPropria = validarSobreposicaoLocal(
    { editId: 10, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-08' },
    existentes
  );
  assert.equal(edicaoPropria.valido, true);

  // Atestado pode coexistir com Embarque
  const atestadoSobreposto = validarSobreposicaoLocal(
    { tipo: 'Atestado', data_inicio: '2026-11-04', data_fim: '2026-11-06' },
    existentes
  );
  assert.equal(atestadoSobreposto.valido, true);
});

test('calcularRadarFrota classifica rendições (7d e 15d), disponíveis em terra e atestados ativos', () => {
  const frota = [
    {
      user_id: 'u1',
      nome_exibicao: 'Carlos Silva',
      posto: 'CFL',
      embarcacao: 'Empurrador Solimões',
      tipo: 'Embarque',
      data_inicio: '2026-11-15',
      data_fim: '2026-12-05' // +4 dias -> 7d
    },
    {
      user_id: 'u2',
      nome_exibicao: 'Marcos Souza',
      posto: 'SUF',
      embarcacao: 'Empurrador Madeira',
      tipo: 'Embarque',
      data_inicio: '2026-11-23',
      data_fim: '2026-12-13' // +12 dias -> 15d
    },
    {
      user_id: 'u3',
      nome_exibicao: 'Lucas Lima',
      posto: 'MFC',
      embarcacao: 'Empurrador Solimões',
      tipo: 'Folga',
      data_inicio: '2026-11-23',
      data_fim: '2026-12-02' // +1 dia -> disponíveis em terra
    },
    {
      user_id: 'u4',
      nome_exibicao: 'João Mendes',
      posto: 'MFM',
      embarcacao: 'Empurrador Madeira',
      tipo: 'Atestado',
      data_inicio: '2026-11-30',
      data_fim: '2026-12-03' // ativo hoje -> contagem sigilosa
    }
  ];

  const radar = calcularRadarFrota(frota, '2026-12-01');

  assert.equal(radar.rendicoes7d.length, 1);
  assert.equal(radar.rendicoes7d[0].nome, 'Carlos Silva');
  assert.equal(radar.rendicoes7d[0].diasRestantes, 4);

  assert.equal(radar.rendicoes15d.length, 1);
  assert.equal(radar.rendicoes15d[0].nome, 'Marcos Souza');
  assert.equal(radar.rendicoes15d[0].diasRestantes, 12);

  assert.equal(radar.disponiveisTerra.length, 1);
  assert.equal(radar.disponiveisTerra[0].nome, 'Lucas Lima');
  assert.equal(radar.disponiveisTerra[0].diasRestantes, 1);

  assert.equal(radar.totalAtestadosAtivos, 1);
});

test('Registro contínuo de 366 dias em ano bissexto (2028-01-01 a 2028-12-31) não sofre truncamento', () => {
  const registros = [
    { id: 1, tipo: 'Embarque', data_inicio: '2028-01-01', data_fim: '2028-12-31' }
  ];

  assert.equal(calcularDias('2028-01-01', '2028-12-31'), 366);

  const metricas = calcularMetricasFolga(registros, { diasTrab: 10, diasFolg: 5 });
  assert.equal(metricas.diasTrabalhados, 366);
  assert.equal(metricas.folgasGeradas, 183);

  const linhaDoTempo = resolverLinhaDoTempoDiaria(registros);
  assert.equal(linhaDoTempo.has('2028-02-29'), true);
  assert.equal(linhaDoTempo.has('2028-12-31'), true);
});

test('Regressão: assumindoTrabalhoAteHoje nunca sobrescreve dias reais futuros nem antecipa folga em ciclo incompleto', () => {
  // Caso 1: ciclo incompleto (5 de 10 dias) encerrando exatamente em hojeIso não deve antecipar folga para amanhã
  const cicloParcial = [
    { id: 1, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-05' }
  ];
  const resParcial = gerarMapaCalendarioEPrevisao({
    registros: cicloParcial,
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-11-05',
    continuaTrabalhandoHoje: null
  });
  assert.equal(resParcial.previsao.inicioProximaFolga, '2026-11-11');
  assert.equal(resParcial.previsao.fimProximaFolga, '2026-11-15');
  assert.equal(resParcial.mapaDias['2026-11-06']?.tipo, 'PrevTrabalho');
  assert.equal(resParcial.mapaDias['2026-11-10']?.tipo, 'PrevTrabalho');

  // Caso 2: mesmo com continuaTrabalhandoHoje === hojeIso, dias reais futuros já lançados não são sobrescritos
  const comFuturo = [
    { id: 2, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-12' }
  ];
  const resFuturo = gerarMapaCalendarioEPrevisao({
    registros: comFuturo,
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-11-08',
    continuaTrabalhandoHoje: '2026-11-08'
  });
  assert.equal(resFuturo.previsao.inicioProximaFolga, '2026-11-13');
  assert.equal(resFuturo.previsao.fimProximaFolga, '2026-11-17');
  assert.equal(resFuturo.mapaDias['2026-11-09']?.tipo, 'Embarque');
  assert.equal(resFuturo.mapaDias['2026-11-09']?.real, true);
  assert.equal(resFuturo.mapaDias['2026-11-12']?.tipo, 'Embarque');
  assert.equal(resFuturo.mapaDias['2026-11-12']?.real, true);
});

test('Regressão: Porto antes de Embarque soma integralmente no ciclo e conta apenas dias úteis efetivos', () => {
  // 4 dias de Porto + 4 dias de Embarque = 8 dias efetivos -> faltam 2 dias (09 e 10) -> folga em 11/11
  const portoEEmbarque = [
    { id: 1, tipo: 'Porto', data_inicio: '2026-11-01', data_fim: '2026-11-04' },
    { id: 2, tipo: 'Embarque', data_inicio: '2026-11-05', data_fim: '2026-11-08' }
  ];
  const resContinuo = gerarMapaCalendarioEPrevisao({
    registros: portoEEmbarque,
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-11-08'
  });
  assert.equal(resContinuo.previsao.inicioProximaFolga, '2026-11-11');
  assert.equal(resContinuo.mapaDias['2026-11-09']?.tipo, 'PrevTrabalho');
  assert.equal(resContinuo.mapaDias['2026-11-10']?.tipo, 'PrevTrabalho');
  assert.equal(resContinuo.mapaDias['2026-11-11']?.tipo, 'PrevFolga');

  // Lacuna sem registro entre Porto e Embarque interrompe contagem contínua (não conta dia vazio)
  const comLacuna = [
    { id: 1, tipo: 'Porto', data_inicio: '2026-11-01', data_fim: '2026-11-03' },
    { id: 2, tipo: 'Embarque', data_inicio: '2026-11-05', data_fim: '2026-11-08' }
  ];
  const resLacuna = gerarMapaCalendarioEPrevisao({
    registros: comLacuna,
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-11-08'
  });
  // Apenas 4 dias efetivos no bloco atual (05..08) -> faltam 6 dias (09..14) -> folga em 15/11
  assert.equal(resLacuna.previsao.inicioProximaFolga, '2026-11-15');
});

test('Regressão: guarda retroativa de Atestado >= 366 dias recupera tipoUltimo em ano bissexto', () => {
  // 5 dias de Embarque em dez/2027 seguidos por Atestado contínuo de 366 dias em 2028
  const registros = [
    { id: 1, tipo: 'Embarque', data_inicio: '2027-12-27', data_fim: '2027-12-31' },
    { id: 2, tipo: 'Atestado', data_inicio: '2028-01-01', data_fim: '2028-12-31', observacao: 'Afastamento longo' }
  ];

  const { previsao } = gerarMapaCalendarioEPrevisao({
    registros,
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2028-12-31'
  });

  // 5 dias trabalhados antes do atestado de 366d -> faltam 5 dias (01..05/01/2029) -> folga em 06/01/2029
  assert.equal(previsao.inicioProximaFolga, '2029-01-06');
  assert.equal(previsao.fimProximaFolga, '2029-01-10');
  assert.equal(previsao.retornoAoTrabalho, '2029-01-11');
});

test('Regressão: tipoOperacionalRef usa tipoUltimo quando última data real é Atestado', () => {
  // Folga seguida de Atestado: mesmo com continuaTrabalhandoHoje, não deve assumir Embarque
  const folgaComAtestado = [
    { id: 1, tipo: 'Folga', data_inicio: '2026-11-01', data_fim: '2026-11-03' },
    { id: 2, tipo: 'Atestado', data_inicio: '2026-11-04', data_fim: '2026-11-04' }
  ];
  const resFolga = gerarMapaCalendarioEPrevisao({
    registros: folgaComAtestado,
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-11-05',
    continuaTrabalhandoHoje: '2026-11-05'
  });
  assert.equal(resFolga.mapaDias['2026-11-05']?.tipo, 'PrevFolga');
  assert.equal(resFolga.mapaDias['2026-11-05']?.real, false);
  assert.equal(resFolga.previsao.inicioProximaFolga, '2026-11-05');
  assert.equal(resFolga.previsao.fimProximaFolga, '2026-11-06');

  // Porto seguido de Atestado: continuaTrabalhandoHoje deve preencher como Porto, não Embarque
  const portoComAtestado = [
    { id: 1, tipo: 'Porto', data_inicio: '2026-11-01', data_fim: '2026-11-10' },
    { id: 2, tipo: 'Atestado', data_inicio: '2026-11-11', data_fim: '2026-11-11' }
  ];
  const resPorto = gerarMapaCalendarioEPrevisao({
    registros: portoComAtestado,
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-11-12',
    continuaTrabalhandoHoje: '2026-11-12'
  });
  assert.equal(resPorto.mapaDias['2026-11-12']?.tipo, 'Porto');
  assert.equal(resPorto.mapaDias['2026-11-12']?.real, true);
  assert.equal(resPorto.previsao.inicioProximaFolga, '2026-11-13');
});

test('Regressão: validarSobreposicaoLocal valida data_fim < data_inicio também para Atestado', () => {
  const existentes = [
    { id: 10, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-10' }
  ];

  const atestadoInvertido = validarSobreposicaoLocal(
    { tipo: 'Atestado', data_inicio: '2026-11-10', data_fim: '2026-11-05' },
    existentes
  );
  assert.equal(atestadoInvertido.valido, false);
  assert.equal(atestadoInvertido.conflitoCom, null);

  const atestadoSemData = validarSobreposicaoLocal(
    { tipo: 'Atestado', data_inicio: '2026-11-05', data_fim: '' },
    existentes
  );
  assert.equal(atestadoSemData.valido, false);

  const atestadoValido = validarSobreposicaoLocal(
    { tipo: 'Atestado', data_inicio: '2026-11-05', data_fim: '2026-11-05' },
    existentes
  );
  assert.equal(atestadoValido.valido, true);
});

test('Regressão: calcularRadarFrota ignora futuros, consolida por user_id e respeita atestado ativo sobreposto', () => {
  const frota = [
    // Futuro ainda não iniciado (data_inicio > hojeIso): não entra em rendicoes7d/15d nem disponiveisTerra
    {
      user_id: 'u_futuro_emb',
      nome_exibicao: 'Pedro Futuro',
      posto: 'CFL',
      embarcacao: 'Empurrador Solimões',
      tipo: 'Embarque',
      data_inicio: '2026-12-03',
      data_fim: '2026-12-12'
    },
    {
      user_id: 'u_futuro_folga',
      nome_exibicao: 'Rafael Futuro',
      posto: 'MFC',
      embarcacao: 'Empurrador Solimões',
      tipo: 'Folga',
      data_inicio: '2026-12-03',
      data_fim: '2026-12-06'
    },
    // Tripulante encerrou folga ontem e já embarcou hoje (dentro de 15d): só aparece em rendicoes15d, não em disponiveisTerra
    {
      user_id: 'u_reembarcou_15d',
      nome_exibicao: 'André Costa',
      posto: 'SUF',
      embarcacao: 'Empurrador Madeira',
      tipo: 'Folga',
      data_inicio: '2026-11-25',
      data_fim: '2026-11-30'
    },
    {
      user_id: 'u_reembarcou_15d',
      nome_exibicao: 'André Costa',
      posto: 'SUF',
      embarcacao: 'Empurrador Madeira',
      tipo: 'Embarque',
      data_inicio: '2026-12-01',
      data_fim: '2026-12-10'
    },
    // Tripulante encerrou folga ontem e já embarcou em viagem longa (> 15d): não aparece em disponiveisTerra
    {
      user_id: 'u_reembarcou_longo',
      nome_exibicao: 'Bruno Alves',
      posto: 'MFM',
      embarcacao: 'Empurrador Negro',
      tipo: 'Folga',
      data_inicio: '2026-11-25',
      data_fim: '2026-11-30'
    },
    {
      user_id: 'u_reembarcou_longo',
      nome_exibicao: 'Bruno Alves',
      posto: 'MFM',
      embarcacao: 'Empurrador Negro',
      tipo: 'Embarque',
      data_inicio: '2026-12-01',
      data_fim: '2026-12-25'
    },
    // Tripulante com Folga ativa E Atestado ativo sobreposto (Folga vem antes do Atestado no array):
    // deve contar em totalAtestadosAtivos e NÃO aparecer em disponiveisTerra
    {
      user_id: 'u_folga_atestado',
      nome_exibicao: 'Diego Rocha',
      posto: 'MFC',
      embarcacao: 'Empurrador Solimões',
      tipo: 'Folga',
      data_inicio: '2026-11-28',
      data_fim: '2026-12-03'
    },
    {
      user_id: 'u_folga_atestado',
      nome_exibicao: 'Diego Rocha',
      posto: 'MFC',
      embarcacao: 'Empurrador Solimões',
      tipo: 'Atestado',
      data_inicio: '2026-11-30',
      data_fim: '2026-12-02'
    },
    // Tripulante com Embarque ativo E Atestado ativo sobreposto:
    // deve contar em totalAtestadosAtivos e NÃO aparecer em rendicoes7d
    {
      user_id: 'u_emb_atestado',
      nome_exibicao: 'Thiago Melo',
      posto: 'CFL',
      embarcacao: 'Empurrador Madeira',
      tipo: 'Embarque',
      data_inicio: '2026-11-25',
      data_fim: '2026-12-05'
    },
    {
      user_id: 'u_emb_atestado',
      nome_exibicao: 'Thiago Melo',
      posto: 'CFL',
      embarcacao: 'Empurrador Madeira',
      tipo: 'Atestado',
      data_inicio: '2026-12-01',
      data_fim: '2026-12-03'
    },
    // Tripulante com Embarque ativo e Atestado JÁ ENCERRADO: deve aparecer normalmente em rendicoes7d
    {
      user_id: 'u_emb_atestado_passado',
      nome_exibicao: 'Lucas Dias',
      posto: 'MFC',
      embarcacao: 'Empurrador Negro',
      tipo: 'Embarque',
      data_inicio: '2026-11-25',
      data_fim: '2026-12-04'
    },
    {
      user_id: 'u_emb_atestado_passado',
      nome_exibicao: 'Lucas Dias',
      posto: 'MFC',
      embarcacao: 'Empurrador Negro',
      tipo: 'Atestado',
      data_inicio: '2026-11-26',
      data_fim: '2026-11-27'
    },
    // Tripulante com duas folgas consecutivas na janela [-2, 7]: consolida em uma única entrada (a mais recente)
    {
      user_id: 'u_folga_dupla',
      nome_exibicao: 'Mateus Lima',
      posto: 'MFM',
      embarcacao: 'Empurrador Solimões',
      tipo: 'Folga',
      data_inicio: '2026-11-25',
      data_fim: '2026-11-29'
    },
    {
      user_id: 'u_folga_dupla',
      nome_exibicao: 'Mateus Lima',
      posto: 'MFM',
      embarcacao: 'Empurrador Solimões',
      tipo: 'Folga',
      data_inicio: '2026-11-30',
      data_fim: '2026-12-03'
    }
  ];

  const radar = calcularRadarFrota(frota, '2026-12-01');

  assert.deepEqual(
    radar.rendicoes7d.map((r) => r.nome),
    ['Lucas Dias']
  );
  assert.deepEqual(
    radar.rendicoes15d.map((r) => r.nome),
    ['André Costa']
  );
  assert.deepEqual(
    radar.disponiveisTerra.map((t) => ({ nome: t.nome, dataFim: t.dataFim })),
    [{ nome: 'Mateus Lima', dataFim: '2026-12-03' }]
  );
  assert.equal(radar.totalAtestadosAtivos, 2);
});

test('Regressão: Continuo trabalhando hoje no dia 4 de 10 mantém projeção normal dos dias restantes', () => {
  // Cenário A: 4 dias de Embarque registrados (01..04) e confirmação em hojeIso = 04/11
  const resRegistradoAteHoje = gerarMapaCalendarioEPrevisao({
    registros: [
      { id: 1, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-04' }
    ],
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-11-04',
    continuaTrabalhandoHoje: '2026-11-04'
  });

  assert.equal(resRegistradoAteHoje.previsao.inicioProximaFolga, '2026-11-11');
  assert.equal(resRegistradoAteHoje.previsao.fimProximaFolga, '2026-11-15');
  assert.equal(resRegistradoAteHoje.previsao.retornoAoTrabalho, '2026-11-16');
  assert.equal(resRegistradoAteHoje.previsao.diasParaFolga, 7);
  assert.equal(resRegistradoAteHoje.mapaDias['2026-11-05']?.tipo, 'PrevTrabalho');
  assert.equal(resRegistradoAteHoje.mapaDias['2026-11-10']?.tipo, 'PrevTrabalho');
  assert.equal(resRegistradoAteHoje.mapaDias['2026-11-11']?.tipo, 'PrevFolga');

  // Cenário B: 3 dias de Embarque registrados (01..03) e confirmação em hojeIso = 04/11 (dia 4 de 10)
  const resAssumindoDia4 = gerarMapaCalendarioEPrevisao({
    registros: [
      { id: 2, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-03' }
    ],
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-11-04',
    continuaTrabalhandoHoje: '2026-11-04'
  });

  assert.equal(resAssumindoDia4.mapaDias['2026-11-04']?.tipo, 'Embarque');
  assert.equal(resAssumindoDia4.mapaDias['2026-11-04']?.real, true);
  assert.equal(resAssumindoDia4.previsao.inicioProximaFolga, '2026-11-11');
  assert.equal(resAssumindoDia4.previsao.fimProximaFolga, '2026-11-15');
  assert.equal(resAssumindoDia4.previsao.retornoAoTrabalho, '2026-11-16');
  assert.equal(resAssumindoDia4.mapaDias['2026-11-05']?.tipo, 'PrevTrabalho');
  assert.equal(resAssumindoDia4.mapaDias['2026-11-10']?.tipo, 'PrevTrabalho');
  assert.equal(resAssumindoDia4.mapaDias['2026-11-11']?.tipo, 'PrevFolga');
});

test('validarSobreposicaoLocal impõe teto consistente de 366 dias para operacionais e Atestado', () => {
  assert.equal(MAX_DIAS_REGISTRO, 366);

  const ok366 = validarSobreposicaoLocal(
    { tipo: 'Embarque', data_inicio: '2028-01-01', data_fim: '2028-12-31' },
    []
  );
  assert.equal(ok366.valido, true);

  const excedeOperacional = validarSobreposicaoLocal(
    { tipo: 'Embarque', data_inicio: '2028-01-01', data_fim: '2029-01-01' },
    []
  );
  assert.equal(excedeOperacional.valido, false);
  assert.match(excedeOperacional.mensagem || '', /366 dias/);

  const excedeAtestado = validarSobreposicaoLocal(
    { tipo: 'Atestado', data_inicio: '2028-01-01', data_fim: '2029-01-01' },
    []
  );
  assert.equal(excedeAtestado.valido, false);
  assert.match(excedeAtestado.mensagem || '', /366 dias/);
});

test('formatarDataBR formata ISO válido e retorna travessão seguro para entradas inválidas', () => {
  assert.equal(formatarDataBR('2026-12-21'), '21/12/2026');
  assert.equal(formatarDataBR('2026-12-21T15:00:00Z'), '21/12/2026');
  assert.equal(formatarDataBR('<img src=x onerror=alert(1)>'), '—');
  assert.equal(formatarDataBR('data-invalida'), '—');
  assert.equal(formatarDataBR(''), '—');
  assert.equal(formatarDataBR(null), '—');
});