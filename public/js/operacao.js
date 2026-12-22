// ===================================================================
// Cadastros (Premissas) por operação.
//
// #cadastro            -> cards com todas as operações (grade de 3 colunas)
// #cadastro?op=<nome>  -> tela da operação, em três sessões, uma abaixo da outra:
//                         1. Faturamento (formulário por filial)
//                         2. Dimensionamento (um bloco por mês real, com
//                            Novo / Editar / Excluir)
//                         3. Indicadores (cadastros mensais em sequência —
//                            planilha.js, modo operação)
//
// Os formulários seguem um padrão único (psFormulario): rótulo, campo com
// unidade, ajuda, erro; campos calculados aparecem só para leitura.
// ===================================================================

const OP_MESES_EXTENSO = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
function opMesExtenso(ref) {
  const [y, m] = String(ref).split('-');
  return `${OP_MESES_EXTENSO[Number(m) - 1]} de ${y}`;
}

function opHash(op) {
  if (!op) return '#cadastro';
  return '#cadastro?' + new URLSearchParams({ op }).toString();
}

function opParams() {
  return new URLSearchParams(location.hash.split('?')[1] || '');
}

// Operação -> { filiais, escalas, centros: Map(cod -> {cod, desc}) } a partir
// do Cadastro Operações e da dimensão de Centro de Custo.
async function opDadosCadastro() {
  const ops = await Api.get('/api/flat/cadastro_operacoes');
  const ccs = await Api.get('/api/flat/d_centro_custo');
  const descCc = new Map(ccs.map(c => [String(c.cod_centro_de_custo), c.desc_centro_de_custo]));
  const porOp = new Map();
  for (const r of ops) {
    if (!r.operacao) continue;
    if (!porOp.has(r.operacao)) porOp.set(r.operacao, { filiais: [], escalas: new Set(), centros: new Map() });
    const d = porOp.get(r.operacao);
    if (r.filial && !d.filiais.includes(r.filial)) d.filiais.push(r.filial);
    if (r.tipo_escala) d.escalas.add(r.tipo_escala);
    if (r.cod_centro_de_custo != null && r.cod_centro_de_custo !== '') {
      const cod = String(r.cod_centro_de_custo);
      d.centros.set(cod, { cod, desc: descCc.get(cod) || '' });
    }
  }
  return porOp;
}

function opCentrosHtml(d) {
  const centros = d ? [...d.centros.values()] : [];
  if (!centros.length) return '<span class="op-vazio">Sem centro de custo</span>';
  return centros.map(c => `<span class="op-cc"><strong>${escapeHtml(c.cod)}</strong>${c.desc ? ' · ' + escapeHtml(c.desc) : ''}</span>`).join('');
}

// ---------- entrada: decide a tela pelo hash ----------

async function renderCadastroPremissas(container, meta) {
  const p = opParams();
  const op = p.get('op');
  if (!op) return renderOperacoesCards(container, meta);
  if (!meta.operacoes.includes(op)) {
    container.innerHTML = `<div class="empty-state">Operação "${escapeHtml(op)}" não está no Cadastro Operações. <a href="#cadastro">Voltar às operações</a></div>`;
    return;
  }
  await renderOperacaoConfig(container, meta, op);
  // Link antigo (…&etapa=indicadores): abre já na sessão de Indicadores.
  if (p.get('etapa') === 'indicadores') container.querySelector('#s-ind')?.scrollIntoView({ block: 'start' });
}

// ---------- 1) cards ----------

async function renderOperacoesCards(container, meta) {
  const dados = await opDadosCadastro();
  const premissas = await Api.get('/api/raw/tb_premissas_dimens');
  const unitarios = await Api.get('/api/raw/tb_unitarios');
  const comDimens = new Set(premissas.filter(r => (r.volume ?? 0) !== 0 || (r.hc_contratado ?? 0) !== 0).map(r => r.nom_operacao));
  const comUnit = new Set(unitarios.filter(r => r.unitario_g3 != null && r.tipo_faturamento).map(r => r.operacao));

  container.innerHTML = `
    <div class="op-home">
      <div class="op-home-bar">
        <div class="search-input op-busca"><span data-icon="search"></span><input type="text" id="op-busca" placeholder="Buscar operação…" aria-label="Buscar operação"></div>
        <span class="small" id="op-total"></span>
        <span class="ps-spacer"></span>
        <a class="btn-link" href="#cadastro:dimensionamento" title="Todas as operações numa planilha por indicador (útil para importar em lote)">${Icon('table')} Planilha de todas as operações</a>
      </div>
      <div class="op-cards" id="op-cards"></div>
    </div>`;
  applyIcons(container);
  const $ = (s) => container.querySelector(s);

  // Busca só pelo nome da operação; todas as operações numa grade de 3 colunas.
  function desenhar(busca) {
    const b = busca.trim().toLowerCase();
    const lista = meta.operacoes.filter(op => !b || op.toLowerCase().includes(b));
    $('#op-total').textContent = `${lista.length} operação(ões)`;
    $('#op-cards').innerHTML = lista.length ? lista.map(op => {
      const d = dados.get(op);
      const okD = comDimens.has(op);
      const okF = comUnit.has(op);
      return `<a class="op-card" href="${opHash(op)}">
        <span class="op-card-nome">${escapeHtml(op)}</span>
        <span class="op-card-rotulo">Centro de custo</span>
        <span class="op-card-ccs">${opCentrosHtml(d)}</span>
        <span class="op-card-filiais">${d ? d.filiais.map(f => `<span class="op-chip">${escapeHtml(f)}</span>`).join('') : ''}${d && d.escalas.size ? `<span class="op-chip op-chip-escala">Escala ${escapeHtml([...d.escalas].join(', '))}</span>` : ''}</span>
        <span class="op-card-status">
          <span class="op-st ${okF ? 'op-st-ok' : 'op-st-pend'}">${Icon(okF ? 'circle-check' : 'circle-alert')} Faturamento</span>
          <span class="op-st ${okD ? 'op-st-ok' : 'op-st-pend'}">${Icon(okD ? 'circle-check' : 'circle-alert')} Dimensionamento</span>
        </span>
        <span class="op-card-cta">Configurar ${Icon('arrow-right')}</span>
      </a>`;
    }).join('') : '<div class="empty-state">Nenhuma operação encontrada.</div>';
    applyIcons($('#op-cards'));
  }

  $('#op-busca').oninput = (e) => desenhar(e.target.value);
  desenhar('');
}

// ---------- padrão de formulário ----------

// campos: [{ key, label, format, decimals, unidade, ajuda, options,
//            calc: (valores) => número (campo calculado, só leitura),
//            depende: (valores) => bool (habilita o campo),
//            dependeAjuda: texto quando desabilitado }]
// opts.editavel (padrão true): false mostra os valores só para leitura.
// Devolve { el, valores(), alterados(), sujo(), invalidos(), setEditavel(b) }.
function psFormulario(campos, valoresIniciais, onChange, opts = {}) {
  const orig = { ...valoresIniciais };
  let editavel = opts.editavel !== false;
  const bloqueados = new Set(); // campos desabilitados por dependência
  const el = document.createElement('div');
  el.className = 'pf-grid';
  const uid = Math.random().toString(36).slice(2, 8);
  const idDe = (c) => `pf-${uid}-${c.key}`;
  el.innerHTML = campos.map(c => {
    const unidade = c.unidade ?? psUnidade(c);
    let ctrl;
    if (c.calc) {
      ctrl = `<output class="pf-in pf-out" id="${idDe(c)}"></output>`;
    } else if (c.format === 'select') {
      ctrl = `<select class="pf-in" id="${idDe(c)}" data-k="${c.key}">${['', ...c.options].map(o => `<option value="${escapeHtml(o)}" ${o === (orig[c.key] ?? '') ? 'selected' : ''}>${escapeHtml(o || 'Selecione…')}</option>`).join('')}</select>`;
    } else {
      ctrl = `<input class="pf-in" id="${idDe(c)}" data-k="${c.key}" inputmode="decimal" autocomplete="off" value="${escapeHtml(psFormat(orig[c.key], c))}">`;
    }
    return `<div class="pf-field${c.calc ? ' pf-field-calc' : ''}" data-campo="${c.key}">
      <label class="pf-label" for="${idDe(c)}">${escapeHtml(c.label)}${c.calc ? ' <span class="pf-tag">calculado</span>' : ''}</label>
      <div class="pf-control">${ctrl}${unidade ? `<span class="pf-unit">${escapeHtml(unidade)}</span>` : ''}</div>
      <div class="pf-help small" data-help="${escapeHtml(c.ajuda || '')}">${escapeHtml(c.ajuda || '')}</div>
      <div class="pf-erro small" role="alert"></div>
    </div>`;
  }).join('');
  const ctrlDe = (c) => el.querySelector('#' + idDe(c));
  const campoDe = (c) => el.querySelector(`[data-campo="${c.key}"]`);

  function valores() {
    const v = { ...orig };
    for (const c of campos) {
      if (c.calc) continue;
      v[c.key] = bloqueados.has(c.key) ? null : psToRaw(ctrlDe(c).value, c);
    }
    return v;
  }
  function invalidos() {
    const v = valores();
    return campos.filter(c => !c.calc && typeof v[c.key] === 'number' && Number.isNaN(v[c.key])).map(c => c.label);
  }
  function igual(a, b) {
    if (a == null || a === '') return b == null || b === '';
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
    return a === b;
  }
  function alterados() {
    const v = valores();
    const out = {};
    for (const c of campos) if (!c.calc && !igual(v[c.key], orig[c.key] ?? null)) out[c.key] = v[c.key];
    return out;
  }
  function atualizar() {
    // 1º as dependências (usam os valores digitados), depois o resto.
    bloqueados.clear();
    const bruto = {};
    for (const c of campos) if (!c.calc) bruto[c.key] = psToRaw(ctrlDe(c).value, c);
    for (const c of campos) {
      if (!c.depende) continue;
      const ok = c.depende({ ...orig, ...bruto });
      if (!ok) bloqueados.add(c.key);
      const help = campoDe(c).querySelector('.pf-help');
      help.textContent = ok ? help.dataset.help : (c.dependeAjuda || help.dataset.help);
    }
    for (const c of campos) {
      if (c.calc) continue;
      const e = ctrlDe(c);
      if (e.tagName === 'SELECT') e.disabled = !editavel || bloqueados.has(c.key);
      else { e.readOnly = !editavel; e.disabled = editavel && bloqueados.has(c.key); }
    }
    el.classList.toggle('pf-leitura', !editavel);
    const v = valores();
    for (const c of campos) {
      const campo = campoDe(c);
      const e = ctrlDe(c);
      if (c.calc) {
        const r = c.calc(v);
        e.textContent = r == null || !Number.isFinite(r) ? '—' : psFormat(r, c);
        continue;
      }
      const x = v[c.key];
      const invalido = typeof x === 'number' && Number.isNaN(x);
      campo.classList.toggle('pf-invalid', invalido);
      campo.querySelector('.pf-erro').textContent = invalido ? `"${e.value}" não é um número.` : '';
      campo.classList.toggle('pf-dirty', !invalido && !igual(x, orig[c.key] ?? null));
    }
    if (onChange) onChange();
  }
  el.addEventListener('input', atualizar);
  el.addEventListener('change', atualizar);
  el.addEventListener('focusin', (e) => { if (e.target.tagName === 'INPUT' && !e.target.readOnly) e.target.select(); });
  atualizar();
  return {
    el, valores, alterados, invalidos,
    sujo: () => Object.keys(alterados()).length > 0,
    setEditavel(b) { editavel = b; atualizar(); },
  };
}

function opMinutagem(v) {
  const hcEf = v.hc_dimensionado ? v.hc_dimensionado * (1 - (v.pausa ?? 0)) : 0;
  if (!hcEf || v.volume == null || v.tma == null) return null;
  return (v.volume * v.tma) / 60 / hcEf;
}

const OP_CAMPOS_DIMENS = [
  { key: 'volume', label: 'Volume', format: 'number', decimals: 0, unidade: 'chamadas', ajuda: 'Volume do mês real.' },
  { key: 'tma', label: 'TMA', format: 'number', decimals: 2, unidade: 'seg', ajuda: 'Tempo médio de atendimento.' },
  { key: 'pausa', label: 'Pausa', format: 'percent', decimals: 2, ajuda: 'Percentual do tempo logado em pausa.' },
  { key: 'ocupacao', label: 'Ocupação', format: 'number', decimals: 4, ajuda: 'Fator de ocupação usado no faturamento por HC.' },
  { key: 'hc_dimensionado', label: 'HC Dimensionado', format: 'number', decimals: 1, unidade: 'HC', ajuda: 'Base da minutagem e da projeção de HC.' },
  { key: 'hc_contratado', label: 'HC Contratado', format: 'number', decimals: 1, unidade: 'HC', ajuda: 'Preenchido: congela o HC projetado neste valor.' },
  {
    key: 'ocupacao_garantia', label: 'Ocupação Garantia', format: 'percent', decimals: 2, ajuda: 'Garantia contratual de ocupação.',
    depende: (v) => v.hc_contratado != null && v.hc_contratado !== 0 && !Number.isNaN(v.hc_contratado),
    dependeAjuda: 'Disponível só quando há HC Contratado.',
  },
  { key: 'minutagem', label: 'Minutagem', format: 'number', decimals: 2, unidade: 'min/HC', calc: opMinutagem, ajuda: 'Volume × TMA ÷ 60 ÷ (HC Dimensionado × (1 − Pausa)). É a produtividade que o motor mantém ao projetar o HC dos meses seguintes.' },
];

const OP_CAMPOS_FAT = [
  { key: 'tipo_faturamento', label: 'Tipo de faturamento', format: 'select', get options() { return tiposFaturamentoAtuais(); }, ajuda: 'Define a fórmula da receita (Configurações › Parâmetros calculados).' },
  { key: 'unitario_g3', label: 'Unitário G3', format: 'currency', unidade: 'R$', ajuda: 'Preço unitário.' },
  { key: 'abandono', label: 'Abandono', format: 'percent', decimals: 2, ajuda: 'Descontado do volume faturado (Minutagem).' },
  { key: 'shortcalls', label: 'Shortcalls', format: 'percent', decimals: 2, ajuda: 'Descontado do volume faturado (Minutagem).' },
];

// Cabeçalho da operação: trilha, nome, centros de custo e atalhos das sessões.
function opCabecalho(op, d) {
  const sessoes = [
    { n: 1, label: 'Faturamento', secao: 's-fat' },
    { n: 2, label: 'Dimensionamento', secao: 's-dimens' },
    { n: 3, label: 'Indicadores', secao: 's-ind' },
  ];
  return `
    <nav class="op-trilha small" aria-label="Trilha"><a href="#cadastro">Operações</a> <span aria-hidden="true">/</span> <span>${escapeHtml(op)}</span></nav>
    <header class="op-cab">
      <div>
        <h2 class="op-cab-nome">${escapeHtml(op)}</h2>
        <div class="op-card-ccs">${opCentrosHtml(d)}</div>
      </div>
      <ol class="op-etapas" aria-label="Sessões">
        ${sessoes.map(e => `<li class="ativa"><button type="button" class="op-etapa" data-secao="${e.secao}"><span class="op-etapa-n">${e.n}</span>${escapeHtml(e.label)}</button></li>`).join('')}
      </ol>
    </header>`;
}

// ---------- 2) tela da operação ----------

async function renderOperacaoConfig(container, meta, op) {
  const dados = await opDadosCadastro();
  const d = dados.get(op);

  container.innerHTML = `
    <div class="op-cfg">
      ${opCabecalho(op, d)}
      <section class="pf-card" id="s-fat" aria-labelledby="t-fat" style="--g:${PS_GUIAS.receita.cor}">
        <div class="pf-card-cab">
          <div>
            <h3 id="t-fat"><span class="pf-num">1</span> Sessão de Faturamento</h3>
            <p class="small">Preço unitário por filial do Cadastro Operações. Valores fixos (não variam por mês).</p>
          </div>
        </div>
        <div id="ft-corpo"></div>
        <div class="pf-acoes">
          <span class="ps-spacer"></span>
          <button type="button" id="ft-desc">Descartar</button>
          <button type="button" class="primary" id="ft-salvar">${Icon('save')} Salvar faturamento</button>
        </div>
      </section>

      <section class="pf-card" id="s-dimens" aria-labelledby="t-dimens" style="--g:${PS_GUIAS.dimensionamento.cor}">
        <div class="pf-card-cab">
          <div>
            <h3 id="t-dimens"><span class="pf-num">2</span> Sessão de Dimensionamento</h3>
            <p class="small">Um registro por mês real, do mais antigo ao mais recente. Alimentam o cálculo de minutagem; os meses seguintes ao mês-base são projetados pelo motor.</p>
          </div>
          <button type="button" class="primary" id="dm-novo">${Icon('plus')} Novo</button>
        </div>
        <div class="dm-vig" id="dm-vig" role="group" aria-labelledby="dm-vig-rot">
          <span class="dm-vig-rot" id="dm-vig-rot">${Icon('calendar')} Vigência no orçamento</span>
          <label class="dm-vig-campo">Início <input type="month" id="dm-vig-ini"></label>
          <label class="dm-vig-campo">Fim <input type="month" id="dm-vig-fim"></label>
          <span class="small dm-vig-info" id="dm-vig-info"></span>
          <span class="ps-spacer"></span>
          <button type="button" id="dm-vig-desc">Descartar</button>
          <button type="button" class="primary" id="dm-vig-salvar">${Icon('save')} Salvar vigência</button>
        </div>
        <div id="dm-lista" class="dm-lista"></div>
        <details class="op-proj"><summary>Projeção do motor (somente leitura)</summary><div class="op-proj-tab" id="dm-proj-tab"></div></details>
      </section>

      <section class="pf-card pf-card-ind" id="s-ind" aria-labelledby="t-ind" style="--g:${PS_GUIAS.overstaff.cor}">
        <div class="pf-card-cab">
          <div>
            <h3 id="t-ind"><span class="pf-num">3</span> Sessão de Indicadores</h3>
            <p class="small">Premissas mensais em sequência. Salvar e avançar grava e passa para o próximo indicador.</p>
          </div>
          <div class="op-legenda-grupos small">${Object.keys(PS_GUIAS).filter(g => g !== 'dimensionamento').map(g => `<span style="--g:${PS_GUIAS[g].cor}"><i></i>${escapeHtml(PS_GUIAS[g].titulo)}</span>`).join('')}</div>
        </div>
        <div id="op-ind"></div>
      </section>
    </div>`;
  applyIcons(container);
  const $ = (s) => container.querySelector(s);
  container.querySelectorAll('[data-secao]').forEach(b => {
    b.onclick = () => container.querySelector('#' + b.dataset.secao).scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  const fat = await opSessaoFaturamento($, op, d);
  const dim = await opSessaoDimensionamento($, meta, op);
  await renderPlanilhaPage($('#op-ind'), meta, {
    operacao: op,
    onFim: () => { toast(`Indicadores de ${op} concluídos.`); location.hash = '#cadastro'; },
  });
  // A planilha registra a própria pendência; somam-se as dos formulários.
  const pendPlanilha = window.planilhaPendente;
  window.planilhaPendente = () => fat.sujo() || dim.sujo() || (pendPlanilha ? pendPlanilha() : false);
}

// Sessão 1: Faturamento — um bloco de formulário por filial do cadastro.
async function opSessaoFaturamento($, op, d) {
  const filiais = [...(d ? d.filiais : [])];
  const forms = [];
  function atualizarBotoes() {
    const sujo = forms.some(f => f.form.sujo());
    $('#ft-salvar').disabled = !sujo;
    $('#ft-desc').disabled = !sujo;
  }
  async function montar() {
    const unitarios = await Api.get('/api/raw/tb_unitarios');
    forms.length = 0;
    const corpo = $('#ft-corpo');
    corpo.innerHTML = filiais.length ? '' : '<div class="empty-state">Operação sem filial no Cadastro Operações.</div>';
    for (const f of filiais) {
      const atual = unitarios.find(u => u.operacao === op && u.filial === f) || null;
      const form = psFormulario(OP_CAMPOS_FAT, atual || {}, atualizarBotoes);
      const fs = document.createElement('fieldset');
      fs.className = 'pf-grupo';
      fs.innerHTML = `<legend>${escapeHtml(f)}</legend>`;
      fs.appendChild(form.el);
      corpo.appendChild(fs);
      forms.push({ filial: f, atual, form });
    }
    atualizarBotoes();
  }
  await montar();
  $('#ft-desc').onclick = montar;
  $('#ft-salvar').onclick = async () => {
    const inval = forms.flatMap(x => x.form.invalidos().map(l => `${x.filial}: ${l}`));
    if (inval.length) { toast(`Corrija: ${inval.join('; ')}.`, true); return; }
    try {
      let n = 0;
      for (const x of forms) {
        const mud = x.form.alterados();
        if (!Object.keys(mud).length) continue;
        if (x.atual) await Api.put('/api/flat/tb_unitarios', { ...x.atual, ...mud });
        else await Api.post('/api/flat/tb_unitarios', { filial: x.filial, operacao: op, unitario_g3: null, abandono: null, shortcalls: null, tipo_faturamento: null, ...mud });
        n++;
      }
      toast(`Faturamento salvo (${n} filial(is)).`);
      await montar();
    } catch (e) { toast('Erro ao salvar: ' + e.message, true); }
  };
  return { sujo: () => forms.some(f => f.form.sujo()) };
}

// Sessão 2: Dimensionamento — um bloco por mês real (do mais antigo ao mais
// recente), cada um com separador do mês e os botões Editar / Excluir; Novo
// acrescenta um bloco no fim, já em edição, copiando o último registro.
async function opSessaoDimensionamento($, meta, op) {
  const st = { ctx: null, registros: [], editando: null, form: null, novo: false };

  async function carregar() {
    st.ctx = await psContexto(meta);
    st.registros = st.ctx.premissas.filter(r => r.nom_operacao === op)
      .sort((a, b) => (a.referencia < b.referencia ? -1 : a.referencia > b.referencia ? 1 : String(a.tipo_dimens).localeCompare(String(b.tipo_dimens))));
    st.editando = null;
    st.form = null;
    st.novo = false;
    desenhar();
    desenharVigencia();
    await desenharProjecao();
  }

  // Vigência da operação no orçamento: só os meses entre início e fim entram
  // no Painel, no Analítico e nas versões (os meses reais anteriores seguem
  // servindo de base para a projeção).
  const vigGravada = () => st.ctx.vigenciaDe(op) || { inicio: null, fim: null };
  const vigSuja = () => {
    if (!st.ctx) return false;
    const v = vigGravada();
    return $('#dm-vig-ini').value !== (v.inicio || '').slice(0, 7) || $('#dm-vig-fim').value !== (v.fim || '').slice(0, 7);
  };
  function infoVigencia() {
    const ini = $('#dm-vig-ini').value, fim = $('#dm-vig-fim').value;
    let txt = '';
    if (ini && fim && ini <= fim) {
      const n = (Number(fim.slice(0, 4)) - Number(ini.slice(0, 4))) * 12 + Number(fim.slice(5, 7)) - Number(ini.slice(5, 7)) + 1;
      txt = `${n} ${n === 1 ? 'mês' : 'meses'} no orçamento`;
    } else if (ini && fim) {
      txt = 'O início precisa ser antes do fim.';
    }
    const propria = st.ctx.vigencias.lista.find(v => v.nom_operacao === op)?.propria;
    if (!propria && !vigSuja()) txt += (txt ? ' · ' : '') + 'usando a vigência padrão (salve para fixar)';
    $('#dm-vig-info').textContent = txt;
    const sujo = vigSuja();
    $('#dm-vig-salvar').disabled = !sujo;
    $('#dm-vig-desc').disabled = !sujo;
  }
  function desenharVigencia() {
    const v = vigGravada();
    $('#dm-vig-ini').value = (v.inicio || '').slice(0, 7);
    $('#dm-vig-fim').value = (v.fim || '').slice(0, 7);
    infoVigencia();
  }
  $('#dm-vig-ini').oninput = infoVigencia;
  $('#dm-vig-fim').oninput = infoVigencia;
  $('#dm-vig-ini').onchange = infoVigencia;
  $('#dm-vig-fim').onchange = infoVigencia;
  $('#dm-vig-desc').onclick = desenharVigencia;
  $('#dm-vig-salvar').onclick = async () => {
    const ini = $('#dm-vig-ini').value, fim = $('#dm-vig-fim').value;
    try {
      await Api.put('/api/vigencia', { nom_operacao: op, inicio: ini ? ini + '-01' : '', fim: fim ? fim + '-01' : '' });
      toast(`Vigência de ${op}: ${Fmt.mes(ini + '-01')} a ${Fmt.mes(fim + '-01')}.`);
      await carregar();
    } catch (e) { toast(e.message, true); }
  };

  function separador(r, acoes = '') {
    const base = r.referencia === st.ctx.mesBaseDe(op);
    return `<div class="dm-sep">
      <span class="dm-sep-linha" aria-hidden="true"></span>
      <h4 class="dm-sep-mes">${escapeHtml(opMesExtenso(r.referencia))}</h4>
      <span class="op-chip">${escapeHtml(r.tipo_dimens || '—')}</span>
      ${base ? '<span class="op-chip op-chip-escala">mês-base</span>' : ''}
      ${st.ctx.foraVigencia(op, r.referencia) ? '<span class="op-chip op-chip-fora" title="Serve de base para a projeção, mas não entra no orçamento">fora da vigência</span>' : ''}
      <span class="dm-sep-linha" aria-hidden="true"></span>
      ${acoes}
    </div>`;
  }

  function desenhar() {
    const lista = $('#dm-lista');
    lista.innerHTML = '';
    if (!st.registros.length && !st.novo) {
      lista.innerHTML = '<div class="empty-state">Esta operação ainda não tem Dimensionamento. Use <strong>Novo</strong> para criar o primeiro mês real.</div>';
    }
    const ocupado = st.editando != null || st.novo;
    st.registros.forEach((r, i) => {
      const emEdicao = st.editando === i;
      const bloco = document.createElement('article');
      bloco.className = 'dm-reg' + (emEdicao ? ' dm-editando' : '');
      bloco.setAttribute('aria-label', `Dimensionamento de ${opMesExtenso(r.referencia)}`);
      bloco.innerHTML = separador(r, emEdicao ? '' : `
        <span class="dm-sep-acoes">
          <button type="button" data-editar="${i}" ${ocupado ? 'disabled' : ''}>${Icon('pencil')} Editar</button>
          <button type="button" class="danger" data-excluir="${i}" ${ocupado ? 'disabled' : ''}>${Icon('trash-2')} Excluir</button>
        </span>`);
      const form = psFormulario(OP_CAMPOS_DIMENS, r, emEdicao ? atualizarAcoesEdicao : null, { editavel: emEdicao });
      bloco.appendChild(form.el);
      if (emEdicao) {
        st.form = form;
        const acoes = document.createElement('div');
        acoes.className = 'pf-acoes';
        acoes.innerHTML = `<span class="ps-spacer"></span><button type="button" data-cancelar>Cancelar</button><button type="button" class="primary" data-salvar>${Icon('save')} Salvar</button>`;
        bloco.appendChild(acoes);
      }
      lista.appendChild(bloco);
    });
    if (st.novo) lista.appendChild(blocoNovo());
    applyIcons(lista);
    $('#dm-novo').disabled = ocupado;
    atualizarAcoesEdicao();
  }

  function atualizarAcoesEdicao() {
    const b = $('#dm-lista [data-salvar]');
    if (b && st.form && st.editando != null) b.disabled = !st.form.sujo();
  }

  // Bloco "Novo": mês e tipo escolhidos pelo usuário; campos copiados do
  // último registro (ajuste e crie).
  function blocoNovo() {
    const ultimo = st.registros[st.registros.length - 1];
    const bloco = document.createElement('article');
    bloco.className = 'dm-reg dm-editando dm-novo';
    bloco.setAttribute('aria-label', 'Novo dimensionamento');
    const sugestao = (ultimo ? nextMonthStr(ultimo.referencia) : (st.ctx.mesBaseDe(op) || st.ctx.mesBase || st.ctx.months[0] || '')).slice(0, 7);
    bloco.innerHTML = `
      <div class="dm-sep">
        <span class="dm-sep-linha" aria-hidden="true"></span>
        <h4 class="dm-sep-mes" id="dm-novo-titulo"></h4>
        <span class="op-chip op-chip-escala">novo</span>
        <span class="dm-sep-linha" aria-hidden="true"></span>
      </div>
      <div class="dm-novo-chave">
        <label class="pf-mini" for="dm-novo-mes">Mês real <input type="month" id="dm-novo-mes" value="${sugestao}"></label>
        <label class="pf-mini" for="dm-novo-tipo">Tipo (TIPO_DIMENS)
          <input type="text" id="dm-novo-tipo" list="dm-novo-tipos" value="${escapeHtml(ultimo ? ultimo.tipo_dimens || '' : '')}" placeholder="ex: RECEPTIVO">
          <datalist id="dm-novo-tipos">${meta.tiposDimens.map(t => `<option value="${escapeHtml(t)}">`).join('')}</datalist>
        </label>
        <p class="small dm-novo-aviso" id="dm-novo-aviso" role="status"></p>
      </div>`;
    const base = {};
    OP_CAMPOS_DIMENS.forEach(c => { if (!c.calc) base[c.key] = ultimo ? ultimo[c.key] ?? null : null; });
    st.form = psFormulario(OP_CAMPOS_DIMENS, base, null, { editavel: true });
    bloco.appendChild(st.form.el);
    const acoes = document.createElement('div');
    acoes.className = 'pf-acoes';
    acoes.innerHTML = `<span class="ps-spacer"></span><button type="button" data-cancelar>Cancelar</button><button type="button" class="primary" data-criar>${Icon('check')} Criar</button>`;
    bloco.appendChild(acoes);
    const mesEl = bloco.querySelector('#dm-novo-mes');
    const avisoEl = bloco.querySelector('#dm-novo-aviso');
    function aviso() {
      const mes = mesEl.value ? `${mesEl.value}-01` : null;
      bloco.querySelector('#dm-novo-titulo').textContent = mes ? opMesExtenso(mes) : 'Novo mês';
      avisoEl.textContent = psAvisoMesBase(mes, st.ctx.mesBaseDe(op));
    }
    mesEl.oninput = aviso;
    aviso();
    setTimeout(() => mesEl.focus(), 0);
    return bloco;
  }

  $('#dm-novo').onclick = () => {
    if (st.editando != null || st.novo) return;
    st.novo = true;
    desenhar();
    $('#dm-lista .dm-novo').scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  $('#dm-lista').addEventListener('click', async (e) => {
    const bEditar = e.target.closest('[data-editar]');
    const bExcluir = e.target.closest('[data-excluir]');
    if (bEditar) {
      st.editando = Number(bEditar.dataset.editar);
      desenhar();
      $('#dm-lista .dm-editando input:not([readonly]):not([disabled])')?.focus();
      return;
    }
    if (e.target.closest('[data-cancelar]')) {
      if (st.editando != null && st.form && st.form.sujo()
          && !(await psConfirmar('Descartar as alterações deste mês?', { ok: 'Descartar', perigo: true }))) return;
      st.editando = null; st.novo = false; st.form = null;
      desenhar();
      return;
    }
    if (e.target.closest('[data-salvar]')) {
      const r = st.registros[st.editando];
      const inval = st.form.invalidos();
      if (inval.length) { toast(`Corrija: ${inval.join(', ')}.`, true); return; }
      const mud = st.form.alterados();
      if (!Object.keys(mud).length) return;
      const v = st.form.valores();
      if (!(v.hc_contratado != null && v.hc_contratado !== 0)) mud.ocupacao_garantia = null;
      try {
        await Api.put('/api/flat/tb_premissas_dimens', { ...r, ...mud });
        toast(`Dimensionamento de ${opMesExtenso(r.referencia)} salvo.`);
        await carregar();
      } catch (err) { toast('Erro ao salvar: ' + err.message, true); }
      return;
    }
    if (e.target.closest('[data-criar]')) {
      const mes = $('#dm-novo-mes').value;
      const tipo = $('#dm-novo-tipo').value.trim();
      if (!mes || !tipo) { toast('Informe o mês e o tipo.', true); return; }
      const referencia = `${mes}-01`;
      if (st.registros.some(r => r.referencia === referencia && r.tipo_dimens === tipo)) {
        toast(`Já existe dimensionamento de ${opMesExtenso(referencia)} (${tipo}) — use Editar.`, true);
        return;
      }
      const inval = st.form.invalidos();
      if (inval.length) { toast(`Corrija: ${inval.join(', ')}.`, true); return; }
      const v = st.form.valores();
      const novo = { referencia, tipo_dimens: tipo, nom_operacao: op };
      OP_CAMPOS_DIMENS.forEach(c => { if (!c.calc) novo[c.key] = v[c.key] ?? null; });
      if (!(novo.hc_contratado != null && novo.hc_contratado !== 0)) novo.ocupacao_garantia = null;
      try {
        await Api.post('/api/flat/tb_premissas_dimens', novo);
        toast(`Dimensionamento de ${opMesExtenso(referencia)} criado.`);
        await carregar();
      } catch (err) { toast('Erro ao criar: ' + err.message, true); }
      return;
    }
    if (bExcluir) {
      const r = st.registros[Number(bExcluir.dataset.excluir)];
      const base = r.referencia === st.ctx.mesBaseDe(op);
      const msg = `Excluir o dimensionamento de ${opMesExtenso(r.referencia)} (${r.tipo_dimens})?`
        + (base ? ' Este é o mês-base desta operação: a projeção dela passa a partir do mês real anterior. As demais operações não são afetadas.' : '');
      if (!(await psConfirmar(msg, { ok: 'Excluir', perigo: true }))) return;
      try {
        await Api.del('/api/flat/tb_premissas_dimens', r);
        toast(`Dimensionamento de ${opMesExtenso(r.referencia)} excluído.`);
        await carregar();
      } catch (err) { toast('Erro ao excluir: ' + err.message, true); }
    }
  });

  async function desenharProjecao() {
    const projecao = (await Api.get(`/api/projecao?ano=${st.ctx.anoProjecao}`)).filter(r => r.nom_operacao === op);
    const baseOp = st.ctx.mesBaseDe(op);
    const reais = st.registros.filter(r => !baseOp || r.referencia <= baseOp);
    const linhas = [...reais.map(r => ({ ...r, real: true, minutagem: opMinutagem(r) })), ...projecao];
    const fora = (r) => st.ctx.foraVigencia(op, r.referencia);
    const cols = [
      { key: 'volume', label: 'Volume', format: 'number', decimals: 0 },
      { key: 'tma', label: 'TMA', format: 'number', decimals: 1 },
      { key: 'pausa', label: 'Pausa %', format: 'percent', decimals: 1 },
      { key: 'hc_dimensionado', label: 'HC Dim.', format: 'number', decimals: 1 },
      { key: 'minutagem', label: 'Minutagem', format: 'number', decimals: 1 },
    ];
    $('#dm-proj-tab').innerHTML = linhas.length ? `<table class="op-proj-grid">
      <thead><tr><th scope="col">Indicador</th>${linhas.map(r => `<th scope="col" class="${r.real ? 'real' : ''}${fora(r) ? ' fora' : ''}"${fora(r) ? ' title="Fora da vigência: não entra no orçamento"' : ''}>${Fmt.mes(r.referencia)}${r.real ? '<br><small>real</small>' : ''}</th>`).join('')}</tr></thead>
      <tbody>${cols.map(c => `<tr><th scope="row">${c.label}</th>${linhas.map(r => `<td class="${r.real ? 'real' : ''}${fora(r) ? ' fora' : ''}">${escapeHtml(psFormat(r[c.key], c))}</td>`).join('')}</tr>`).join('')}</tbody>
    </table>` : '<p class="small">Sem projeção.</p>';
  }

  await carregar();
  return { sujo: () => !!(st.form && (st.editando != null || st.novo) && st.form.sujo()) || vigSuja() };
}
