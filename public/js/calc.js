// Motor de cálculo — réplica fiel do pipeline Power Query original:
//   TB_PREMISSAS_DIMENS -> TB_PROJECAO_FORECAST -> TB_PROJECAO_FORECAST_COMPLETO -> TB_PROJECAO_FORECAST_FINAL
// (Versão para navegador — idêntica a src/calc.js, usando window.DB em vez de require('./db'))

// Tipos de faturamento padrão. As regras de cada um (quantidade faturável,
// PA fixa, HC Bruto...) são fórmulas editáveis: ver formulas.js e a tela
// Configurações › Parâmetros calculados.
const TEMPO_LOGADO = 'TEMPO LOGADO';
const POSICAO = 'POSIÇÃO';
const MINUTAGEM_T = 'MINUTAGEM';
const EVENTO = 'EVENTO';

function roundUp(n, digits = 0) {
  const f = Math.pow(10, digits);
  return Math.ceil((n - Number.EPSILON) * f) / f;
}

function keyDist(referencia, nomOperacao, unidade) {
  return `${referencia}__${nomOperacao}__${unidade}`;
}

function mapByKey(rows, keyFn) {
  const m = new Map();
  for (const r of rows) m.set(keyFn(r), r);
  return m;
}

// Distribuição de Volume/HC é cadastrada mês a mês por (operação, filial) e
// facilmente fica sem registro nos meses novos/projetados (ex.: usuário
// estende Dimensionamento até um mês futuro mas esquece de replicar a
// Distribuição). Sem isso, o % de rateio some (null) e zera Volume/HC
// Revisado do ano inteiro. Resolve com o mesmo princípio já usado em
// buildForecast para Volume/TMA/Pausa: quando não há % para o mês exato,
// usa o último % conhecido (mais recente) daquela operação+filial.
function buildCarryForwardLookup(rows) {
  const byOpUnit = new Map();
  for (const r of rows) {
    const k = `${r.nom_operacao}__${r.unidade}`;
    if (!byOpUnit.has(k)) byOpUnit.set(k, []);
    byOpUnit.get(k).push(r);
  }
  for (const list of byOpUnit.values()) list.sort((a, b) => (a.referencia < b.referencia ? -1 : 1));
  return (referencia, nomOperacao, unidade) => {
    const list = byOpUnit.get(`${nomOperacao}__${unidade}`);
    if (!list || list.length === 0) return null;
    let ultimoConhecido = null;
    for (const r of list) {
      if (r.referencia > referencia) break;
      ultimoConhecido = r;
    }
    return ultimoConhecido ? ultimoConhecido.valor : null;
  };
}

// ---------------------------------------------------------------
// TB_PROJECAO_FORECAST
// ---------------------------------------------------------------
function buildForecast(ano) {
  const base = DB.prepare('SELECT * FROM tb_premissas_dimens').all();

  const preenchidas = base.filter(r => r.referencia != null &&
    (((r.volume ?? 0) !== 0) || ((r.hc_contratado ?? 0) !== 0)));
  if (preenchidas.length === 0) return [];

  // Mês-base POR OPERAÇÃO: o último mês com Volume ou HC Contratado da
  // própria operação. Cada operação projeta a partir do seu mês-base, então
  // criar um mês real numa operação não mexe na projeção das outras.
  // (No MODEL.xlsb o mês-base era um só para todas as operações.)
  const mesBasePorOp = new Map();
  for (const r of preenchidas) {
    const atual = mesBasePorOp.get(r.nom_operacao);
    if (atual == null || r.referencia > atual) mesBasePorOp.set(r.nom_operacao, r.referencia);
  }
  // O mais recente entre as operações: só define até onde vai o calendário.
  const mesBase = [...mesBasePorOp.values()].sort().pop();
  const anoBase = Number(mesBase.slice(0, 4));
  // O ano solicitado pode estar à frente do ano do mês-base (ex.: última
  // premissa real em set/2026, usuário pedindo a projeção de 2027) — o
  // calendário precisa cobrir do ano mais antigo com dado real até o ano
  // pedido (ou o do mês-base, o que for maior), senão diasDe() não resolve
  // os meses reais fora do ano pedido e a projeção nunca avança de ano.
  const anoMin = Math.min(...preenchidas.map(r => Number(r.referencia.slice(0, 4))));
  const anoFim = Math.max(ano, anoBase);
  // Peso do feriado nacional cadastrado na guia Calendário (tb_parametros) —
  // usado no cálculo de Faturamento 6x1 (padrão 0.5 se ainda não cadastrado).
  const pesoFeriadoNacional = DB.prepare(`SELECT valor FROM tb_parametros WHERE chave = 'peso_feriado_nacional'`).get()?.valor ?? 0.5;
  const cal = new Map();
  for (let a = anoMin; a <= anoFim; a++) {
    for (const [k, v] of fnCalendarioMensal(a, pesoFeriadoNacional)) cal.set(k, v);
  }
  // Tipo Escala é cadastrado por operação em Cadastro Operações (6x1/5x2) e
  // define qual base de dias de faturamento usar na projeção de Volume:
  // 6x1 conta sábado/domingo/feriado pela metade, 5x2 só dias úteis. Sem
  // cadastro, assume 5x2 (mesmo critério mais conservador do padrão CLT).
  const escalaPorOperacao = new Map();
  for (const r of DB.prepare('SELECT operacao, tipo_escala FROM cadastro_operacoes').all()) {
    if (r.tipo_escala && !escalaPorOperacao.has(r.operacao)) escalaPorOperacao.set(r.operacao, r.tipo_escala);
  }
  const diasDe = (mes, nomOperacao) => {
    const bucket = cal.get(mes);
    if (!bucket) return null;
    return escalaPorOperacao.get(nomOperacao) === '6x1' ? bucket.faturamento6x1 : bucket.faturamento5x2;
  };

  // Todo registro preenchido é real (cada um está no mês-base da sua operação
  // ou antes dele, por definição).
  const historico = preenchidas;

  // Fórmulas do motor: Configurações › Parâmetros calculados (formulas.js).
  const F = Formulas.montar();

  const real = historico.map(r => {
    const diasFaturamento = diasDe(r.referencia, r.nom_operacao);
    // Minutagem = produtividade líquida (parâmetro "Minutagem (mês real)").
    const ctxReal = F.real({
      volume: r.volume, tma: r.tma, pausa: r.pausa, ocupacao: r.ocupacao,
      hc_dimensionado: r.hc_dimensionado, hc_contratado: r.hc_contratado,
      dias_faturamento: diasFaturamento, tipo_dimens: r.tipo_dimens, operacao: r.nom_operacao,
    });
    const minutagem = ctxReal.minutagem_real ?? null;
    // Ajuste de Premissas só vale pra meses projetados (ver seção 2 do
    // Glossário) — mês real nunca tem ajuste aplicado.
    return { ...r, dias_faturamento: diasFaturamento, minutagem, tipo_linha: 'REAL', ajuste_volume: null, ajuste_tma: null, ajuste_pausa: null };
  });

  const fimAno = `${anoFim}-12-01`;
  const mesesCal = [...cal.keys()].filter(m => m <= fimAno).sort();

  const grupos = new Map();
  for (const r of real) {
    const gk = `${r.tipo_dimens}__${r.nom_operacao}`;
    if (!grupos.has(gk)) grupos.set(gk, []);
    grupos.get(gk).push(r);
  }

  // Cadastro Ajuste Premissas: % de incremento/redução aplicado sobre
  // Volume, TMA e Pausa em cada mês projetado, para quebrar a herança
  // estática do mês-base (sem isso, Pausa/TMA cancelam-se algebricamente
  // na fórmula inversa de Minutagem e a projeção fica congelada).
  const ajustes = mapByKey(DB.prepare('SELECT * FROM tb_ajuste_premissas').all(), r => `${r.referencia}__${r.nom_operacao}`);

  const projetado = [];
  for (const dados of grupos.values()) {
    const ord = [...dados].sort((a, b) => (a.referencia < b.referencia ? -1 : 1));
    const mesBaseOp = mesBasePorOp.get(ord[0].nom_operacao);
    const noMesBase = ord.filter(r => r.referencia === mesBaseOp);
    // Tipo (TIPO_DIMENS) que a operação não usa mais no seu mês-base: fica só
    // com os meses reais. Projetá-lo somaria HC/volume em dobro com o tipo atual.
    if (noMesBase.length === 0) continue;
    const ultima = noMesBase[noMesBase.length - 1];
    const mesesProj = mesesCal.filter(m => m > mesBaseOp);

    const volBase = ultima.volume;
    const diasBase = ultima.dias_faturamento;
    const minutBase = ultima.minutagem;
    const pausaBase = ultima.pausa ?? 0;
    const hcContratadoBase = ultima.hc_contratado ?? null;

    for (const mes of mesesProj) {
      const dias = diasDe(mes, ultima.nom_operacao);
      const ajuste = ajustes.get(`${mes}__${ultima.nom_operacao}`);
      // Volume/TMA/Pausa/HC/Minutagem projetados: parâmetros da etapa Projeção.
      const ctxPrj = F.projecao({
        volume_base: volBase, tma_base: ultima.tma, pausa_base: pausaBase, ocupacao: ultima.ocupacao,
        dias_base: diasBase, minutagem_base: minutBase, hc_contratado_base: hcContratadoBase, dias,
        ajuste_volume: ajuste?.ajuste_volume ?? null, ajuste_tma: ajuste?.ajuste_tma ?? null,
        ajuste_pausa: ajuste?.ajuste_pausa ?? null, tipo_dimens: ultima.tipo_dimens, operacao: ultima.nom_operacao,
      });
      const volPrj = ctxPrj.volume_projetado ?? null;
      const tmaPrj = ctxPrj.tma_projetado ?? null;
      const pausaPrj = ctxPrj.pausa_projetada ?? null;
      const hcPrj = ctxPrj.hc_projetado ?? null;
      const minutagemPrj = ctxPrj.minutagem_projetada ?? null;
      projetado.push({
        ...ultima,
        referencia: mes,
        dias_faturamento: dias,
        volume: volPrj,
        tma: tmaPrj,
        pausa: pausaPrj,
        minutagem: minutagemPrj,
        hc_dimensionado: hcPrj,
        hc_contratado: hcContratadoBase,
        tipo_linha: 'PROJETADO',
        // % de Ajuste de Premissas efetivamente aplicado neste mês/operação
        // (null quando a operação não tem nenhum Ajuste cadastrado pra esse
        // mês) — exposto no Analítico pra auditar o que foi ajustado.
        ajuste_volume: ajuste?.ajuste_volume ?? null,
        ajuste_tma: ajuste?.ajuste_tma ?? null,
        ajuste_pausa: ajuste?.ajuste_pausa ?? null,
      });
    }
  }

  const unido = [...real, ...projetado];
  unido.sort((a, b) => (a.nom_operacao + a.tipo_dimens + a.referencia).localeCompare(b.nom_operacao + b.tipo_dimens + b.referencia));
  return unido;
}

// ---------------------------------------------------------------
// TB_PROJECAO_FORECAST_COMPLETO
// ---------------------------------------------------------------
function buildComplete(ano) {
  const forecast = buildForecast(ano);
  const F = Formulas.montar();
  const filiais = DB.prepare('SELECT * FROM d_filiais').all();

  const distHcRows = DB.prepare('SELECT * FROM tb_distribuicao_hc').all();
  const distHcLookup = buildCarryForwardLookup(distHcRows);
  const distVolLookup = buildCarryForwardLookup(DB.prepare('SELECT * FROM tb_distribuicao_volume').all());
  // Operações que já têm ALGUMA % de HC cadastrada (em qualquer filial/mês):
  // usado só pelo caso Tempo Logado/Posição com HC Contratado, para decidir
  // se uma filial sem % própria deve valer 0% (a operação já foi distribuída,
  // só não bateu naquela filial) ou dividir o HC Contratado entre as filiais
  // candidatas (a operação nunca teve Distribuição de HC cadastrada nenhuma).
  const operacoesComDistHc = new Set(distHcRows.map(r => r.nom_operacao));
  const tbAbs = mapByKey(DB.prepare('SELECT * FROM tb_abs').all(), r => keyDist(r.referencia, r.nom_operacao, r.unidade));
  const tbTo = mapByKey(DB.prepare('SELECT * FROM tb_to').all(), r => keyDist(r.referencia, r.nom_operacao, r.unidade));
  const tbFerias = mapByKey(DB.prepare('SELECT * FROM tb_ferias').all(), r => keyDist(r.referencia, r.nom_operacao, r.unidade));
  const tbFolga = mapByKey(DB.prepare('SELECT * FROM tb_folga').all(), r => keyDist(r.referencia, r.nom_operacao, r.unidade));
  // Contratações Adicionais: cadastradas por turma de treinamento e rateadas
  // pelos meses do período (Turmas, em calendario.js).
  const tbContrat = Turmas.mensal(DB.prepare('SELECT * FROM tb_turmas_adicionais ORDER BY rowid').all(), keyDist);
  const tbEvasoes = mapByKey(DB.prepare('SELECT * FROM tb_evasoes').all(), r => keyDist(r.referencia, r.nom_operacao, r.unidade));
  const tbCprb = mapByKey(DB.prepare('SELECT * FROM tb_cprb').all(), r => keyDist(r.referencia, r.nom_operacao, r.unidade));
  const tbReajuste = mapByKey(DB.prepare('SELECT * FROM tb_reajuste').all(), r => keyDist(r.referencia, r.nom_operacao, r.unidade));
  // % Escala Feriado Nacional deixou de ser cadastrado por operação: é o
  // mesmo peso global cadastrado na guia Calendário, usado no cálculo de
  // Faturamento 6x1 (ver buildForecast). Feriado Local continua cadastrável
  // por operação/filial (Cadastro Premissas Overstaff), mas é só informativo
  // — não entra em nenhuma fórmula.
  const pesoFeriadoNacional = DB.prepare(`SELECT valor FROM tb_parametros WHERE chave = 'peso_feriado_nacional'`).get()?.valor ?? 0.5;
  const tbFerLoc = mapByKey(DB.prepare('SELECT * FROM tb_esc_feriados_loc').all(), r => keyDist(r.referencia, r.nom_operacao, r.unidade));
  const tbJovens = mapByKey(DB.prepare('SELECT * FROM tb_jovens').all(), r => keyDist(r.referencia, r.nom_operacao, r.unidade));
  const tbSpam = mapByKey(DB.prepare('SELECT * FROM tb_spam').all(), r => keyDist(r.referencia, r.nom_operacao, r.unidade));
  const tbBodyshop = mapByKey(DB.prepare('SELECT * FROM tb_bodyshop').all(), r => keyDist(r.referencia, r.nom_operacao, r.unidade));
  const tbUnitarios = mapByKey(DB.prepare('SELECT * FROM tb_unitarios').all(), r => `${r.filial}${r.operacao}`);
  // Centro de custo deixou de ser copiado dentro de cadastro_operacoes e virou
  // a dimensao d_centro_custo: o join devolve a MESMA forma de antes (um objeto
  // por filial+operacao, com os campos do centro de custo juntos), por isso
  // nada abaixo precisou mudar.
  const cadastroOperacoes = mapByKey(DB.prepare(`
    SELECT o.operacao, o.filial, o.cod_centro_de_custo, o.tipo_escala,
           c.desc_centro_de_custo, c.cliente, c.cod_empresa, c.cod_filial,
           c.un_dre, c.diretoria, c.gerente, c.responsavel_pcp, c.responsavel_fpa
    FROM cadastro_operacoes o
    LEFT JOIN d_centro_custo c ON c.cod_centro_de_custo = o.cod_centro_de_custo
  `).all(), r => `${r.filial}${r.operacao}`);
  // Quantas filiais faturam essa operação por Tempo Logado/Posição — usado só
  // pelo fallback de hcRevisado abaixo: sem Distribuição de HC cadastrada,
  // divide o HC Contratado igualmente entre elas em vez de repetir o valor
  // cheio em cada uma (que duplicaria/multiplicaria o HC Contratado por filial).
  const hcBasedFiliaisPorOperacao = new Map();
  for (const u of tbUnitarios.values()) {
    if (F.paFixa(u.tipo_faturamento)) {
      hcBasedFiliaisPorOperacao.set(u.operacao, (hcBasedFiliaisPorOperacao.get(u.operacao) || 0) + 1);
    }
  }

  const out = [];
  for (const f of forecast) {
    for (const fil of filiais) {
      const unidade = fil.unidade;
      // Só as filiais em que a operação está no Cadastro Operações (LEFT a
      // partir do cadastro): fora dele não há premissa nem resultado.
      if (!cadastroOperacoes.has(`${unidade}${f.nom_operacao}`)) continue;
      const kDist = keyDist(f.referencia, f.nom_operacao, unidade);

      const pcrtHc = distHcLookup(f.referencia, f.nom_operacao, unidade);
      const pcrtVolume = distVolLookup(f.referencia, f.nom_operacao, unidade);

      const keyUnit = `${unidade}${f.nom_operacao}`;
      const unit = tbUnitarios.get(keyUnit) || {};
      const tipoFat = unit.tipo_faturamento;

      // Faturamento por PA fixa (Tempo Logado/Posição): o HC Contratado é um
      // número fechado por operação — mas quando a operação tem mais de uma
      // filial, a % de Distribuição de HC ainda decide QUAL filial recebe esse
      // HC. Se a filial não tem % própria (pcrtHc null): 0% quando a operação
      // já tem Distribuição de HC cadastrada em ALGUMA filial; sem NENHUMA,
      // divide o HC Contratado em partes iguais entre as filiais de PA fixa.
      // Vira a variável "% Distribuição HC (PA fixa)" das fórmulas.
      const pcrtHcTempoLogadoPosicao = pcrtHc != null
        ? pcrtHc
        : operacoesComDistHc.has(f.nom_operacao) ? 0 : 1 / (hcBasedFiliaisPorOperacao.get(f.nom_operacao) || 1);

      const abs = tbAbs.get(kDist)?.valor ?? 0;
      const to_ = tbTo.get(kDist)?.valor ?? 0;
      const ferias = tbFerias.get(kDist)?.valor ?? 0;
      const folga = tbFolga.get(kDist)?.valor ?? 0;
      const contratacoesAdicionais = tbContrat.get(kDist)?.valor ?? 0;
      const evasao = tbEvasoes.get(kDist)?.valor ?? 0;
      const cprb = tbCprb.get(kDist) || {};
      const reajuste = tbReajuste.get(kDist) || {};
      const cadOp = cadastroOperacoes.get(keyUnit) || {};
      const chaveCc = `${fil.cod_empresa}${fil.cod_filial}${cadOp.cod_centro_de_custo ?? ''}`;
      const pesoFeriadoNac = pesoFeriadoNacional;
      const pesoFeriadoLoc = tbFerLoc.get(kDist)?.valor ?? null;
      // Cadastrada em Cadastro Dimensionamento, só preenchível quando há HC
      // Contratado (faturamento por Tempo Logado/Posição, PA fixa).
      const ocupacaoGarantia = f.ocupacao_garantia ?? 0;
      const qtdJovens = tbJovens.get(kDist)?.valor ?? 0;
      const spam = tbSpam.get(kDist)?.valor ?? null;
      const receitaBodyshop = tbBodyshop.get(kDist)?.valor ?? 0;

      // Todas as contas da linha: parâmetros da etapa Resultado (HC Revisado,
      // HC Bruto, Contratações, Quantidade faturável, Receita, PA Infra...).
      const c = F.resultado({
        volume: f.volume, tma: f.tma, pausa: f.pausa, ocupacao: f.ocupacao, ocupacao_garantia: f.ocupacao_garantia,
        hc_dimensionado: f.hc_dimensionado, hc_contratado: f.hc_contratado, minutagem: f.minutagem,
        dias_faturamento: f.dias_faturamento,
        pct_dist_volume: pcrtVolume, pct_dist_hc: pcrtHc, pct_dist_hc_pa_fixa: pcrtHcTempoLogadoPosicao,
        absenteismo: abs, turnover: to_, ferias, folga, evasao,
        contratacoes_adicionais: contratacoesAdicionais, qtd_jovens: qtdJovens, spam,
        unitario_g3: unit.unitario_g3 ?? null, abandono: unit.abandono ?? null, shortcalls: unit.shortcalls ?? null,
        cprb: cprb.valor ?? 0, reajuste: reajuste.valor ?? 0, bodyshop: receitaBodyshop,
        tipo_faturamento: tipoFat ?? null, peso_feriado_nacional: pesoFeriadoNacional,
        tipo_escala: cadOp.tipo_escala ?? null, tipo_linha: f.tipo_linha, tipo_dimens: f.tipo_dimens,
        operacao: f.nom_operacao, filial: unidade,
      });
      const v = (k) => (c[k] === undefined ? null : c[k]);
      const volumeRevisado = v('volume_revisado');
      const hcRevisado = v('hc_revisado');
      const pctDistribuicaoHcAplicado = v('pct_dist_hc_aplicado');
      const reposicoes = v('reposicoes');
      const totalContratacoes = v('total_contratacoes');
      const unitarioReajustado = v('unitario_reajustado');
      const hcBruto = v('hc_bruto');
      const hcCusto = v('fte_financeiro');
      const numeradorFaturamento = v('quantidade_faturavel');
      const totalTfl = v('total_tfl');
      const hcDimJovem = v('hc_dim_jovem');
      const qtdSupervisores = v('supervisores');
      const paHcInfra = v('pa_hc_infra');
      const txOcupPaInfra = v('taxa_ocup_pa_infra');
      const receita = v('receita_bruta');

      out.push({
        referencia: f.referencia,
        tipologia: 'ORÇADO',
        cod_empresa: fil.cod_empresa,
        cod_filial: fil.cod_filial,
        nom_empresa: fil.nom_empresa ?? null,
        chave_cc: chaveCc,
        cod_cc: cadOp.cod_centro_de_custo ?? null,
        desc_centro_custo: cadOp.desc_centro_de_custo ?? null,
        eos: '',
        faturamento: tipoFat ?? null,
        tipo_escala: cadOp.tipo_escala ?? null,
        posicao_contratada: f.hc_contratado,
        ocupacao_garantia: ocupacaoGarantia,
        cliente: cadOp.cliente ?? null,
        un_dre: cadOp.un_dre ?? null,
        operacao: f.nom_operacao,
        site: unidade,
        diretoria: cadOp.diretoria ?? null,
        gerente: cadOp.gerente ?? null,
        responsavel_pcp: cadOp.responsavel_pcp ?? null,
        responsavel_fpa: cadOp.responsavel_fpa ?? null,
        canal: '',
        pct_escala_fer_nac: pesoFeriadoNac,
        pct_escala_local: pesoFeriadoLoc,
        total_tfl: totalTfl,
        absenteismo: abs,
        turnover: to_,
        ferias,
        inativos: 0,
        folga_extra: folga,
        fte_financeiro: hcCusto,
        hc_dim: hcBruto,
        hc_custo_jovem: qtdJovens,
        hc_dim_jovem: hcDimJovem,
        spam_supervisao: spam,
        supervisor: qtdSupervisores,
        hc_treinamento: totalContratacoes,
        reposicoes,
        contratacoes_adicionais: contratacoesAdicionais,
        evasao,
        pa_hc_infra: paHcInfra,
        taxa_ocup_pa_infra: txOcupPaInfra,
        receita_bruta: receita,
        receita_bodyshop: receitaBodyshop,
        unitario_g3: unit.unitario_g3 ?? null,
        unitario_reajustado: unitarioReajustado,
        abandono: unit.abandono ?? null,
        shortcalls: unit.shortcalls ?? null,
        cprb_aplicado: (cprb.valor ?? 0) > 0 ? 'SIM' : 'NÃO',
        cprb_pct: cprb.valor ?? 0,
        reajuste_aplicado: (reajuste.valor ?? 0) > 0 ? 'SIM' : 'NÃO',
        reajuste_pct: reajuste.valor ?? 0,
        volume_premissa: f.volume ?? null,
        pausa: f.pausa ?? null,
        ocupacao: f.ocupacao ?? null,
        pct_distribuicao_volume: pcrtVolume,
        pct_distribuicao_hc: pctDistribuicaoHcAplicado,
        ajuste_volume: f.ajuste_volume ?? null,
        ajuste_tma: f.ajuste_tma ?? null,
        ajuste_pausa: f.ajuste_pausa ?? null,
        _tipo_dimens: f.tipo_dimens,
        _tipo_linha: f.tipo_linha,
        _volume_revisado: volumeRevisado,
        _hc_revisado: hcRevisado,
        _tma: f.tma,
        // Base usada pra reconstruir um "Unitário" médio quando várias linhas
        // (filiais/meses/tipos de faturamento diferentes) são somadas numa
        // única linha resumida: Receita Bruta do grupo ÷ soma deste campo
        // (ver Store.getDashboard/summarize em store.js).
        _numerador_faturamento: numeradorFaturamento,
      });
      // Parâmetros criados pelo usuário viram colunas do resultado (Analítico).
      if (F.personalizados.length) { const linha = out[out.length - 1]; for (const p of F.personalizados) linha[p.codigo] = v(p.codigo); }
    }
  }
  return out;
}

// ---------------------------------------------------------------
// TB_PROJECAO_FORECAST_FINAL
// ---------------------------------------------------------------
// ---------------------------------------------------------------
// Vigência por operação (tb_vigencia). Operação sem vigência própria usa a
// vigência padrão (a mais comum entre as cadastradas); sem nenhuma
// cadastrada, não há corte.
// ---------------------------------------------------------------
function lerVigencias() {
  let linhas = [];
  try { linhas = DB.prepare('SELECT * FROM tb_vigencia ORDER BY nom_operacao').all(); } catch (_) { linhas = []; }
  const porOp = new Map();
  const conta = new Map();
  for (const r of linhas) {
    if (!r.inicio || !r.fim) continue;
    porOp.set(r.nom_operacao, { inicio: r.inicio, fim: r.fim });
    const k = `${r.inicio}|${r.fim}`;
    conta.set(k, (conta.get(k) || 0) + 1);
  }
  let padrao = null;
  if (conta.size) {
    const [k] = [...conta.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
    const [inicio, fim] = k.split('|');
    padrao = { inicio, fim };
  }
  return { porOp, padrao, de: (op) => porOp.get(op) || padrao };
}

// Primeiro início e último fim entre as vigências (null sem nenhuma).
function limitesVigencia() {
  const v = [...lerVigencias().porOp.values()];
  if (!v.length) return null;
  return { inicio: v.map(x => x.inicio).sort()[0], fim: v.map(x => x.fim).sort().pop() };
}

function buildFinal(ano, { responsavelPcp = null, apenasComCusto = true, vigencia = true } = {}) {
  let rows = buildComplete(ano);
  // Orçamento = só os meses dentro da vigência de cada operação.
  if (vigencia) {
    const vig = lerVigencias();
    rows = rows.filter(r => {
      const v = vig.de(r.operacao);
      return !v || (r.referencia >= v.inicio && r.referencia <= v.fim);
    });
  }
  if (apenasComCusto) rows = rows.filter(r => (r.fte_financeiro ?? 0) !== 0);
  if (responsavelPcp) rows = rows.filter(r => r.responsavel_pcp === responsavelPcp);
  return rows;
}
