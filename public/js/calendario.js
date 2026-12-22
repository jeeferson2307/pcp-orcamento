// Réplica exata da função M `FnCalendario` (algoritmo de Gauss/Meeus para a Páscoa
// + feriados nacionais fixos/móveis + agregação por mês).
// Todas as datas são tratadas em UTC para não sofrer deslocamento de fuso horário.
// (Versão para navegador — idêntica a src/calendario.js, sem module.exports)

function pascoa(ano) {
  const a = ano % 19;
  const b = Math.floor(ano / 100);
  const c = ano % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mesPascoa = Math.floor((h + l - 7 * m + 114) / 31);
  const diaPascoa = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(ano, mesPascoa - 1, diaPascoa);
}

function addDays(ms, days) {
  return ms + days * 86400000;
}

function feriadosNacionais(ano) {
  const p = pascoa(ano);
  return [
    Date.UTC(ano, 0, 1),
    addDays(p, -48),
    addDays(p, -47),
    addDays(p, -2),
    Date.UTC(ano, 3, 21),
    Date.UTC(ano, 4, 1),
    addDays(p, 60),
    Date.UTC(ano, 8, 7),
    Date.UTC(ano, 9, 12),
    Date.UTC(ano, 10, 2),
    Date.UTC(ano, 10, 15),
    Date.UTC(ano, 10, 20),
    Date.UTC(ano, 11, 25),
  ];
}

function fmtMes(ms) {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}-01`;
}

function fnCalendarioMensal(ano, pesoFeriadoNacional = 0.5) {
  const feriados = new Set(feriadosNacionais(ano));
  const inicio = Date.UTC(ano, 0, 1);
  const fim = Date.UTC(ano, 11, 31);
  const meses = new Map();

  for (let t = inicio; t <= fim; t = addDays(t, 1)) {
    const mesKey = fmtMes(t);
    if (!meses.has(mesKey)) meses.set(mesKey, { diaUtil: 0, sabado: 0, domingo: 0, feriados: 0 });
    const dow = new Date(t).getUTCDay();
    const diaSemana = (dow + 6) % 7;
    const bucket = meses.get(mesKey);
    if (feriados.has(t)) bucket.feriados++;
    else if (diaSemana <= 4) bucket.diaUtil++;
    else if (diaSemana === 5) bucket.sabado++;
    else bucket.domingo++;
  }

  for (const bucket of meses.values()) {
    bucket.faturamento5x2 = bucket.diaUtil;
    bucket.faturamento6x1 = bucket.diaUtil + ((bucket.sabado + bucket.domingo + bucket.feriados) * pesoFeriadoNacional);
  }
  return meses;
}

// ===================================================================
// Contratações Adicionais por turma de treinamento.
//
// Uma turma = operação x filial, data de início, duração (dias corridos ou
// dias úteis), dias úteis por semana (5 = seg-sex, 6 = seg-sáb) e agentes.
// Em cada mês tocado pelo período, a turma soma
//     agentes × (dias úteis do período no mês ÷ dias úteis do mês)
// — o mês inteiro em treinamento vale os agentes cheios. Feriados nacionais
// não contam como dia útil (mesmo calendário do Faturamento).
// ===================================================================
const Turmas = (() => {
  const DIA = 86400000;
  const MAX_DIAS = 730;
  const feriadosCache = new Map();
  function feriadosDoAno(ano) {
    if (!feriadosCache.has(ano)) feriadosCache.set(ano, new Set(feriadosNacionais(ano)));
    return feriadosCache.get(ano);
  }

  function parseData(s) {
    const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return new Date(t).getUTCDate() === Number(m[3]) ? t : null;
  }
  const isoData = (t) => new Date(t).toISOString().slice(0, 10);

  function diaUtil(t, escala) {
    const d = new Date(t);
    const dow = d.getUTCDay();
    if (dow === 0) return false;
    if (dow === 6 && escala !== 6) return false;
    return !feriadosDoAno(d.getUTCFullYear()).has(t);
  }

  const diasMesCache = new Map();
  function diasUteisDoMes(mes, escala) {
    const k = `${mes}|${escala}`;
    if (!diasMesCache.has(k)) {
      const m0 = Number(mes.slice(5, 7)) - 1;
      let n = 0;
      for (let t = Date.UTC(Number(mes.slice(0, 4)), m0, 1); new Date(t).getUTCMonth() === m0; t += DIA) {
        if (diaUtil(t, escala)) n++;
      }
      diasMesCache.set(k, n);
    }
    return diasMesCache.get(k);
  }

  // { inicio, fim, escala, meses: [{ mes, dias, diasMes, fracao, valor }] }
  function distribuir(turma) {
    const ini = parseData(turma && turma.data_inicio);
    const dias = Math.floor(Number(turma && turma.dias));
    const escala = Number(turma && turma.escala) === 6 ? 6 : 5;
    const agentes = Number(turma && turma.agentes) || 0;
    if (ini == null || !(dias > 0)) return { inicio: null, fim: null, escala, meses: [] };
    const n = Math.min(dias, MAX_DIAS);
    let fim;
    if (turma.contagem === 'uteis') {
      let contados = 0;
      fim = ini;
      for (let t = ini, guarda = 0; guarda < MAX_DIAS * 3; t += DIA, guarda++) {
        if (diaUtil(t, escala) && ++contados === n) { fim = t; break; }
        fim = t;
      }
    } else {
      fim = ini + (n - 1) * DIA;
    }
    const porMes = new Map();
    for (let t = ini; t <= fim; t += DIA) {
      if (!diaUtil(t, escala)) continue;
      const mes = fmtMes(t);
      porMes.set(mes, (porMes.get(mes) || 0) + 1);
    }
    const meses = [...porMes].map(([mes, d]) => {
      const diasMes = diasUteisDoMes(mes, escala);
      const fracao = diasMes ? Math.min(d / diasMes, 1) : 0;
      return { mes, dias: d, diasMes, fracao, valor: agentes * fracao };
    });
    return { inicio: isoData(ini), fim: isoData(fim), escala, meses };
  }

  // Soma das turmas por chave do motor (referência x operação x filial).
  function mensal(turmas, chave) {
    const out = new Map();
    for (const t of turmas) {
      for (const m of distribuir(t).meses) {
        const k = chave(m.mes, t.nom_operacao, t.unidade);
        const atual = out.get(k) || { valor: 0, turmas: 0 };
        atual.valor += m.valor;
        atual.turmas++;
        out.set(k, atual);
      }
    }
    return out;
  }

  return { distribuir, mensal, parseData, diaUtil, diasUteisDoMes, MAX_DIAS };
})();
