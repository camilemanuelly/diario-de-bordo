// @ts-check
import { APP_CONFIG } from './config.js';

import {
  calcularDias,
  calcularMetricasFolga,
  formatarDataBR,
  gerarMapaCalendarioEPrevisao,
  normalizarRegraEscala,
  obterHojeISO,
  parseISODateLocal,
  subtrairUmDiaISO,
  validarSobreposicaoLocal
} from './escalaEngine.js';

import {
  lerAvisoFolgaVistoHoje,
  lerContinuaTrabalhandoHoje,
  lerFlagStorage,
  limparTodosCachesLocais,
  marcarAvisoFolgaVistoHoje,
  salvarContinuaTrabalhandoHoje
} from './storageCache.js';

import {
  atualizarUsuarioAuth,
  buscarOuCriarPerfil,
  cadastrarComSenha,
  entrarComSenha,
  enviarResetSenha,
  escutarMudancaAuth,
  limparEscalasUsuario,
  listarEscalasUsuario,
  obterUrlAssinadaAvatar,
  obterClienteSupabase,
  obterSessaoAtual,
  sairDaConta,
  traduzirErroSupabase,
  uploadAvatarUsuario,
  listarEscalasFrota,
  obterVinculosGestaoUsuario,
  atualizarPapelMembro,
  listarMembrosEquipe
} from './supabaseClient.js';

import {
  abrirModalEdicaoRegistroUI,
  abrirModalNovoRegistroUI,
  alternarFormularioSecao,
  alternarVisaoAutenticada,
  atualizarAvisoExtensaoTrabalhoUI,
  atualizarBannerOffline,
  atualizarModoAuthUI,
  definirMensagemAuth,
  fecharFormulariosPerfilEConta,
  fecharModalRegistroUI,
  mostrarToast,
  renderizarAvisoFolgaPendenteUI,
  renderizarBannerPrevisaoUI,
  renderizarCalendarioUI,
  renderizarMetricasUI,
  renderizarPerfilUI,
  renderizarTabelaEscalasUI,
  selecionarTipoRegistroUI,
  alternarPainelFrotaUI,
  renderizarTabelaFrotaUI,
  alternarPainelEquipeUI,
  renderizarTabelaEquipeUI
} from './ui.js';

import {
  obterPerfilLocal,
  salvarPerfilLocal,
  obterEscalasLocais,
  salvarEscalasLocais,
  substituirEscalasUsuarioLocal,
  limparDadosUsuarioLocal,
  obterTodasMutacoesFila,
  removerEscalaLocal,
  removerMutacoesPorAlvo,
  resetarStatusProcessando,
  enfileirarMutacao,
  contarPendenciasSync,
  limparBancoLocal
} from './indexedDB.js';

import { dispararSync, inicializarSyncEngine } from './syncEngine.js';

import { migrarLocalStorageParaIndexedDB } from './migracao.js';

const estado = {
  modoAuth: 'login',
  usuarioAtual: null,
  perfilAtual: null,
  /** @type {import('./escalaEngine.js').RegistroEscala[]} */
  registrosCache: [],
  vinculosGestao: /** @type {any[]} */ ([]),
  escalasFrotaCache: /** @type {any[]} */ ([]),
  equipeOrganizacaoCache: /** @type {import('./supabaseClient.js').MembroEquipe[]} */ ([]),
  mesReferencia: (() => {
    const d = new Date();
    d.setDate(1);
    return d;
  })(),
  avisoFolgaDispensadoData: lerFlagStorage(APP_CONFIG.storageKeys.avisoFolgaDispensado),
  continuaTrabalhandoConfirmadoHoje: lerFlagStorage(APP_CONFIG.storageKeys.continuaTrabalhandoHoje)
};

let avisoSessaoExpiradaExibido = false;

function obterRegraAtiva() {
  const inputTrab = /** @type {HTMLInputElement | null} */ (document.getElementById('input-dias-trabalho'));
  const inputFolg = /** @type {HTMLInputElement | null} */ (document.getElementById('input-dias-folga'));

  const base = {
    dias_trabalho: inputTrab?.value ?? estado.perfilAtual?.dias_trabalho,
    dias_folga: inputFolg?.value ?? estado.perfilAtual?.dias_folga
  };

  return normalizarRegraEscala(base);
}

/**
 * Localiza o último registro operacional anterior ao início de uma Folga com lacuna de dias.
 * @param {string} dataInicioFolga
 */
function buscarTrabalhoComLacunaAntesDe(dataInicioFolga) {
  if (!dataInicioFolga) return null;
  const diaAntesFolga = subtrairUmDiaISO(dataInicioFolga);

  const candidato = [...estado.registrosCache]
    .filter((r) =>
      (r.tipo === 'Embarque' || r.tipo === 'Porto') &&
      r.data_inicio <= dataInicioFolga &&
      r.data_fim < diaAntesFolga
    )
    .sort((a, b) => {
      if (a.data_fim !== b.data_fim) return b.data_fim.localeCompare(a.data_fim);
      return String(b.id || '').localeCompare(String(a.id || ''));
    })
    .at(0);

  if (!candidato?.id) return null;

  const haBloqueioNoMeio = estado.registrosCache.some((r) =>
    String(r.id) !== String(candidato.id) &&
    r.tipo !== 'Atestado' &&
    r.data_inicio <= diaAntesFolga &&
    r.data_fim > candidato.data_fim
  );

  if (haBloqueioNoMeio) return null;

  return {
    registro: candidato,
    diaAntesFolga,
    diasLacuna: calcularDias(candidato.data_fim, diaAntesFolga) - 1
  };
}

/**
 * Atualiza o alerta de consentimento no modal sempre que o tipo ou data_inicio mudar.
 */
function sincronizarConsentimentoExtensaoModal() {
  const tipo = /** @type {HTMLInputElement | null} */ (document.getElementById('tipo'))?.value;
  const dataInicio = /** @type {HTMLInputElement | null} */ (document.getElementById('data_inicio'))?.value;

  if (tipo !== 'Folga' || !dataInicio) {
    atualizarAvisoExtensaoTrabalhoUI({ visivel: false });
    return;
  }

  const lacuna = buscarTrabalhoComLacunaAntesDe(dataInicio);
  if (!lacuna || lacuna.diasLacuna <= 0) {
    atualizarAvisoExtensaoTrabalhoUI({ visivel: false });
    return;
  }

  const labelDias = lacuna.diasLacuna === 1 ? '1 dia' : `${lacuna.diasLacuna} dias`;
  atualizarAvisoExtensaoTrabalhoUI({
    visivel: true,
    descricao: `Há um intervalo de ${labelDias} entre o fim do seu ${lacuna.registro.tipo} (${formatarDataBR(lacuna.registro.data_fim)}) e o início desta folga. Deseja estender esse ${lacuna.registro.tipo} até ${formatarDataBR(lacuna.diaAntesFolga)}?`
  });
}

function atualizarBannerConflitos() {
  const banner = document.getElementById('conflito-sync-banner');
  const texto = document.getElementById('conflito-sync-texto');
  if (!banner || !texto) return;

  const conflitos = estado.registrosCache.filter((r) => Boolean(r.erroNegocio));
  if (conflitos.length > 0 && estado.usuarioAtual) {
    texto.textContent = `${conflitos.length} lançamento(s) recusado(s) pelo servidor por sobreposição de datas e aguardando ajuste.`;
    banner.style.display = 'block';
  } else {
    banner.style.display = 'none';
  }
}

function atualizarTelasDeEscala() {
  const userId = estado.usuarioAtual?.id || null;
  const regraEscala = obterRegraAtiva();
  const metricas = calcularMetricasFolga(estado.registrosCache, regraEscala);
  renderizarMetricasUI(metricas);
  renderizarTabelaEscalasUI(estado.registrosCache);
  atualizarBannerConflitos();

  const hojeIso = obterHojeISO();
  const avisoVistoHoje = lerAvisoFolgaVistoHoje(userId);
  const continuaTrabHoje = lerContinuaTrabalhandoHoje(userId);

  estado.avisoFolgaDispensadoData = avisoVistoHoje;
  estado.continuaTrabalhandoConfirmadoHoje = continuaTrabHoje;

  const { mapaDias, previsao } = gerarMapaCalendarioEPrevisao({
    registros: estado.registrosCache,
    regraEscala,
    hojeIso,
    avisoDispensadoData: avisoVistoHoje,
    continuaTrabalhandoHoje: continuaTrabHoje
  });

  const hojeTemRegistroReal = Boolean(mapaDias[hojeIso]?.real);

  renderizarBannerPrevisaoUI({ previsao, regraEscala, hojeTemRegistroReal });
  renderizarAvisoFolgaPendenteUI(previsao);
  renderizarCalendarioUI({
    mesReferencia: estado.mesReferencia,
    mapaDias,
    continuaTrabalhandoHoje: estado.continuaTrabalhandoConfirmadoHoje,
    onSelecionarDia: (iso) => {
      abrirModalNovoRegistroUI({
        dataInicialISO: iso,
        tipoInicial: 'Porto',
        embarcacaoPadrao: (estado.perfilAtual?.embarcacao || '').trim(),
        onAtualizarModal: sincronizarConsentimentoExtensaoModal
      });
    },
    onMarcarFolgaDia: (iso) => {
      abrirModalNovoRegistroUI({
        dataInicialISO: iso,
        tipoInicial: 'Folga',
        embarcacaoPadrao: (estado.perfilAtual?.embarcacao || '').trim(),
        onAtualizarModal: sincronizarConsentimentoExtensaoModal
      });
    }
  });
}

function reconciliarEscalas({ escalasServidor, escalasLocais, filaPendente }) {
  const idsEmMutacao = new Set();
  const idsDeletadosLocalmente = new Set();

  for (const item of filaPendente) {
    if (item.tabela !== 'escalas') continue;
    const idAlvo = String(item.payload?.editId ?? item.payload?.id ?? '');
    if (!idAlvo) continue;

    if (item.operacao === 'DELETE') {
      idsDeletadosLocalmente.add(idAlvo);
    } else {
      idsEmMutacao.add(idAlvo);
    }
  }

  const baseServidorLimpa = escalasServidor.filter((escala) => {
    const id = String(escala.id);
    if (idsDeletadosLocalmente.has(id)) return false;
    if (idsEmMutacao.has(id)) return false;
    return true;
  });

  const pendentesLocais = escalasLocais.filter((escala) => {
    const id = String(escala.id);
    const isTemp = typeof escala.id === 'string' && escala.id.startsWith('temp_');
    const isModificado = idsEmMutacao.has(id) || Boolean(escala.erroNegocio);
    return (isTemp || isModificado) && !idsDeletadosLocalmente.has(id);
  });

  const resultado = [...pendentesLocais, ...baseServidorLimpa];
  resultado.sort((a, b) => (b.data_inicio || '').localeCompare(a.data_inicio || ''));
  return resultado;
}

async function atualizarAvatarAssinadoPerfil() {
  const ref = estado.perfilAtual?.avatar_url;
  if (!ref || !navigator.onLine) return;

  const urlAssinada = await obterUrlAssinadaAvatar(ref);
  if (urlAssinada && estado.perfilAtual?.avatar_url === ref) {
    renderizarPerfilUI({
      perfil: estado.perfilAtual,
      usuario: estado.usuarioAtual,
      avatarUrlResolvida: urlAssinada
    });
  }
}

async function carregarPerfilApp() {
  if (!estado.usuarioAtual) return;
  const userId = estado.usuarioAtual.id;

  try {
    const perfilLocal = await obterPerfilLocal(userId);
    if (perfilLocal) {
      estado.perfilAtual = perfilLocal;
      renderizarPerfilUI({ perfil: estado.perfilAtual, usuario: estado.usuarioAtual });
      atualizarAvatarAssinadoPerfil();
    }
  } catch (erroIdb) {
    console.warn('[Perfil] Leitura local IDB falhou:', erroIdb);
  }

  if (!navigator.onLine) {
    atualizarBannerOffline({ ativo: true });
    return;
  }

  try {
    const fila = await obterTodasMutacoesFila();
    const temUpdatePendente = fila.some(
      (item) => item.tabela === 'perfis' && item.operacao === 'UPDATE'
    );
    if (temUpdatePendente) return;

    const perfilServidor = await buscarOuCriarPerfil(estado.usuarioAtual);
    if (perfilServidor) {
      estado.perfilAtual = perfilServidor;
      await salvarPerfilLocal(userId, perfilServidor);
      atualizarBannerOffline({ ativo: !navigator.onLine });
      renderizarPerfilUI({ perfil: estado.perfilAtual, usuario: estado.usuarioAtual });
      await atualizarAvatarAssinadoPerfil();
    }
  } catch (erro) {
    console.warn('[Perfil] Revalidação remota falhou:', erro);
    atualizarBannerOffline({ ativo: true });
  }
}

let carregandoEscalas = false;
let recarregarPendente = false;

async function carregarEscalasApp(opcoes = { renderLocalPrimeiro: true }) {
  if (carregandoEscalas) {
    recarregarPendente = true;
    return;
  }
  carregandoEscalas = true;

  try {
    if (!estado.usuarioAtual) return;
    const userId = estado.usuarioAtual.id;
    let escalasLocais = [];

    if (opcoes.renderLocalPrimeiro) {
      try {
        escalasLocais = /** @type {any[]} */ ((await obterEscalasLocais(userId)) || []);
        estado.registrosCache = escalasLocais;
        atualizarTelasDeEscala();
      } catch (erroIdb) {
        console.warn('[Escalas] Leitura local IDB falhou:', erroIdb);
      }
    }

    if (!navigator.onLine) {
      atualizarBannerOffline({ ativo: true });
      atualizarTelasDeEscala();
      return;
    }

    try {
      if (escalasLocais.length === 0) {
        escalasLocais = /** @type {any[]} */ ((await obterEscalasLocais(userId)) || []);
      }

      const escalasServidor = await listarEscalasUsuario();
      const filaPendente = await obterTodasMutacoesFila();

      const escalasReconciliadas = reconciliarEscalas({
        escalasServidor,
        escalasLocais,
        filaPendente
      });

      estado.registrosCache = escalasReconciliadas;
      await substituirEscalasUsuarioLocal(userId, escalasReconciliadas);

      atualizarBannerOffline({ ativo: !navigator.onLine });
      atualizarTelasDeEscala();
    } catch (erro) {
      console.warn('[Escalas] Revalidação remota falhou:', erro);
      atualizarBannerOffline({ ativo: true });
      atualizarTelasDeEscala();
    }
  } finally {
    carregandoEscalas = false;
    if (recarregarPendente) {
      recarregarPendente = false;
      await carregarEscalasApp({ renderLocalPrimeiro: false });
    }
  }
}

function atualizarTabelaFrotaComFiltros(offline = !navigator.onLine) {
  const filtroEmbarcacao = /** @type {HTMLSelectElement | null} */ (document.getElementById('filtro-frota-embarcacao'))?.value || '';
  const filtroTipo = /** @type {HTMLSelectElement | null} */ (document.getElementById('filtro-frota-tipo'))?.value || '';
  renderizarTabelaFrotaUI({
    registros: estado.escalasFrotaCache,
    filtroEmbarcacao,
    filtroTipo,
    offline
  });
}

function atualizarTabelaEquipeComFiltro() {
  if (!estado.usuarioAtual) return;
  const termo = /** @type {HTMLInputElement | null} */ (document.getElementById('filtro-equipe-busca'))?.value || '';
  renderizarTabelaEquipeUI(estado.equipeOrganizacaoCache, estado.usuarioAtual.id, termo);
}

async function carregarEquipeApp() {
  if (!estado.usuarioAtual || !navigator.onLine) {
    estado.equipeOrganizacaoCache = [];
    alternarPainelEquipeUI(false);
    return;
  }

  const vinculoAdmin = estado.vinculosGestao.find((v) => v.papel === 'admin_org');
  if (!vinculoAdmin) {
    estado.equipeOrganizacaoCache = [];
    alternarPainelEquipeUI(false);
    return;
  }

  try {
    alternarPainelEquipeUI(true, vinculoAdmin.organizacoes?.nome || 'Organização');
    estado.equipeOrganizacaoCache = await listarMembrosEquipe(vinculoAdmin.organizacao_id);
    atualizarTabelaEquipeComFiltro();
  } catch (erro) {
    console.warn('[Admin] Falha ao carregar equipe da organização:', erro);
  }
}

async function carregarFrotaApp() {
  if (!estado.usuarioAtual) {
    estado.vinculosGestao = [];
    estado.escalasFrotaCache = [];
    alternarPainelFrotaUI(false);
    alternarPainelEquipeUI(false);
    return;
  }

  if (!navigator.onLine) {
    if (estado.vinculosGestao.length > 0) {
      alternarPainelFrotaUI(true);
      atualizarTabelaFrotaComFiltros(true);
    }
    return;
  }

  try {
    const vinculos = await obterVinculosGestaoUsuario(estado.usuarioAtual.id);
    estado.vinculosGestao = vinculos;

    if (vinculos.length === 0) {
      estado.escalasFrotaCache = [];
      alternarPainelFrotaUI(false);
      alternarPainelEquipeUI(false);
      return;
    }

    const resumo = vinculos
      .map((v) => {
        const orgNome = v.organizacoes?.nome || 'Organização';
        const papelLabel = v.papel === 'admin_org'
          ? 'Admin da Organização'
          : v.papel === 'rh'
            ? 'Gestão RH'
            : 'Comandante';
        return `${papelLabel} · ${orgNome}`;
      })
      .join(' | ');

    alternarPainelFrotaUI(true, resumo);
    estado.escalasFrotaCache = await listarEscalasFrota();
    atualizarTabelaFrotaComFiltros(false);
    await carregarEquipeApp();
  } catch (erro) {
    console.warn('[Frota] Falha ao carregar visão da frota:', erro);
    if (estado.vinculosGestao.length > 0) {
      atualizarTabelaFrotaComFiltros(true);
    }
  }
}

/** @type {Promise<void>} */
let sessaoLockPromise = Promise.resolve();
/** @type {string | null | undefined} */
let ultimoUserIdAplicado = undefined;

/**
 * @param {any} session
 */
function aplicarSessao(session) {
  const proxima = sessaoLockPromise.then(() => aplicarSessaoInterno(session));
  sessaoLockPromise = proxima.catch(() => {});
  return proxima;
}

async function aplicarSessaoInterno(session) {
  const novoUserId = session?.user?.id || null;
  if (novoUserId !== null && novoUserId === ultimoUserIdAplicado) {
    return;
  }
  ultimoUserIdAplicado = novoUserId;
  estado.usuarioAtual = session?.user || null;

  if (estado.usuarioAtual) {
    avisoSessaoExpiradaExibido = false;
    const userId = estado.usuarioAtual.id;
    estado.avisoFolgaDispensadoData = lerAvisoFolgaVistoHoje(userId);
    estado.continuaTrabalhandoConfirmadoHoje = lerContinuaTrabalhandoHoje(userId);
    alternarVisaoAutenticada(true);
    fecharFormulariosPerfilEConta();

    try {
      await migrarLocalStorageParaIndexedDB(userId);
    } catch (errMig) {
      console.warn('[Migração] Falha na migração localStorage->IDB:', errMig);
    }

    try {
      const resetados = await resetarStatusProcessando();
      if (resetados > 0) {
        console.info(`[SyncEngine] ${resetados} item(ns) resetados para 'pendente' no boot.`);
      }
    } catch (errReset) {
      console.warn('[SyncEngine] Falha ao resetar status processando:', errReset);
    }

    await carregarPerfilApp();
    await carregarEscalasApp();
    await carregarFrotaApp();

    if (navigator.onLine) {
      dispararSync();
    }
  } else {
    estado.perfilAtual = null;
    estado.registrosCache = [];
    estado.vinculosGestao = [];
    estado.escalasFrotaCache = [];
    estado.equipeOrganizacaoCache = [];
    alternarPainelFrotaUI(false);
    alternarPainelEquipeUI(false);
    atualizarBannerConflitos();
    estado.avisoFolgaDispensadoData = null;
    estado.continuaTrabalhandoConfirmadoHoje = null;
    atualizarBannerOffline({ ativo: false });
    alternarVisaoAutenticada(false);
  }
}

/**
 * Estende o registro operacional anterior até a véspera da Folga após consentimento explícito.
 */
async function aplicarExtensaoTrabalhoConsentida(lacuna, userId) {
  if (!lacuna?.registro?.id || !userId) return;

  const { registro, diaAntesFolga } = lacuna;
  const validacao = validarSobreposicaoLocal(
    {
      editId: registro.id,
      tipo: registro.tipo,
      data_inicio: registro.data_inicio,
      data_fim: diaAntesFolga
    },
    estado.registrosCache
  );

  if (!validacao.valido) {
    throw new Error(validacao.mensagem || 'Não foi possível estender o período anterior por conflito de datas.');
  }

  const novosDiasTotais = calcularDias(registro.data_inicio, diaAntesFolga);
  const registroAtualizado = {
    ...registro,
    userId,
    user_id: userId,
    data_fim: diaAntesFolga,
    dias_totais: novosDiasTotais,
    sincronizado: false,
    erroNegocio: false
  };

  const idx = estado.registrosCache.findIndex((r) => String(r.id) === String(registro.id));
  if (idx >= 0) {
    estado.registrosCache[idx] = registroAtualizado;
  }

  await salvarEscalasLocais(userId, [registroAtualizado], false);
  await enfileirarMutacao('escalas', 'UPDATE', {
    editId: registro.id,
    id: registro.id,
    userId,
    tipo: registroAtualizado.tipo,
    data_inicio: registroAtualizado.data_inicio,
    data_fim: registroAtualizado.data_fim,
    dias_totais: registroAtualizado.dias_totais,
    observacao: registroAtualizado.observacao || null
  });
}

async function confirmarTrabalhoAteHoje() {
  const userId = estado.usuarioAtual?.id;
  if (!userId) return;

  const hojeIso = obterHojeISO();
  const temFolgaHoje = estado.registrosCache.some(
    (r) => r.tipo === 'Folga' && r.data_inicio <= hojeIso && r.data_fim >= hojeIso
  );

  if (!temFolgaHoje) {
    const ultimoOperacional = [...estado.registrosCache]
      .filter((r) => r.tipo === 'Embarque' || r.tipo === 'Porto')
      .sort((a, b) => {
        if (a.data_fim !== b.data_fim) return b.data_fim.localeCompare(a.data_fim);
        return String(b.id || '').localeCompare(String(a.id || ''));
      })
      .at(0);

    if (ultimoOperacional?.id && ultimoOperacional.data_fim < hojeIso) {
      const validacao = validarSobreposicaoLocal(
        {
          editId: ultimoOperacional.id,
          tipo: ultimoOperacional.tipo,
          data_inicio: ultimoOperacional.data_inicio,
          data_fim: hojeIso
        },
        estado.registrosCache
      );

      if (!validacao.valido) {
        mostrarToast({
          titulo: 'Conflito de datas',
          mensagem: validacao.mensagem || 'Já existe outro registro operacional no caminho até hoje.'
        });
        return;
      }

      const novosDiasTotais = calcularDias(ultimoOperacional.data_inicio, hojeIso);
      const registroEstendido = {
        ...ultimoOperacional,
        userId,
        user_id: userId,
        data_fim: hojeIso,
        dias_totais: novosDiasTotais,
        sincronizado: false,
        erroNegocio: false
      };

      const idx = estado.registrosCache.findIndex(
        (r) => String(r.id) === String(ultimoOperacional.id)
      );
      if (idx >= 0) {
        estado.registrosCache[idx] = registroEstendido;
      }

      await salvarEscalasLocais(userId, [registroEstendido], false);
      await enfileirarMutacao('escalas', 'UPDATE', {
        editId: ultimoOperacional.id,
        id: ultimoOperacional.id,
        userId,
        tipo: registroEstendido.tipo,
        data_inicio: registroEstendido.data_inicio,
        data_fim: registroEstendido.data_fim,
        dias_totais: registroEstendido.dias_totais,
        observacao: registroEstendido.observacao || null
      });
    } else if (!ultimoOperacional) {
      const validacao = validarSobreposicaoLocal(
        { tipo: 'Embarque', data_inicio: hojeIso, data_fim: hojeIso },
        estado.registrosCache
      );
      if (!validacao.valido) {
        mostrarToast({
          titulo: 'Conflito de datas',
          mensagem: validacao.mensagem || 'Já existe um registro operacional na data de hoje.'
        });
        return;
      }

      const observacaoPadrao = (estado.perfilAtual?.embarcacao || '').trim() || null;
      const tempId = `temp_${crypto.randomUUID()}`;
      /** @type {import('./escalaEngine.js').RegistroEscala} */
      const novoRegistro = {
        id: tempId,
        userId,
        user_id: userId,
        tipo: 'Embarque',
        data_inicio: hojeIso,
        data_fim: hojeIso,
        dias_totais: 1,
        observacao: observacaoPadrao,
        sincronizado: false
      };

      estado.registrosCache.push(novoRegistro);
      await salvarEscalasLocais(userId, [novoRegistro], false);
      await enfileirarMutacao('escalas', 'INSERT', {
        id: tempId,
        userId,
        tipo: 'Embarque',
        data_inicio: hojeIso,
        data_fim: hojeIso,
        dias_totais: 1,
        observacao: observacaoPadrao
      });
    }

    estado.registrosCache.sort((a, b) =>
      (b.data_inicio || '').localeCompare(a.data_inicio || '')
    );
  }

  estado.avisoFolgaDispensadoData = hojeIso;
  estado.continuaTrabalhandoConfirmadoHoje = hojeIso;
  marcarAvisoFolgaVistoHoje(userId, hojeIso);
  salvarContinuaTrabalhandoHoje(userId, hojeIso);

  atualizarTelasDeEscala();
  dispararSync();
}

function vincularEventos() {
  document.getElementById('btn-resolver-conflito-topo')?.addEventListener('click', () => {
    const primeiroConflito = estado.registrosCache.find((r) => Boolean(r.erroNegocio));
    if (primeiroConflito) {
      abrirModalEdicaoRegistroUI(primeiroConflito, {
        onAtualizarModal: sincronizarConsentimentoExtensaoModal
      });
    }
  });

  document.getElementById('forecast-banner')?.addEventListener('click', async (event) => {
    const target = /** @type {HTMLElement | null} */ (event.target);
    const btn = /** @type {HTMLButtonElement | null} */ (target?.closest('#btn-confirmar-trabalho-hoje'));
    if (!btn || btn.disabled) return;

    const textoOriginal = btn.innerText;
    btn.disabled = true;
    btn.innerText = 'Salvando...';

    try {
      await confirmarTrabalhoAteHoje();
    } catch (erro) {
      mostrarToast({
        titulo: 'Falha ao confirmar trabalho',
        mensagem: traduzirErroSupabase(erro, 'Não foi possível registrar o trabalho de hoje.'),
        retryFn: confirmarTrabalhoAteHoje
      });
    } finally {
      if (btn.isConnected) {
        btn.disabled = false;
        btn.innerText = textoOriginal;
      }
    }
  });

  document.getElementById('tab-login')?.addEventListener('click', () => {
    estado.modoAuth = 'login';
    atualizarModoAuthUI('login');
  });

  document.getElementById('filtro-equipe-busca')?.addEventListener('input', () => {
    atualizarTabelaEquipeComFiltro();
  });

  document.getElementById('btn-atualizar-equipe')?.addEventListener('click', async () => {
    await carregarEquipeApp();
  });

  document.getElementById('tbody-equipe')?.addEventListener('click', async (event) => {
    const target = /** @type {HTMLElement | null} */ (event.target);
    const btn = /** @type {HTMLButtonElement | null} */ (target?.closest('button.btn-salvar-papel'));
    if (!btn || btn.disabled) return;

    const membroId = btn.dataset.membroId;
    const select = /** @type {HTMLSelectElement | null} */ (
      document.querySelector(`select.select-papel-membro[data-membro-id="${membroId}"]`)
    );
    if (!membroId || !select) return;

    const novoPapel = /** @type {'tripulante' | 'comandante' | 'rh' | 'admin_org'} */ (select.value);
    const textoOriginal = btn.innerText;
    btn.disabled = true;
    btn.innerText = 'Salvando...';

    try {
      await atualizarPapelMembro(membroId, novoPapel);
      const membroLocal = estado.equipeOrganizacaoCache.find((m) => String(m.membro_id) === String(membroId));
      if (membroLocal) membroLocal.papel = novoPapel;

      btn.innerText = '✓ Salvo';
      btn.style.background = '#16a34a';
      btn.style.borderColor = '#16a34a';

      mostrarToast({
        titulo: 'Permissão atualizada',
        mensagem: 'O nível de acesso do colaborador foi atualizado com sucesso.',
        tipo: 'info'
      });

      setTimeout(() => {
        if (btn.isConnected) {
          btn.style.background = '';
          btn.style.borderColor = '';
          btn.innerText = textoOriginal;
          btn.disabled = false;
        }
      }, 1500);
    } catch (erro) {
      btn.innerText = textoOriginal;
      btn.disabled = false;
      mostrarToast({
        titulo: 'Falha ao atualizar acesso',
        mensagem: traduzirErroSupabase(erro, 'Não foi possível alterar o papel deste colaborador.')
      });
    }
  });

  document.getElementById('tab-signup')?.addEventListener('click', () => {
    estado.modoAuth = 'signup';
    atualizarModoAuthUI('signup');
  });

  document.getElementById('link-esqueci-senha')?.addEventListener('click', async (event) => {
    event.preventDefault();
    const email = /** @type {HTMLInputElement | null} */ (document.getElementById('auth-email'))?.value.trim() || '';
    if (!email) {
      definirMensagemAuth('Digite seu e-mail no campo acima e clique novamente.');
      return;
    }
    definirMensagemAuth('Enviando link...');
    try {
      await enviarResetSenha(email);
      definirMensagemAuth('Link de redefinição enviado para o seu e-mail.');
    } catch (erro) {
      definirMensagemAuth('Erro ao enviar: ' + traduzirErroSupabase(erro));
    }
  });

  document.getElementById('auth-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = /** @type {HTMLInputElement} */ (document.getElementById('auth-email')).value.trim();
    const password = /** @type {HTMLInputElement} */ (document.getElementById('auth-password')).value;
    definirMensagemAuth('Processando...');

    try {
      if (estado.modoAuth === 'login') {
        const data = await entrarComSenha(email, password);
        definirMensagemAuth('');
        if (data?.session) await aplicarSessao(data.session);
      } else {
        await cadastrarComSenha(email, password);
        definirMensagemAuth('Conta criada. Verifique seu e-mail se a confirmação estiver ativa.');
      }
    } catch (erro) {
      const prefixo = estado.modoAuth === 'login' ? 'Erro ao entrar: ' : 'Erro ao cadastrar: ';
      definirMensagemAuth(prefixo + traduzirErroSupabase(erro));
    }
  });

  document.getElementById('btn-sair')?.addEventListener('click', async () => {
    const btnSair = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-sair'));
    if (btnSair?.disabled) return;

    const textoOriginal = btnSair ? btnSair.innerText : 'Sair';
    if (btnSair) {
      btnSair.disabled = true;
      btnSair.innerText = 'Saindo...';
    }

    const userId = estado.usuarioAtual?.id || null;

    try {
      let totalPendencias = await contarPendenciasSync();

      if (totalPendencias > 0 && navigator.onLine) {
        await Promise.race([
          dispararSync(),
          new Promise((resolve) => setTimeout(resolve, 2500))
        ]);
        totalPendencias = await contarPendenciasSync();
      }

      if (totalPendencias > 0) {
        const confirmarSaida = window.confirm(
          `Atenção: Você possui ${totalPendencias} lançamento(s) pendente(s) de envio ao servidor.\n\n` +
          `Se você sair agora sem conexão, esses registros locais serão apagados deste aparelho compartilhado para proteger sua privacidade.\n\n` +
          `Deseja realmente sair e descartar as alterações não sincronizadas?`
        );

        if (!confirmarSaida) {
          console.info('[Logout] Usuário cancelou o logout para aguardar sincronização.');
          return;
        }
      }

      await limparBancoLocal();
      limparTodosCachesLocais(userId);
      await Promise.race([
        sairDaConta().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 2000))
      ]);
      await aplicarSessao(null);
      mostrarToast({
        titulo: 'Sessão encerrada',
        mensagem: 'Sessão encerrada e dados locais limpos com segurança.',
        tipo: 'info'
      });
    } catch (erro) {
      console.error('[Logout] Erro durante o encerramento seguro de sessão:', erro);
      await limparBancoLocal().catch(() => {});
      limparTodosCachesLocais(userId);
      await aplicarSessao(null);
      mostrarToast({
        titulo: 'Sessão encerrada localmente',
        mensagem: 'Os dados locais deste aparelho foram removidos por segurança.',
        tipo: 'info'
      });
    } finally {
      if (btnSair) {
        btnSair.disabled = false;
        btnSair.innerText = textoOriginal;
      }
    }
  });

  document.getElementById('btn-toggle-perfil')?.addEventListener('click', () => {
    alternarFormularioSecao('perfil');
  });

  document.getElementById('btn-toggle-conta')?.addEventListener('click', () => {
    alternarFormularioSecao('conta');
  });

  document.getElementById('perfil-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!estado.usuarioAtual) return;

    const btn = /** @type {HTMLButtonElement} */ (document.getElementById('btn-salvar-perfil'));
    const textoOriginal = btn.innerText;
    btn.disabled = true;
    btn.innerText = 'Salvando...';

    try {
      const userId = estado.usuarioAtual.id;
      const nome_exibicao = /** @type {HTMLInputElement} */ (document.getElementById('input-nome')).value.trim();
      const posto = /** @type {HTMLSelectElement} */ (document.getElementById('select-posto')).value || null;
      const embarcacao = /** @type {HTMLInputElement} */ (document.getElementById('input-embarcacao')).value.trim() || null;
      const empresa = /** @type {HTMLInputElement} */ (document.getElementById('input-empresa')).value.trim() || 'Atem';
      const data_admissao = /** @type {HTMLInputElement} */ (document.getElementById('input-admissao')).value || null;
      const regra = normalizarRegraEscala({
        dias_trabalho: /** @type {HTMLInputElement} */ (document.getElementById('input-dias-trabalho')).value,
        dias_folga: /** @type {HTMLInputElement} */ (document.getElementById('input-dias-folga')).value
      });
      const inputFoto = /** @type {HTMLInputElement | null} */ (document.getElementById('input-foto'));
      const arquivoFoto = inputFoto?.files?.item(0) || null;

      let avatar_url = estado.perfilAtual?.avatar_url || null;
      let fotoIgnoradaOffline = false;

      if (arquivoFoto) {
        if (navigator.onLine) {
          avatar_url = await uploadAvatarUsuario(userId, arquivoFoto);
        } else {
          fotoIgnoradaOffline = true;
        }
      }

      const payload = {
        nome_exibicao,
        posto,
        embarcacao,
        empresa,
        data_admissao,
        dias_trabalho: regra.diasTrab,
        dias_folga: regra.diasFolg,
        avatar_url,
        updated_at: new Date().toISOString()
      };

      const perfilAtualizado = {
        ...(estado.perfilAtual || {}),
        ...payload,
        userId,
        id: userId
      };

      estado.perfilAtual = perfilAtualizado;
      await salvarPerfilLocal(userId, perfilAtualizado);
      await enfileirarMutacao('perfis', 'UPDATE', {
        userId,
        dados: payload
      });

      if (inputFoto) inputFoto.value = '';
      fecharFormulariosPerfilEConta();
      renderizarPerfilUI({ perfil: estado.perfilAtual, usuario: estado.usuarioAtual });
      atualizarAvatarAssinadoPerfil();
      atualizarTelasDeEscala();

      if (fotoIgnoradaOffline) {
        mostrarToast({
          titulo: 'Dados salvos offline',
          mensagem: 'Suas alterações foram gravadas no aparelho, mas o envio da foto exige internet.'
        });
      }

      dispararSync();
    } catch (erro) {
      mostrarToast({
        titulo: 'Falha ao salvar perfil',
        mensagem: traduzirErroSupabase(erro, 'Não foi possível salvar os dados do perfil.')
      });
    } finally {
      btn.disabled = false;
      btn.innerText = textoOriginal;
    }
  });

  document.getElementById('conta-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const novoEmail = /** @type {HTMLInputElement} */ (document.getElementById('input-novo-email')).value.trim();
    const novaSenha = /** @type {HTMLInputElement} */ (document.getElementById('input-nova-senha')).value;
    const confirmaSenha = /** @type {HTMLInputElement} */ (document.getElementById('input-confirma-senha')).value;
    const msgEl = document.getElementById('conta-msg');

    if (!novoEmail && !novaSenha) {
      msgEl.innerText = 'Preencha e-mail ou senha para alterar.';
      return;
    }
    if (novaSenha && novaSenha.length < 6) {
      msgEl.innerText = 'A nova senha deve ter no mínimo 6 caracteres.';
      return;
    }
    if (novaSenha && novaSenha !== confirmaSenha) {
      msgEl.innerText = 'As senhas não coincidem.';
      return;
    }

    const updates = {};
    if (novoEmail) updates.email = novoEmail;
    if (novaSenha) updates.password = novaSenha;

    try {
      await atualizarUsuarioAuth(updates);
      msgEl.innerText = 'Dados da conta atualizados.';
    } catch (erro) {
      msgEl.innerText = 'Erro: ' + traduzirErroSupabase(erro);
    }
  });

  document.getElementById('btn-copiar-diagnostico')?.addEventListener('click', async () => {
    try {
      const pendencias = await contarPendenciasSync();
      const swRegs = 'serviceWorker' in navigator
        ? await navigator.serviceWorker.getRegistrations()
        : [];
      const armazenamentoPersistente = navigator.storage?.persisted
        ? await navigator.storage.persisted().catch(() => false)
        : false;

      const diagnostico = {
        app: 'Diário de Bordo',
        versaoCache: APP_CONFIG.cacheName,
        geradoEm: new Date().toISOString(),
        online: navigator.onLine,
        registrosLocais: estado.registrosCache.length,
        pendenciasSync: pendencias,
        perfilGestor: estado.vinculosGestao.length > 0,
        serviceWorkerAtivo: swRegs.some((r) => Boolean(r.active)),
        armazenamentoPersistente,
        permissaoNotificacao: 'Notification' in window ? Notification.permission : 'indisponivel',
        navegador: navigator.userAgent
      };

      await navigator.clipboard.writeText(JSON.stringify(diagnostico, null, 2));
      mostrarToast({
        titulo: 'Diagnóstico copiado',
        mensagem: 'Relatório técnico copiado. Basta colar no WhatsApp do suporte.',
        tipo: 'info'
      });
    } catch {
      mostrarToast({
        titulo: 'Não foi possível copiar',
        mensagem: 'Seu navegador bloqueou o acesso à área de transferência.'
      });
    }
  });

  document.getElementById('btn-marcar-folga-hoje')?.addEventListener('click', () => {
    abrirModalNovoRegistroUI({
      dataInicialISO: obterHojeISO(),
      tipoInicial: 'Folga',
      embarcacaoPadrao: (estado.perfilAtual?.embarcacao || '').trim(),
      onAtualizarModal: sincronizarConsentimentoExtensaoModal
    });
  });

  document.getElementById('btn-dispensar-aviso-folga')?.addEventListener('click', async (event) => {
    const btn = /** @type {HTMLButtonElement | null} */ (event.currentTarget);
    if (btn?.disabled) return;

    const textoOriginal = btn ? btn.innerText : '';
    if (btn) {
      btn.disabled = true;
      btn.innerText = 'Salvando...';
    }

    try {
      await confirmarTrabalhoAteHoje();
    } catch (erro) {
      mostrarToast({
        titulo: 'Falha ao confirmar trabalho',
        mensagem: traduzirErroSupabase(erro, 'Não foi possível registrar o trabalho de hoje.'),
        retryFn: confirmarTrabalhoAteHoje
      });
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerText = textoOriginal;
      }
    }
  });

  document.getElementById('btn-mes-anterior')?.addEventListener('click', () => {
    estado.mesReferencia = new Date(estado.mesReferencia.getFullYear(), estado.mesReferencia.getMonth() - 1, 1);
    atualizarTelasDeEscala();
  });

  document.getElementById('btn-mes-proximo')?.addEventListener('click', () => {
    estado.mesReferencia = new Date(estado.mesReferencia.getFullYear(), estado.mesReferencia.getMonth() + 1, 1);
    atualizarTelasDeEscala();
  });

  document.getElementById('btn-novo-registro')?.addEventListener('click', () => {
    abrirModalNovoRegistroUI({
      dataInicialISO: obterHojeISO(),
      tipoInicial: 'Porto',
      embarcacaoPadrao: (estado.perfilAtual?.embarcacao || '').trim(),
      onAtualizarModal: sincronizarConsentimentoExtensaoModal
    });
  });

  document.getElementById('btn-fechar-modal')?.addEventListener('click', () => {
    fecharModalRegistroUI((estado.perfilAtual?.embarcacao || '').trim());
  });

  document.getElementById('btn-cancelar-modal')?.addEventListener('click', () => {
    fecharModalRegistroUI((estado.perfilAtual?.embarcacao || '').trim());
  });

  document.getElementById('modal-registro')?.addEventListener('click', (event) => {
    if (/** @type {HTMLElement} */ (event.target).id === 'modal-registro') {
      fecharModalRegistroUI((estado.perfilAtual?.embarcacao || '').trim());
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      const modal = document.getElementById('modal-registro');
      if (modal?.classList.contains('is-open')) {
        fecharModalRegistroUI((estado.perfilAtual?.embarcacao || '').trim());
      }
    }
  });

  document.querySelectorAll('#tipo-chips .tipo-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      selecionarTipoRegistroUI(/** @type {HTMLElement} */ (btn).dataset.tipo);
      sincronizarConsentimentoExtensaoModal();
    });
  });

  document.getElementById('data_inicio')?.addEventListener('change', () => {
    sincronizarConsentimentoExtensaoModal();
  });

  document.getElementById('escala-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!estado.usuarioAtual) return;

    const btnSalvar = /** @type {HTMLButtonElement} */ (document.getElementById('btn-salvar'));
    if (btnSalvar.disabled) return;

    const textoBtnOriginal = btnSalvar.innerText;
    const editId = /** @type {HTMLInputElement} */ (document.getElementById('edit-id')).value || null;
    const tipo = /** @type {import('./escalaEngine.js').TipoRegistro} */ (
      /** @type {HTMLInputElement} */ (document.getElementById('tipo')).value
    );
    const data_inicio = /** @type {HTMLInputElement} */ (document.getElementById('data_inicio')).value;
    const data_fim = /** @type {HTMLInputElement} */ (document.getElementById('data_fim')).value;
    let observacao = /** @type {HTMLInputElement} */ (document.getElementById('observacao')).value.trim();

    if (!observacao && (tipo === 'Embarque' || tipo === 'Porto') && estado.perfilAtual?.embarcacao) {
      observacao = estado.perfilAtual.embarcacao.trim();
    }

    const dias_totais = calcularDias(data_inicio, data_fim);
    if (dias_totais <= 0 || parseISODateLocal(data_fim) < parseISODateLocal(data_inicio)) {
      mostrarToast({
        titulo: 'Período inválido',
        mensagem: 'A data final deve ser igual ou posterior à data inicial.'
      });
      return;
    }

    const validacao = validarSobreposicaoLocal(
      { editId, tipo, data_inicio, data_fim },
      estado.registrosCache
    );
    if (!validacao.valido) {
      mostrarToast({
        titulo: 'Conflito de datas',
        mensagem: validacao.mensagem || 'Já existe um registro operacional sobreposto a este período.'
      });
      return;
    }

    btnSalvar.disabled = true;
    btnSalvar.innerText = editId ? 'Atualizando...' : 'Salvando...';

    try {
      const userId = estado.usuarioAtual.id;

      if (tipo === 'Folga') {
        const checkEstender = /** @type {HTMLInputElement | null} */ (
          document.getElementById('check-estender-trabalho')
        );
        if (checkEstender?.checked) {
          const lacuna = buscarTrabalhoComLacunaAntesDe(data_inicio);
          if (lacuna) {
            await aplicarExtensaoTrabalhoConsentida(lacuna, userId);
          }
        }
        estado.continuaTrabalhandoConfirmadoHoje = null;
        salvarContinuaTrabalhandoHoje(userId, null);
      }

      const existente = editId
        ? estado.registrosCache.find((r) => String(r.id) === String(editId))
        : null;

      const idRegistro = editId
        ? (existente?.id ?? (editId.startsWith('temp_') ? editId : Number(editId)))
        : `temp_${crypto.randomUUID()}`;

      /** @type {any} */
      const registroOtimista = {
        ...(existente || {}),
        id: idRegistro,
        userId,
        user_id: userId,
        tipo,
        data_inicio,
        data_fim,
        dias_totais,
        observacao: observacao || null,
        sincronizado: false,
        erroNegocio: false,
        motivoErroNegocio: null,
        atualizadoEmLocal: new Date().toISOString()
      };

      const idx = estado.registrosCache.findIndex((r) => String(r.id) === String(idRegistro));
      if (idx >= 0) {
        estado.registrosCache[idx] = registroOtimista;
      } else {
        estado.registrosCache.push(registroOtimista);
      }

      estado.registrosCache.sort((a, b) =>
        (b.data_inicio || '').localeCompare(a.data_inicio || '')
      );

      await salvarEscalasLocais(userId, [registroOtimista], false);

      if (editId) {
        await enfileirarMutacao('escalas', 'UPDATE', {
          editId: idRegistro,
          id: idRegistro,
          userId,
          tipo,
          data_inicio,
          data_fim,
          dias_totais,
          observacao: observacao || null
        });
      } else {
        await enfileirarMutacao('escalas', 'INSERT', {
          id: idRegistro,
          userId,
          tipo,
          data_inicio,
          data_fim,
          dias_totais,
          observacao: observacao || null
        });
      }

      fecharModalRegistroUI((estado.perfilAtual?.embarcacao || '').trim());
      atualizarTelasDeEscala();
      dispararSync();
    } catch (erro) {
      mostrarToast({
        titulo: editId ? 'Falha ao atualizar localmente' : 'Falha ao salvar localmente',
        mensagem: erro?.message || 'Não foi possível gravar o registro no dispositivo.'
      });
    } finally {
      btnSalvar.disabled = false;
      btnSalvar.innerText = textoBtnOriginal;
    }
  });

  document.getElementById('lista-escalas')?.addEventListener('click', async (event) => {
    const target = /** @type {HTMLElement | null} */ (event.target);
    const botao = /** @type {HTMLButtonElement | null} */ (target?.closest('button[data-action]'));
    if (!botao || !estado.usuarioAtual) return;

    const acao = botao.dataset.action;
    const rawId = botao.dataset.id;
    if (!rawId) return;

    const isTemp = rawId.startsWith('temp_');
    const id = isTemp ? rawId : Number(rawId);
    if (!isTemp && !Number.isFinite(id)) return;

    if (acao === 'editar') {
      const item = estado.registrosCache.find((r) => String(r.id) === String(id));
      if (item) {
        abrirModalEdicaoRegistroUI(item, {
          onAtualizarModal: sincronizarConsentimentoExtensaoModal
        });
      }
      return;
    }

    if (acao === 'excluir') {
      if (!confirm('Tem certeza que deseja apagar este registro?')) return;

      const userId = estado.usuarioAtual.id;
      const itemAlvo = estado.registrosCache.find((r) => String(r.id) === String(id));

      try {
        estado.registrosCache = estado.registrosCache.filter(
          (r) => String(r.id) !== String(id)
        );
        await removerEscalaLocal(id);

        if (isTemp && itemAlvo?.erroNegocio) {
          await removerMutacoesPorAlvo('escalas', id);
        } else {
          await enfileirarMutacao('escalas', 'DELETE', { id, userId });
        }

        atualizarTelasDeEscala();
        dispararSync();
      } catch (erro) {
        console.error('[Escalas] Erro ao excluir registro localmente:', erro);
        mostrarToast({
          titulo: 'Falha ao excluir localmente',
          mensagem: 'Não foi possível remover o registro do dispositivo.'
        });
      }
    }
  });

  document.getElementById('btn-limpar-tudo')?.addEventListener('click', async () => {
    if (!estado.usuarioAtual || estado.registrosCache.length === 0) return;
    if (!navigator.onLine) {
      mostrarToast({
        titulo: 'Sem conexão com o servidor',
        mensagem: 'Conecte-se à internet para apagar todos os registros no servidor e no aparelho com segurança.'
      });
      return;
    }
    if (!confirm('Apagar TODOS os seus registros permanentemente?')) return;

    const userId = estado.usuarioAtual.id;
    const executarLimpeza = async () => {
      const tarefa = async () => {
        await limparEscalasUsuario(userId);
        await limparDadosUsuarioLocal(userId);
        estado.registrosCache = [];
        fecharModalRegistroUI((estado.perfilAtual?.embarcacao || '').trim());
        await carregarEscalasApp({ renderLocalPrimeiro: false });
      };

      if (typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks) {
        await navigator.locks.request('diario_bordo_sync_lock', tarefa);
      } else {
        await tarefa();
      }
    };

    try {
      await executarLimpeza();
    } catch (erro) {
      mostrarToast({
        titulo: 'Falha ao limpar registros',
        mensagem: traduzirErroSupabase(erro, 'Não foi possível apagar todos os registros.'),
        retryFn: executarLimpeza
      });
    }
  });

  window.addEventListener('sync:concluido', async (evento) => {
    if (!estado.usuarioAtual) return;
    const { interrompidoPorRede } = /** @type {CustomEvent} */ (evento).detail || {};
    if (interrompidoPorRede) return;

    await carregarPerfilApp();
    await carregarEscalasApp({ renderLocalPrimeiro: false });
    await carregarFrotaApp();
  });

  window.addEventListener('sync:sessao_expirada', () => {
    if (avisoSessaoExpiradaExibido) return;
    avisoSessaoExpiradaExibido = true;
    mostrarToast({
      titulo: 'Sessão expirada',
      mensagem: 'Seus registros feitos offline continuam salvos com segurança no aparelho. Faça login novamente para sincronizar com o servidor.'
    });
  });

  window.addEventListener('offline', () => {
    if (!estado.usuarioAtual) return;
    atualizarBannerOffline({ ativo: true });
  });

  window.addEventListener('migracao:falha', (evento) => {
    const mensagem = /** @type {CustomEvent} */ (evento).detail?.mensagem || 'Sincronização do armazenamento local pendente.';
    mostrarToast({
      titulo: 'Aviso',
      mensagem
    });
  });

  window.addEventListener('sync:erro_negocio', async (evento) => {
    const { item, erro } = /** @type {CustomEvent} */ (evento).detail || {};
    const mensagem = traduzirErroSupabase(
      erro,
      'Já existe um registro de Porto, Embarque ou Folga nessas datas. Ajuste o período ou edite o lançamento existente.'
    );

    mostrarToast({
      titulo: 'Conflito na sincronização',
      mensagem
    });

    if (item?.tabela === 'escalas' && estado.usuarioAtual) {
      const idAlvo = String(item.payload?.editId ?? item.payload?.id ?? '');
      const idx = estado.registrosCache.findIndex((r) => String(r.id) === idAlvo);

      if (idx >= 0) {
        const escalaComConflito = {
          ...estado.registrosCache[idx],
          sincronizado: false,
          erroNegocio: true,
          motivoErroNegocio: mensagem
        };
        estado.registrosCache[idx] = escalaComConflito;

        await salvarEscalasLocais(estado.usuarioAtual.id, [escalaComConflito], false);
        atualizarTelasDeEscala();
      }
    }
  });

  window.addEventListener('sync:sucesso', (evento) => {
    const { tabela, tempId, registroServidor } = /** @type {CustomEvent} */ (evento).detail || {};

    if (tabela === 'escalas' && registroServidor && estado.registrosCache) {
      const idBusca = String(tempId ?? registroServidor.id);
      const idx = estado.registrosCache.findIndex(
        (r) => String(r.id) === idBusca || String(r.id) === String(registroServidor.id)
      );

      const escalaAtualizada = {
        ...(idx >= 0 ? estado.registrosCache[idx] : {}),
        ...registroServidor,
        sincronizado: true,
        erroNegocio: false,
        motivoErroNegocio: null
      };

      if (idx >= 0) {
        estado.registrosCache[idx] = escalaAtualizada;
      } else {
        estado.registrosCache.push(escalaAtualizada);
      }

      estado.registrosCache.sort((a, b) =>
        (b.data_inicio || '').localeCompare(a.data_inicio || '')
      );

      atualizarTelasDeEscala();
    }
  });

  document.getElementById('filtro-frota-embarcacao')?.addEventListener('change', () => {
    atualizarTabelaFrotaComFiltros();
  });

  document.getElementById('filtro-frota-tipo')?.addEventListener('change', () => {
    atualizarTabelaFrotaComFiltros();
  });

  document.getElementById('btn-atualizar-frota')?.addEventListener('click', async () => {
    await carregarFrotaApp();
  });
}

export function registrarServiceWorker() {
  const podeRegistrar =
    'serviceWorker' in navigator &&
    (window.location.protocol === 'https:' ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1');

  if (!podeRegistrar) return;

  const executarRegistro = () => {
    navigator.serviceWorker
      .register('./service-worker.js')
      .then((reg) => console.info('[PWA] Service Worker ativo:', reg.scope))
      .catch((err) => console.warn('[PWA] Falha ao registrar Service Worker:', err));
  };

  if (document.readyState === 'complete') {
    executarRegistro();
  } else {
    window.addEventListener('load', executarRegistro, { once: true });
  }
}

async function iniciarApp() {
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    navigator.storage.persist().catch(() => {});
  }

  registrarServiceWorker();
  vincularEventos();
  inicializarSyncEngine();

  try {
    obterClienteSupabase();
  } catch (erro) {
    definirMensagemAuth(erro.message || 'Não foi possível carregar o cliente do Supabase.');
    return;
  }

  escutarMudancaAuth(async (sessao) => {
    await aplicarSessao(sessao);
  });

  try {
    const sessaoInicial = await obterSessaoAtual();
    await aplicarSessao(sessaoInicial);
  } catch (erro) {
    definirMensagemAuth('Erro ao verificar sessão: ' + traduzirErroSupabase(erro));
  }
}

iniciarApp();