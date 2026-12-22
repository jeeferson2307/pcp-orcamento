// ===================================================================
// Cadastros no modelo "planilha por indicador".
//
// Uma tela só (rota #cadastro): no topo, os grupos de cadastro; abaixo, uma
// aba por indicador do grupo. Na aba, cada linha é uma operação (numa filial,
// ou num tipo de dimensionamento) e cada coluna é um mês do horizonte do
// orçamento — todas as operações na mesma grade, como no Excel. Operação com
// várias filiais tem o nome mesclado numa célula só.
//
// - Editar: digita direto na célula; a célula fica marcada até "Salvar".
//   Uma operação por vez: ao alterar uma, as outras travam até salvar/descartar.
// - Importar: CSV no formato da exportação, grava várias operações de uma vez.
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
  if (spec.format === 'mes') return Fmt.mes(String(value));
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
  if (spec.format === 'mes') {
    const s = String(text ?? '').trim();
    return s ? (psMesDoCabecalho(s) || NaN) : null;
  }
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
  // Com Ciclo de projeção escolhido (tela de Dimensionamento), vale ele.
  const anoOrcar = (meta.anoMaxDimens || new Date().getFullYear()) + 1;
  const { ciclo } = await Api.get('/api/ciclo-projecao');
  // Vigência por operação: no ciclo automático as colunas vão até o último
  // mês de vigência (sem vigência cadastrada, até dezembro do ano a orçar).
  const vigencias = await Api.get('/api/vigencia');
  const vigPorOp = new Map(vigencias.lista.map(v => [v.nom_operacao, v]));
  const vigenciaDe = (op) => vigPorOp.get(op) || vigencias.padrao || null;
  const fimVig = vigencias.lista.map(v => v.fim).filter(Boolean).sort().pop();
  const fimAuto = fimVig || [`${anoOrcar}-12-01`, max].filter(Boolean).sort().pop();
  const inicioAuto = min || `${anoOrcar}-01-01`;
  const fim = ciclo ? ciclo.fim : fimAuto;
  const inicio = ciclo ? ciclo.inicio : inicioAuto;
  const months = monthRange(inicio, fim);

  // Mês-base POR OPERAÇÃO: mesmo critério de calc.js/buildForecast (o último
  // mês com Volume ou HC Contratado da própria operação). `mesBase` guarda o
  // mais recente entre as operações, só para textos gerais.
  const preenchidas = premissas.filter(r => r.referencia && ((r.volume ?? 0) !== 0 || (r.hc_contratado ?? 0) !== 0));
  const mesBasePorOp = new Map();
  for (const r of preenchidas) {
    const atual = mesBasePorOp.get(r.nom_operacao);
    if (atual == null || r.referencia > atual) mesBasePorOp.set(r.nom_operacao, r.referencia);
  }
  const mesBase = [...mesBasePorOp.values()].sort().pop() || null;
  const mesBaseDe = (op) => mesBasePorOp.get(op) || null;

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

  const foraVigencia = (op, mes) => { const v = vigenciaDe(op); return !!(v && v.inicio && (mes < v.inicio || mes > v.fim)); };
  return { meta, months, mesBase, mesBaseDe, mesBasePorOp, premissas, tipoPara, anoProjecao: Number(fim.slice(0, 4)),
           vigencias, vigenciaDe, foraVigencia,
           ciclo, cicloAuto: { inicio: inicioAuto, fim: fimAuto } };
}

function psColunasMeses(ctx) {
  return ctx.months.map(m => ({ key: m, label: Fmt.mes(m), mes: m }));
}

// Pares operação x filial que a planilha mostra: só os do Cadastro Operações
// (LEFT a partir do cadastro). Registros fora dele são excluídos ao abrir o
// arquivo (Store.limparForaDoCadastro), então não há o que esconder.
function psParesOperacaoFilial(meta) {
  const pares = new Map();
  for (const [op, filiais] of Object.entries(meta.filiaisPorOperacao || {})) {
    for (const f of filiais) pares.set(`${op}|${f}`, { op, sub: f });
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
    resultado: def.resultado || null,
    note: (def.note || '')
      + (def.resultado ? ` Abaixo do Total, o bloco "${def.resultado.label}" (calculado) mostra o total da operação no mês × o % de cada filial e se atualiza enquanto você digita.` : ''),
    async load(ctx) {
      const raw = await Api.get(`/api/raw/${def.table}`);
      // Base da linha resultante: total da operação por mês, uma parcela por
      // tipo (o motor arredonda cada uma — ARRED(total × %)).
      let bases = null;
      if (def.resultado) {
        bases = new Map();
        const anos = [...new Set(ctx.months.map(m => Number(m.slice(0, 4))))];
        for (const ano of anos.sort((a, b) => b - a)) {
          for (const r of await Api.get(`/api/base-distribuicao?ano=${ano}`)) {
            const k = `${r.nom_operacao}|${r.referencia}`;
            if (!bases.has(k)) bases.set(k, { ano, lista: [], real: r.tipo_linha !== 'PROJETADO' });
            const b = bases.get(k);
            if (b.ano !== ano) continue; // mês já veio da projeção do ano mais recente
            b.lista.push(r[def.resultado.campo]);
          }
        }
      }
      // Última linha lida vence (igual ao motor), inclusive entre tipos.
      const efetivo = new Map();
      for (const r of raw) efetivo.set(`${r.nom_operacao}|${r.unidade}|${r.referencia}`, r);
      const rows = psParesOperacaoFilial(ctx.meta).map(p => {
        const cells = {};
        for (const m of ctx.months) {
          const r = efetivo.get(`${p.op}|${p.sub}|${m}`);
          cells[m] = { v: r ? r.valor : null, editable: true, tipo: r ? r.tipo_dimens : undefined };
        }
        let resultado = null;
        if (bases) {
          resultado = {};
          for (const m of ctx.months) {
            const b = bases.get(`${p.op}|${m}`);
            if (b && b.lista.some(x => x != null)) resultado[m] = { bases: b.lista, real: b.real };
          }
        }
        return { id: `${p.op}|${p.sub}`, op: p.op, sub: p.sub, cells, resultado };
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
            } else if (g.sub && ctx.mesBaseDe(g.op) && m <= ctx.mesBaseDe(g.op) && !def.dependsOn) {
              cells[m] = { v: null, editable: true };
            } else {
              cells[m] = { v: null, editable: false, title: g.sub ? 'Sem projeção para este mês' : 'Operação sem registro de Dimensionamento — use "Novo registro"' };
            }
          }
          for (const m of ctx.months) if (ctx.foraVigencia(g.op, m)) cells[m].fora = true;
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

// Série mensal de um indicador por operação, somando os tipos (TIPO_DIMENS):
// Volume soma; TMA é a média ponderada pelo volume (média simples quando o
// volume é zero). Devolve Map op -> Map mes -> valor.
function psSerieOperacao(linhas, campo) {
  const acc = new Map();
  for (const r of linhas) {
    const k = `${r.nom_operacao}|${r.referencia}`;
    if (!acc.has(k)) acc.set(k, { op: r.nom_operacao, mes: r.referencia, vol: 0, volXTma: 0, somaTma: 0, n: 0 });
    const a = acc.get(k);
    const vol = Number(r.volume) || 0;
    a.vol += vol;
    if (r.tma != null) { a.volXTma += vol * r.tma; a.somaTma += Number(r.tma); a.n++; }
  }
  const out = new Map();
  for (const a of acc.values()) {
    const v = campo === 'volume' ? a.vol : (a.vol > 0 ? a.volXTma / a.vol : (a.n ? a.somaTma / a.n : null));
    if (!out.has(a.op)) out.set(a.op, new Map());
    out.get(a.op).set(a.mes, v);
  }
  return out;
}

// Ajuste de Premissas (% sobre Volume, TMA ou Pausa, por operação). Só vale
// nos meses projetados; nos meses reais a célula fica bloqueada.
// def.resultado (Volume e TMA): mostra abaixo de cada operação a linha com o
// indicador resultante — projeção do motor sem ajuste × (1 + % digitado),
// recalculada a cada tecla; nos meses reais, o valor real cadastrado.
function psAbaAjuste(def) {
  const spec = { format: 'percent', decimals: 2 };
  return {
    key: def.key,
    label: def.label,
    spec,
    subLabel: null,
    agg: null,
    resultado: def.resultado || null,
    note: 'Ajustes só têm efeito nos meses projetados (depois do mês-base de cada operação). Os meses reais ficam bloqueados.'
      + (def.resultado ? ` A linha "${def.resultado.label}" mostra o resultado com o % aplicado e se atualiza enquanto você digita.` : ''),
    async load(ctx) {
      const raw = await Api.get('/api/raw/tb_ajuste_premissas');
      let semAjuste = null, reais = null;
      if (def.resultado) {
        semAjuste = psSerieOperacao(await Api.get(`/api/projecao-sem-ajuste?ano=${ctx.anoProjecao}`), def.resultado.campo);
        reais = psSerieOperacao(ctx.premissas.filter(r => r.referencia && ctx.mesBaseDe(r.nom_operacao) && r.referencia <= ctx.mesBaseDe(r.nom_operacao)), def.resultado.campo);
      }
      const porChave = new Map(raw.map(r => [`${r.nom_operacao}|${r.referencia}`, r]));
      const ops = [...new Set([...ctx.meta.operacoes, ...raw.map(r => r.nom_operacao)])].sort((a, b) => a.localeCompare(b, 'pt-BR'));
      const rows = ops.map(op => {
        const cells = {};
        for (const m of ctx.months) {
          const r = porChave.get(`${op}|${m}`);
          const base = ctx.mesBaseDe(op);
          const projetado = base && m > base;
          cells[m] = projetado
            ? { v: r ? r[def.key] : null, editable: true }
            : { v: r ? r[def.key] : null, editable: false, title: 'Mês real (mês-base ou anterior): o ajuste não tem efeito' };
        }
        let resultado = null;
        if (def.resultado) {
          resultado = {};
          for (const m of ctx.months) {
            const base = ctx.mesBaseDe(op);
            const projetado = base && m > base;
            const v = (projetado ? semAjuste : reais).get(op)?.get(m);
            if (v != null) resultado[m] = { v, real: !projetado };
          }
        }
        return { id: op, op, sub: '', cells, resultado };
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
    { key: 'tipo_faturamento', label: 'Tipo Faturamento', spec: { format: 'select', get options() { return tiposFaturamentoAtuais(); } } },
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
      const rows = psParesOperacaoFilial(ctx.meta).map(p => {
        const r = porChave.get(`${p.op}|${p.sub}`);
        const cells = {};
        for (const c of colunas) cells[c.key] = { v: r ? r[c.key] : null, editable: true };
        return { id: `${p.op}|${p.sub}`, op: p.op, sub: p.sub, cells };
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

// Contratações Adicionais por turma de treinamento: as turmas são
// cadastradas no painel acima da grade, e a grade mostra o rateio mensal
// feito pelo motor (Turmas.distribuir, em calendario.js) — só leitura.
function psDataBR(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}
function psFmtAgentes(v) {
  return psFormat(v, { format: 'number', decimals: 1 });
}

function psAbaTurmas() {
  const spec = { format: 'number', decimals: 1 };
  return {
    key: 'tb_turmas_adicionais',
    label: 'Contratações Adicionais',
    spec,
    subLabel: 'Filial',
    agg: 'sum',
    turmas: true,
    note: 'A grade é o resultado das turmas (só leitura): em cada mês, agentes × dias úteis do treinamento no mês ÷ dias úteis do mês. Passe o mouse numa célula para ver a conta.',
    async load(ctx) {
      const turmas = await Api.get('/api/turmas-adicionais');
      const porCelula = new Map();
      for (const t of turmas) {
        for (const m of Turmas.distribuir(t).meses) {
          const k = `${t.nom_operacao}|${t.unidade}|${m.mes}`;
          if (!porCelula.has(k)) porCelula.set(k, []);
          porCelula.get(k).push({ t, m });
        }
      }
      const rows = psParesOperacaoFilial(ctx.meta).map(p => {
        const cells = {};
        for (const mes of ctx.months) {
          const itens = porCelula.get(`${p.op}|${p.sub}|${mes}`) || [];
          cells[mes] = {
            v: itens.length ? itens.reduce((s, x) => s + x.m.valor, 0) : null,
            editable: false,
            calc: itens.length > 0,
            title: itens.map(({ t, m }) => `Turma de ${psDataBR(t.data_inicio)}: ${psFmtAgentes(t.agentes)} agentes × ${m.dias}/${m.diasMes} dias úteis = ${psFmtAgentes(m.valor)}`).join('\n'),
          };
        }
        return { id: `${p.op}|${p.sub}`, op: p.op, sub: p.sub, cells };
      });
      return { columns: psColunasMeses(ctx), rows, turmas };
    },
    async save() {},
  };
}

// Formulário de turma (nova, edição ou cópia). `cfg.opFixa`: tela da
// operação (a operação não muda). Chama aoSalvar() depois de gravar.
async function psFormTurma(meta, turma, cfg, aoSalvar) {
  const novo = !turma || !turma.id;
  const ops = Object.keys(meta.filiaisPorOperacao || {}).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  if (!ops.length) { toast('Cadastre a operação em Cadastro Operações primeiro.', true); return; }
  const escalaCadastro = new Map((await Api.get('/api/flat/cadastro_operacoes'))
    .map(r => [`${r.operacao}|${r.filial}`, r.tipo_escala === '6x1' ? 6 : r.tipo_escala === '5x2' ? 5 : null]));
  const t0 = {
    nom_operacao: cfg.opFixa || (turma && turma.nom_operacao) || ops[0],
    unidade: (turma && turma.unidade) || cfg.filial || '',
    data_inicio: (turma && turma.data_inicio) || '',
    dias: turma && turma.dias != null ? turma.dias : '',
    contagem: (turma && turma.contagem) || 'corridos',
    escala: turma && turma.escala ? Number(turma.escala) : null,
    agentes: turma && turma.agentes != null ? turma.agentes : '',
    observacao: (turma && turma.observacao) || '',
  };
  const titulo = novo ? (turma ? 'Copiar turma de treinamento' : 'Nova turma de treinamento') : 'Editar turma de treinamento';
  openModal(titulo, (body, close) => {
    body.innerHTML = `
      <form class="pt-form" id="pt-form" novalidate>
        <div class="pt-form-grid">
          <label class="field-label">Operação
            <select class="field-input" id="pt-op" ${cfg.opFixa ? 'disabled' : ''}>${ops.map(o => `<option ${o === t0.nom_operacao ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}</select>
          </label>
          <label class="field-label">Filial
            <select class="field-input" id="pt-filial"></select>
          </label>
          <label class="field-label">Início do treinamento
            <input class="field-input" type="date" id="pt-inicio" value="${escapeHtml(t0.data_inicio)}">
          </label>
          <label class="field-label">Quantidade de agentes
            <input class="field-input" type="number" id="pt-agentes" min="1" step="1" inputmode="numeric" value="${escapeHtml(String(t0.agentes))}">
          </label>
          <div class="field-label">Duração do treinamento
            <div class="pt-duracao">
              <input class="field-input" type="number" id="pt-dias" min="1" max="${Turmas.MAX_DIAS}" step="1" inputmode="numeric" aria-label="Dias de treinamento" value="${escapeHtml(String(t0.dias))}">
              <div class="pt-seg" role="radiogroup" aria-label="Como contar os dias">
                <label><input type="radio" name="pt-contagem" value="corridos" ${t0.contagem !== 'uteis' ? 'checked' : ''}><span>Dias corridos</span></label>
                <label><input type="radio" name="pt-contagem" value="uteis" ${t0.contagem === 'uteis' ? 'checked' : ''}><span>Dias úteis</span></label>
              </div>
            </div>
          </div>
          <div class="field-label">Dias úteis por semana
            <div class="pt-seg" role="radiogroup" aria-label="Dias úteis por semana">
              <label><input type="radio" name="pt-escala" value="5"><span>5 dias · seg a sex</span></label>
              <label><input type="radio" name="pt-escala" value="6"><span>6 dias · seg a sáb</span></label>
            </div>
          </div>
          <label class="field-label pt-span2">Observação <span class="pt-opc">(opcional)</span>
            <input class="field-input" id="pt-obs" maxlength="200" placeholder="ex.: turma de reforço para a campanha" value="${escapeHtml(t0.observacao)}">
          </label>
        </div>
        <section class="pt-previa" id="pt-previa" aria-live="polite"></section>
        <div class="pt-form-acoes">
          <span class="pt-erro small" id="pt-erro" role="alert"></span>
          <button type="button" id="pt-cancelar">Cancelar</button>
          <button type="submit" class="primary">${Icon('save')} ${novo ? 'Adicionar turma' : 'Salvar turma'}</button>
        </div>
      </form>`;
    applyIcons(body);
    const q = (s) => body.querySelector(s);
    const radio = (nome) => (body.querySelector(`input[name="${nome}"]:checked`) || {}).value;
    let escalaTocada = !!t0.escala;

    function desenharFiliais(preferida) {
      const lista = meta.filiaisPorOperacao[q('#pt-op').value] || [];
      const sel = lista.includes(preferida) ? preferida : lista[0];
      q('#pt-filial').innerHTML = lista.map(f => `<option ${f === sel ? 'selected' : ''}>${escapeHtml(f)}</option>`).join('');
    }
    // Dias úteis por semana: o que a turma já tem; senão a escala da
    // operação x filial no Cadastro Operações; senão 5.
    function sugerirEscala() {
      if (escalaTocada) return;
      const e = escalaCadastro.get(`${q('#pt-op').value}|${q('#pt-filial').value}`) || 5;
      body.querySelector(`input[name="pt-escala"][value="${e}"]`).checked = true;
    }
    function ler() {
      const num = (el) => (el.value === '' ? '' : Number(String(el.value).replace(',', '.')));
      return {
        id: novo ? null : turma.id,
        nom_operacao: q('#pt-op').value,
        unidade: q('#pt-filial').value,
        data_inicio: q('#pt-inicio').value,
        dias: num(q('#pt-dias')),
        contagem: radio('pt-contagem'),
        escala: Number(radio('pt-escala')),
        agentes: num(q('#pt-agentes')),
        observacao: q('#pt-obs').value,
      };
    }
    function previa() {
      const r = ler();
      const d = Turmas.distribuir({ ...r, agentes: r.agentes || 0 });
      const box = q('#pt-previa');
      if (!d.meses.length) {
        box.innerHTML = '<p class="small pt-previa-vazia">Preencha o início e a duração para ver como a turma se distribui pelos meses.</p>';
        return;
      }
      const temAgentes = r.agentes > 0;
      box.innerHTML = `
        <div class="pt-previa-cab"><strong>Distribuição por mês</strong>
          <span class="small">Treinamento de ${psDataBR(d.inicio)} a ${psDataBR(d.fim)}</span></div>
        <table class="pt-previa-tab">
          <thead><tr><th scope="col">Mês</th><th scope="col" class="num">Dias úteis em treinamento</th><th scope="col" class="num">Dias úteis do mês</th><th scope="col" class="num">Proporção</th><th scope="col" class="num">Agentes no mês</th></tr></thead>
          <tbody>${d.meses.map(m => `<tr><td>${escapeHtml(Fmt.mes(m.mes))}</td><td class="num">${m.dias}</td><td class="num">${m.diasMes}</td>
            <td class="num">${psFormat(m.fracao, { format: 'percent', decimals: 1 })}%</td>
            <td class="num"><strong>${temAgentes ? psFmtAgentes(m.valor) : '—'}</strong></td></tr>`).join('')}</tbody>
        </table>
        <p class="small pt-previa-nota">Feriados nacionais não contam como dia útil.${temAgentes ? '' : ' Informe a quantidade de agentes para ver os valores.'}</p>`;
    }

    desenharFiliais(t0.unidade);
    if (t0.escala) body.querySelector(`input[name="pt-escala"][value="${t0.escala}"]`).checked = true;
    sugerirEscala();
    previa();
    q('#pt-op').onchange = () => { desenharFiliais(q('#pt-filial').value); sugerirEscala(); previa(); };
    q('#pt-filial').onchange = () => { sugerirEscala(); previa(); };
    body.querySelectorAll('input[name="pt-escala"]').forEach(el => el.addEventListener('change', () => { escalaTocada = true; }));
    q('#pt-form').addEventListener('input', previa);
    q('#pt-form').addEventListener('change', previa);
    q('#pt-cancelar').onclick = close;
    q('#pt-form').onsubmit = async (e) => {
      e.preventDefault();
      const r = ler();
      const erro = !r.data_inicio ? 'Informe a data de início.'
        : !(r.dias >= 1) ? 'Informe a duração do treinamento em dias.'
        : !(r.agentes > 0) ? 'Informe a quantidade de agentes.' : '';
      if (erro) { q('#pt-erro').textContent = erro; return; }
      try {
        await Api.put('/api/turmas-adicionais', r);
        close();
        toast(novo ? 'Turma adicionada.' : 'Turma atualizada.');
        await aoSalvar();
      } catch (err) { q('#pt-erro').textContent = err.message; }
    };
    setTimeout(() => (cfg.opFixa ? q('#pt-filial') : q('#pt-op')).focus(), 0);
  }, { size: 'form' });
}

// Vigência de cada operação (Dimensionamento): o orçamento só considera os
// meses entre início e fim. Os meses reais fora dela continuam servindo de
// base para a projeção.
function psAbaVigencia() {
  const spec = { format: 'mes' };
  const colunas = [
    { key: 'inicio', label: 'Início da vigência', spec },
    { key: 'fim', label: 'Fim da vigência', spec },
  ];
  return {
    key: 'tb_vigencia',
    label: 'Vigência',
    spec,
    subLabel: null,
    agg: null,
    semMeses: true,
    note: 'Início e fim da vigência de cada operação (mês/ano, ex.: jan/27). O orçamento (Painel, Analítico e versões) só considera os meses dentro dela; os meses reais anteriores continuam servindo de base para a projeção. Nas outras abas, os meses fora da vigência aparecem hachurados.',
    async load(ctx) {
      const rows = ctx.vigencias.lista.map(v => {
        const title = v.propria ? '' : 'Sem vigência própria: usa a vigência padrão (a mais comum). Salve para fixar.';
        return {
          id: v.nom_operacao, op: v.nom_operacao, sub: '',
          cells: {
            inicio: { v: v.inicio, editable: true, title },
            fim: { v: v.fim, editable: true, title },
          },
        };
      });
      return { columns: colunas, rows };
    },
    async save(changes) {
      const porOp = new Map();
      for (const { row, col, value } of changes) {
        if (!porOp.has(row.op)) porOp.set(row.op, { nom_operacao: row.op, inicio: row.cells.inicio.v, fim: row.cells.fim.v });
        porOp.get(row.op)[col.key] = value;
      }
      for (const v of porOp.values()) await Api.put('/api/vigencia', v);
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
    cor: '#2563EB',
    curto: 'Dimensionamento',
    titulo: 'Dimensionamento',
    icon: 'sliders-horizontal',
    intro: 'Mês real (mês-base) editável; meses seguintes projetados pelo motor de cálculo e bloqueados.',
    abas: () => [...PS_DIMENS_CAMPOS.map(psAbaDimens), psAbaVigencia()],
    acoes: [{ id: 'novo-dimens', label: 'Novo registro', icon: 'plus', onClick: psNovoRegistroDimens }],
  },
  overstaff: {
    cor: '#7C3AED',
    curto: 'Overstaff',
    titulo: 'Premissas Overstaff',
    icon: 'users',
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
    cor: '#059669',
    curto: 'Receita',
    titulo: 'Premissas Receita',
    icon: 'wallet',
    abas: () => [
      psAbaUnitarios(),
      psAbaWide({ table: 'tb_cprb', label: 'CPRB (%)', format: 'percent', decimals: 2 }),
      psAbaWide({ table: 'tb_reajuste', label: 'Reajuste (%)', format: 'percent', decimals: 2 }),
      psAbaWide({ table: 'tb_bodyshop', label: 'Receita Bodyshop (R$)', format: 'currency', agg: 'sum' }),
    ],
  },
  adicionais: {
    cor: '#EA580C',
    curto: 'Adicionais',
    titulo: 'Premissas Adicionais',
    icon: 'user-plus',
    abas: () => [
      psAbaTurmas(),
      psAbaWide({ table: 'tb_spam', label: 'Spam Supervisão', format: 'number', decimals: 1 }),
      psAbaWide({ table: 'tb_jovens', label: 'Jovem Aprendiz', format: 'number', decimals: 1, agg: 'sum' }),
    ],
  },
  distribuicao: {
    cor: '#0891B2',
    curto: 'Distribuição',
    titulo: 'Distribuição (Volume & HC)',
    icon: 'pie-chart',
    abas: () => [
      psAbaWide({ table: 'tb_distribuicao_volume', label: 'Distribuição de Volume (%)', format: 'percent', decimals: 2, agg: null, subtotal: 'sum', note: 'A linha Total de cada operação precisa fechar 100% em cada mês.',
        resultado: { campo: 'volume', label: 'Volume da filial', total: 'Volume da operação', spec: { format: 'number', decimals: 0 } } }),
      psAbaWide({ table: 'tb_distribuicao_hc', label: 'Distribuição de HC (%)', format: 'percent', decimals: 2, agg: null, subtotal: 'sum', note: 'A linha Total de cada operação precisa fechar 100% em cada mês.',
        resultado: { campo: 'hc', label: 'HC da filial', total: 'HC da operação', spec: { format: 'number', decimals: 0 } } }),
    ],
  },
  ajustePremissas: {
    cor: '#DB2777',
    curto: 'Ajuste',
    titulo: 'Ajuste Premissas',
    icon: 'trending-up',
    abas: () => [
      psAbaAjuste({ key: 'ajuste_volume', label: 'Ajuste Volume (%)',
        resultado: { campo: 'volume', label: 'Volume resultante', spec: { format: 'number', decimals: 0 } } }),
      psAbaAjuste({ key: 'ajuste_tma', label: 'Ajuste TMA (%)',
        resultado: { campo: 'tma', label: 'TMA resultante (seg)', spec: { format: 'number', decimals: 1 } } }),
      psAbaAjuste({ key: 'ajuste_pausa', label: 'Ajuste Pausa (%)' }),
    ],
  },
};

// "Novo registro" do Dimensionamento: cria o registro de um mês real para uma
// operação (copiando os valores do último registro dela, quando houver). É o
// caminho para cadastrar uma operação nova ou avançar o mês-base.
function psNovoRegistroDimens(ctx, recarregar, opPadrao) {
  openModal('Novo registro de Dimensionamento', (body, close) => {
    const baseIni = (opPadrao && ctx.mesBaseDe(opPadrao)) || ctx.mesBase;
    const proximo = baseIni ? nextMonthStr(baseIni) : ctx.months[0];
    body.innerHTML = `
      <p class="small">Cria o registro de um mês <strong>real</strong> para a operação, copiando os valores do último registro dela (se houver). Depois é só ajustar os números na planilha.</p>
      <div class="field-grid">
        <label class="field-label">Operação
          <select class="field-input" id="nd-op">${ctx.meta.operacoes.map(o => `<option ${o === opPadrao ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}</select>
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
      avisoEl.textContent = psAvisoMesBase(mes, ctx.mesBaseDe(opEl.value));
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

// Texto de aviso ao criar um mês real: o mês-base é por operação, então só
// a projeção da própria operação muda.
function psAvisoMesBase(mes, baseOp) {
  if (!mes || !baseOp || mes <= baseOp) return '';
  return `${Fmt.mes(mes)} fica depois do mês-base desta operação (${Fmt.mes(baseOp)}) e passa a ser o novo mês-base dela: a projeção desta operação recomeça em ${Fmt.mes(nextMonthStr(mes))}. As demais operações não são afetadas.`;
}

// ---------- componente da planilha ----------

// Confirmação: usa a janela do próprio app quando existe (window.confirmar,
// p.ex. no artefato, onde o confirm() nativo é bloqueado); senão o nativo.
function psConfirmar(msg, opts = {}) {
  if (typeof window.confirmar === 'function') return window.confirmar(msg, opts);
  return Promise.resolve(confirm(msg));
}

// Cabeçalho de mês de um CSV -> 'AAAA-MM-01' (ou null). Aceita o rótulo que a
// exportação gera ("out/26") e o que o Excel costuma devolver depois de abrir
// e salvar o arquivo ("out-26", "out/2026", "01/10/2026", "10/2026", "2026-10").
const PS_MESES_ABREV = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
function psMesDoCabecalho(texto) {
  const t = String(texto ?? '').trim().toLowerCase().replace(/\.$/, '');
  const ano = (a) => (a.length === 2 ? `20${a}` : a);
  const fmt = (y, m) => (m >= 1 && m <= 12 ? `${y}-${String(m).padStart(2, '0')}-01` : null);
  let m = t.match(/^([a-zç]{3})[a-zç]*\.?[\/\-\s]+(\d{2}|\d{4})$/);
  if (m) { const i = PS_MESES_ABREV.indexOf(m[1]); return i >= 0 ? fmt(ano(m[2]), i + 1) : null; }
  m = t.match(/^(\d{4})-(\d{1,2})(-\d{1,2})?$/);
  if (m) return fmt(m[1], Number(m[2]));
  m = t.match(/^\d{1,2}\/(\d{1,2})\/(\d{4})$/);
  if (m) return fmt(m[2], Number(m[1]));
  m = t.match(/^(\d{1,2})\/(\d{4})$/);
  if (m) return fmt(m[2], Number(m[1]));
  return null;
}

// Alterações pendentes da planilha aberta (app.js consulta antes de trocar de
// tela, para não descartar nada sem perguntar).
window.planilhaPendente = null;

// Dois modos:
// - Todas as operações (rota #cadastro:<grupo>): os grupos (Dimensionamento,
//   Overstaff, Receita...) numa barra no topo e, abaixo, as abas do grupo.
// - Uma operação (opts.operacao, tela "Indicadores" da configuração da
//   operação): todas as abas de cadastro mensal em sequência, coloridas por
//   grupo, só com as linhas da operação e botões Anterior / Salvar e avançar.
// opts pode ser só o id do grupo inicial (string), por compatibilidade.
// Abas que viram formulário na configuração da operação (Dimensionamento e
// Unitário) não entram na sequência de Indicadores.
function psItensIndicadores() {
  return Object.keys(PS_GUIAS)
    .filter(g => g !== 'dimensionamento')
    .flatMap(g => PS_GUIAS[g].abas().filter(a => a.key !== 'tb_unitarios').map(aba => ({ guiaId: g, aba })));
}

async function renderPlanilhaPage(container, meta, opts) {
  if (!opts || typeof opts !== 'object') opts = { guia: opts };
  const modoOp = !!opts.operacao;
  const guiaIds = Object.keys(PS_GUIAS);
  const abasDe = {};
  for (const id of guiaIds) abasDe[id] = PS_GUIAS[id].abas();
  const itensOp = modoOp ? psItensIndicadores() : null;
  const st = {
    guia: guiaIds.includes(opts.guia) ? opts.guia : guiaIds[0],
    aba: modoOp ? Math.min(Math.max(Number(opts.aba) || 0, 0), itensOp.length - 1) : 0,
    busca: '',
    filial: '',
    ano: '',
    ctx: null,
    data: null,
    dirty: new Map(),  // `${rowId}||${colKey}` -> texto digitado
    opEdicao: null,    // operação em edição: só ela fica editável até salvar/descartar
    foco: null,        // { r, c } índices visíveis da última célula focada
  };
  window.planilhaPendente = () => st.dirty.size > 0;

  container.innerHTML = `
    <div class="ps${modoOp ? ' ps-compacto' : ''}">
      ${modoOp ? '' : `<div class="ps-grupos" role="tablist" aria-label="Grupo de cadastro">
        ${guiaIds.map(id => `<button type="button" role="tab" class="ps-grupo-btn" style="--g:${PS_GUIAS[id].cor}" data-guia="${id}">${Icon(PS_GUIAS[id].icon || 'table')} ${escapeHtml(PS_GUIAS[id].titulo)}</button>`).join('')}
      </div>`}
      <div class="ps-tabs" role="tablist" aria-label="Indicador" id="ps-tabs"></div>
      <p class="small ps-intro" id="ps-intro"></p>
      <div class="ps-toolbar">
        <div class="search-input ps-busca"${modoOp ? ' style="display:none"' : ''}><span data-icon="search"></span><input type="text" id="ps-busca" placeholder="Buscar operação…" aria-label="Buscar operação"></div>
        <label class="ps-filtro" id="ps-filial-wrap">Filial <select id="ps-filial"></select></label>
        <label class="ps-filtro" id="ps-ano-wrap">Ano <select id="ps-ano"></select></label>
        <div class="ps-ciclo" id="ps-ciclo" role="group" aria-label="Ciclo de projeção" hidden>
          <span class="ps-ciclo-rot">Ciclo de projeção</span>
          <input type="month" id="ps-ciclo-ini" aria-label="Início do ciclo (mês)" title="Primeiro mês do ciclo">
          <span class="small">a</span>
          <input type="month" id="ps-ciclo-fim" aria-label="Fim do ciclo (mês)" title="Último mês do ciclo">
          <span class="ps-ciclo-tag small" id="ps-ciclo-tag"></span>
          <button type="button" class="ps-ciclo-auto" id="ps-ciclo-auto" title="Volta ao ciclo automático: do primeiro mês cadastrado até dezembro do ano a orçar">Automático</button>
        </div>
        <span class="small" id="ps-info"></span>
        <span class="ps-editando" id="ps-editando" role="status" aria-live="polite"></span>
        <span class="ps-spacer"></span>
        <span id="ps-acoes"></span>
        <button type="button" id="ps-replicar" title="Copia o valor da célula selecionada para os meses seguintes da mesma linha">${Icon('arrow-right')} Replicar →</button>
        <button type="button" class="icon-btn" id="ps-export" title="Exportar a aba para CSV (serve de modelo para importar)" aria-label="Exportar a aba para CSV">${Icon('download')}</button>
        <button type="button" id="ps-importar" title="Importar um CSV no mesmo formato da exportação">${Icon('upload')} Importar</button>
        <button type="button" id="ps-descartar">Descartar</button>
        <button type="button" class="primary" id="ps-salvar">${Icon('save')} <span id="ps-salvar-txt">Salvar</span></button>
      </div>
      <div class="ps-note small" id="ps-note"></div>
      <section class="panel pt" id="ps-turmas" aria-label="Turmas de treinamento" hidden></section>
      <div class="panel ps-wrap"><table class="ps-grid" id="ps-grid"></table></div>
      ${modoOp ? `<div class="ps-seq">
        <button type="button" id="ps-ant">${Icon('arrow-right', { className: 'ps-flip' })} Anterior</button>
        <span class="small" id="ps-pos"></span>
        <button type="button" class="primary" id="ps-prox"></button>
      </div>` : ''}
      <div class="ps-legenda small">
        <span><i class="ps-sw ps-sw-dirty"></i>Alterada, ainda não salva</span>
        <span><i class="ps-sw ps-sw-calc"></i>Calculada pelo motor (bloqueada)</span>
        <span><i class="ps-sw ps-sw-ro"></i>Bloqueada</span>
        <span><i class="ps-sw ps-sw-fora"></i>Fora da vigência (não entra no orçamento)</span>
        ${modoOp ? '' : '<span><i class="ps-sw ps-sw-lock"></i>Outra operação (edite uma por vez)</span>'}
        <span>Dica: cole um bloco copiado do Excel em qualquer célula · Enter/↑/↓ mudam de linha</span>
      </div>
    </div>
  `;
  applyIcons(container);
  const $ = (sel) => container.querySelector(sel);
  const grid = $('#ps-grid');

  const lista = () => (modoOp ? itensOp : abasDe[st.guia].map(aba => ({ guiaId: st.guia, aba })));
  const item = () => lista()[st.aba];
  const guia = () => PS_GUIAS[item().guiaId];
  const aba = () => item().aba;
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
  function limparPendentes() {
    st.dirty.clear();
    st.opEdicao = null;
  }

  // Barra de grupos + abas do grupo (redesenhada ao trocar de grupo).
  function desenharAbas() {
    container.querySelectorAll('.ps-grupo-btn').forEach(b => {
      const ativo = b.dataset.guia === st.guia;
      b.classList.toggle('active', ativo);
      b.setAttribute('aria-selected', ativo ? 'true' : 'false');
    });
    $('#ps-tabs').innerHTML = lista().map((it, i) => {
      const g = PS_GUIAS[it.guiaId];
      // Modo operação: botões arredondados na cor do grupo (o grupo fica na
      // legenda de cores e no title); o selecionado fica preenchido.
      return `<button type="button" role="tab" class="ps-tab ${modoOp ? 'ps-pill' : 'ps-tab-cor'}${i === st.aba ? ' active' : ''}" style="--g:${g.cor}" aria-selected="${i === st.aba}" data-aba="${i}" title="${escapeHtml(g.titulo)}">${escapeHtml(it.aba.label)}</button>`;
    }).join('');
    $('#ps-intro').textContent = modoOp ? '' : (guia().intro || '');
    if (modoOp) {
      const ultimo = st.aba === itensOp.length - 1;
      $('#ps-pos').textContent = `Indicador ${st.aba + 1} de ${itensOp.length} · ${guia().titulo}`;
      $('#ps-ant').disabled = st.aba === 0;
      $('#ps-prox').innerHTML = ultimo ? `${Icon('check')} Salvar e concluir` : `Salvar e avançar ${Icon('arrow-right')}`;
      applyIcons($('.ps-seq'));
    }
    $('#ps-acoes').innerHTML = (guia().acoes || []).map(a => `<button type="button" data-acao="${a.id}">${Icon(a.icon)} ${escapeHtml(a.label)}</button>`).join('');
    applyIcons($('#ps-acoes'));
  }

  async function carregar() {
    grid.innerHTML = '<tbody><tr><td><div class="empty-state">Carregando…</div></td></tr></tbody>';
    st.ctx = await psContexto(meta);
    st.data = await aba().load(st.ctx);
    if (modoOp) st.data.rows = st.data.rows.filter(r => r.op === opts.operacao);
    st.foco = null;
    // Filtros que dependem da aba.
    const filiais = [...new Set(st.data.rows.map(r => r.sub))].filter(Boolean);
    $('#ps-filial-wrap').style.display = aba().subLabel === 'Filial' && !modoOp ? '' : 'none';
    if (aba().subLabel !== 'Filial' || !filiais.includes(st.filial)) st.filial = '';
    $('#ps-filial').innerHTML = `<option value="">Todas</option>${filiais.map(f => `<option ${f === st.filial ? 'selected' : ''}>${escapeHtml(f)}</option>`).join('')}`;
    const anos = [...new Set(st.data.columns.filter(c => c.mes).map(c => c.mes.slice(0, 4)))];
    $('#ps-ano-wrap').style.display = anos.length > 1 ? '' : 'none';
    if (!anos.includes(st.ano)) st.ano = '';
    $('#ps-ano').innerHTML = `<option value="">Todos</option>${anos.map(a => `<option ${a === st.ano ? 'selected' : ''}>${a}</option>`).join('')}`;
    const notas = [aba().note];
    if (!aba().semMeses) {
      const baseOp = modoOp ? st.ctx.mesBaseDe(opts.operacao) : null;
      if (baseOp) notas.push(`Mês-base desta operação (último mês real): ${Fmt.mes(baseOp)}.`);
      else if (!modoOp && st.ctx.mesBase) notas.push('Mês-base por operação: o último mês real de cada uma.');
    }
    $('#ps-note').textContent = notas.filter(Boolean).join(' ');
    // Aba de turmas: a grade é resultado (só leitura), sem edição por célula.
    for (const s of ['#ps-replicar', '#ps-importar', '#ps-descartar', '#ps-salvar']) $(s).style.display = aba().turmas ? 'none' : '';
    desenharCiclo();
    desenhar();
  }

  // Ciclo de projeção (só na guia Dimensionamento): mês de início e de fim das
  // colunas de todas as planilhas de cadastro e da projeção.
  function desenharCiclo() {
    const box = $('#ps-ciclo');
    const visivel = !modoOp && st.guia === 'dimensionamento';
    box.hidden = !visivel;
    if (!visivel) return;
    const c = st.ctx.ciclo || st.ctx.cicloAuto;
    $('#ps-ciclo-ini').value = c.inicio.slice(0, 7);
    $('#ps-ciclo-fim').value = c.fim.slice(0, 7);
    $('#ps-ciclo-tag').textContent = st.ctx.ciclo ? `${st.ctx.months.length} meses` : `Automático · ${st.ctx.months.length} meses`;
    $('#ps-ciclo-auto').hidden = !st.ctx.ciclo;
  }

  async function mudarCiclo(limpar) {
    if (st.dirty.size) {
      toast('Salve ou descarte as alterações antes de mudar o ciclo.', true);
      desenharCiclo();
      return;
    }
    const ini = $('#ps-ciclo-ini').value, fim = $('#ps-ciclo-fim').value;
    if (!limpar && (!ini || !fim)) return;
    try {
      await Api.put('/api/ciclo-projecao', limpar ? {} : { inicio: ini + '-01', fim: fim + '-01' });
      st.ano = '';
      await carregar();
      toast(limpar ? 'Ciclo de projeção automático.' : `Ciclo de projeção: ${Fmt.mes(ini + '-01')} a ${Fmt.mes(fim + '-01')}.`);
    } catch (e) { toast(e.message, true); desenharCiclo(); }
  }

  // Painel de turmas (aba Contratações Adicionais): segue a busca e o
  // filtro de filial da planilha; na tela da operação, só as dela.
  function turmasVisiveis() {
    const b = st.busca.trim().toLowerCase();
    return (st.data.turmas || []).filter(t => (!modoOp || t.nom_operacao === opts.operacao)
      && (!b || String(t.nom_operacao).toLowerCase().includes(b))
      && (!st.filial || t.unidade === st.filial));
  }
  function desenharTurmas() {
    const box = $('#ps-turmas');
    const ativo = !!aba().turmas;
    box.hidden = !ativo;
    if (!ativo) { box.innerHTML = ''; return; }
    const doEscopo = (st.data.turmas || []).filter(t => !modoOp || t.nom_operacao === opts.operacao);
    const lista = turmasVisiveis();
    const conta = lista.length === doEscopo.length ? `${doEscopo.length} turma(s)` : `${lista.length} de ${doEscopo.length} turma(s)`;
    box.innerHTML = `
      <div class="pt-cab">
        <div class="pt-cab-txt">
          <h3>Turmas de treinamento</h3>
          <p class="small">Cada turma soma os agentes nos meses do treinamento, na proporção dos dias úteis do mês que o período ocupa.</p>
        </div>
        <span class="pt-conta small">${conta}</span>
        <button type="button" class="primary" id="pt-nova">${Icon('plus')} Nova turma</button>
      </div>
      ${lista.length ? `<div class="pt-lista-wrap"><table class="pt-lista">
        <thead><tr>
          ${modoOp ? '' : '<th scope="col">Operação</th>'}<th scope="col">Filial</th><th scope="col">Início</th><th scope="col">Fim</th>
          <th scope="col">Duração</th><th scope="col">Semana</th><th scope="col" class="num">Agentes</th>
          <th scope="col">Agentes por mês</th><th scope="col">Observação</th><th scope="col"><span class="pt-oculto">Ações</span></th>
        </tr></thead>
        <tbody>${lista.map(t => {
          const d = Turmas.distribuir(t);
          return `<tr data-id="${escapeHtml(t.id)}">
            ${modoOp ? '' : `<td class="pt-op" title="${escapeHtml(t.nom_operacao)}">${escapeHtml(t.nom_operacao)}</td>`}
            <td>${escapeHtml(t.unidade || '')}</td>
            <td class="pt-data">${psDataBR(d.inicio)}</td>
            <td class="pt-data">${psDataBR(d.fim)}</td>
            <td>${t.dias} ${t.contagem === 'uteis' ? 'dias úteis' : 'dias corridos'}</td>
            <td>${Number(t.escala) === 6 ? '6 dias' : '5 dias'}</td>
            <td class="num"><strong>${psFmtAgentes(t.agentes)}</strong></td>
            <td><div class="pt-chips">${d.meses.map(m => `<span class="pt-chip" title="${m.dias} de ${m.diasMes} dias úteis do mês">${escapeHtml(Fmt.mes(m.mes))} <b>${psFmtAgentes(m.valor)}</b></span>`).join('')}</div></td>
            <td class="pt-obs" title="${escapeHtml(t.observacao || '')}">${escapeHtml(t.observacao || '')}</td>
            <td class="pt-acoes">
              <button type="button" class="icon-btn" data-editar title="Editar turma" aria-label="Editar turma">${Icon('pencil')}</button>
              <button type="button" class="icon-btn" data-copiar title="Copiar turma (abre o formulário com os mesmos dados)" aria-label="Copiar turma">${Icon('copy')}</button>
              <button type="button" class="icon-btn" data-excluir title="Excluir turma" aria-label="Excluir turma">${Icon('trash-2')}</button>
            </td>
          </tr>`;
        }).join('')}</tbody></table></div>`
        : `<div class="empty-state">${doEscopo.length ? 'Nenhuma turma para os filtros escolhidos.' : 'Nenhuma turma cadastrada. Clique em <strong>Nova turma</strong> para começar.'}</div>`}`;
    applyIcons(box);
  }
  $('#ps-turmas').addEventListener('click', async (e) => {
    const cfg = { opFixa: modoOp ? opts.operacao : null, filial: st.filial };
    if (e.target.closest('#pt-nova')) { psFormTurma(meta, null, cfg, carregar); return; }
    const tr = e.target.closest('tr[data-id]');
    const t = tr && (st.data.turmas || []).find(x => x.id === tr.dataset.id);
    if (!t) return;
    if (e.target.closest('[data-editar]')) psFormTurma(meta, t, cfg, carregar);
    else if (e.target.closest('[data-copiar]')) psFormTurma(meta, { ...t, id: null }, cfg, carregar);
    else if (e.target.closest('[data-excluir]')) {
      const ok = await psConfirmar(`Excluir a turma de ${psDataBR(t.data_inicio)} (${t.nom_operacao} · ${t.unidade}, ${psFmtAgentes(t.agentes)} agentes)?`, { ok: 'Excluir', perigo: true });
      if (!ok) return;
      try {
        await Api.del('/api/turmas-adicionais', { id: t.id });
        toast('Turma excluída.');
        await carregar();
      } catch (err) { toast(err.message, true); }
    }
  });

  function celulaHtml(row, col, r, c) {
    const cell = row.cells[col.key] || { v: null, editable: false };
    const spec = specDe(col);
    const avisoVig = 'Fora da vigência da operação: não entra no orçamento';
    if (!cell.editable) {
      const cls = (cell.calc ? 'ps-ro ps-calc' : 'ps-ro') + (cell.fora ? ' ps-fora' : '');
      const title = [cell.title, cell.fora ? avisoVig : ''].filter(Boolean).join(' · ');
      return `<td class="${cls}" title="${escapeHtml(title)}">${escapeHtml(psFormat(cell.v, spec))}</td>`;
    }
    const k = dkey(row, col);
    const sujo = st.dirty.has(k);
    const texto = sujo ? st.dirty.get(k) : psFormat(cell.v, spec);
    const aria = `${row.op}${row.sub ? ', ' + row.sub : ''}, ${col.label}`;
    if (spec.format === 'select') {
      const opts = ['', ...spec.options];
      return `<td class="ps-ed${sujo ? ' ps-dirty' : ''}${cell.fora ? ' ps-fora' : ''}"><select class="ps-in" data-r="${r}" data-c="${c}" aria-label="${escapeHtml(aria)}">${opts.map(o => `<option value="${escapeHtml(o)}" ${o === texto ? 'selected' : ''}>${escapeHtml(o || '—')}</option>`).join('')}</select></td>`;
    }
    return `<td class="ps-ed${sujo ? ' ps-dirty' : ''}${cell.fora ? ' ps-fora' : ''}"${cell.fora ? ` title="${escapeHtml(avisoVig + ' (serve de base para a projeção)')}"` : (cell.title ? ` title="${escapeHtml(cell.title)}"` : '')}><input class="ps-in" inputmode="${spec.format === 'mes' ? 'text' : 'decimal'}" data-r="${r}" data-c="${c}" value="${escapeHtml(texto)}" aria-label="${escapeHtml(aria)}"></td>`;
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
    // Modo operação: sem a coluna Operação (redundante — a tela já é da
    // operação); a 1ª coluna é a filial/tipo, ou o nome do indicador.
    const mostraOp = !modoOp;
    const rotuloSub = a.subLabel || (modoOp || a.resultado ? 'Indicador' : null);
    let html = `<thead><tr>
      ${mostraOp ? '<th scope="col" class="ps-c-op">Operação</th>' : ''}
      ${rotuloSub ? `<th scope="col" class="ps-c-sub">${rotuloSub}</th>` : ''}
      ${cols.map(c => `<th scope="col" class="ps-c-val">${escapeHtml(c.label)}</th>`).join('')}
      ${colLinha ? `<th scope="col" class="ps-c-val ps-c-agg">${nomeAgg}</th>` : ''}
    </tr></thead><tbody>`;
    if (!rows.length) {
      html += `<tr><td colspan="${cols.length + 3}"><div class="empty-state">Nenhuma linha para os filtros escolhidos.</div></td></tr>`;
    }
    // Abas com linha Total e resultado (Distribuição): primeiro as linhas de
    // entrada (% por filial + Total); abaixo, separado por um título, os
    // números calculados (uma linha por filial + total da operação).
    const resultadoAbaixo = !!(a.subtotal && a.resultado);
    let calculadas = '';
    rows.forEach((row, r) => {
      const inicioGrupo = r === 0 || rows[r - 1].op !== row.op;
      // Operação com mais de uma linha (várias filiais/tipos): o nome aparece
      // uma vez só, numa célula mesclada que cobre todas as linhas dela (e a
      // linha Total, quando a aba tem subtotal).
      let celulaOp = '';
      if (inicioGrupo && mostraOp) {
        let fim = r + 1;
        while (fim < rows.length && rows[fim].op === row.op) fim++;
        const linhas = fim - r;
        const span = linhas * (a.resultado ? 2 : 1) + (a.subtotal ? 1 : 0) + (a.subtotal && a.resultado?.total ? 1 : 0)
          + (resultadoAbaixo ? 1 : 0);
        celulaOp = `<th scope="rowgroup" class="ps-c-op${span > 1 ? ' ps-mesclada' : ''}" rowspan="${span}" title="${escapeHtml(row.op)}">${escapeHtml(row.op)}</th>`;
      }
      html += `<tr class="${inicioGrupo ? 'ps-grupo' : ''}" data-row="${r}">
        ${celulaOp}
        ${rotuloSub ? `<td class="ps-c-sub">${escapeHtml(a.subLabel ? row.sub : a.label)}</td>` : ''}
        ${cols.map((col, c) => celulaHtml(row, col, r, c)).join('')}
        ${colLinha ? `<td class="ps-agg" data-agg-row="${r}"></td>` : ''}
      </tr>`;
      // Linha calculada do indicador resultante (preenchida em atualizarAgregados).
      if (a.resultado) {
        const linhaRes = `<tr class="ps-resultado" data-res-row="${r}">
          <td class="ps-c-sub ps-res-rot"${resultadoAbaixo ? ` title="${escapeHtml(a.resultado.label + ' · ' + row.sub)}"` : ''}>${escapeHtml(resultadoAbaixo ? row.sub : a.resultado.label)}</td>
          ${cols.map((col, c) => `<td class="ps-ro ps-res" data-res-c="${c}"></td>`).join('')}
          ${colLinha ? '<td></td>' : ''}
        </tr>`;
        if (resultadoAbaixo) calculadas += linhaRes;
        else html += linhaRes;
      }
      const fimGrupo = r === rows.length - 1 || rows[r + 1].op !== row.op;
      if (a.subtotal && fimGrupo) {
        html += `<tr class="ps-subtotal" data-sub-op="${escapeHtml(row.op)}"><td class="ps-c-sub"><strong>Total</strong></td>
          ${cols.map((col, c) => `<td class="ps-agg" data-sub-c="${c}"></td>`).join('')}</tr>`;
        if (resultadoAbaixo) {
          html += `<tr class="ps-res-cab"><td class="ps-c-sub" colspan="${cols.length + 1 + (colLinha ? 1 : 0)}">${Icon('sigma', { size: 13 })} ${escapeHtml(a.resultado.label)} <span>· calculado (só leitura)</span></td></tr>`
            + calculadas;
          calculadas = '';
        }
        if (a.resultado && a.resultado.total) {
          html += `<tr class="ps-resultado ps-res-total" data-res-total-op="${escapeHtml(row.op)}"><td class="ps-c-sub ps-res-rot">${escapeHtml(a.resultado.total)}</td>
            ${cols.map((col, c) => `<td class="ps-ro ps-res" data-res-c="${c}"></td>`).join('')}</tr>`;
        }
      }
    });
    html += '</tbody>';
    if (temMeses && a.agg && rows.length) {
      html += `<tfoot><tr>${mostraOp ? `<th scope="row" class="ps-c-op">${nomeAgg} do mês</th>${rotuloSub ? '<td class="ps-c-sub"></td>' : ''}` : `<th scope="row" class="ps-c-sub">${nomeAgg} do mês</th>`}
        ${cols.map((col, c) => `<td class="ps-agg" data-foot-c="${c}"></td>`).join('')}<td class="ps-agg" data-foot-all></td></tr></tfoot>`;
    }
    grid.innerHTML = html;
    // Aba de vigência: duas colunas de mês, tabela estreita.
    grid.classList.toggle('ps-grid-vig', a.key === 'tb_vigencia');
    desenharTurmas();
    aplicarBloqueio();
    atualizarAgregados();
    atualizarBarra();
  }

  // Uma operação por vez: enquanto houver alteração pendente numa operação,
  // as células das outras ficam travadas até Salvar ou Descartar.
  function aplicarBloqueio() {
    const rows = visibleRows();
    grid.querySelectorAll('.ps-in').forEach(el => {
      const row = rows[Number(el.dataset.r)];
      const travada = !!st.opEdicao && row.op !== st.opEdicao;
      el.disabled = travada;
      const td = el.closest('td');
      td.classList.toggle('ps-lock', travada);
      if (travada) td.title = `Salve ou descarte as alterações de ${st.opEdicao} para editar outra operação`;
      else td.removeAttribute('title');
    });
    const chip = $('#ps-editando');
    chip.innerHTML = st.opEdicao ? `${Icon('pencil')} Editando: <strong>${escapeHtml(st.opEdicao)}</strong>` : '';
    if (st.opEdicao) applyIcons(chip);
  }

  function atualizarAgregados() {
    const cols = visibleCols();
    const rows = visibleRows();
    const a = aba();
    const spec = a.spec;
    if (a.resultado) {
      const rs = a.resultado.spec;
      rows.forEach((row, r) => {
        const tr = grid.querySelector(`tr[data-res-row="${r}"]`);
        if (!tr) return;
        cols.forEach((col, c) => {
          const el = tr.querySelector(`[data-res-c="${c}"]`);
          const b = row.resultado && row.resultado[col.mes];
          el.classList.remove('ps-res-alt', 'ps-invalid');
          if (b && b.bases) {
            // Distribuição: Σ ARRED(total da operação × % da filial), como o motor.
            const pct = valorAtual(row, col);
            if (typeof pct === 'number' && Number.isNaN(pct)) { el.textContent = '—'; el.classList.add('ps-invalid'); el.title = 'Percentual inválido'; return; }
            if (pct == null) { el.textContent = ''; el.title = 'Sem % informado para a filial neste mês'; return; }
            const total = b.bases.reduce((s, x) => s + (Number(x) || 0), 0);
            const v = b.bases.reduce((s, x) => s + Math.round((Number(x) || 0) * pct), 0);
            el.textContent = psFormat(v, rs);
            el.classList.toggle('ps-res-alt', st.dirty.has(dkey(row, col)));
            el.title = `${psFormat(total, rs)} (${b.real ? 'mês real' : 'projetado'}) × ${psFormat(pct, a.spec)}% = ${psFormat(v, rs)}`;
            return;
          }
          if (!b || b.v == null) { el.textContent = ''; el.title = 'Sem dado de Dimensionamento neste mês'; return; }
          if (b.real) { el.textContent = psFormat(b.v, rs); el.title = 'Mês real: valor cadastrado no Dimensionamento (sem ajuste)'; return; }
          const pct = valorAtual(row, col);
          if (typeof pct === 'number' && Number.isNaN(pct)) { el.textContent = '—'; el.classList.add('ps-invalid'); el.title = 'Percentual inválido'; return; }
          const v = b.v * (1 + (pct || 0));
          el.textContent = psFormat(v, rs);
          el.classList.toggle('ps-res-alt', !!pct);
          el.title = pct
            ? `Sem ajuste: ${psFormat(b.v, rs)} · com ${psFormat(pct, a.spec)}%: ${psFormat(v, rs)}`
            : 'Projeção do motor, sem ajuste';
        });
      });
    }
    // Total da operação (base da distribuição), abaixo da linha Total.
    grid.querySelectorAll('tr[data-res-total-op]').forEach(tr => {
      const row = st.data.rows.find(x => x.op === tr.dataset.resTotalOp);
      cols.forEach((col, c) => {
        const el = tr.querySelector(`[data-res-c="${c}"]`);
        const b = row && row.resultado && row.resultado[col.mes];
        if (!b || !b.bases) { el.textContent = ''; return; }
        el.textContent = psFormat(b.bases.reduce((s, x) => s + (Number(x) || 0), 0), a.resultado.spec);
        el.title = b.real ? 'Mês real: total cadastrado no Dimensionamento' : 'Projeção do motor (com Ajuste de Premissas)';
      });
    });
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
    $('#ps-importar').disabled = n > 0;
    $('#ps-importar').title = n ? 'Salve ou descarte as alterações antes de importar' : 'Importar um CSV no mesmo formato da exportação';
    const rows = visibleRows();
    const ops = new Set(rows.map(r => r.op)).size;
    $('#ps-info').textContent = modoOp ? `${rows.length} linha(s)` : `${ops} operação(ões) · ${rows.length} linha(s)`;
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
    if (st.opEdicao && row.op !== st.opEdicao) {
      // Não deveria acontecer (a célula fica desabilitada), mas por garantia.
      el.value = original;
      return;
    }
    const k = dkey(row, col);
    const igual = el.value === original || (spec.format !== 'select' && psToRaw(el.value, spec) === (row.cells[col.key]?.v ?? null));
    if (igual) st.dirty.delete(k);
    else st.dirty.set(k, el.value);
    const td = el.closest('td');
    td.classList.toggle('ps-dirty', !igual);
    const raw = psToRaw(el.value, spec);
    td.classList.toggle('ps-invalid', typeof raw === 'number' && Number.isNaN(raw));
    const antes = st.opEdicao;
    st.opEdicao = st.dirty.size ? (st.opEdicao || row.op) : null;
    if (st.opEdicao !== antes) aplicarBloqueio();
    atualizarAgregados();
    atualizarBarra();
  }

  // Célula editável (e não travada por outra operação em edição).
  function inputEm(r, c) {
    const el = grid.querySelector(`.ps-in[data-r="${r}"][data-c="${c}"]`);
    return el && !el.disabled ? el : null;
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
  grid.addEventListener('click', (e) => {
    if (e.target.closest('td.ps-lock')) {
      toast(`Uma operação por vez: salve ou descarte as alterações de ${st.opEdicao} antes de editar outra.`, true);
    }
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
  // linhas): preenche a partir da célula colada; células bloqueadas (ou de
  // outra operação) são puladas, mas contam posição — o bloco não "escorrega".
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
      ? `${aplicadas} célula(s) colada(s); ${puladas} ignorada(s) (bloqueadas, de outra operação ou fora da grade).`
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

  // Grava as alterações pendentes; devolve true se gravou (ou não havia nada).
  async function salvar() {
    if (!st.dirty.size) return true;
    const changes = [];
    const erros = [];
    for (const [k, texto] of st.dirty) {
      const [rowId, colKey] = k.split('||');
      const row = st.data.rows.find(x => x.id === rowId);
      const col = st.data.columns.find(x => x.key === colKey);
      if (!row || !col) continue;
      const value = psToRaw(texto, specDe(col));
      if (typeof value === 'number' && Number.isNaN(value)) {
        erros.push(`${row.op}${row.sub ? ' · ' + row.sub : ''} · ${col.label}: "${texto}" ${specDe(col).format === 'mes' ? 'não é um mês válido (use jan/27 ou 01/2027)' : 'não é um número'}`);
        continue;
      }
      changes.push({ row, col, cell: row.cells[col.key] || {}, value });
    }
    if (erros.length) { showImportErrors('Há células com valor inválido', erros); return false; }
    const btn = $('#ps-salvar');
    btn.disabled = true;
    $('#ps-salvar-txt').textContent = 'Salvando…';
    try {
      await aba().save(changes, st.ctx);
      limparPendentes();
      toast(`${changes.length} célula(s) salva(s).`);
      await carregar();
      return true;
    } catch (e) {
      toast('Erro ao salvar: ' + e.message, true);
      atualizarBarra();
      return false;
    }
  }
  $('#ps-salvar').onclick = salvar;

  if (modoOp) {
    $('#ps-ant').onclick = async () => {
      if (st.aba === 0 || !(await podeSair())) return;
      st.aba--;
      desenharAbas();
      await carregar();
    };
    $('#ps-prox').onclick = async () => {
      if (!(await salvar())) return;
      if (st.aba === itensOp.length - 1) { if (opts.onFim) opts.onFim(); return; }
      st.aba++;
      desenharAbas();
      await carregar();
      container.scrollIntoView({ block: 'start' });
    };
  }

  $('#ps-descartar').onclick = async () => {
    if (!st.dirty.size) return;
    if (!(await psConfirmar(`Descartar ${st.dirty.size} alteração(ões) não salva(s) de ${st.opEdicao}?`, { ok: 'Descartar', perigo: true }))) return;
    limparPendentes();
    desenhar();
  };

  function linhasExportacao() {
    const cols = visibleCols();
    const a = aba();
    const linhas = [['Operação', ...(a.subLabel ? [a.subLabel] : []), ...cols.map(c => c.label)]];
    for (const row of visibleRows()) {
      linhas.push([row.op, ...(a.subLabel ? [row.sub] : []), ...cols.map(c => psFormat(valorAtual(row, c), specDe(c)))]);
    }
    return linhas;
  }
  $('#ps-export').onclick = () => {
    ExportUtil.downloadCsv(sanitizeFileName(`${guia().titulo}_${aba().label}.csv`.replace(/\s+/g, '_')), linhasExportacao());
  };

  // Importar: CSV no mesmo formato da exportação (Operação; Filial/Tipo; um
  // mês por coluna). Célula vazia no arquivo = não mexe. Células bloqueadas
  // (projetadas pelo motor, meses reais do Ajuste...) são ignoradas e
  // contadas no resumo. Grava direto, depois de confirmar — é a forma de
  // atualizar várias operações de uma vez.
  async function importar() {
    if (st.dirty.size) { toast('Salve ou descarte as alterações antes de importar.', true); return; }
    const file = await pickFile('.csv,text/csv');
    if (!file) return;
    const a = aba();
    const titulo = `Erros na planilha · ${a.label}`;
    const linhas = ExportUtil.parseCsv(await file.text()).filter(l => l.some(c => String(c ?? '').trim() !== ''));
    if (linhas.length < 2) { showImportErrors(titulo, ['O arquivo não tem linhas de dados (a 1ª linha é o cabeçalho).']); return; }

    const norm = (s) => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const cab = linhas[0].map(norm);
    const erros = [];
    const iOp = cab.indexOf('operacao');
    const iSub = a.subLabel ? cab.indexOf(norm(a.subLabel)) : -1;
    if (iOp < 0) erros.push('Falta a coluna "Operação".');
    if (a.subLabel && iSub < 0) erros.push(`Falta a coluna "${a.subLabel}".`);
    const colunaDe = new Map(); // índice no arquivo -> coluna da aba
    linhas[0].forEach((bruto, i) => {
      if (i === iOp || i === iSub || !String(bruto ?? '').trim()) return;
      const t = norm(bruto);
      if (t === 'total' || t === 'media') return; // coluna de agregado: informativa
      const mes = psMesDoCabecalho(bruto);
      const col = st.data.columns.find(c => (mes && c.mes === mes) || norm(c.label) === t);
      if (!col) { erros.push(`Coluna ${i + 1}: "${String(bruto).trim()}" não é um mês/campo desta aba.`); return; }
      if ([...colunaDe.values()].includes(col)) { erros.push(`Coluna "${col.label}" aparece mais de uma vez.`); return; }
      colunaDe.set(i, col);
    });
    if (!colunaDe.size && !erros.length) erros.push('Nenhuma coluna de mês/campo reconhecida no cabeçalho.');
    if (erros.length) { showImportErrors(titulo, erros); return; }

    const changes = [];
    const vistos = new Set();
    const operacoes = new Set();
    let bloqueadas = 0;
    let iguais = 0;
    for (let i = 1; i < linhas.length; i++) {
      const lin = linhas[i];
      const linhaNo = i + 1;
      const op = String(lin[iOp] ?? '').trim();
      const sub = a.subLabel ? String(lin[iSub] ?? '').trim() : '';
      if (!op) { erros.push(`Linha ${linhaNo}: "Operação" em branco.`); continue; }
      const row = st.data.rows.find(x => norm(x.op) === norm(op) && (!a.subLabel || norm(x.sub) === norm(sub)));
      if (!row) {
        erros.push(`Linha ${linhaNo}: ${op}${a.subLabel ? ' · ' + sub : ''} não existe nesta aba${a.subLabel === 'Filial' ? ' (confira o Cadastro Operações)' : ''}.`);
        continue;
      }
      if (vistos.has(row.id)) { erros.push(`Linha ${linhaNo}: ${op}${a.subLabel ? ' · ' + sub : ''} repetida no arquivo.`); continue; }
      vistos.add(row.id);
      for (const [idx, col] of colunaDe) {
        const texto = String(lin[idx] ?? '').trim();
        if (!texto) continue;
        const cell = row.cells[col.key];
        if (!cell || !cell.editable) { bloqueadas++; continue; }
        const spec = specDe(col);
        const value = psToRaw(texto, spec);
        if (typeof value === 'number' && Number.isNaN(value)) {
          erros.push(`Linha ${linhaNo}, ${col.label}: "${texto}" não é um número.`);
          continue;
        }
        if (spec.format === 'select' && value != null && !spec.options.includes(value)) {
          erros.push(`Linha ${linhaNo}, ${col.label}: "${texto}" não é válido (use: ${spec.options.join(', ')}).`);
          continue;
        }
        const atual = cell.v ?? null;
        if (value === atual || (typeof value === 'number' && typeof atual === 'number' && Math.abs(value - atual) < 1e-9)) { iguais++; continue; }
        changes.push({ row, col, cell, value });
        operacoes.add(row.op);
      }
    }
    if (erros.length) { showImportErrors(titulo, erros); return; }
    if (!changes.length) {
      toast(`Nada a importar: nenhum valor diferente do que já está gravado${bloqueadas ? ` (${bloqueadas} célula(s) bloqueada(s) ignorada(s))` : ''}.`, true);
      return;
    }
    const resumo = `Importar ${changes.length} célula(s) em ${operacoes.size} operação(ões) na aba "${a.label}"?`
      + (iguais ? ` ${iguais} valor(es) já iguais ficam como estão.` : '')
      + (bloqueadas ? ` ${bloqueadas} célula(s) bloqueada(s) (calculadas pelo motor ou sem efeito) serão ignoradas.` : '');
    if (!(await psConfirmar(resumo, { ok: 'Importar' }))) return;
    try {
      await a.save(changes, st.ctx);
      toast(`${changes.length} célula(s) importada(s) em ${operacoes.size} operação(ões).`);
      await carregar();
    } catch (e) { toast('Erro ao importar: ' + e.message, true); }
  }
  $('#ps-importar').onclick = importar;

  async function podeSair() {
    if (!st.dirty.size) return true;
    if (!(await psConfirmar(`Há ${st.dirty.size} alteração(ões) não salva(s) de ${st.opEdicao}. Trocar de aba e descartá-las?`, { ok: 'Trocar de aba', perigo: true }))) return false;
    limparPendentes();
    return true;
  }
  container.querySelector('.ps-grupos')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('.ps-grupo-btn');
    if (!btn || btn.dataset.guia === st.guia || !(await podeSair())) return;
    st.guia = btn.dataset.guia;
    st.aba = 0;
    desenharAbas();
    await carregar();
  });
  $('#ps-tabs').addEventListener('click', async (e) => {
    const btn = e.target.closest('.ps-tab');
    if (!btn) return;
    const i = Number(btn.dataset.aba);
    if (i === st.aba || !(await podeSair())) return;
    st.aba = i;
    desenharAbas();
    await carregar();
  });
  $('#ps-acoes').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-acao]');
    if (!btn) return;
    if (st.dirty.size) { toast('Salve ou descarte as alterações antes.', true); return; }
    const acao = (guia().acoes || []).find(x => x.id === btn.dataset.acao);
    if (acao) acao.onClick(st.ctx, carregar);
  });
  $('#ps-busca').oninput = (e) => { st.busca = e.target.value; st.foco = null; desenhar(); };
  $('#ps-filial').onchange = (e) => { st.filial = e.target.value; st.foco = null; desenhar(); };
  $('#ps-ano').onchange = (e) => { st.ano = e.target.value; st.foco = null; desenhar(); };
  $('#ps-ciclo-ini').onchange = () => mudarCiclo(false);
  $('#ps-ciclo-fim').onchange = () => mudarCiclo(false);
  $('#ps-ciclo-auto').onclick = () => mudarCiclo(true);

  desenharAbas();
  await carregar();
}
