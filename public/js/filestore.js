// Abrir/criar/salvar o banco .sqlite como um ARQUIVO REAL no disco (File System
// Access API — Chrome/Edge). Sem esse suporte, cai num modo alternativo:
// autosave no IndexedDB do navegador + botão de download manual (como no Excel).
const FileStore = (() => {
  let fileHandle = null;
  let dirHandle = null;
  let filePath = null;
  let saveTimer = null;
  const SUPPORTS_FS_ACCESS = typeof window.showOpenFilePicker === 'function';
  const SUPPORTS_DIR_PICKER = typeof window.showDirectoryPicker === 'function';

  function idbOpen() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('pcp-dimensionamento', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function idbGet(key) {
    const db = await idbOpen();
    return new Promise((resolve, reject) => {
      const req = db.transaction('kv', 'readonly').objectStore('kv').get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function idbSet(key, val) {
    const db = await idbOpen();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function sanitizeName(nome) {
    // remove os acentos que o normalize('NFD') separou em marcas combinantes
    // (faixa Unicode U+0300–U+036F), sem depender de caracteres literais no código-fonte.
    const COMBINING_MARKS = new RegExp('[' + String.fromCharCode(0x0300) + '-' + String.fromCharCode(0x036f) + ']', 'g');
    return (nome || '')
      .normalize('NFD').replace(COMBINING_MARKS, '')
      .trim()
      .replace(/\s+/g, '_')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  // Pasta padrão dos seletores de Abrir/Criar: usa o próprio arquivo em uso
  // nesta sessão (se houver) ou o último arquivo aberto/criado (guardado no
  // IndexedDB por openPicker/createNewPicker) como referência de pasta —
  // assim o seletor abre direto na pasta onde o usuário já está trabalhando,
  // em vez de cair na pasta padrão genérica do navegador (Downloads/Documentos).
  async function directoryHint() {
    if (fileHandle) return fileHandle;
    try { return (await idbGet('last-handle')) || undefined; }
    catch { return undefined; }
  }

  // Chama um seletor (showOpenFilePicker/showSaveFilePicker) com startIn
  // apontando para a pasta de referência, se houver uma. Se o handle guardado
  // não for mais válido (arquivo movido/apagado), tenta de novo sem o hint
  // em vez de travar a abertura do seletor.
  async function pickComHint(pickerFn, opts) {
    const hint = await directoryHint();
    if (!hint) return pickerFn(opts);
    try {
      return await pickerFn({ ...opts, startIn: hint });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      return pickerFn(opts);
    }
  }

  // O navegador nunca revela o caminho absoluto de um arquivo no disco (é uma
  // restrição de segurança de todos os navegadores, não uma limitação nossa)
  // — só dá pra saber o nome do arquivo. O mais próximo que dá pra chegar é
  // pedir também a pasta (o usuário precisa confirmar numa segunda janela,
  // que já abre direto na pasta certa) e calcular o caminho RELATIVO a ela
  // com FileSystemDirectoryHandle.resolve(). Se o usuário cancelar essa
  // segunda janela, seguimos normalmente só com o nome do arquivo.
  async function relativePathFor(fh, { allowPrompt = true } = {}) {
    // Primeiro tenta em silêncio, sem popup: se já temos uma pasta com
    // permissão ainda válida (desta sessão ou salva de uma anterior) e o
    // arquivo está dentro dela, não precisa perguntar de novo.
    if (dirHandle) {
      try {
        if ((await dirHandle.queryPermission({ mode: 'read' })) === 'granted') {
          const parts = await dirHandle.resolve(fh);
          if (parts) return [dirHandle.name, ...parts].join('/');
        }
      } catch { /* pasta guardada não é mais válida — cai para perguntar de novo abaixo */ }
    }
    // showDirectoryPicker exige um gesto do usuário — não pode ser chamado
    // numa reabertura automática (tryReopenLast), só em ações explícitas
    // (Abrir/Criar), senão o navegador rejeita ou mostra um popup indesejado.
    if (!allowPrompt || !SUPPORTS_DIR_PICKER) return null;
    try {
      const dir = await window.showDirectoryPicker({ id: 'pcp-db-folder', mode: 'read', startIn: fh });
      const parts = await dir.resolve(fh);
      if (!parts) return null; // pasta escolhida não contém esse arquivo
      dirHandle = dir;
      await idbSet('last-dir-handle', dir);
      return [dir.name, ...parts].join('/');
    } catch {
      return null; // usuário cancelou a janela da pasta — segue só com o nome do arquivo
    }
  }

  function todayYYYYMMDD() {
    const d = new Date();
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  }

  function setStatus(msg, isError, iconName) {
    const el = document.getElementById('save-status');
    if (!el) return;
    const icon = Icon(iconName || (isError ? 'circle-alert' : 'check'));
    el.innerHTML = icon + '<span>' + msg.replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])) + '</span>';
    el.classList.toggle('error', !!isError);
  }

  function limparStatus() {
    const el = document.getElementById('save-status');
    if (el) { el.innerHTML = ''; el.classList.remove('error'); }
  }

  async function writeToHandle(handle, bytes) {
    const writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
  }

  // ---------------------------------------------------------------
  // Arquivo compartilhado (unidade de rede): uma pessoa edita por vez.
  //
  // O banco inteiro vive na memória do navegador e é regravado inteiro a cada
  // salvamento — se duas pessoas editassem juntas, quem salvasse por último
  // apagaria o trabalho da outra. Por isso:
  //  1. Trava de edição gravada DENTRO do próprio banco (tb_trava_edicao):
  //     quem abre e encontra a trava de outra pessoa entra só para leitura.
  //     Quem edita renova a trava ("batida") a cada salvamento e a cada
  //     BATIDA_MS; trava sem batida há ABANDONO_MS conta como abandonada.
  //  2. Gravação condicional: antes de gravar, confere se o arquivo ainda é o
  //     mesmo que lemos/gravamos por último (data de modificação + tamanho).
  //     Se outra pessoa gravou no meio, não sobrescreve: guarda as alterações
  //     neste navegador, passa para leitura e avisa (tratarConflito).
  // A trava não usa um arquivo ao lado do banco porque o navegador só dá
  // acesso ao arquivo escolhido, não à pasta.
  // ---------------------------------------------------------------
  const BATIDA_MS = 3 * 60 * 1000;
  const ABANDONO_MS = 10 * 60 * 1000;
  const sessao = Math.random().toString(36).slice(2) + Date.now().toString(36);
  let modo = null;          // null (sem arquivo), 'edicao' ou 'leitura'
  let assinatura = null;    // { mod, size } do arquivo como lido/gravado por nós
  let travaAlheia = null;   // trava de outra pessoa (modo leitura)
  let conflito = null;      // { usuario, em } quando outra pessoa gravou durante a nossa edição
  let batidaTimer = null;
  let suspenso = false;     // abrindo/recarregando: não grava nada ainda
  let fila = Promise.resolve();

  function enfileirar(fn) {
    fila = fila.catch(() => {}).then(fn);
    return fila;
  }

  function navegadorId() {
    try {
      let id = localStorage.getItem('pcp.navegador');
      if (!id) { id = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('pcp.navegador', id); }
      return id;
    } catch { return sessao; }
  }

  function usuarioAtual() {
    try {
      const c = typeof Versionamento !== 'undefined' && Versionamento.getContexto();
      if (c && c.autor && c.autor.trim()) return c.autor.trim();
    } catch { /* banco ainda não aberto */ }
    return '';
  }

  function garantirTabelaTrava() {
    DB.exec('CREATE TABLE IF NOT EXISTS tb_trava_edicao (id INTEGER PRIMARY KEY CHECK (id = 1), sessao TEXT, navegador TEXT, usuario TEXT, desde TEXT, batida TEXT)');
  }
  function lerTrava() {
    garantirTabelaTrava();
    return DB.prepare('SELECT * FROM tb_trava_edicao WHERE id = 1').get() || null;
  }
  function gravarTrava(t) {
    garantirTabelaTrava();
    if (!t) { DB.prepare('DELETE FROM tb_trava_edicao WHERE id = 1').run(); return; }
    DB.prepare('INSERT OR REPLACE INTO tb_trava_edicao (id, sessao, navegador, usuario, desde, batida) VALUES (1, ?, ?, ?, ?, ?)')
      .run(t.sessao, t.navegador, t.usuario || '', t.desde, t.batida);
  }
  function travaAtiva(t) {
    if (!t || !t.sessao || !t.batida) return false;
    const idade = Date.now() - Date.parse(t.batida);
    return Number.isFinite(idade) && idade < ABANDONO_MS;
  }
  function renovarTrava() {
    const t = lerTrava();
    const agora = new Date().toISOString();
    gravarTrava({
      sessao, navegador: navegadorId(), usuario: usuarioAtual(),
      desde: t && t.sessao === sessao ? t.desde : agora, batida: agora,
    });
  }

  function emitir() {
    window.dispatchEvent(new CustomEvent('pcp:modo-arquivo', { detail: estado() }));
  }
  function estado() {
    return { modo, trava: travaAlheia, conflito, arquivo: fileHandle ? fileHandle.name : null };
  }

  function pararBatida() { clearInterval(batidaTimer); batidaTimer = null; }
  function iniciarBatida() {
    pararBatida();
    batidaTimer = setInterval(() => { if (modo === 'edicao' && !saveTimer) enfileirar(salvarAgora); }, BATIDA_MS);
  }

  // Grava só se o arquivo no disco ainda é o que conhecemos.
  async function gravarArquivo(bytes) {
    const atual = await fileHandle.getFile();
    if (assinatura && (atual.lastModified !== assinatura.mod || atual.size !== assinatura.size)) {
      const err = new Error('O arquivo foi alterado por outra pessoa.');
      err.conflito = true;
      err.file = atual;
      throw err;
    }
    await writeToHandle(fileHandle, bytes);
    const depois = await fileHandle.getFile();
    assinatura = { mod: depois.lastModified, size: depois.size };
  }

  // Lê a trava gravada num arquivo sem trocar o banco em uso.
  async function travaDoArquivo(file) {
    try {
      const outro = await Engine.abrirTemporario(new Uint8Array(await file.arrayBuffer()));
      try {
        const tem = outro.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tb_trava_edicao'").get();
        return tem ? (outro.prepare('SELECT * FROM tb_trava_edicao WHERE id = 1').get() || null) : null;
      } finally { outro.close(); }
    } catch { return null; }
  }

  async function tratarConflito(bytes, file) {
    try { await idbSet('autosave-bytes', bytes); } catch { /* segue: o botão de baixar ainda tem os dados em memória */ }
    const t = await travaDoArquivo(file);
    modo = 'leitura';
    pararBatida();
    travaAlheia = t && t.sessao !== sessao ? t : null;
    conflito = { usuario: travaAlheia ? travaAlheia.usuario : '', em: new Date(file.lastModified).toISOString() };
    setStatus('Não gravado: o arquivo foi alterado por outra pessoa', true);
    emitir();
  }

  async function salvarAgora() {
    if (suspenso || !fileHandle || modo !== 'edicao') return;
    renovarTrava();
    const bytes = Engine.exportBytes();
    try {
      await gravarArquivo(bytes);
      setStatus('Salvo em ' + fileHandle.name, false);
    } catch (e) {
      if (e.conflito) return tratarConflito(bytes, e.file);
      throw e;
    }
  }

  // Abriu (ou recarregou) o arquivo: decide se edita ou só lê.
  async function decidirModo({ forcar = false } = {}) {
    const t = lerTrava();
    conflito = null;
    if (!forcar && travaAtiva(t) && t.navegador !== navegadorId()) {
      modo = 'leitura';
      travaAlheia = t;
      pararBatida();
      limparStatus(); // o botão "Somente leitura" ao lado já diz tudo
      emitir();
      return false;
    }
    modo = 'edicao';
    travaAlheia = null;
    try {
      await salvarAgora();
    } catch (e) {
      setStatus('Não foi possível gravar em ' + fileHandle.name + ' (' + e.message + ')', true);
    }
    if (modo === 'edicao') iniciarBatida();
    emitir();
    return modo === 'edicao';
  }

  async function lerDoArquivo() {
    const file = await fileHandle.getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    suspenso = true;
    try { await Engine.openFromBytes(bytes); } finally { suspenso = false; }
    assinatura = { mod: file.lastModified, size: file.size };
    return file;
  }

  async function doAutosave() {
    saveTimer = null;
    if (suspenso) return;
    if (fileHandle && modo === 'leitura') {
      limparStatus();
      return;
    }
    const bytes = Engine.exportBytes();
    if (fileHandle) {
      try {
        if (modo === 'edicao') {
          await salvarAgora();
          return;
        }
        await writeToHandle(fileHandle, bytes);
        setStatus('Salvo em ' + fileHandle.name, false);
        return;
      } catch (e) {
        // Salvar direto no arquivo pode falhar por motivos passageiros (rede
        // instável, arquivo do OneDrive ainda "só na nuvem"/sincronizando,
        // arquivo aberto por outro programa etc.) — não pode arriscar perder
        // a edição do usuário por causa disso. Cai para o backup neste
        // navegador (rede de segurança) e avisa; a próxima edição tenta
        // salvar no arquivo de novo automaticamente.
        console.warn('Falha ao salvar direto no arquivo — guardando neste navegador como rede de segurança:', e);
        try {
          await idbSet('autosave-bytes', bytes);
          setStatus('Não foi possível salvar em ' + fileHandle.name + ' agora (' + e.message + ') — guardado neste navegador. Use "⬇ Backup" para não perder a edição.', true);
        } catch (e2) {
          setStatus('Erro ao salvar: ' + e.message, true);
        }
        return;
      }
    }
    try {
      await idbSet('autosave-bytes', bytes);
      setStatus('Salvo automaticamente neste navegador', false);
    } catch (e) {
      setStatus('Erro ao salvar: ' + e.message, true);
    }
  }

  function scheduleAutosave() {
    setStatus('Salvando…', false, 'loader-circle');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => enfileirar(doAutosave), 500);
  }

  window.onDbChanged = scheduleAutosave;

  // Ao fechar a aba, tenta liberar a trava (melhor esforço: a gravação do
  // navegador é atômica, então ou termina ou não acontece). Se não der tempo,
  // a trava vence sozinha depois de ABANDONO_MS.
  window.addEventListener('pagehide', () => {
    if (modo !== 'edicao' || !fileHandle) return;
    try {
      gravarTrava(null);
      gravarArquivo(Engine.exportBytes()).catch(() => {});
    } catch { /* fechando */ }
  });

  return {
    supportsFsAccess: SUPPORTS_FS_ACCESS,

    // --- trava de edição ---
    estado,
    somenteLeitura() { return modo === 'leitura'; },
    motivoLeitura() {
      if (conflito) return 'Somente leitura: o arquivo foi alterado por outra pessoa enquanto você editava. Use "Atualizar dados".';
      if (travaAlheia) return `Somente leitura: ${travaAlheia.usuario || 'outra pessoa'} está editando este arquivo. Use "Tentar editar" quando a edição for liberada.`;
      return 'Somente leitura: clique em "Tentar editar" para editar este arquivo.';
    },
    // Relê o arquivo do disco. editar: tenta pegar a edição (se estiver livre);
    // forcar: assume mesmo com a trava de outra pessoa.
    async recarregar({ editar = false, forcar = false } = {}) {
      if (!fileHandle) return estado();
      clearTimeout(saveTimer); saveTimer = null;
      await enfileirar(async () => {
        pararBatida();
        await lerDoArquivo();
        const t = lerTrava();
        if (editar || forcar) {
          await decidirModo({ forcar });
        } else {
          travaAlheia = travaAtiva(t) && t.sessao !== sessao ? t : null;
          conflito = null;
          if (modo !== 'edicao') { modo = 'leitura'; limparStatus(); }
          else iniciarBatida();
          emitir();
        }
      });
      return estado();
    },
    // Grava o que estiver pendente, tira a trava e passa para leitura.
    async liberarEdicao() {
      if (!fileHandle || modo !== 'edicao') return estado();
      clearTimeout(saveTimer); saveTimer = null;
      await enfileirar(async () => {
        pararBatida();
        gravarTrava(null);
        const bytes = Engine.exportBytes();
        try {
          await gravarArquivo(bytes);
          modo = 'leitura';
          travaAlheia = null;
          limparStatus();
          emitir();
        } catch (e) {
          if (e.conflito) return tratarConflito(bytes, e.file);
          throw e;
        }
      });
      return estado();
    },

    async openPicker() {
      // "id" faz o navegador lembrar sozinho a última pasta usada para esse
      // fluxo específico e já abrir o seletor nela da próxima vez; "startIn"
      // (via pickComHint) reforça isso apontando pro último arquivo usado —
      // cobre inclusive a primeira vez que o navegador ainda não tem nada
      // lembrado para esse "id".
      const [handle] = await pickComHint((o) => window.showOpenFilePicker(o), {
        id: 'pcp-db',
        types: [{ description: 'Banco de dados SQLite', accept: { 'application/octet-stream': ['.sqlite', '.db'] } }],
      });
      const file = await handle.getFile();
      const bytes = new Uint8Array(await file.arrayBuffer());
      suspenso = true;
      try { await Engine.openFromBytes(bytes); } finally { suspenso = false; }

      // Em alguns navegadores/contextos (política corporativa, página aberta
      // dentro de um visualizador embutido como Teams/Outlook/SharePoint, um
      // navegador diferente de Chrome/Edge, etc.) o pedido de permissão de
      // escrita é recusado pelo próprio navegador — "Not allowed to request
      // permissions in this context" — mesmo o seletor de arquivo tendo
      // funcionado normalmente. Nesse caso não travamos a abertura: caímos no
      // mesmo modo alternativo usado por navegadores sem suporte à File
      // System Access API (autosave neste navegador + backup manual).
      let podeEscrever = false;
      try {
        podeEscrever = (await handle.queryPermission({ mode: 'readwrite' })) === 'granted';
        if (!podeEscrever) podeEscrever = (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
      } catch (e) {
        console.warn('Não foi possível obter permissão de escrita no arquivo — seguindo em modo leitura:', e);
      }

      if (podeEscrever) {
        fileHandle = handle;
        assinatura = { mod: file.lastModified, size: file.size };
        await idbSet('last-handle', handle);
        filePath = await relativePathFor(handle);
        await decidirModo();
      } else {
        fileHandle = null;
        modo = null;
        toast('Este navegador não permitiu salvar direto em "' + file.name + '". As alterações serão salvas neste navegador — use "⬇ Backup" para exportar.', true);
      }
      return file.name;
    },

    async createNewPicker() {
      const handle = await pickComHint((o) => window.showSaveFilePicker(o), {
        id: 'pcp-db',
        suggestedName: 'dimensionamento.sqlite',
        types: [{ description: 'Banco de dados SQLite', accept: { 'application/octet-stream': ['.sqlite'] } }],
      });
      await Engine.createEmpty();
      fileHandle = handle;
      assinatura = null;
      await decidirModo({ forcar: true });
      await idbSet('last-handle', handle);
      filePath = await relativePathFor(handle);
      return handle.name;
    },

    async tryReopenLast() {
      let handle;
      try { handle = await idbGet('last-handle'); } catch { return null; }
      if (!handle) return null;
      try {
        let perm = await handle.queryPermission({ mode: 'readwrite' });
        if (perm !== 'granted') perm = await handle.requestPermission({ mode: 'readwrite' });
        if (perm !== 'granted') return null;
        fileHandle = handle;
        const file = await lerDoArquivo();
        await decidirModo();
        // Reabertura automática, sem gesto do usuário — não dá pra abrir uma
        // janela de seleção de pasta aqui. Só tenta em silêncio, usando uma
        // pasta já concedida (guardada) e ainda com permissão válida.
        try { dirHandle = await idbGet('last-dir-handle'); } catch { dirHandle = null; }
        filePath = await relativePathFor(handle, { allowPrompt: false });
        return file.name;
      } catch {
        fileHandle = null;
        modo = null;
        return null;
      }
    },

    async openFromInputFile(fileObj) {
      const bytes = new Uint8Array(await fileObj.arrayBuffer());
      await Engine.openFromBytes(bytes);
      fileHandle = null;
      dirHandle = null;
      filePath = null;
      modo = null;
    },

    async createEmptyFallback() {
      await Engine.createEmpty();
      fileHandle = null;
      dirHandle = null;
      filePath = null;
      modo = null;
    },

    async tryResumeAutosave() {
      let bytes;
      try { bytes = await idbGet('autosave-bytes'); } catch { return false; }
      if (!bytes) return false;
      await Engine.openFromBytes(bytes);
      return true;
    },

    hasFileHandle() { return !!fileHandle; },
    currentFileName() { return fileHandle ? fileHandle.name : null; },
    // Caminho relativo à pasta escolhida pelo usuário (ex.: "ORCAMENTO_2027/
    // dimensionamento.sqlite") — nunca o caminho absoluto do Windows, que o
    // navegador não expõe para nenhum site por segurança. null quando o
    // usuário não confirmou (ou cancelou) a janela de seleção de pasta.
    currentFilePath() { return filePath; },

    forget() {
      clearTimeout(saveTimer); saveTimer = null;
      pararBatida();
      fileHandle = null;
      dirHandle = null;
      filePath = null;
      modo = null;
      assinatura = null;
      travaAlheia = null;
      conflito = null;
    },

    // "Publicar Orçamento": salva uma cópia nomeada (não altera o arquivo de
    // trabalho atual nem o autosave) — nome + data no formato YYYYMMDD.
    async publish(nomeBase) {
      const safe = sanitizeName(nomeBase) || 'orcamento';
      const filename = `${safe}_${todayYYYYMMDD()}.sqlite`;
      const bytes = Engine.exportBytes();
      if (SUPPORTS_FS_ACCESS) {
        const handle = await window.showSaveFilePicker({
          id: 'pcp-db-publish',
          suggestedName: filename,
          types: [{ description: 'Banco de dados SQLite', accept: { 'application/octet-stream': ['.sqlite'] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(bytes);
        await writable.close();
        return handle.name;
      }
      const blob = new Blob([bytes], { type: 'application/octet-stream' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      return filename;
    },

    downloadBackup(filename) {
      const bytes = Engine.exportBytes();
      const blob = new Blob([bytes], { type: 'application/octet-stream' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename || 'dimensionamento.sqlite';
      a.click();
    },
  };
})();
