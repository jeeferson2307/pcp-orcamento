let META = null;

const NAV = [
  { group: 'Dashboard', items: [
    { id: 'dashboard', label: 'Painel Gerencial', icon: 'layout-dashboard' },
    { id: 'dashboard:analitico', label: 'Analítico', icon: 'sheet' },
  ]},
  { group: 'Versões', items: [
    { id: 'versoes', label: 'Versões', icon: 'layers' },
    { id: 'comparativo', label: 'Comparativo', icon: 'git-compare' },
    { id: 'historico', label: 'Histórico de Alterações', icon: 'history' },
  ]},
  { group: 'Cadastro', items: [
    { id: 'cadastro', label: 'Cadastros (Premissas)', icon: 'clipboard-list' },
  ]},
  // Filiais, Centro de Custo, Operações, Calendário e Parâmetros calculados
  // ficam numa tela de cards (CONFIG_ITENS em parametros.js).
  { group: 'Configuração', items: [
    { id: 'configuracao', label: 'Configurações', icon: 'settings' },
  ]},
  { group: 'Glossário/Regras', items: [
    { id: 'glossario', label: 'Glossário/Regras', icon: 'book-open' },
  ]},
];

// Cadastros: #cadastro abre os cards de operações (operacao.js) e, dentro de
// cada operação, a configuração e os Indicadores. #cadastro:<grupo> abre a
// planilha de todas as operações (planilha.js) já no grupo.

// Trocar de tela com células alteradas e não salvas na planilha pergunta
// antes — sem isso, um clique no menu jogaria fora a digitação.
let ultimoHash = location.hash;
let ignorarProximoHash = false;
function onHashChange() {
  if (ignorarProximoHash) { ignorarProximoHash = false; return; }
  if (window.planilhaPendente && window.planilhaPendente()
      && !confirm('Há alterações não salvas na planilha. Sair desta tela e descartá-las?')) {
    ignorarProximoHash = true;
    location.hash = ultimoHash;
    return;
  }
  ultimoHash = location.hash;
  window.planilhaPendente = null;
  router();
}
window.addEventListener('beforeunload', (e) => {
  if (window.planilhaPendente && window.planilhaPendente()) { e.preventDefault(); e.returnValue = ''; }
});

function buildNav() {
  const nav = document.getElementById('nav');
  nav.innerHTML = NAV.map(g => `
    <div class="nav-group">
      <div class="nav-group-title">${g.group}</div>
      ${g.items.map(it => `<a class="nav-item" data-route="${it.id}" title="${it.label}">${Icon(it.icon, { className: 'nav-icon', size: 18 })}<span class="nav-label">${it.label}</span></a>`).join('')}
    </div>
  `).join('');
  nav.querySelectorAll('.nav-item').forEach(a => {
    a.addEventListener('click', () => { location.hash = a.dataset.route; document.body.classList.remove('nav-open'); });
  });
  configurarSidebarRecolhivel();
}

// Sidebar recolhível: recolhida mostra só os ícones (o nome aparece ao passar
// o mouse). A escolha fica salva neste navegador.
function configurarSidebarRecolhivel() {
  const btn = document.getElementById('btn-sidebar');
  if (!btn || btn.dataset.ok) return;
  btn.dataset.ok = '1';
  const aplicar = (mini) => {
    document.body.classList.toggle('sidebar-mini', mini);
    btn.innerHTML = Icon(mini ? 'panel-left-open' : 'panel-left-close', { size: 18 });
    btn.title = mini ? 'Expandir menu' : 'Recolher menu';
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-expanded', String(!mini));
  };
  let mini = false;
  try { mini = localStorage.getItem('pcp.sidebarMini') === '1'; } catch (e) { /* sem localStorage */ }
  aplicar(mini);
  btn.onclick = () => {
    mini = !document.body.classList.contains('sidebar-mini');
    aplicar(mini);
    try { localStorage.setItem('pcp.sidebarMini', mini ? '1' : '0'); } catch (e) { /* sem localStorage */ }
  };
}

function labelForRoute(route) {
  if (route.startsWith('cadastro:')) route = 'cadastro';
  const cfg = CONFIG_ITENS.find(i => i.id === route);
  if (cfg) return cfg.label;
  for (const g of NAV) for (const it of g.items) if (it.id === route) return it.label;
  return route;
}

async function router() {
  // O Comparativo aceita parametros no hash (#comparativo?a=3&b=trabalho),
  // usados pelo atalho "comparar" da tela de Versoes - a rota em si e so a
  // parte antes do "?".
  const route = (location.hash || '#dashboard').slice(1).split('?')[0];
  const rotaMenu = route.startsWith('cadastro:') ? 'cadastro' : CONFIG_ROTAS.has(route) ? 'configuracao' : route;
  document.querySelectorAll('.nav-item').forEach(a => a.classList.toggle('active', a.dataset.route === rotaMenu));
  document.getElementById('page-title').textContent = labelForRoute(route);
  let body = document.getElementById('page-body');
  body.innerHTML = '<div class="empty-state">Carregando…</div>';

  try {
    // Recarrega META a cada navegação — barato (consultas em memória no
    // sql.js) e evita que uma operação/filial recém-criada em outra tela
    // (ex.: Cadastro Operações) só apareça depois de recarregar a página.
    META = await Api.get('/api/meta');
    // Opções de Configurações abrem com o caminho de volta para os cards.
    if (CONFIG_ROTAS.has(route)) {
      body.innerHTML = `<nav class="op-trilha cfg-trilha"><a href="#configuracao">${Icon('arrow-left', { size: 14 })} Configurações</a></nav><div class="cfg-sub"></div>`;
      body = body.querySelector('.cfg-sub');
    }
    if (route === 'configuracao') return renderConfiguracoesPage(body, META);
    if (route === 'parametros') return renderParametrosPage(body, META);
    if (route === 'dashboard') return renderDashboardPage(body, META);
    if (route === 'dashboard:analitico') return renderAnaliticoPage(body, META);
    if (route === 'calendario') return renderCalendarioPage(body, META);
    if (route === 'glossario') return renderGlossarioPage(body, META);
    if (route === 'versoes') return renderVersoesPage(body, META);
    if (route === 'comparativo') return renderComparativoPage(body, META);
    if (route === 'historico') return renderHistoricoPage(body, META);
    if (route.startsWith('wide:')) return renderWideGrid(body, route.slice(5), META);
    if (route === 'flat:d_centro_custo') return renderCentroCustoPage(body, META);
    if (route.startsWith('flat:')) return renderFlatGrid(body, route.slice(5), META);
    if (route === 'cadastro') return renderCadastroPremissas(body, META);
    if (route.startsWith('cadastro:')) return renderPlanilhaPage(body, META, route.split(':')[1]);
    body.innerHTML = '<div class="empty-state">Página não encontrada.</div>';
  } catch (e) {
    console.error(e);
    body.innerHTML = `<div class="empty-state">Erro ao carregar: ${escapeHtml(e.message)}</div>`;
  }
}

async function startApp() {
  document.getElementById('launcher').style.display = 'none';
  document.getElementById('app-root').style.display = '';
  buildNav();
  META = await Api.get('/api/meta');
  // Em modo leitura não há o que gravar: quem estiver editando faz essa manutenção.
  if (!FileStore.somenteLeitura()) {
    await garantirVersaoInicial();
    await limparForaDoCadastro();
  }
  desenharModoArquivo();
  const brandFileEl = document.getElementById('brand-file');
  const brandFileText = FileStore.currentFilePath() || FileStore.currentFileName() || '(salvo neste navegador)';
  brandFileEl.textContent = brandFileText;
  brandFileEl.title = FileStore.currentFilePath()
    ? brandFileText + ' (caminho relativo à pasta selecionada — o navegador não permite mostrar o caminho completo do Windows)'
    : brandFileText;
  window.addEventListener('hashchange', onHashChange);
  router();

  document.getElementById('btn-download-backup').onclick = () => FileStore.downloadBackup('dimensionamento.sqlite');
  document.getElementById('btn-switch-file').onclick = async () => {
    if (!confirm('Trocar de arquivo? As alterações não salvas no arquivo atual serão perdidas.')) return;
    try { await FileStore.liberarEdicao(); } catch (e) { console.warn('Não foi possível liberar a edição:', e); }
    FileStore.forget();
    desenharModoArquivo();
    document.getElementById('app-root').style.display = 'none';
    document.getElementById('launcher').style.display = '';
  };
  document.getElementById('btn-publicar').onclick = openPublishModal;
  document.getElementById('btn-modo').onclick = async () => {
    const st = FileStore.estado();
    if (st.modo === 'edicao') {
      const pend = window.planilhaPendente && window.planilhaPendente();
      if (!confirm('Liberar a edição deste arquivo?\n\nO que já foi salvo continua gravado e outra pessoa poderá editar. Você continua vendo os dados em modo leitura.'
        + (pend ? '\n\nAtenção: há alterações nesta tela que ainda não foram salvas e serão perdidas.' : ''))) return;
      try { await FileStore.liberarEdicao(); toast('Edição liberada.'); } catch (e) { toast('Erro ao liberar: ' + e.message, true); }
    } else if (st.modo === 'leitura') {
      await tentarEditar();
    }
  };
  document.getElementById('btn-contexto').onclick = openContextoModal;
  await refreshContextoButton();
  document.getElementById('mobile-nav-toggle').onclick = () => document.body.classList.toggle('nav-open');
  document.addEventListener('click', (e) => {
    if (!document.body.classList.contains('nav-open')) return;
    if (e.target.closest('.sidebar') || e.target.closest('.mobile-nav-toggle')) return;
    document.body.classList.remove('nav-open');
  });

  setupAnotacoesButton();
}

// ---------------------------------------------------------------
// Arquivo compartilhado na rede: uma pessoa edita por vez (ver filestore.js).
// Botão "Editando / Somente leitura" no topo e aviso logo abaixo dele.
// ---------------------------------------------------------------
function fmtDataHora(iso) {
  const d = new Date(iso);
  return isNaN(d) ? '—' : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

async function recarregarArquivo(opts) {
  try {
    const st = await FileStore.recarregar(opts);
    META = await Api.get('/api/meta');
    await refreshContextoButton();
    router();
    return st;
  } catch (e) {
    toast('Erro ao ler o arquivo: ' + e.message, true);
    return FileStore.estado();
  }
}

async function tentarEditar() {
  const st = await recarregarArquivo({ editar: true });
  if (st.modo === 'edicao') toast('Pronto: você está editando o arquivo (dados atualizados).');
  else if (st.trava) toast(`${st.trava.usuario || 'Outra pessoa'} ainda está editando este arquivo.`, true);
}

function desenharModoArquivo(st = FileStore.estado()) {
  const btn = document.getElementById('btn-modo');
  const aviso = document.getElementById('edicao-aviso');
  if (!btn || !aviso) return;
  document.body.classList.toggle('somente-leitura', st.modo === 'leitura');
  if (!st.modo) { btn.hidden = true; aviso.hidden = true; return; }
  btn.hidden = false;
  if (st.modo === 'edicao') {
    btn.className = 'modo-btn modo-edicao';
    btn.innerHTML = Icon('pencil') + '<span>Editando</span>';
    btn.title = 'Você está com a edição deste arquivo: quem abrir o mesmo arquivo entra só para leitura.\n\nClique para liberar a edição.';
    aviso.hidden = true;
    aviso.innerHTML = '';
    return;
  }
  btn.className = 'modo-btn modo-leitura';
  btn.innerHTML = Icon('lock') + '<span>Somente leitura</span>';
  btn.title = 'Clique para atualizar os dados e tentar editar.';
  const quem = (nome) => escapeHtml(nome || 'Outra pessoa (sem nome definido)');
  let msg, botoes;
  if (st.conflito) {
    aviso.className = 'edicao-aviso erro';
    msg = `<strong>Suas últimas alterações não foram gravadas no arquivo.</strong> ${quem(st.conflito.usuario)} gravou o arquivo em ${fmtDataHora(st.conflito.em)} enquanto você editava. Baixe uma cópia com as suas alterações antes de atualizar.`;
    botoes = `<button type="button" id="ea-baixar">${Icon('download')} Baixar minhas alterações</button>
      <button type="button" class="primary" id="ea-atualizar">${Icon('refresh-cw')} Atualizar dados</button>`;
  } else if (st.trava) {
    aviso.className = 'edicao-aviso';
    msg = `<strong>Somente leitura.</strong> ${quem(st.trava.usuario)} está editando este arquivo desde ${fmtDataHora(st.trava.desde)} (última atividade ${fmtDataHora(st.trava.batida)}). Você vê os dados de quando abriu; use <em>Atualizar dados</em> para ver as alterações mais recentes.`;
    botoes = `<button type="button" id="ea-atualizar">${Icon('refresh-cw')} Atualizar dados</button>
      <button type="button" id="ea-assumir">Assumir edição</button>
      <button type="button" class="primary" id="ea-editar">${Icon('pencil')} Tentar editar</button>`;
  } else {
    aviso.className = 'edicao-aviso';
    msg = '<strong>Somente leitura.</strong> A edição deste arquivo está livre.';
    botoes = `<button type="button" id="ea-atualizar">${Icon('refresh-cw')} Atualizar dados</button>
      <button type="button" class="primary" id="ea-editar">${Icon('pencil')} Editar</button>`;
  }
  aviso.innerHTML = `<span class="ea-icone">${Icon(st.conflito ? 'circle-alert' : 'lock')}</span><div class="ea-msg">${msg}</div><div class="ea-acoes">${botoes}</div>`;
  aviso.hidden = false;
  const on = (id, fn) => { const el = aviso.querySelector('#' + id); if (el) el.onclick = fn; };
  on('ea-baixar', () => {
    const d = new Date();
    const carimbo = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    FileStore.downloadBackup(`minhas_alteracoes_${carimbo}.sqlite`);
  });
  on('ea-atualizar', async () => {
    if (st.conflito && !confirm('Atualizar com a versão do arquivo? As suas alterações que não foram gravadas saem desta tela (baixe a cópia antes, se precisar delas).')) return;
    await recarregarArquivo({});
    toast('Dados atualizados com a versão do arquivo.');
  });
  on('ea-editar', tentarEditar);
  on('ea-assumir', async () => {
    const nome = st.trava && st.trava.usuario ? st.trava.usuario : 'a outra pessoa';
    if (!confirm(`Assumir a edição no lugar de ${nome}?\n\nUse só se essa pessoa já saiu do sistema ou concordou. Se ela ainda estiver editando, o que ela não tiver salvo não entra no arquivo (o sistema dela vai avisar e passar para leitura).`)) return;
    const r = await recarregarArquivo({ forcar: true });
    if (r.modo === 'edicao') toast('Você assumiu a edição do arquivo.');
  });
}
window.addEventListener('pcp:modo-arquivo', (e) => desenharModoArquivo(e.detail));

// Primeira abertura depois do versionamento entrar no ar: cria o marco
// "Estado inicial" com o corte no início do log (que ainda está vazio), para
// que exista uma base de comparação desde o primeiro dia. Idempotente — só
// roda quando não há nenhuma versão.
// Premissas gravadas numa operação x filial que não está no Cadastro
// Operações são excluídas ao abrir o arquivo (depois da versão inicial, para
// que a exclusão fique no histórico e possa ser desfeita por Versões).
async function limparForaDoCadastro() {
  try {
    const { total } = await Api.post('/api/limpar-fora-cadastro', {});
    if (total) toast(`${total} registro(s) de premissa fora do Cadastro Operações foram excluídos (ver Histórico de Alterações).`);
  } catch (e) {
    console.error('Não foi possível limpar registros fora do Cadastro Operações:', e);
  }
}

async function garantirVersaoInicial() {
  try {
    const { versoes } = await Api.get('/api/versoes');
    if (versoes.length) return;
    await Api.post('/api/versoes', {
      nome: 'Estado inicial',
      descricao: 'Marco criado automaticamente na primeira abertura com versionamento — base de comparação para as próximas versões.',
    });
  } catch (e) {
    console.error('Não foi possível criar a versão inicial:', e);
  }
}

// Botão flutuante de Anotações — fica fora de #page-body (não é recriado a
// cada navegação de rota) para aparecer em todas as telas do sistema.
function setupAnotacoesButton() {
  if (document.getElementById('btn-anotacoes')) return;
  const btn = document.createElement('button');
  btn.id = 'btn-anotacoes';
  btn.className = 'fab-notas';
  btn.title = 'Anotações';
  btn.innerHTML = Icon('sticky-note', { size: 22 });
  btn.onclick = openAnotacoesModal;
  document.getElementById('app-root').appendChild(btn);
}

async function openAnotacoesModal() {
  const atual = await Api.get('/api/anotacao');
  openModal('Anotações', (body, close) => {
    body.innerHTML = `
      <p class="small">Anote aqui questões relevantes — fica salvo no banco de dados e pode ser editado a qualquer momento.</p>
      <textarea id="anotacoes-texto" class="field-input" style="width:100%;min-height:260px;resize:vertical;font:inherit">${escapeHtml(atual.texto || '')}</textarea>
      <div class="small" id="anotacoes-status" style="margin-top:8px"></div>
      <div class="modal-actions" style="margin-top:16px">
        <button id="anotacoes-fechar">Fechar</button>
        <button class="primary" id="anotacoes-salvar">${Icon('check')} Salvar</button>
      </div>
    `;
    const statusEl = body.querySelector('#anotacoes-status');
    if (atual.atualizado_em) {
      statusEl.textContent = 'Última atualização: ' + new Date(atual.atualizado_em).toLocaleString('pt-BR');
    }
    body.querySelector('#anotacoes-fechar').onclick = close;
    body.querySelector('#anotacoes-salvar').onclick = async () => {
      const texto = body.querySelector('#anotacoes-texto').value;
      try {
        const res = await Api.put('/api/anotacao', { texto });
        statusEl.textContent = 'Salvo em ' + new Date(res.atualizado_em).toLocaleString('pt-BR');
        toast('Anotações salvas.');
      } catch (e) { toast('Erro ao salvar: ' + e.message, true); }
    };
  }, { size: 'form' });
}

// Barra de contexto: quem está mexendo, quem pediu e por quê. Fica carimbado
// em TODA alteração registrada no log até o usuário trocar — sem isso, a
// pergunta "o que mudou e quem pediu" continuaria sem resposta.
async function refreshContextoButton() {
  const btn = document.getElementById('btn-contexto');
  if (!btn) return;
  const ctx = await Api.get('/api/contexto');
  const partes = [ctx.autor || 'sem autor'];
  if (ctx.solicitante) partes.push(ctx.solicitante);
  const texto = partes.join(' · ');
  btn.innerHTML = Icon('user-plus') + `<span>${escapeHtml(texto)}</span>`;
  btn.title = `Autor: ${ctx.autor || '—'}\nSolicitante: ${ctx.solicitante || '—'}\nMotivo: ${ctx.motivo || '—'}\n\nClique para alterar.`;
  btn.classList.toggle('contexto-vazio', !ctx.autor);
}

async function openContextoModal() {
  const ctx = await Api.get('/api/contexto');
  openModal('Contexto das alterações', (body, close) => {
    body.innerHTML = `
      <p>Tudo que você alterar a partir de agora fica registrado com estes dados, até você trocá-los. É o que permite responder depois <em>o que mudou e quem pediu</em>.</p>
      <div class="field-grid">
        <label class="field-label">Seu nome (autor)
          <input class="field-input" type="text" id="ctx-autor" value="${escapeHtml(ctx.autor || '')}" placeholder="ex: Jeeferson">
        </label>
        <label class="field-label">Solicitante (quem pediu)
          <input class="field-input" type="text" id="ctx-solicitante" value="${escapeHtml(ctx.solicitante || '')}" placeholder="ex: Gerência Comercial">
        </label>
      </div>
      <label class="field-label">Motivo
        <input class="field-input" type="text" id="ctx-motivo" value="${escapeHtml(ctx.motivo || '')}" placeholder="ex: revisão de volume pedida na reunião de 12/11">
      </label>
      <div class="modal-actions">
        <button id="ctx-cancel">Cancelar</button>
        <button class="primary" id="ctx-save">${Icon('check')} Salvar</button>
      </div>
    `;
    body.querySelector('#ctx-cancel').onclick = close;
    body.querySelector('#ctx-save').onclick = async () => {
      try {
        await Api.put('/api/contexto', {
          autor: body.querySelector('#ctx-autor').value.trim(),
          solicitante: body.querySelector('#ctx-solicitante').value.trim(),
          motivo: body.querySelector('#ctx-motivo').value.trim(),
        });
        await refreshContextoButton();
        toast('Contexto atualizado.');
        close();
      } catch (e) { toast('Erro ao salvar: ' + e.message, true); }
    };
  }, { size: 'form' });
}

// Modal com input próprio (em vez de confirm()+prompt()): dois diálogos nativos
// seguidos consomem a "ativação do usuário" antes de chegar no showSaveFilePicker,
// que passa a rejeitar com SecurityError. Aqui o clique em "Publicar" já é a
// própria ativação usada para abrir o seletor de arquivo, sem diálogos no meio.
function openPublishModal() {
  openModal('Publicar Orçamento', (body, close) => {
    body.innerHTML = `
      <p>Salva uma cópia deste banco de dados no local que você escolher. O arquivo de trabalho aberto agora não é alterado.</p>
      <label class="field-label">Nome do orçamento
        <input type="text" id="publish-name" value="orcamento" class="field-input" autofocus>
      </label>
      <label class="field-label" style="display:flex;align-items:center;gap:8px">
        <input type="checkbox" id="publish-versao" checked style="width:auto;margin:0">
        Registrar também como versão (congela os indicadores de hoje para comparação futura)
      </label>
      <label class="field-label">Descrição da versão
        <input type="text" id="publish-desc" class="field-input" placeholder="o que mudou nesta rodada">
      </label>
      <div class="modal-actions">
        <button id="publish-cancel">Cancelar</button>
        <button class="primary" id="publish-confirm">${Icon('upload')} Publicar</button>
      </div>
    `;
    const input = body.querySelector('#publish-name');
    input.select();
    body.querySelector('#publish-cancel').onclick = close;
    body.querySelector('#publish-confirm').onclick = async () => {
      const nome = input.value.trim();
      if (!nome) { toast('Informe um nome.', true); return; }
      try {
        // A versão é criada ANTES de exportar, para que a cópia publicada já
        // leve o marco e o resultado congelado dentro dela.
        if (body.querySelector('#publish-versao').checked) {
          await Api.post('/api/versoes', { nome, descricao: body.querySelector('#publish-desc').value.trim() || null });
        }
        const filename = await FileStore.publish(nome);
        toast('Orçamento publicado: ' + filename);
        close();
      } catch (e) {
        if (e.name !== 'AbortError') toast('Erro ao publicar: ' + e.message, true);
      }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') body.querySelector('#publish-confirm').click(); });
  }, { size: 'form' });
}

function launcherError(msg) {
  document.getElementById('launcher-error').textContent = msg;
}

async function initLauncher() {
  if (FileStore.supportsFsAccess) {
    document.getElementById('btn-open').onclick = async () => {
      try { await FileStore.openPicker(); startApp(); }
      catch (e) { if (e.name !== 'AbortError') launcherError('Erro ao abrir: ' + e.message); }
    };
    document.getElementById('btn-new').onclick = async () => {
      try { await FileStore.createNewPicker(); startApp(); }
      catch (e) { if (e.name !== 'AbortError') launcherError('Erro ao criar: ' + e.message); }
    };
    const reopened = await FileStore.tryReopenLast();
    if (reopened) { startApp(); return; }
  } else {
    document.getElementById('launcher-fsaccess').style.display = 'none';
    document.getElementById('launcher-fallback').style.display = '';
    document.getElementById('file-input').onchange = async (ev) => {
      const f = ev.target.files[0];
      if (!f) return;
      try { await FileStore.openFromInputFile(f); startApp(); }
      catch (e) { launcherError('Erro ao abrir: ' + e.message); }
    };
    document.getElementById('btn-new-fallback').onclick = async () => {
      try { await FileStore.createEmptyFallback(); startApp(); }
      catch (e) { launcherError('Erro ao criar: ' + e.message); }
    };
    const resumed = await FileStore.tryResumeAutosave();
    if (resumed) { startApp(); return; }
  }
}

initLauncher();
