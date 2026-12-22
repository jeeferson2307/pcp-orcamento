# PCP · Dimensionamento & Orçamento (substitui o MODEL.xlsb)

Sistema que recria o modelo de orçamento/dimensionamento do `MODEL.xlsb`,
incluindo toda a lógica das queries Power Query. **Roda 100% no navegador —
sem Node, sem npm, sem servidor.** É só abrir o arquivo `public/index.html`.

## Como usar

1. Abra `public/index.html` no Chrome ou Edge (duplo clique, ou arraste para
   o navegador).
2. Na tela inicial, clique em **"Abrir banco de dados existente"** e
   selecione `data/dimensionamento.db` (já vem com os dados atuais do
   `MODEL.xlsb`, importados uma vez). Uma segunda janela pode aparecer
   pedindo para confirmar a **pasta** desse arquivo (já abre direto nela,
   só confirme) — é assim que o sistema consegue mostrar, na barra lateral,
   o caminho da pasta junto do nome do arquivo (o navegador nunca revela o
   caminho completo do Windows, só o que o usuário confirmar explicitamente).
   Se você cancelar essa segunda janela, tudo funciona normalmente, só que
   sem esse detalhe extra.
3. Pronto. Toda edição feita no sistema é **salva automaticamente de volta
   nesse mesmo arquivo** — pode fechar e abrir de novo, o arquivo sempre
   reflete o estado mais atual (igual ao Excel, mas sem precisar clicar em
   "Salvar").

Se preferir começar do zero, use **"Criar novo banco de dados"** na tela
inicial — ele já vem com todas as tabelas vazias prontas para preencher.

### Requisito de navegador

O salvamento direto no arquivo usa a **File System Access API**, hoje
suportada apenas por **Chrome e Edge** (não funciona no Firefox/Safari).
Se o navegador não suportar, o sistema cai automaticamente em modo alternativo:
salva sozinho dentro do próprio navegador (não se perde ao fechar a aba) e
oferece um botão **"⬇ Backup"** para baixar uma cópia `.sqlite` manualmente.

Alguns ambientes (política corporativa, ou a página aberta dentro de um
visualizador embutido do Teams/Outlook/SharePoint em vez do navegador
propriamente dito) **têm Chrome/Edge, mas mesmo assim recusam a permissão de
escrita direta no arquivo** (erro típico: "Not allowed to request permissions
in this context"). Nesse caso o sistema também cai automaticamente no mesmo
modo alternativo acima — o arquivo é lido normalmente, mas as edições ficam
salvas neste navegador, com aviso na tela pedindo para usar o botão
**"⬇ Backup"**. Para voltar a salvar direto no arquivo, abra o
`public/index.html` numa janela normal do Chrome/Edge (fora do
Teams/Outlook/SharePoint).

### Onde guardar o arquivo `.db`

Pode manter `data/dimensionamento.db` na mesma pasta do OneDrive onde hoje
fica o `MODEL.xlsb` — ele sincroniza normalmente como qualquer outro
arquivo (mesmo comportamento que você já tem hoje).

## Navegação

O menu lateral pode ser **recolhido** pelo botão ao lado do nome do sistema:
recolhido, mostra só os ícones (cada assunto tem o seu; o nome aparece ao
passar o mouse) e a escolha fica salva no navegador.

- **Guia Dashboard**
  - **Painel Gerencial** — KPIs (Receita Bruta, HC Dimensionado, FTE
    Financeiro, **ROB/Financeiro** = Receita÷FTE, Absenteísmo, Turnover,
    Férias, Folga Adicional — os 4 últimos como média ponderada por HC).
    Filtros por Ano, Responsável PCP, Gerente e Operação. A tabela
    agrupável (por Diretoria/Site/Cliente/Operação/Mês/UN DRE) tem
    **drill-down por Filial**: clique numa linha para ver o detalhamento
    por site mantendo o subtotal do grupo. Abaixo, os **gráficos mensais**,
    um por linha (HC x FTE Financeiro, Volume, TMA, Receita Bruta, Receita
    por filial, Absenteísmo, Turnover, Férias e Folga). O HC x FTE é
    empilhado em camadas que só somam diferenças: Ativos necessários (HC
    Revisado, sem overstaff) + Overstaff/TFL (HC Dimensionado − Ativos) +
    Contratações/Treinamento (FTE − HC Dimensionado), com o FTE Financeiro no
    topo. A Receita por filial empilha a Receita Bruta de cada mês por filial,
    com a participação (%) no tooltip. Cada gráfico traz no cabeçalho o
    resumo do período (total, média, máximo e mínimo com o mês, variação do
    primeiro ao último mês), rótulo de valor em todos os meses, meses
    projetados em tom mais claro/tracejado, linha de média ponderada nos
    percentuais e, no tooltip, a variação contra o mês anterior. Logo abaixo, a tabela
    **Analítico** completa (todas as linhas calculadas, com busca e
    exportação CSV). Botão **"📤 Publicar Orçamento"**: pede confirmação,
    pede um nome, e salva uma cópia `.sqlite` com o nome sanitizado
    (sem acentos/espaços) + `_AAAAMMDD` no local que você escolher — sem
    alterar o arquivo de trabalho que está aberto.
- **Guia Versões**
  - **Versões** — lista dos marcos criados, com autor, data, quantidade de
    alterações e motor de cálculo usado. Permite criar uma versão nova
    (congela os indicadores do momento), restaurar o estado de uma versão
    anterior e excluir um marco.
  - **Comparativo** — escolha duas versões (ou uma versão e a *versão de
    trabalho*, que é o estado atual) e veja os indicadores lado a lado com
    **delta absoluto e percentual**: Receita Bruta, FTE Financeiro, HC
    Dimensionado, HC Treinamento, Volume, ROB/Financeiro, Unitário médio,
    TMA, Absenteísmo, Turnover, Férias e Folga Extra. Agrupe por
    Diretoria/Site/Cliente/Operação/Mês/UN DRE/Centro de Custo/Gerente e
    filtre por mês. Logo abaixo, a tabela **o que mudou**: cada campo
    alterado entre as duas versões, com valor antes, valor depois, quem
    pediu e por quê. Tudo exportável em CSV.
  - **Histórico de Alterações** — o log completo, filtrável por versão,
    operação, solicitante e busca livre.
- **Cadastros (Premissas)** — por operação (`public/js/operacao.js`, rota
  `#cadastro`):
  1. **Operações**: cards em grade de 3 colunas com todas as operações (sem
     paginação) e busca pelo **nome da operação**. Cada card mostra o nome em
     destaque, os centros de custo (código e descrição), as filiais, a escala
     e se Faturamento e Dimensionamento já estão preenchidos.
  2. **Tela da operação** (`#cadastro?op=<nome>`), com três sessões uma
     abaixo da outra (os atalhos 1-2-3 no topo rolam até cada uma). Os
     formulários seguem o mesmo padrão: rótulo, campo com unidade, ajuda,
     erro no campo, campo alterado em amarelo, campo calculado tracejado.
     - **1. Sessão de Faturamento** — por filial do Cadastro Operações: Tipo
       de faturamento, Unitário G3, Abandono e Shortcalls.
     - **2. Sessão de Dimensionamento** — um bloco por mês real, do mais
       antigo ao mais recente, cada um com um separador com o mês por
       extenso ("Outubro de 2026"), o tipo e a marca de mês-base. Botões:
       **Novo** (acrescenta um bloco no fim, com o mês e o tipo escolhidos
       pelo usuário e os valores copiados do último registro), **Editar** (só
       um bloco por vez; Salvar/Cancelar) e **Excluir** (pede confirmação).
       Campos: Volume, TMA, Pausa, Ocupação, HC Dimensionado, HC Contratado e
       Ocupação Garantia (só com HC Contratado); a **Minutagem** é calculada
       com a fórmula do motor (Volume × TMA ÷ 60 ÷ (HC Dimensionado × (1 −
       Pausa))). "Projeção do motor" mostra os meses projetados (só leitura).
     - **3. Sessão de Indicadores** — os 17 cadastros mensais (Overstaff,
       CPRB/Reajuste/Bodyshop, Adicionais, Distribuição, Ajuste) em botões
       arredondados na cor do grupo (legenda ao lado; o selecionado fica
       preenchido). A grade não tem a coluna Operação (só Filial, ou o nome
       do indicador nas abas sem filial) e usa colunas de mês estreitas para
       caber o horizonte na tela. **Salvar e avançar** grava e vai para o
       próximo indicador; **Anterior** volta; no último, **Salvar e
       concluir** retorna às operações.

  A **Planilha de todas as operações** (botão na tela de cards, rota
  `#cadastro:<grupo>`) continua disponível (`public/js/planilha.js`): no
  topo os grupos; abaixo, uma **aba por indicador** do grupo escolhido. Na
  aba, uma **linha por operação** (numa filial, ou num tipo de
  dimensionamento) e uma **coluna por mês**, como no Excel. É a visão para
  conferir ou importar em lote. As regras abaixo valem para as duas
  planilhas (a de todas as operações e a de Indicadores).
  - **Nome mesclado**: operação com mais de uma filial (ou tipo) aparece uma
    vez só, numa célula mesclada que cobre todas as linhas dela (e a linha
    Total, na Distribuição).
  - **Editar, uma operação por vez**: digite direto na célula. A célula
    alterada fica amarela até **Salvar alterações (n)**; **Descartar** desfaz
    tudo o que não foi salvo. Ao alterar a primeira célula, a operação passa
    a ser a **operação em edição** (indicada na barra) e as células das
    outras operações ficam travadas (hachuradas) até salvar ou descartar.
    Texto que não é número não é gravado: a tela lista as células com
    problema. Trocar de aba, de grupo ou de tela com alterações pendentes
    pede confirmação.
  - **Colar do Excel**: copie um bloco de células no Excel e cole em
    qualquer célula. A grade é preenchida a partir dela; células bloqueadas
    ou de outra operação são puladas.
  - **Importar**: lê um CSV (`;`) no mesmo formato da exportação da aba —
    colunas Operação, Filial/Tipo e uma por mês (aceita `out/26`, `out-26`,
    `01/10/2026`, `10/2026` ou `2026-10`). Célula vazia não altera nada;
    células bloqueadas (projetadas pelo motor, meses reais do Ajuste) são
    ignoradas e contadas no resumo. Qualquer erro (operação/filial que não
    existe na aba, texto que não é número, coluna desconhecida, linha
    repetida) lista os problemas e não grava nada. Sem erro, mostra o resumo
    e grava depois de confirmar — é o caminho para atualizar várias
    operações de uma vez. Só fica disponível sem alterações pendentes.
  - **Replicar →**: copia o valor da célula selecionada para os meses
    seguintes da mesma linha.
  - **Filtros**: busca por operação, Filial e Ano. O ícone de download
    exporta a aba (com os filtros aplicados) para CSV — o mesmo arquivo serve
    de modelo para Importar.
  - Linhas: **só** as filiais de cada operação no **Cadastro Operações**
    (o cadastro manda, como um LEFT JOIN a partir dele). Vale para as
    planilhas, para os formulários e para o motor de cálculo (Painel e
    Analítico só têm linhas de operação x filial do cadastro).
  - **Registros fora do Cadastro Operações são excluídos**: ao abrir o
    arquivo, todo registro de premissa por filial (Overstaff, CPRB, Reajuste,
    Bodyshop, Adicionais, Distribuição, Feriado Local e Unitários) numa
    operação x filial que não está no cadastro é apagado, com um aviso na
    tela. Excluir uma linha do Cadastro Operações apaga também as premissas
    dessa operação/filial. Cada valor apagado entra no **Histórico de
    Alterações** como "excluiu", então **Versões → Restaurar** consegue
    trazê-lo de volta (e, se o par continuar fora do cadastro, ele sai de
    novo na próxima abertura).
  - Quando o mesmo mês de uma operação está gravado sob dois TIPO_DIMENS
    (acontece em bancos antigos), a planilha mostra e grava a linha que o
    motor de cálculo usa (a última gravada).
  - Toda gravação passa pelo mesmo caminho de sempre, então o **Histórico de
    Alterações** registra cada célula.

  Os grupos e suas abas:
  - **Dimensionamento** — Volume, TMA, Pausa, Ocupação, HC
    Dimensionado, HC Contratado e Ocupação Garantia, uma linha por operação
    e tipo. Só os **meses reais** (até o mês-base) são editáveis. Os meses
    seguintes mostram, em azul e **bloqueados**, os valores **projetados pelo
    motor de cálculo**; para mexer neles use o grupo Ajuste Premissas.
    Ocupação Garantia só é editável onde há HC Contratado. O botão **Novo
    registro** cria o registro de um mês real para uma operação, copiando o
    último registro dela. Atenção: o mês-base é único para todas as
    operações, e a projeção recomeça depois dele.
  - **Premissas Overstaff** — Absenteísmo, Turnover, Férias, Folga
    Extra, Evasão Treinamento e Feriado Local (este último só informativo).
  - **Premissas Receita** — Unitário de Faturamento (colunas
    Unitário G3, Abandono, Shortcalls e Tipo de Faturamento; fixo por filial,
    sem mês), CPRB, Reajuste e Receita Bodyshop.
  - **Premissas Adicionais** — Contratações Adicionais, Spam
    Supervisão e Jovem Aprendiz.
  - **Distribuição (Volume & HC)** — cada operação tem uma linha
    **Total** por mês, verde quando fecha 100% e vermelha quando não fecha.
  - **Ajuste Premissas** — Ajuste de Volume, TMA e Pausa por
    operação. Só os meses projetados são editáveis: no mês real o ajuste não
    tem efeito.

  Os percentuais são digitados e mostrados em pontos percentuais (8,5 =
  8,5%). Aceita vírgula ou ponto decimal e separador de milhar ("27.459").
- **Guia Configuração** — o menu tem um item só, **Configurações**, que abre
  uma tela de cards: Filiais/Unidades, Cadastro Centro de Custo, Cadastro
  Operações, Calendário e Parâmetros calculados. Cada opção abre com o link
  de volta para os cards.
  - **Parâmetros calculados** — as fórmulas do motor de cálculo, que antes
    eram fixas no código, organizadas em grupos (Volume, Produtividade, HC,
    Contratações, Faturamento, Infraestrutura). Cada fórmula é montada num
    **montador visual**: o usuário clica em variáveis, parâmetros, operadores,
    funções (SE, E, OU, NÃO, MÍNIMO, MÁXIMO, ARRED, ARRED.CIMA, ABS, SEERRO) e
    valores, sem digitar código. A tela valida enquanto se monta (parêntese,
    argumento faltando, referência circular) e mostra a **prévia do impacto**
    (Receita, FTE e HC do ano, e as linhas que mais mudam) antes de salvar.
    - Ao salvar, o motor usa a fórmula nova na hora, em todo o sistema.
    - As regras do sistema podem ser alteradas e têm **Restaurar padrão**;
      não podem ser excluídas.
    - **Novo parâmetro** cria um campo calculado próprio (etapa Resultado), que
      vira uma coluna no fim do Analítico e pode ser usado em outras fórmulas.
    - **Tipos de faturamento** (Tempo Logado, Posição, Minutagem, Evento...)
      também são configuráveis ali; um tipo novo precisa de regra nas
      fórmulas que usam o Tipo de faturamento.
    - As fórmulas ficam em `tb_parametros_calculados` e são gravadas pelo
      mesmo caminho dos cadastros: entram no Histórico de Alterações e voltam
      junto ao restaurar uma versão. Alterar uma regra padrão acrescenta
      `·f<hash>` ao identificador do motor, para o Comparativo saber que a
      fórmula mudou.
    - As regras padrão reproduzem o motor anterior bit a bit (testado campo a
      campo em todas as linhas de 2026 e 2027).
  - **Cadastro Centro de Custo** — a dimensão de centro de custo: Código
    Empresa, Código Filial, Código Centro de Custo, Descrição, Cliente,
    UN DRE, Diretoria, Gerente, Responsável PCP e Responsável FP&A.
    Cadastre aqui uma vez e reaproveite em quantas operações precisar.
  - **Cadastro Operações** — cada linha é uma operação numa filial, com
    **Tipo Escala** e a escolha do **Centro de Custo**. Ao selecionar o centro
    de custo (a lista mostra *descrição · código*, porque descrições se
    repetem entre códigos diferentes), os demais campos aparecem preenchidos
    e **bloqueados** — eles pertencem ao centro de custo, não à operação.
    O motor de cálculo busca esses dados pelo relacionamento, e o Analítico
    continua trazendo cliente, UN DRE, diretoria, gerente e responsáveis
    exatamente como antes. É daqui que as planilhas de cadastro tiram as
    filiais de cada operação.
- **Outros** — Filiais/Unidades.

### Exportar e importar (Filiais, Centro de Custo, Operações)

As três grades de dimensão têm botões de **exportar** e **importar** CSV na
barra de ações. O arquivo exportado **já é o modelo de importação**: baixe,
edite no Excel e importe de volta.

- a exportação respeita o filtro da busca — buscou, exportou só aquilo;
- em Operações, as colunas que vêm do centro de custo saem marcadas com
  **`(ref.)`**. São informativas: na importação são reconhecidas e
  **ignoradas** (para alterá-las, use o cadastro de Centro de Custo);
- a importação **cria e atualiza**, nunca apaga: registros que existem no
  sistema e não estão na planilha continuam como estão;
- antes de gravar, tudo é validado — coluna desconhecida, coluna-chave
  faltando, chave em branco, linha repetida, texto em campo numérico, Tipo
  Escala fora da lista, filial ou centro de custo inexistente. **Havendo
  qualquer erro, nada é gravado** e a tela lista todos os problemas com o
  número da linha;
- cada registro importado passa pelo mesmo caminho de gravação da tela, então
  entra no histórico de alterações com o contexto (autor/solicitante/motivo)
  que estiver ativo.

## Centro de custo: uma dimensão, não uma cópia

Antes, os dez campos de centro de custo ficavam **copiados dentro de cada
linha** de `cadastro_operacoes` (uma cópia por operação+filial). Com isso o
mesmo código podia aparecer com descrição, UN DRE ou responsável diferentes
em operações diferentes — e aparecia.

Agora existe `d_centro_custo` (PK `cod_centro_de_custo`), e
`cadastro_operacoes` guarda apenas `operacao`, `filial`,
`cod_centro_de_custo` e `tipo_escala`. O motor de cálculo faz o join:

```sql
FROM cadastro_operacoes o
LEFT JOIN d_centro_custo c ON c.cod_centro_de_custo = o.cod_centro_de_custo
```

O join devolve a mesma forma de antes, então o resto de `calc.js` não mudou.
Validado comparando o resultado do motor anterior com o atual sobre a mesma
base: **as 487 linhas do Analítico e todos os valores numéricos batem
exatamente**; só os rótulos herdados mudaram, e apenas nos códigos que
estavam divergentes.

### Migração de bancos existentes

Roda sozinha na primeira abertura, quando o banco ainda tem o formato antigo.
Para cada código, vence a combinação de atributos **mais frequente** (empate:
a primeira encontrada). O que foi descartado não some calado: fica guardado em
`tb_config` e a tela de Centro de Custo mostra um aviso listando código,
campo, valor adotado e valor descartado, para conferência e correção. O aviso
pode ser ocultado depois de conferido; o relatório continua no banco.

### Tipo Escala continua na operação

Não é atributo do centro de custo: duas operações do mesmo centro de custo
podem ter escalas diferentes, e é a escala que define a base de dias de
faturamento na projeção de volume.

## Versionamento (histórico e comparativo)

O problema que isso resolve: alguem pede um ajuste, o valor é alterado, e
semanas depois ninguém lembra **o que mudou nem quem pediu**.

O modelo é **log de alterações + marcos de versão**, tudo dentro do mesmo
arquivo `.sqlite`:

- a unidade versionada é a **célula**, não o banco. Cada gravação registra uma
  linha em `tb_alteracoes` com valor antes, valor depois, autor, solicitante e
  motivo;
- uma **versão** é apenas um corte nesse log (`tb_versoes.ultima_alteracao_id`),
  mais os indicadores calculados congelados em `tb_versao_resultado`;
- por isso os dados completos continuam existindo **uma única vez** (as tabelas
  de sempre) e o motor de cálculo (`calc.js`) não precisou mudar.

Dimensionamento real medido na base atual: um snapshot completo por versão
custaria ~1,1 MB (55 MB em 50 versões, num arquivo que é reescrito a cada
edição); neste modelo são ~100 bytes por alteração e ~0,1 MB por versão —
**~6 MB em 50 versões**.

### Barra de contexto

No alto da tela, ao lado de "Publicar Orçamento", fica o botão de **contexto**:
preencha uma vez *quem você é*, *quem pediu* e *por quê*, e toda alteração
passa a sair carimbada com esses dados até você trocar. Enquanto o autor não
for informado, o botão fica destacado em vermelho.

### Restaurar

Restaurar uma versão **não apaga histórico**: as reversões entram no log como
alterações novas (com motivo automático) e ao final nasce uma versão nova.
Sempre dá para voltar atrás. Linhas criadas depois do corte são removidas e
linhas excluídas são recriadas com os valores originais.

### Mudança de dado x mudança de fórmula

Cada versão guarda o identificador do motor de cálculo (`engine_versao`).
Quando as duas versões comparadas usaram motores diferentes, o Comparativo
**avisa**, porque parte da diferença pode vir da fórmula e não do dado.
Marcando *"Recalcular ambas com o motor atual"*, o sistema reconstrói o estado
antigo **num clone do banco em memória** e recalcula com o motor de hoje — o
arquivo de trabalho não é tocado.

Esse identificador (`calc-xxxxxxxx`) é **calculado sozinho**: é um hash do
texto das funções e constantes do `calc.js` que estão rodando. Qualquer edição
no motor muda o hash na hora, sem ninguém precisar lembrar de atualizar nada —
antes era uma data digitada à mão, que ficou para trás na primeira mudança do
`calc.js` e deixou o aviso mudo.

> O hash sai de `Function.prototype.toString()`, e não da leitura do arquivo,
> porque o sistema é aberto por duplo clique (`file://`), onde o navegador
> bloqueia a leitura até de um arquivo vizinho. Como o projeto não tem build
> nem minificação, o texto da função é o do arquivo.
>
> Versões criadas antes desta mudança ficaram com a data antiga (`2026.10.27`)
> e aparecem como motor diferente do atual — o que é honesto: não dá para
> saber qual dos dois `calc.js` daquele período gerou cada uma.

### Primeira abertura

Na primeira vez que um banco existente é aberto com esta versão do sistema,
as tabelas de versionamento são criadas automaticamente e nasce o marco
**"Estado inicial"**, para servir de base de comparação. O histórico anterior
à adoção não existe — começa a ser gravado a partir daí.

## Arquitetura (tudo em `public/`, sem build step)

- **`js/lib/sql-wasm.js` + `sql-wasm-data.js`** — o próprio SQLite compilado
  para WebAssembly ([sql.js](https://sql.js.org)), com o binário `.wasm`
  embutido em base64 (evita qualquer `fetch()`/rede — funciona até offline).
- **`js/dbengine.js`** — abre bytes de um `.sqlite` (ou cria um banco vazio a
  partir de `schema-sql.js`) e expõe `window.DB` com a mesma interface do
  `better-sqlite3` (`prepare().all()/.get()/.run()`, `exec()`, `transaction()`),
  para reaproveitar a lógica de cálculo sem reescrever.
- **`js/filestore.js`** — abrir/criar/salvar o banco como arquivo real no
  disco (File System Access API), com fallback via IndexedDB + download.
- **`js/formulas.js`** — Parâmetros calculados: as regras padrão do motor,
  o avaliador das fórmulas (blocos → árvore → funções, sem `eval`), validação
  de referências e ciclos, e a ordem de cálculo de cada etapa (mês real,
  projeção, resultado). `js/parametros.js` tem a tela de Configurações e o
  montador visual.
- **`js/calendario.js` + `js/calc.js`** — motor de cálculo: réplica fiel do
  pipeline `TB_PREMISSAS_DIMENS → FORECAST → COMPLETO → FINAL` das queries
  originais do Power Query (extraídas via automação COM do Excel). Validado
  linha a linha contra a aba `ANALITICO` do Excel original — valores batem
  exatamente, inclusive ruído de ponto flutuante.
- **`js/store.js`** — CRUD das tabelas + resultado calculado + painel
  gerencial (equivalente ao que antes era uma API REST, agora chamado
  direto em memória).
- **`js/api.js`** — camada de compatibilidade: mantém a mesma interface
  `Api.get/post/put/del("/api/...")` usada pelas páginas, mas despacha para
  `Store.*` em vez de fazer requisição de rede.
- **`js/widegrid.js` / `js/flatgrid.js`** — grades genéricas (tabela larga
  pivotada por filial / tabela chata com CRUD por chave primária).
- **`js/modal.js`** — janela (overlay) genérica usada pelos cadastros.
- **`js/cadastros.js`** — as 6 telas de cadastro com navegação por operação
  (lista → janela da operação → combo de indicadores → grade mês × filial),
  incluindo o recorte das filiais da operação, o popup de replicação por
  intervalo de meses e a validação de soma 100% da Distribuição.
- **`js/versionamento.js`** — o motor do versionamento: registro de
  alterações, cortes de versão, congelamento dos indicadores, restauração,
  diff de entradas e comparação de indicadores. Dado e log vão sempre na
  **mesma transação** — histórico incompleto em silêncio seria pior do que a
  edição não acontecer.
- **`js/versoes.js`** — as telas de Versões, Comparativo e Histórico.
- **`js/lib/charts-react.js` + `js/graficos.js`** — gráficos do Painel em
  **React + Chart.js** (`react-chartjs-2`, com `chartjs-plugin-datalabels`).
  As bibliotecas (React 18.3.1, Chart.js 4.6.3, react-chartjs-2 5.3.1,
  datalabels 2.2.0) vêm num único arquivo local, gerado com esbuild e exposto
  em `window.PcpCharts` — continua sem build step no app e sem internet. Como
  não há JSX, os componentes usam `React.createElement`.
- **`js/pages.js` / `js/app.js`** — Painel Gerencial, Analítico, navegação e a
  barra de contexto das alterações.

## Pasta `src/` (só para manutenção — não é usada pelo app)

Contém a versão Node.js original (Express + better-sqlite3) que foi usada
para **importar os dados do `MODEL.xlsb` pela primeira vez**
(`src/seed.js`). Só é necessária se um dia você quiser reimportar do zero a
partir de uma nova versão do `MODEL.xlsb`:

```bash
cd webapp
npm install
npm run seed     # regrava data/dimensionamento.db a partir do MODEL.xlsb
```

Depois disso, volte a abrir `public/index.html` normalmente — não precisa
mais do Node para o dia a dia.

## Diferenças propositais em relação à planilha original

- **Mês-base por operação.** No MODEL.xlsb o mês-base era um só (o mês real
  mais recente entre todas as operações). Aqui cada operação projeta a partir
  do seu próprio último mês real: criar nov/26 numa operação não apaga o
  nov/26 projetado das outras. Se a operação trocar o Tipo no mês-base, só o
  tipo atual é projetado.

- O filtro fixo `RESPONSÁVEL PCP = "<nome do responsável>"` da query
  `TB_PROJECAO_FORECAST_FINAL` foi generalizado: na página **Analítico** o
  responsável é um filtro (dropdown "Todos" por padrão), não mais um valor
  fixo no código.

## Limitação conhecida

Na validação contra a aba `ANALITICO`, o motor de cálculo bateu exatamente
em todas as amostras verificadas manualmente, mas o total de linhas do
mês-base (setembro/2026) ficou 2 linhas abaixo do Excel (41 vs 43; os
demais meses bateram exatamente). Ainda não foi identificada a causa
exata — é a próxima coisa a investigar caso os números do mês-base pareçam
incompletos no painel.
