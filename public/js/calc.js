// Motor de cálculo — réplica fiel do pipeline Power Query original:
//   TB_PREMISSAS_DIMENS -> TB_PROJECAO_FORECAST -> TB_PROJECAO_FORECAST_COMPLETO -> TB_PROJECAO_FORECAST_FINAL
// (Versão para navegador — idêntica a src/calc.js, usando window.DB em vez de require('./db'))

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

  const real = historico.map(r => {
    const diasFaturamento = diasDe(r.referencia, r.nom_operacao);
    // Minutagem = produtividade líquida: minutos de volume atendidos por HC
    // efetivamente produtivo (desconta a Pausa cadastrada em Dimensionamento).
    const hcEfetivo = r.hc_dimensionado ? r.hc_dimensionado * (1 - (r.pausa ?? 0)) : 0;
    const minutagem = (!hcEfetivo) ? null : (r.volume * r.tma) / 60 / hcEfetivo;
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
    const temContratado = hcContratadoBase != null && hcContratadoBase !== 0;

    for (const mes of mesesProj) {
      const dias = diasDe(mes, ultima.nom_operacao);
      const ajuste = ajustes.get(`${mes}__${ultima.nom_operacao}`);
      const volPrjBase = (!diasBase) ? 0 : (volBase / diasBase) * dias;
      const volPrj = volPrjBase * (1 + (ajuste?.ajuste_volume ?? 0));
      const tmaPrj = ultima.tma * (1 + (ajuste?.ajuste_tma ?? 0));
      const pausaPrj = pausaBase * (1 + (ajuste?.ajuste_pausa ?? 0));
      // Inverso da fórmula de Minutagem: mantém a mesma produtividade líquida
      // (já descontada a Pausa, já com os ajustes de Volume/TMA/Pausa do mês)
      // observada no mês-base ao projetar o HC.
      const hcPrj = temContratado
        ? hcContratadoBase
        : ((!minutBase) ? null : (volPrj * tmaPrj) / 60 / (minutBase * (1 - pausaPrj)));
      const minutagemPrj = (hcPrj && (1 - pausaPrj) !== 0) ? (volPrj * tmaPrj) / 60 / (hcPrj * (1 - pausaPrj)) : minutBase;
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
  const tbContrat = mapByKey(DB.prepare('SELECT * FROM tb_contratacoes_adicionais').all(), r => keyDist(r.referencia, r.nom_operacao, r.unidade));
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
    if (u.tipo_faturamento === TEMPO_LOGADO || u.tipo_faturamento === POSICAO) {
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
      const isHcBased = tipoFat === TEMPO_LOGADO || tipoFat === POSICAO;

      const volumeRevisado = Math.round(f.volume * pcrtVolume);
      // Faturamento por Tempo Logado/Posição (PA fixa): o HC Contratado é um
      // número fechado por operação — mas quando a operação tem mais de uma
      // filial (ex.: cadastrada em Tempo Logado/Posição em duas filiais), a
      // % de Distribuição de HC ainda decide QUAL filial recebe esse HC, senão
      // o mesmo HC Contratado é somado uma vez por filial (duplicando o total).
      // Se a filial não tem % própria (pcrtHc null): 0% quando a operação já
      // tem Distribuição de HC cadastrada em ALGUMA filial (ela só não bateu
      // nesta); sem NENHUMA Distribuição de HC cadastrada, divide o HC
      // Contratado em partes iguais entre as filiais que faturam essa operação
      // por Tempo Logado/Posição (1 filial só = 100% pra ela, igual antes).
      const pcrtHcTempoLogadoPosicao = pcrtHc != null
        ? pcrtHc
        : operacoesComDistHc.has(f.nom_operacao) ? 0 : 1 / (hcBasedFiliaisPorOperacao.get(f.nom_operacao) || 1);
      const hcRevisado = (isHcBased && f.hc_contratado > 0)
        ? Math.round(f.hc_contratado * pcrtHcTempoLogadoPosicao)
        : Math.round((f.hc_contratado > 0 ? f.hc_contratado : f.hc_dimensionado) * pcrtHc);
      // % de Distribuição de HC efetivamente usado no cálculo acima (igual
      // pcrtHc na maioria dos casos; no caso Tempo Logado/Posição com HC
      // Contratado, é o pcrtHcTempoLogadoPosicao — já com o fallback de
      // "sem Distribuição cadastrada" aplicado). Exposto no Analítico.
      const pctDistribuicaoHcAplicado = (isHcBased && f.hc_contratado > 0) ? pcrtHcTempoLogadoPosicao : pcrtHc;

      const abs = tbAbs.get(kDist)?.valor ?? 0;
      const to_ = tbTo.get(kDist)?.valor ?? 0;
      const ferias = tbFerias.get(kDist)?.valor ?? 0;
      const folga = tbFolga.get(kDist)?.valor ?? 0;

      // Reposições ficam fracionárias (necessidade real do mês); o arredondamento
      // para cima acontece uma única vez, no Total de Contratações.
      const reposicoes = (f.hc_dimensionado * to_ * pcrtHc) || 0;
      const contratacoesAdicionais = tbContrat.get(kDist)?.valor ?? 0;
      const evasao = tbEvasoes.get(kDist)?.valor ?? 0;
      const totalContratacoes = roundUp((reposicoes + contratacoesAdicionais) / (1 - evasao), 0) || 0;

      const cprb = tbCprb.get(kDist) || {};
      const reajuste = tbReajuste.get(kDist) || {};
      const unitarioReajustado = (unit.unitario_g3 ?? 0) * (1 + (cprb.valor ?? 0)) * (1 + (reajuste.valor ?? 0));

      // TEMPO LOGADO: HC Bruto = HC Revisado direto (PA fixa por tempo logado,
      // não infla por TFL). POSIÇÃO: apesar de também ser PA fixa (HC Revisado
      // vem do HC Contratado, não de Distribuição), o HC Bruto SIM é inflado
      // por Absenteísmo/Turnover/Férias/Folga, igual Minutagem/Evento — só
      // Contratações Adicionais entram por cima na sequência (hcCusto).
      const hcBruto = tipoFat === TEMPO_LOGADO ? hcRevisado : hcRevisado / (1 - (abs + to_ + ferias + folga));
      const hcCusto = hcBruto + totalContratacoes;

      let numeradorFaturamento = 0;
      if (tipoFat === TEMPO_LOGADO || tipoFat === POSICAO) numeradorFaturamento = hcRevisado / f.ocupacao;
      else if (tipoFat === MINUTAGEM_T) numeradorFaturamento = volumeRevisado * (1 - ((unit.abandono ?? 0) + (unit.shortcalls ?? 0))) * f.tma / 60;
      else if (tipoFat === EVENTO) numeradorFaturamento = volumeRevisado * (1 - ((unit.abandono ?? 0) + (unit.shortcalls ?? 0)));

      const cadOp = cadastroOperacoes.get(keyUnit) || {};

      const chaveCc = `${fil.cod_empresa}${fil.cod_filial}${cadOp.cod_centro_de_custo ?? ''}`;
      const totalTfl = abs + to_ + ferias + folga;
      const pesoFeriadoNac = pesoFeriadoNacional;
      const pesoFeriadoLoc = tbFerLoc.get(kDist)?.valor ?? null;
      // Cadastrada em Cadastro Dimensionamento, só preenchível quando há HC
      // Contratado (faturamento por Tempo Logado/Posição, PA fixa).
      const ocupacaoGarantia = f.ocupacao_garantia ?? 0;
      const qtdJovens = tbJovens.get(kDist)?.valor ?? 0;
      const hcDimJovem = hcBruto + qtdJovens;
      const spam = tbSpam.get(kDist)?.valor ?? null;
      const qtdSupervisores = spam ? hcRevisado / spam : null;
      const paHcInfra = isHcBased ? hcRevisado / f.ocupacao : (hcRevisado / f.ocupacao) * 1.06;
      // Taxa medida contra as PAs sem o buffer de 6% (Minutagem/Evento): não
      // divide a Ocupação por 1,06, então a taxa = Ocupação em todos os tipos.
      const txOcupPaInfra = hcRevisado === 0 ? 1 : hcRevisado / (hcRevisado / f.ocupacao);
      const receitaBodyshop = tbBodyshop.get(kDist)?.valor ?? 0;
      const receita = numeradorFaturamento * unitarioReajustado + receitaBodyshop;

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
    }
  }
  return out;
}

// ---------------------------------------------------------------
// TB_PROJECAO_FORECAST_FINAL
// ---------------------------------------------------------------
function buildFinal(ano, { responsavelPcp = null, apenasComCusto = true } = {}) {
  let rows = buildComplete(ano);
  if (apenasComCusto) rows = rows.filter(r => (r.fte_financeiro ?? 0) !== 0);
  if (responsavelPcp) rows = rows.filter(r => r.responsavel_pcp === responsavelPcp);
  return rows;
}
