// Mesma interface usada pelas páginas (Api.get/post/put/del com URLs "/api/..."),
// mas por baixo chama Store.* diretamente em memória — sem rede, sem servidor.
// Isso permite reaproveitar widegrid.js/flatgrid.js/pages.js/app.js sem alterações.
const Api = {
  _dispatch(method, url, body) {
    const u = new URL(url, 'http://local/');
    const path = u.pathname;
    const q = Object.fromEntries(u.searchParams.entries());

    // Arquivo aberto só para leitura (outra pessoa está editando): bloqueia
    // toda gravação, menos o contexto (que é deste navegador) e a prévia de
    // fórmula (que só calcula).
    if (method !== 'GET' && typeof FileStore !== 'undefined' && FileStore.somenteLeitura()
      && path !== '/api/contexto' && path !== '/api/parametros-calculados/previa') {
      return Promise.reject(new Error(FileStore.motivoLeitura()));
    }

    try {
      let result;
      let m;
      if (path === '/api/meta') {
        result = Store.getMeta();
      } else if ((m = path.match(/^\/api\/wide\/([^/]+)\/row$/))) {
        if (method === 'POST') result = Store.postWideRow(m[1], body);
        else if (method === 'DELETE') result = Store.deleteWideRow(m[1], body);
      } else if ((m = path.match(/^\/api\/wide\/([^/]+)$/))) {
        if (method === 'GET') result = Store.getWide(m[1]);
        else if (method === 'PUT') result = Store.putWideCells(m[1], body.cells);
      } else if ((m = path.match(/^\/api\/raw\/([^/]+)$/))) {
        result = Store.getRaw(m[1]);
      } else if (path === '/api/limpar-fora-cadastro') {
        if (method === 'POST') result = Store.limparForaDoCadastro();
      } else if (path === '/api/projecao') {
        result = Store.getProjecao(q.ano);
      } else if (path === '/api/ciclo-projecao') {
        if (method === 'GET') result = { ciclo: Store.getCicloProjecao() };
        else if (method === 'PUT') result = Store.setCicloProjecao(body);
      } else if (path === '/api/vigencia') {
        if (method === 'GET') result = Store.getVigencias();
        else if (method === 'PUT') result = Store.salvarVigencia(body);
      } else if (path === '/api/turmas-adicionais') {
        if (method === 'GET') result = Store.getTurmasAdicionais();
        else if (method === 'PUT') result = Store.salvarTurmaAdicional(body);
        else if (method === 'DELETE') result = Store.excluirTurmaAdicional(body.id);
      } else if (path === '/api/base-distribuicao') {
        result = Store.getBaseDistribuicao(q.ano);
      } else if (path === '/api/projecao-sem-ajuste') {
        result = Store.getProjecaoSemAjuste(q.ano);
      } else if ((m = path.match(/^\/api\/flat\/([^/]+)$/))) {
        if (method === 'GET') result = Store.getFlat(m[1]);
        else if (method === 'POST') result = Store.postFlat(m[1], body);
        else if (method === 'PUT') result = Store.putFlat(m[1], body);
        else if (method === 'DELETE') result = Store.deleteFlat(m[1], body);
      } else if ((m = path.match(/^\/api\/parametro\/([^/]+)$/))) {
        if (method === 'GET') result = { valor: Store.getParametro(m[1], q.default != null ? Number(q.default) : null) };
        else if (method === 'PUT') result = Store.setParametro(m[1], body.valor);
      } else if (path === '/api/parametros-calculados') {
        if (method === 'GET') result = Store.getParametrosCalculados();
        else if (method === 'PUT') result = Store.salvarParametroCalculado(body);
        else if (method === 'DELETE') result = Store.excluirParametroCalculado(body.codigo);
      } else if (path === '/api/parametros-calculados/restaurar') {
        if (method === 'POST') result = Store.restaurarParametroCalculado(body.codigo);
      } else if (path === '/api/parametros-calculados/previa') {
        if (method === 'POST') result = Store.previaParametroCalculado(body.registro, body.ano);
      } else if (path === '/api/parametros-calculados/grupos') {
        if (method === 'GET') result = Store.getGruposParametros();
        else if (method === 'PUT') result = Store.salvarGrupoParametro(body);
        else if (method === 'DELETE') result = Store.excluirGrupoParametro(body);
      } else if (path === '/api/tipos-faturamento') {
        if (method === 'GET') result = Store.getTiposFaturamento();
        else if (method === 'PUT') result = Store.setTiposFaturamento(body.tipos);
      } else if (path === '/api/anotacao') {
        if (method === 'GET') result = Store.getAnotacao('geral');
        else if (method === 'PUT') result = Store.setAnotacao('geral', body.texto);
      } else if (path === '/api/resultado') {
        // Ano, Mês, Operação e Descrição Centro de Custo são seleção múltipla
        // nesta tela (mesmo padrão do Painel Gerencial — ver /api/dashboard) —
        // vêm como lista separada por vírgula; Ano e Mês podem vir vazios
        // (filtro opcional = "Todos").
        const anoList = q.ano ? q.ano.split(',').filter(Boolean) : [];
        const mesList = q.mes ? q.mes.split(',').filter(Boolean) : [];
        const operacaoList = q.operacao ? q.operacao.split(',').filter(Boolean) : [];
        const centroCustoList = q.centroCusto ? q.centroCusto.split(',').filter(Boolean) : [];
        result = Store.getResultado({ ano: anoList, mes: mesList, responsavel: q.responsavel, gerente: q.gerente, operacao: operacaoList, centroCusto: centroCustoList, apenasComCusto: q.apenasComCusto !== '0' });
      } else if (path === '/api/dashboard') {
        // Ano, Mês, Operação e Centro de Custo são seleção múltipla nesta
        // tela — vêm como lista separada por vírgula (ver renderDashboardPage
        // /pages.js). Ano e Mês podem vir vazios (filtro opcional = "Todos").
        const anoList = q.ano ? q.ano.split(',').filter(Boolean) : [];
        const mesList = q.mes ? q.mes.split(',').filter(Boolean) : [];
        const operacaoList = q.operacao ? q.operacao.split(',').filter(Boolean) : [];
        const centroCustoList = q.centroCusto ? q.centroCusto.split(',').filter(Boolean) : [];
        const filialList = q.filial ? q.filial.split(',').filter(Boolean) : [];
        result = Store.getDashboard({ ano: anoList, mes: mesList, groupBy: q.groupBy, drillBy: q.drillBy, responsavel: q.responsavel, gerente: q.gerente, operacao: operacaoList, centroCusto: centroCustoList, filial: filialList });
      } else if (path === '/api/contexto') {
        // Quem mexeu / quem pediu / por que - carimbado em toda alteracao
        // a partir daqui, ate o usuario trocar o contexto.
        if (method === 'GET') result = Store.getContexto();
        else if (method === 'PUT') result = Store.setContexto(body);
      } else if ((m = path.match(/^\/api\/config\/([^/]+)$/))) {
        if (method === 'GET') result = Store.getConfig(m[1]);
        else if (method === 'PUT') result = Store.setConfig(m[1], body.texto);
      } else if (path === '/api/versoes') {
        if (method === 'GET') result = Store.getVersoes();
        else if (method === 'POST') result = Store.postVersao(body);
        else if (method === 'DELETE') result = Store.deleteVersao(body);
      } else if (path === '/api/versoes/restaurar') {
        if (method === 'POST') result = Store.restaurarVersao(body);
      } else if (path === '/api/historico') {
        result = Store.getHistorico({
          versaoId: q.versao || null, operacao: q.operacao || null, tabela: q.tabela || null,
          solicitante: q.solicitante || null, busca: q.busca || null,
          limite: q.limite ? Number(q.limite) : 500,
        });
      } else if (path === '/api/comparativo') {
        result = Store.getComparativo({
          versaoA: q.a, versaoB: q.b, groupBy: q.groupBy,
          recalcular: q.recalcular === '1', mes: q.mes || null,
        });
      } else {
        return Promise.reject(new Error('rota desconhecida: ' + path));
      }
      return Promise.resolve(result);
    } catch (e) {
      return Promise.reject(e);
    }
  },
  get(url) { return this._dispatch('GET', url); },
  post(url, body) { return this._dispatch('POST', url, body); },
  put(url, body) { return this._dispatch('PUT', url, body); },
  del(url, body) { return this._dispatch('DELETE', url, body); },
};
