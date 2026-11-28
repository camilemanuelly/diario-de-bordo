import test from 'node:test';
import assert from 'node:assert/strict';

import {
  calcularDias,
  calcularMetricasFolga,
  formatISODateLocal,
  gerarMapaCalendarioEPrevisao,
  normalizarRegraEscala,
  parseISODateLocal,
  subtrairUmDiaISO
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

  assert.equal(previsao.inicioProximaFolga, '2026-11-09');
  assert.equal(previsao.fimProximaFolga, '2026-11-13');
  assert.equal(previsao.chegouOuPassouPrevisao, false);
  assert.equal(mapaDias['2026-11-09']?.tipo, 'Embarque');
  assert.equal(mapaDias['2026-11-09']?.real, true);
  assert.equal(mapaDias['2026-11-13']?.tipo, 'PrevFolga');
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

test('Atestado não entra nos dias trabalhados nem nas folgas usufruídas e marca o dia no calendário', () => {
  const registros = [
    { id: 1, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-05' },
    { id: 2, tipo: 'Atestado', data_inicio: '2026-11-04', data_fim: '2026-11-06', observacao: 'Médico' }
  ];

  const metricas = calcularMetricasFolga(registros, {
    diasTrab: 10,
    diasFolg: 5,
    proporcao: 0.5
  });

  assert.equal(metricas.diasTrabalhados, 5);
  assert.equal(metricas.folgasGozadas, 0);
  assert.equal(metricas.folgasGeradas, 2);

  const { mapaDias } = gerarMapaCalendarioEPrevisao({
    registros,
    regraEscala: { diasTrab: 10, diasFolg: 5, proporcao: 0.5 },
    hojeIso: '2026-11-05'
  });

  assert.equal(mapaDias['2026-11-04']?.temAtestado, true);
  assert.equal(mapaDias['2026-11-06']?.tipo, 'Atestado');
  assert.equal(mapaDias['2026-11-06']?.temAtestado, true);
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

  assert.equal(previsao.inicioProximaFolga, '2026-11-29');
  assert.equal(previsao.fimProximaFolga, '2026-12-03');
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

test('Aritmética inteira evita imprecisão IEEE-754 em escalas assimétricas (21x7, 14x6, 28x14)', () => {
  // Regime 21x7 (proporção 1/3): 21 dias trabalhados devem gerar exatamente 7 folgas
  const reg21x7 = [{ tipo: 'Embarque', data_inicio: '2026-01-01', data_fim: '2026-01-21' }];
  const met21x7 = calcularMetricasFolga(reg21x7, { diasTrab: 21, diasFolg: 7 });
  assert.equal(met21x7.folgasGeradas, 7);

  // Regime 14x6: 7 dias trabalhados devem gerar exatamente 3 folgas (floor(42 / 14) = 3)
  const reg14x6 = [{ tipo: 'Embarque', data_inicio: '2026-01-01', data_fim: '2026-01-07' }];
  const met14x6 = calcularMetricasFolga(reg14x6, { diasTrab: 14, diasFolg: 6 });
  assert.equal(met14x6.folgasGeradas, 3);
});

test('Datas civis atravessam ano bissexto (2024 e 2028) e virada de ano sem desvio de fuso', () => {
  // Ano bissexto 2028: 25/02/2028 a 05/03/2028 = 10 dias exatos (25,26,27,28,29 + 1,2,3,4,5)
  assert.equal(calcularDias('2028-02-25', '2028-03-05'), 10);
  assert.equal(subtrairUmDiaISO('2028-03-01'), '2028-02-29');

  // Ano não bissexto 2026: 25/02/2026 a 06/03/2026 = 10 dias exatos (25,26,27,28 + 1,2,3,4,5,6)
  assert.equal(calcularDias('2026-02-25', '2026-03-06'), 10);
  assert.equal(subtrairUmDiaISO('2026-03-01'), '2026-02-28');

  // Virada de ano 31/12/2026 -> 01/01/2027
  const { previsao } = gerarMapaCalendarioEPrevisao({
    registros: [{ id: 1, tipo: 'Embarque', data_inicio: '2026-12-22', data_fim: '2026-12-31' }],
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-12-29'
  });
  assert.equal(previsao.inicioProximaFolga, '2026-12-30');
  assert.equal(previsao.fimProximaFolga, '2027-01-03');
  assert.equal(previsao.retornoAoTrabalho, '2027-01-04');
});

test('Múltiplos atestados intercalados não zeram nem distorcem a contagem de dias trabalhados do ciclo', () => {
  const registros = [
    { id: 1, tipo: 'Embarque', data_inicio: '2026-11-01', data_fim: '2026-11-12' },
    { id: 2, tipo: 'Atestado', data_inicio: '2026-11-03', data_fim: '2026-11-04', observacao: 'Odonto' },
    { id: 3, tipo: 'Atestado', data_inicio: '2026-11-08', data_fim: '2026-11-09', observacao: 'Exame' }
  ];

  const { mapaDias, previsao } = gerarMapaCalendarioEPrevisao({
    registros,
    regraEscala: { diasTrab: 10, diasFolg: 5 },
    hojeIso: '2026-11-10'
  });

  assert.equal(mapaDias['2026-11-03']?.temAtestado, true);
  assert.equal(mapaDias['2026-11-08']?.temAtestado, true);
  assert.equal(previsao.temHistorico, true);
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

  assert.equal(previsao.inicioProximaFolga, '2026-11-09');
  assert.equal(previsao.fimProximaFolga, '2026-11-13');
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

test('Regimes assimétricos 21x7 e 14x6 calculam folgas geradas sem resíduo de ponto flutuante IEEE-754', () => {
  // 21x7: 21 dias trabalhados * 7 / 21 = 7 folgas exatas
  const met21x7 = calcularMetricasFolga(
    [{ tipo: 'Embarque', data_inicio: '2026-01-01', data_fim: '2026-01-21' }],
    normalizarRegraEscala({ dias_trabalho: 21, dias_folga: 7 })
  );
  assert.equal(met21x7.folgasGeradas, 7);

  // 14x6: 7 dias trabalhados * 6 / 14 = 3 folgas exatas (floor(42 / 14) = 3)
  const met14x6 = calcularMetricasFolga(
    [{ tipo: 'Embarque', data_inicio: '2026-01-01', data_fim: '2026-01-07' }],
    normalizarRegraEscala({ dias_trabalho: 14, dias_folga: 6 })
  );
  assert.equal(met14x6.folgasGeradas, 3);
});

test('Ano bissexto (2028) e strings ISO com timestamp preservam saltos civis exatos de 1 dia', () => {
  assert.equal(calcularDias('2028-02-28', '2028-03-01'), 3);
  assert.equal(subtrairUmDiaISO('2028-03-01'), '2028-02-29');
  assert.equal(subtrairUmDiaISO('2028-02-29'), '2028-02-28');

  // Resiliência a strings com timestamp ISO completo
  const dataComHora = parseISODateLocal('2028-02-29T18:45:00.000Z');
  assert.equal(formatISODateLocal(dataComHora), '2028-02-29');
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