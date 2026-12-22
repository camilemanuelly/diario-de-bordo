// @ts-check
import {
  formatarContagemDias,
  formatarDataBR,
  normalizarCodigoPosto,
  normalizarRegraEscala,
  obterHojeISO,
  obterPostoInfo,
  calcularRadarFrota
} from './escalaEngine.js';

const LIMITE_PAGINACAO_TABELA = 50;

/** @type {HTMLElement | null} */
let elementoFocoAnteriorModal = null;
let focusTrapModalVinculado = false;

/**
 * Alterna visibilidade de elementos via classe CSS `.is-hidden` (compatível com CSP sem unsafe-inline).
 * @param {Element | null} el
 * @param {boolean} visivel
 */
export function definirVisibilidade(el, visivel) {
  if (!el) return;
  el.classList.toggle('is-hidden', !visivel);
}

/**
 * Aplica ou remove `inert` e `aria-hidden` nos irmãos de `#modal-registro` para isolar o fundo.
 * @param {boolean} ativo
 */
function definirFundoInertModal(ativo) {
  const modal = document.getElementById('modal-registro');
  const container = modal?.parentElement;
  if (!modal || !container) return;

  for (const filho of Array.from(container.children)) {
    if (filho === modal) continue;
    const el = /** @type {HTMLElement} */ (filho);
    if ('inert' in HTMLElement.prototype) {
      el.inert = ativo;
    } else if (ativo) {
      el.setAttribute('inert', '');
    } else {
      el.removeAttribute('inert');
    }

    if (ativo) {
      el.setAttribute('aria-hidden', 'true');
    } else {
      el.removeAttribute('aria-hidden');
    }
  }

  modal.setAttribute('aria-hidden', String(!ativo));
}

/**
 * Lista elementos focáveis visíveis dentro de um container de diálogo.
 * @param {HTMLElement} container
 * @returns {HTMLElement[]}
 */
function obterElementosFocaveis(container) {
  const seletores = [
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'a[href]',
    '[tabindex]:not([tabindex="-1"])'
  ].join(', ');

  return /** @type {HTMLElement[]} */ (Array.from(container.querySelectorAll(seletores))).filter(
    (el) => !el.closest('.is-hidden') && el.getClientRects().length > 0
  );
}

function vincularFocusTrapModal() {
  if (focusTrapModalVinculado || typeof document === 'undefined') return;
  focusTrapModalVinculado = true;

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const modal = document.getElementById('modal-registro');
    if (!modal || !modal.classList.contains('is-open')) return;

    const focaveis = obterElementosFocaveis(modal);
    if (focaveis.length === 0) {
      event.preventDefault();
      return;
    }

    const primeiro = focaveis[0];
    const ultimo = focaveis[focaveis.length - 1];
    const ativo = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (event.shiftKey) {
      if (!ativo || !modal.contains(ativo) || ativo === primeiro) {
        event.preventDefault();
        ultimo.focus();
      }
    } else if (!ativo || !modal.contains(ativo) || ativo === ultimo) {
      event.preventDefault();
      primeiro.focus();
    }
  });
}

function ativarModalComFoco() {
  const modal = document.getElementById('modal-registro');
  if (!modal) return;

  if (!modal.classList.contains('is-open')) {
    elementoFocoAnteriorModal =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }

  vincularFocusTrapModal();
  modal.classList.add('is-open');
  definirFundoInertModal(true);

  const chipAtivo = modal.querySelector('#tipo-chips .tipo-chip.active');
  const focaveis = obterElementosFocaveis(modal);
  const alvoInicial =
    chipAtivo instanceof HTMLElement && focaveis.includes(chipAtivo)
      ? chipAtivo
      : focaveis[0] || null;
  alvoInicial?.focus();
}

export function escaparHTML(valor) {
  const amp = String.fromCharCode(38, 97, 109, 112, 59);
  const lt = String.fromCharCode(38, 108, 116, 59);
  const gt = String.fromCharCode(38, 103, 116, 59);
  const quot = String.fromCharCode(38, 113, 117, 111, 116, 59);
  const apos = String.fromCharCode(38, 35, 51, 57, 59);
  return String(valor ?? '')
    .split('&').join(amp)
    .split('<').join(lt)
    .split('>').join(gt)
    .split('"').join(quot)
    .split("'").join(apos);
}

export function urlAvatarSegura(url) {
  if (!url || typeof url !== 'string') return null;
  if (url.startsWith('blob:')) return url;
  if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(url)) return url;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * @param {{ titulo?: string, mensagem?: string, tipo?: 'erro' | 'info', retryFn?: (() => Promise<any>) | null, duracaoMs?: number }} [params]
 */
export function mostrarToast({
  titulo = 'Aviso',
  mensagem = '',
  tipo = 'erro',
  retryFn = null,
  duracaoMs = tipo === 'info' ? 4500 : 0
} = {}) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toastEl = document.createElement('div');
  toastEl.className = tipo === 'info' ? 'toast-item toast-info' : 'toast-item';
  toastEl.setAttribute('role', 'status');

  const acoesHtml = typeof retryFn === 'function'
    ? `<div class="toast-actions"><button type="button" class="toast-retry">Tentar novamente</button></div>`
    : '';

  toastEl.innerHTML = `
    <div class="toast-header">
      <div class="toast-title">${escaparHTML(titulo)}</div>
      <button type="button" class="toast-close" aria-label="Fechar aviso">✕</button>
    </div>
    <div class="toast-message">${escaparHTML(mensagem)}</div>
    ${acoesHtml}
  `;

  /** @type {ReturnType<typeof setTimeout> | null} */
  let timerAutoFechar = null;
  const fecharToast = () => {
    if (timerAutoFechar) {
      clearTimeout(timerAutoFechar);
      timerAutoFechar = null;
    }
    toastEl.remove();
  };

  toastEl.querySelector('.toast-close')?.addEventListener('click', fecharToast);

  const retryBtn = /** @type {HTMLButtonElement | null} */ (toastEl.querySelector('.toast-retry'));
  if (retryBtn && typeof retryFn === 'function') {
    retryBtn.addEventListener('click', async () => {
      retryBtn.disabled = true;
      const textoOriginal = retryBtn.innerText;
      retryBtn.innerText = 'Tentando...';
      try {
        await retryFn();
        fecharToast();
      } catch {
        retryBtn.disabled = false;
        retryBtn.innerText = textoOriginal;
      }
    });
  }

  container.appendChild(toastEl);

  if (duracaoMs > 0 && typeof retryFn !== 'function') {
    timerAutoFechar = setTimeout(fecharToast, duracaoMs);
  }
}

/**
 * @param {{ ativo?: boolean, salvoEm?: string | null }} [params]
 */
export function atualizarBannerOffline({ ativo, salvoEm = null } = {}) {
  const banner = document.getElementById('offline-banner');
  const texto = document.getElementById('offline-banner-texto');
  if (!banner || !texto) return;

  if (!ativo) {
    definirVisibilidade(banner, false);
    return;
  }

  let detalheData = '';
  if (salvoEm) {
    try {
      const dt = new Date(salvoEm);
      detalheData = ` Última sincronização: ${dt.toLocaleDateString('pt-BR')} às ${dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.`;
    } catch {
      detalheData = '';
    }
  }

  texto.textContent = `Sem conexão com o servidor. Seus lançamentos serão salvos no aparelho e sincronizados automaticamente quando a internet voltar.${detalheData}`;
  definirVisibilidade(banner, true);
}

const AUTH_CURVA_LOGIN = 'M0,38 C110,4 220,56 340,22 C400,6 445,28 480,20 L480,64 L0,64 Z';
const AUTH_CURVA_CADASTRO = 'M0,22 C115,54 235,6 355,36 C410,50 450,24 480,32 L480,64 L0,64 Z';
const AUTH_CURVA_VERTICAL_LOGIN = 'M44,0 C6,220 56,420 22,640 C4,760 46,870 28,960 L72,960 L72,0 Z';
const AUTH_CURVA_VERTICAL_CADASTRO = 'M22,0 C56,230 8,450 44,670 C58,790 14,880 38,960 L72,960 L72,0 Z';

/** @type {ReturnType<typeof setTimeout>[]} */
let timersSplashAuth = [];
let splashAuthExecutado = false;
let splashAuthEmAndamento = false;

function limparTimersSplashAuth() {
  for (const id of timersSplashAuth) {
    clearTimeout(id);
  }
  timersSplashAuth = [];
}

function prefereMovimentoReduzidoAuth() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Executa a sequência animada Splash -> Login uma única vez no boot não autenticado.
 */
export function executarSplashAuthUI() {
  const authView = /** @type {HTMLElement | null} */ (document.getElementById('auth-view'));
  const curvePath = document.getElementById('auth-sheet-curve-path');
  const curveVerticalPath = document.getElementById('auth-sheet-curve-vertical-path');
  if (!authView) return;

  limparTimersSplashAuth();
  splashAuthExecutado = true;
  splashAuthEmAndamento = true;

  authView.classList.remove('splash-icon-in', 'splash-name-in');
  authView.dataset.state = 'splash';
  if (curvePath) curvePath.setAttribute('d', AUTH_CURVA_LOGIN);
  if (curveVerticalPath) curveVerticalPath.setAttribute('d', AUTH_CURVA_VERTICAL_LOGIN);

  if (prefereMovimentoReduzidoAuth()) {
    authView.classList.add('splash-icon-in', 'splash-name-in');
    timersSplashAuth.push(setTimeout(() => atualizarModoAuthUI('login'), 260));
    return;
  }

  timersSplashAuth.push(setTimeout(() => authView.classList.add('splash-icon-in'), 80));
  timersSplashAuth.push(setTimeout(() => authView.classList.add('splash-name-in'), 440));
  timersSplashAuth.push(setTimeout(() => atualizarModoAuthUI('login'), 1450));
}

/**
 * @param {boolean} logado
 * @param {{ animarSplash?: boolean, modoAuth?: 'login' | 'signup' }} [opcoes]
 */
export function alternarVisaoAutenticada(logado, { animarSplash = false, modoAuth = 'login' } = {}) {
  const authView = document.getElementById('auth-view');
  const appView = document.getElementById('app-view');

  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('is-auth-screen', !logado);
  }

  if (logado) {
    limparTimersSplashAuth();
    splashAuthEmAndamento = false;
    definirVisibilidade(authView, false);
    definirVisibilidade(appView, true);
    return;
  }

  fecharModalRegistroUI();
  definirVisibilidade(authView, true);
  definirVisibilidade(appView, false);

  if (animarSplash && !splashAuthExecutado) {
    executarSplashAuthUI();
  } else if (!splashAuthEmAndamento) {
    atualizarModoAuthUI(modoAuth);
  }
}

/**
 * @param {'login' | 'signup' | string} modoAuth
 */
export function atualizarModoAuthUI(modoAuth) {
  limparTimersSplashAuth();
  splashAuthEmAndamento = false;

  const isLogin = modoAuth !== 'signup';
  const authView = /** @type {HTMLElement | null} */ (document.getElementById('auth-view'));
  const curvePath = document.getElementById('auth-sheet-curve-path');
  const curveVerticalPath = document.getElementById('auth-sheet-curve-vertical-path');
  const btnVoltar = document.getElementById('btn-voltar-login');
  const signupHeading = authView?.querySelector('.auth-signup-heading');
  const wrapNome = document.getElementById('auth-wrap-nome');
  const wrapConfirm = document.getElementById('auth-wrap-password-confirm');
  const inputNome = /** @type {HTMLInputElement | null} */ (document.getElementById('auth-nome'));
  const inputSenha = /** @type {HTMLInputElement | null} */ (document.getElementById('auth-password'));
  const inputConfirm = /** @type {HTMLInputElement | null} */ (document.getElementById('auth-password-confirm'));
  const eyeConfirm = wrapConfirm?.querySelector('.auth-eye-btn');
  const wrapForgot = document.getElementById('auth-forgot-wrap');
  const linkForgot = document.getElementById('link-esqueci-senha');
  const footerPrompt = document.getElementById('auth-footer-prompt');
  const footerSwitch = document.getElementById('btn-alternar-modo-auth');

  if (authView) {
    authView.dataset.state = isLogin ? 'login' : 'signup';
    authView.classList.add('splash-icon-in', 'splash-name-in');
  }
  if (curvePath) {
    curvePath.setAttribute('d', isLogin ? AUTH_CURVA_LOGIN : AUTH_CURVA_CADASTRO);
  }
  if (curveVerticalPath) {
    curveVerticalPath.setAttribute('d', isLogin ? AUTH_CURVA_VERTICAL_LOGIN : AUTH_CURVA_VERTICAL_CADASTRO);
  }
  if (btnVoltar) {
    btnVoltar.setAttribute('tabindex', isLogin ? '-1' : '0');
    btnVoltar.setAttribute('aria-hidden', String(isLogin));
  }
  if (signupHeading) {
    signupHeading.setAttribute('aria-hidden', String(isLogin));
  }
  if (wrapNome) {
    wrapNome.setAttribute('aria-hidden', String(isLogin));
  }
  if (wrapConfirm) {
    wrapConfirm.setAttribute('aria-hidden', String(isLogin));
  }
  if (inputNome) {
    inputNome.disabled = isLogin;
    inputNome.required = !isLogin;
  }
  if (inputConfirm) {
    inputConfirm.disabled = isLogin;
    inputConfirm.required = !isLogin;
    if (isLogin) inputConfirm.value = '';
  }
  if (eyeConfirm) {
    eyeConfirm.setAttribute('tabindex', isLogin ? '-1' : '0');
  }
  if (inputSenha) {
    inputSenha.setAttribute('autocomplete', isLogin ? 'current-password' : 'new-password');
  }
  if (wrapForgot) {
    wrapForgot.setAttribute('aria-hidden', String(!isLogin));
  }
  if (linkForgot) {
    linkForgot.setAttribute('tabindex', isLogin ? '0' : '-1');
  }
  if (footerPrompt) {
    footerPrompt.textContent = isLogin ? 'Não tem conta?' : 'Já tem conta?';
  }
  if (footerSwitch) {
    footerSwitch.textContent = isLogin ? 'Criar conta' : 'Entrar';
  }

  definirMensagemAuth('');
}

/**
 * @param {boolean} carregando
 */
export function definirLoadingAuthUI(carregando) {
  const submitBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('auth-submit'));
  if (!submitBtn) return;
  submitBtn.disabled = Boolean(carregando);
  submitBtn.classList.toggle('is-loading', Boolean(carregando));
  submitBtn.setAttribute('aria-busy', String(Boolean(carregando)));
}

/**
 * @param {HTMLElement | null} botao
 */
export function alternarVisibilidadeSenhaUI(botao) {
  if (!botao) return;
  const alvoId = botao.dataset.toggleTarget;
  if (!alvoId) return;

  const input = /** @type {HTMLInputElement | null} */ (document.getElementById(alvoId));
  if (!input) return;

  const mostrar = input.type === 'password';
  input.type = mostrar ? 'text' : 'password';
  botao.classList.toggle('is-showing', mostrar);
  botao.setAttribute('aria-pressed', String(mostrar));

  const rotulo =
    alvoId === 'auth-password-confirm'
      ? mostrar
        ? 'Ocultar confirmação de senha'
        : 'Exibir confirmação de senha'
      : mostrar
        ? 'Ocultar senha'
        : 'Exibir senha';

  botao.setAttribute('aria-label', rotulo);
  botao.setAttribute('title', mostrar ? 'Ocultar senha' : 'Exibir senha');
}

/**
 * @param {string} texto
 * @param {'neutro' | 'sucesso' | 'erro'} [tipo]
 */
export function definirMensagemAuth(texto, tipo = 'neutro') {
  const msgEl = document.getElementById('auth-msg');
  if (!msgEl) return;
  msgEl.innerText = texto || '';
  msgEl.classList.toggle('is-ok', Boolean(texto) && tipo === 'sucesso');
  msgEl.classList.toggle('is-err', Boolean(texto) && tipo === 'erro');
}

/**
 * @param {{ perfil: Record<string, any> | null, usuario: Record<string, any> | null, avatarUrlResolvida?: string | null }} params
 */
export function renderizarPerfilUI({ perfil, usuario, avatarUrlResolvida = null }) {
  const { diasTrab, diasFolg } = normalizarRegraEscala(perfil);
  const nome = perfil?.nome_exibicao || 'Sem nome definido';
  const empresa = perfil?.empresa || '—';
  const embarcacao = (perfil?.embarcacao || '').trim();
  const admissao = perfil?.data_admissao ? formatarDataBR(perfil.data_admissao) : '—';
  const avatarUrl = urlAvatarSegura(avatarUrlResolvida || perfil?.avatar_url);
  const postoInfo = obterPostoInfo(perfil?.posto);

  const nomeEl = document.getElementById('perfil-nome-exibicao');
  const empresaEl = document.getElementById('perfil-empresa');
  const admissaoEl = document.getElementById('perfil-admissao');
  const escalaBadgeEl = document.getElementById('perfil-escala-badge');
  const emailAtualEl = document.getElementById('conta-email-atual');

  if (nomeEl) nomeEl.innerText = nome;
  if (empresaEl) empresaEl.innerText = `Empresa: ${empresa}`;
  if (admissaoEl) admissaoEl.innerText = `Admissão: ${admissao}`;
  if (escalaBadgeEl) escalaBadgeEl.innerText = `Escala ${diasTrab}x${diasFolg}`;
  if (emailAtualEl) emailAtualEl.innerText = usuario?.email || '—';

  const embBadge = document.getElementById('perfil-embarcacao-badge');
  if (embBadge) {
    if (embarcacao) {
      definirVisibilidade(embBadge, true);
      embBadge.innerText = `Bordo: ${embarcacao}`;
    } else {
      definirVisibilidade(embBadge, false);
    }
  }

  const badgeEl = document.getElementById('perfil-posto-badge');
  const detalheEl = document.getElementById('perfil-posto-detalhe');
  const avatarBox = document.getElementById('avatar-box');

  if (badgeEl && detalheEl && avatarBox) {
    if (postoInfo) {
      badgeEl.className = postoInfo.comando ? 'posto-badge posto-comando' : 'posto-badge';
      badgeEl.innerHTML = `<span>${escaparHTML(postoInfo.sigla)}</span> · ${escaparHTML(postoInfo.titulo)}`;

      definirVisibilidade(detalheEl, true);
      const notaTxt = postoInfo.nota ? ` · <em>${escaparHTML(postoInfo.nota)}</em>` : '';
      detalheEl.innerHTML = `${escaparHTML(postoInfo.secao)} (${escaparHTML(postoInfo.foco)})${notaTxt}`;
      avatarBox.className = postoInfo.comando ? 'avatar avatar-comando' : 'avatar';
    } else {
      badgeEl.className = 'posto-badge is-hidden';
      definirVisibilidade(detalheEl, false);
      avatarBox.className = 'avatar';
    }

    if (avatarUrl) {
      avatarBox.innerHTML = `<img src="${escaparHTML(avatarUrl)}" alt="Foto de perfil">`;
    } else {
      avatarBox.innerText = postoInfo
        ? postoInfo.sigla
        : (nome.split(' ').filter(Boolean).slice(0, 2).map((p) => (p.at(0) || '').toUpperCase()).join('') || 'DB');
    }
  }

  const inputNome = /** @type {HTMLInputElement | null} */ (document.getElementById('input-nome'));
  const selectPosto = /** @type {HTMLSelectElement | null} */ (document.getElementById('select-posto'));
  const inputEmb = /** @type {HTMLInputElement | null} */ (document.getElementById('input-embarcacao'));
  const inputEmp = /** @type {HTMLInputElement | null} */ (document.getElementById('input-empresa'));
  const inputAdm = /** @type {HTMLInputElement | null} */ (document.getElementById('input-admissao'));
  const inputTrab = /** @type {HTMLInputElement | null} */ (document.getElementById('input-dias-trabalho'));
  const inputFolg = /** @type {HTMLInputElement | null} */ (document.getElementById('input-dias-folga'));

  if (inputNome) inputNome.value = perfil?.nome_exibicao || '';
  if (selectPosto) selectPosto.value = normalizarCodigoPosto(perfil?.posto);
  if (inputEmb) inputEmb.value = perfil?.embarcacao || '';
  if (inputEmp) inputEmp.value = perfil?.empresa || '';
  if (inputAdm) inputAdm.value = perfil?.data_admissao || '';
  if (inputTrab) inputTrab.value = String(diasTrab);
  if (inputFolg) inputFolg.value = String(diasFolg);

  const obsInput = /** @type {HTMLInputElement | null} */ (document.getElementById('observacao'));
  const editIdInput = /** @type {HTMLInputElement | null} */ (document.getElementById('edit-id'));
  if (obsInput && !editIdInput?.value) {
    obsInput.placeholder = embarcacao ? `${embarcacao} · Barcarena, etc.` : 'Barcarena, comboio, etc.';
  }
}

function sincronizarAriaToggleSecoes() {
  const perfilForm = document.getElementById('perfil-form');
  const contaForm = document.getElementById('conta-form');
  const btnPerfil = document.getElementById('btn-toggle-perfil');
  const btnConta = document.getElementById('btn-toggle-conta');

  if (btnPerfil && perfilForm) {
    btnPerfil.setAttribute('aria-expanded', String(!perfilForm.classList.contains('is-hidden')));
  }
  if (btnConta && contaForm) {
    btnConta.setAttribute('aria-expanded', String(!contaForm.classList.contains('is-hidden')));
  }
}

export function alternarFormularioSecao(alvo) {
  const perfilForm = document.getElementById('perfil-form');
  const contaForm = document.getElementById('conta-form');
  if (!perfilForm || !contaForm) return;

  if (alvo === 'perfil') {
    const abrindo = perfilForm.classList.contains('is-hidden');
    definirVisibilidade(perfilForm, abrindo);
    if (abrindo) definirVisibilidade(contaForm, false);
  } else if (alvo === 'conta') {
    const abrindo = contaForm.classList.contains('is-hidden');
    definirVisibilidade(contaForm, abrindo);
    if (abrindo) definirVisibilidade(perfilForm, false);
  }

  sincronizarAriaToggleSecoes();
}

/**
 * Abre explicitamente o formulário de perfil ou de conta (sem alternar para fechado).
 * @param {'perfil' | 'conta'} alvo
 * @param {{ mensagem?: string, focarNovaSenha?: boolean }} [opcoes]
 */
export function abrirFormularioSecaoUI(alvo, { mensagem = '', focarNovaSenha = false } = {}) {
  const perfilForm = document.getElementById('perfil-form');
  const contaForm = document.getElementById('conta-form');
  if (!perfilForm || !contaForm) return;

  if (alvo === 'perfil') {
    definirVisibilidade(perfilForm, true);
    definirVisibilidade(contaForm, false);
    const inputNome = /** @type {HTMLInputElement | null} */ (document.getElementById('input-nome'));
    inputNome?.focus();
    perfilForm.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  } else if (alvo === 'conta') {
    definirVisibilidade(contaForm, true);
    definirVisibilidade(perfilForm, false);
    const msgEl = document.getElementById('conta-msg');
    if (msgEl && mensagem) {
      msgEl.innerText = mensagem;
    }
    if (focarNovaSenha) {
      const inputSenha = /** @type {HTMLInputElement | null} */ (document.getElementById('input-nova-senha'));
      inputSenha?.focus();
    }
    contaForm.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }

  sincronizarAriaToggleSecoes();
}

export function fecharFormulariosPerfilEConta() {
  definirVisibilidade(document.getElementById('perfil-form'), false);
  definirVisibilidade(document.getElementById('conta-form'), false);
  sincronizarAriaToggleSecoes();
}

export function renderizarMetricasUI(metricas) {
  const trabEl = document.getElementById('total-trabalhado');
  const geradasEl = document.getElementById('folgas-geradas');
  const gozadasEl = document.getElementById('folgas-gozadas');
  const saldoEl = document.getElementById('saldo-folga');

  if (trabEl) trabEl.innerText = `${metricas.diasTrabalhados}d`;
  if (geradasEl) geradasEl.innerText = `${metricas.folgasGeradas}d`;
  if (gozadasEl) gozadasEl.innerText = `${metricas.folgasGozadas}d`;
  if (saldoEl) {
    saldoEl.innerText = `${metricas.saldo}d`;
    saldoEl.classList.toggle('metric-value-negative', metricas.saldo < 0);
    saldoEl.classList.toggle('metric-value-positive', metricas.saldo >= 0);
  }
}

export function renderizarTabelaEscalasUI(registros, limite = LIMITE_PAGINACAO_TABELA) {
  const tbody =
    document.getElementById('lista-escalas') ||
    document.getElementById('corpo-tabela-escalas');
  const semRegistros = document.getElementById('sem-registros');
  if (!tbody) return;

  tbody.innerHTML = '';

  if (!Array.isArray(registros) || registros.length === 0) {
    definirVisibilidade(semRegistros, true);
    return;
  }

  definirVisibilidade(semRegistros, false);

  const fatia = registros.slice(0, limite);
  const fragmento = document.createDocumentFragment();

  for (const item of fatia) {
    const tr = document.createElement('tr');

    let badgeStatus = '';
    if (item.erroNegocio) {
      const tituloErro = escaparHTML(item.motivoErroNegocio || 'Conflito de datas com o servidor');
      badgeStatus = `<span class="tag badge-status-conflito" title="${tituloErro}">Conflito</span>`;
    } else if (item.sincronizado === false) {
      badgeStatus = `<span class="tag badge-status-pendente" title="Aguardando conexão para sincronizar">Pendente</span>`;
    }

    const textoBotaoEditar = item.erroNegocio ? 'Resolver conflito' : 'Editar';

    tr.innerHTML = `
      <td data-label="Tipo">
        <div class="tipo-cell-wrap">
          <span class="tag">${escaparHTML(item.tipo)}</span>
          ${badgeStatus}
        </div>
      </td>
      <td data-label="Início">${escaparHTML(formatarDataBR(item.data_inicio))}</td>
      <td data-label="Fim">${escaparHTML(formatarDataBR(item.data_fim))}</td>
      <td data-label="Dias"><strong>${Number(item.dias_totais) || 0}d</strong></td>
      <td data-label="Observação">${escaparHTML(item.observacao || '—')}</td>
      <td data-label="Ações">
        <div class="row-actions">
          <button type="button" class="btn-link" data-action="editar" data-id="${escaparHTML(item.id)}">${textoBotaoEditar}</button>
          <button type="button" class="btn-link danger" data-action="excluir" data-id="${escaparHTML(item.id)}">Excluir</button>
        </div>
      </td>
    `;
    fragmento.appendChild(tr);
  }

  if (registros.length > limite) {
    const trMais = document.createElement('tr');
    const restantes = registros.length - limite;
    trMais.innerHTML = `
      <td colspan="6" class="table-cell-center">
        <button type="button" class="btn-secondary btn-mostrar-mais-escalas">
          Mostrar mais (${restantes} restante${restantes === 1 ? '' : 's'})
        </button>
      </td>
    `;
    trMais.querySelector('.btn-mostrar-mais-escalas')?.addEventListener('click', () => {
      renderizarTabelaEscalasUI(registros, limite + LIMITE_PAGINACAO_TABELA);
    });
    fragmento.appendChild(trMais);
  }

  tbody.appendChild(fragmento);
}

export function renderizarBannerPrevisaoUI({ previsao, regraEscala, hojeTemRegistroReal = false }) {
  const bannerEl = document.getElementById('forecast-banner');
  if (!bannerEl) return;

  if (!previsao?.temHistorico || !previsao.inicioProximaFolga || !previsao.fimProximaFolga) {
    bannerEl.innerHTML = '<span>Clique em "+ Novo registro" ou em um dia do calendário para lançar um período e gerar sua previsão automática.</span>';
    return;
  }

  const badgeFolga = previsao.temFolgaHoje
    ? 'Em folga'
    : previsao.diasParaFolga !== null && previsao.diasParaFolga < 0
      ? 'Prevista vencida'
      : formatarContagemDias(previsao.diasParaFolga);

  const badgeRetorno = previsao.diasParaRetorno === null
    ? '—'
    : (previsao.diasParaRetorno < 0 ? 'Em andamento' : formatarContagemDias(previsao.diasParaRetorno));

  bannerEl.innerHTML = `
    <div class="forecast-grid">
      <div class="forecast-box">
        <div>
          <div><strong>Desembarque / Folga</strong></div>
          <div>${escaparHTML(formatarDataBR(previsao.inicioProximaFolga))} a ${escaparHTML(formatarDataBR(previsao.fimProximaFolga))} (${regraEscala.diasFolg}d)</div>
        </div>
        <span class="countdown-pill">${escaparHTML(badgeFolga)}</span>
      </div>
      <div class="forecast-box">
        <div>
          <div><strong>Retorno ao trabalho</strong></div>
          <div>${previsao.retornoAoTrabalho ? escaparHTML(formatarDataBR(previsao.retornoAoTrabalho)) : '—'} · Escala ${regraEscala.diasTrab}x${regraEscala.diasFolg}</div>
        </div>
        <span class="countdown-pill retorno">${escaparHTML(badgeRetorno)}</span>
      </div>
    </div>
    ${!hojeTemRegistroReal ? `
      <div class="forecast-acoes">
        <button type="button" id="btn-confirmar-trabalho-hoje" class="btn-secondary forecast-btn-trabalho">
          Continuo trabalhando hoje
        </button>
      </div>
    ` : ''}
  `;
}

export function renderizarAvisoFolgaPendenteUI(previsao) {
  const avisoEl = document.getElementById('aviso-folga-pendente');
  const textoEl = document.getElementById('aviso-folga-texto');
  if (!avisoEl || !textoEl) return;

  if (!previsao?.chegouOuPassouPrevisao) {
    definirVisibilidade(avisoEl, false);
    return;
  }

  textoEl.textContent = `A previsão de folga era ${formatarDataBR(previsao.inicioProximaFolga || '')}, mas ainda não há registro de Folga lançado. Se você já pegou folga, marque abaixo; senão, o ciclo segue atualizado.`;
  definirVisibilidade(avisoEl, true);
}

/**
 * Permite navegar pelos dias do calendário com setas direcionais (Home/End/Arrow*).
 * @param {KeyboardEvent} event
 * @param {HTMLElement} grid
 * @param {number} indiceDia
 */
function tratarTecladoDiaCalendario(event, grid, indiceDia) {
  const botoes = /** @type {HTMLButtonElement[]} */ (
    Array.from(grid.querySelectorAll('.cal-day-trigger'))
  );
  if (botoes.length === 0) return;

  let proximoIndice = -1;
  switch (event.key) {
    case 'ArrowRight':
      proximoIndice = Math.min(botoes.length - 1, indiceDia + 1);
      break;
    case 'ArrowLeft':
      proximoIndice = Math.max(0, indiceDia - 1);
      break;
    case 'ArrowDown':
      proximoIndice = Math.min(botoes.length - 1, indiceDia + 7);
      break;
    case 'ArrowUp':
      proximoIndice = Math.max(0, indiceDia - 7);
      break;
    case 'Home':
      proximoIndice = 0;
      break;
    case 'End':
      proximoIndice = botoes.length - 1;
      break;
    default:
      return;
  }

  if (proximoIndice >= 0 && proximoIndice !== indiceDia) {
    event.preventDefault();
    botoes[proximoIndice]?.focus();
  }
}

export function renderizarCalendarioUI({
  mesReferencia,
  mapaDias,
  continuaTrabalhandoHoje,
  onSelecionarDia,
  onMarcarFolgaDia
}) {
  const grid = document.getElementById('cal-grid');
  const titulo = document.getElementById('cal-titulo');
  if (!grid || !titulo) return;

  grid.innerHTML = '';

  const ano = mesReferencia.getFullYear();
  const mes = mesReferencia.getMonth();
  const tituloBruto = mesReferencia.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  titulo.innerText = tituloBruto.charAt(0).toUpperCase() + tituloBruto.slice(1);

  ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].forEach((d) => {
    const el = document.createElement('div');
    el.className = 'cal-dow';
    el.setAttribute('aria-hidden', 'true');
    el.innerText = d;
    grid.appendChild(el);
  });

  const primeiroDiaSemana = new Date(ano, mes, 1).getDay();
  const totalDiasMes = new Date(ano, mes + 1, 0).getDate();

  for (let i = 0; i < primeiroDiaSemana; i++) {
    const vazio = document.createElement('div');
    vazio.className = 'cal-day cal-day-empty';
    vazio.setAttribute('aria-hidden', 'true');
    grid.appendChild(vazio);
  }

  const hojeIsoRef = obterHojeISO();
  const hojeJaTrabalhou =
    continuaTrabalhandoHoje === hojeIsoRef ||
    Boolean(
      mapaDias[hojeIsoRef] &&
      ['Porto', 'Embarque', 'PrevTrabalho'].includes(mapaDias[hojeIsoRef].tipo) &&
      mapaDias[hojeIsoRef].real
    );

  const mapaClasse = {
    Porto: 'is-porto',
    Embarque: 'is-embarque',
    Folga: 'is-folga',
    Atestado: 'is-atestado',
    PrevTrabalho: 'is-prev-trabalho',
    PrevFolga: 'is-prev-folga'
  };

  const ehTelaEstreita = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 760px)').matches
    : window.innerWidth <= 760;

  for (let dia = 1; dia <= totalDiasMes; dia++) {
    const mStr = String(mes + 1).padStart(2, '0');
    const dStr = String(dia).padStart(2, '0');
    const iso = `${ano}-${mStr}-${dStr}`;
    const reg = mapaDias[iso];

    const celula = document.createElement('div');
    celula.className = 'cal-day';
    celula.dataset.iso = iso;
    if (iso === hojeIsoRef) celula.classList.add('is-hoje');

    let subtexto = '';
    let textoCompleto = '';
    if (reg) {
      if (reg.tipo === 'Atestado' || reg.temAtestado) {
        celula.classList.add('is-atestado');
      } else if (mapaClasse[reg.tipo]) {
        celula.classList.add(mapaClasse[reg.tipo]);
      }

      textoCompleto = reg.tipo === 'PrevTrabalho'
        ? 'Prev. Trabalho'
        : reg.tipo === 'PrevFolga'
          ? 'Prev. Folga'
          : (reg.observacao ? `${reg.tipo} · ${reg.observacao}` : reg.tipo);

      celula.title = textoCompleto;

      if (ehTelaEstreita) {
        subtexto = reg.tipo === 'PrevTrabalho'
          ? 'Prev. Trab.'
          : reg.tipo === 'PrevFolga'
            ? 'Prev. Folga'
            : reg.temAtestado && reg.tipo !== 'Atestado'
              ? `${reg.tipo} + Atest.`
              : reg.tipo;
      } else {
        subtexto = textoCompleto;
      }
    }

    const dataFormatada = formatarDataBR(iso);
    const resumoAria = textoCompleto || 'Sem lançamento';
    const triggerDia = document.createElement('button');
    triggerDia.type = 'button';
    triggerDia.className = 'cal-day-trigger';
    triggerDia.dataset.iso = iso;
    triggerDia.setAttribute(
      'aria-label',
      `${dataFormatada}${iso === hojeIsoRef ? ' (hoje)' : ''} — ${resumoAria}. Abrir registro`
    );
    if (iso === hojeIsoRef) {
      triggerDia.setAttribute('aria-current', 'date');
    }
    triggerDia.innerHTML = `<span class="cal-day-num">${dia}</span><span class="cal-day-label">${escaparHTML(subtexto)}</span>`;

    const indiceDia = dia - 1;
    triggerDia.addEventListener('click', () => {
      if (typeof onSelecionarDia === 'function') onSelecionarDia(iso);
    });
    triggerDia.addEventListener('keydown', (event) => {
      tratarTecladoDiaCalendario(event, grid, indiceDia);
    });
    celula.appendChild(triggerDia);

    const ehFolgaReal = Boolean(reg && reg.tipo === 'Folga' && reg.real === true);
    const dataMinimaFolga = hojeJaTrabalhou ? iso > hojeIsoRef : iso >= hojeIsoRef;

    if (dataMinimaFolga && !ehFolgaReal) {
      const btnFolgaDia = document.createElement('button');
      btnFolgaDia.type = 'button';
      btnFolgaDia.className = 'cal-btn-folga';
      btnFolgaDia.innerText = '+ Folga';
      btnFolgaDia.setAttribute('aria-label', `Marcar folga em ${dataFormatada}`);
      btnFolgaDia.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (typeof onMarcarFolgaDia === 'function') onMarcarFolgaDia(iso);
      });
      celula.appendChild(btnFolgaDia);
    }

    grid.appendChild(celula);
  }
}

export function selecionarTipoRegistroUI(tipo) {
  const inputTipo = /** @type {HTMLInputElement | null} */ (document.getElementById('tipo'));
  if (inputTipo) inputTipo.value = tipo;

  document.querySelectorAll('#tipo-chips .tipo-chip').forEach((btn) => {
    const ativo = /** @type {HTMLElement} */ (btn).dataset.tipo === tipo;
    btn.classList.toggle('active', ativo);
    btn.setAttribute('aria-pressed', String(ativo));
  });

  const avisoLgpd = document.getElementById('aviso-privacidade-atestado');
  definirVisibilidade(avisoLgpd, tipo === 'Atestado');
}

/**
 * Exibe ou oculta o checkbox de consentimento quando há lacuna entre o último trabalho e a Folga.
 * @param {{ visivel: boolean, descricao?: string }} params
 */
export function atualizarAvisoExtensaoTrabalhoUI({ visivel, descricao = '' }) {
  const bloco = document.getElementById('bloco-extensao-trabalho');
  const texto = document.getElementById('texto-extensao-trabalho');
  const check = /** @type {HTMLInputElement | null} */ (document.getElementById('check-estender-trabalho'));
  if (!bloco || !texto || !check) return;

  if (!visivel) {
    definirVisibilidade(bloco, false);
    check.checked = false;
    texto.textContent = '';
    return;
  }

  texto.textContent = descricao;
  definirVisibilidade(bloco, true);
}

/**
 * @param {{
 *   dataInicialISO?: string,
 *   tipoInicial?: string,
 *   embarcacaoPadrao?: string,
 *   onAtualizarModal?: (() => void) | null
 * }} [params]
 */
export function abrirModalNovoRegistroUI({
  dataInicialISO = obterHojeISO(),
  tipoInicial = 'Porto',
  embarcacaoPadrao = '',
  onAtualizarModal = null
} = {}) {
  resetarModalRegistroUI(embarcacaoPadrao);
  selecionarTipoRegistroUI(tipoInicial);
  const inputInicio = /** @type {HTMLInputElement | null} */ (document.getElementById('data_inicio'));
  const inputFim = /** @type {HTMLInputElement | null} */ (document.getElementById('data_fim'));
  if (inputInicio) inputInicio.value = dataInicialISO;
  if (inputFim) inputFim.value = dataInicialISO;

  if (typeof onAtualizarModal === 'function') onAtualizarModal();
  ativarModalComFoco();
}

/**
 * @param {Record<string, any> | null} item
 * @param {{ onAtualizarModal?: (() => void) | null }} [opcoes]
 */
export function abrirModalEdicaoRegistroUI(item, { onAtualizarModal = null } = {}) {
  if (!item) return;

  resetarModalRegistroUI('');
  const inputEditId = /** @type {HTMLInputElement | null} */ (document.getElementById('edit-id'));
  const inputInicio = /** @type {HTMLInputElement | null} */ (document.getElementById('data_inicio'));
  const inputFim = /** @type {HTMLInputElement | null} */ (document.getElementById('data_fim'));
  const inputObs = /** @type {HTMLInputElement | null} */ (document.getElementById('observacao'));
  const formTitulo = document.getElementById('form-titulo');
  const btnSalvar = document.getElementById('btn-salvar');

  if (inputEditId) inputEditId.value = String(item.id);
  selecionarTipoRegistroUI(item.tipo);
  if (inputInicio) inputInicio.value = item.data_inicio;
  if (inputFim) inputFim.value = item.data_fim;
  if (inputObs) inputObs.value = item.observacao || '';

  const avisoConflito = document.getElementById('aviso-conflito-modal');
  const avisoConflitoTexto = document.getElementById('aviso-conflito-modal-texto');
  if (item.erroNegocio && avisoConflito && avisoConflitoTexto) {
    avisoConflitoTexto.textContent =
      item.motivoErroNegocio ||
      'Este período colide com outro registro já salvo no servidor. Ajuste as datas abaixo e salve para reenviar.';
    definirVisibilidade(avisoConflito, true);
    if (formTitulo) formTitulo.innerText = 'Resolver conflito de escala';
    if (btnSalvar) btnSalvar.innerText = 'Salvar e reenviar';
  } else {
    if (formTitulo) formTitulo.innerText = 'Editar registro';
    if (btnSalvar) btnSalvar.innerText = 'Atualizar';
  }

  if (typeof onAtualizarModal === 'function') onAtualizarModal();
  ativarModalComFoco();
}

export function fecharModalRegistroUI(embarcacaoPadrao = '') {
  const modal = document.getElementById('modal-registro');
  const estavaAberto = Boolean(modal?.classList.contains('is-open'));
  modal?.classList.remove('is-open');
  definirFundoInertModal(false);
  resetarModalRegistroUI(embarcacaoPadrao);

  if (estavaAberto) {
    const destino =
      elementoFocoAnteriorModal && elementoFocoAnteriorModal.isConnected
        ? elementoFocoAnteriorModal
        : document.getElementById('btn-novo-registro');
    elementoFocoAnteriorModal = null;
    if (destino instanceof HTMLElement && !destino.closest('.is-hidden')) {
      destino.focus();
    }
  } else {
    elementoFocoAnteriorModal = null;
  }
}

export function resetarModalRegistroUI(embarcacaoPadrao = '') {
  const form = /** @type {HTMLFormElement | null} */ (document.getElementById('escala-form'));
  if (form) form.reset();

  const inputEditId = /** @type {HTMLInputElement | null} */ (document.getElementById('edit-id'));
  if (inputEditId) inputEditId.value = '';
  selecionarTipoRegistroUI('Porto');

  definirVisibilidade(document.getElementById('aviso-privacidade-atestado'), false);
  definirVisibilidade(document.getElementById('aviso-conflito-modal'), false);

  atualizarAvisoExtensaoTrabalhoUI({ visivel: false });
  const formTitulo = document.getElementById('form-titulo');
  const btnSalvar = document.getElementById('btn-salvar');
  if (formTitulo) formTitulo.innerText = 'Novo registro';
  if (btnSalvar) btnSalvar.innerText = 'Salvar registro';

  const obsInput = /** @type {HTMLInputElement | null} */ (document.getElementById('observacao'));
  if (obsInput) {
    obsInput.placeholder = embarcacaoPadrao ? `${embarcacaoPadrao} · Barcarena, etc.` : 'Barcarena, comboio, etc.';
  }
}

/**
 * Exibe ou oculta o painel de gestão da frota conforme o papel do usuário.
 * @param {boolean} ehGestor
 * @param {string} [resumoPapel]
 */
export function alternarPainelFrotaUI(ehGestor, resumoPapel = '') {
  const secao = document.getElementById('secao-frota');
  const subtitulo = document.getElementById('frota-subtitulo');
  if (!secao) return;

  definirVisibilidade(secao, Boolean(ehGestor));
  if (ehGestor && subtitulo && resumoPapel) {
    subtitulo.textContent = `${resumoPapel} · Motivos clínicos de atestados são ocultados pela LGPD (Art. 11).`;
  }
}

/**
 * Renderiza o Radar de Rendições e a tabela consolidada da frota com mascaramento LGPD e paginação.
 * @param {{
 *   registros?: Record<string, any>[],
 *   filtroEmbarcacao?: string,
 *   filtroTipo?: string,
 *   offline?: boolean,
 *   limite?: number
 * }} [params]
 */
export function renderizarTabelaFrotaUI({
  registros = [],
  filtroEmbarcacao = '',
  filtroTipo = '',
  offline = false,
  limite = LIMITE_PAGINACAO_TABELA
} = {}) {
  const tbody = document.getElementById('lista-escalas-frota');
  const radarEl = document.getElementById('radar-rendicoes-frota');
  const avisoOffline = document.getElementById('frota-aviso-offline');
  const selectEmb = /** @type {HTMLSelectElement | null} */ (document.getElementById('filtro-frota-embarcacao'));
  if (!tbody) return;

  definirVisibilidade(avisoOffline, Boolean(offline));

  if (selectEmb) {
    const embarcs = [...new Set(registros.map((r) => (r.embarcacao || '').trim()).filter(Boolean))].sort();
    const valorAtual = selectEmb.value;
    selectEmb.innerHTML = `<option value="">Todas as embarcações</option>` +
      embarcs.map((emb) => `<option value="${escaparHTML(emb)}">${escaparHTML(emb)}</option>`).join('');
    if (embarcs.includes(valorAtual)) {
      selectEmb.value = valorAtual;
    }
  }

  const filtrados = registros.filter((item) => {
    if (filtroEmbarcacao && (item.embarcacao || '').trim() !== filtroEmbarcacao) return false;
    if (filtroTipo && item.tipo !== filtroTipo) return false;
    return true;
  });

  if (radarEl) {
    radarEl.className = 'radar-grid';
    const hojeIso = obterHojeISO();
    const radar = calcularRadarFrota(filtrados, hojeIso);

    const renderListaRendicao = (lista) => {
      if (lista.length === 0) {
        return `<p class="radar-empty-text">Nenhuma rendição prevista neste horizonte.</p>`;
      }
      return `<ul class="radar-lista">
        ${lista.map((r) => {
          const prazo = r.diasRestantes === 0 ? 'vence hoje' : formatarContagemDias(r.diasRestantes);
          const postoTag = r.posto ? ` (${escaparHTML(r.posto)})` : '';
          return `<li>
            <div>
              <strong>${escaparHTML(r.nome)}</strong>${postoTag} · <span>${escaparHTML(r.embarcacao)}</span><br>
              <span class="radar-item-meta">Fecha ${Number(r.diasTotais) || 0}d em ${escaparHTML(formatarDataBR(r.dataFim))}</span>
            </div>
            <span class="radar-item-prazo">${escaparHTML(prazo)}</span>
          </li>`;
        }).join('')}
      </ul>`;
    };

    const renderListaTerra = (lista) => {
      if (lista.length === 0) {
        return `<p class="radar-empty-text">Nenhum tripulante concluindo folga nos próximos dias.</p>`;
      }
      return `<ul class="radar-lista">
        ${lista.map((t) => {
          const statusFolga = t.diasRestantes < 0
            ? `concluída em ${formatarDataBR(t.dataFim)}`
            : t.diasRestantes === 0
              ? 'conclui hoje'
              : `até ${formatarDataBR(t.dataFim)}`;
          const postoTag = t.posto ? ` (${escaparHTML(t.posto)})` : '';
          return `<li>
            <div>
              <strong>${escaparHTML(t.nome)}</strong>${postoTag}<br>
              <span class="radar-item-apto">Apto para rendição</span>
            </div>
            <span class="radar-item-prazo">${escaparHTML(statusFolga)}</span>
          </li>`;
        }).join('')}
      </ul>`;
    };

    radarEl.innerHTML = `
      <div class="radar-card radar-card-urgente">
        <div class="radar-card-header">
          <strong class="radar-card-titulo">Rendições Urgentes (7 dias)</strong>
          <span class="radar-contador">${radar.rendicoes7d.length}</span>
        </div>
        ${renderListaRendicao(radar.rendicoes7d)}
      </div>

      <div class="radar-card radar-card-planejamento">
        <div class="radar-card-header">
          <strong class="radar-card-titulo">Planejamento (8 a 15 dias)</strong>
          <span class="radar-contador">${radar.rendicoes15d.length}</span>
        </div>
        ${renderListaRendicao(radar.rendicoes15d)}
      </div>

      <div class="radar-card radar-card-terra">
        <div class="radar-card-header">
          <strong class="radar-card-titulo">Disponíveis em Terra</strong>
          <span class="radar-contador">${radar.disponiveisTerra.length}</span>
        </div>
        ${renderListaTerra(radar.disponiveisTerra)}
      </div>
    `;

    const btnResumo = document.getElementById('btn-copiar-resumo-frota');
    if (btnResumo) {
      btnResumo.onclick = async () => {
        const embarcsAfetadas = [...new Set(radar.rendicoes7d.map((r) => r.embarcacao))];
        const listaEmbarcsTxt = embarcsAfetadas.length > 0 ? ` (${embarcsAfetadas.join(', ')})` : '';
        const linhas = [
          `*Resumo da Frota — Diário de Bordo* (${formatarDataBR(hojeIso)})`,
          `Desembarques previstos (7 dias): ${radar.rendicoes7d.length} tripulante(s)${listaEmbarcsTxt}`,
          `Rendições no radar (8 a 15 dias): ${radar.rendicoes15d.length} tripulante(s)`,
          `Disponíveis em terra para render: ${radar.disponiveisTerra.length} tripulante(s)`,
          `Atestados ativos (sigilo LGPD): ${radar.totalAtestadosAtivos} tripulante(s)`
        ];

        if (radar.rendicoes7d.length > 0) {
          linhas.push('', '*Próximas rendições (7d):*');
          for (const r of radar.rendicoes7d) {
            linhas.push(`• ${r.nome}${r.posto ? ` (${r.posto})` : ''} — ${r.embarcacao} até ${formatarDataBR(r.dataFim)}`);
          }
        }

        try {
          await navigator.clipboard.writeText(linhas.join('\n'));
          mostrarToast({
            titulo: 'Resumo semanal copiado',
            mensagem: 'Relatório da frota pronto para colar no WhatsApp da supervisão.',
            tipo: 'info'
          });
        } catch {
          mostrarToast({
            titulo: 'Não foi possível copiar',
            mensagem: 'Seu navegador bloqueou o acesso à área de transferência.'
          });
        }
      };
    }
  }

  tbody.innerHTML = '';

  if (filtrados.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="table-cell-muted">Nenhum registro encontrado para os filtros selecionados.</td></tr>`;
    return;
  }

  const fatia = filtrados.slice(0, limite);
  const fragmento = document.createDocumentFragment();

  for (const item of fatia) {
    const tr = document.createElement('tr');
    const nome = escaparHTML(item.nome_exibicao || 'Tripulante');
    const posto = item.posto ? ` <span class="tag tag-compact">${escaparHTML(normalizarCodigoPosto(item.posto))}</span>` : '';
    const embarcacao = escaparHTML(item.embarcacao || '—');
    const obsHtml = item.tipo === 'Atestado'
      ? `<span class="badge-lgpd">Sigilo médico (LGPD)</span>`
      : escaparHTML(item.observacao || '—');

    tr.innerHTML = `
      <td data-label="Tripulante">${nome}${posto}</td>
      <td data-label="Embarcação">${embarcacao}</td>
      <td data-label="Tipo"><span class="tag">${escaparHTML(item.tipo)}</span></td>
      <td data-label="Início">${escaparHTML(formatarDataBR(item.data_inicio))}</td>
      <td data-label="Fim">${escaparHTML(formatarDataBR(item.data_fim))}</td>
      <td data-label="Dias"><strong>${Number(item.dias_totais) || 0}d</strong></td>
      <td data-label="Observação">${obsHtml}</td>
    `;
    fragmento.appendChild(tr);
  }

  if (filtrados.length > limite) {
    const trMais = document.createElement('tr');
    const restantes = filtrados.length - limite;
    trMais.innerHTML = `
      <td colspan="7" class="table-cell-center">
        <button type="button" class="btn-secondary btn-mostrar-mais-frota">
          Mostrar mais (${restantes} restante${restantes === 1 ? '' : 's'})
        </button>
      </td>
    `;
    trMais.querySelector('.btn-mostrar-mais-frota')?.addEventListener('click', () => {
      renderizarTabelaFrotaUI({
        registros,
        filtroEmbarcacao,
        filtroTipo,
        offline,
        limite: limite + LIMITE_PAGINACAO_TABELA
      });
    });
    fragmento.appendChild(trMais);
  }

  tbody.appendChild(fragmento);
}

/**
 * Retorna rótulo e classe CSS da badge de papel organizacional.
 * @param {string} papel
 * @returns {{ rotulo: string, classe: string }}
 */
export function obterMetaPapelUI(papel) {
  switch (papel) {
    case 'admin_org':
      return { rotulo: 'Admin Org', classe: 'badge-role-admin' };
    case 'rh':
      return { rotulo: 'RH / Gestor', classe: 'badge-role-rh' };
    case 'comandante':
      return { rotulo: 'Comandante', classe: 'badge-role-comandante' };
    default:
      return { rotulo: 'Tripulante', classe: 'badge-role-tripulante' };
  }
}

/**
 * Popula e exibe o seletor de organização do painel administrativo quando o usuário
 * possui mais de um vínculo `admin_org`.
 * @param {Array<{ organizacao_id: string, organizacoes?: { nome?: string } }>} vinculosAdmin
 * @param {string | null} organizacaoSelecionadaId
 */
export function atualizarSeletorOrganizacaoEquipeUI(vinculosAdmin, organizacaoSelecionadaId) {
  const select = /** @type {HTMLSelectElement | null} */ (
    document.getElementById('filtro-equipe-organizacao')
  );
  if (!select) return;

  if (!Array.isArray(vinculosAdmin) || vinculosAdmin.length <= 1) {
    select.classList.add('is-hidden');
    select.innerHTML = '';
    return;
  }

  select.innerHTML = vinculosAdmin
    .map((v) => {
      const id = escaparHTML(v.organizacao_id);
      const nome = escaparHTML(v.organizacoes?.nome || 'Organização');
      return `<option value="${id}">${nome}</option>`;
    })
    .join('');

  if (organizacaoSelecionadaId) {
    select.value = organizacaoSelecionadaId;
  }
  select.classList.remove('is-hidden');
}

/**
 * Exibe ou oculta o painel administrativo de equipe conforme o papel admin_org.
 * @param {boolean} ehAdmin
 * @param {string} [nomeOrganizacao]
 */
export function alternarPainelEquipeUI(ehAdmin, nomeOrganizacao = '') {
  const secao = document.getElementById('secao-equipe');
  const subtitulo = document.getElementById('equipe-subtitulo');
  if (!secao) return;

  definirVisibilidade(secao, Boolean(ehAdmin));
  if (ehAdmin && subtitulo && nomeOrganizacao) {
    subtitulo.textContent = `${nomeOrganizacao} · Gerencie os níveis de acesso da tripulação`;
  }
}

/**
 * Renderiza a tabela de gestão de papéis da equipe com filtro instantâneo.
 * @param {import('./supabaseClient.js').MembroEquipe[]} membros
 * @param {string} currentUserId
 * @param {string} [termoBusca]
 */
export function renderizarTabelaEquipeUI(membros, currentUserId, termoBusca = '') {
  const tbody = document.getElementById('tbody-equipe');
  if (!tbody) return;

  const buscaNormalizada = termoBusca.trim().toLowerCase();
  const filtrados = (membros || []).filter((m) => {
    if (!buscaNormalizada) return true;
    const alvo = [
      m.nome_exibicao || '',
      normalizarCodigoPosto(m.posto || ''),
      m.embarcacao || ''
    ].join(' ').toLowerCase();
    return alvo.includes(buscaNormalizada);
  });

  if (filtrados.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="table-cell-muted">Nenhum colaborador encontrado para o filtro informado.</td></tr>`;
    return;
  }

  const obterIniciais = (nomeBruto) => {
    const partes = (nomeBruto || '').trim().split(/\s+/).filter(Boolean);
    if (partes.length === 0) return 'TR';
    if (partes.length === 1) return (partes.at(0)?.slice(0, 2) || 'TR').toUpperCase();
    return `${partes.at(0)?.at(0) || ''}${partes.at(-1)?.at(0) || ''}`.toUpperCase();
  };

  tbody.innerHTML = filtrados.map((m) => {
    const ehProprioUsuario = m.user_id === currentUserId;
    const nomeBruto = m.nome_exibicao || 'Tripulante sem nome';
    const nome = escaparHTML(nomeBruto);
    const iniciais = escaparHTML(obterIniciais(nomeBruto));
    const posto = m.posto
      ? `<span class="tag tag-compact">${escaparHTML(normalizarCodigoPosto(m.posto))}</span>`
      : '';
    const embarcacao = escaparHTML(m.embarcacao || '—');
    const metaPapel = obterMetaPapelUI(m.papel);
    const badgePapel = `<span class="badge-role ${metaPapel.classe}">${escaparHTML(metaPapel.rotulo)}</span>`;
    const badgeVoce = ehProprioUsuario
      ? `<span class="badge-sessao-atual">Você (Sessão atual)</span>`
      : '';
    const avisoProtecao = ehProprioUsuario
      ? `<span class="nota-protecao-admin">Seu papel de administrador é protegido contra auto-rebaixamento</span>`
      : '';

    const acaoHtml = ehProprioUsuario
      ? `<button
          type="button"
          class="btn-salvar-papel btn-acao-protegida"
          data-membro-id="${escaparHTML(m.membro_id)}"
          disabled
          title="Por segurança, você não pode alterar seu próprio acesso"
        >Protegido</button>`
      : `<button
          type="button"
          class="btn-primary btn-salvar-papel btn-salvar-papel-ativo"
          data-membro-id="${escaparHTML(m.membro_id)}"
        >Salvar</button>`;

    const ariaLabelSelect = ehProprioUsuario
      ? 'Papel protegido na sessão atual'
      : `Papel de acesso de ${nome}`;

    return `
      <tr class="${ehProprioUsuario ? 'admin-row-current-user' : ''}" data-membro-id="${escaparHTML(m.membro_id)}">
        <td data-label="Colaborador">
          <div class="membro-identidade">
            <span class="membro-avatar-iniciais" aria-hidden="true">${iniciais}</span>
            <div class="membro-info">
              <div class="membro-nome-linha">
                <span>${nome}</span>
                ${posto}
                ${badgeVoce}
              </div>
              <div>${badgePapel}</div>
            </div>
          </div>
        </td>
        <td data-label="Embarcação">${embarcacao}</td>
        <td data-label="Papel de Acesso">
          <div class="controle-papel-grupo">
            <select
              class="select-papel-membro btn-secondary ${ehProprioUsuario ? 'select-locked' : ''}"
              data-membro-id="${escaparHTML(m.membro_id)}"
              aria-label="${ariaLabelSelect}"
              ${ehProprioUsuario ? 'disabled' : ''}
            >
              <option value="tripulante" ${m.papel === 'tripulante' ? 'selected' : ''}>Tripulante (Escala pessoal)</option>
              <option value="comandante" ${m.papel === 'comandante' ? 'selected' : ''}>Comandante (Visão da Frota)</option>
              <option value="rh" ${m.papel === 'rh' ? 'selected' : ''}>RH / Gestor (Visão da Frota)</option>
              <option value="admin_org" ${m.papel === 'admin_org' ? 'selected' : ''}>Admin da Organização</option>
            </select>
            ${avisoProtecao}
          </div>
        </td>
        <td data-label="Ação">${acaoHtml}</td>
      </tr>
    `;
  }).join('');
}