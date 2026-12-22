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

export function mostrarToast({ titulo = 'Aviso', mensagem = '', tipo = 'erro', retryFn = null } = {}) {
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

  toastEl.querySelector('.toast-close')?.addEventListener('click', () => {
    toastEl.remove();
  });

  const retryBtn = /** @type {HTMLButtonElement | null} */ (toastEl.querySelector('.toast-retry'));
  if (retryBtn && typeof retryFn === 'function') {
    retryBtn.addEventListener('click', async () => {
      retryBtn.disabled = true;
      const textoOriginal = retryBtn.innerText;
      retryBtn.innerText = 'Tentando...';
      try {
        await retryFn();
        toastEl.remove();
      } catch {
        retryBtn.disabled = false;
        retryBtn.innerText = textoOriginal;
      }
    });
  }

  container.appendChild(toastEl);
}

/**
 * @param {{ ativo?: boolean, salvoEm?: string | null }} [params]
 */
export function atualizarBannerOffline({ ativo, salvoEm = null } = {}) {
  const banner = document.getElementById('offline-banner');
  const texto = document.getElementById('offline-banner-texto');
  if (!banner || !texto) return;

  if (!ativo) {
    banner.style.display = 'none';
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

  texto.textContent = `Sem conexão com o servidor. Exibindo dados salvos localmente em modo de leitura.${detalheData}`;
  banner.style.display = 'flex';
}

export function alternarVisaoAutenticada(logado) {
  const authView = document.getElementById('auth-view');
  const appView = document.getElementById('app-view');
  if (authView) authView.style.display = logado ? 'none' : 'block';
  if (appView) appView.style.display = logado ? 'block' : 'none';
}

export function atualizarModoAuthUI(modoAuth) {
  const isLogin = modoAuth === 'login';
  const tabLogin = document.getElementById('tab-login');
  const tabSignup = document.getElementById('tab-signup');
  const submitBtn = document.getElementById('auth-submit');
  const msgEl = document.getElementById('auth-msg');
  if (tabLogin) tabLogin.className = isLogin ? 'btn-active-tab' : 'btn-secondary';
  if (tabSignup) tabSignup.className = !isLogin ? 'btn-active-tab' : 'btn-secondary';
  if (submitBtn) submitBtn.innerText = isLogin ? 'Entrar' : 'Criar conta';
  if (msgEl) msgEl.innerText = '';
}

export function definirMensagemAuth(texto) {
  const msgEl = document.getElementById('auth-msg');
  if (msgEl) msgEl.innerText = texto || '';
}

export function renderizarPerfilUI({ perfil, usuario, avatarUrlResolvida = null }) {
  const { diasTrab, diasFolg } = normalizarRegraEscala(perfil);
  const nome = perfil?.nome_exibicao || 'Sem nome definido';
  const empresa = perfil?.empresa || '—';
  const embarcacao = (perfil?.embarcacao || '').trim();
  const admissao = perfil?.data_admissao ? formatarDataBR(perfil.data_admissao) : '—';
  const avatarUrl = urlAvatarSegura(avatarUrlResolvida || perfil?.avatar_url);
  const postoInfo = obterPostoInfo(perfil?.posto);

  document.getElementById('perfil-nome-exibicao').innerText = nome;
  document.getElementById('perfil-empresa').innerText = `Empresa: ${empresa}`;
  document.getElementById('perfil-admissao').innerText = `Admissão: ${admissao}`;
  document.getElementById('perfil-escala-badge').innerText = `Escala ${diasTrab}x${diasFolg}`;
  document.getElementById('conta-email-atual').innerText = usuario?.email || '—';

  const embBadge = document.getElementById('perfil-embarcacao-badge');
  if (embarcacao) {
    embBadge.style.display = 'inline-flex';
    embBadge.innerText = `Bordo: ${embarcacao}`;
  } else {
    embBadge.style.display = 'none';
  }

  const badgeEl = document.getElementById('perfil-posto-badge');
  const detalheEl = document.getElementById('perfil-posto-detalhe');
  const avatarBox = document.getElementById('avatar-box');

  if (postoInfo) {
    badgeEl.style.display = 'inline-flex';
    badgeEl.className = postoInfo.comando ? 'posto-badge posto-comando' : 'posto-badge';
    badgeEl.innerHTML = `<span>${escaparHTML(postoInfo.sigla)}</span> · ${escaparHTML(postoInfo.titulo)}`;

    detalheEl.style.display = 'block';
    const notaTxt = postoInfo.nota ? ` · <em>${escaparHTML(postoInfo.nota)}</em>` : '';
    detalheEl.innerHTML = `${escaparHTML(postoInfo.secao)} (${escaparHTML(postoInfo.foco)})${notaTxt}`;
    avatarBox.className = postoInfo.comando ? 'avatar avatar-comando' : 'avatar';
  } else {
    badgeEl.style.display = 'none';
    detalheEl.style.display = 'none';
    avatarBox.className = 'avatar';
  }

  if (avatarUrl) {
    avatarBox.innerHTML = `<img src="${escaparHTML(avatarUrl)}" alt="Foto de perfil">`;
  } else {
    avatarBox.innerText = postoInfo
      ? postoInfo.sigla
      : (nome.split(' ').filter(Boolean).slice(0, 2).map((p) => (p.at(0) || '').toUpperCase()).join('') || 'DB');
  }

  /** @type {HTMLInputElement} */ (document.getElementById('input-nome')).value = perfil?.nome_exibicao || '';
  /** @type {HTMLSelectElement} */ (document.getElementById('select-posto')).value = normalizarCodigoPosto(perfil?.posto);
  /** @type {HTMLInputElement} */ (document.getElementById('input-embarcacao')).value = perfil?.embarcacao || '';
  /** @type {HTMLInputElement} */ (document.getElementById('input-empresa')).value = perfil?.empresa || '';
  /** @type {HTMLInputElement} */ (document.getElementById('input-admissao')).value = perfil?.data_admissao || '';
  /** @type {HTMLInputElement} */ (document.getElementById('input-dias-trabalho')).value = String(diasTrab);
  /** @type {HTMLInputElement} */ (document.getElementById('input-dias-folga')).value = String(diasFolg);

  const obsInput = /** @type {HTMLInputElement | null} */ (document.getElementById('observacao'));
  const editIdInput = /** @type {HTMLInputElement | null} */ (document.getElementById('edit-id'));
  if (obsInput && !editIdInput?.value) {
    obsInput.placeholder = embarcacao ? `${embarcacao} · Barcarena, etc.` : 'Barcarena, comboio, etc.';
  }
}

export function alternarFormularioSecao(alvo) {
  const perfilForm = document.getElementById('perfil-form');
  const contaForm = document.getElementById('conta-form');
  if (!perfilForm || !contaForm) return;

  if (alvo === 'perfil') {
    const abrindo = perfilForm.style.display === 'none';
    perfilForm.style.display = abrindo ? 'grid' : 'none';
    if (abrindo) contaForm.style.display = 'none';
  } else if (alvo === 'conta') {
    const abrindo = contaForm.style.display === 'none';
    contaForm.style.display = abrindo ? 'grid' : 'none';
    if (abrindo) perfilForm.style.display = 'none';
  }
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
    perfilForm.style.display = 'grid';
    contaForm.style.display = 'none';
    const inputNome = /** @type {HTMLInputElement | null} */ (document.getElementById('input-nome'));
    inputNome?.focus();
    perfilForm.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  } else if (alvo === 'conta') {
    contaForm.style.display = 'grid';
    perfilForm.style.display = 'none';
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
}

export function fecharFormulariosPerfilEConta() {
  const perfilForm = document.getElementById('perfil-form');
  const contaForm = document.getElementById('conta-form');
  if (perfilForm) perfilForm.style.display = 'none';
  if (contaForm) contaForm.style.display = 'none';
}

export function renderizarMetricasUI(metricas) {
  document.getElementById('total-trabalhado').innerText = `${metricas.diasTrabalhados}d`;
  document.getElementById('folgas-geradas').innerText = `${metricas.folgasGeradas}d`;
  document.getElementById('folgas-gozadas').innerText = `${metricas.folgasGozadas}d`;
  const saldoEl = document.getElementById('saldo-folga');
  saldoEl.innerText = `${metricas.saldo}d`;
  saldoEl.style.color = metricas.saldo < 0 ? 'var(--negative)' : 'var(--positive)';
}

export function renderizarTabelaEscalasUI(registros, limite = LIMITE_PAGINACAO_TABELA) {
  const tbody =
    document.getElementById('lista-escalas') ||
    document.getElementById('corpo-tabela-escalas');
  const semRegistros = document.getElementById('sem-registros');
  if (!tbody) return;

  tbody.innerHTML = '';

  if (!Array.isArray(registros) || registros.length === 0) {
    if (semRegistros) semRegistros.style.display = 'block';
    return;
  }

  if (semRegistros) semRegistros.style.display = 'none';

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
        <div style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap;">
          <span class="tag">${escaparHTML(item.tipo)}</span>
          ${badgeStatus}
        </div>
      </td>
      <td data-label="Início">${formatarDataBR(item.data_inicio)}</td>
      <td data-label="Fim">${formatarDataBR(item.data_fim)}</td>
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
      <td colspan="6" style="text-align: center;">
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
    : previsao.diasParaFolga < 0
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
          <div>${formatarDataBR(previsao.inicioProximaFolga)} a ${formatarDataBR(previsao.fimProximaFolga)} (${regraEscala.diasFolg}d)</div>
        </div>
        <span class="countdown-pill">${escaparHTML(badgeFolga)}</span>
      </div>
      <div class="forecast-box">
        <div>
          <div><strong>Retorno ao trabalho</strong></div>
          <div>${previsao.retornoAoTrabalho ? formatarDataBR(previsao.retornoAoTrabalho) : '—'} · Escala ${regraEscala.diasTrab}x${regraEscala.diasFolg}</div>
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
    avisoEl.style.display = 'none';
    return;
  }

  textoEl.textContent = `A previsão de folga era ${formatarDataBR(previsao.inicioProximaFolga)}, mas ainda não há registro de Folga lançado. Se você já pegou folga, marque abaixo; senão, o ciclo segue atualizado.`;
  avisoEl.style.display = 'block';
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
    el.innerText = d;
    grid.appendChild(el);
  });

  const primeiroDiaSemana = new Date(ano, mes, 1).getDay();
  const totalDiasMes = new Date(ano, mes + 1, 0).getDate();

  for (let i = 0; i < primeiroDiaSemana; i++) {
    const vazio = document.createElement('div');
    vazio.className = 'cal-day cal-day-empty';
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

  for (let dia = 1; dia <= totalDiasMes; dia++) {
    const mStr = String(mes + 1).padStart(2, '0');
    const dStr = String(dia).padStart(2, '0');
    const iso = `${ano}-${mStr}-${dStr}`;
    const reg = mapaDias[iso];

    const celula = document.createElement('div');
    celula.className = 'cal-day';
    if (iso === hojeIsoRef) celula.classList.add('is-hoje');
    celula.style.cursor = 'pointer';
    celula.addEventListener('click', () => {
      if (typeof onSelecionarDia === 'function') onSelecionarDia(iso);
    });

    let subtexto = '';
    if (reg) {
      if (reg.tipo === 'Atestado' || reg.temAtestado) {
        celula.classList.add('is-atestado');
      } else if (mapaClasse[reg.tipo]) {
        celula.classList.add(mapaClasse[reg.tipo]);
      }

      const textoCompleto = reg.tipo === 'PrevTrabalho'
        ? 'Prev. Trabalho'
        : reg.tipo === 'PrevFolga'
          ? 'Prev. Folga'
          : (reg.observacao ? `${reg.tipo} · ${reg.observacao}` : reg.tipo);

      celula.title = textoCompleto;
      const ehTelaEstreita = window.innerWidth <= 760;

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

    celula.innerHTML = `<span class="cal-day-num">${dia}</span><span class="cal-day-label">${escaparHTML(subtexto)}</span>`;

    const ehFolgaReal = Boolean(reg && reg.tipo === 'Folga' && reg.real === true);
    const dataMinimaFolga = hojeJaTrabalhou ? iso > hojeIsoRef : iso >= hojeIsoRef;

    if (dataMinimaFolga && !ehFolgaReal) {
      const btnFolgaDia = document.createElement('button');
      btnFolgaDia.type = 'button';
      btnFolgaDia.className = 'cal-btn-folga';
      btnFolgaDia.innerText = '+ Folga';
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
    btn.classList.toggle('active', /** @type {HTMLElement} */ (btn).dataset.tipo === tipo);
  });

  const avisoLgpd = document.getElementById('aviso-privacidade-atestado');
  if (avisoLgpd) {
    avisoLgpd.style.display = tipo === 'Atestado' ? 'block' : 'none';
  }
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
    bloco.style.display = 'none';
    check.checked = false;
    texto.textContent = '';
    return;
  }

  texto.textContent = descricao;
  bloco.style.display = 'block';
}

export function abrirModalNovoRegistroUI({
  dataInicialISO = obterHojeISO(),
  tipoInicial = 'Porto',
  embarcacaoPadrao = '',
  onAtualizarModal = null
} = {}) {
  resetarModalRegistroUI(embarcacaoPadrao);
  selecionarTipoRegistroUI(tipoInicial);
  /** @type {HTMLInputElement} */ (document.getElementById('data_inicio')).value = dataInicialISO;
  /** @type {HTMLInputElement} */ (document.getElementById('data_fim')).value = dataInicialISO;

  if (typeof onAtualizarModal === 'function') onAtualizarModal();
  document.getElementById('modal-registro').classList.add('is-open');
}

export function abrirModalEdicaoRegistroUI(item, { onAtualizarModal = null } = {}) {
  if (!item) return;

  resetarModalRegistroUI('');
  /** @type {HTMLInputElement} */ (document.getElementById('edit-id')).value = String(item.id);
  selecionarTipoRegistroUI(item.tipo);
  /** @type {HTMLInputElement} */ (document.getElementById('data_inicio')).value = item.data_inicio;
  /** @type {HTMLInputElement} */ (document.getElementById('data_fim')).value = item.data_fim;
  /** @type {HTMLInputElement} */ (document.getElementById('observacao')).value = item.observacao || '';

  const avisoConflito = document.getElementById('aviso-conflito-modal');
  const avisoConflitoTexto = document.getElementById('aviso-conflito-modal-texto');
  if (item.erroNegocio && avisoConflito && avisoConflitoTexto) {
    avisoConflitoTexto.textContent =
      item.motivoErroNegocio ||
      'Este período colide com outro registro já salvo no servidor. Ajuste as datas abaixo e salve para reenviar.';
    avisoConflito.style.display = 'block';
    document.getElementById('form-titulo').innerText = 'Resolver conflito de escala';
    document.getElementById('btn-salvar').innerText = 'Salvar e reenviar';
  } else {
    document.getElementById('form-titulo').innerText = 'Editar registro';
    document.getElementById('btn-salvar').innerText = 'Atualizar';
  }

  if (typeof onAtualizarModal === 'function') onAtualizarModal();
  document.getElementById('modal-registro').classList.add('is-open');
}

export function fecharModalRegistroUI(embarcacaoPadrao = '') {
  document.getElementById('modal-registro').classList.remove('is-open');
  resetarModalRegistroUI(embarcacaoPadrao);
}

export function resetarModalRegistroUI(embarcacaoPadrao = '') {
  const form = /** @type {HTMLFormElement | null} */ (document.getElementById('escala-form'));
  if (form) form.reset();

  /** @type {HTMLInputElement} */ (document.getElementById('edit-id')).value = '';
  selecionarTipoRegistroUI('Porto');

  const avisoLgpd = document.getElementById('aviso-privacidade-atestado');
  if (avisoLgpd) {
    avisoLgpd.style.display = 'none';
  }

  const avisoConflito = document.getElementById('aviso-conflito-modal');
  if (avisoConflito) {
    avisoConflito.style.display = 'none';
  }

  atualizarAvisoExtensaoTrabalhoUI({ visivel: false });
  document.getElementById('form-titulo').innerText = 'Novo registro';
  document.getElementById('btn-salvar').innerText = 'Salvar registro';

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

  secao.style.display = ehGestor ? 'block' : 'none';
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

  if (avisoOffline) {
    avisoOffline.style.display = offline ? 'block' : 'none';
  }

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
        return `<p style="margin:6px 0 0; font-size:0.82rem; color:#94a3b8;">Nenhuma rendição prevista neste horizonte.</p>`;
      }
      return `<ul class="radar-lista">
        ${lista.map((r) => {
          const prazo = r.diasRestantes === 0 ? 'vence hoje' : formatarContagemDias(r.diasRestantes);
          const postoTag = r.posto ? ` (${escaparHTML(r.posto)})` : '';
          return `<li>
            <div>
              <strong>${escaparHTML(r.nome)}</strong>${postoTag} · <span>${escaparHTML(r.embarcacao)}</span><br>
              <span style="color:#94a3b8; font-size:0.79rem;">Fecha ${r.diasTotais}d em ${formatarDataBR(r.dataFim)}</span>
            </div>
            <span style="font-variant-numeric: tabular-nums; white-space: nowrap; font-size: 0.78rem; color: #cbd5e1;">${prazo}</span>
          </li>`;
        }).join('')}
      </ul>`;
    };

    const renderListaTerra = (lista) => {
      if (lista.length === 0) {
        return `<p style="margin:6px 0 0; font-size:0.82rem; color:#94a3b8;">Nenhum tripulante concluindo folga nos próximos dias.</p>`;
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
              <span style="color:#86efac; font-size:0.79rem;">Apto para rendição</span>
            </div>
            <span style="font-variant-numeric: tabular-nums; white-space: nowrap; font-size: 0.78rem; color: #cbd5e1;">${statusFolga}</span>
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
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:#94a3b8;">Nenhum registro encontrado para os filtros selecionados.</td></tr>`;
    return;
  }

  const fatia = filtrados.slice(0, limite);
  const fragmento = document.createDocumentFragment();

  for (const item of fatia) {
    const tr = document.createElement('tr');
    const nome = escaparHTML(item.nome_exibicao || 'Tripulante');
    const posto = item.posto ? ` <span class="tag" style="font-size:0.72rem; padding:1px 6px;">${escaparHTML(normalizarCodigoPosto(item.posto))}</span>` : '';
    const embarcacao = escaparHTML(item.embarcacao || '—');
    const obsHtml = item.tipo === 'Atestado'
      ? `<span class="badge-lgpd">Sigilo médico (LGPD)</span>`
      : escaparHTML(item.observacao || '—');

    tr.innerHTML = `
      <td data-label="Tripulante">${nome}${posto}</td>
      <td data-label="Embarcação">${embarcacao}</td>
      <td data-label="Tipo"><span class="tag">${escaparHTML(item.tipo)}</span></td>
      <td data-label="Início">${formatarDataBR(item.data_inicio)}</td>
      <td data-label="Fim">${formatarDataBR(item.data_fim)}</td>
      <td data-label="Dias"><strong>${Number(item.dias_totais) || 0}d</strong></td>
      <td data-label="Observação">${obsHtml}</td>
    `;
    fragmento.appendChild(tr);
  }

  if (filtrados.length > limite) {
    const trMais = document.createElement('tr');
    const restantes = filtrados.length - limite;
    trMais.innerHTML = `
      <td colspan="7" style="text-align: center;">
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
 * Exibe ou oculta o painel administrativo de equipe conforme o papel admin_org.
 * @param {boolean} ehAdmin
 * @param {string} [nomeOrganizacao]
 */
export function alternarPainelEquipeUI(ehAdmin, nomeOrganizacao = '') {
  const secao = document.getElementById('secao-equipe');
  const subtitulo = document.getElementById('equipe-subtitulo');
  if (!secao) return;

  secao.style.display = ehAdmin ? 'block' : 'none';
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
    tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; color:#94a3b8;">Nenhum colaborador encontrado para o filtro informado.</td></tr>`;
    return;
  }

  const obterMetaPapel = (papel) => {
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
  };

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
      ? `<span class="tag" style="font-size:0.72rem; padding:1px 6px;">${escaparHTML(normalizarCodigoPosto(m.posto))}</span>`
      : '';
    const embarcacao = escaparHTML(m.embarcacao || '—');
    const metaPapel = obterMetaPapel(m.papel);
    const badgePapel = `<span class="badge-role ${metaPapel.classe}">${metaPapel.rotulo}</span>`;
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
          class="btn-primary btn-salvar-papel"
          style="padding: 6px 12px; font-size: 0.82rem; min-width: 96px;"
          data-membro-id="${escaparHTML(m.membro_id)}"
        >Salvar</button>`;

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
              ${ehProprioUsuario ? 'disabled aria-label="Papel protegido na sessão atual"' : ''}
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