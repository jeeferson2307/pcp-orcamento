// Camada de dados local — equivalente a src/routes.js, mas como funções JS
// chamadas diretamente pela UI (sem HTTP, sem servidor).
// Toda operação que grava dados chama notifyChanged(), que o file-store.js
// usa para regravar o arquivo .sqlite em disco (debounced).

// Tipos de faturamento atuais (configuráveis em Parâmetros calculados) — usado
// pelos selects de Tipo Faturamento das telas de cadastro.
function tiposFaturamentoAtuais() {
  try { return Store.getTiposFaturamento(); } catch (_) { return ['TEMPO LOGADO', 'POSIÇÃO', 'MINUTAGEM', 'EVENTO']; }
}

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
      // Primeiro início e último fim das vigências (null sem nenhuma).
      vigencia: limitesVigencia(),
      wideTables: WIDE_TABLES,
      flatTables: Object.fromEntries(Object.entries(FLAT_TABLES).map(([k, v]) => [k, { ...v, columns: columnsOf(k) }])),
      tiposFaturamento: Store.getTiposFaturamento(),
      // Parâmetros criados pelo usuário: colunas extras do Analítico.
      parametrosPersonalizados: Formulas.montar().personalizados,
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
  // Base das linhas "resultantes" das guias Distribuição de Volume / HC: o
  // total da operação em cada mês (real e projetado, já com Ajuste de
  // Premissas), uma entrada por tipo — o motor arredonda tipo a tipo.
  // hc segue o HC Revisado: HC Contratado quando houver, senão o dimensionado.
  getBaseDistribuicao(ano) {
    return buildForecast(Number(ano)).map(r => ({
      nom_operacao: r.nom_operacao, referencia: r.referencia, tipo_linha: r.tipo_linha,
      volume: r.volume ?? null,
      hc: r.hc_contratado > 0 ? r.hc_contratado : (r.hc_dimensionado ?? null),
    }));
  },

  // Ciclo de projeção escolhido na tela de Dimensionamento: primeiro e último
  // mês das planilhas de cadastro. null = automático (do primeiro mês
  // cadastrado até dezembro do ano a orçar).
  getCicloProjecao() {
    try {
      const c = JSON.parse(Versionamento.getConfig('ciclo_projecao') || 'null');
      return c && c.inicio && c.fim ? { inicio: c.inicio, fim: c.fim } : null;
    } catch (_) { return null; }
  },

  setCicloProjecao(ciclo) {
    if (!ciclo || (!ciclo.inicio && !ciclo.fim)) {
      Versionamento.setConfig('ciclo_projecao', '');
      notifyChanged();
      return { ciclo: null };
    }
    const mes = (s) => {
      const m = String(s || '').match(/^(\d{4})-(\d{2})/);
      if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
      return `${m[1]}-${m[2]}-01`;
    };
    const inicio = mes(ciclo.inicio), fim = mes(ciclo.fim);
    if (!inicio || !fim) throw new Error('Informe o mês de início e o mês de fim do ciclo.');
    if (inicio > fim) throw new Error('O início do ciclo precisa ser antes do fim.');
    const meses = (Number(fim.slice(0, 4)) - Number(inicio.slice(0, 4))) * 12 + Number(fim.slice(5, 7)) - Number(inicio.slice(5, 7)) + 1;
    if (meses > 60) throw new Error('O ciclo pode ter no máximo 60 meses.');
    Versionamento.setConfig('ciclo_projecao', JSON.stringify({ inicio, fim }));
    notifyChanged();
    return { ciclo: { inicio, fim } };
  },

  // Contratações Adicionais por turma de treinamento (Cadastros › Adicionais).
  // O rateio mensal é do motor (Turmas.distribuir, em calendario.js).
  getTurmasAdicionais() {
    return DB.prepare('SELECT * FROM tb_turmas_adicionais ORDER BY nom_operacao, unidade, data_inicio, rowid').all();
  },

  salvarTurmaAdicional(t) {
    const op = String((t && t.nom_operacao) || '').trim();
    const unidade = String((t && t.unidade) || '').trim();
    if (!op || !unidade) throw new Error('Escolha a operação e a filial.');
    if (!DB.prepare('SELECT 1 AS x FROM cadastro_operacoes WHERE operacao = ? AND filial = ?').get(op, unidade)) {
      throw new Error(`${op} · ${unidade} não está no Cadastro Operações.`);
    }
    if (Turmas.parseData(t.data_inicio) == null) throw new Error('Informe uma data de início válida.');
    const dias = Number(t.dias);
    if (!Number.isInteger(dias) || dias < 1 || dias > Turmas.MAX_DIAS) {
      throw new Error(`Dias de treinamento: um número inteiro de 1 a ${Turmas.MAX_DIAS}.`);
    }
    const escala = Number(t.escala);
    if (escala !== 5 && escala !== 6) throw new Error('Dias úteis por semana: 5 ou 6.');
    const agentes = Number(t.agentes);
    if (!Number.isFinite(agentes) || agentes <= 0 || agentes > 100000) throw new Error('Informe a quantidade de agentes (maior que zero).');
    const reg = {
      id: t.id ? String(t.id) : null, nom_operacao: op, unidade,
      data_inicio: String(t.data_inicio).slice(0, 10), dias,
      contagem: t.contagem === 'uteis' ? 'uteis' : 'corridos', escala, agentes,
      observacao: String(t.observacao || '').trim().slice(0, 200) || null,
    };
    const existe = reg.id && DB.prepare('SELECT id FROM tb_turmas_adicionais WHERE id = ?').get(reg.id);
    if (existe) {
      Store.putFlat('tb_turmas_adicionais', reg);
    } else {
      reg.id = reg.id || `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      Store.postFlat('tb_turmas_adicionais', reg);
    }
    return { ok: true, id: reg.id };
  },

  excluirTurmaAdicional(id) {
    const atual = DB.prepare('SELECT * FROM tb_turmas_adicionais WHERE id = ?').get(String(id));
    if (!atual) throw new Error('Turma não encontrada.');
    return Store.deleteFlat('tb_turmas_adicionais', atual);
  },

  // Vigência por operação (Cadastros › Dimensionamento › Vigência).
  // `propria`: false quando a operação ainda usa a vigência padrão.
  getVigencias() {
    const vig = lerVigencias();
    const ops = new Set([
      ...DB.prepare('SELECT DISTINCT operacao AS op FROM cadastro_operacoes WHERE operacao IS NOT NULL').all().map(r => r.op),
      ...DB.prepare('SELECT DISTINCT nom_operacao AS op FROM tb_premissas_dimens WHERE nom_operacao IS NOT NULL').all().map(r => r.op),
    ]);
    const lista = [...ops].sort((a, b) => a.localeCompare(b, 'pt-BR')).map(op => {
      const v = vig.de(op);
      return { nom_operacao: op, inicio: v ? v.inicio : null, fim: v ? v.fim : null, propria: vig.porOp.has(op) };
    });
    return { lista, padrao: vig.padrao };
  },

  salvarVigencia(v) {
    const op = String((v && v.nom_operacao) || '').trim();
    if (!op) throw new Error('Informe a operação.');
    const mes = (s) => {
      const m = String(s || '').match(/^(\d{4})-(\d{2})/);
      if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
      return `${m[1]}-${m[2]}-01`;
    };
    const inicio = mes(v.inicio), fim = mes(v.fim);
    if (!inicio || !fim) throw new Error(`${op}: informe o início e o fim da vigência (mês/ano).`);
    if (inicio > fim) throw new Error(`${op}: o início da vigência precisa ser antes do fim.`);
    const meses = (Number(fim.slice(0, 4)) - Number(inicio.slice(0, 4))) * 12 + Number(fim.slice(5, 7)) - Number(inicio.slice(5, 7)) + 1;
    if (meses > 60) throw new Error(`${op}: a vigência pode ter no máximo 60 meses.`);
    const reg = { nom_operacao: op, inicio, fim };
    if (DB.prepare('SELECT 1 AS x FROM tb_vigencia WHERE nom_operacao = ?').get(op)) Store.putFlat('tb_vigencia', reg);
    else Store.postFlat('tb_vigencia', reg);
    return { ok: true, ...reg };
  },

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
      if (existe.has('tb_turmas_adicionais')) {
        const turmas = DB.prepare(`SELECT * FROM tb_turmas_adicionais t WHERE NOT EXISTS
          (SELECT 1 FROM cadastro_operacoes c WHERE c.operacao = t.nom_operacao AND c.filial = t.unidade)`).all();
        for (const row of turmas) {
          DB.prepare('DELETE FROM tb_turmas_adicionais WHERE id = ?').run(row.id);
          for (const c of Object.keys(row)) {
            if (c !== 'id' && row[c] != null) Versionamento.registrar({ acao: 'excluiu', tabela: 'tb_turmas_adicionais', chaveObj: row, campo: c, antes: row[c], depois: null });
          }
        }
        if (turmas.length) {
          porTabela.tb_turmas_adicionais = turmas.length;
          total += turmas.length;
        }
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
      const lim = limitesVigencia();
      anoProjetar = lim ? Number(lim.fim.slice(0, 4)) : (anosDimens.length ? Math.max(...anosDimens) + 1 : new Date().getFullYear());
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
  getDashboard({ ano, mes, groupBy, drillBy, responsavel, gerente, operacao, centroCusto, filial }) {
    const allowed = new Set(['diretoria', 'site', 'cliente', 'referencia', 'operacao', 'desc_centro_custo']);
    // Filial (site) é seleção múltipla, como Operação e Centro de Custo.
    const filialList = Array.isArray(filial) ? filial.filter(Boolean) : (filial ? [filial] : []);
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
      const lim = limitesVigencia();
      anoProjetar = lim ? Number(lim.fim.slice(0, 4)) : (anosDimens.length ? Math.max(...anosDimens) + 1 : new Date().getFullYear());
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
    // Cada combo oferece os valores compatíveis com os OUTROS filtros.
    const passa = {
      responsavel: (r) => !responsavel || r.responsavel_pcp === responsavel,
      gerente: (r) => !gerente || r.gerente === gerente,
      operacao: (r) => !operacaoList.length || operacaoList.includes(r.operacao),
      centroCusto: (r) => !centroCustoList.length || centroCustoList.includes(r.desc_centro_custo),
      filial: (r) => !filialList.length || filialList.includes(r.site),
    };
    const semFiltro = (ignorar) => (r) => Object.entries(passa).every(([k, f]) => k === ignorar || f(r));
    const filterOptions = {
      responsaveis: uniqSorted(allRows.filter(semFiltro('responsavel')), 'responsavel_pcp'),
      gerentes: uniqSorted(allRows.filter(semFiltro('gerente')), 'gerente'),
      operacoes: uniqSorted(allRows.filter(semFiltro('operacao')), 'operacao'),
      centrosCusto: uniqSorted(allRows.filter(semFiltro('centroCusto')), 'desc_centro_custo'),
      filiais: uniqSorted(allRows.filter(semFiltro('filial')), 'site'),
    };

    let rows = allRows;
    if (responsavel) rows = rows.filter(r => r.responsavel_pcp === responsavel);
    if (gerente) rows = rows.filter(r => r.gerente === gerente);
    if (operacaoList.length) rows = rows.filter(r => operacaoList.includes(r.operacao));
    if (centroCustoList.length) rows = rows.filter(r => centroCustoList.includes(r.desc_centro_custo));
    if (filialList.length) rows = rows.filter(r => filialList.includes(r.site));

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
      // Receita e FTE Financeiro do mês abertos por filial (site), para os
      // gráficos de distribuição por filial.
      const receitaFilial = {};
      const fteFilial = {};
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
        fteFilial[fil] = (fteFilial[fil] || 0) + (r.fte_financeiro || 0);
      }
      return {
        mes, hc, hcAtivo, volume, receita, receitaFilial, fte, fteFilial, tma: volume > 0 ? volumeXTma / volume : 0,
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
  // ---------------------------------------------------------------
  // Parâmetros calculados (fórmulas do motor) — ver formulas.js
  // ---------------------------------------------------------------
  getTiposFaturamento() {
    let lista = null;
    try { lista = JSON.parse(Versionamento.getConfig('tipos_faturamento') || 'null'); } catch (_) { lista = null; }
    if (!Array.isArray(lista) || !lista.length) lista = [TEMPO_LOGADO, POSICAO, MINUTAGEM_T, EVENTO];
    // Tipo já gravado num unitário nunca some da lista (senão o select o perderia).
    for (const r of DB.prepare('SELECT DISTINCT tipo_faturamento AS t FROM tb_unitarios WHERE tipo_faturamento IS NOT NULL').all()) {
      if (!lista.includes(r.t)) lista.push(r.t);
    }
    return lista;
  },

  setTiposFaturamento(lista) {
    const limpa = [];
    for (const t of lista || []) {
      const v = String(t || '').trim().toUpperCase();
      if (v && !limpa.includes(v)) limpa.push(v);
    }
    if (!limpa.length) throw new Error('Mantenha pelo menos um tipo de faturamento.');
    const emUso = DB.prepare('SELECT DISTINCT tipo_faturamento AS t FROM tb_unitarios WHERE tipo_faturamento IS NOT NULL').all().map(r => r.t);
    const removidosEmUso = emUso.filter(t => !limpa.includes(t));
    if (removidosEmUso.length) throw new Error(`"${removidosEmUso.join('", "')}" está em uso em Unitários de Faturamento e não pode ser removido.`);
    Versionamento.setConfig('tipos_faturamento', JSON.stringify(limpa));
    notifyChanged();
    return { tipos: limpa };
  },

  // Blocos (grupos) dos parâmetros: lista ordenada com nome e descrição em
  // tb_config. Um grupo usado por algum parâmetro sempre aparece, mesmo fora
  // da lista (ex.: depois de restaurar uma versão antiga).
  getGruposParametros() {
    let lista = null;
    try { lista = JSON.parse(Versionamento.getConfig('grupos_parametros') || 'null'); } catch (_) { lista = null; }
    if (!Array.isArray(lista) || !lista.length) {
      lista = Formulas.GRUPOS_PADRAO.map(nome => ({ nome, descricao: Formulas.DESCRICAO_GRUPOS[nome] || '' }));
    }
    lista = lista.filter(g => g && g.nome).map(g => ({ nome: String(g.nome), descricao: g.descricao || '' }));
    for (const r of Formulas.listar()) {
      const g = r.grupo || 'Personalizados';
      if (!lista.some(x => x.nome === g)) lista.push({ nome: g, descricao: '' });
    }
    return lista;
  },

  _gravarGrupos(lista) {
    Versionamento.setConfig('grupos_parametros', JSON.stringify(lista.map(g => ({ nome: g.nome, descricao: g.descricao || '' }))));
  },

  // Cria (nomeAnterior vazio) ou edita um bloco. Renomear leva junto todos os
  // parâmetros do bloco (cada um entra no Histórico de Alterações).
  salvarGrupoParametro(rec) {
    const nome = String(rec?.nome || '').trim().replace(/\s+/g, ' ');
    const descricao = String(rec?.descricao || '').trim();
    const anterior = rec?.nomeAnterior ? String(rec.nomeAnterior) : null;
    if (!nome) throw new Error('Informe o nome do bloco.');
    if (nome.length > 40) throw new Error('O nome do bloco tem no máximo 40 caracteres.');
    const lista = Store.getGruposParametros();
    const igual = lista.find(g => g.nome.toLowerCase() === nome.toLowerCase() && g.nome !== anterior);
    if (igual) throw new Error(`Já existe o bloco "${igual.nome}".`);
    if (!anterior) {
      lista.push({ nome, descricao });
    } else {
      const g = lista.find(x => x.nome === anterior);
      if (!g) throw new Error('Bloco não encontrado.');
      g.nome = nome; g.descricao = descricao;
      if (nome !== anterior) {
        for (const r of Formulas.listar().filter(r => (r.grupo || 'Personalizados') === anterior)) {
          Store.putFlat('tb_parametros_calculados', { ...r, grupo: nome });
        }
      }
    }
    Store._gravarGrupos(lista);
    notifyChanged();
    return { ok: true, nome };
  },

  // Exclui um bloco. Se ele tiver parâmetros, eles vão para o bloco "destino".
  excluirGrupoParametro(rec) {
    const nome = String(rec?.nome || '');
    const lista = Store.getGruposParametros();
    if (!lista.some(g => g.nome === nome)) throw new Error('Bloco não encontrado.');
    if (lista.length === 1) throw new Error('Mantenha pelo menos um bloco.');
    const params = Formulas.listar().filter(r => (r.grupo || 'Personalizados') === nome);
    if (params.length) {
      const destino = String(rec?.destino || '');
      if (!destino || destino === nome || !lista.some(g => g.nome === destino)) {
        throw new Error(`O bloco tem ${params.length} parâmetro(s): escolha para qual bloco eles vão.`);
      }
      for (const r of params) Store.putFlat('tb_parametros_calculados', { ...r, grupo: destino });
    }
    Store._gravarGrupos(lista.filter(g => g.nome !== nome));
    notifyChanged();
    return { ok: true, movidos: params.length };
  },

  getParametrosCalculados() {
    const lista = Formulas.listar();
    const { erros } = Formulas.validarConjunto(lista);
    const grupos = Store.getGruposParametros();
    return {
      parametros: lista.map(r => ({
        ...r,
        blocos: Formulas.lerBlocos(r.formula),
        padrao: Formulas.ehPadrao(r.codigo),
        alterado: Formulas.ehPadrao(r.codigo) && !Formulas.mesmaFormula(r.formula, Formulas.blocosPadrao(r.codigo)),
        erro: erros[r.codigo] || null,
      })),
      grupos,
      avisos: Formulas.montar().avisos,
      tiposFaturamento: Store.getTiposFaturamento(),
      engine: Versionamento.engineAtual(),
    };
  },

  // Registro final de um parâmetro (o que vai para o banco), a partir do que a
  // tela manda. Regra do sistema: código, etapa e "sistema" não mudam.
  _montarRegistroParametro(rec) {
    const atual = rec.codigo ? DB.prepare('SELECT * FROM tb_parametros_calculados WHERE codigo = ?').get(rec.codigo) : null;
    const nome = String(rec.nome || '').trim();
    if (!nome) throw new Error('Informe o nome do parâmetro.');
    const blocos = Array.isArray(rec.blocos) ? rec.blocos : Formulas.lerBlocos(rec.formula);
    if (!blocos || !blocos.length) throw new Error('Monte a fórmula antes de salvar.');
    const base = {
      nome,
      grupo: String(rec.grupo || '').trim() || 'Personalizados',
      formato: rec.formato || 'number',
      descricao: rec.descricao ? String(rec.descricao).trim() : null,
      formula: JSON.stringify(blocos),
    };
    if (atual) return { novo: false, reg: { ...atual, ...base } };
    // Novo: código a partir do nome, sem colidir com variável, parâmetro ou
    // coluna já existente do resultado.
    const ocupados = new Set([
      ...Formulas.listar().map(r => r.codigo),
      ...Object.values(Formulas.VARIAVEIS).flat().map(v => v.codigo),
      ...(typeof ANALITICO_COLUMNS !== 'undefined' ? ANALITICO_COLUMNS.map(c => c.key) : []),
      'referencia', 'operacao', 'site', 'receita_bruta', 'fte_financeiro',
    ]);
    let codigo = 'u_' + Formulas.slug(nome);
    for (let n = 2; ocupados.has(codigo); n++) codigo = `u_${Formulas.slug(nome)}_${n}`;
    const ordem = (DB.prepare('SELECT MAX(ordem) AS m FROM tb_parametros_calculados').get()?.m || 0) + 1;
    return { novo: true, reg: { codigo, etapa: 'resultado', sistema: 0, ordem, ...base } };
  },

  // Valida o conjunto inteiro como ficaria depois de gravar (referências,
  // ciclos, parâmetros que dependem deste). Lança erro legível.
  _validarComRegistro(reg, remover = null) {
    const lista = Formulas.listar().filter(r => r.codigo !== reg?.codigo && r.codigo !== remover);
    if (reg) lista.push(reg);
    const { erros } = Formulas.validarConjunto(lista);
    if (reg && erros[reg.codigo]) throw new Error(erros[reg.codigo]);
    const outros = Object.entries(erros).filter(([c]) => !reg || c !== reg.codigo);
    if (outros.length) {
      const nomes = outros.map(([c, m]) => `${lista.find(x => x.codigo === c)?.nome || c}: ${m}`);
      throw new Error('Isso quebraria outros parâmetros — ' + nomes.join(' | '));
    }
  },

  salvarParametroCalculado(rec) {
    const { novo, reg } = Store._montarRegistroParametro(rec || {});
    Store._validarComRegistro(reg);
    if (novo) Store.postFlat('tb_parametros_calculados', reg);
    else Store.putFlat('tb_parametros_calculados', reg);
    return { ok: true, codigo: reg.codigo, engine: Versionamento.engineAtual() };
  },

  excluirParametroCalculado(codigo) {
    const atual = DB.prepare('SELECT * FROM tb_parametros_calculados WHERE codigo = ?').get(codigo);
    if (!atual) throw new Error('Parâmetro não encontrado.');
    if (Formulas.ehPadrao(codigo)) throw new Error('Regras do sistema não podem ser excluídas — use "Restaurar padrão".');
    const usam = Formulas.listar().filter(r => r.codigo !== codigo && Formulas.refsDe(r.formula).has(codigo));
    if (usam.length) throw new Error(`Usado por: ${usam.map(r => r.nome).join(', ')}. Remova a referência antes de excluir.`);
    Store.deleteFlat('tb_parametros_calculados', { codigo });
    return { ok: true };
  },

  restaurarParametroCalculado(codigo) {
    const p = Formulas.padraoDe(codigo);
    if (!p) throw new Error('Só regras do sistema têm fórmula padrão.');
    const atual = DB.prepare('SELECT * FROM tb_parametros_calculados WHERE codigo = ?').get(codigo);
    const reg = { ...atual, nome: p.nome, formato: p.formato, descricao: p.descricao,
                  formula: JSON.stringify(Formulas.blocosPadrao(codigo)) };
    Store._validarComRegistro(reg);
    Store.putFlat('tb_parametros_calculados', reg);
    return { ok: true };
  },

  // Prévia sem gravar: roda o orçamento com a fórmula em edição e compara com
  // o atual. Devolve totais (Receita, FTE, HC) e as linhas que mais mudam.
  previaParametroCalculado(rec, ano) {
    const { novo, reg } = Store._montarRegistroParametro(rec || {});
    Store._validarComRegistro(reg);
    const anoN = Number(ano) || Versionamento.anoProjecaoPadrao();
    const antes = buildComplete(anoN);
    const depois = Formulas.comSobreposicao({ [reg.codigo]: reg }, () => buildComplete(anoN));
    const soma = (rows, k) => rows.reduce((s, r) => s + (Number(r[k]) || 0), 0);
    const totais = ['receita_bruta', 'fte_financeiro', 'hc_dim'].map(k => ({ campo: k, antes: soma(antes, k), depois: soma(depois, k) }));
    const campo = reg.etapa === 'resultado' ? Formulas.saidaDe(reg.codigo) : 'fte_financeiro';
    const linhas = depois.map((d, i) => {
      const a = antes[i] || {};
      const va = novo ? null : (a[campo] ?? null);
      const vd = d[campo] ?? null;
      const dif = (typeof vd === 'number' ? vd : 0) - (typeof va === 'number' ? va : 0);
      return { operacao: d.operacao, filial: d.site, referencia: d.referencia, antes: va, depois: vd, dif };
    });
    const mudaram = linhas.filter(l => !(l.antes === l.depois || (Number.isNaN(l.antes) && Number.isNaN(l.depois))));
    const amostra = (mudaram.length ? [...mudaram].sort((x, y) => Math.abs(y.dif) - Math.abs(x.dif)) : linhas).slice(0, 8);
    return { ano: anoN, campo, totais, linhasAlteradas: mudaram.length, linhasTotal: linhas.length, amostra, novo };
  },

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
      engine: Versionamento.engineAtual(),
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
