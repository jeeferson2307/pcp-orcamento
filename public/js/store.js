// Camada de dados local — equivalente a src/routes.js, mas como funções JS
// chamadas diretamente pela UI (sem HTTP, sem servidor).
// Toda operação que grava dados chama notifyChanged(), que o file-store.js
// usa para regravar o arquivo .sqlite em disco (debounced).

function notifyChanged() {
  if (window.onDbChanged) window.onDbChanged();
}

function columnsOf(table) {
  return DB.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
}

function wideIdCols(cfg) {
  return cfg.hasTipoDimens ? ['referencia', 'tipo_dimens', 'nom_operacao'] : ['referencia', 'nom_operacao'];
}

// Nomes dos 12 meses do ano, em ordem — usado pelo filtro de Mês (seleção
// múltipla por nome) do Painel Gerencial, tanto aqui (converter nome em
// número de 2 dígitos) quanto em pages.js (montar as opções do multi-combo).
const MES_NOMES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

const Store = {
  getMeta() {
    const filiais = DB.prepare('SELECT unidade FROM d_filiais ORDER BY rowid').all().map(r => r.unidade);
    const operacoes = DB.prepare('SELECT DISTINCT operacao FROM cadastro_operacoes ORDER BY operacao').all().map(r => r.operacao);
    const tiposDimens = DB.prepare('SELECT DISTINCT tipo_dimens FROM tb_premissas_dimens ORDER BY tipo_dimens').all().map(r => r.tipo_dimens);
    // Responsável PCP, Gerente e Centro de Custo são atributos do centro de
    // custo (d_centro_custo), não da operação — a operação só aponta para ele.
    const responsaveis = DB.prepare('SELECT DISTINCT responsavel_pcp FROM d_centro_custo WHERE responsavel_pcp IS NOT NULL ORDER BY responsavel_pcp').all().map(r => r.responsavel_pcp);
    const gerentes = DB.prepare('SELECT DISTINCT gerente FROM d_centro_custo WHERE gerente IS NOT NULL ORDER BY gerente').all().map(r => r.gerente);
    const centrosCusto = DB.prepare('SELECT DISTINCT desc_centro_de_custo FROM d_centro_custo WHERE desc_centro_de_custo IS NOT NULL ORDER BY desc_centro_de_custo').all().map(r => r.desc_centro_de_custo);
    // Intervalo de anos para os filtros "Ano" (Painel Gerencial, Analítico,
    // Calendário): do ano mínimo cadastrado em Cadastro Dimensionamento até
    // um ano além do máximo cadastrado (o "próximo ano" a orçar). Dinâmico —
    // não depende da data do sistema, só do que já foi cadastrado.
    const anosDimens = DB.prepare('SELECT referencia FROM tb_premissas_dimens WHERE referencia IS NOT NULL').all()
      .map(r => Number(r.referencia.slice(0, 4))).filter(a => !Number.isNaN(a));
    const anoAtual = new Date().getFullYear();
    const anoMinDimens = anosDimens.length ? Math.min(...anosDimens) : anoAtual;
    const anoMaxDimens = anosDimens.length ? Math.max(...anosDimens) : anoAtual;
    // Filiais de cada operação (uma linha de Cadastro Operações por
    // operação+filial): os cadastros de premissas usam isso para mostrar só
    // as filiais em que a operação existe, em vez de todas as da empresa.
    const filiaisPorOperacao = {};
    for (const r of DB.prepare('SELECT operacao, filial FROM cadastro_operacoes WHERE operacao IS NOT NULL AND filial IS NOT NULL').all()) {
      if (!filiaisPorOperacao[r.operacao]) filiaisPorOperacao[r.operacao] = [];
      if (!filiaisPorOperacao[r.operacao].includes(r.filial)) filiaisPorOperacao[r.operacao].push(r.filial);
    }
    return {
      filiais, operacoes, tiposDimens, responsaveis, gerentes, centrosCusto,
      anoMinDimens, anoMaxDimens, filiaisPorOperacao,
      wideTables: WIDE_TABLES,
      flatTables: Object.fromEntries(Object.entries(FLAT_TABLES).map(([k, v]) => [k, { ...v, columns: columnsOf(k) }])),
    };
  },

  getWide(table) {
    const cfg = WIDE_TABLES[table];
    if (!cfg) throw new Error('tabela desconhecida: ' + table);
    const idCols = wideIdCols(cfg);
    const rows = DB.prepare(`SELECT * FROM ${table}`).all();
    const filiais = DB.prepare('SELECT unidade FROM d_filiais ORDER BY rowid').all().map(r => r.unidade);

    const grouped = new Map();
    for (const r of rows) {
      const key = idCols.map(c => r[c]).join('|');
      if (!grouped.has(key)) {
        const base = {};
        idCols.forEach(c => { base[c] = r[c]; });
        grouped.set(key, base);
      }
      grouped.get(key)[r.unidade] = r.valor;
    }
    const out = [...grouped.values()].sort((a, b) => {
      for (const c of idCols) {
        if (a[c] < b[c]) return -1;
        if (a[c] > b[c]) return 1;
      }
      return 0;
    });
    return { config: cfg, idCols, filiais, rows: out };
  },

  // Toda gravação daqui pra baixo registra a diferença em tb_alteracoes
  // (ver versionamento.js): valor antes, valor depois, quem mexeu, quem pediu
  // e por quê. É o único lugar do app que escreve no banco, por isso o log
  // não tem como ficar furado.
  //
  // Dado e log vão na MESMA transação de propósito: se o registro falhar, a
  // gravação também volta atrás. O contrário — dado gravado e log perdido —
  // deixaria o histórico mentindo, que é justamente o problema que este
  // mecanismo existe para resolver.

  putWideCells(table, cells) {
    const cfg = WIDE_TABLES[table];
    if (!cfg) throw new Error('tabela desconhecida: ' + table);
    const sel = DB.prepare(cfg.hasTipoDimens
      ? `SELECT valor FROM ${table} WHERE referencia=? AND tipo_dimens=? AND nom_operacao=? AND unidade=?`
      : `SELECT valor FROM ${table} WHERE referencia=? AND nom_operacao=? AND unidade=?`);
    const stmt = cfg.hasTipoDimens
      ? DB.prepare(`INSERT INTO ${table} (referencia, tipo_dimens, nom_operacao, unidade, valor) VALUES (?,?,?,?,?)
                    ON CONFLICT(referencia, tipo_dimens, nom_operacao, unidade) DO UPDATE SET valor = excluded.valor`)
      : DB.prepare(`INSERT INTO ${table} (referencia, nom_operacao, unidade, valor) VALUES (?,?,?,?)
                    ON CONFLICT(referencia, nom_operacao, unidade) DO UPDATE SET valor = excluded.valor`);
    const tx = DB.transaction((items) => {
      for (const c of items) {
        const atual = cfg.hasTipoDimens
          ? sel.get(c.referencia, c.tipo_dimens, c.nom_operacao, c.unidade)
          : sel.get(c.referencia, c.nom_operacao, c.unidade);
        const antes = atual ? atual.valor : null;
        if (cfg.hasTipoDimens) stmt.run(c.referencia, c.tipo_dimens, c.nom_operacao, c.unidade, c.valor);
        else stmt.run(c.referencia, c.nom_operacao, c.unidade, c.valor);
        Versionamento.registrar({ tabela: table, chaveObj: c, campo: 'valor', antes, depois: c.valor ?? null });
      }
    });
    tx(cells);
    notifyChanged();
    return { ok: true, updated: cells.length };
  },

  // Não registra nada no log: só cria as linhas vazias (valor NULL) de um mês
  // para todas as filiais. Os valores em si chegam pelo putWideCells seguinte,
  // e é ele quem registra.
  postWideRow(table, { referencia, tipo_dimens, nom_operacao }) {
    const cfg = WIDE_TABLES[table];
    if (!cfg) throw new Error('tabela desconhecida: ' + table);
    if (!referencia || !nom_operacao || (cfg.hasTipoDimens && !tipo_dimens)) {
      throw new Error('referencia, nom_operacao (e tipo_dimens quando aplicável) são obrigatórios');
    }
    const filiais = DB.prepare('SELECT unidade FROM d_filiais ORDER BY rowid').all().map(r => r.unidade);
    const stmt = cfg.hasTipoDimens
      ? DB.prepare(`INSERT OR IGNORE INTO ${table} (referencia, tipo_dimens, nom_operacao, unidade, valor) VALUES (?,?,?,?,NULL)`)
      : DB.prepare(`INSERT OR IGNORE INTO ${table} (referencia, nom_operacao, unidade, valor) VALUES (?,?,?,NULL)`);
    const tx = DB.transaction(() => {
      for (const u of filiais) {
        if (cfg.hasTipoDimens) stmt.run(referencia, tipo_dimens, nom_operacao, u);
        else stmt.run(referencia, nom_operacao, u);
      }
    });
    tx();
    notifyChanged();
    return { ok: true };
  },

  deleteWideRow(table, { referencia, tipo_dimens, nom_operacao }) {
    const cfg = WIDE_TABLES[table];
    if (!cfg) throw new Error('tabela desconhecida: ' + table);
    const where = cfg.hasTipoDimens
      ? 'referencia=? AND tipo_dimens=? AND nom_operacao=?'
      : 'referencia=? AND nom_operacao=?';
    const params = cfg.hasTipoDimens ? [referencia, tipo_dimens, nom_operacao] : [referencia, nom_operacao];
    const tx = DB.transaction(() => {
      // guarda o que vai sumir, para a restauração saber recriar
      const antigos = DB.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...params);
      DB.prepare(`DELETE FROM ${table} WHERE ${where}`).run(...params);
      for (const row of antigos) {
        if (row.valor == null) continue;
        Versionamento.registrar({ acao: 'excluiu', tabela: table, chaveObj: row, campo: 'valor', antes: row.valor, depois: null });
      }
    });
    tx();
    notifyChanged();
    return { ok: true };
  },

  // Planilhas de cadastro (planilha.js): linhas cruas, na MESMA ordem em que o
  // motor de cálculo as lê (calc.js faz SELECT * sem ORDER BY = ordem de
  // rowid). Importa porque há meses com a mesma operação+filial gravada sob
  // dois TIPO_DIMENS diferentes; o motor ignora o tipo e fica com a última
  // linha lida, e a planilha precisa mostrar (e gravar) exatamente essa.
  getRaw(table) {
    const permitidas = new Set([...Object.keys(WIDE_TABLES), 'tb_premissas_dimens', 'tb_ajuste_premissas', 'tb_unitarios']);
    if (!permitidas.has(table)) throw new Error('tabela desconhecida: ' + table);
    return DB.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  },

  // Meses projetados pelo motor (Volume, TMA, Pausa, HC...) — mostrados como
  // somente leitura na planilha de Dimensionamento. `ano` = até onde projetar.
  getProjecao(ano) {
    return buildForecast(Number(ano)).filter(r => r.tipo_linha === 'PROJETADO');
  },

  // A mesma projeção como se não houvesse Ajuste de Premissas: é a base da
  // linha "resultante" nas guias Ajuste Volume/TMA (base × (1 + % digitado)).
  // Os ajustes são zerados só dentro de um SAVEPOINT desfeito logo em
  // seguida — o banco não muda e o motor de cálculo é o mesmo.
  getProjecaoSemAjuste(ano) {
    DB.exec('SAVEPOINT ps_sem_ajuste');
    try {
      DB.exec('DELETE FROM tb_ajuste_premissas');
      return buildForecast(Number(ano)).filter(r => r.tipo_linha === 'PROJETADO');
    } finally {
      DB.exec('ROLLBACK TO ps_sem_ajuste');
      DB.exec('RELEASE ps_sem_ajuste');
    }
  },

  getFlat(table) {
    if (!FLAT_TABLES[table]) throw new Error('tabela desconhecida: ' + table);
    // A tela de Operações mostra os dados do centro de custo junto, mesmo eles
    // morando em d_centro_custo. São colunas só de leitura (ver `readOnly` em
    // flatTablesConfig.js): a gravação continua usando apenas as colunas reais
    // da tabela, devolvidas por columnsOf().
    if (table === 'cadastro_operacoes') {
      return DB.prepare(`
        SELECT o.operacao, o.filial, o.cod_centro_de_custo, o.tipo_escala,
               c.desc_centro_de_custo, c.cliente, c.cod_empresa, c.cod_filial,
               c.un_dre, c.diretoria, c.gerente, c.responsavel_pcp, c.responsavel_fpa
        FROM cadastro_operacoes o
        LEFT JOIN d_centro_custo c ON c.cod_centro_de_custo = o.cod_centro_de_custo
        ORDER BY o.operacao, o.filial`).all();
    }
    return DB.prepare(`SELECT * FROM ${table}`).all();
  },

  postFlat(table, rec) {
    const cfg = FLAT_TABLES[table];
    if (!cfg) throw new Error('tabela desconhecida: ' + table);
    const cols = columnsOf(table);
    const tx = DB.transaction(() => {
      DB.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
        .run(...cols.map(c => rec[c] ?? null));
      let registrou = false;
      for (const c of cols) {
        if (cfg.pk.includes(c) || rec[c] == null) continue;
        Versionamento.registrar({ acao: 'criou', tabela: table, chaveObj: rec, campo: c, antes: null, depois: rec[c] });
        registrou = true;
      }
      // Uma linha criada só com a chave preenchida ainda precisa deixar rastro,
      // senão a restauração não sabe que ela nasceu depois do corte.
      if (!registrou) {
        const primeiro = cols.find(c => !cfg.pk.includes(c)) || cfg.pk[0];
        Versionamento.registrar({ acao: 'criou', tabela: table, chaveObj: rec, campo: primeiro, antes: null, depois: null });
      }
    });
    tx();
    notifyChanged();
    return { ok: true };
  },

  putFlat(table, rec) {
    const cfg = FLAT_TABLES[table];
    if (!cfg) throw new Error('tabela desconhecida: ' + table);
    const cols = columnsOf(table);
    const setCols = cols.filter(c => !cfg.pk.includes(c));
    const setClause = setCols.map(c => `${c} = ?`).join(', ');
    const whereClause = cfg.pk.map(c => `${c} = ?`).join(' AND ');
    const tx = DB.transaction(() => {
      const antigo = DB.prepare(`SELECT * FROM ${table} WHERE ${whereClause}`).get(...cfg.pk.map(c => rec[c])) || {};
      DB.prepare(`UPDATE ${table} SET ${setClause} WHERE ${whereClause}`)
        .run(...setCols.map(c => rec[c] ?? null), ...cfg.pk.map(c => rec[c]));
      for (const c of setCols) {
        Versionamento.registrar({ tabela: table, chaveObj: rec, campo: c, antes: antigo[c] ?? null, depois: rec[c] ?? null });
      }
    });
    tx();
    notifyChanged();
    return { ok: true };
  },

  // Cadastro Operações manda (LEFT a partir dele): registro de premissa numa
  // operação x filial que não existe em cadastro_operacoes é excluído. Vale
  // para as tabelas mensais por filial (WIDE_TABLES) e para tb_unitarios.
  // Cada valor excluído entra no Histórico de Alterações como "excluiu", então
  // a restauração de versão consegue recriá-lo. Devolve { total, porTabela }.
  limparForaDoCadastro() {
    const existe = new Set(DB.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
    if (!existe.has('cadastro_operacoes')) return { total: 0, porTabela: {} };
    const alvos = [
      ...Object.keys(WIDE_TABLES).map(t => ({ t, o: 'nom_operacao', f: 'unidade' })),
      { t: 'tb_unitarios', o: 'operacao', f: 'filial' },
    ].filter(a => existe.has(a.t));
    const porTabela = {};
    let total = 0;
    const tx = DB.transaction(() => {
      for (const { t, o, f } of alvos) {
        const fora = `NOT EXISTS (SELECT 1 FROM cadastro_operacoes c WHERE c.operacao = ${t}.${o} AND c.filial = ${t}.${f})`;
        const linhas = DB.prepare(`SELECT * FROM ${t} WHERE ${fora}`).all();
        if (!linhas.length) continue;
        DB.prepare(`DELETE FROM ${t} WHERE ${fora}`).run();
        for (const row of linhas) {
          if (t === 'tb_unitarios') {
            for (const c of ['unitario_g3', 'abandono', 'shortcalls', 'tipo_faturamento']) {
              if (row[c] != null) Versionamento.registrar({ acao: 'excluiu', tabela: t, chaveObj: row, campo: c, antes: row[c], depois: null });
            }
          } else if (row.valor != null) {
            Versionamento.registrar({ acao: 'excluiu', tabela: t, chaveObj: row, campo: 'valor', antes: row.valor, depois: null });
          }
        }
        porTabela[t] = linhas.length;
        total += linhas.length;
      }
    });
    tx();
    if (total) notifyChanged();
    return { total, porTabela };
  },

  deleteFlat(table, rec) {
    const cfg = FLAT_TABLES[table];
    if (!cfg) throw new Error('tabela desconhecida: ' + table);
    const cols = columnsOf(table);
    const whereClause = cfg.pk.map(c => `${c} = ?`).join(' AND ');
    const tx = DB.transaction(() => {
      const antigo = DB.prepare(`SELECT * FROM ${table} WHERE ${whereClause}`).get(...cfg.pk.map(c => rec[c])) || {};
      DB.prepare(`DELETE FROM ${table} WHERE ${whereClause}`).run(...cfg.pk.map(c => rec[c]));
      let registrou = false;
      for (const c of cols) {
        if (cfg.pk.includes(c) || antigo[c] == null) continue;
        Versionamento.registrar({ acao: 'excluiu', tabela: table, chaveObj: rec, campo: c, antes: antigo[c], depois: null });
        registrou = true;
      }
      if (!registrou) {
        const primeiro = cols.find(c => !cfg.pk.includes(c)) || cfg.pk[0];
        Versionamento.registrar({ acao: 'excluiu', tabela: table, chaveObj: rec, campo: primeiro, antes: null, depois: null });
      }
    });
    tx();
    notifyChanged();
    // Operação x filial saiu do Cadastro Operações: as premissas dela saem junto.
    const limpeza = table === 'cadastro_operacoes' ? Store.limparForaDoCadastro() : null;
    return { ok: true, limpeza };
  },

  // Parâmetros globais de configuração (chave/valor) — ex.: peso do feriado
  // nacional usado no cálculo de Faturamento 6x1 do Calendário.
  getParametro(chave, def = null) {
    const row = DB.prepare('SELECT valor FROM tb_parametros WHERE chave = ?').get(chave);
    return row ? row.valor : def;
  },

  setParametro(chave, valor) {
    const atual = DB.prepare('SELECT valor FROM tb_parametros WHERE chave = ?').get(chave);
    if (atual) DB.prepare('UPDATE tb_parametros SET valor = ? WHERE chave = ?').run(valor, chave);
    else DB.prepare('INSERT INTO tb_parametros (chave, valor) VALUES (?, ?)').run(chave, valor);
    Versionamento.registrar({
      acao: atual ? 'alterou' : 'criou', tabela: 'tb_parametros', chaveObj: { chave },
      campo: 'valor', antes: atual ? atual.valor : null, depois: valor,
    });
    notifyChanged();
    return { ok: true };
  },

  // Anotações livres do usuário (botão flutuante) — hoje uma única nota
  // global ("geral"), editável a qualquer momento.
  getAnotacao(chave = 'geral') {
    const row = DB.prepare('SELECT texto, atualizado_em FROM tb_anotacoes WHERE chave = ?').get(chave);
    return row || { texto: '', atualizado_em: null };
  },

  setAnotacao(chave, texto) {
    const agora = new Date().toISOString();
    const existe = DB.prepare('SELECT chave FROM tb_anotacoes WHERE chave = ?').get(chave);
    if (existe) DB.prepare('UPDATE tb_anotacoes SET texto = ?, atualizado_em = ? WHERE chave = ?').run(texto, agora, chave);
    else DB.prepare('INSERT INTO tb_anotacoes (chave, texto, atualizado_em) VALUES (?, ?, ?)').run(chave, texto, agora);
    notifyChanged();
    return { ok: true, atualizado_em: agora };
  },

  // Analítico: mesmo padrão de filtros opcionais/seleção múltipla do Painel
  // Gerencial (ver getDashboard, abaixo) — Ano e Mês em lista vazia = "Todos".
  getResultado({ ano, mes, responsavel, gerente, operacao, centroCusto, apenasComCusto }) {
    const operacaoList = Array.isArray(operacao) ? operacao.filter(Boolean) : (operacao ? [operacao] : []);
    const centroCustoList = Array.isArray(centroCusto) ? centroCusto.filter(Boolean) : (centroCusto ? [centroCusto] : []);
    const anoList = (Array.isArray(ano) ? ano : (ano ? [ano] : [])).map(Number).filter(a => !Number.isNaN(a));
    const mesNomeParaNumero = (nome) => { const i = MES_NOMES.indexOf(nome); return i >= 0 ? String(i + 1).padStart(2, '0') : null; };
    const mesList = (Array.isArray(mes) ? mes : (mes ? [mes] : [])).map(mesNomeParaNumero).filter(Boolean);

    // Sem nenhum Ano selecionado, projeta até o "próximo ano" dinâmico
    // (mesmo critério de getDashboard); com um ou mais anos selecionados,
    // projeta até o maior deles.
    let anoProjetar;
    if (anoList.length) {
      anoProjetar = Math.max(...anoList);
    } else {
      const anosDimens = DB.prepare('SELECT referencia FROM tb_premissas_dimens WHERE referencia IS NOT NULL').all()
        .map(r => Number(r.referencia.slice(0, 4))).filter(a => !Number.isNaN(a));
      anoProjetar = anosDimens.length ? Math.max(...anosDimens) + 1 : new Date().getFullYear();
    }

    let rows = buildFinal(anoProjetar, { responsavelPcp: responsavel || null, apenasComCusto: apenasComCusto !== false });
    rows = rows.filter(r => r.referencia && (!anoList.length || anoList.includes(Number(r.referencia.slice(0, 4)))));
    rows = rows.filter(r => r.referencia && (!mesList.length || mesList.includes(r.referencia.slice(5, 7))));
    if (gerente) rows = rows.filter(r => r.gerente === gerente);
    if (operacaoList.length) rows = rows.filter(r => operacaoList.includes(r.operacao));
    if (centroCustoList.length) rows = rows.filter(r => centroCustoList.includes(r.desc_centro_custo));
    return { ano: anoList, count: rows.length, rows };
  },

  // Painel Gerencial: KPIs + tabela agrupável com drill-down por um campo
  // escolhido pelo usuário (Agrupar por / Drill) + série mensal para os
  // gráficos (Headcount, Volume/Chamadas, TMA e Receita Bruta x mês).
  // Ano e Mês são opcionais/seleção múltipla (lista vazia = "Todos" = sem
  // filtro naquela dimensão) — mesmo padrão de Operação/Centro de Custo.
  getDashboard({ ano, mes, groupBy, drillBy, responsavel, gerente, operacao, centroCusto }) {
    const allowed = new Set(['diretoria', 'site', 'cliente', 'referencia', 'operacao', 'desc_centro_custo']);
    const g = allowed.has(groupBy) ? groupBy : 'diretoria';
    const d = allowed.has(drillBy) ? drillBy : 'none';
    // Operação e Centro de Custo são seleção múltipla (lista vazia = "Todas");
    // aceita tanto array quanto um valor único, pra manter compatibilidade.
    const operacaoList = Array.isArray(operacao) ? operacao.filter(Boolean) : (operacao ? [operacao] : []);
    const centroCustoList = Array.isArray(centroCusto) ? centroCusto.filter(Boolean) : (centroCusto ? [centroCusto] : []);
    const anoList = (Array.isArray(ano) ? ano : (ano ? [ano] : [])).map(Number).filter(a => !Number.isNaN(a));
    // Mês chega como nome ("Março") do multi-combo — converte pro número de
    // 2 dígitos (bate com referencia.slice(5,7)).
    const mesNomeParaNumero = (nome) => { const i = MES_NOMES.indexOf(nome); return i >= 0 ? String(i + 1).padStart(2, '0') : null; };
    const mesList = (Array.isArray(mes) ? mes : (mes ? [mes] : [])).map(mesNomeParaNumero).filter(Boolean);

    // buildFinal projeta até um "ano" só — sem nenhum Ano selecionado (filtro
    // opcional), usa o mesmo "próximo ano" dinâmico do resto do sistema
    // (meta.anoMaxDimens + 1); com um ou mais anos selecionados, projeta até
    // o maior deles (os demais, se já existirem como real/projetado, entram
    // normalmente no filtro abaixo).
    let anoProjetar;
    if (anoList.length) {
      anoProjetar = Math.max(...anoList);
    } else {
      const anosDimens = DB.prepare('SELECT referencia FROM tb_premissas_dimens WHERE referencia IS NOT NULL').all()
        .map(r => Number(r.referencia.slice(0, 4))).filter(a => !Number.isNaN(a));
      anoProjetar = anosDimens.length ? Math.max(...anosDimens) + 1 : new Date().getFullYear();
    }

    // Base sem os 4 filtros "relativos" (responsável/gerente/operação/centro
    // de custo) — usada para calcular, para cada combo, quais valores dos
    // OUTROS filtros ainda fazem sentido (slicers cruzados: escolher um nível
    // restringe os demais). Ano/Mês entram aqui (antes do cálculo dos
    // cruzados) porque também são filtros da tela, não só o limite de
    // projeção do forecast.
    const allRows = buildFinal(anoProjetar, { apenasComCusto: true })
      .filter(r => r.referencia && (!anoList.length || anoList.includes(Number(r.referencia.slice(0, 4)))))
      .filter(r => r.referencia && (!mesList.length || mesList.includes(r.referencia.slice(5, 7))));
    const uniqSorted = (list, field) => [...new Set(list.map(r => r[field]).filter(Boolean))].sort();
    const semResp = (r) => (!gerente || r.gerente === gerente) && (!operacaoList.length || operacaoList.includes(r.operacao)) && (!centroCustoList.length || centroCustoList.includes(r.desc_centro_custo));
    const semGerente = (r) => (!responsavel || r.responsavel_pcp === responsavel) && (!operacaoList.length || operacaoList.includes(r.operacao)) && (!centroCustoList.length || centroCustoList.includes(r.desc_centro_custo));
    const semOperacao = (r) => (!responsavel || r.responsavel_pcp === responsavel) && (!gerente || r.gerente === gerente) && (!centroCustoList.length || centroCustoList.includes(r.desc_centro_custo));
    const semCentroCusto = (r) => (!responsavel || r.responsavel_pcp === responsavel) && (!gerente || r.gerente === gerente) && (!operacaoList.length || operacaoList.includes(r.operacao));
    const filterOptions = {
      responsaveis: uniqSorted(allRows.filter(semResp), 'responsavel_pcp'),
      gerentes: uniqSorted(allRows.filter(semGerente), 'gerente'),
      operacoes: uniqSorted(allRows.filter(semOperacao), 'operacao'),
      centrosCusto: uniqSorted(allRows.filter(semCentroCusto), 'desc_centro_custo'),
    };

    let rows = allRows;
    if (responsavel) rows = rows.filter(r => r.responsavel_pcp === responsavel);
    if (gerente) rows = rows.filter(r => r.gerente === gerente);
    if (operacaoList.length) rows = rows.filter(r => operacaoList.includes(r.operacao));
    if (centroCustoList.length) rows = rows.filter(r => centroCustoList.includes(r.desc_centro_custo));

    // médias ponderadas por HC Dimensionado (uma linha com HC pequeno pesa menos
    // no indicador do que uma operação grande)
    function weighted(list, field) {
      let num = 0, den = 0;
      for (const r of list) {
        const w = r.hc_dim || 0;
        num += (r[field] || 0) * w;
        den += w;
      }
      return den > 0 ? num / den : 0;
    }

    function summarize(list) {
      const s = { qtd_linhas: list.length, hc_dim: 0, fte_financeiro: 0, receita_bruta: 0, numerador_faturamento: 0 };
      for (const r of list) {
        s.hc_dim += r.hc_dim || 0;
        s.fte_financeiro += r.fte_financeiro || 0;
        s.receita_bruta += r.receita_bruta || 0;
        s.numerador_faturamento += r._numerador_faturamento || 0;
      }
      s.absenteismo = weighted(list, 'absenteismo');
      s.turnover = weighted(list, 'turnover');
      s.ferias = weighted(list, 'ferias');
      s.folga_extra = weighted(list, 'folga_extra');
      s.rob_financeiro = s.fte_financeiro > 0 ? s.receita_bruta / s.fte_financeiro : 0;
      // Unitário cadastrado, sumarizado: quando a linha resumida junta várias
      // filiais/meses/tipos de faturamento, reconstrói um unitário médio
      // dividindo a Receita Bruta do grupo pela regra do tipo de faturamento
      // (HC Revisado/Ocupação p/ Tempo Logado e Posição; Volume Revisado
      // ajustado por TMA ou por Abandono/Shortcalls p/ Minutagem e Evento).
      s.unitario_medio = s.numerador_faturamento > 0 ? s.receita_bruta / s.numerador_faturamento : 0;
      return s;
    }

    const byGroup = new Map();
    for (const r of rows) {
      const key = r[g] ?? '(sem valor)';
      if (!byGroup.has(key)) byGroup.set(key, []);
      byGroup.get(key).push(r);
    }
    const grupos = [...byGroup.entries()].map(([chave, list]) => {
      let drill = [];
      if (d !== 'none') {
        const byDrill = new Map();
        for (const r of list) {
          const dk = r[d] ?? '(sem valor)';
          if (!byDrill.has(dk)) byDrill.set(dk, []);
          byDrill.get(dk).push(r);
        }
        drill = [...byDrill.entries()]
          .map(([chave, l]) => ({ chave, ...summarize(l) }))
          .sort((a, b) => (a.chave < b.chave ? -1 : a.chave > b.chave ? 1 : 0));
      }
      return { chave, ...summarize(list), drill };
    }).sort(g === 'referencia'
      ? (a, b) => (a.chave < b.chave ? -1 : a.chave > b.chave ? 1 : 0)
      : (a, b) => b.fte_financeiro - a.fte_financeiro);

    // Série mensal para os gráficos — independente do Agrupar por/Drill,
    // sempre respeita os filtros (já aplicados em `rows`, incluindo Ano/Mês).
    const byMes = new Map();
    for (const r of rows) {
      const mk = r.referencia;
      if (!mk) continue;
      if (!byMes.has(mk)) byMes.set(mk, []);
      byMes.get(mk).push(r);
    }
    const porMes = [...byMes.entries()].map(([mes, list]) => {
      let volume = 0, volumeXTma = 0, hc = 0, hcAtivo = 0, receita = 0, fte = 0;
      // Receita do mês aberta por filial (site), para o gráfico de distribuição.
      const receitaFilial = {};
      for (const r of list) {
        const vol = r._volume_revisado || 0;
        volume += vol;
        volumeXTma += vol * (r._tma || 0);
        hc += r.hc_dim || 0;
        // Agentes ativos necessários para a demanda: HC Revisado, antes do
        // Overstaff (TFL) e das Contratações/Treinamento.
        hcAtivo += r._hc_revisado || 0;
        receita += r.receita_bruta || 0;
        fte += r.fte_financeiro || 0;
        const fil = r.site ?? '(sem filial)';
        receitaFilial[fil] = (receitaFilial[fil] || 0) + (r.receita_bruta || 0);
      }
      return {
        mes, hc, hcAtivo, volume, receita, receitaFilial, fte, tma: volume > 0 ? volumeXTma / volume : 0,
        // Mês real quando todas as linhas do mês vêm do realizado (não projetadas).
        real: list.every(r => r._tipo_linha === 'REAL'),
        rob: fte > 0 ? receita / fte : 0,
        absenteismo: weighted(list, 'absenteismo'),
        turnover: weighted(list, 'turnover'),
        ferias: weighted(list, 'ferias'),
        folga_extra: weighted(list, 'folga_extra'),
      };
    }).sort((a, b) => (a.mes < b.mes ? -1 : a.mes > b.mes ? 1 : 0));

    const totals = summarize(rows);
    return { ano, groupBy: g, drillBy: d, totals, grupos, porMes, filterOptions };
  },

  // ---------------------------------------------------------------
  // Versionamento (ver versionamento.js). O Store continua sendo a unica
  // porta de entrada da UI: as telas nao falam com o Versionamento direto.
  // ---------------------------------------------------------------
  getContexto() { return Versionamento.getContexto(); },

  setContexto(ctx) {
    const atual = Versionamento.setContexto(ctx);
    notifyChanged();
    return atual;
  },

  getVersoes() {
    const pendentes = DB.prepare('SELECT COUNT(*) AS n FROM tb_alteracoes WHERE versao_id IS NULL').get().n;
    return {
      versoes: Versionamento.listarVersoes(),
      contexto: Versionamento.getContexto(),
      engine: Versionamento.ENGINE_VERSAO,
      anoPadrao: Versionamento.anoProjecaoPadrao(),
      pendentes,
    };
  },

  postVersao(body) {
    const v = Versionamento.criarVersao(body || {});
    notifyChanged();
    return v;
  },

  deleteVersao(body) {
    const r = Versionamento.excluirVersao(body.id);
    notifyChanged();
    return r;
  },

  restaurarVersao(body) {
    const r = Versionamento.restaurarVersao(body.id);
    notifyChanged();
    return r;
  },

  getHistorico(q) {
    return {
      linhas: Versionamento.historico(q || {}),
      solicitantes: Versionamento.solicitantesConhecidos(),
      versoes: Versionamento.listarVersoes(),
    };
  },

  getComparativo(q) { return Versionamento.comparar(q || {}); },

  getConfig(chave) { return { texto: Versionamento.getConfig(chave) }; },

  setConfig(chave, texto) {
    Versionamento.setConfig(chave, texto);
    notifyChanged();
    return { ok: true };
  },
};
