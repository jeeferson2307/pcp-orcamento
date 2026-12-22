// ===================================================================
// Configurações: tela de cards (uma por opção de configuração) e a opção
// Parâmetros calculados — as fórmulas do motor, editadas num montador visual
// (blocos clicáveis, sem digitar código). Ver formulas.js.
// ===================================================================

const CONFIG_ITENS = [
  { id: 'flat:d_filiais', label: 'Filiais / Unidades', icon: 'map-pin',
    desc: 'Sites da empresa, com código de empresa e filial.' },
  { id: 'flat:d_centro_custo', label: 'Cadastro Centro de Custo', icon: 'wallet',
    desc: 'Centros de custo, cliente, UN DRE, diretoria, gerente e responsáveis.' },
  { id: 'flat:cadastro_operacoes', label: 'Cadastro Operações', icon: 'building-2',
    desc: 'Operação × filial, centro de custo e tipo de escala (5x2 / 6x1).' },
  { id: 'calendario', label: 'Calendário', icon: 'calendar',
    desc: 'Dias úteis, feriados e o peso do feriado nacional na base de faturamento.' },
  { id: 'parametros', label: 'Parâmetros calculados', icon: 'sigma',
    desc: 'Fórmulas do motor (Volume, HC, Contratações, Faturamento, Infraestrutura) e campos calculados próprios.' },
];
const CONFIG_ROTAS = new Set(CONFIG_ITENS.map(i => i.id));

async function renderConfiguracoesPage(container, meta) {
  const pc = await Api.get('/api/parametros-calculados');
  const nAlt = pc.parametros.filter(p => p.alterado).length;
  const nPers = pc.parametros.filter(p => !p.padrao).length;
  const resumo = {
    'flat:d_filiais': `${meta.filiais.length} filial(is)`,
    'flat:d_centro_custo': `${(meta.centrosCusto || []).length} centro(s) de custo`,
    'flat:cadastro_operacoes': `${meta.operacoes.length} operação(ões)`,
    calendario: 'Base 5x2 e 6x1 por mês',
    parametros: `${pc.parametros.length} fórmulas · ${nAlt} alterada(s) · ${nPers} criada(s)`,
  };
  container.innerHTML = `
    <div class="op-home">
      <p class="small cfg-intro">Cadastros de apoio e regras de cálculo do sistema. Escolha uma opção.</p>
      <div class="op-cards cfg-cards">
        ${CONFIG_ITENS.map(it => `
          <a class="op-card cfg-card" href="#${it.id}">
            <span class="cfg-card-icone">${Icon(it.icon, { size: 22 })}</span>
            <span class="op-card-nome">${escapeHtml(it.label)}</span>
            <span class="cfg-card-desc">${escapeHtml(it.desc)}</span>
            <span class="op-card-status"><span class="op-st">${escapeHtml(resumo[it.id] || '')}</span></span>
            <span class="op-card-cta">Abrir ${Icon('arrow-right')}</span>
          </a>`).join('')}
      </div>
      ${pc.avisos.length ? `<div class="pc-aviso">${Icon('circle-alert')} ${pc.avisos.map(escapeHtml).join('<br>')}</div>` : ''}
    </div>`;
}

// ---------------------------------------------------------------
// Parâmetros calculados
//   #parametros            → cards dos blocos (Volume, HC, ...), com criar,
//                            editar e excluir bloco
//   #parametros?grupo=HC   → parâmetros do bloco + editor da fórmula
// ---------------------------------------------------------------
const pcEstado = { selecionado: null, ano: null };

const PC_ICONE_GRUPO = {
  Volume: 'trending-up', Produtividade: 'sliders-horizontal', HC: 'users',
  Contratações: 'user-plus', Faturamento: 'wallet', Infraestrutura: 'building-2',
};
const pcIconeGrupo = (nome) => PC_ICONE_GRUPO[nome] || 'layers';
const pcLinkGrupo = (nome) => '#parametros?grupo=' + encodeURIComponent(nome);

function pcGrupoDaRota() {
  const q = (location.hash.split('?')[1] || '');
  return new URLSearchParams(q).get('grupo') || null;
}

// Trilha do topo: Configurações › Parâmetros calculados › Bloco
function pcTrilha(grupo) {
  const t = document.querySelector('.cfg-trilha');
  if (!t) return;
  t.innerHTML = grupo
    ? `<a href="#configuracao">${Icon('arrow-left', { size: 14 })} Configurações</a><span class="cfg-sep">›</span><a href="#parametros">Parâmetros calculados</a><span class="cfg-sep">›</span><span class="cfg-atual">${escapeHtml(grupo)}</span>`
    : `<a href="#configuracao">${Icon('arrow-left', { size: 14 })} Configurações</a>`;
}

async function renderParametrosPage(container, meta) {
  const grupo = pcGrupoDaRota();
  pcTrilha(grupo);
  if (grupo) return renderParametrosGrupo(container, meta, grupo);
  return renderParametrosBlocos(container);
}

// ---------- nível 1: cards dos blocos ----------
async function renderParametrosBlocos(container) {
  let dados = await Api.get('/api/parametros-calculados');
  window.planilhaPendente = null;

  function resumo(g) {
    const ps = dados.parametros.filter(p => (p.grupo || 'Personalizados') === g.nome);
    return { ps, alt: ps.filter(p => p.alterado).length, novos: ps.filter(p => !p.padrao).length, erros: ps.filter(p => p.erro).length };
  }

  function desenhar() {
    const busca = (container.querySelector('#pc-busca')?.value || '').trim();
    const b = busca.toLowerCase();
    const achados = b ? dados.parametros.filter(p => p.nome.toLowerCase().includes(b) || (p.descricao || '').toLowerCase().includes(b)) : [];
    container.innerHTML = `
      <div class="pcb">
        <div class="pcb-topo">
          <p class="small pcb-intro">Cada bloco reúne as fórmulas de uma parte do cálculo. Abra um bloco para ver, alterar ou criar parâmetros; uma alteração salva vale na hora para todo o sistema.</p>
          <div class="pcb-acoes">
            <div class="search-input"><span data-icon="search"></span><input type="text" id="pc-busca" placeholder="Buscar parâmetro…" aria-label="Buscar parâmetro" value="${escapeHtml(busca)}"></div>
            <button type="button" id="pc-tipos">${Icon('sliders-horizontal')} Tipos de faturamento</button>
            <button type="button" class="primary" id="pc-novo-bloco">${Icon('plus')} Novo bloco</button>
          </div>
        </div>
        ${dados.avisos.length ? `<div class="pc-aviso">${Icon('circle-alert')} ${dados.avisos.map(escapeHtml).join('<br>')}</div>` : ''}
        ${b ? `
          <div class="pcb-busca">
            <h3 class="pc-grupo-cab">${achados.length} parâmetro(s) encontrado(s)</h3>
            ${achados.map(p => `<a class="pcb-achado" href="${pcLinkGrupo(p.grupo || 'Personalizados')}" data-cod="${escapeHtml(p.codigo)}">
              <strong>${escapeHtml(p.nome)}</strong><span class="small">${escapeHtml(p.grupo || 'Personalizados')}</span></a>`).join('') || '<div class="empty-state">Nenhum parâmetro encontrado.</div>'}
          </div>` : `
          <div class="pcb-cards">
            ${dados.grupos.map(g => {
              const r = resumo(g);
              return `
              <article class="pcb-card" data-grupo="${escapeHtml(g.nome)}" tabindex="0" role="link" aria-label="Abrir bloco ${escapeHtml(g.nome)}">
                <div class="pcb-card-cab">
                  <span class="cfg-card-icone">${Icon(pcIconeGrupo(g.nome), { size: 20 })}</span>
                  <div class="pcb-card-menu">
                    <button type="button" class="icon-btn" data-editar="${escapeHtml(g.nome)}" title="Editar bloco" aria-label="Editar bloco ${escapeHtml(g.nome)}">${Icon('pencil', { size: 15 })}</button>
                    <button type="button" class="icon-btn" data-excluir="${escapeHtml(g.nome)}" title="Excluir bloco" aria-label="Excluir bloco ${escapeHtml(g.nome)}">${Icon('trash-2', { size: 15 })}</button>
                  </div>
                </div>
                <h3 class="pcb-card-nome">${escapeHtml(g.nome)}</h3>
                <p class="pcb-card-desc">${escapeHtml(g.descricao || 'Sem descrição.')}</p>
                <ul class="pcb-card-lista">${r.ps.slice(0, 4).map(p => `<li>${escapeHtml(p.nome)}</li>`).join('')}${r.ps.length > 4 ? `<li class="pcb-mais">+ ${r.ps.length - 4} outro(s)</li>` : ''}${!r.ps.length ? '<li class="pcb-mais">Nenhum parâmetro ainda</li>' : ''}</ul>
                <div class="pcb-card-pe">
                  <span class="pcb-qtd">${r.ps.length} parâmetro(s)</span>
                  ${r.alt ? `<span class="pc-tag pc-tag-alt">${r.alt} alterada(s)</span>` : ''}
                  ${r.novos ? `<span class="pc-tag pc-tag-novo">${r.novos} criado(s)</span>` : ''}
                  ${r.erros ? `<span class="pc-tag pc-tag-erro">${r.erros} com erro</span>` : ''}
                  <span class="op-card-cta">Abrir ${Icon('arrow-right')}</span>
                </div>
              </article>`;
            }).join('')}
            <button type="button" class="pcb-card pcb-card-novo" id="pc-novo-bloco2">${Icon('plus', { size: 22 })}<span>Novo bloco</span></button>
          </div>`}
      </div>`;
    applyIcons(container);
    const busc = container.querySelector('#pc-busca');
    busc.oninput = () => {
      const pos = busc.selectionStart;
      desenhar();
      const nb = container.querySelector('#pc-busca');
      nb.focus(); nb.setSelectionRange(pos, pos);
    };
    container.querySelector('#pc-novo-bloco').onclick = () => formBloco(null);
    container.querySelector('#pc-novo-bloco2')?.addEventListener('click', () => formBloco(null));
    container.querySelector('#pc-tipos').onclick = abrirTipos;
    container.querySelectorAll('.pcb-achado').forEach(a => { a.addEventListener('click', () => { pcEstado.selecionado = a.dataset.cod; }); });
    container.querySelectorAll('.pcb-card[data-grupo]').forEach(c => {
      const abrir = () => { pcEstado.selecionado = null; location.hash = pcLinkGrupo(c.dataset.grupo); };
      c.onclick = (e) => { if (!e.target.closest('button')) abrir(); };
      c.onkeydown = (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === c) { e.preventDefault(); abrir(); } };
    });
    container.querySelectorAll('[data-editar]').forEach(bt => { bt.onclick = (e) => { e.stopPropagation(); formBloco(dados.grupos.find(g => g.nome === bt.dataset.editar)); }; });
    container.querySelectorAll('[data-excluir]').forEach(bt => { bt.onclick = (e) => { e.stopPropagation(); excluirBloco(dados.grupos.find(g => g.nome === bt.dataset.excluir)); }; });
  }

  async function recarregar() { dados = await Api.get('/api/parametros-calculados'); desenhar(); }

  function formBloco(g) {
    openModal(g ? `Editar bloco ${g.nome}` : 'Novo bloco', (body, close) => {
      const n = g ? resumo(g).ps.length : 0;
      body.innerHTML = `
        <form class="pcb-form">
          <label class="pc-campo"><span class="pc-rot">Nome do bloco</span>
            <input id="pcb-nome" type="text" maxlength="40" required value="${escapeHtml(g?.nome || '')}" placeholder="Ex.: Infraestrutura"></label>
          <label class="pc-campo"><span class="pc-rot">Descrição</span>
            <textarea id="pcb-desc" rows="3" maxlength="200" placeholder="O que as fórmulas deste bloco calculam">${escapeHtml(g?.descricao || '')}</textarea></label>
          ${g && n ? `<p class="small">Renomear leva junto os ${n} parâmetro(s) do bloco.</p>` : ''}
          <div class="modal-actions">
            <button type="button" id="pcb-cancelar">Cancelar</button>
            <button type="submit" class="primary">${Icon('save')} ${g ? 'Salvar' : 'Criar bloco'}</button>
          </div>
        </form>`;
      applyIcons(body);
      body.querySelector('#pcb-nome').focus();
      body.querySelector('#pcb-cancelar').onclick = close;
      body.querySelector('form').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const r = await Api.put('/api/parametros-calculados/grupos', {
            nomeAnterior: g?.nome || null, nome: body.querySelector('#pcb-nome').value, descricao: body.querySelector('#pcb-desc').value,
          });
          close();
          toast(g ? 'Bloco salvo.' : `Bloco "${r.nome}" criado.`);
          await recarregar();
        } catch (err) { toast(err.message, true); }
      };
    }, { size: 'form' });
  }

  function excluirBloco(g) {
    const ps = resumo(g).ps;
    const outros = dados.grupos.filter(x => x.nome !== g.nome);
    if (!outros.length) { toast('Mantenha pelo menos um bloco.', true); return; }
    if (!ps.length) {
      if (!confirm(`Excluir o bloco "${g.nome}"?`)) return;
      Api.del('/api/parametros-calculados/grupos', { nome: g.nome })
        .then(() => { toast('Bloco excluído.'); return recarregar(); })
        .catch(err => toast(err.message, true));
      return;
    }
    openModal(`Excluir bloco ${g.nome}`, (body, close) => {
      body.innerHTML = `
        <form class="pcb-form">
          <p>O bloco tem <strong>${ps.length} parâmetro(s)</strong>. Eles não são excluídos: vão para outro bloco, e as fórmulas continuam valendo.</p>
          <label class="pc-campo"><span class="pc-rot">Mover os parâmetros para</span>
            <select id="pcb-destino">${outros.map(x => `<option>${escapeHtml(x.nome)}</option>`).join('')}</select></label>
          <div class="modal-actions">
            <button type="button" id="pcb-cancelar">Cancelar</button>
            <button type="submit" class="danger">${Icon('trash-2')} Excluir bloco</button>
          </div>
        </form>`;
      applyIcons(body);
      body.querySelector('#pcb-cancelar').onclick = close;
      body.querySelector('form').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const destino = body.querySelector('#pcb-destino').value;
          await Api.del('/api/parametros-calculados/grupos', { nome: g.nome, destino });
          close();
          toast(`Bloco excluído. ${ps.length} parâmetro(s) foram para "${destino}".`);
          await recarregar();
        } catch (err) { toast(err.message, true); }
      };
    }, { size: 'form' });
  }

  function abrirTipos() {
    const tipos = [...dados.tiposFaturamento];
    openModal('Tipos de faturamento', (body, close) => {
      const desenharT = () => {
        body.innerHTML = `
          <div class="pcb-form">
            <p class="small">Opções do campo Tipo de faturamento (Unitários). Um tipo novo precisa de regra nas fórmulas que usam o Tipo de faturamento, como <em>Quantidade faturável</em>, <em>Faturamento por PA fixa</em> e <em>HC Dimensionado (HC Bruto)</em>.</p>
            <div class="pc-tipos">${tipos.map((t, i) => `<span class="pc-tipo">${escapeHtml(t)} <button type="button" class="icon-btn" data-rm="${i}" title="Remover">${Icon('x', { size: 14 })}</button></span>`).join('')}</div>
            <div class="pc-linha"><input id="pc-tipo-novo" type="text" placeholder="Novo tipo (ex.: HORA)" maxlength="40"><button type="button" id="pc-tipo-add">${Icon('plus')} Adicionar</button></div>
            <div class="modal-actions"><button type="button" id="pc-tipos-cancelar">Cancelar</button><button type="button" class="primary" id="pc-tipos-salvar">${Icon('save')} Salvar tipos</button></div>
          </div>`;
        applyIcons(body);
        body.querySelectorAll('[data-rm]').forEach(bt => { bt.onclick = () => { tipos.splice(Number(bt.dataset.rm), 1); desenharT(); }; });
        const add = () => {
          const v = body.querySelector('#pc-tipo-novo').value.trim().toUpperCase();
          if (v && !tipos.includes(v)) tipos.push(v);
          desenharT();
          body.querySelector('#pc-tipo-novo').focus();
        };
        body.querySelector('#pc-tipo-add').onclick = add;
        body.querySelector('#pc-tipo-novo').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
        body.querySelector('#pc-tipos-cancelar').onclick = close;
        body.querySelector('#pc-tipos-salvar').onclick = async () => {
          try {
            await Api.put('/api/tipos-faturamento', { tipos });
            close();
            toast('Tipos de faturamento salvos.');
            await recarregar();
          } catch (e) { toast(e.message, true); }
        };
      };
      desenharT();
    }, { size: 'form' });
  }

  desenhar();
}

// ---------- nível 2: parâmetros de um bloco + editor ----------
async function renderParametrosGrupo(container, meta, grupo) {
  let dados = null;
  let rascunho = null;      // { codigo|null, nome, formato, descricao, blocos, etapa, padrao, alterado }
  let cursor = 0;
  let sujo = false;
  let previaTimer = null;
  let previaSeq = 0;

  const anoPadrao = meta.vigencia ? Number(meta.vigencia.fim.slice(0, 4)) : (meta.anoMaxDimens || new Date().getFullYear()) + 1;
  if (!pcEstado.ano) pcEstado.ano = anoPadrao;
  const anos = [];
  for (let a = meta.anoMinDimens || anoPadrao - 1; a <= anoPadrao; a++) anos.push(a);

  window.planilhaPendente = () => sujo;

  async function carregar() { dados = await Api.get('/api/parametros-calculados'); }
  await carregar();
  const infoGrupo = dados.grupos.find(g => g.nome === grupo);
  if (!infoGrupo) {
    container.innerHTML = `<div class="empty-state">O bloco "${escapeHtml(grupo)}" não existe mais. <a href="#parametros">Voltar aos blocos</a></div>`;
    return;
  }

  container.innerHTML = `
    <div class="pcg-cab">
      <span class="cfg-card-icone">${Icon(pcIconeGrupo(grupo), { size: 20 })}</span>
      <div><h2 class="pcg-titulo">${escapeHtml(grupo)}</h2><p class="small pcg-desc">${escapeHtml(infoGrupo.descricao || '')}</p></div>
    </div>
    <div class="pc">
      <aside class="pc-lista">
        <button class="primary" id="pc-novo" type="button">${Icon('plus')} Novo parâmetro</button>
        <ul class="pc-itens" id="pc-itens"></ul>
      </aside>
      <section class="pc-editor" id="pc-editor"></section>
    </div>`;
  applyIcons(container);
  const $ = (s) => container.querySelector(s);

  const nomeEtapa = (e) => Formulas.ETAPAS[e]?.rotulo || e;
  const porCodigo = () => new Map(dados.parametros.map(p => [p.codigo, p]));
  const doGrupo = () => dados.parametros.filter(p => (p.grupo || 'Personalizados') === grupo);

  function desenharLista() {
    const sel = rascunho ? (rascunho.codigo || '__novo__') : null;
    const lista = doGrupo();
    $('#pc-itens').innerHTML = (lista.map(p => `
      <li><button type="button" class="pc-item${p.codigo === sel ? ' ativo' : ''}" data-cod="${escapeHtml(p.codigo)}">
        <span class="pc-item-nome">${escapeHtml(p.nome)}</span>
        <span class="pc-item-meta">${escapeHtml(nomeEtapa(p.etapa))}
          ${p.erro ? '<span class="pc-tag pc-tag-erro">Erro</span>' : ''}
          ${p.alterado ? '<span class="pc-tag pc-tag-alt">Alterada</span>' : ''}
          ${!p.padrao ? '<span class="pc-tag pc-tag-novo">Criado</span>' : ''}</span>
      </button></li>`).join('')
      + (sel === '__novo__' ? `<li><button type="button" class="pc-item ativo"><span class="pc-item-nome">${escapeHtml(rascunho.nome || 'Novo parâmetro')}</span><span class="pc-item-meta"><span class="pc-tag pc-tag-sujo">Não salvo</span></span></button></li>` : ''))
      || '<li class="small pc-lista-vazia">Nenhum parâmetro neste bloco.</li>';
    $('#pc-itens').querySelectorAll('.pc-item[data-cod]').forEach(b => { b.onclick = () => selecionar(b.dataset.cod); });
  }

  function podeSair() {
    return !sujo || confirm('Há alterações não salvas neste parâmetro. Descartá-las?');
  }

  function selecionar(codigo, perguntar = true) {
    if (perguntar && !podeSair()) return;
    const p = porCodigo().get(codigo);
    if (!p) return;
    if ((p.grupo || 'Personalizados') !== grupo) {
      sujo = false;
      pcEstado.selecionado = codigo;
      location.hash = pcLinkGrupo(p.grupo || 'Personalizados');
      return;
    }
    pcEstado.selecionado = codigo;
    rascunho = { codigo: p.codigo, nome: p.nome, formato: p.formato || 'number', descricao: p.descricao || '',
                 blocos: (p.blocos || []).map(b => ({ ...b })), etapa: p.etapa, padrao: p.padrao, alterado: p.alterado };
    cursor = rascunho.blocos.length;
    sujo = false;
    desenharLista();
    desenharEditor();
  }

  function novo() {
    if (!podeSair()) return;
    pcEstado.selecionado = null;
    rascunho = { codigo: null, nome: '', formato: 'number', descricao: '', blocos: [], etapa: 'resultado', padrao: false };
    cursor = 0;
    sujo = false;
    desenharLista();
    desenharEditor();
    $('#pc-nome')?.focus();
  }

  // ---------- validação (mesma regra que o servidor aplica ao salvar) ----------
  function registroRascunho() {
    return { codigo: rascunho.codigo || '__novo__', nome: rascunho.nome || 'Novo parâmetro', grupo,
             etapa: rascunho.etapa, formato: rascunho.formato, formula: JSON.stringify(rascunho.blocos), ordem: 1e9 };
  }

  function validar() {
    if (!rascunho.blocos.length) return { ok: false, msg: 'Monte a fórmula clicando nos blocos abaixo.', pos: null, vazio: true };
    try { Formulas.analisar(rascunho.blocos); } catch (e) { return { ok: false, msg: e.message, pos: e.pos ?? null }; }
    const lista = dados.parametros.filter(p => p.codigo !== rascunho.codigo).map(p => ({ ...p }));
    lista.push(registroRascunho());
    const { erros } = Formulas.validarConjunto(lista);
    const meu = erros[registroRascunho().codigo];
    if (meu) return { ok: false, msg: meu, pos: null };
    const outros = Object.entries(erros).filter(([c]) => c !== registroRascunho().codigo && !dados.parametros.find(p => p.codigo === c)?.erro);
    if (outros.length) return { ok: false, msg: 'Isso quebraria: ' + outros.map(([c, m]) => `${lista.find(x => x.codigo === c)?.nome}: ${m}`).join(' | '), pos: null };
    return { ok: true };
  }

  // Parâmetros que dependem (direta ou indiretamente) do atual: não podem ser
  // usados na fórmula dele (seria referência circular).
  function dependentesDe(codigo) {
    const fora = new Set();
    if (!codigo) return fora;
    let mudou = true;
    while (mudou) {
      mudou = false;
      for (const p of dados.parametros) {
        if (fora.has(p.codigo) || p.codigo === codigo) continue;
        const refs = Formulas.refsDe(p.formula);
        if (refs.has(codigo) || [...refs].some(r => fora.has(r))) { fora.add(p.codigo); mudou = true; }
      }
    }
    return fora;
  }

  function nomesAtuais() {
    const m = Formulas.nomesConhecidos();
    for (const p of dados.parametros) m.set(p.codigo, p.nome);
    return m;
  }

  // ---------- editor ----------
  function desenharEditor() {
    const ed = $('#pc-editor');
    if (!rascunho) {
      ed.innerHTML = `<div class="pc-vazio">
        <h2>${escapeHtml(grupo)}</h2>
        <p>Este bloco ainda não tem parâmetros. Clique em <strong>Novo parâmetro</strong> para criar o primeiro; os parâmetros criados viram colunas do Analítico.</p>
        <p class="small">Uma alteração salva vale na hora para todo o sistema: Painel, Analítico, Cadastros e Versões (fica no Histórico de Alterações).</p>
      </div>`;
      return;
    }
    const p = rascunho;
    const usa = [...(() => { try { return Formulas.referencias(Formulas.analisar(p.blocos)); } catch (_) { return new Set(); } })()];
    const nomes = nomesAtuais();
    const usadoPor = p.codigo ? dados.parametros.filter(x => Formulas.refsDe(x.formula).has(p.codigo)) : [];
    const botao = (k, v, cls, titulo) => `<button type="button" class="pc-b ${cls}" data-k="${k}" ${v != null ? `data-v="${escapeHtml(v)}"` : ''} ${titulo ? `title="${escapeHtml(titulo)}"` : ''}>${escapeHtml(Formulas.rotuloBloco(v != null ? { k, v } : { k }, new Map()))}</button>`;
    ed.innerHTML = `
      <header class="pc-ed-cab">
        <div class="pc-ed-linha1">
          <input id="pc-nome" class="pc-nome" type="text" value="${escapeHtml(p.nome)}" placeholder="Nome do parâmetro (ex.: Receita por PA)" maxlength="80" aria-label="Nome do parâmetro">
          <div class="pc-acoes">
            ${p.padrao && p.codigo ? `<button type="button" id="pc-restaurar" title="Volta nome, descrição, formato e fórmula ao padrão do sistema">${Icon('rotate-ccw')} Restaurar padrão</button>` : ''}
            ${!p.padrao && p.codigo ? `<button type="button" class="danger" id="pc-excluir">${Icon('trash-2')} Excluir</button>` : ''}
            <button type="button" id="pc-descartar" ${sujo ? '' : 'disabled'}>Descartar</button>
            <button type="button" class="primary" id="pc-salvar">${Icon('save')} Salvar</button>
          </div>
        </div>
        <div class="pc-ed-meta">
          ${p.codigo ? `<span>Código <code>${escapeHtml(p.codigo)}</code></span>` : '<span>Código gerado ao salvar</span>'}
          <span title="${escapeHtml(Formulas.ETAPAS[p.etapa]?.ajuda || '')}">Etapa <strong>${escapeHtml(nomeEtapa(p.etapa))}</strong></span>
          ${p.padrao ? '<span class="pc-tag">Regra do sistema</span>' : '<span class="pc-tag pc-tag-novo">Criado pelo usuário</span>'}
          ${p.alterado ? '<span class="pc-tag pc-tag-alt">Alterada</span>' : ''}
          <span id="pc-sujo" class="pc-tag pc-tag-sujo" ${sujo ? '' : 'hidden'}>Não salvo</span>
        </div>
        <div class="pc-campos">
          <label class="pc-campo"><span class="pc-rot">Descrição</span>
            <input id="pc-desc" type="text" value="${escapeHtml(p.descricao || '')}" placeholder="O que este parâmetro calcula" maxlength="240"></label>
          <label class="pc-campo"><span class="pc-rot">Formato do resultado</span>
            <select id="pc-formato">${Formulas.FORMATOS.map(f => `<option value="${f.v}" ${f.v === p.formato ? 'selected' : ''}>${f.rotulo}</option>`).join('')}</select></label>
        </div>
      </header>

      <section class="pc-montador" aria-label="Fórmula">
        <div class="pc-formula-cab">
          <span class="pc-rot">Fórmula</span>
          <div class="pc-formula-barra">
            <button type="button" class="icon-btn" id="pc-esq" title="Cursor para a esquerda (←)" aria-label="Cursor para a esquerda">${Icon('arrow-left', { size: 15 })}</button>
            <button type="button" class="icon-btn" id="pc-dir" title="Cursor para a direita (→)" aria-label="Cursor para a direita">${Icon('arrow-right', { size: 15 })}</button>
            <button type="button" class="pc-mini" id="pc-apagar" title="Apagar o bloco antes do cursor (Backspace)">${Icon('delete', { size: 15 })} Apagar</button>
            <button type="button" class="pc-mini" id="pc-limpar" title="Apagar a fórmula inteira">Limpar</button>
          </div>
        </div>
        <div class="pc-formula" id="pc-formula" tabindex="0" role="textbox" aria-label="Fórmula. Setas movem o cursor, Backspace apaga."></div>
        <div class="pc-formula-pe">
          <span class="pc-status" id="pc-status"></span>
          <span class="pc-texto" id="pc-texto"></span>
        </div>

        <div class="pc-teclado">
          <div class="pc-grupo-b"><span class="pc-rot">Operadores</span>
            <div class="pc-botoes">${[['op', '+'], ['op', '-'], ['op', '*'], ['op', '/'], ['op', '^'], ['('], [')'], [';']].map(([k, v]) => botao(k, v, 'pc-b-op', k === ';' ? 'Separa os argumentos de uma função' : '')).join('')}</div></div>
          <div class="pc-grupo-b"><span class="pc-rot">Comparação</span>
            <div class="pc-botoes">${['=', '<>', '>', '<', '>=', '<='].map(v => botao('cmp', v, 'pc-b-op')).join('')}</div></div>
          <div class="pc-grupo-b pc-grupo-fn"><span class="pc-rot">Funções</span>
            <div class="pc-botoes">${Object.entries(Formulas.FUNCOES).map(([k, f]) => `<button type="button" class="pc-b pc-b-fn" data-k="fn" data-v="${k}" title="${escapeHtml(f.ajuda)}">${escapeHtml(f.rotulo)}</button>`).join('')}</div></div>
        </div>

        <div class="pc-paletas">
          <div class="pc-pal pc-pal-vars">
            <div class="pc-pal-cab"><span class="pc-rot">Variáveis e parâmetros</span>
              <div class="search-input"><span data-icon="search"></span><input type="text" id="pc-var-busca" placeholder="Buscar…" aria-label="Buscar variável"></div></div>
            <div class="pc-vars" id="pc-vars"></div>
          </div>
          <div class="pc-pal pc-pal-valores">
            <span class="pc-rot">Valores fixos</span>
            <div class="pc-campo"><span class="small">Número</span>
              <div class="pc-linha"><input type="text" inputmode="decimal" id="pc-num" placeholder="ex.: 1,06" aria-label="Número"><button type="button" id="pc-num-ok">Inserir</button></div></div>
            <div class="pc-campo"><span class="small">Texto</span>
              <div class="pc-linha"><select id="pc-txt" aria-label="Texto">
                <optgroup label="Tipo de faturamento">${dados.tiposFaturamento.map(t => `<option>${escapeHtml(t)}</option>`).join('')}</optgroup>
                <optgroup label="Tipo escala"><option>5x2</option><option>6x1</option></optgroup>
                <optgroup label="Tipo de linha"><option>REAL</option><option>PROJETADO</option></optgroup>
              </select><button type="button" id="pc-txt-ok">Inserir</button></div></div>
            <button type="button" class="pc-b pc-b-vazio" data-k="vazio" title="Valor em branco">VAZIO <span class="small">(em branco)</span></button>
          </div>
        </div>
      </section>

      <section class="pc-rodape">
        <div class="pc-relacoes small">
          <div><span class="pc-rot">Usa</span> ${usa.length ? usa.map(c => `<span class="pc-ref">${escapeHtml(nomes.get(c) || c)}</span>`).join(' ') : '—'}</div>
          <div><span class="pc-rot">Usado por</span> ${usadoPor.length ? usadoPor.map(x => `<a href="#" class="pc-ref pc-ref-link" data-cod="${escapeHtml(x.codigo)}">${escapeHtml(x.nome)}</a>`).join(' ') : '—'}</div>
        </div>
        <div class="pc-previa">
          <div class="pc-previa-cab">
            <h4>Prévia do impacto</h4>
            <label class="small">Ano <select id="pc-ano">${anos.map(a => `<option ${a === pcEstado.ano ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
          </div>
          <div id="pc-previa-corpo" class="small">—</div>
        </div>
      </section>`;
    applyIcons(ed);
    ligarEditor();
    desenharFormula();
    desenharVars();
  }

  function marcarSujo() {
    sujo = true;
    const s = $('#pc-sujo'); if (s) s.hidden = false;
    const d = $('#pc-descartar'); if (d) d.disabled = false;
  }

  function desenharFormula() {
    const box = $('#pc-formula');
    if (!box) return;
    const nomes = nomesAtuais();
    const v = validar();
    const params = new Set(dados.parametros.map(p => p.codigo));
    const partes = [];
    rascunho.blocos.forEach((b, i) => {
      if (i === cursor) partes.push('<span class="pc-cursor" aria-hidden="true"></span>');
      const tipo = b.k === 'var' ? (params.has(b.v) ? 'param' : 'var') : b.k === 'fn' ? 'fn' : (b.k === 'num' || b.k === 'txt' || b.k === 'vazio') ? 'val' : 'op';
      partes.push(`<span class="pc-chip pc-chip-${tipo}${v.pos === i ? ' pc-chip-erro' : ''}" data-i="${i}" title="Clique para pôr o cursor antes ou depois deste bloco">${escapeHtml(Formulas.rotuloBloco(b, nomes))}</span>`);
    });
    if (cursor >= rascunho.blocos.length) partes.push('<span class="pc-cursor" aria-hidden="true"></span>');
    box.innerHTML = partes.join('') || '<span class="pc-placeholder">Fórmula vazia — clique nas variáveis, operadores e funções abaixo</span><span class="pc-cursor" aria-hidden="true"></span>';
    box.querySelectorAll('.pc-chip').forEach(ch => {
      ch.onclick = (e) => {
        e.stopPropagation();
        const i = Number(ch.dataset.i);
        const r = ch.getBoundingClientRect();
        cursor = (e.clientX < r.left + r.width / 2) ? i : i + 1;
        desenharFormula();
        box.focus();
      };
    });
    const st = $('#pc-status');
    st.className = 'pc-status ' + (v.ok ? 'ok' : v.vazio ? '' : 'erro');
    st.innerHTML = v.ok ? `${Icon('circle-check', { size: 15 })} Fórmula válida` : v.vazio ? escapeHtml(v.msg) : `${Icon('circle-alert', { size: 15 })} ${escapeHtml(v.msg)}`;
    $('#pc-texto').textContent = rascunho.blocos.length ? '= ' + Formulas.blocosParaTexto(rascunho.blocos, nomes) : '';
    $('#pc-salvar').disabled = !v.ok;
    agendarPrevia(v.ok);
  }

  function desenharVars() {
    const alvo = $('#pc-vars');
    if (!alvo) return;
    const busca = ($('#pc-var-busca').value || '').trim().toLowerCase();
    const bate = (n) => !busca || n.toLowerCase().includes(busca);
    const cats = new Map();
    for (const v of Formulas.VARIAVEIS[rascunho.etapa] || []) {
      if (!bate(v.nome)) continue;
      if (!cats.has(v.categoria)) cats.set(v.categoria, []);
      cats.get(v.categoria).push({ codigo: v.codigo, nome: v.nome, ajuda: v.ajuda, tipo: 'var', txt: v.tipo === 'txt' });
    }
    const fora = dependentesDe(rascunho.codigo);
    for (const p of dados.parametros) {
      if (p.etapa !== rascunho.etapa || p.codigo === rascunho.codigo || fora.has(p.codigo) || !bate(p.nome)) continue;
      const cat = 'Parâmetros · ' + (p.grupo || 'Personalizados');
      if (!cats.has(cat)) cats.set(cat, []);
      cats.get(cat).push({ codigo: p.codigo, nome: p.nome, ajuda: p.descricao, tipo: 'param' });
    }
    alvo.innerHTML = [...cats.entries()].map(([c, l]) => `
      <div class="pc-var-bloco">
        <div class="pc-var-cat">${escapeHtml(c)}</div>
        <div class="pc-var-itens">${l.map(v => `<button type="button" class="pc-var pc-var-${v.tipo}" data-v="${escapeHtml(v.codigo)}" title="${escapeHtml(v.ajuda || '')}">${escapeHtml(v.nome)}${v.txt ? ' <small>texto</small>' : ''}</button>`).join('')}</div>
      </div>`).join('')
      || '<div class="small">Nada encontrado.</div>';
    alvo.querySelectorAll('.pc-var').forEach(b => { b.onclick = () => inserir({ k: 'var', v: b.dataset.v }); });
  }

  function inserir(bloco) {
    rascunho.blocos.splice(cursor, 0, bloco);
    cursor++;
    marcarSujo();
    desenharFormula();
  }

  function apagar(dir = -1) {
    if (dir < 0 && cursor > 0) { rascunho.blocos.splice(cursor - 1, 1); cursor--; }
    else if (dir > 0 && cursor < rascunho.blocos.length) rascunho.blocos.splice(cursor, 1);
    else return;
    marcarSujo();
    desenharFormula();
  }

  function ligarEditor() {
    $('#pc-nome').oninput = (e) => { rascunho.nome = e.target.value; marcarSujo(); if (!rascunho.codigo) desenharLista(); };
    $('#pc-desc').oninput = (e) => { rascunho.descricao = e.target.value; marcarSujo(); };
    $('#pc-formato').onchange = (e) => { rascunho.formato = e.target.value; marcarSujo(); agendarPrevia(validar().ok); };
    $('#pc-var-busca').oninput = desenharVars;
    $('#pc-esq').onclick = () => { cursor = Math.max(0, cursor - 1); desenharFormula(); };
    $('#pc-dir').onclick = () => { cursor = Math.min(rascunho.blocos.length, cursor + 1); desenharFormula(); };
    $('#pc-apagar').onclick = () => apagar(-1);
    $('#pc-limpar').onclick = () => { if (!rascunho.blocos.length) return; rascunho.blocos = []; cursor = 0; marcarSujo(); desenharFormula(); };
    const box = $('#pc-formula');
    box.onclick = () => { cursor = rascunho.blocos.length; desenharFormula(); box.focus(); };
    box.onkeydown = (e) => {
      if (e.key === 'Backspace') { e.preventDefault(); apagar(-1); }
      else if (e.key === 'Delete') { e.preventDefault(); apagar(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); cursor = Math.max(0, cursor - 1); desenharFormula(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); cursor = Math.min(rascunho.blocos.length, cursor + 1); desenharFormula(); }
      else if (e.key === 'Home') { e.preventDefault(); cursor = 0; desenharFormula(); }
      else if (e.key === 'End') { e.preventDefault(); cursor = rascunho.blocos.length; desenharFormula(); }
    };
    $('#pc-editor').querySelectorAll('.pc-b').forEach(b => {
      b.onclick = () => {
        const k = b.dataset.k;
        inserir(b.dataset.v != null ? { k, v: b.dataset.v } : { k });
      };
    });
    const inserirNumero = () => {
      const t = $('#pc-num').value.trim().replace(/\./g, '').replace(',', '.');
      const n = Number(t);
      if (!t || !Number.isFinite(n)) { toast('Digite um número válido (ex.: 1,06).', true); return; }
      inserir({ k: 'num', v: n });
      $('#pc-num').value = '';
    };
    $('#pc-num-ok').onclick = inserirNumero;
    $('#pc-num').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); inserirNumero(); } };
    $('#pc-txt-ok').onclick = () => inserir({ k: 'txt', v: $('#pc-txt').value });
    $('#pc-salvar').onclick = salvar;
    $('#pc-descartar').onclick = () => {
      sujo = false;
      if (rascunho.codigo) selecionar(rascunho.codigo, false);
      else { rascunho = null; const l = doGrupo(); if (l.length) selecionar(l[0].codigo, false); else { desenharLista(); desenharEditor(); } }
    };
    if ($('#pc-restaurar')) $('#pc-restaurar').onclick = restaurar;
    if ($('#pc-excluir')) $('#pc-excluir').onclick = excluir;
    $('#pc-ano').onchange = (e) => { pcEstado.ano = Number(e.target.value); agendarPrevia(validar().ok, 0); };
    $('#pc-editor').querySelectorAll('.pc-ref-link').forEach(a => { a.onclick = (e) => { e.preventDefault(); selecionar(a.dataset.cod); }; });
  }

  // ---------- prévia ----------
  function agendarPrevia(valida, atraso = 500) {
    clearTimeout(previaTimer);
    const corpo = $('#pc-previa-corpo');
    if (!corpo) return;
    if (!valida) { corpo.innerHTML = '<span class="small">A prévia aparece quando a fórmula estiver válida.</span>'; return; }
    corpo.innerHTML = '<span class="small">Calculando…</span>';
    const seq = ++previaSeq;
    previaTimer = setTimeout(async () => {
      try {
        const reg = { codigo: rascunho.codigo, nome: rascunho.nome || 'Novo parâmetro', grupo, formato: rascunho.formato,
                      descricao: rascunho.descricao, blocos: rascunho.blocos };
        const r = await Api.post('/api/parametros-calculados/previa', { registro: reg, ano: pcEstado.ano });
        if (seq !== previaSeq) return;
        desenharPrevia(r);
      } catch (e) {
        if (seq === previaSeq) corpo.innerHTML = `<span class="pc-status erro">${escapeHtml(e.message)}</span>`;
      }
    }, atraso);
  }

  function desenharPrevia(r) {
    const corpo = $('#pc-previa-corpo');
    const rot = { receita_bruta: ['Receita Bruta', 'currency'], fte_financeiro: ['FTE Financeiro', 'number'], hc_dim: ['HC Dimensionado', 'number'] };
    const fmt = (v, f) => (v == null || (typeof v === 'number' && !Number.isFinite(v))) ? (v == null ? '—' : String(v)) : (typeof v === 'boolean' ? (v ? 'Sim' : 'Não') : Fmt.display(v, f));
    const dif = (a, b, f) => {
      const d = (b || 0) - (a || 0);
      if (Math.abs(d) < 1e-9) return '<span class="small">sem mudança</span>';
      return `<span class="${d > 0 ? 'delta-pos' : 'delta-neg'}">${d > 0 ? '+' : '−'}${escapeHtml(Fmt.display(Math.abs(d), f))}</span>`;
    };
    const fte = r.campo === 'fte_financeiro' && rascunho.etapa !== 'resultado';
    const fCampo = fte ? 'number' : (rascunho.formato || 'number');
    const fmtCampo = fCampo === 'bool' ? 'number' : fCampo;
    corpo.innerHTML = `
      <p>${r.novo ? `Parâmetro novo: vira a coluna <strong>${escapeHtml(rascunho.nome || 'Novo parâmetro')}</strong> do Analítico.` :
        r.linhasAlteradas ? `<strong>${r.linhasAlteradas}</strong> de ${r.linhasTotal} linhas do orçamento ${r.ano} mudam com esta fórmula.` :
        `Nenhuma linha do orçamento ${r.ano} muda em relação à fórmula salva.`}</p>
      <div class="pc-previa-tabs">
        <div><table class="grid pc-previa-tab">
          <thead><tr><th>Total ${r.ano}</th><th>Atual</th><th>Com esta fórmula</th><th>Diferença</th></tr></thead>
          <tbody>${r.totais.map(t => `<tr><td>${rot[t.campo][0]}</td><td>${escapeHtml(fmt(t.antes, rot[t.campo][1]))}</td><td>${escapeHtml(fmt(t.depois, rot[t.campo][1]))}</td><td>${dif(t.antes, t.depois, rot[t.campo][1])}</td></tr>`).join('')}</tbody>
        </table></div>
        <div><table class="grid pc-previa-tab pc-previa-amostra">
          <thead><tr><th>Operação</th><th>Filial</th><th>Mês</th><th>${fte ? 'FTE atual' : 'Atual'}</th><th>${fte ? 'FTE com esta fórmula' : 'Com esta fórmula'}</th></tr></thead>
          <tbody>${r.amostra.map(l => `<tr><td>${escapeHtml(l.operacao || '')}</td><td>${escapeHtml(l.filial || '')}</td><td>${escapeHtml(Fmt.mes(l.referencia))}</td><td>${escapeHtml(r.novo ? '—' : fmt(l.antes, fmtCampo))}</td><td>${escapeHtml(fmt(l.depois, fmtCampo))}</td></tr>`).join('')}</tbody>
        </table></div>
      </div>
      <p class="small">${r.linhasAlteradas ? 'As linhas que mais mudam.' : 'Amostra das primeiras linhas.'} Nada é gravado até você clicar em Salvar.</p>`;
  }

  // ---------- ações ----------
  async function salvar() {
    const v = validar();
    if (!v.ok) { toast(v.msg, true); return; }
    if (!rascunho.nome.trim()) { toast('Informe o nome do parâmetro.', true); $('#pc-nome').focus(); return; }
    try {
      const r = await Api.put('/api/parametros-calculados', {
        codigo: rascunho.codigo, nome: rascunho.nome, grupo, formato: rascunho.formato,
        descricao: rascunho.descricao, blocos: rascunho.blocos,
      });
      sujo = false;
      await carregar();
      toast('Parâmetro salvo. O orçamento já usa a nova fórmula.');
      selecionar(r.codigo, false);
    } catch (e) { toast(e.message, true); }
  }

  async function restaurar() {
    if (!confirm(`Restaurar "${rascunho.nome}" para a regra padrão do sistema?`)) return;
    try {
      await Api.post('/api/parametros-calculados/restaurar', { codigo: rascunho.codigo });
      sujo = false;
      await carregar();
      toast('Regra padrão restaurada.');
      selecionar(rascunho.codigo, false);
    } catch (e) { toast(e.message, true); }
  }

  async function excluir() {
    if (!confirm(`Excluir o parâmetro "${rascunho.nome}"? A coluna sai do Analítico.`)) return;
    try {
      await Api.del('/api/parametros-calculados', { codigo: rascunho.codigo });
      sujo = false;
      rascunho = null;
      pcEstado.selecionado = null;
      await carregar();
      toast('Parâmetro excluído.');
      const l = doGrupo();
      if (l.length) selecionar(l[0].codigo, false); else { desenharLista(); desenharEditor(); }
    } catch (e) { toast(e.message, true); }
  }

  $('#pc-novo').onclick = novo;

  const inicial = pcEstado.selecionado && porCodigo().get(pcEstado.selecionado);
  if (inicial && (inicial.grupo || 'Personalizados') === grupo) selecionar(inicial.codigo, false);
  else if (doGrupo().length) selecionar(doGrupo()[0].codigo, false);
  else { desenharLista(); desenharEditor(); }
}
