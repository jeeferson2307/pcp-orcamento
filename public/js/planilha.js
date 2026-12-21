// ===================================================================
// Cadastros no modelo "planilha por indicador".
//
// Cada guia de cadastro mostra UMA aba por indicador. Na aba, cada linha é
// uma operação (numa filial, ou num tipo de dimensionamento) e cada coluna é
// um mês do horizonte do orçamento — todas as operações numa tela só, como no
// Excel, sem abrir janela por operação.
//
// - Editar: digita direto na célula; a célula fica marcada até "Salvar".
// - Colar do Excel: colar um bloco (várias linhas/colunas) numa célula
//   preenche a grade a partir dela.
// - Replicar →: copia o valor da célula selecionada para os meses seguintes
//   da mesma linha.
// - Células calculadas pelo motor (meses projetados de Volume, TMA, Pausa,
//   HC...) aparecem bloqueadas: o número vem de calc.js, não de cadastro.
//
// A gravação passa pelas mesmas rotas de sempre (Api -> Store), então o log de
// alterações (versionamento.js) continua registrando cada célula.
// ===================================================================

// ---------- números: texto pt-BR <-> valor cru ----------

// Texto digitado -> número. Aceita "8,5", "1.234,56", "27.459", "8.5", "8,5%".
// Devolve null para vazio e NaN para texto que não é número.
function psParse(text) {
  let s = String(text ?? '').trim().replace(/\s|%|R\$/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

// Valor cru -> texto mostrado/editado na célula. Percentuais aparecem
// multiplicados por 100 (0,085 -> "8,5"); o cabeçalho da aba diz a unidade.
function psFormat(value, spec) {
  if (value == null || value === '' || (typeof value === 'number' && Number.isNaN(value))) return '';
  if (spec.format === 'select' || spec.format === 'text') return String(value);
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  const d = spec.decimals ?? 2;
  if (spec.format === 'percent') return (n * 100).toLocaleString('pt-BR', { maximumFractionDigits: d });
  if (spec.format === 'currency') return n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n.toLocaleString('pt-BR', { maximumFractionDigits: d });
}

// Texto da célula -> valor cru a gravar (desfaz o ×100 dos percentuais).
function psToRaw(text, spec) {
  if (spec.format === 'select' || spec.format === 'text') return String(text ?? '').trim() || null;
  const n = psParse(text);
  if (n == null || Number.isNaN(n)) return n;
  return spec.format === 'percent' ? n / 100 : n;
}

function psUnidade(spec) {
  if (spec.format === 'percent') return '%';
  if (spec.format === 'currency') return 'R$';
  return '';
}

// ---------- contexto comum (horizonte de meses, mês-base, tipos) ----------

const PS_TABELAS_HORIZONTE = [
  'tb_premissas_dimens', 'tb_ajuste_premissas', 'tb_abs', 'tb_to', 'tb_ferias', 'tb_folga', 'tb_evasoes',
  'tb_esc_feriados_loc', 'tb_contratacoes_adicionais', 'tb_spam', 'tb_jovens', 'tb_cprb', 'tb_reajuste',
  'tb_bodyshop', 'tb_distribuicao_volume', 'tb_distribuicao_hc',
];

// Lido de novo a cada carga de aba: barato (tudo em memória) e garante que um
// mês criado em outra guia já apareça aqui.
async function psContexto(meta) {
  const premissas = await Api.get('/api/raw/tb_premissas_dimens');
  let min = null;
  let max = null;
  for (const t of PS_TABELAS_HORIZONTE) {
    for (const r of await Api.get(`/api/raw/${t}`)) {
      if (!r.referencia) continue;
      if (min == null || r.referencia < min) min = r.referencia;
      if (max == null || r.referencia > max) max = r.referencia;
    }
  }
  // Horizonte: do primeiro mês cadastrado até dezembro do ano a orçar (o ano
  // seguinte ao último mês real de Dimensionamento — mesmo critério do Painel).
  const anoOrcar = (meta.anoMaxDimens || new Date().getFullYear()) + 1;
  const fim = [`${anoOrcar}-12-01`, max].filter(Boolean).sort().pop();
  const inicio = min || `${anoOrcar}-01-01`;
  const months = monthRange(inicio, fim);

  // Mês-base: mesmo critério de calc.js/buildForecast (global, não por operação).
  const preenchidas = premissas.filter(r => r.referencia && ((r.volume ?? 0) !== 0 || (r.hc_contratado ?? 0) !== 0));
  const mesBase = preenchidas.reduce((m, r) => (m == null || r.referencia > m ? r.referencia : m), null);

  // TIPO_DIMENS a usar numa gravação nova (célula sem linha no banco): o tipo
  // do Dimensionamento daquele mês; senão o último anterior; senão o primeiro.
  const porOperacao = new Map();
  for (const r of premissas) {
    if (!porOperacao.has(r.nom_operacao)) porOperacao.set(r.nom_operacao, []);
    porOperacao.get(r.nom_operacao).push(r);
  }
  for (const lista of porOperacao.values()) lista.sort((a, b) => (a.referencia < b.referencia ? -1 : 1));
  function tipoPara(operacao, mes) {
    const lista = porOperacao.get(operacao) || [];
    if (!lista.length) return null;
    const doMes = lista.filter(r => r.referencia === mes);
    if (doMes.length) return doMes[doMes.length - 1].tipo_dimens;
    const anteriores = lista.filter(r => r.referencia < mes);
    return (anteriores.length ? anteriores[anteriores.length - 1] : lista[0]).tipo_dimens;
  }

  return { meta, months, mesBase, premissas, tipoPara, anoProjecao: Number(fim.slice(0, 4)) };
}

function psColunasMeses(ctx) {
  return ctx.months.map(m => ({ key: m, label: Fmt.mes(m), mes: m }));
}

// Pares operação x filial que a planilha mostra: os do Cadastro Operações e
// também os que têm valor gravado mesmo fora dele (o motor usa esse valor,
// então escondê-lo esconderia parte do cálculo).
function psParesOperacaoFilial(meta, extras) {
  const pares = new Map();
  for (const [op, filiais] of Object.entries(meta.filiaisPorOperacao || {})) {
    for (const f of filiais) pares.set(`${op}|${f}`, { op, sub: f, foraCadastro: false });
  }
  for (const { op, sub } of extras) {
    const k = `${op}|${sub}`;
    if (!pares.has(k)) pares.set(k, { op, sub, foraCadastro: true });
  }
  const ordemFilial = new Map(meta.filiais.map((f, i) => [f, i]));
  return [...pares.values()].sort((a, b) => a.op.localeCompare(b.op, 'pt-BR')
    || (ordemFilial.get(a.sub) ?? 99) - (ordemFilial.get(b.sub) ?? 99));
}

// ---------- fábricas de abas ----------

// Indicador mensal por operação x filial (tabelas tb_abs, tb_to, tb_spam...).
function psAbaWide(def) {
  const spec = { format: def.format, decimals: def.decimals };
  return {
    key: def.table,
    label: def.label,
    spec,
    subLabel: 'Filial',
    agg: 'agg' in def ? def.agg : 'avg',
    subtotal: def.subtotal || null,
    note: def.note || '',
    async load(ctx) {
      const raw = await Api.get(`/api/raw/${def.table}`);
      // Última linha lida vence (igual ao motor), inclusive entre tipos.
      const efetivo = new Map();
      const extras = [];
      for (const r of raw) {
        efetivo.set(`${r.nom_operacao}|${r.unidade}|${r.referencia}`, r);
        if (r.valor != null) extras.push({ op: r.nom_operacao, sub: r.unidade });
      }
      const rows = psParesOperacaoFilial(ctx.meta, extras).map(p => {
        const cells = {};
        for (const m of ctx.months) {
          const r = efetivo.get(`${p.op}|${p.sub}|${m}`);
          cells[m] = { v: r ? r.valor : null, editable: true, tipo: r ? r.tipo_dimens : undefined };
        }
        return { id: `${p.op}|${p.sub}`, op: p.op, sub: p.sub, foraCadastro: p.foraCadastro, cells };
      });
      return { columns: psColunasMeses(ctx), rows };
    },
    async save(changes, ctx) {
      const cells = changes.map(({ row, col, cell, value }) => {
        const out = { referencia: col.mes, nom_operacao: row.op, unidade: row.sub, valor: value };
        if (def.hasTipoDimens) {
          out.tipo_dimens = cell.tipo || ctx.tipoPara(row.op, col.mes);
          if (!out.tipo_dimens) {
            throw new Error(`${row.op} não tem TIPO_DIMENS no Cadastro Dimensionamento — cadastre-a lá primeiro.`);
          }
        }
        return out;
      });
      await Api.put(`/api/wide/${def.table}`, { cells });
    },
  };
}

// Campo do Cadastro Dimensionamento (uma linha por operação x tipo).
// Meses com registro em tb_premissas_dimens (meses reais) são editáveis; os
// meses projetados mostram o número calculado pelo motor, bloqueado.
function psAbaDimens(def) {
  const spec = { format: def.format, decimals: def.decimals };
  return {
    key: def.key,
    label: def.label,
    spec,
    subLabel: 'Tipo',
    agg: 'agg' in def ? def.agg : 'avg',
    note: def.note || '',
    async load(ctx) {
      const projecao = await Api.get(`/api/projecao?ano=${ctx.anoProjecao}`);
      const proj = new Map(projecao.map(r => [`${r.nom_operacao}|${r.tipo_dimens}|${r.referencia}`, r]));
      const reg = new Map(ctx.premissas.map(r => [`${r.nom_operacao}|${r.tipo_dimens}|${r.referencia}`, r]));
      const grupos = new Map();
      for (const r of ctx.premissas) grupos.set(`${r.nom_operacao}|${r.tipo_dimens}`, { op: r.nom_operacao, sub: r.tipo_dimens });
      // Operações do Cadastro Operações ainda sem nenhum registro: aparecem
      // vazias, para o usuário enxergar o que falta ("Novo registro").
      for (const op of ctx.meta.operacoes) {
        if (![...grupos.values()].some(g => g.op === op)) grupos.set(`${op}|`, { op, sub: null });
      }
      const rows = [...grupos.values()]
        .sort((a, b) => a.op.localeCompare(b.op, 'pt-BR') || String(a.sub).localeCompare(String(b.sub)))
        .map(g => {
          const cells = {};
          for (const m of ctx.months) {
            const k = `${g.op}|${g.sub}|${m}`;
            const r = reg.get(k);
            if (r) {
              const bloqueado = def.dependsOn && !(r[def.dependsOn] != null && r[def.dependsOn] !== 0);
              cells[m] = bloqueado
                ? { v: null, editable: false, title: def.dependsOnTitle }
                : { v: r[def.key], editable: true, rec: r };
            } else if (proj.has(k)) {
              cells[m] = { v: proj.get(k)[def.key], editable: false, calc: true, title: 'Projetado pelo motor de cálculo a partir do mês-base — ajuste pela guia Cadastro Ajuste Premissas' };
            } else if (g.sub && ctx.mesBase && m <= ctx.mesBase && !def.dependsOn) {
              cells[m] = { v: null, editable: true };
            } else {
              cells[m] = { v: null, editable: false, title: g.sub ? 'Sem projeção para este mês' : 'Operação sem registro de Dimensionamento — use "Novo registro"' };
            }
          }
          return { id: `${g.op}|${g.sub}`, op: g.op, sub: g.sub || '—', tipo: g.sub, cells };
        });
      return { columns: psColunasMeses(ctx), rows };
    },
    async save(changes) {
      // Relê o banco na hora de gravar: os outros campos da mesma linha podem
      // ter mudado em outra aba desde que esta foi carregada.
      const atuais = await Api.get('/api/flat/tb_premissas_dimens');
      for (const { row, col, value } of changes) {
        const atual = atuais.find(r => r.nom_operacao === row.op && r.tipo_dimens === row.tipo && r.referencia === col.mes);
        if (atual) {
          await Api.put('/api/flat/tb_premissas_dimens', { ...atual, [def.key]: value });
        } else {
          const novo = { referencia: col.mes, tipo_dimens: row.tipo, nom_operacao: row.op };
          PS_DIMENS_CAMPOS.forEach(c => { novo[c.key] = null; });
          novo[def.key] = value;
          await Api.post('/api/flat/tb_premissas_dimens', novo);
          atuais.push(novo);
        }
      }
    },
  };
}

// Ajuste de Premissas (% sobre Volume, TMA ou Pausa, por operação). Só vale
// nos meses projetados; nos meses reais a célula fica bloqueada.
function psAbaAjuste(def) {
  const spec = { format: 'percent', decimals: 2 };
  return {
    key: def.key,
    label: def.label,
    spec,
    subLabel: null,
    agg: null,
    note: 'Ajustes só têm efeito nos meses projetados (depois do mês-base). Os meses reais ficam bloqueados.',
    async load(ctx) {
      const raw = await Api.get('/api/raw/tb_ajuste_premissas');
      const porChave = new Map(raw.map(r => [`${r.nom_operacao}|${r.referencia}`, r]));
      const ops = [...new Set([...ctx.meta.operacoes, ...raw.map(r => r.nom_operacao)])].sort((a, b) => a.localeCompare(b, 'pt-BR'));
      const rows = ops.map(op => {
        const cells = {};
        for (const m of ctx.months) {
          const r = porChave.get(`${op}|${m}`);
          const projetado = ctx.mesBase && m > ctx.mesBase;
          cells[m] = projetado
            ? { v: r ? r[def.key] : null, editable: true }
            : { v: r ? r[def.key] : null, editable: false, title: 'Mês real (mês-base ou anterior): o ajuste não tem efeito' };
        }
        return { id: op, op, sub: '', cells };
      });
      return { columns: psColunasMeses(ctx), rows };
    },
    async save(changes) {
      const atuais = await Api.get('/api/flat/tb_ajuste_premissas');
      for (const { row, col, value } of changes) {
        const atual = atuais.find(r => r.nom_operacao === row.op && r.referencia === col.mes);
        if (atual) {
          await Api.put('/api/flat/tb_ajuste_premissas', { ...atual, [def.key]: value });
          atual[def.key] = value;
        } else {
          const novo = { referencia: col.mes, nom_operacao: row.op, ajuste_volume: null, ajuste_tma: null, ajuste_pausa: null };
          novo[def.key] = value;
          await Api.post('/api/flat/tb_ajuste_premissas', novo);
          atuais.push(novo);
        }
      }
    },
  };
}

// Unitário de Faturamento: não tem mês — as colunas são os campos.
function psAbaUnitarios() {
  const colunas = [
    { key: 'unitario_g3', label: 'Unitário G3 (R$)', spec: { format: 'currency' } },
    { key: 'abandono', label: 'Abandono (%)', spec: { format: 'percent', decimals: 2 } },
    { key: 'shortcalls', label: 'Shortcalls (%)', spec: { format: 'percent', decimals: 2 } },
    { key: 'tipo_faturamento', label: 'Tipo Faturamento', spec: { format: 'select', options: ['TEMPO LOGADO', 'POSIÇÃO', 'MINUTAGEM', 'EVENTO'] } },
  ];
  return {
    key: 'tb_unitarios',
    label: 'Unitário de Faturamento',
    spec: { format: 'number' },
    subLabel: 'Filial',
    agg: null,
    semMeses: true,
    note: 'Valores fixos por operação e filial (não variam por mês).',
    async load(ctx) {
      const raw = await Api.get('/api/raw/tb_unitarios');
      const porChave = new Map(raw.map(r => [`${r.operacao}|${r.filial}`, r]));
      const extras = raw.filter(r => r.unitario_g3 != null || r.tipo_faturamento).map(r => ({ op: r.operacao, sub: r.filial }));
      const rows = psParesOperacaoFilial(ctx.meta, extras).map(p => {
        const r = porChave.get(`${p.op}|${p.sub}`);
        const cells = {};
        for (const c of colunas) cells[c.key] = { v: r ? r[c.key] : null, editable: true };
        return { id: `${p.op}|${p.sub}`, op: p.op, sub: p.sub, foraCadastro: p.foraCadastro, cells };
      });
      return { columns: colunas, rows };
    },
    async save(changes) {
      const atuais = await Api.get('/api/flat/tb_unitarios');
      for (const { row, col, value } of changes) {
        const atual = atuais.find(r => r.operacao === row.op && r.filial === row.sub);
        if (atual) {
          await Api.put('/api/flat/tb_unitarios', { ...atual, [col.key]: value });
          atual[col.key] = value;
        } else {
          const novo = { filial: row.sub, operacao: row.op, unitario_g3: null, abandono: null, shortcalls: null, tipo_faturamento: null };
          novo[col.key] = value;
          await Api.post('/api/flat/tb_unitarios', novo);
          atuais.push(novo);
        }
      }
    },
  };
}

// ---------- definição das guias ----------

const PS_DIMENS_CAMPOS = [
  { key: 'volume', label: 'Volume', format: 'number', decimals: 0, agg: 'sum' },
  { key: 'tma', label: 'TMA', format: 'number', decimals: 2, agg: 'avg' },
  { key: 'pausa', label: 'Pausa (%)', format: 'percent', decimals: 2, agg: 'avg' },
  { key: 'ocupacao', label: 'Ocupação', format: 'number', decimals: 4, agg: 'avg' },
  { key: 'hc_dimensionado', label: 'HC Dimensionado', format: 'number', decimals: 1, agg: 'sum' },
  { key: 'hc_contratado', label: 'HC Contratado', format: 'number', decimals: 1, agg: 'sum' },
  {
    key: 'ocupacao_garantia', label: 'Ocupação Garantia (%)', format: 'percent', decimals: 2, agg: 'avg',
    dependsOn: 'hc_contratado', dependsOnTitle: 'Só pode ser preenchida quando há HC Contratado no mês',
  },
];

const PS_GUIAS = {
  dimensionamento: {
    titulo: 'Dimensionamento',
    intro: 'Mês real (mês-base) editável; meses seguintes projetados pelo motor de cálculo e bloqueados.',
    abas: () => PS_DIMENS_CAMPOS.map(psAbaDimens),
    acoes: [{ id: 'novo-dimens', label: 'Novo registro', icon: 'plus', onClick: psNovoRegistroDimens }],
  },
  overstaff: {
    titulo: 'Premissas Overstaff',
    abas: () => [
      psAbaWide({ table: 'tb_abs', label: 'Absenteísmo (%)', format: 'percent', decimals: 2, hasTipoDimens: true }),
      psAbaWide({ table: 'tb_to', label: 'Turnover (%)', format: 'percent', decimals: 2, hasTipoDimens: true }),
      psAbaWide({ table: 'tb_ferias', label: 'Férias (%)', format: 'percent', decimals: 2, hasTipoDimens: true }),
      psAbaWide({ table: 'tb_folga', label: 'Folga Extra (%)', format: 'percent', decimals: 2, hasTipoDimens: true }),
      psAbaWide({ table: 'tb_evasoes', label: 'Evasão Treinamento (%)', format: 'percent', decimals: 2, hasTipoDimens: true }),
      psAbaWide({ table: 'tb_esc_feriados_loc', label: 'Feriado Local (%)', format: 'percent', decimals: 2, note: 'Informativo: aparece no Analítico, mas não entra em nenhum cálculo.' }),
    ],
  },
  receita: {
    titulo: 'Premissas Receita',
    abas: () => [
      psAbaUnitarios(),
      psAbaWide({ table: 'tb_cprb', label: 'CPRB (%)', format: 'percent', decimals: 2 }),
      psAbaWide({ table: 'tb_reajuste', label: 'Reajuste (%)', format: 'percent', decimals: 2 }),
      psAbaWide({ table: 'tb_bodyshop', label: 'Receita Bodyshop (R$)', format: 'currency', agg: 'sum' }),
    ],
  },
  adicionais: {
    titulo: 'Premissas Adicionais',
    abas: () => [
      psAbaWide({ table: 'tb_contratacoes_adicionais', label: 'Contratações Adicionais', format: 'number', decimals: 1, hasTipoDimens: true, agg: 'sum' }),
      psAbaWide({ table: 'tb_spam', label: 'Spam Supervisão', format: 'number', decimals: 1 }),
      psAbaWide({ table: 'tb_jovens', label: 'Jovem Aprendiz', format: 'number', decimals: 1, agg: 'sum' }),
    ],
  },
  distribuicao: {
    titulo: 'Distribuição (Volume & HC)',
    abas: () => [
      psAbaWide({ table: 'tb_distribuicao_volume', label: 'Distribuição de Volume (%)', format: 'percent', decimals: 2, agg: null, subtotal: 'sum', note: 'A linha Total de cada operação precisa fechar 100% em cada mês.' }),
      psAbaWide({ table: 'tb_distribuicao_hc', label: 'Distribuição de HC (%)', format: 'percent', decimals: 2, agg: null, subtotal: 'sum', note: 'A linha Total de cada operação precisa fechar 100% em cada mês.' }),
    ],
  },
  ajustePremissas: {
    titulo: 'Ajuste Premissas',
    abas: () => [
      psAbaAjuste({ key: 'ajuste_volume', label: 'Ajuste Volume (%)' }),
      psAbaAjuste({ key: 'ajuste_tma', label: 'Ajuste TMA (%)' }),
      psAbaAjuste({ key: 'ajuste_pausa', label: 'Ajuste Pausa (%)' }),
    ],
  },
};

// "Novo registro" do Dimensionamento: cria o registro de um mês real para uma
// operação (copiando os valores do último registro dela, quando houver). É o
// caminho para cadastrar uma operação nova ou avançar o mês-base.
function psNovoRegistroDimens(ctx, recarregar) {
  openModal('Novo registro de Dimensionamento', (body, close) => {
    const proximo = ctx.mesBase ? nextMonthStr(ctx.mesBase) : ctx.months[0];
    body.innerHTML = `
      <p class="small">Cria o registro de um mês <strong>real</strong> para a operação, copiando os valores do último registro dela (se houver). Depois é só ajustar os números na planilha.</p>
      <div class="field-grid">
        <label class="field-label">Operação
          <select class="field-input" id="nd-op">${ctx.meta.operacoes.map(o => `<option>${escapeHtml(o)}</option>`).join('')}</select>
        </label>
        <label class="field-label">Tipo (TIPO_DIMENS)
          <input class="field-input" id="nd-tipo" list="nd-tipos" placeholder="ex: RECEPTIVO">
          <datalist id="nd-tipos">${ctx.meta.tiposDimens.map(t => `<option value="${escapeHtml(t)}">`).join('')}</datalist>
        </label>
        <label class="field-label">Mês
          <input class="field-input" type="month" id="nd-mes" value="${(proximo || '').slice(0, 7)}">
        </label>
      </div>
      <p class="small" id="nd-aviso"></p>
      <div class="modal-actions">
        <button id="nd-cancel">Cancelar</button>
        <button class="primary" id="nd-save">${Icon('check')} Criar</button>
      </div>
    `;
    const opEl = body.querySelector('#nd-op');
    const tipoEl = body.querySelector('#nd-tipo');
    const mesEl = body.querySelector('#nd-mes');
    const avisoEl = body.querySelector('#nd-aviso');
    function ultimoDaOperacao() {
      return ctx.premissas.filter(r => r.nom_operacao === opEl.value).sort((a, b) => (a.referencia < b.referencia ? -1 : 1)).pop();
    }
    function atualizar() {
      const ultimo = ultimoDaOperacao();
      if (ultimo && !tipoEl.dataset.mexido) tipoEl.value = ultimo.tipo_dimens;
      const mes = mesEl.value ? `${mesEl.value}-01` : null;
      avisoEl.textContent = mes && ctx.mesBase && mes > ctx.mesBase
        ? `Atenção: ${Fmt.mes(mes)} fica depois do mês-base atual (${Fmt.mes(ctx.mesBase)}) e passa a ser o novo mês-base. O mês-base é único para todas as operações: a projeção recomeça depois dele, então as operações que não ganharem um registro real em ${Fmt.mes(mes)} ficam sem valor nesse mês.`
        : '';
    }
    opEl.onchange = atualizar;
    mesEl.oninput = atualizar;
    tipoEl.oninput = () => { tipoEl.dataset.mexido = '1'; };
    atualizar();
    body.querySelector('#nd-cancel').onclick = close;
    body.querySelector('#nd-save').onclick = async () => {
      const tipo = tipoEl.value.trim();
      if (!mesEl.value || !tipo) { toast('Informe tipo e mês.', true); return; }
      const referencia = `${mesEl.value}-01`;
      const op = opEl.value;
      if (ctx.premissas.some(r => r.nom_operacao === op && r.tipo_dimens === tipo && r.referencia === referencia)) {
        toast('Esse registro já existe — edite-o na planilha.', true);
        return;
      }
      const base = ultimoDaOperacao();
      const novo = { referencia, tipo_dimens: tipo, nom_operacao: op };
      PS_DIMENS_CAMPOS.forEach(c => { novo[c.key] = base ? base[c.key] ?? null : null; });
      try {
        await Api.post('/api/flat/tb_premissas_dimens', novo);
        toast('Registro criado.');
        close();
        recarregar();
      } catch (e) { toast('Erro ao criar: ' + e.message, true); }
    };
  }, { size: 'form' });
}

// ---------- componente da planilha ----------

// Alterações pendentes da planilha aberta (app.js consulta antes de trocar de
// tela, para não descartar nada sem perguntar).
window.planilhaPendente = null;

async function renderPlanilhaPage(container, meta, guiaId) {
  const guia = PS_GUIAS[guiaId];
  const abas = guia.abas();
  const st = {
    aba: 0,
    busca: '',
    filial: '',
    ano: '',
    ctx: null,
    data: null,
    dirty: new Map(), // `${rowId}||${colKey}` -> texto digitado
    foco: null,       // { r, c } índices visíveis da última célula focada
  };
  window.planilhaPendente = () => st.dirty.size > 0;

  container.innerHTML = `
    <div class="ps">
      ${guia.intro ? `<p class="small ps-intro">${escapeHtml(guia.intro)}</p>` : ''}
      <div class="ps-tabs" role="tablist" aria-label="Indicador">
        ${abas.map((a, i) => `<button type="button" role="tab" class="ps-tab" data-aba="${i}">${escapeHtml(a.label)}</button>`).join('')}
      </div>
      <div class="ps-toolbar">
        <div class="search-input ps-busca"><span data-icon="search"></span><input type="text" id="ps-busca" placeholder="Buscar operação…" aria-label="Buscar operação"></div>
        <label class="ps-filtro" id="ps-filial-wrap">Filial <select id="ps-filial"></select></label>
        <label class="ps-filtro" id="ps-ano-wrap">Ano <select id="ps-ano"></select></label>
        <span class="small" id="ps-info"></span>
        <span class="ps-spacer"></span>
        ${(guia.acoes || []).map(a => `<button type="button" id="ps-acao-${a.id}">${Icon(a.icon)} ${escapeHtml(a.label)}</button>`).join('')}
        <button type="button" id="ps-replicar" title="Copia o valor da célula selecionada para os meses seguintes da mesma linha">${Icon('arrow-right')} Replicar →</button>
        <button type="button" class="icon-btn" id="ps-export" title="Exportar a aba para CSV">${Icon('download')}</button>
        <button type="button" id="ps-descartar">Descartar</button>
        <button type="button" class="primary" id="ps-salvar">${Icon('save')} <span id="ps-salvar-txt">Salvar</span></button>
      </div>
      <div class="ps-note small" id="ps-note"></div>
      <div class="panel ps-wrap"><table class="ps-grid" id="ps-grid"></table></div>
      <div class="ps-legenda small">
        <span><i class="ps-sw ps-sw-dirty"></i>Alterada, ainda não salva</span>
        <span><i class="ps-sw ps-sw-calc"></i>Calculada pelo motor (bloqueada)</span>
        <span><i class="ps-sw ps-sw-ro"></i>Bloqueada</span>
        <span>Dica: cole um bloco copiado do Excel em qualquer célula · Enter/↑/↓ mudam de linha</span>
      </div>
    </div>
  `;
  applyIcons(container);
  const $ = (sel) => container.querySelector(sel);
  const grid = $('#ps-grid');

  const aba = () => abas[st.aba];
  const specDe = (col) => col.spec || aba().spec;
  const dkey = (row, col) => `${row.id}||${col.key}`;

  function visibleCols() {
    const cols = st.data.columns;
    return st.ano ? cols.filter(c => !c.mes || c.mes.startsWith(st.ano)) : cols;
  }
  function visibleRows() {
    const b = st.busca.trim().toLowerCase();
    return st.data.rows.filter(r => (!b || r.op.toLowerCase().includes(b)) && (!st.filial || r.sub === st.filial));
  }
  function valorAtual(row, col) {
    const k = dkey(row, col);
    if (st.dirty.has(k)) return psToRaw(st.dirty.get(k), specDe(col));
    return row.cells[col.key]?.v ?? null;
  }

  async function carregar() {
    grid.innerHTML = '<tbody><tr><td><div class="empty-state">Carregando…</div></td></tr></tbody>';
    st.ctx = await psContexto(meta);
    st.data = await aba().load(st.ctx);
    st.foco = null;
    container.querySelectorAll('.ps-tab').forEach((b, i) => {
      b.classList.toggle('active', i === st.aba);
      b.setAttribute('aria-selected', i === st.aba ? 'true' : 'false');
    });
    // Filtros que dependem da aba.
    const filiais = [...new Set(st.data.rows.map(r => r.sub))].filter(Boolean);
    $('#ps-filial-wrap').style.display = aba().subLabel === 'Filial' ? '' : 'none';
    if (aba().subLabel !== 'Filial') st.filial = '';
    $('#ps-filial').innerHTML = `<option value="">Todas</option>${filiais.map(f => `<option ${f === st.filial ? 'selected' : ''}>${escapeHtml(f)}</option>`).join('')}`;
    const anos = [...new Set(st.data.columns.filter(c => c.mes).map(c => c.mes.slice(0, 4)))];
    $('#ps-ano-wrap').style.display = anos.length > 1 ? '' : 'none';
    if (!anos.includes(st.ano)) st.ano = '';
    $('#ps-ano').innerHTML = `<option value="">Todos</option>${anos.map(a => `<option ${a === st.ano ? 'selected' : ''}>${a}</option>`).join('')}`;
    const notas = [aba().note];
    if (st.ctx.mesBase && !aba().semMeses) notas.push(`Mês-base (último mês real): ${Fmt.mes(st.ctx.mesBase)}.`);
    $('#ps-note').textContent = notas.filter(Boolean).join(' ');
    desenhar();
  }

  function celulaHtml(row, col, r, c) {
    const cell = row.cells[col.key] || { v: null, editable: false };
    const spec = specDe(col);
    if (!cell.editable) {
      const cls = cell.calc ? 'ps-ro ps-calc' : 'ps-ro';
      return `<td class="${cls}" title="${escapeHtml(cell.title || '')}">${escapeHtml(psFormat(cell.v, spec))}</td>`;
    }
    const k = dkey(row, col);
    const sujo = st.dirty.has(k);
    const texto = sujo ? st.dirty.get(k) : psFormat(cell.v, spec);
    const aria = `${row.op}${row.sub ? ', ' + row.sub : ''}, ${col.label}`;
    if (spec.format === 'select') {
      const opts = ['', ...spec.options];
      return `<td class="ps-ed${sujo ? ' ps-dirty' : ''}"><select class="ps-in" data-r="${r}" data-c="${c}" aria-label="${escapeHtml(aria)}">${opts.map(o => `<option value="${escapeHtml(o)}" ${o === texto ? 'selected' : ''}>${escapeHtml(o || '—')}</option>`).join('')}</select></td>`;
    }
    return `<td class="ps-ed${sujo ? ' ps-dirty' : ''}"><input class="ps-in" inputmode="decimal" data-r="${r}" data-c="${c}" value="${escapeHtml(texto)}" aria-label="${escapeHtml(aria)}"></td>`;
  }

  function agregado(valores, tipo) {
    const nums = valores.filter(v => typeof v === 'number' && Number.isFinite(v));
    if (!nums.length) return null;
    const soma = nums.reduce((a, b) => a + b, 0);
    return tipo === 'sum' ? soma : soma / nums.length;
  }

  function desenhar() {
    const cols = visibleCols();
    const rows = visibleRows();
    const a = aba();
    const temMeses = !a.semMeses;
    const colLinha = temMeses && a.agg;
    const nomeAgg = a.agg === 'sum' ? 'Total' : 'Média';
    let html = `<thead><tr>
      <th scope="col" class="ps-c-op">Operação</th>
      ${a.subLabel ? `<th scope="col" class="ps-c-sub">${a.subLabel}</th>` : ''}
      ${cols.map(c => `<th scope="col" class="ps-c-val">${escapeHtml(c.label)}</th>`).join('')}
      ${colLinha ? `<th scope="col" class="ps-c-val ps-c-agg">${nomeAgg}</th>` : ''}
    </tr></thead><tbody>`;
    if (!rows.length) {
      html += `<tr><td colspan="${cols.length + 3}"><div class="empty-state">Nenhuma linha para os filtros escolhidos.</div></td></tr>`;
    }
    rows.forEach((row, r) => {
      const inicioGrupo = r === 0 || rows[r - 1].op !== row.op;
      html += `<tr class="${inicioGrupo ? 'ps-grupo' : ''}" data-row="${r}">
        <th scope="row" class="ps-c-op">${inicioGrupo ? escapeHtml(row.op) : ''}</th>
        ${a.subLabel ? `<td class="ps-c-sub">${escapeHtml(row.sub)}${row.foraCadastro ? ' <span class="ps-tag" title="Esta filial não está no Cadastro Operações para esta operação, mas tem valor gravado — e o motor de cálculo usa esse valor.">fora do cadastro</span>' : ''}</td>` : ''}
        ${cols.map((col, c) => celulaHtml(row, col, r, c)).join('')}
        ${colLinha ? `<td class="ps-agg" data-agg-row="${r}"></td>` : ''}
      </tr>`;
      const fimGrupo = r === rows.length - 1 || rows[r + 1].op !== row.op;
      if (a.subtotal && fimGrupo) {
        html += `<tr class="ps-subtotal" data-sub-op="${escapeHtml(row.op)}"><th scope="row" class="ps-c-op">Total</th><td class="ps-c-sub"></td>
          ${cols.map((col, c) => `<td class="ps-agg" data-sub-c="${c}"></td>`).join('')}</tr>`;
      }
    });
    html += '</tbody>';
    if (temMeses && a.agg && rows.length) {
      html += `<tfoot><tr><th scope="row" class="ps-c-op">${nomeAgg} do mês</th>${a.subLabel ? '<td class="ps-c-sub"></td>' : ''}
        ${cols.map((col, c) => `<td class="ps-agg" data-foot-c="${c}"></td>`).join('')}<td class="ps-agg" data-foot-all></td></tr></tfoot>`;
    }
    grid.innerHTML = html;
    atualizarAgregados();
    atualizarBarra();
  }

  function atualizarAgregados() {
    const cols = visibleCols();
    const rows = visibleRows();
    const a = aba();
    const spec = a.spec;
    if (a.agg && !a.semMeses) {
      rows.forEach((row, r) => {
        const el = grid.querySelector(`[data-agg-row="${r}"]`);
        if (el) el.textContent = psFormat(agregado(cols.map(c => valorAtual(row, c)), a.agg), spec);
      });
      cols.forEach((col, c) => {
        const el = grid.querySelector(`[data-foot-c="${c}"]`);
        if (el) el.textContent = psFormat(agregado(rows.map(row => valorAtual(row, col)), a.agg), spec);
      });
      const todos = grid.querySelector('[data-foot-all]');
      if (todos) todos.textContent = psFormat(agregado(rows.flatMap(row => cols.map(c => valorAtual(row, c))), a.agg), spec);
    }
    if (a.subtotal) {
      grid.querySelectorAll('tr.ps-subtotal').forEach(tr => {
        const op = tr.dataset.subOp;
        // O total da operação considera TODAS as filiais dela, mesmo as
        // escondidas pelo filtro de Filial — senão o 100% nunca bateria.
        const doGrupo = st.data.rows.filter(row => row.op === op);
        cols.forEach((col, c) => {
          const el = tr.querySelector(`[data-sub-c="${c}"]`);
          const vals = doGrupo.map(row => valorAtual(row, col)).filter(v => typeof v === 'number');
          if (!vals.length) { el.textContent = ''; el.className = 'ps-agg'; return; }
          const soma = vals.reduce((x, y) => x + y, 0);
          el.textContent = psFormat(soma, spec);
          el.className = 'ps-agg ' + (Math.abs(soma - 1) < 0.0005 ? 'ps-ok' : 'ps-bad');
          el.title = Math.abs(soma - 1) < 0.0005 ? 'Fecha 100%' : 'Não fecha 100%';
        });
      });
    }
  }

  function atualizarBarra() {
    const n = st.dirty.size;
    $('#ps-salvar-txt').textContent = n ? `Salvar alterações (${n})` : 'Salvar';
    $('#ps-salvar').disabled = !n;
    $('#ps-descartar').disabled = !n;
    const rows = visibleRows();
    $('#ps-info').textContent = `${rows.length} linha(s)`;
  }

  // Marca/desmarca a célula como alterada comparando com o valor original.
  function registrarEdicao(el) {
    const r = Number(el.dataset.r);
    const c = Number(el.dataset.c);
    st.foco = { r, c };
    const row = visibleRows()[r];
    const col = visibleCols()[c];
    const spec = specDe(col);
    const original = psFormat(row.cells[col.key]?.v, spec);
    const k = dkey(row, col);
    const igual = el.value === original || (spec.format !== 'select' && psToRaw(el.value, spec) === (row.cells[col.key]?.v ?? null));
    if (igual) st.dirty.delete(k);
    else st.dirty.set(k, el.value);
    const td = el.closest('td');
    td.classList.toggle('ps-dirty', !igual);
    const raw = psToRaw(el.value, spec);
    td.classList.toggle('ps-invalid', typeof raw === 'number' && Number.isNaN(raw));
    atualizarAgregados();
    atualizarBarra();
  }

  function inputEm(r, c) {
    return grid.querySelector(`.ps-in[data-r="${r}"][data-c="${c}"]`);
  }

  // Próxima célula editável na mesma coluna (pula linhas bloqueadas).
  function moverVertical(el, passo) {
    const c = Number(el.dataset.c);
    const total = visibleRows().length;
    for (let r = Number(el.dataset.r) + passo; r >= 0 && r < total; r += passo) {
      const alvo = inputEm(r, c);
      if (alvo) { alvo.focus(); if (alvo.select) alvo.select(); return; }
    }
  }

  grid.addEventListener('input', (e) => { if (e.target.classList.contains('ps-in')) registrarEdicao(e.target); });
  grid.addEventListener('change', (e) => { if (e.target.tagName === 'SELECT' && e.target.classList.contains('ps-in')) registrarEdicao(e.target); });
  grid.addEventListener('mousedown', (e) => {
    if (e.target.classList.contains('ps-in')) st.foco = { r: Number(e.target.dataset.r), c: Number(e.target.dataset.c) };
  });
  grid.addEventListener('focusin', (e) => {
    if (!e.target.classList.contains('ps-in')) return;
    st.foco = { r: Number(e.target.dataset.r), c: Number(e.target.dataset.c) };
    if (e.target.select) e.target.select();
  });
  grid.addEventListener('keydown', (e) => {
    const el = e.target;
    if (!el.classList.contains('ps-in') || el.tagName === 'SELECT') return;
    if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); moverVertical(el, e.shiftKey && e.key === 'Enter' ? -1 : 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moverVertical(el, -1); }
    else if (e.key === 'Escape') {
      const row = visibleRows()[Number(el.dataset.r)];
      const col = visibleCols()[Number(el.dataset.c)];
      el.value = psFormat(row.cells[col.key]?.v, specDe(col));
      registrarEdicao(el);
    }
  });
  // Colar bloco do Excel (tabulação entre colunas, quebra de linha entre
  // linhas): preenche a partir da célula colada; células bloqueadas são
  // puladas, mas contam posição — o bloco não "escorrega" para o lado.
  grid.addEventListener('paste', (e) => {
    const el = e.target;
    if (!el.classList.contains('ps-in')) return;
    const texto = (e.clipboardData || window.clipboardData)?.getData('text') || '';
    const limpo = texto.replace(/\r/g, '').replace(/\n$/, '');
    if (!/[\t\n]/.test(limpo)) return;
    e.preventDefault();
    const r0 = Number(el.dataset.r);
    const c0 = Number(el.dataset.c);
    let aplicadas = 0;
    let puladas = 0;
    limpo.split('\n').forEach((linha, dr) => {
      linha.split('\t').forEach((valor, dc) => {
        const alvo = inputEm(r0 + dr, c0 + dc);
        if (!alvo) { puladas++; return; }
        alvo.value = valor.trim();
        registrarEdicao(alvo);
        aplicadas++;
      });
    });
    toast(puladas
      ? `${aplicadas} célula(s) colada(s); ${puladas} ignorada(s) (bloqueadas ou fora da grade).`
      : `${aplicadas} célula(s) colada(s). Confira e clique em Salvar.`);
  });

  $('#ps-replicar').onclick = () => {
    if (!st.foco) { toast('Clique numa célula editável e depois em Replicar.', true); return; }
    const { r: r0, c: c0 } = st.foco;
    const origem = inputEm(r0, c0);
    if (!origem) return;
    let n = 0;
    for (let c = c0 + 1; c < visibleCols().length; c++) {
      const alvo = inputEm(r0, c);
      if (!alvo) continue;
      alvo.value = origem.value;
      registrarEdicao(alvo);
      n++;
    }
    st.foco = { r: r0, c: c0 };
    toast(n ? `Valor replicado em ${n} mês(es). Confira e clique em Salvar.` : 'Não há meses editáveis à direita desta célula.', !n);
  };

  $('#ps-salvar').onclick = async () => {
    const changes = [];
    const erros = [];
    for (const [k, texto] of st.dirty) {
      const [rowId, colKey] = k.split('||');
      const row = st.data.rows.find(x => x.id === rowId);
      const col = st.data.columns.find(x => x.key === colKey);
      if (!row || !col) continue;
      const value = psToRaw(texto, specDe(col));
      if (typeof value === 'number' && Number.isNaN(value)) {
        erros.push(`${row.op}${row.sub ? ' · ' + row.sub : ''} · ${col.label}: "${texto}" não é um número`);
        continue;
      }
      changes.push({ row, col, cell: row.cells[col.key] || {}, value });
    }
    if (erros.length) { showImportErrors('Há células com valor inválido', erros); return; }
    const btn = $('#ps-salvar');
    btn.disabled = true;
    $('#ps-salvar-txt').textContent = 'Salvando…';
    try {
      await aba().save(changes, st.ctx);
      st.dirty.clear();
      toast(`${changes.length} célula(s) salva(s).`);
      await carregar();
    } catch (e) {
      toast('Erro ao salvar: ' + e.message, true);
      atualizarBarra();
    }
  };

  $('#ps-descartar').onclick = () => {
    if (!st.dirty.size || !confirm(`Descartar ${st.dirty.size} alteração(ões) não salva(s)?`)) return;
    st.dirty.clear();
    desenhar();
  };

  $('#ps-export').onclick = () => {
    const cols = visibleCols();
    const a = aba();
    const linhas = [['Operação', ...(a.subLabel ? [a.subLabel] : []), ...cols.map(c => c.label)]];
    for (const row of visibleRows()) {
      linhas.push([row.op, ...(a.subLabel ? [row.sub] : []), ...cols.map(c => psFormat(valorAtual(row, c), specDe(c)))]);
    }
    ExportUtil.downloadCsv(sanitizeFileName(`${guia.titulo}_${a.label}.csv`.replace(/\s+/g, '_')), linhas);
  };

  container.querySelectorAll('.ps-tab').forEach(btn => {
    btn.onclick = async () => {
      const i = Number(btn.dataset.aba);
      if (i === st.aba) return;
      if (st.dirty.size && !confirm(`Há ${st.dirty.size} alteração(ões) não salva(s) nesta aba. Trocar de aba e descartá-las?`)) return;
      st.dirty.clear();
      st.aba = i;
      await carregar();
    };
  });
  $('#ps-busca').oninput = (e) => { st.busca = e.target.value; st.foco = null; desenhar(); };
  $('#ps-filial').onchange = (e) => { st.filial = e.target.value; st.foco = null; desenhar(); };
  $('#ps-ano').onchange = (e) => { st.ano = e.target.value; st.foco = null; desenhar(); };
  for (const acao of guia.acoes || []) {
    $(`#ps-acao-${acao.id}`).onclick = () => {
      if (st.dirty.size) { toast('Salve ou descarte as alterações antes.', true); return; }
      acao.onClick(st.ctx, carregar);
    };
  }

  await carregar();
}
