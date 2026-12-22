// ===================================================================
// Parâmetros calculados: as fórmulas do motor de cálculo saíram do código e
// moram em tb_parametros_calculados, editáveis pela tela Configurações ›
// Parâmetros calculados (montador visual, sem digitar código).
//
// Uma fórmula é uma lista de BLOCOS (tokens) — é isso que o montador grava:
//   { k:'var', v:'hc_revisado' }   variável ou outro parâmetro calculado
//   { k:'num', v:1.06 }            número
//   { k:'txt', v:'EVENTO' }        texto (para comparar Tipo de faturamento etc.)
//   { k:'vazio' }                  valor vazio (célula em branco)
//   { k:'op', v:'+'|'-'|'*'|'/'|'^' }
//   { k:'cmp', v:'='|'<>'|'>'|'<'|'>='|'<=' }
//   { k:'fn', v:'SE' }             função — o bloco já abre o parêntese
//   { k:'(' } { k:')' } { k:';' }
//
// O avaliador usa a aritmética do próprio JavaScript, na mesma ordem em que a
// fórmula está escrita: as regras padrão abaixo reproduzem o motor antigo bit
// a bit (vazio conta como 0 numa conta, igual ao `?? 0` do código antigo).
//
// Etapas (contexto em que a fórmula roda, e portanto as variáveis que enxerga):
//   real      — cada mês REAL de Dimensionamento (operação × tipo × mês)
//   projecao  — cada mês PROJETADO (a partir do mês-base da operação)
//   resultado — cada operação × filial × mês do orçamento (vira o Analítico)
// ===================================================================

function criarFormulas() {
  const FUNCOES = {
    SE:         { rotulo: 'SE',         min: 3, max: 3, ajuda: 'SE(condição; valor se verdadeiro; valor se falso)' },
    E:          { rotulo: 'E',          min: 2, max: 9, ajuda: 'E(cond1; cond2; …) — verdadeiro se todas forem verdadeiras' },
    OU:         { rotulo: 'OU',         min: 2, max: 9, ajuda: 'OU(cond1; cond2; …) — verdadeiro se alguma for verdadeira' },
    NAO:        { rotulo: 'NÃO',        min: 1, max: 1, ajuda: 'NÃO(condição) — inverte verdadeiro/falso' },
    MIN:        { rotulo: 'MÍNIMO',     min: 2, max: 9, ajuda: 'MÍNIMO(a; b; …) — o menor valor' },
    MAX:        { rotulo: 'MÁXIMO',     min: 2, max: 9, ajuda: 'MÁXIMO(a; b; …) — o maior valor' },
    ARRED:      { rotulo: 'ARRED',      min: 1, max: 2, ajuda: 'ARRED(valor; casas) — arredonda (casas opcional, padrão 0)' },
    ARRED_CIMA: { rotulo: 'ARRED.CIMA', min: 2, max: 2, ajuda: 'ARRED.CIMA(valor; casas) — arredonda para cima' },
    ABS:        { rotulo: 'ABS',        min: 1, max: 1, ajuda: 'ABS(valor) — valor absoluto' },
    SEERRO:     { rotulo: 'SEERRO',     min: 2, max: 2, ajuda: 'SEERRO(valor; alternativa) — usa a alternativa quando o valor é vazio ou inválido' },
  };

  const FORMATOS = [
    { v: 'number', rotulo: 'Número' },
    { v: 'integer', rotulo: 'Inteiro' },
    { v: 'decimal2', rotulo: 'Decimal (#,##)' },
    { v: 'percent', rotulo: 'Percentual' },
    { v: 'currency', rotulo: 'Moeda (R$)' },
    { v: 'bool', rotulo: 'Sim/Não' },
  ];

  const ETAPAS = {
    real: { rotulo: 'Mês real', ajuda: 'Roda em cada mês real cadastrado em Dimensionamento (operação × tipo × mês).' },
    projecao: { rotulo: 'Projeção', ajuda: 'Roda em cada mês projetado, a partir do mês-base da operação.' },
    resultado: { rotulo: 'Resultado', ajuda: 'Roda em cada operação × filial × mês do orçamento (linhas do Analítico).' },
  };

  // Variáveis de entrada de cada etapa (vêm dos cadastros; não são fórmulas).
  const V = (codigo, nome, categoria, tipo = 'num', ajuda = '') => ({ codigo, nome, categoria, tipo, ajuda });
  const VARIAVEIS = {
    real: [
      V('volume', 'Volume', 'Dimensionamento'),
      V('tma', 'TMA (seg)', 'Dimensionamento'),
      V('pausa', 'Pausa', 'Dimensionamento'),
      V('ocupacao', 'Ocupação', 'Dimensionamento'),
      V('hc_dimensionado', 'HC Dimensionado', 'Dimensionamento'),
      V('hc_contratado', 'HC Contratado', 'Dimensionamento'),
      V('dias_faturamento', 'Dias de faturamento do mês', 'Calendário', 'num', 'Base 5x2 ou 6x1 conforme o Tipo Escala da operação.'),
      V('tipo_dimens', 'Tipo de dimensionamento', 'Dimensionamento', 'txt'),
      V('operacao', 'Operação', 'Cadastro', 'txt'),
    ],
    projecao: [
      V('volume_base', 'Volume do mês-base', 'Mês-base'),
      V('tma_base', 'TMA do mês-base', 'Mês-base'),
      V('pausa_base', 'Pausa do mês-base', 'Mês-base', 'num', 'Vazio vira 0.'),
      V('ocupacao', 'Ocupação do mês-base', 'Mês-base'),
      V('dias_base', 'Dias de faturamento do mês-base', 'Mês-base'),
      V('minutagem_base', 'Minutagem do mês-base', 'Mês-base', 'num', 'Resultado do parâmetro "Minutagem (mês real)" no mês-base.'),
      V('hc_contratado_base', 'HC Contratado do mês-base', 'Mês-base'),
      V('dias', 'Dias de faturamento do mês', 'Calendário'),
      V('ajuste_volume', 'Ajuste Volume (%)', 'Ajuste de Premissas'),
      V('ajuste_tma', 'Ajuste TMA (%)', 'Ajuste de Premissas'),
      V('ajuste_pausa', 'Ajuste Pausa (%)', 'Ajuste de Premissas'),
      V('tipo_dimens', 'Tipo de dimensionamento', 'Dimensionamento', 'txt'),
      V('operacao', 'Operação', 'Cadastro', 'txt'),
    ],
    resultado: [
      V('volume', 'Volume (premissa do mês)', 'Dimensionamento', 'num', 'Volume real ou projetado da operação, antes da distribuição por filial.'),
      V('tma', 'TMA (seg)', 'Dimensionamento'),
      V('pausa', 'Pausa', 'Dimensionamento'),
      V('ocupacao', 'Ocupação', 'Dimensionamento'),
      V('ocupacao_garantia', 'Ocupação Garantia', 'Dimensionamento'),
      V('hc_dimensionado', 'HC Dimensionado (premissa)', 'Dimensionamento'),
      V('hc_contratado', 'HC Contratado', 'Dimensionamento'),
      V('minutagem', 'Minutagem', 'Dimensionamento'),
      V('dias_faturamento', 'Dias de faturamento do mês', 'Calendário'),
      V('pct_dist_volume', '% Distribuição Volume', 'Distribuição', 'num', 'Vazio quando a filial não tem % cadastrado.'),
      V('pct_dist_hc', '% Distribuição HC', 'Distribuição'),
      V('pct_dist_hc_pa_fixa', '% Distribuição HC (PA fixa)', 'Distribuição', 'num',
        'Igual ao % Distribuição HC; sem % na filial vale 0 se a operação já tem distribuição em outra filial, ou divide igualmente entre as filiais de PA fixa.'),
      V('absenteismo', 'Absenteísmo', 'Premissas Overstaff'),
      V('turnover', 'Turnover', 'Premissas Overstaff'),
      V('ferias', 'Férias', 'Premissas Overstaff'),
      V('folga', 'Folga Adicional', 'Premissas Overstaff'),
      V('evasao', 'Evasão', 'Contratações'),
      V('contratacoes_adicionais', 'Contratações Adicionais', 'Contratações'),
      V('qtd_jovens', 'Qtd. Jovem Aprendiz', 'Contratações'),
      V('spam', 'Spam Supervisão', 'Contratações', 'num', 'Vazio quando não cadastrado.'),
      V('unitario_g3', 'Unitário G3', 'Faturamento'),
      V('abandono', 'Abandono', 'Faturamento'),
      V('shortcalls', 'Shortcalls', 'Faturamento'),
      V('cprb', 'CPRB %', 'Faturamento'),
      V('reajuste', 'Reajuste %', 'Faturamento'),
      V('bodyshop', 'Receita Bodyshop', 'Faturamento'),
      V('tipo_faturamento', 'Tipo de faturamento', 'Faturamento', 'txt'),
      V('peso_feriado_nacional', 'Peso feriado nacional', 'Calendário'),
      V('tipo_escala', 'Tipo Escala', 'Cadastro', 'txt'),
      V('tipo_linha', 'Tipo de linha (REAL/PROJETADO)', 'Cadastro', 'txt'),
      V('tipo_dimens', 'Tipo de dimensionamento', 'Dimensionamento', 'txt'),
      V('operacao', 'Operação', 'Cadastro', 'txt'),
      V('filial', 'Filial', 'Cadastro', 'txt'),
    ],
  };

  // Regras atuais do motor, mapeadas. `formula` em texto só para ficar legível
  // aqui; vira blocos (tokens) via textoParaBlocos. `saida`: campo do resultado
  // que recebe o valor (quando difere do código).
  const P = (codigo, grupo, etapa, nome, formato, formula, descricao, saida) =>
    ({ codigo, grupo, etapa, nome, formato, formula, descricao, saida: saida || null });
  const PADRAO = [
    // ---- Volume ----
    P('volume_projetado', 'Volume', 'projecao', 'Volume projetado', 'number',
      'SE(dias_base; volume_base / dias_base * dias; 0) * (1 + ajuste_volume)',
      'Volume do mês-base por dia de faturamento × dias do mês projetado, com o Ajuste Volume do mês.'),
    P('volume_revisado', 'Volume', 'resultado', 'Volume Revisado', 'number',
      'ARRED(volume * pct_dist_volume)',
      'Volume da operação distribuído para a filial.', '_volume_revisado'),

    // ---- Produtividade ----
    P('minutagem_real', 'Produtividade', 'real', 'Minutagem (mês real)', 'number',
      'SE(hc_dimensionado * (1 - pausa); volume * tma / 60 / (hc_dimensionado * (1 - pausa)); VAZIO)',
      'Minutos atendidos por HC produtivo (desconta a Pausa). É a produtividade que a projeção mantém.'),
    P('tma_projetado', 'Produtividade', 'projecao', 'TMA projetado', 'number',
      'tma_base * (1 + ajuste_tma)', 'TMA do mês-base com o Ajuste TMA do mês.'),
    P('pausa_projetada', 'Produtividade', 'projecao', 'Pausa projetada', 'percent',
      'pausa_base * (1 + ajuste_pausa)', 'Pausa do mês-base com o Ajuste Pausa do mês.'),
    P('minutagem_projetada', 'Produtividade', 'projecao', 'Minutagem projetada', 'number',
      'SE(E(hc_projetado; (1 - pausa_projetada) <> 0); volume_projetado * tma_projetado / 60 / (hc_projetado * (1 - pausa_projetada)); minutagem_base)',
      'Minutagem resultante do mês projetado.'),

    // ---- HC ----
    P('hc_projetado', 'HC', 'projecao', 'HC projetado', 'number',
      'SE(hc_contratado_base; hc_contratado_base; SE(minutagem_base; volume_projetado * tma_projetado / 60 / (minutagem_base * (1 - pausa_projetada)); VAZIO))',
      'Com HC Contratado no mês-base, repete o contratado; senão, inverso da Minutagem: mantém a produtividade do mês-base.'),
    P('hc_revisado', 'HC', 'resultado', 'HC Revisado', 'number',
      'SE(E(pa_fixa; hc_contratado > 0); ARRED(hc_contratado * pct_dist_hc_pa_fixa); ARRED(SE(hc_contratado > 0; hc_contratado; hc_dimensionado) * pct_dist_hc))',
      'HC da operação distribuído para a filial (PA fixa com HC Contratado usa a distribuição de PA fixa).', '_hc_revisado'),
    P('pct_dist_hc_aplicado', 'HC', 'resultado', '% Distribuição HC aplicado', 'percent',
      'SE(E(pa_fixa; hc_contratado > 0); pct_dist_hc_pa_fixa; pct_dist_hc)',
      '% de distribuição efetivamente usado no HC Revisado.', 'pct_distribuicao_hc'),
    P('total_tfl', 'HC', 'resultado', 'Total TFL', 'percent',
      'absenteismo + turnover + ferias + folga', 'Soma de Absenteísmo, Turnover, Férias e Folga Adicional.'),
    P('hc_bruto', 'HC', 'resultado', 'HC Dimensionado (HC Bruto)', 'number',
      'SE(tipo_faturamento = "TEMPO LOGADO"; hc_revisado; hc_revisado / (1 - total_tfl))',
      'Tempo Logado não infla pelo TFL; os demais tipos cobrem Absenteísmo/Turnover/Férias/Folga.', 'hc_dim'),
    P('hc_dim_jovem', 'HC', 'resultado', 'HC Dim. + Jovem Aprendiz', 'number',
      'hc_bruto + qtd_jovens', 'HC Bruto mais os jovens aprendizes.'),
    P('supervisores', 'HC', 'resultado', 'Supervisores', 'number',
      'SE(spam; hc_revisado / spam; VAZIO)', 'HC Revisado ÷ Spam de supervisão.', 'supervisor'),
    P('fte_financeiro', 'HC', 'resultado', 'FTE Financeiro', 'number',
      'hc_bruto + total_contratacoes', 'HC que gera custo: HC Bruto + Total de Contratações.'),

    // ---- Contratações ----
    P('reposicoes', 'Contratações', 'resultado', 'Reposições (Turnover)', 'number',
      'SEERRO(hc_dimensionado * turnover * pct_dist_hc; 0)',
      'Reposição do turnover, fracionária (o arredondamento acontece só no Total de Contratações).'),
    P('total_contratacoes', 'Contratações', 'resultado', 'Total de Contratações', 'number',
      'SEERRO(ARRED_CIMA((reposicoes + contratacoes_adicionais) / (1 - evasao); 0); 0)',
      'Reposições + Contratações Adicionais, cobrindo a Evasão, arredondado para cima.', 'hc_treinamento'),

    // ---- Faturamento ----
    P('pa_fixa', 'Faturamento', 'resultado', 'Faturamento por PA fixa', 'bool',
      'OU(tipo_faturamento = "TEMPO LOGADO"; tipo_faturamento = "POSIÇÃO")',
      'Tipos de faturamento baseados em HC (posição fixa). Muda a origem do HC Revisado e o PA HC Infra. Só pode depender do Tipo de faturamento.'),
    P('fat_tempo_logado', 'Faturamento', 'resultado', 'Quantidade faturável — Tempo Logado', 'number',
      'hc_revisado / ocupacao', 'Posições faturadas por tempo logado.'),
    P('fat_posicao', 'Faturamento', 'resultado', 'Quantidade faturável — Posição', 'number',
      'hc_revisado / ocupacao', 'Posições de atendimento contratadas.'),
    P('fat_minutagem', 'Faturamento', 'resultado', 'Quantidade faturável — Minutagem', 'number',
      'volume_revisado * (1 - (abandono + shortcalls)) * tma / 60', 'Minutos atendidos (desconta abandono e shortcalls).'),
    P('fat_evento', 'Faturamento', 'resultado', 'Quantidade faturável — Evento', 'number',
      'volume_revisado * (1 - (abandono + shortcalls))', 'Chamadas atendidas (desconta abandono e shortcalls).'),
    P('quantidade_faturavel', 'Faturamento', 'resultado', 'Quantidade faturável', 'number',
      'SE(OU(tipo_faturamento = "TEMPO LOGADO"; tipo_faturamento = "POSIÇÃO"); SE(tipo_faturamento = "TEMPO LOGADO"; fat_tempo_logado; fat_posicao); SE(tipo_faturamento = "MINUTAGEM"; fat_minutagem; SE(tipo_faturamento = "EVENTO"; fat_evento; 0)))',
      'Escolhe a quantidade faturável conforme o Tipo de faturamento.', '_numerador_faturamento'),
    P('unitario_reajustado', 'Faturamento', 'resultado', 'Unitário Reajustado', 'currency',
      'unitario_g3 * (1 + cprb) * (1 + reajuste)', 'Unitário G3 com CPRB e Reajuste.'),
    P('receita_bruta', 'Faturamento', 'resultado', 'Receita Bruta', 'currency',
      'quantidade_faturavel * unitario_reajustado + bodyshop', 'Quantidade faturável × Unitário Reajustado + Bodyshop.'),

    // ---- Infraestrutura ----
    P('pa_hc_infra', 'Infraestrutura', 'resultado', 'PA HC Infra', 'number',
      'SE(pa_fixa; hc_revisado / ocupacao; hc_revisado / ocupacao * 1.06)',
      'Posições físicas necessárias; Minutagem/Evento somam 6% de folga de infraestrutura.'),
    P('taxa_ocup_pa_infra', 'Infraestrutura', 'resultado', 'Taxa Ocupação PA Infra', 'decimal2',
      'SE(hc_revisado = 0; 1; hc_revisado / (hc_revisado / ocupacao))', 'HC Revisado ÷ PAs sem a folga de 6% (= Ocupação).'),
  ];
  const GRUPOS_PADRAO = ['Volume', 'Produtividade', 'HC', 'Contratações', 'Faturamento', 'Infraestrutura'];
  const DESCRICAO_GRUPOS = {
    Volume: 'Volume projetado a partir da base e volume distribuído por filial.',
    Produtividade: 'Minutagem, TMA e pausa do mês real e da projeção.',
    HC: 'HC projetado, revisado e bruto, TFL, jovens, supervisores e FTE.',
    Contratações: 'Reposições por turnover e total de contratações.',
    Faturamento: 'Quantidade faturável por tipo, unitário reajustado e receita.',
    Infraestrutura: 'Posições de atendimento (PA) e taxa de ocupação.',
  };

  // ---------------------------------------------------------------
  // Texto -> blocos (só usado para escrever as regras padrão acima).
  // ---------------------------------------------------------------
  function textoParaBlocos(txt) {
    const out = [];
    let i = 0;
    while (i < txt.length) {
      const ch = txt[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (/[0-9]/.test(ch)) {
        let j = i; while (j < txt.length && /[0-9.]/.test(txt[j])) j++;
        out.push({ k: 'num', v: Number(txt.slice(i, j)) }); i = j; continue;
      }
      if (ch === '"') {
        const j = txt.indexOf('"', i + 1);
        out.push({ k: 'txt', v: txt.slice(i + 1, j) }); i = j + 1; continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        let j = i; while (j < txt.length && /[A-Za-z_0-9]/.test(txt[j])) j++;
        const w = txt.slice(i, j);
        if (txt[j] === '(' && FUNCOES[w]) { out.push({ k: 'fn', v: w }); i = j + 1; continue; }
        if (w === 'VAZIO') { out.push({ k: 'vazio' }); i = j; continue; }
        out.push({ k: 'var', v: w }); i = j; continue;
      }
      const dois = txt.slice(i, i + 2);
      if (dois === '<>' || dois === '>=' || dois === '<=') { out.push({ k: 'cmp', v: dois }); i += 2; continue; }
      if ('=<>'.includes(ch)) { out.push({ k: 'cmp', v: ch }); i++; continue; }
      if ('+-*/^'.includes(ch)) { out.push({ k: 'op', v: ch }); i++; continue; }
      if (ch === '(' || ch === ')' || ch === ';') { out.push({ k: ch }); i++; continue; }
      throw new Error('caractere inesperado: ' + ch);
    }
    return out;
  }

  // ---------------------------------------------------------------
  // Blocos -> árvore. Erros trazem a posição do bloco (o montador destaca).
  // ---------------------------------------------------------------
  class ErroFormula extends Error {
    constructor(msg, pos) { super(msg); this.pos = pos; }
  }

  function analisar(blocos) {
    if (!Array.isArray(blocos) || blocos.length === 0) throw new ErroFormula('A fórmula está vazia.', 0);
    let i = 0;
    const ver = () => blocos[i];
    const eh = (k, v) => ver() && ver().k === k && (v === undefined || ver().v === v);

    function expr() { return comparacao(); }
    function comparacao() {
      let a = soma();
      if (eh('cmp')) {
        const op = blocos[i++].v;
        const b = soma();
        a = { t: 'cmp', op, a, b };
        if (eh('cmp')) throw new ErroFormula('Use E(…) ou OU(…) para juntar duas comparações.', i);
      }
      return a;
    }
    function soma() {
      let a = produto();
      while (eh('op', '+') || eh('op', '-')) { const op = blocos[i++].v; a = { t: 'bin', op, a, b: produto() }; }
      return a;
    }
    function produto() {
      let a = potencia();
      while (eh('op', '*') || eh('op', '/')) { const op = blocos[i++].v; a = { t: 'bin', op, a, b: potencia() }; }
      return a;
    }
    function potencia() {
      const a = unario();
      if (eh('op', '^')) { i++; return { t: 'bin', op: '^', a, b: potencia() }; }
      return a;
    }
    function unario() {
      if (eh('op', '-')) { i++; return { t: 'neg', a: unario() }; }
      return primario();
    }
    function primario() {
      const b = ver();
      if (!b) throw new ErroFormula('A fórmula termina no meio: falta um valor.', i);
      if (b.k === 'num') { i++; if (typeof b.v !== 'number' || !Number.isFinite(b.v)) throw new ErroFormula('Número inválido.', i - 1); return { t: 'num', v: b.v }; }
      if (b.k === 'txt') { i++; return { t: 'txt', v: String(b.v) }; }
      if (b.k === 'vazio') { i++; return { t: 'vazio' }; }
      if (b.k === 'var') { i++; return { t: 'var', v: b.v, pos: i - 1 }; }
      if (b.k === '(') {
        const ini = i; i++;
        const e = expr();
        if (!eh(')')) throw new ErroFormula('Falta fechar o parêntese.', ini);
        i++; return e;
      }
      if (b.k === 'fn') {
        const def = FUNCOES[b.v];
        if (!def) throw new ErroFormula('Função desconhecida: ' + b.v, i);
        const ini = i; i++;
        const args = [];
        if (!eh(')')) {
          args.push(expr());
          while (eh(';')) { i++; args.push(expr()); }
        }
        if (!eh(')')) throw new ErroFormula(`Falta fechar ${def.rotulo}( com ")" — ou separar os argumentos com ";".`, ini);
        i++;
        if (args.length < def.min || args.length > def.max) {
          throw new ErroFormula(`${def.rotulo} espera ${def.min === def.max ? def.min : def.min + ' a ' + def.max} argumento(s), recebeu ${args.length}. ${def.ajuda}`, ini);
        }
        return { t: 'fn', f: b.v, args };
      }
      if (b.k === ')') throw new ErroFormula('Parêntese fechado sem ter sido aberto, ou valor faltando antes dele.', i);
      if (b.k === ';') throw new ErroFormula('";" só separa argumentos dentro de uma função.', i);
      throw new ErroFormula('Falta um valor antes deste operador.', i);
    }

    const arvore = expr();
    if (i < blocos.length) {
      const b = blocos[i];
      throw new ErroFormula(b.k === ')' ? 'Parêntese fechado sem ter sido aberto.' : 'Falta um operador entre estes dois blocos.', i);
    }
    return arvore;
  }

  function referencias(arvore, acc = new Set()) {
    if (!arvore) return acc;
    if (arvore.t === 'var') acc.add(arvore.v);
    if (arvore.a) referencias(arvore.a, acc);
    if (arvore.b) referencias(arvore.b, acc);
    if (arvore.args) arvore.args.forEach(x => referencias(x, acc));
    return acc;
  }

  // Arredondamento para cima — mesma função usada pelo motor desde sempre.
  function arredCima(n, casas = 0) {
    const f = Math.pow(10, casas);
    return Math.ceil((n - Number.EPSILON) * f) / f;
  }

  // Árvore -> função (ctx) => valor. Sem eval: só closures.
  function compilarArvore(n) {
    switch (n.t) {
      case 'num': { const v = n.v; return () => v; }
      case 'txt': { const v = n.v; return () => v; }
      case 'vazio': return () => null;
      case 'var': { const k = n.v; return (c) => { const x = c[k]; return x === undefined ? null : x; }; }
      case 'neg': { const a = compilarArvore(n.a); return (c) => -a(c); }
      case 'bin': {
        const a = compilarArvore(n.a), b = compilarArvore(n.b);
        if (n.op === '+') return (c) => a(c) + b(c);
        if (n.op === '-') return (c) => a(c) - b(c);
        if (n.op === '*') return (c) => a(c) * b(c);
        if (n.op === '/') return (c) => a(c) / b(c);
        return (c) => Math.pow(a(c), b(c));
      }
      case 'cmp': {
        const a = compilarArvore(n.a), b = compilarArvore(n.b);
        if (n.op === '=') return (c) => a(c) === b(c);
        if (n.op === '<>') return (c) => a(c) !== b(c);
        if (n.op === '>') return (c) => a(c) > b(c);
        if (n.op === '<') return (c) => a(c) < b(c);
        if (n.op === '>=') return (c) => a(c) >= b(c);
        return (c) => a(c) <= b(c);
      }
      case 'fn': {
        const g = n.args.map(compilarArvore);
        switch (n.f) {
          case 'SE': return (c) => (g[0](c) ? g[1](c) : g[2](c));
          case 'E': return (c) => g.every(f => !!f(c));
          case 'OU': return (c) => g.some(f => !!f(c));
          case 'NAO': return (c) => !g[0](c);
          case 'MIN': return (c) => Math.min(...g.map(f => f(c)));
          case 'MAX': return (c) => Math.max(...g.map(f => f(c)));
          case 'ARRED': return g.length === 1
            ? (c) => Math.round(g[0](c))
            : (c) => { const f = Math.pow(10, g[1](c) || 0); return Math.round(g[0](c) * f) / f; };
          case 'ARRED_CIMA': return (c) => arredCima(g[0](c), g[1](c) || 0);
          case 'ABS': return (c) => Math.abs(g[0](c));
          case 'SEERRO': return (c) => { const x = g[0](c); return (x == null || Number.isNaN(x)) ? g[1](c) : (x === 0 ? 0 : x); };
        }
      }
    }
    throw new Error('nó desconhecido');
  }

  // ---------------------------------------------------------------
  // Leitura do banco + montagem do motor
  // ---------------------------------------------------------------
  const porCodigoPadrao = new Map(PADRAO.map(p => [p.codigo, p]));
  const blocosPadrao = new Map(PADRAO.map(p => [p.codigo, textoParaBlocos(p.formula)]));

  function lerBlocos(texto) {
    try { const b = JSON.parse(texto); return Array.isArray(b) ? b : null; } catch (_) { return null; }
  }

  function existeTabela() {
    return !!DB.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name='tb_parametros_calculados'").get();
  }

  // Lista crua (registros do banco; se a tabela não existe, as regras padrão).
  function listar() {
    if (!existeTabela()) return PADRAO.map((p, i) => linhaPadrao(p, i));
    return DB.prepare('SELECT * FROM tb_parametros_calculados ORDER BY ordem, codigo').all();
  }

  function linhaPadrao(p, ordem) {
    return { codigo: p.codigo, nome: p.nome, grupo: p.grupo, etapa: p.etapa, formato: p.formato,
             descricao: p.descricao, formula: JSON.stringify(blocosPadrao.get(p.codigo)), ordem: ordem + 1, sistema: 1 };
  }

  // Cria a tabela e inclui regras padrão que ainda não existem (banco novo,
  // ou regra nova numa atualização do sistema). Não mexe em nada já gravado.
  function garantirTabela() {
    DB.exec(`CREATE TABLE IF NOT EXISTS tb_parametros_calculados (
      codigo TEXT PRIMARY KEY, nome TEXT NOT NULL, grupo TEXT, etapa TEXT NOT NULL,
      formato TEXT, descricao TEXT, formula TEXT NOT NULL, ordem REAL, sistema INTEGER DEFAULT 0)`);
    const existentes = new Set(DB.prepare('SELECT codigo FROM tb_parametros_calculados').all().map(r => r.codigo));
    const ins = DB.prepare(`INSERT INTO tb_parametros_calculados (codigo, nome, grupo, etapa, formato, descricao, formula, ordem, sistema)
                            VALUES (?,?,?,?,?,?,?,?,1)`);
    PADRAO.forEach((p, i) => {
      if (existentes.has(p.codigo)) return;
      const l = linhaPadrao(p, i);
      ins.run(l.codigo, l.nome, l.grupo, l.etapa, l.formato, l.descricao, l.formula, l.ordem);
    });
  }

  // Valida um conjunto de parâmetros: cada fórmula analisa, toda referência
  // existe na etapa, sem ciclo. Devolve { ordem: {etapa: [p...]}, erros: {codigo: msg} }.
  function validarConjunto(lista) {
    const erros = {};
    const porCod = new Map(lista.map(p => [p.codigo, p]));
    const info = new Map();
    for (const p of lista) {
      const blocos = Array.isArray(p.blocos) ? p.blocos : lerBlocos(p.formula);
      try {
        if (!blocos) throw new ErroFormula('Fórmula ilegível.', 0);
        const arv = analisar(blocos);
        const refs = referencias(arv);
        const vars = new Set((VARIAVEIS[p.etapa] || []).map(v => v.codigo));
        for (const r of refs) {
          if (vars.has(r)) continue;
          const alvo = porCod.get(r);
          if (!alvo) throw new ErroFormula(`"${r}" não existe (foi excluído?).`, 0);
          if (alvo.etapa !== p.etapa) throw new ErroFormula(`"${alvo.nome}" é da etapa ${ETAPAS[alvo.etapa].rotulo} e não está disponível aqui.`, 0);
        }
        info.set(p.codigo, { p, arv, deps: [...refs].filter(r => porCod.has(r)) });
      } catch (e) {
        erros[p.codigo] = e.message;
      }
    }
    // ordenação topológica (estável pela `ordem`), detectando ciclo
    const ordem = { real: [], projecao: [], resultado: [] };
    const estado = new Map();
    const visitar = (cod, pilha) => {
      if (estado.get(cod) === 2) return;
      if (estado.get(cod) === 1) {
        const ciclo = pilha.slice(pilha.indexOf(cod)).map(c => porCod.get(c)?.nome || c);
        for (const c of pilha.slice(pilha.indexOf(cod))) erros[c] = erros[c] || 'Referência circular: ' + [...ciclo, porCod.get(cod)?.nome].join(' → ');
        return;
      }
      const it = info.get(cod);
      if (!it) return;
      estado.set(cod, 1);
      for (const d of it.deps) visitar(d, [...pilha, cod]);
      estado.set(cod, 2);
      if (!erros[cod] && it.deps.every(d => !erros[d])) ordem[it.p.etapa].push(it);
      else if (!erros[cod]) erros[cod] = 'Depende de um parâmetro com erro.';
    };
    [...info.keys()].sort((a, b) => (porCod.get(a).ordem ?? 0) - (porCod.get(b).ordem ?? 0)).forEach(c => visitar(c, []));
    return { ordem, erros };
  }

  // Monta o motor a partir do banco. `sobrepor`: { codigo: registro } — usado
  // pela prévia da tela, para testar uma fórmula sem gravar.
  let sobreposicaoAtiva = null;
  function comSobreposicao(sobrepor, fn) {
    const antes = sobreposicaoAtiva;
    sobreposicaoAtiva = sobrepor;
    try { return fn(); } finally { sobreposicaoAtiva = antes; }
  }

  function montar(sobrepor = sobreposicaoAtiva) {
    const lista = listar().map(r => ({ ...r }));
    if (sobrepor) {
      for (const [cod, rec] of Object.entries(sobrepor)) {
        const i = lista.findIndex(x => x.codigo === cod);
        if (rec === null) { if (i >= 0) lista.splice(i, 1); continue; }
        if (i >= 0) lista[i] = { ...lista[i], ...rec }; else lista.push({ ...rec });
      }
    }
    // Regra padrão que sumiu do banco (ou ficou inválida) volta à fórmula
    // padrão: o motor nunca fica sem HC/Receita por causa de um cadastro.
    const avisos = [];
    for (const p of PADRAO) {
      if (!lista.some(x => x.codigo === p.codigo)) lista.push(linhaPadrao(p, PADRAO.indexOf(p)));
    }
    let { ordem, erros } = validarConjunto(lista);
    for (let volta = 0; volta < 10 && Object.keys(erros).length; volta++) {
      for (const cod of Object.keys(erros)) {
        const i = lista.findIndex(x => x.codigo === cod);
        if (porCodigoPadrao.has(cod)) {
          avisos.push(`${lista[i].nome}: ${erros[cod]} — usando a fórmula padrão.`);
          lista[i] = { ...lista[i], formula: JSON.stringify(blocosPadrao.get(cod)), blocos: undefined };
        } else {
          avisos.push(`${lista[i].nome}: ${erros[cod]} — parâmetro ignorado.`);
          lista.splice(i, 1);
        }
      }
      ({ ordem, erros } = validarConjunto(lista));
    }
    const etapa = (nome) => {
      const passos = ordem[nome].map(it => ({ codigo: it.p.codigo, fn: compilarArvore(it.arv) }));
      return (ctx) => { for (const s of passos) ctx[s.codigo] = s.fn(ctx); return ctx; };
    };
    const saidas = ordem.resultado.map(it => ({
      codigo: it.p.codigo,
      campo: porCodigoPadrao.get(it.p.codigo)?.saida || it.p.codigo,
    }));
    const personalizados = lista.filter(p => !porCodigoPadrao.has(p.codigo) && ordem.resultado.some(it => it.p.codigo === p.codigo))
      .map(p => ({ codigo: p.codigo, nome: p.nome, formato: p.formato || 'number', grupo: p.grupo }));
    const paFixaIt = ordem.resultado.find(it => it.p.codigo === 'pa_fixa');
    const paFixaFn = paFixaIt ? compilarArvore(paFixaIt.arv) : () => false;
    return {
      real: etapa('real'),
      projecao: etapa('projecao'),
      resultado: etapa('resultado'),
      saidas,
      personalizados,
      avisos,
      // Só com o Tipo de faturamento (usado antes de existir o contexto da linha).
      paFixa: (tipo) => !!paFixaFn({ tipo_faturamento: tipo ?? null }),
    };
  }

  // Assinatura das fórmulas padrão que foram alteradas — entra no
  // identificador do motor (Versões/Comparativo): mudar uma regra do motor
  // marca as versões calculadas antes como "motor diferente".
  function assinaturaAlteracoes() {
    let lista;
    try { lista = listar(); } catch (_) { return ''; }
    const alteradas = lista
      .filter(r => porCodigoPadrao.has(r.codigo) && !mesmaFormula(r.formula, blocosPadrao.get(r.codigo)))
      .map(r => r.codigo + '=' + r.formula).sort();
    return alteradas.join('\n');
  }

  function mesmaFormula(texto, blocos) {
    const a = lerBlocos(texto);
    return !!a && JSON.stringify(a) === JSON.stringify(blocos);
  }

  // Blocos -> texto legível, com os NOMES das variáveis/parâmetros (para o
  // Histórico de Alterações e para os títulos do montador).
  function nomesConhecidos() {
    const m = new Map();
    for (const lista of Object.values(VARIAVEIS)) for (const v of lista) if (!m.has(v.codigo)) m.set(v.codigo, v.nome);
    try { for (const r of listar()) m.set(r.codigo, r.nome); } catch (_) { for (const p of PADRAO) m.set(p.codigo, p.nome); }
    return m;
  }
  const ROTULO_OP = { '*': '×', '/': '÷', '-': '−', '+': '+', '^': '^' };
  const ROTULO_CMP = { '=': '=', '<>': '≠', '>': '>', '<': '<', '>=': '≥', '<=': '≤' };
  function rotuloBloco(b, nomes) {
    switch (b.k) {
      case 'var': return nomes.get(b.v) || b.v;
      case 'num': return Number(b.v).toLocaleString('pt-BR', { maximumFractionDigits: 10 });
      case 'txt': return '"' + b.v + '"';
      case 'vazio': return 'VAZIO';
      case 'op': return ROTULO_OP[b.v] || b.v;
      case 'cmp': return ROTULO_CMP[b.v] || b.v;
      case 'fn': return (FUNCOES[b.v]?.rotulo || b.v) + '(';
      default: return b.k;
    }
  }
  function blocosParaTexto(blocos, nomes = nomesConhecidos()) {
    let s = '';
    for (const b of blocos || []) {
      const r = rotuloBloco(b, nomes);
      if (b.k === ')' || b.k === ';') s = s.replace(/ $/, '') + r + ' ';
      else if (b.k === 'fn' || b.k === '(') s += r;
      else s += r + ' ';
    }
    return s.trim();
  }
  function textoLegivel(textoJson) {
    if (textoJson == null || textoJson === '') return '';
    const b = lerBlocos(textoJson);
    return b ? blocosParaTexto(b) : String(textoJson);
  }

  function slug(nome) {
    return String(nome || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'parametro';
  }

  return {
    FUNCOES, FORMATOS, ETAPAS, VARIAVEIS, PADRAO, GRUPOS_PADRAO, DESCRICAO_GRUPOS,
    textoParaBlocos, analisar, referencias, compilarArvore, validarConjunto,
    garantirTabela, listar, montar, assinaturaAlteracoes, mesmaFormula, slug, arredCima,
    rotuloBloco, blocosParaTexto, textoLegivel, nomesConhecidos, lerBlocos,
    comSobreposicao,
    // Códigos referenciados por uma fórmula gravada (texto JSON); vazio se ilegível.
    refsDe: (texto) => { try { return referencias(analisar(lerBlocos(texto))); } catch (_) { return new Set(); } },
    blocosPadrao: (codigo) => blocosPadrao.get(codigo) || null,
    padraoDe: (codigo) => porCodigoPadrao.get(codigo) || null,
    // Campo do resultado (linha do Analítico) que recebe o valor do parâmetro.
    saidaDe: (codigo) => porCodigoPadrao.get(codigo)?.saida || codigo,
    ehPadrao: (codigo) => porCodigoPadrao.has(codigo),
    ErroFormula,
  };
}

const Formulas = criarFormulas();
