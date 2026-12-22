// @ts-check
import { APP_CONFIG, PATENTES_BORDO } from './config.js';

const MS_POR_DIA = 86_400_000;
const MAX_DIAS_PROJECAO = 365;
export const MAX_DIAS_REGISTRO = 366;
const REGEX_DATA_CIVIL = /^(\d{4})-(\d{2})-(\d{2})/;

/**
 * @typedef {'Embarque' | 'Porto' | 'Folga' | 'Atestado'} TipoRegistro
 * @typedef {'Embarque' | 'Porto' | 'Folga' | 'Atestado' | 'PrevTrabalho' | 'PrevFolga'} TipoDiaCalendario
 *
 * @typedef {Object} RegistroEscala
 * @property {string | number} [id]
 * @property {string} [userId]
 * @property {string} [user_id]
 * @property {TipoRegistro} tipo
 * @property {string} data_inicio
 * @property {string} data_fim
 * @property {number} [dias_totais]
 * @property {string | null} [observacao]
 * @property {boolean} [sincronizado]
 * @property {boolean} [erroNegocio]
 *
 * @typedef {Object} RegraEscalaNormalizada
 * @property {number} diasTrab
 * @property {number} diasFolg
 * @property {number} proporcao
 *
 * @typedef {Object} DiaResolvido
 * @property {string} dataIso
 * @property {TipoRegistro} estadoEfetivo
 * @property {'Embarque' | 'Porto' | 'Folga' | null} estadoOperacionalBase
 * @property {boolean} temAtestado
 * @property {boolean} contaComoTrabalho
 * @property {boolean} contaComoFolga
 * @property {boolean} congelaCiclo
 * @property {RegistroEscala | null} registroOperacional
 * @property {RegistroEscala | null} registroAtestado
 * @property {RegistroEscala[]} registrosDoDia
 *
 * @typedef {Object} MetricasFolga
 * @property {number} diasTrabalhados
 * @property {number} folgasGeradas
 * @property {number} folgasGozadas
 * @property {number} saldo
 *
 * @typedef {Object} DiaCalendarioUI
 * @property {TipoDiaCalendario} tipo
 * @property {string} observacao
 * @property {boolean} real
 * @property {boolean} temAtestado
 * @property {RegistroEscala | null} registro
 *
 * @typedef {Object} PrevisaoEscala
 * @property {boolean} temHistorico
 * @property {string | null} inicioProximaFolga
 * @property {string | null} fimProximaFolga
 * @property {string | null} retornoAoTrabalho
 * @property {number | null} diasParaFolga
 * @property {number | null} diasParaRetorno
 * @property {boolean} temFolgaHoje
 * @property {boolean} chegouOuPassouPrevisao
 *
 * @typedef {Object} ResultadoCalendario
 * @property {Record<string, DiaCalendarioUI>} mapaDias
 * @property {PrevisaoEscala} previsao
 *
 * @typedef {Object} ResultadoValidacaoSobreposicao
 * @property {boolean} valido
 * @property {RegistroEscala | null} conflitoCom
 * @property {string | null} mensagem
 */

/**
 * Converte data civil 'YYYY-MM-DD' (ou timestamp ISO 'YYYY-MM-DDTHH:mm...')
 * em objeto Date UTC 00:00:00.000 sem desvio de fuso horário.
 * @param {string} [isoStr]
 * @returns {Date}
 */
export function parseISODateLocal(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') {
    const agora = new Date();
    return new Date(Date.UTC(agora.getFullYear(), agora.getMonth(), agora.getDate()));
  }
  const match = REGEX_DATA_CIVIL.exec(isoStr.trim());
  if (!match) {
    const agora = new Date();
    return new Date(Date.UTC(agora.getFullYear(), agora.getMonth(), agora.getDate()));
  }
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

/**
 * @param {Date} dateObj
 * @returns {string}
 */
export function formatISODateLocal(dateObj) {
  const ano = dateObj.getUTCFullYear();
  const mes = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
  const dia = String(dateObj.getUTCDate()).padStart(2, '0');
  return `${ano}-${mes}-${dia}`;
}

/**
 * @param {Date} [dataRef]
 * @returns {string}
 */
export function obterHojeISO(dataRef = new Date()) {
  const ano = dataRef.getFullYear();
  const mes = String(dataRef.getMonth() + 1).padStart(2, '0');
  const dia = String(dataRef.getDate()).padStart(2, '0');
  return `${ano}-${mes}-${dia}`;
}

/**
 * @param {string} isoStr
 * @param {number} deltaDias
 * @returns {string}
 */
export function adicionarDiasISO(isoStr, deltaDias) {
  const d = parseISODateLocal(isoStr);
  d.setUTCDate(d.getUTCDate() + deltaDias);
  return formatISODateLocal(d);
}

/**
 * @param {string} isoStr
 * @returns {string}
 */
export function subtrairUmDiaISO(isoStr) {
  return adicionarDiasISO(isoStr, -1);
}

/**
 * @param {string} [isoStr]
 * @returns {string}
 */
export function formatarDataBR(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') return '—';
  const match = REGEX_DATA_CIVIL.exec(isoStr.trim());
  if (!match) return '—';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/**
 * @param {string} [inicio]
 * @param {string} [fim]
 * @returns {number}
 */
export function calcularDias(inicio, fim) {
  if (!inicio || !fim) return 0;
  const d1 = parseISODateLocal(inicio);
  const d2 = parseISODateLocal(fim);
  const diffDays = Math.trunc((d2.getTime() - d1.getTime()) / MS_POR_DIA) + 1;
  return diffDays > 0 ? diffDays : 0;
}

/**
 * @param {string} origemIso
 * @param {string} destinoIso
 * @returns {number}
 */
export function diasEntreDatas(origemIso, destinoIso) {
  const d1 = parseISODateLocal(origemIso);
  const d2 = parseISODateLocal(destinoIso);
  return Math.trunc((d2.getTime() - d1.getTime()) / MS_POR_DIA);
}

/**
 * @param {number | null | undefined} dias
 * @returns {string}
 */
export function formatarContagemDias(dias) {
  if (dias === null || dias === undefined || Number.isNaN(dias)) return '';
  if (dias <= 0) return 'Hoje';
  if (dias === 1) return 'Falta 1 dia';
  return `Faltam ${dias} dias`;
}

/**
 * @param {{ dias_trabalho?: number | string, dias_folga?: number | string, diasTrab?: number, diasFolg?: number } | null} [perfil]
 * @returns {RegraEscalaNormalizada}
 */
export function normalizarRegraEscala(perfil = null) {
  const { diasTrabalho, diasFolga, minDias, maxDias } = APP_CONFIG.escalaPadrao;
  const brutoTrab = parseInt(String(perfil?.dias_trabalho ?? perfil?.diasTrab ?? ''), 10);
  const brutoFolg = parseInt(String(perfil?.dias_folga ?? perfil?.diasFolg ?? ''), 10);

  const diasTrab = Number.isFinite(brutoTrab)
    ? Math.min(maxDias, Math.max(minDias, brutoTrab))
    : diasTrabalho;

  const diasFolg = Number.isFinite(brutoFolg)
    ? Math.min(maxDias, Math.max(minDias, brutoFolg))
    : diasFolga;

  return {
    diasTrab,
    diasFolg,
    proporcao: diasFolg / diasTrab
  };
}

/**
 * @param {string} [codigo]
 * @returns {string}
 */
export function normalizarCodigoPosto(codigo) {
  if (codigo === 'MMA') return 'MAM';
  if (codigo === 'MAF') return 'MAC';
  return codigo || '';
}

/**
 * @param {string} [codigoPosto]
 * @param {Record<string, any>} [patentes]
 * @returns {any | null}
 */
export function obterPostoInfo(codigoPosto, patentes = PATENTES_BORDO) {
  const normalizado = normalizarCodigoPosto(codigoPosto);
  if (!normalizado) return null;
  return patentes[normalizado] || null;
}

/**
 * Ordena registros de forma determinística por data_inicio e desempate por id.
 * @param {RegistroEscala[]} registros
 * @returns {RegistroEscala[]}
 */
function ordenarRegistrosDeterministico(registros) {
  return [...registros].sort((a, b) => {
    if (a.data_inicio !== b.data_inicio) {
      return (a.data_inicio || '').localeCompare(b.data_inicio || '');
    }
    return String(a.id ?? '').localeCompare(String(b.id ?? ''));
  });
}

/**
 * Fonte única de verdade (Day-State Resolution):
 * Constrói um Bounded Sparse Map de datas civis YYYY-MM-DD com a precedência operacional:
 * Atestado suspende a contagem de trabalho/folga e congela o ciclo sem apagar o registro operacional base.
 * @param {RegistroEscala[]} [registros]
 * @returns {Map<string, DiaResolvido>}
 */
export function resolverLinhaDoTempoDiaria(registros = []) {
  /** @type {Map<string, RegistroEscala[]>} */
  const registrosPorDia = new Map();
  const ordenados = ordenarRegistrosDeterministico(registros);

  for (const reg of ordenados) {
    if (!reg?.data_inicio || !reg?.data_fim) continue;
    const cur = parseISODateLocal(reg.data_inicio);
    const fim = parseISODateLocal(reg.data_fim);
    let guardaDias = 0;

    while (cur.getTime() <= fim.getTime() && guardaDias < MAX_DIAS_REGISTRO) {
      const iso = formatISODateLocal(cur);
      let lista = registrosPorDia.get(iso);
      if (!lista) {
        lista = [];
        registrosPorDia.set(iso, lista);
      }
      lista.push(reg);
      cur.setUTCDate(cur.getUTCDate() + 1);
      guardaDias++;
    }
  }

  /** @type {Map<string, DiaResolvido>} */
  const linhaDoTempo = new Map();
  const datasOrdenadas = [...registrosPorDia.keys()].sort();

  for (const dataIso of datasOrdenadas) {
    const lista = registrosPorDia.get(dataIso) || [];
    const registroAtestado = lista.find((r) => r.tipo === 'Atestado') || null;
    const registroOperacional = lista.find((r) => r.tipo !== 'Atestado') || null;

    const estadoOperacionalBase = registroOperacional
      ? /** @type {'Embarque' | 'Porto' | 'Folga'} */ (registroOperacional.tipo)
      : null;

    const temAtestado = Boolean(registroAtestado);
    /** @type {TipoRegistro} */
    const estadoEfetivo = temAtestado
      ? 'Atestado'
      : (estadoOperacionalBase || 'Atestado');

    const contaComoTrabalho =
      !temAtestado && (estadoEfetivo === 'Embarque' || estadoEfetivo === 'Porto');
    const contaComoFolga = !temAtestado && estadoEfetivo === 'Folga';
    const congelaCiclo = temAtestado;

    linhaDoTempo.set(dataIso, {
      dataIso,
      estadoEfetivo,
      estadoOperacionalBase,
      temAtestado,
      contaComoTrabalho,
      contaComoFolga,
      congelaCiclo,
      registroOperacional,
      registroAtestado,
      registrosDoDia: lista
    });
  }

  return linhaDoTempo;
}

/**
 * Valida localmente no cliente a mesma restrição física do Postgres (`excl_escalas_sem_sobreposicao_operacional`):
 * Embarque, Porto e Folga não podem colidir entre si; Atestado pode coexistir com qualquer registro.
 * @param {{ editId?: string | number | null, id?: string | number | null, tipo: TipoRegistro, data_inicio: string, data_fim: string }} candidato
 * @param {RegistroEscala[]} [registrosExistentes]
 * @returns {ResultadoValidacaoSobreposicao}
 */
export function validarSobreposicaoLocal(candidato, registrosExistentes = []) {
  if (!candidato) {
    return { valido: true, conflitoCom: null, mensagem: null };
  }

  const idIgnorar = candidato.editId ?? candidato.id ?? null;
  const inicioCand = candidato.data_inicio;
  const fimCand = candidato.data_fim;

  if (!inicioCand || !fimCand || fimCand < inicioCand) {
    return {
      valido: false,
      conflitoCom: null,
      mensagem: 'A data final deve ser igual ou posterior à data inicial.'
    };
  }

  const diasPeriodo = calcularDias(inicioCand, fimCand);
  if (diasPeriodo > MAX_DIAS_REGISTRO) {
    return {
      valido: false,
      conflitoCom: null,
      mensagem: `O período máximo por lançamento é de ${MAX_DIAS_REGISTRO} dias.`
    };
  }

  if (candidato.tipo === 'Atestado') {
    return { valido: true, conflitoCom: null, mensagem: null };
  }

  for (const reg of registrosExistentes) {
    if (!reg || reg.tipo === 'Atestado') continue;
    if (idIgnorar !== null && String(reg.id) === String(idIgnorar)) continue;
    if (!reg.data_inicio || !reg.data_fim) continue;

    const haSobreposicao = inicioCand <= reg.data_fim && fimCand >= reg.data_inicio;
    if (haSobreposicao) {
      return {
        valido: false,
        conflitoCom: reg,
        mensagem: `Este período colide com o registro de ${reg.tipo} (${formatarDataBR(reg.data_inicio)} a ${formatarDataBR(reg.data_fim)}).`
      };
    }
  }

  return { valido: true, conflitoCom: null, mensagem: null };
}

/**
 * Calcula saldo de folgas usando a resolução diária canônica e aritmética inteira exata:
 * floor((diasTrabalhados * diasFolg) / diasTrab) — sem erro de ponto flutuante IEEE-754.
 * @param {RegistroEscala[]} [registros]
 * @param {Partial<RegraEscalaNormalizada> & { dias_trabalho?: number, dias_folga?: number }} [regraEscala]
 * @returns {MetricasFolga}
 */
export function calcularMetricasFolga(registros = [], regraEscala = normalizarRegraEscala()) {
  const { diasTrab, diasFolg } = normalizarRegraEscala({
    dias_trabalho: regraEscala?.diasTrab ?? regraEscala?.dias_trabalho,
    dias_folga: regraEscala?.diasFolg ?? regraEscala?.dias_folga
  });

  const linhaDoTempo = resolverLinhaDoTempoDiaria(registros);

  let diasTrabalhados = 0;
  let diasFolgaGozada = 0;

  for (const dia of linhaDoTempo.values()) {
    if (dia.contaComoTrabalho) {
      diasTrabalhados++;
    } else if (dia.contaComoFolga) {
      diasFolgaGozada++;
    }
  }

  const folgasGeradas = Math.floor((diasTrabalhados * diasFolg) / diasTrab);
  const saldo = folgasGeradas - diasFolgaGozada;

  return {
    diasTrabalhados,
    folgasGeradas,
    folgasGozadas: diasFolgaGozada,
    saldo
  };
}

/**
 * @param {Object} [params]
 * @param {RegistroEscala[]} [params.registros]
 * @param {Partial<RegraEscalaNormalizada> & { dias_trabalho?: number, dias_folga?: number }} [params.regraEscala]
 * @param {string} [params.hojeIso]
 * @param {string | null} [params.avisoDispensadoData]
 * @param {string | null} [params.continuaTrabalhandoHoje]
 * @returns {ResultadoCalendario}
 */
export function gerarMapaCalendarioEPrevisao({
  registros = [],
  regraEscala = normalizarRegraEscala(),
  hojeIso = obterHojeISO(),
  avisoDispensadoData = null,
  continuaTrabalhandoHoje = null
} = {}) {
  /** @type {Map<string, { tipo: TipoDiaCalendario, real: boolean, registro: RegistroEscala | null, temAtestado?: boolean, observacao?: string }>} */
  const mapa = new Map();
  const { diasTrab, diasFolg } = normalizarRegraEscala({
    dias_trabalho: regraEscala?.diasTrab ?? regraEscala?.dias_trabalho,
    dias_folga: regraEscala?.diasFolg ?? regraEscala?.dias_folga
  });

  const ordenados = ordenarRegistrosDeterministico(registros);
  const linhaDoTempo = resolverLinhaDoTempoDiaria(ordenados);
  const datasReais = [...linhaDoTempo.keys()].sort();
  const ultimaDataReal = datasReais.length > 0 ? datasReais[datasReais.length - 1] : null;

  for (const [iso, dia] of linhaDoTempo.entries()) {
    const tipoExibicao = dia.estadoOperacionalBase || 'Atestado';
    const regExibicao = dia.registroOperacional || dia.registroAtestado;
    const baseObs = dia.registroOperacional?.observacao || '';
    const obsAtestado = dia.registroAtestado?.observacao || '';

    const observacaoFinal = dia.temAtestado && dia.estadoOperacionalBase
      ? [baseObs, obsAtestado ? `Atestado: ${obsAtestado}` : 'Atestado'].filter(Boolean).join(' · ')
      : (regExibicao?.observacao || '');

    mapa.set(iso, {
      tipo: tipoExibicao,
      real: true,
      registro: regExibicao,
      temAtestado: dia.temAtestado,
      observacao: observacaoFinal
    });
  }

  /** @type {string | null} */
  let previsaoInicioFolga = null;
  /** @type {string | null} */
  let previsaoFimFolga = null;
  /** @type {string | null} */
  let retornoAoTrabalho = null;
  /** @type {'Embarque' | 'Porto' | 'Folga' | null} */
  let tipoUltimo = null;
  let diasOperacaoJaCumpridos = 0;

  if (ultimaDataReal) {
    tipoUltimo = linhaDoTempo.get(ultimaDataReal)?.estadoOperacionalBase || null;

    if (!tipoUltimo) {
      const primeiraDataReal = datasReais[0];
      const cursorBusca = parseISODateLocal(ultimaDataReal);
      for (let i = 0; i < 3660; i++) {
        cursorBusca.setUTCDate(cursorBusca.getUTCDate() - 1);
        const isoBusca = formatISODateLocal(cursorBusca);
        if (primeiraDataReal && isoBusca < primeiraDataReal) break;
        const tipoBusca = linhaDoTempo.get(isoBusca)?.estadoOperacionalBase || null;
        if (tipoBusca) {
          tipoUltimo = tipoBusca;
          break;
        }
      }
    }

    if (tipoUltimo === 'Folga') {
      let diasFolgaJaCumpridos = 0;
      const cursor = parseISODateLocal(ultimaDataReal);

      for (let guard = 0; guard < 3660; guard++) {
        const iso = formatISODateLocal(cursor);
        const dia = linhaDoTempo.get(iso);
        if (dia?.congelaCiclo) {
          cursor.setUTCDate(cursor.getUTCDate() - 1);
          continue;
        }
        if (dia?.contaComoFolga) {
          diasFolgaJaCumpridos++;
          cursor.setUTCDate(cursor.getUTCDate() - 1);
        } else {
          break;
        }
      }

      const proxCursor = parseISODateLocal(ultimaDataReal);
      proxCursor.setUTCDate(proxCursor.getUTCDate() + 1);

      const restanteFolga = Math.max(0, diasFolg - diasFolgaJaCumpridos);
      if (restanteFolga > 0) {
        previsaoInicioFolga = formatISODateLocal(proxCursor);
      }

      for (let i = 0; i < restanteFolga; i++) {
        const iso = formatISODateLocal(proxCursor);
        if (!mapa.has(iso)) mapa.set(iso, { tipo: 'PrevFolga', real: false, registro: null });
        previsaoFimFolga = iso;
        proxCursor.setUTCDate(proxCursor.getUTCDate() + 1);
      }

      retornoAoTrabalho = formatISODateLocal(proxCursor);

      for (let j = 0; j < diasTrab; j++) {
        const iso = formatISODateLocal(proxCursor);
        if (!mapa.has(iso)) mapa.set(iso, { tipo: 'PrevTrabalho', real: false, registro: null });
        proxCursor.setUTCDate(proxCursor.getUTCDate() + 1);
      }

      if (!previsaoInicioFolga) {
        previsaoInicioFolga = formatISODateLocal(proxCursor);
      }
      for (let k = 0; k < diasFolg; k++) {
        const iso = formatISODateLocal(proxCursor);
        if (!mapa.has(iso)) mapa.set(iso, { tipo: 'PrevFolga', real: false, registro: null });
        if (!previsaoFimFolga || restanteFolga === 0) {
          previsaoFimFolga = iso;
        }
        proxCursor.setUTCDate(proxCursor.getUTCDate() + 1);
      }
    } else if (tipoUltimo) {
      diasOperacaoJaCumpridos = 0;
      const cursor = parseISODateLocal(ultimaDataReal);

      for (let guard = 0; guard < 3660; guard++) {
        const iso = formatISODateLocal(cursor);
        const dia = linhaDoTempo.get(iso);
        if (dia?.congelaCiclo) {
          cursor.setUTCDate(cursor.getUTCDate() - 1);
          continue;
        }
        if (dia?.contaComoTrabalho) {
          diasOperacaoJaCumpridos++;
          cursor.setUTCDate(cursor.getUTCDate() - 1);
        } else {
          break;
        }
      }

      const diasBaseAteFolga = Math.max(diasTrab, diasOperacaoJaCumpridos);
      const proxCursor = parseISODateLocal(ultimaDataReal);
      proxCursor.setUTCDate(proxCursor.getUTCDate() + 1);

      const restanteTrabalho = Math.max(0, diasBaseAteFolga - diasOperacaoJaCumpridos);
      for (let i = 0; i < restanteTrabalho; i++) {
        const iso = formatISODateLocal(proxCursor);
        if (!mapa.has(iso)) mapa.set(iso, { tipo: 'PrevTrabalho', real: false, registro: null });
        proxCursor.setUTCDate(proxCursor.getUTCDate() + 1);
      }

      let diasProjetadosAteHoje = 0;
      while (
        formatISODateLocal(proxCursor) < hojeIso &&
        diasProjetadosAteHoje < MAX_DIAS_PROJECAO
      ) {
        const iso = formatISODateLocal(proxCursor);
        if (!mapa.has(iso)) mapa.set(iso, { tipo: 'PrevTrabalho', real: false, registro: null });
        proxCursor.setUTCDate(proxCursor.getUTCDate() + 1);
        diasProjetadosAteHoje++;
      }

      previsaoInicioFolga = formatISODateLocal(proxCursor);
      for (let j = 0; j < diasFolg; j++) {
        const iso = formatISODateLocal(proxCursor);
        if (!mapa.has(iso)) mapa.set(iso, { tipo: 'PrevFolga', real: false, registro: null });
        previsaoFimFolga = iso;
        proxCursor.setUTCDate(proxCursor.getUTCDate() + 1);
      }

      retornoAoTrabalho = formatISODateLocal(proxCursor);
    }
  }

  const tipoOperacionalRef = tipoUltimo || 'Embarque';

  const diaHoje = linhaDoTempo.get(hojeIso);
  const temDiasReaisFuturos = Boolean(ultimaDataReal && ultimaDataReal > hojeIso);

  const assumindoTrabalhoAteHoje =
    continuaTrabalhandoHoje === hojeIso &&
    !temDiasReaisFuturos &&
    !diaHoje?.contaComoFolga &&
    !diaHoje?.congelaCiclo &&
    diaHoje?.estadoOperacionalBase !== 'Folga';

  if (assumindoTrabalhoAteHoje && tipoOperacionalRef !== 'Folga') {
    const cursorTrab = ultimaDataReal ? parseISODateLocal(ultimaDataReal) : parseISODateLocal(hojeIso);
    if (ultimaDataReal) cursorTrab.setUTCDate(cursorTrab.getUTCDate() + 1);
    const hojeDate = parseISODateLocal(hojeIso);

    let guardaTrab = 0;
    while (cursorTrab.getTime() <= hojeDate.getTime() && guardaTrab < MAX_DIAS_PROJECAO) {
      const isoT = formatISODateLocal(cursorTrab);
      const diaT = linhaDoTempo.get(isoT);
      const temFolgaNoDia = diaT?.estadoOperacionalBase === 'Folga';
      if (!temFolgaNoDia) {
        const jaTemReal = mapa.has(isoT) && Boolean(mapa.get(isoT)?.real);
        if (!jaTemReal) {
          mapa.set(isoT, { tipo: tipoOperacionalRef, real: true, registro: null });
          diasOperacaoJaCumpridos++;
        }
      }
      cursorTrab.setUTCDate(cursorTrab.getUTCDate() + 1);
      guardaTrab++;
    }

    const cicloTrabalhoAtingido =
      diasOperacaoJaCumpridos >= diasTrab ||
      Boolean(previsaoInicioFolga && previsaoInicioFolga <= hojeIso);

    if (cicloTrabalhoAtingido) {
      const amanhaDate = parseISODateLocal(hojeIso);
      amanhaDate.setUTCDate(amanhaDate.getUTCDate() + 1);
      const amanhaIso = formatISODateLocal(amanhaDate);

      for (const [chave, val] of mapa.entries()) {
        if (!val.real && chave >= amanhaIso) {
          mapa.delete(chave);
        }
      }

      previsaoInicioFolga = amanhaIso;
      const folgaCursor = new Date(amanhaDate.getTime());
      for (let f = 0; f < diasFolg; f++) {
        const isoF = formatISODateLocal(folgaCursor);
        const temRegistroRealF = mapa.has(isoF) && Boolean(mapa.get(isoF)?.real);
        if (!temRegistroRealF) {
          mapa.set(isoF, { tipo: 'PrevFolga', real: false, registro: null });
        }
        previsaoFimFolga = isoF;
        folgaCursor.setUTCDate(folgaCursor.getUTCDate() + 1);
      }
      retornoAoTrabalho = formatISODateLocal(folgaCursor);
    }
  }

  /** @type {Record<string, DiaCalendarioUI>} */
  const mapaDias = {};
  for (const [isoKey, valor] of mapa.entries()) {
    mapaDias[isoKey] = {
      tipo: valor.tipo,
      observacao: valor.observacao !== undefined ? valor.observacao : (valor.registro?.observacao || ''),
      real: Boolean(valor.real),
      temAtestado: Boolean(valor.temAtestado || valor.tipo === 'Atestado'),
      registro: valor.registro || null
    };
  }

  const temFolgaHoje = diaHoje?.estadoOperacionalBase === 'Folga';

  const chegouOuPassouPrevisao = Boolean(
    !temFolgaHoje &&
    previsaoInicioFolga &&
    previsaoInicioFolga <= hojeIso &&
    avisoDispensadoData !== hojeIso
  );

  const diasParaFolga = previsaoInicioFolga ? diasEntreDatas(hojeIso, previsaoInicioFolga) : null;
  const diasParaRetorno = retornoAoTrabalho ? diasEntreDatas(hojeIso, retornoAoTrabalho) : null;

  return {
    mapaDias,
    previsao: {
      temHistorico: Boolean(ultimaDataReal),
      inicioProximaFolga: previsaoInicioFolga,
      fimProximaFolga: previsaoFimFolga,
      retornoAoTrabalho,
      diasParaFolga,
      diasParaRetorno,
      temFolgaHoje,
      chegouOuPassouPrevisao
    }
  };
}

/**
 * Calcula os indicadores do Radar de Rendições (7 e 15 dias), disponíveis em terra
 * e atestados ativos da frota de forma pura e determinística.
 * @param {Record<string, any>[]} [registros]
 * @param {string} [hojeIso]
 */
export function calcularRadarFrota(registros = [], hojeIso = obterHojeISO()) {
  const hojeDate = parseISODateLocal(hojeIso);

  /** @type {{ nome: string, posto: string, embarcacao: string, tipo: string, dataFim: string, diasRestantes: number, diasTotais: number }[]} */
  const rendicoes7d = [];
  /** @type {{ nome: string, posto: string, embarcacao: string, tipo: string, dataFim: string, diasRestantes: number, diasTotais: number }[]} */
  const rendicoes15d = [];
  /** @type {{ nome: string, posto: string, embarcacao: string, dataFim: string, diasRestantes: number }[]} */
  const disponiveisTerra = [];
  const atestadosAtivosIds = new Set();

  /**
   * @type {Map<string, {
   *   temAtestadoAtivo: boolean,
   *   emOperacaoHoje: boolean,
   *   operacaoAtiva: { nome: string, posto: string, embarcacao: string, tipo: string, dataInicio: string, dataFim: string, diasRestantes: number, diasTotais: number } | null,
   *   ultimaOperacaoInicio: string | null,
   *   ultimaFolgaElegivel: { nome: string, posto: string, embarcacao: string, dataInicio: string, dataFim: string, diasRestantes: number } | null
   * }>}
   */
  const porUsuario = new Map();

  for (const item of registros) {
    if (!item?.data_inicio || !item?.data_fim || item.data_fim < item.data_inicio) continue;

    const nome = item.nome_exibicao || 'Tripulante';
    const chaveUsuario = String(item.user_id || item.userId || nome);
    const posto = normalizarCodigoPosto(item.posto);
    const embarcacao = (item.embarcacao || '').trim() || 'Embarcação não informada';
    const jaIniciou = item.data_inicio <= hojeIso;
    const ativoHoje = jaIniciou && item.data_fim >= hojeIso;
    const fimDate = parseISODateLocal(item.data_fim);
    const diasRestantes = Math.round((fimDate.getTime() - hojeDate.getTime()) / MS_POR_DIA);

    let estadoUsuario = porUsuario.get(chaveUsuario);
    if (!estadoUsuario) {
      estadoUsuario = {
        temAtestadoAtivo: false,
        emOperacaoHoje: false,
        operacaoAtiva: null,
        ultimaOperacaoInicio: null,
        ultimaFolgaElegivel: null
      };
      porUsuario.set(chaveUsuario, estadoUsuario);
    }

    if (item.tipo === 'Atestado') {
      if (ativoHoje) {
        estadoUsuario.temAtestadoAtivo = true;
        atestadosAtivosIds.add(chaveUsuario);
      }
      continue;
    }

    if (!jaIniciou) {
      continue;
    }

    if (item.tipo === 'Embarque' || item.tipo === 'Porto') {
      if (!estadoUsuario.ultimaOperacaoInicio || item.data_inicio > estadoUsuario.ultimaOperacaoInicio) {
        estadoUsuario.ultimaOperacaoInicio = item.data_inicio;
      }

      if (ativoHoje) {
        estadoUsuario.emOperacaoHoje = true;
        if (diasRestantes >= 0 && diasRestantes <= 15) {
          const candidata = {
            nome,
            posto,
            embarcacao,
            tipo: item.tipo,
            dataInicio: item.data_inicio,
            dataFim: item.data_fim,
            diasRestantes,
            diasTotais: Number(item.dias_totais) || calcularDias(item.data_inicio, item.data_fim)
          };
          if (!estadoUsuario.operacaoAtiva || candidata.dataFim > estadoUsuario.operacaoAtiva.dataFim) {
            estadoUsuario.operacaoAtiva = candidata;
          }
        }
      }
      continue;
    }

    if (item.tipo === 'Folga' && diasRestantes >= -2 && diasRestantes <= 7) {
      const candidata = {
        nome,
        posto,
        embarcacao,
        dataInicio: item.data_inicio,
        dataFim: item.data_fim,
        diasRestantes
      };
      if (
        !estadoUsuario.ultimaFolgaElegivel ||
        candidata.dataFim > estadoUsuario.ultimaFolgaElegivel.dataFim ||
        (candidata.dataFim === estadoUsuario.ultimaFolgaElegivel.dataFim &&
          candidata.dataInicio > estadoUsuario.ultimaFolgaElegivel.dataInicio)
      ) {
        estadoUsuario.ultimaFolgaElegivel = candidata;
      }
    }
  }

  for (const usuario of porUsuario.values()) {
    if (usuario.temAtestadoAtivo) {
      continue;
    }

    if (usuario.emOperacaoHoje) {
      if (usuario.operacaoAtiva) {
        const { nome, posto, embarcacao, tipo, dataFim, diasRestantes, diasTotais } = usuario.operacaoAtiva;
        const entrada = { nome, posto, embarcacao, tipo, dataFim, diasRestantes, diasTotais };
        if (diasRestantes <= 7) {
          rendicoes7d.push(entrada);
        } else {
          rendicoes15d.push(entrada);
        }
      }
      continue;
    }

    if (usuario.ultimaFolgaElegivel) {
      const folgaJaSuperadaPorOperacao = Boolean(
        usuario.ultimaOperacaoInicio && usuario.ultimaOperacaoInicio > usuario.ultimaFolgaElegivel.dataFim
      );
      if (!folgaJaSuperadaPorOperacao) {
        const { nome, posto, embarcacao, dataFim, diasRestantes } = usuario.ultimaFolgaElegivel;
        disponiveisTerra.push({ nome, posto, embarcacao, dataFim, diasRestantes });
      }
    }
  }

  rendicoes7d.sort((a, b) => a.diasRestantes - b.diasRestantes);
  rendicoes15d.sort((a, b) => a.diasRestantes - b.diasRestantes);
  disponiveisTerra.sort((a, b) => a.diasRestantes - b.diasRestantes);

  return {
    rendicoes7d,
    rendicoes15d,
    disponiveisTerra,
    totalAtestadosAtivos: atestadosAtivosIds.size
  };
}