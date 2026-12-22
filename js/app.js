// @ts-check
import { APP_CONFIG } from './config.js';

import {
  MAX_DIAS_REGISTRO,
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
  limparTokensAuthSupabaseLocal,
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
  sairDaContaLocal,
  traduzirErroSupabase,
  uploadAvatarUsuario,
  listarEscalasFrota,
  obterVinculosGestaoUsuario,
  atualizarPapelMembro,
  listarMembrosEquipe
} from './supabaseClient.js';

import {
  abrirFormularioSecaoUI,
  abrirModalEdicaoRegistroUI,
  abrirModalNovoRegistroUI,
  alternarFormularioSecao,
  alternarVisaoAutenticada,
  alternarVisibilidadeSenhaUI,
  atualizarAvisoExtensaoTrabalhoUI,
  atualizarBannerOffline,
  atualizarModoAuthUI,
  atualizarSeletorOrganizacaoEquipeUI,
  definirLoadingAuthUI,
  definirMensagemAuth,
  definirVisibilidade,
  fecharFormulariosPerfilEConta,
  fecharModalRegistroUI,
  mostrarToast,
  obterMetaPapelUI,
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
  removerDaFila,
  removerEscalaLocal,
  removerMutacoesPorAlvo,
  recolocarItemFilaPendente,
  enfileirarMutacao,
  contarPendenciasSync,
  limparBancoLocal
} from './indexedDB.js';

import {
  abortarCicloSincronizacao,
  dispararSync,
  executarComLockSyncExclusivo,
  inicializarSyncEngine,
  recuperarItensProcessandoComLock
} from './syncEngine.js';

import { migrarLocalStorageParaIndexedDB } from './migracao.js';

const estado = {
  modoAuth: 'login',
  /** @type {Record<string, any> | null} */
  usuarioAtual: null,
  /** @type {Record<string, any> | null} */
  perfilAtual: null,
  /** @type {import('./escalaEngine.js').RegistroEscala[]} */
  registrosCache: [],
  /** @type {Record<string, any>[]} */
  errosNegocioFila: [],
  vinculosGestao: /** @type {any[]} */ ([]),
  escalasFrotaCache: /** @type {any[]} */ ([]),
  equipeOrganizacaoCache: /** @type {import('./supabaseClient.js').MembroEquipe[]} */ ([]),
  /** @type {string | null} */
  organizacaoAdminSelecionadaId: null,
  mesReferencia: (() => {
    const d = new Date();
    d.setDate(1);
    return d;
  })(),
  avisoFolgaDispensadoData: lerFlagStorage(APP_CONFIG.storageKeys.avisoFolgaDispensado),
  continuaTrabalhandoConfirmadoHoje: lerFlagStorage(APP_CONFIG.storageKeys.continuaTrabalhandoHoje)
};

let avisoSessaoExpiradaExibido = false;
let bootSessaoConcluido = false;
let authEmAndamento = false;
let resetSenhaEmAndamento = false;

/**
 * Escapa identificadores dinâmicos para uso seguro em seletores CSS de atributo.
 * @param {string} valor
 * @returns {string}
 */
function escaparSeletorCSS(valor) {
  const texto = String(valor ?? '');
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(texto);
  }
  return texto.replace(/["\\]/g, '\\$&');
}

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

async function sincronizarErrosNegocioFila() {
  if (!estado.usuarioAtual) {
    estado.errosNegocioFila = [];
    atualizarBannerConflitos();
    return;
  }

  try {
    const fila = await obterTodasMutacoesFila();
    estado.errosNegocioFila = fila.filter((item) => item.status === 'erro_negocio');
  } catch {
    estado.errosNegocioFila = [];
  }
  atualizarBannerConflitos();
}

function atualizarBannerConflitos() {
  const banner = document.getElementById('conflito-sync-banner');
  const titulo = document.getElementById('conflito-sync-titulo');
  const texto = document.getElementById('conflito-sync-texto');
  const btnResolver = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-resolver-conflito-topo'));
  const btnDescartar = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-descartar-conflito-topo'));
  if (!banner || !texto) return;

  if (!estado.usuarioAtual) {
    definirVisibilidade(banner, false);
    return;
  }

  const conflitosEscala = estado.registrosCache.filter((r) => Boolean(r.erroNegocio));
  const errosPerfil = estado.errosNegocioFila.filter((item) => item.tabela === 'perfis');
  const errosDelete = estado.errosNegocioFila.filter(
    (item) => item.tabela === 'escalas' && item.operacao === 'DELETE'
  );

  if (conflitosEscala.length > 0) {
    if (titulo) titulo.textContent = 'Conflito de sincronização pendente';
    texto.textContent = `${conflitosEscala.length} lançamento(s) recusado(s) pelo servidor e aguardando ajuste.`;
    if (btnResolver) {
      btnResolver.textContent = 'Resolver conflito agora';
      btnResolver.dataset.tipoConflito = 'escala';
      delete btnResolver.dataset.queueId;
      definirVisibilidade(btnResolver, true);
    }
    if (btnDescartar) {
      btnDescartar.textContent = 'Descartar alteração';
      btnDescartar.dataset.tipoConflito = 'escala';
      delete btnDescartar.dataset.queueId;
      definirVisibilidade(btnDescartar, true);
    }
    definirVisibilidade(banner, true);
    return;
  }

  if (errosPerfil.length > 0) {
    const erroPerfil = errosPerfil[0];
    const detalhe = erroPerfil?.ultimoErro ? ` (${erroPerfil.ultimoErro})` : '';
    if (titulo) titulo.textContent = 'Erro ao sincronizar perfil';
    texto.textContent = `A atualização do seu perfil foi recusada pelo servidor${detalhe}. Corrija os dados ou descarte a alteração local.`;
    if (btnResolver) {
      btnResolver.textContent = 'Editar perfil e reenviar';
      btnResolver.dataset.tipoConflito = 'perfil';
      btnResolver.dataset.queueId = String(erroPerfil.id ?? '');
      definirVisibilidade(btnResolver, true);
    }
    if (btnDescartar) {
      btnDescartar.textContent = 'Descartar alteração do perfil';
      btnDescartar.dataset.tipoConflito = 'perfil';
      btnDescartar.dataset.queueId = String(erroPerfil.id ?? '');
      definirVisibilidade(btnDescartar, true);
    }
    definirVisibilidade(banner, true);
    return;
  }

  if (errosDelete.length > 0) {
    const erroDelete = errosDelete[0];
    const detalhe = erroDelete?.ultimoErro ? ` (${erroDelete.ultimoErro})` : '';
    if (titulo) titulo.textContent = 'Erro ao excluir lançamento no servidor';
    texto.textContent = `${errosDelete.length} exclusão(ões) de escala recusada(s) pelo servidor${detalhe}. Você pode tentar excluir novamente ou restaurar o registro.`;
    if (btnResolver) {
      btnResolver.textContent = 'Tentar excluir novamente';
      btnResolver.dataset.tipoConflito = 'delete';
      btnResolver.dataset.queueId = String(erroDelete.id ?? '');
      definirVisibilidade(btnResolver, true);
    }
    if (btnDescartar) {
      btnDescartar.textContent = 'Descartar exclusão e restaurar';
      btnDescartar.dataset.tipoConflito = 'delete';
      btnDescartar.dataset.queueId = String(erroDelete.id ?? '');
      definirVisibilidade(btnDescartar, true);
    }
    definirVisibilidade(banner, true);
    return;
  }

  definirVisibilidade(banner, false);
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
  const userId = estado.usuarioAtual?.id;
  if (!ref || !userId || !navigator.onLine) return;

  const urlAssinada = await obterUrlAssinadaAvatar(ref);
  if (estado.usuarioAtual?.id !== userId) return;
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
    if (estado.usuarioAtual?.id !== userId) return;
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
    if (estado.usuarioAtual?.id !== userId) return;
    const temUpdatePendente = fila.some(
      (item) => item.tabela === 'perfis' && item.operacao === 'UPDATE'
    );
    if (temUpdatePendente) return;

    const perfilServidor = await buscarOuCriarPerfil(estado.usuarioAtual);
    if (estado.usuarioAtual?.id !== userId) return;
    if (perfilServidor) {
      estado.perfilAtual = perfilServidor;
      await salvarPerfilLocal(userId, perfilServidor);
      if (estado.usuarioAtual?.id !== userId) return;
      atualizarBannerOffline({ ativo: !navigator.onLine });
      renderizarPerfilUI({ perfil: estado.perfilAtual, usuario: estado.usuarioAtual });
      await atualizarAvatarAssinadoPerfil();
    }
  } catch (erro) {
    if (estado.usuarioAtual?.id !== userId) return;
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
        if (estado.usuarioAtual?.id !== userId) return;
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
        if (estado.usuarioAtual?.id !== userId) return;
      }

      const escalasServidor = await listarEscalasUsuario();
      if (estado.usuarioAtual?.id !== userId) return;

      const filaPendente = await obterTodasMutacoesFila();
      if (estado.usuarioAtual?.id !== userId) return;

      estado.errosNegocioFila = filaPendente.filter((item) => item.status === 'erro_negocio');

      const escalasReconciliadas = reconciliarEscalas({
        escalasServidor,
        escalasLocais,
        filaPendente
      });

      estado.registrosCache = escalasReconciliadas;
      await substituirEscalasUsuarioLocal(userId, escalasReconciliadas);
      if (estado.usuarioAtual?.id !== userId) return;

      atualizarBannerOffline({ ativo: !navigator.onLine });
      atualizarTelasDeEscala();
    } catch (erro) {
      if (estado.usuarioAtual?.id !== userId) return;
      console.warn('[Escalas] Revalidação remota falhou:', erro);
      atualizarBannerOffline({ ativo: true });
      atualizarTelasDeEscala();
    }
  } finally {
    carregandoEscalas = false;
    if (recarregarPendente) {
      recarregarPendente = false;
      if (estado.usuarioAtual) {
        await carregarEscalasApp({ renderLocalPrimeiro: false });
      }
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
    atualizarSeletorOrganizacaoEquipeUI([], null);
    alternarPainelEquipeUI(false);
    return;
  }

  const userId = estado.usuarioAtual.id;
  const vinculosAdmin = estado.vinculosGestao.filter((v) => v.papel === 'admin_org');
  if (vinculosAdmin.length === 0) {
    estado.equipeOrganizacaoCache = [];
    estado.organizacaoAdminSelecionadaId = null;
    atualizarSeletorOrganizacaoEquipeUI([], null);
    alternarPainelEquipeUI(false);
    return;
  }

  const vinculoSelecionado =
    vinculosAdmin.find((v) => v.organizacao_id === estado.organizacaoAdminSelecionadaId) ||
    vinculosAdmin[0];

  estado.organizacaoAdminSelecionadaId = vinculoSelecionado.organizacao_id;
  atualizarSeletorOrganizacaoEquipeUI(vinculosAdmin, estado.organizacaoAdminSelecionadaId);

  try {
    alternarPainelEquipeUI(true, vinculoSelecionado.organizacoes?.nome || 'Organização');
    const membros = await listarMembrosEquipe(vinculoSelecionado.organizacao_id);
    if (estado.usuarioAtual?.id !== userId) return;
    estado.equipeOrganizacaoCache = membros;
    atualizarTabelaEquipeComFiltro();
  } catch (erro) {
    if (estado.usuarioAtual?.id !== userId) return;
    console.warn('[Admin] Falha ao carregar equipe da organização:', erro);
  }
}

async function carregarFrotaApp() {
  if (!estado.usuarioAtual) {
    estado.vinculosGestao = [];
    estado.escalasFrotaCache = [];
    estado.organizacaoAdminSelecionadaId = null;
    atualizarSeletorOrganizacaoEquipeUI([], null);
    alternarPainelFrotaUI(false);
    alternarPainelEquipeUI(false);
    return;
  }

  const userId = estado.usuarioAtual.id;

  if (!navigator.onLine) {
    if (estado.vinculosGestao.length > 0) {
      alternarPainelFrotaUI(true);
      atualizarTabelaFrotaComFiltros(true);
    }
    return;
  }

  try {
    const vinculos = await obterVinculosGestaoUsuario(userId);
    if (estado.usuarioAtual?.id !== userId) return;
    estado.vinculosGestao = vinculos;

    if (vinculos.length === 0) {
      estado.escalasFrotaCache = [];
      estado.organizacaoAdminSelecionadaId = null;
      atualizarSeletorOrganizacaoEquipeUI([], null);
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
    const escalasFrota = await listarEscalasFrota();
    if (estado.usuarioAtual?.id !== userId) return;
    estado.escalasFrotaCache = escalasFrota;
    atualizarTabelaFrotaComFiltros(false);
    await carregarEquipeApp();
  } catch (erro) {
    if (estado.usuarioAtual?.id !== userId) return;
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
      const resetados = await recuperarItensProcessandoComLock();
      if (resetados > 0) {
        console.info(`[SyncEngine] ${resetados} item(ns) resetados para 'pendente' no boot.`);
      }
    } catch (errReset) {
      console.warn('[SyncEngine] Falha ao resetar status processando:', errReset);
    }

    await carregarPerfilApp();
    await carregarEscalasApp();
    await carregarFrotaApp();
    await sincronizarErrosNegocioFila();

    if (bootSessaoConcluido && navigator.onLine) {
      dispararSync();
    }
  } else {
    abortarCicloSincronizacao();
    estado.perfilAtual = null;
    estado.registrosCache = [];
    estado.errosNegocioFila = [];
    estado.vinculosGestao = [];
    estado.escalasFrotaCache = [];
    estado.equipeOrganizacaoCache = [];
    estado.organizacaoAdminSelecionadaId = null;
    atualizarSeletorOrganizacaoEquipeUI([], null);
    alternarPainelFrotaUI(false);
    alternarPainelEquipeUI(false);
    atualizarBannerConflitos();
    estado.avisoFolgaDispensadoData = null;
    estado.continuaTrabalhandoConfirmadoHoje = null;
    atualizarBannerOffline({ ativo: false });
    estado.modoAuth = 'login';
    alternarVisaoAutenticada(false, {
      animarSplash: !bootSessaoConcluido,
      modoAuth: 'login'
    });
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
  document.getElementById('btn-resolver-conflito-topo')?.addEventListener('click', async (event) => {
    const btn = /** @type {HTMLButtonElement | null} */ (event.currentTarget);
    const tipoConflito = btn?.dataset.tipoConflito || 'escala';
    const queueId = Number(btn?.dataset.queueId || 0);

    if (tipoConflito === 'perfil') {
      abrirFormularioSecaoUI('perfil');
      mostrarToast({
        titulo: 'Revise seu perfil',
        mensagem: 'Ajuste os dados inválidos no formulário de perfil e clique em "Salvar perfil" para reenviar.',
        tipo: 'info'
      });
      return;
    }

    if (tipoConflito === 'delete') {
      if (!Number.isFinite(queueId) || queueId <= 0) return;
      try {
        await recolocarItemFilaPendente(queueId);
        await sincronizarErrosNegocioFila();
        dispararSync();
      } catch (erro) {
        mostrarToast({
          titulo: 'Falha ao reenfileirar exclusão',
          mensagem: traduzirErroSupabase(erro, 'Não foi possível reenviar a exclusão.')
        });
      }
      return;
    }

    const primeiroConflito = estado.registrosCache.find((r) => Boolean(r.erroNegocio));
    if (primeiroConflito) {
      abrirModalEdicaoRegistroUI(primeiroConflito, {
        onAtualizarModal: sincronizarConsentimentoExtensaoModal
      });
    }
  });

  document.getElementById('btn-descartar-conflito-topo')?.addEventListener('click', async (event) => {
    if (!estado.usuarioAtual) return;
    const userId = estado.usuarioAtual.id;
    const btn = /** @type {HTMLButtonElement | null} */ (event.currentTarget);
    const tipoConflito = btn?.dataset.tipoConflito || 'escala';
    const queueId = Number(btn?.dataset.queueId || 0);

    try {
      if (tipoConflito === 'perfil') {
        if (Number.isFinite(queueId) && queueId > 0) {
          await removerDaFila(queueId);
        }
        await removerMutacoesPorAlvo('perfis', userId);
        await sincronizarErrosNegocioFila();
        await carregarPerfilApp();
        mostrarToast({
          titulo: 'Alteração de perfil descartada',
          mensagem: 'Os dados de perfil foram restaurados a partir do servidor.',
          tipo: 'info'
        });
        return;
      }

      if (tipoConflito === 'delete') {
        if (Number.isFinite(queueId) && queueId > 0) {
          await removerDaFila(queueId);
        }
        await sincronizarErrosNegocioFila();
        await carregarEscalasApp({ renderLocalPrimeiro: false });
        mostrarToast({
          titulo: 'Exclusão descartada',
          mensagem: 'O lançamento foi restaurado a partir do servidor.',
          tipo: 'info'
        });
        return;
      }

      const primeiroConflito = estado.registrosCache.find((r) => Boolean(r.erroNegocio));
      if (!primeiroConflito) return;

      const idAlvo = primeiroConflito.id;
      if (idAlvo === undefined || idAlvo === null) return;
      const isTemp = typeof idAlvo === 'string' && idAlvo.startsWith('temp_');
      await removerMutacoesPorAlvo('escalas', idAlvo);

      if (isTemp) {
        estado.registrosCache = estado.registrosCache.filter((r) => String(r.id) !== String(idAlvo));
        await removerEscalaLocal(idAlvo);
        await sincronizarErrosNegocioFila();
        atualizarTelasDeEscala();
      } else {
        const semErro = {
          ...primeiroConflito,
          sincronizado: true,
          erroNegocio: false,
          motivoErroNegocio: null
        };
        const idx = estado.registrosCache.findIndex((r) => String(r.id) === String(idAlvo));
        if (idx >= 0) estado.registrosCache[idx] = semErro;
        await salvarEscalasLocais(userId, [semErro], true);
        await sincronizarErrosNegocioFila();
        await carregarEscalasApp({ renderLocalPrimeiro: false });
      }

      mostrarToast({
        titulo: 'Alteração descartada',
        mensagem: 'O lançamento com conflito foi descartado.',
        tipo: 'info'
      });
    } catch (erro) {
      mostrarToast({
        titulo: 'Falha ao descartar conflito',
        mensagem: traduzirErroSupabase(erro, 'Não foi possível descartar a alteração com erro.')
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

  document.getElementById('btn-voltar-login')?.addEventListener('click', () => {
    estado.modoAuth = 'login';
    atualizarModoAuthUI('login');
  });

  document.getElementById('btn-alternar-modo-auth')?.addEventListener('click', () => {
    estado.modoAuth = estado.modoAuth === 'signup' ? 'login' : 'signup';
    atualizarModoAuthUI(estado.modoAuth);
  });

  document.querySelectorAll('#auth-view .auth-eye-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      alternarVisibilidadeSenhaUI(/** @type {HTMLElement} */ (btn));
    });
  });

  document.getElementById('filtro-equipe-organizacao')?.addEventListener('change', async (event) => {
    const select = /** @type {HTMLSelectElement | null} */ (event.currentTarget);
    if (!select) return;
    estado.organizacaoAdminSelecionadaId = select.value || null;
    await carregarEquipeApp();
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
    if (!membroId) return;

    const idEscapado = escaparSeletorCSS(membroId);
    const select = /** @type {HTMLSelectElement | null} */ (
      document.querySelector(`select.select-papel-membro[data-membro-id="${idEscapado}"]`)
    );
    if (!select) return;

    const novoPapel = /** @type {'tripulante' | 'comandante' | 'rh' | 'admin_org'} */ (select.value);
    const textoOriginal = btn.innerText;
    btn.disabled = true;
    btn.innerText = 'Salvando...';

    try {
      await atualizarPapelMembro(membroId, novoPapel);
      const membroLocal = estado.equipeOrganizacaoCache.find((m) => String(m.membro_id) === String(membroId));
      if (membroLocal) membroLocal.papel = novoPapel;

      const linha = document.querySelector(`#tbody-equipe tr[data-membro-id="${idEscapado}"]`);
      const badgeEl = linha?.querySelector('.badge-role');
      if (badgeEl) {
        const metaPapel = obterMetaPapelUI(novoPapel);
        badgeEl.className = `badge-role ${metaPapel.classe}`;
        badgeEl.textContent = metaPapel.rotulo;
      }

      btn.innerText = '✓ Salvo';
      btn.classList.add('btn-salvo-sucesso');

      mostrarToast({
        titulo: 'Permissão atualizada',
        mensagem: 'O nível de acesso do colaborador foi atualizado com sucesso.',
        tipo: 'info'
      });

      setTimeout(() => {
        if (btn.isConnected) {
          btn.classList.remove('btn-salvo-sucesso');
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

  document.getElementById('link-esqueci-senha')?.addEventListener('click', async (event) => {
    event.preventDefault();
    if (resetSenhaEmAndamento) return;

    const email = /** @type {HTMLInputElement | null} */ (document.getElementById('auth-email'))?.value.trim() || '';
    if (!email) {
      definirMensagemAuth('Digite seu e-mail no campo acima e clique novamente.', 'erro');
      return;
    }

    const link = /** @type {HTMLElement | null} */ (event.currentTarget);
    resetSenhaEmAndamento = true;
    if (link) {
      link.setAttribute('aria-disabled', 'true');
    }
    definirMensagemAuth('Enviando link...');

    try {
      await enviarResetSenha(email);
      definirMensagemAuth('Link de redefinição enviado para o seu e-mail.', 'sucesso');
    } catch (erro) {
      definirMensagemAuth('Erro ao enviar: ' + traduzirErroSupabase(erro), 'erro');
    } finally {
      resetSenhaEmAndamento = false;
      if (link) {
        link.removeAttribute('aria-disabled');
      }
    }
  });

  document.getElementById('auth-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (authEmAndamento) return;

    const nomeInput = /** @type {HTMLInputElement | null} */ (document.getElementById('auth-nome'));
    const emailInput = /** @type {HTMLInputElement | null} */ (document.getElementById('auth-email'));
    const passwordInput = /** @type {HTMLInputElement | null} */ (document.getElementById('auth-password'));
    const confirmInput = /** @type {HTMLInputElement | null} */ (document.getElementById('auth-password-confirm'));

    const nome = nomeInput?.value.trim() || '';
    const email = emailInput?.value.trim() || '';
    const password = passwordInput?.value || '';
    const confirmPassword = confirmInput?.value || '';

    if (estado.modoAuth === 'signup') {
      if (!nome) {
        definirMensagemAuth('Informe seu nome.', 'erro');
        nomeInput?.focus();
        return;
      }
      if (password !== confirmPassword) {
        definirMensagemAuth('As senhas não coincidem.', 'erro');
        confirmInput?.focus();
        return;
      }
    }

    authEmAndamento = true;
    definirLoadingAuthUI(true);
    definirMensagemAuth('');

    try {
      if (estado.modoAuth === 'login') {
        const data = await entrarComSenha(email, password);
        definirMensagemAuth('');
        if (data?.session) await aplicarSessao(data.session);
      } else {
        const data = await cadastrarComSenha(email, password, nome);
        if (data?.session) {
          definirMensagemAuth('');
          await aplicarSessao(data.session);
        } else {
          definirMensagemAuth('Conta criada. Verifique seu e-mail se a confirmação estiver ativa.', 'sucesso');
        }
      }
    } catch (erro) {
      const prefixo = estado.modoAuth === 'login' ? 'Erro ao entrar: ' : 'Erro ao cadastrar: ';
      definirMensagemAuth(prefixo + traduzirErroSupabase(erro), 'erro');
    } finally {
      authEmAndamento = false;
      definirLoadingAuthUI(false);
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

      // Cancela timerRetry, invalida geração de sessão em voo e aguarda lock antes de limpar IDB
      await executarComLockSyncExclusivo(
        async () => {
          await limparBancoLocal();
        },
        { abortarSyncAtual: true, timeoutMs: 3000 }
      );

      let signOutConcluido = false;
      await Promise.race([
        sairDaConta()
          .then(() => {
            signOutConcluido = true;
          })
          .catch(async () => {
            await sairDaContaLocal().catch(() => {});
            signOutConcluido = true;
          }),
        new Promise((resolve) => setTimeout(resolve, 2000))
      ]);
      if (!signOutConcluido) {
        await sairDaContaLocal().catch(() => {});
      }

      limparTodosCachesLocais(userId);
      limparTokensAuthSupabaseLocal();
      await aplicarSessao(null);
      mostrarToast({
        titulo: 'Sessão encerrada',
        mensagem: 'Sessão encerrada e dados locais limpos com segurança.',
        tipo: 'info'
      });
    } catch (erro) {
      console.error('[Logout] Erro durante o encerramento seguro de sessão:', erro);
      abortarCicloSincronizacao();
      await limparBancoLocal().catch(() => {});
      await sairDaContaLocal().catch(() => {});
      limparTodosCachesLocais(userId);
      limparTokensAuthSupabaseLocal();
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
    const btnConta = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-salvar-conta'));
    if (btnConta?.disabled) return;

    const inputNovoEmail = /** @type {HTMLInputElement} */ (document.getElementById('input-novo-email'));
    const inputNovaSenha = /** @type {HTMLInputElement} */ (document.getElementById('input-nova-senha'));
    const inputConfirmaSenha = /** @type {HTMLInputElement} */ (document.getElementById('input-confirma-senha'));
    const novoEmail = inputNovoEmail.value.trim();
    const novaSenha = inputNovaSenha.value;
    const confirmaSenha = inputConfirmaSenha.value;
    const msgEl = document.getElementById('conta-msg');

    if (!novoEmail && !novaSenha) {
      if (msgEl) msgEl.innerText = 'Preencha e-mail ou senha para alterar.';
      return;
    }
    if (novaSenha && novaSenha.length < 6) {
      if (msgEl) msgEl.innerText = 'A nova senha deve ter no mínimo 6 caracteres.';
      return;
    }
    if (novaSenha && novaSenha !== confirmaSenha) {
      if (msgEl) msgEl.innerText = 'As senhas não coincidem.';
      return;
    }

    const updates = {};
    if (novoEmail) updates.email = novoEmail;
    if (novaSenha) updates.password = novaSenha;

    const textoOriginal = btnConta ? btnConta.innerText : '';
    if (btnConta) {
      btnConta.disabled = true;
      btnConta.innerText = 'Salvando...';
    }
    if (msgEl) msgEl.innerText = 'Salvando...';

    try {
      await atualizarUsuarioAuth(updates);
      inputNovaSenha.value = '';
      inputConfirmaSenha.value = '';
      if (msgEl) msgEl.innerText = 'Dados da conta atualizados.';
    } catch (erro) {
      if (msgEl) msgEl.innerText = 'Erro: ' + traduzirErroSupabase(erro);
    } finally {
      if (btnConta) {
        btnConta.disabled = false;
        btnConta.innerText = textoOriginal || 'Salvar';
      }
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

    if (dias_totais > MAX_DIAS_REGISTRO) {
      mostrarToast({
        titulo: 'Período inválido',
        mensagem: `O período máximo por lançamento é de ${MAX_DIAS_REGISTRO} dias.`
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
        await sincronizarErrosNegocioFila();
      };

      await executarComLockSyncExclusivo(tarefa, { timeoutMs: 5000 });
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
    const {
      interrompidoPorRede,
      sincronizados = 0,
      pullExplicito = false
    } = /** @type {CustomEvent} */ (evento).detail || {};
    if (interrompidoPorRede) return;
    if (sincronizados <= 0 && !pullExplicito) return;

    await carregarPerfilApp();
    await carregarEscalasApp({ renderLocalPrimeiro: false });
    await carregarFrotaApp();
    await sincronizarErrosNegocioFila();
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
    const mensagemPadrao =
      item?.tabela === 'perfis'
        ? 'Não foi possível sincronizar a atualização do seu perfil. Revise os dados ou descarte a alteração.'
        : item?.operacao === 'DELETE'
          ? 'Não foi possível excluir este lançamento no servidor. Tente novamente ou restaure o registro.'
          : 'Já existe um registro de Porto, Embarque ou Folga nessas datas. Ajuste o período ou edite o lançamento existente.';

    const mensagem = traduzirErroSupabase(erro, mensagemPadrao);

    mostrarToast({
      titulo:
        item?.tabela === 'perfis'
          ? 'Erro ao sincronizar perfil'
          : item?.operacao === 'DELETE'
            ? 'Erro ao excluir no servidor'
            : 'Conflito na sincronização',
      mensagem
    });

    if (item?.tabela === 'escalas' && item?.operacao !== 'DELETE' && estado.usuarioAtual) {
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

    await sincronizarErrosNegocioFila();
  });

  window.addEventListener('sync:sucesso', async (evento) => {
    const {
      tabela,
      operacao,
      tempId,
      registroServidor,
      temMutacaoPosterior: flagMutacaoPosterior = false,
      temDeletePosterior: flagDeletePosterior = false
    } = /** @type {CustomEvent} */ (evento).detail || {};

    if (!estado.usuarioAtual) return;

    if (tabela === 'perfis') {
      if (registroServidor && !flagMutacaoPosterior) {
        const fila = await obterTodasMutacoesFila().catch(() => []);
        const temPerfilPosterior = fila.some(
          (m) =>
            m.tabela === 'perfis' &&
            String(m.payload?.userId ?? m.payload?.id ?? '') === String(estado.usuarioAtual?.id ?? '')
        );
        if (!temPerfilPosterior && estado.usuarioAtual) {
          estado.perfilAtual = registroServidor;
          renderizarPerfilUI({ perfil: estado.perfilAtual, usuario: estado.usuarioAtual });
          atualizarAvatarAssinadoPerfil();
        }
      }
      await sincronizarErrosNegocioFila();
      return;
    }

    if (tabela === 'escalas' && operacao === 'DELETE') {
      if (tempId !== undefined && tempId !== null) {
        estado.registrosCache = estado.registrosCache.filter(
          (r) => String(r.id) !== String(tempId)
        );
      }
      await sincronizarErrosNegocioFila();
      atualizarTelasDeEscala();
      return;
    }

    if (tabela === 'escalas' && registroServidor && estado.registrosCache) {
      const idBusca = String(tempId ?? registroServidor.id);
      const idRealStr = String(registroServidor.id);

      let temMutacaoPosterior = Boolean(flagMutacaoPosterior);
      let temDeletePosterior = Boolean(flagDeletePosterior);

      if (!temDeletePosterior) {
        const filaAtual = await obterTodasMutacoesFila().catch(() => []);
        for (const itemFila of filaAtual) {
          if (itemFila.tabela !== 'escalas' || !itemFila.payload) continue;
          const pId = itemFila.payload.id !== undefined ? String(itemFila.payload.id) : '';
          const pEditId = itemFila.payload.editId !== undefined ? String(itemFila.payload.editId) : '';
          if (pId === idBusca || pEditId === idBusca || pId === idRealStr || pEditId === idRealStr) {
            temMutacaoPosterior = true;
            if (itemFila.operacao === 'DELETE') {
              temDeletePosterior = true;
              break;
            }
          }
        }
      }

      const idx = estado.registrosCache.findIndex(
        (r) => String(r.id) === idBusca || String(r.id) === idRealStr
      );

      // Se o modal estiver aberto editando o registro temporário recém-confirmado, atualiza o edit-id
      const inputEditId = /** @type {HTMLInputElement | null} */ (document.getElementById('edit-id'));
      if (inputEditId && inputEditId.value === idBusca && idBusca !== idRealStr) {
        inputEditId.value = idRealStr;
      }

      if (temDeletePosterior) {
        estado.registrosCache = estado.registrosCache.filter(
          (r) => String(r.id) !== idBusca && String(r.id) !== idRealStr
        );
      } else if (temMutacaoPosterior) {
        // Há edição mais recente na sync_queue: não sobrescrever campos locais com snapshot anterior do servidor
        if (idx >= 0) {
          estado.registrosCache[idx] = {
            ...estado.registrosCache[idx],
            id: registroServidor.id,
            sincronizado: false
          };
        }
      } else {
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
      }

      estado.registrosCache.sort((a, b) =>
        (b.data_inicio || '').localeCompare(a.data_inicio || '')
      );

      await sincronizarErrosNegocioFila();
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

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const mqCalendarioEstreito = window.matchMedia('(max-width: 760px)');
    const aoMudarViewportCalendario = () => {
      if (estado.usuarioAtual) {
        atualizarTelasDeEscala();
      }
    };
    if (typeof mqCalendarioEstreito.addEventListener === 'function') {
      mqCalendarioEstreito.addEventListener('change', aoMudarViewportCalendario);
    } else if (typeof mqCalendarioEstreito.addListener === 'function') {
      mqCalendarioEstreito.addListener(aoMudarViewportCalendario);
    }
  }
}

/**
 * Trata eventos do Supabase Auth (incluindo PASSWORD_RECOVERY e TOKEN_REFRESHED).
 * @param {any} sessao
 * @param {string} [evento]
 */
async function tratarMudancaAuth(sessao, evento = '') {
  if (evento === 'PASSWORD_RECOVERY') {
    await aplicarSessao(sessao);
    if (sessao?.user) {
      abrirFormularioSecaoUI('conta', {
        mensagem: 'Defina sua nova senha abaixo para concluir a recuperação de acesso.',
        focarNovaSenha: true
      });
      mostrarToast({
        titulo: 'Redefinição de senha',
        mensagem: 'Digite e confirme sua nova senha no formulário da conta.',
        tipo: 'info'
      });

      if (
        typeof window !== 'undefined' &&
        window.history?.replaceState &&
        window.location?.hash &&
        (window.location.hash.includes('access_token') || window.location.hash.includes('type=recovery'))
      ) {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
      }
    }
    return;
  }

  if (evento === 'TOKEN_REFRESHED') {
    if (sessao?.user) {
      avisoSessaoExpiradaExibido = false;
      estado.usuarioAtual = sessao.user;
      if (sessao.user.id !== ultimoUserIdAplicado) {
        await aplicarSessao(sessao);
      } else if (bootSessaoConcluido && navigator.onLine) {
        dispararSync();
      }
    }
    return;
  }

  await aplicarSessao(sessao);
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

  try {
    obterClienteSupabase();
  } catch (erro) {
    alternarVisaoAutenticada(false, { animarSplash: false, modoAuth: 'login' });
    definirMensagemAuth(erro.message || 'Não foi possível carregar o cliente do Supabase.', 'erro');
    return;
  }

  escutarMudancaAuth(async (sessao, evento) => {
    await tratarMudancaAuth(sessao, evento);
  });

  try {
    const sessaoInicial = await obterSessaoAtual();
    await aplicarSessao(sessaoInicial);
  } catch (erro) {
    alternarVisaoAutenticada(false, { animarSplash: false, modoAuth: 'login' });
    definirMensagemAuth('Erro ao verificar sessão: ' + traduzirErroSupabase(erro), 'erro');
  }

  bootSessaoConcluido = true;
  inicializarSyncEngine({ dispararInicial: Boolean(estado.usuarioAtual) });
}

iniciarApp();