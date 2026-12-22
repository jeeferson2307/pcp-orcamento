// ---------------------------------------------------------------
// Gráficos do Painel Gerencial — React + Chart.js (react-chartjs-2).
// As bibliotecas vêm do pacote local js/lib/charts-react.js (React 18,
// Chart.js 4, react-chartjs-2 5 e chartjs-plugin-datalabels), exposto em
// window.PcpCharts — o sistema continua rodando sem internet.
// Cada gráfico ocupa uma linha inteira, com resumo do período no cabeçalho,
// rótulo de valor em todos os meses e meses projetados em tom mais claro.
// ---------------------------------------------------------------

// Rótulo de eixo e de dado: valor cheio, sem abreviar (nada de "mil"/"mi").
// Moeda na máscara 192.000,22 (milhar com ponto, 2 casas, sem "R$" para
// caber no gráfico); inteiro com milhar (531.500); percentual e decimal
// como no restante do sistema (Fmt.display).
function formatAxisValue(v, format) {
  if (v == null || Number.isNaN(v)) return '';
  if (format === 'currency') return v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (format === 'percent' || format === 'decimal1') return Fmt.display(v, format);
  return Math.round(v).toLocaleString('pt-BR');
}

function pgCor(n) {
  return getComputedStyle(document.documentElement).getPropertyValue(`--chart-${n}`).trim() || '#2A78D6';
}
function pgVar(nome, padrao) {
  return getComputedStyle(document.documentElement).getPropertyValue(nome).trim() || padrao;
}
function pgAlpha(hex, a) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return hex;
  return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${a})`;
}

// Resumo do período mostrado no cabeçalho de cada gráfico.
function pgResumo(porMes, valores, { aditivo, format, media }) {
  const n = valores.length;
  if (!n) return [];
  let iMax = 0, iMin = 0;
  valores.forEach((v, i) => { if (v > valores[iMax]) iMax = i; if (v < valores[iMin]) iMin = i; });
  const soma = valores.reduce((s, v) => s + v, 0);
  const primeiro = valores[0], ultimo = valores[n - 1];
  let variacao = '—';
  if (n > 1) {
    if (format === 'percent') {
      const pp = (ultimo - primeiro) * 100;
      variacao = `${pp >= 0 ? '+' : ''}${pp.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} p.p.`;
    } else if (primeiro) {
      const pct = (ultimo / primeiro - 1) * 100;
      variacao = `${pct >= 0 ? '+' : ''}${pct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
    }
  }
  const itens = [];
  if (aditivo) itens.push({ rotulo: 'Total do período', valor: Fmt.display(soma, format) });
  itens.push({ rotulo: aditivo ? 'Média/mês' : 'Média do período', valor: Fmt.display(media ?? soma / n, format) });
  itens.push({ rotulo: 'Máximo', valor: Fmt.display(valores[iMax], format), sub: Fmt.mes(porMes[iMax].mes) });
  itens.push({ rotulo: 'Mínimo', valor: Fmt.display(valores[iMin], format), sub: Fmt.mes(porMes[iMin].mes) });
  itens.push({ rotulo: 'Variação', valor: variacao, sub: n > 1 ? `${Fmt.mes(porMes[0].mes)} → ${Fmt.mes(porMes[n - 1].mes)}` : '' });
  return itens;
}

// Variação contra o mês anterior, para o tooltip.
function pgDelta(valores, i, format) {
  if (i <= 0) return null;
  const a = valores[i - 1], b = valores[i];
  if (format === 'percent') {
    const pp = (b - a) * 100;
    return `vs mês anterior: ${pp >= 0 ? '+' : ''}${pp.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} p.p.`;
  }
  if (!a) return null;
  const pct = (b / a - 1) * 100;
  return `vs mês anterior: ${pct >= 0 ? '+' : ''}${pct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
}

// Opções comuns a todos os gráficos.
function pgOpcoesBase({ format, porMes, principal, beginAtZero, extraTooltip }) {
  const texto = pgVar('--text', '#1F1E1A');
  const fraco = pgVar('--text-faint', '#8A8878');
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 250 },
    layout: { padding: { top: 26, right: 12, left: 4 } },
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: false },
      datalabels: {
        display: 'auto',
        color: texto,
        // Moeda vai com valor cheio (192.000,22): fonte menor para caber.
        font: { size: format === 'currency' ? 10 : 11, weight: 600 },
        anchor: 'end', align: 'end', offset: 2, clamp: true,
        formatter: v => formatAxisValue(v, format),
      },
      tooltip: {
        backgroundColor: pgVar('--sidebar-bg', '#1E2740'),
        padding: 10, boxPadding: 4,
        titleFont: { size: 12, weight: 600 }, bodyFont: { size: 12 }, footerFont: { size: 11, weight: 400 },
        callbacks: {
          title: items => {
            const m = porMes[items[0].dataIndex];
            return `${Fmt.mes(m.mes)} · ${m.real ? 'Real' : 'Projetado'}`;
          },
          label: ctx => `${ctx.dataset.label}: ${Fmt.display(ctx.parsed.y, format)}`,
          footer: items => {
            const i = items[0].dataIndex;
            const linhas = [];
            const d = principal ? pgDelta(principal, i, format) : null;
            if (d) linhas.push(d);
            if (extraTooltip) linhas.push(...extraTooltip(i));
            return linhas;
          },
        },
      },
    },
    scales: {
      x: { grid: { display: false }, ticks: { color: fraco, font: { size: 11 } } },
      y: {
        beginAtZero: !!beginAtZero, grace: '12%',
        grid: { display: false }, border: { display: false },
        ticks: { color: fraco, font: { size: 11 }, maxTicksLimit: 6, callback: v => formatAxisValue(v, format) },
      },
    },
  };
}

// Definição de cada gráfico: monta datasets/opções a partir de porMes.
function pgDefinicoes(data) {
  const porMes = data.porMes || [];
  const t = data.totals || {};
  const labels = porMes.map(m => Fmt.mes(m.mes));
  const realDe = i => porMes[i] && porMes[i].real;
  const corPonto = (cor, i) => realDe(i) ? cor : pgAlpha(cor, 0.42);
  // Rótulo dentro da coluna: branco na barra cheia (real), escuro na clara (projetada).
  const corDentro = ctx => realDe(ctx.dataIndex) ? '#fff' : pgVar('--text', '#1F1E1A');

  function barras({ titulo, descricao, campo, cor, format }) {
    const valores = porMes.map(m => m[campo] || 0);
    return {
      id: campo, titulo, descricao, tipo: 'bar', cor,
      resumo: pgResumo(porMes, valores, { aditivo: true, format }),
      data: { labels, datasets: [{
        label: titulo, data: valores,
        backgroundColor: valores.map((_, i) => corPonto(cor, i)),
        borderRadius: 4, maxBarThickness: format === 'currency' ? 72 : 46,
      }] },
      options: pgOpcoesBase({ format, porMes, principal: valores, beginAtZero: true }),
    };
  }

  function linha({ titulo, descricao, campo, cor, format, media, rotuloMedia, zero }) {
    const valores = porMes.map(m => m[campo] || 0);
    const datasets = [{
      label: titulo, data: valores,
      borderColor: cor, backgroundColor: pgAlpha(cor, 0.08), fill: true,
      borderWidth: 2.5, tension: 0.25,
      pointRadius: 4, pointHoverRadius: 6,
      pointBackgroundColor: valores.map((_, i) => realDe(i) ? cor : '#fff'),
      pointBorderColor: cor, pointBorderWidth: 2,
      segment: { borderDash: ctx => realDe(ctx.p1DataIndex) ? undefined : [6, 4] },
    }];
    if (media != null && porMes.length) {
      datasets.push({
        label: rotuloMedia || 'Média do período', data: valores.map(() => media),
        borderColor: pgVar('--chart-baseline', '#C3C2B7'), borderDash: [4, 4], borderWidth: 1.5,
        pointRadius: 0, pointHoverRadius: 0, fill: false, datalabels: { display: false },
      });
    }
    return {
      id: campo, titulo, descricao, tipo: 'line', cor, temMedia: media != null,
      rotuloMedia,
      resumo: pgResumo(porMes, valores, { aditivo: false, format, media }),
      data: { labels, datasets },
      // zero: eixo começa em 0 (escala real, sem ampliar pequenas oscilações).
      options: pgOpcoesBase({ format, porMes, principal: valores, beginAtZero: !!zero }),
    };
  }

  // Headcount x FTE Financeiro: colunas empilhadas em camadas que só somam
  // diferenças, do que a demanda exige até o FTE Financeiro:
  //   Ativos necessários (HC Revisado, sem overstaff)
  //   + Overstaff (TFL)             = HC Dimensionado − Ativos
  //   + Contratações/Treinamento    = FTE Financeiro − HC Dimensionado
  // O topo da coluna é o FTE Financeiro; nenhum valor entra duas vezes.
  const pct = (v, base) => base ? `${(v / base * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%` : '—';
  const hc = porMes.map(m => m.hc || 0);
  const fte = porMes.map(m => m.fte || 0);
  const ativo = porMes.map((m, i) => Math.min(m.hcAtivo || 0, hc[i]));
  const over = porMes.map((m, i) => Math.max(0, hc[i] - ativo[i]));
  const extra = porMes.map((m, i) => Math.max(0, fte[i] - hc[i]));
  const corAtivo = pgCor(1), corOver = pgCor(5), corExtra = pgCor(4);
  const optHc = pgOpcoesBase({
    format: 'integer', porMes, principal: fte, beginAtZero: true,
    extraTooltip: i => [
      `FTE Financeiro: ${Fmt.display(fte[i], 'integer')}`,
      `HC Dimensionado (ativos + overstaff): ${Fmt.display(hc[i], 'integer')}`,
      ativo[i] ? `Overstaff sobre os ativos: ${pct(over[i], ativo[i])}` : '',
      hc[i] ? `Contratações sobre o HC: ${pct(extra[i], hc[i])}` : '',
    ].filter(Boolean),
  });
  optHc.scales.x.stacked = true;
  optHc.scales.y.stacked = true;
  optHc.plugins.tooltip.callbacks.label = ctx =>
    `${ctx.dataset.label}: ${Fmt.display(ctx.parsed.y, 'integer')} (${pct(ctx.parsed.y, fte[ctx.dataIndex])} do FTE)`;
  const soma = a => a.reduce((s, v) => s + v, 0);
  const somaAtivo = soma(ativo), somaOver = soma(over), somaExtra = soma(extra), somaHc = soma(hc), somaFte = soma(fte);
  const n = porMes.length || 1;
  let iPico = 0; fte.forEach((v, i) => { if (v > fte[iPico]) iPico = i; });
  const rotuloSegmento = { anchor: 'center', align: 'center', color: corDentro, formatter: v => v > 0 ? Fmt.display(v, 'integer') : '' };
  const graficoHc = {
    id: 'hc', titulo: 'Headcount x FTE Financeiro', tipo: 'bar',
    descricao: 'Do que a demanda exige até o FTE Financeiro, em camadas: agentes ativos necessários (sem overstaff), o overstaff (cobertura de Absenteísmo, Turnover, Férias e Folga) e as contratações/treinamento. Cada camada é só a diferença para a anterior; o topo da coluna é o FTE Financeiro.',
    series: [
      { rotulo: 'Ativos necessários (demanda)', cor: corAtivo },
      { rotulo: 'Overstaff (TFL)', cor: corOver },
      { rotulo: 'Contratações/Treinamento', cor: corExtra },
    ],
    resumo: porMes.length ? [
      { rotulo: 'Ativos médios/mês', valor: Fmt.display(somaAtivo / n, 'integer'), sub: `${pct(somaAtivo, somaFte)} do FTE` },
      { rotulo: 'Overstaff médio', valor: Fmt.display(somaOver / n, 'integer'), sub: `${pct(somaOver, somaAtivo)} sobre os ativos` },
      { rotulo: 'Contratações médias', valor: Fmt.display(somaExtra / n, 'integer'), sub: `${pct(somaExtra, somaHc)} sobre o HC` },
      { rotulo: 'FTE médio/mês', valor: Fmt.display(somaFte / n, 'integer'),
        sub: `pico ${Fmt.display(fte[iPico], 'integer')} em ${Fmt.mes(porMes[iPico].mes)}` },
      { rotulo: 'ROB/Financeiro', valor: Fmt.display(t.rob_financeiro || 0, 'currency'), sub: 'receita por FTE' },
    ] : [],
    data: { labels, datasets: [
      { label: 'Ativos necessários', data: ativo, stack: 'fte', backgroundColor: ativo.map((_, i) => corPonto(corAtivo, i)),
        maxBarThickness: 46, datalabels: rotuloSegmento },
      { label: 'Overstaff (TFL)', data: over, stack: 'fte', backgroundColor: over.map((_, i) => corPonto(corOver, i)),
        maxBarThickness: 46, datalabels: rotuloSegmento },
      { label: 'Contratações/Treinamento', data: extra, stack: 'fte', backgroundColor: extra.map((_, i) => corPonto(corExtra, i)),
        borderRadius: { topLeft: 4, topRight: 4 }, maxBarThickness: 46,
        datalabels: { labels: {
          valor: rotuloSegmento,
          total: { anchor: 'end', align: 'end', formatter: (v, ctx) => Fmt.display(fte[ctx.dataIndex], 'integer') },
        } } },
    ] },
    options: optHc,
  };

  // Gráficos por filial (Receita e FTE Financeiro): colunas empilhadas, uma
  // cor por filial (maiores embaixo); o topo da coluna é o total do mês.
  // A cor de cada filial é a mesma nos dois gráficos (ordem pela receita).
  const totReceitaFilial = new Map();
  for (const m of porMes) for (const [f, v] of Object.entries(m.receitaFilial || {})) totReceitaFilial.set(f, (totReceitaFilial.get(f) || 0) + v);
  const ordemCor = [...totReceitaFilial.entries()].sort((a, b) => b[1] - a[1]).map(([f]) => f);
  const corFilial = f => { const i = ordemCor.indexOf(f); return pgCor(((i < 0 ? ordemCor.length : i) % 8) + 1); };

  function porFilial({ id, titulo, descricao, campoFilial, totalMes, format, rotuloTotal }) {
    const tot = new Map();
    for (const m of porMes) for (const [f, v] of Object.entries(m[campoFilial] || {})) tot.set(f, (tot.get(f) || 0) + v);
    const filiais = [...tot.entries()].filter(([, v]) => v !== 0).sort((a, b) => b[1] - a[1]).map(([f]) => f);
    if (!filiais.length) return null;
    const somaTot = soma(totalMes);
    const opt = pgOpcoesBase({
      format, porMes, principal: totalMes, beginAtZero: true,
      extraTooltip: i => [`${rotuloTotal} do mês: ${Fmt.display(totalMes[i], format)}`],
    });
    opt.scales.x.stacked = true;
    opt.scales.y.stacked = true;
    opt.plugins.tooltip.callbacks.label = ctx =>
      `${ctx.dataset.label}: ${Fmt.display(ctx.parsed.y, format)} (${pct(ctx.parsed.y, totalMes[ctx.dataIndex])})`;
    // Rótulo só nas fatias com pelo menos 8% do mês, para não embolar.
    const rotuloFatia = {
      anchor: 'center', align: 'center', color: corDentro, font: { size: 10, weight: 600 },
      formatter: (v, ctx) => (v > 0 && totalMes[ctx.dataIndex] && v / totalMes[ctx.dataIndex] >= 0.08) ? formatAxisValue(v, format) : '',
    };
    // Resumo: total do período (soma, para moeda) ou média mensal (headcount).
    const aditivo = format === 'currency';
    const n = porMes.length || 1;
    return {
      id, titulo, descricao, tipo: 'bar',
      series: filiais.map(f => ({ rotulo: f, cor: corFilial(f) })),
      resumo: porMes.length ? [
        aditivo
          ? { rotulo: 'Total do período', valor: Fmt.display(somaTot, format), sub: `${filiais.length} ${filiais.length === 1 ? 'filial' : 'filiais'}` }
          : { rotulo: 'Média/mês', valor: Fmt.display(somaTot / n, format), sub: `${filiais.length} ${filiais.length === 1 ? 'filial' : 'filiais'}` },
        ...filiais.slice(0, 4).map(f => ({ rotulo: f, valor: pct(tot.get(f), somaTot),
          sub: aditivo ? formatAxisValue(tot.get(f), format) : `${Fmt.display(tot.get(f) / n, format)}/mês` })),
      ] : [],
      data: { labels, datasets: filiais.map((f, k) => {
        const valores = porMes.map(m => (m[campoFilial] || {})[f] || 0);
        const ultimo = k === filiais.length - 1;
        return {
          label: f, data: valores, stack: id,
          backgroundColor: valores.map((_, i) => corPonto(corFilial(f), i)),
          maxBarThickness: 76, categoryPercentage: 0.94, barPercentage: 0.96, // coluna larga: o valor cheio da fatia cabe dentro
          borderRadius: ultimo ? { topLeft: 4, topRight: 4 } : 0,
          datalabels: ultimo
            ? { labels: { valor: rotuloFatia, total: { anchor: 'end', align: 'end', formatter: (v, ctx) => formatAxisValue(totalMes[ctx.dataIndex], format) } } }
            : rotuloFatia,
        };
      }) },
      options: opt,
    };
  }

  const graficoFilial = porFilial({
    id: 'receita_filial', titulo: 'Receita por filial', campoFilial: 'receitaFilial', format: 'currency', rotuloTotal: 'Receita Bruta',
    descricao: 'Receita Bruta de cada mês distribuída entre as filiais (já com a % de Distribuição de Volume/HC). O topo da coluna é a receita total do mês.',
    totalMes: porMes.map(m => m.receita || 0),
  });
  const graficoHcFilial = porFilial({
    id: 'fte_filial', titulo: 'HC por filial (FTE Financeiro)', campoFilial: 'fteFilial', format: 'integer', rotuloTotal: 'FTE Financeiro',
    descricao: 'FTE Financeiro de cada mês distribuído entre as filiais (já com a % de Distribuição de HC). O topo da coluna é o FTE Financeiro total do mês.',
    totalMes: fte,
  });

  // TMA: média do período ponderada pelo volume (igual à série mensal).
  let volXTma = 0, vol = 0;
  for (const m of porMes) { volXTma += (m.volume || 0) * (m.tma || 0); vol += m.volume || 0; }

  return [
    graficoHc,
    barras({ titulo: 'Volume (chamadas)', descricao: 'Volume revisado do mês (já com ajustes e distribuição por filial).', campo: 'volume', cor: pgCor(2), format: 'integer' }),
    linha({ titulo: 'TMA médio (seg)', descricao: 'Tempo médio de atendimento, ponderado pelo volume de cada operação.', campo: 'tma', cor: pgCor(3), format: 'decimal1',
      media: vol > 0 ? volXTma / vol : null, rotuloMedia: 'Média ponderada pelo volume', zero: true }),
    barras({ titulo: 'Receita Bruta', descricao: 'Receita bruta faturada no mês.', campo: 'receita', cor: pgCor(4), format: 'currency' }),
    ...(graficoFilial ? [graficoFilial] : []),
    ...(graficoHcFilial ? [graficoHcFilial] : []),
    linha({ titulo: 'Absenteísmo', descricao: 'Média ponderada pelo HC Dimensionado.', campo: 'absenteismo', cor: pgCor(5), format: 'percent', media: t.absenteismo, rotuloMedia: 'Média ponderada do período', zero: true }),
    linha({ titulo: 'Turnover', descricao: 'Média ponderada pelo HC Dimensionado.', campo: 'turnover', cor: pgCor(6), format: 'percent', media: t.turnover, rotuloMedia: 'Média ponderada do período', zero: true }),
    linha({ titulo: 'Férias', descricao: 'Média ponderada pelo HC Dimensionado.', campo: 'ferias', cor: pgCor(7), format: 'percent', media: t.ferias, rotuloMedia: 'Média ponderada do período', zero: true }),
    linha({ titulo: 'Folga Adicional', descricao: 'Média ponderada pelo HC Dimensionado.', campo: 'folga_extra', cor: pgCor(8), format: 'percent', media: t.folga_extra, rotuloMedia: 'Média ponderada do período' }),
  ];
}

function pgComponentes() {
  const { React, Bar, Line } = window.PcpCharts;
  const h = React.createElement;

  function Legenda({ def, temProjetado }) {
    const itens = [];
    const cores = def.series || [{ rotulo: def.titulo, cor: def.cor }];
    for (const s of cores) {
      itens.push(h('span', { key: 's' + s.rotulo, className: 'pg-leg' },
        h('i', { className: 'pg-sw', style: { background: s.cor } }), s.rotulo));
    }
    if (temProjetado) {
      const c = cores[0].cor;
      itens.push(h('span', { key: 'proj', className: 'pg-leg' },
        def.tipo === 'line'
          ? h('i', { className: 'pg-sw pg-sw-tracejado', style: { borderColor: c } })
          : h('i', { className: 'pg-sw', style: { background: pgAlpha(c, 0.42) } }),
        cores.length > 1 ? 'Projetado (tons claros)' : 'Projetado'));
    }
    if (def.temMedia) {
      itens.push(h('span', { key: 'media', className: 'pg-leg' },
        h('i', { className: 'pg-sw pg-sw-media' }), def.rotuloMedia || 'Média do período'));
    }
    return h('div', { className: 'pg-legenda' }, itens);
  }

  function Cartao({ def, temProjetado }) {
    const Grafico = def.tipo === 'line' ? Line : Bar;
    return h('section', { className: 'panel pg-card', 'data-grafico': def.id },
      h('header', { className: 'pg-head' },
        h('div', { className: 'pg-head-txt' },
          h('h3', { className: 'pg-titulo' }, def.titulo),
          h('p', { className: 'pg-desc' }, def.descricao),
          h(Legenda, { def, temProjetado })),
        h('dl', { className: 'pg-stats' }, def.resumo.map(s =>
          h('div', { key: s.rotulo, className: 'pg-stat' },
            h('dt', null, s.rotulo),
            h('dd', null, s.valor),
            s.sub ? h('small', null, s.sub) : null)))),
      h('div', { className: 'pg-canvas' }, h(Grafico, { data: def.data, options: def.options })));
  }

  function Painel({ data }) {
    const porMes = data.porMes || [];
    if (!porMes.length) return h('div', { className: 'empty-state' }, 'Sem dados mensais para os filtros selecionados.');
    const temProjetado = porMes.some(m => !m.real);
    return h('div', { className: 'pg-lista' }, pgDefinicoes(data).map(def => h(Cartao, { key: def.id, def, temProjetado })));
  }
  return { Painel };
}

// Monta (ou atualiza) os gráficos no container. Um único root React por
// container; trocar de tela e voltar cria outro root e desmonta o anterior.
let pgRoot = null, pgContainer = null, pgComp = null;
function renderPainelGraficos(container, data) {
  if (!window.PcpCharts) {
    container.innerHTML = '<div class="empty-state">Biblioteca de gráficos (js/lib/charts-react.js) não carregada.</div>';
    return;
  }
  if (!pgComp) pgComp = pgComponentes();
  if (pgContainer !== container) {
    if (pgRoot) { try { pgRoot.unmount(); } catch (e) { /* container antigo já saiu da tela */ } }
    pgRoot = window.PcpCharts.createRoot(container);
    pgContainer = container;
  }
  pgRoot.render(window.PcpCharts.React.createElement(pgComp.Painel, { data }));
}
