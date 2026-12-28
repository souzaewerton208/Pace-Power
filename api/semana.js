// Geração automática da semana nova no domingo às 19h (Fortaleza), mesmo que ninguém abra o app no domingo.
// Durante a semana, sempre que o app é aberto, ele deixa na nuvem o pedido completo da semana (pedido-semana/v2-<id>),
// montado com o histórico, os registros e as corridas da planilha. A Vercel chama este endereço nos
// horários do vercel.json (com o CRON_SECRET); se a semana nova ainda não existe, ele manda o pedido ao
// Gemini, valida a resposta e salva a semana para os dois. O primeiro celular que abrir confere o tempo
// real (KPI) e guarda os aprendizados. Se faltar o pedido ou a IA falhar, avisa para abrir o app, que
// monta sozinho (a geração no celular continua como reserva).
const { ajudantes } = require("./lembretes");
const R = require("../regras.js"); // regras dos treinos: fonte única, a mesma do app
const { tokenGoogle, ler, listar, vapid, notificar, hojeBR, diasEntre, agoraBR, BASE, gravar, situacao } = ajudantes;

const addDias = (id, n) => { const d = new Date(id + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// grava um documento inteiro no Firestore (como o setDoc do app), convertendo o JSON para o formato da API
function enc(v, dentroDeLista) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) {
    // o Firestore não aceita lista dentro de lista: vira texto
    if (dentroDeLista) return { stringValue: v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(", ") };
    return { arrayValue: v.length ? { values: v.map((x) => enc(x, true)) } : {} };
  }
  if (typeof v === "object") {
    const fields = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) fields[k] = enc(x, false);
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}
async function gravarDoc(caminho, obj) {
  const r = await fetch(BASE + "/" + caminho, {
    method: "PATCH",
    headers: { Authorization: "Bearer " + (await tokenGoogle()), "Content-Type": "application/json" },
    body: JSON.stringify({ fields: enc(obj, false).mapValue.fields })
  });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error("Firestore " + r.status + ": " + ((j.error && j.error.message) || "")); }
}

async function avisarTodos(titulo, texto) {
  if (!vapid()) return 0;
  let n = 0;
  for (const item of await listar("push")) {
    if (!item || !item.sub || !item.sub.endpoint || item.ativo === false) continue;
    if (await notificar(item, { title: titulo, body: texto, tag: "pp-semana", url: "/" })) n++;
  }
  return n;
}

// mesmos modelos e reservas do /api/gemini
const MODELOS = (process.env.GEMINI_MODEL || "gemini-3.6-flash,gemini-3.5-flash,gemini-3.1-flash-lite").split(",").map((s) => s.trim()).filter(Boolean);
async function gemini(prompt, ate) {
  const KEY = process.env.GEMINI_API_KEY;
  if (!KEY) throw new Error("GEMINI_API_KEY ausente");
  const body = JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", maxOutputTokens: 65536 } });
  let ultimo = "sem resposta";
  for (let volta = 0; volta < 2; volta++) {
    for (const modelo of MODELOS) {
      if (Date.now() > ate) throw new Error("tempo esgotado (" + ultimo + ")");
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
          method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": KEY }, body,
          signal: AbortSignal.timeout(Math.max(5000, Math.min(130000, ate - Date.now()))) // um modelo travado não gasta o tempo todo
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { ultimo = modelo + " " + r.status; continue; }
        const txt = (((j.candidates || [])[0] || {}).content || {}).parts || [];
        const t = txt.filter((p) => p && typeof p.text === "string" && !p.thought).map((p) => p.text).join("").trim()
          .replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
        return JSON.parse(t);
      } catch (e) { ultimo = modelo + ": " + e.message; }
    }
  }
  throw new Error(ultimo);
}

// mesma conferência do app: 7 dias, cada um com o treino do power e as opções a e b da pace
const okS = (s) => {
  if (!(s && typeof s.titulo === "string" && Array.isArray(s.blocos) && Array.isArray(s.zonas) && s.zonas.length === 5 && s.blocos.every((b) => b && typeof b === "object"))) return false;
  s.zonas = s.zonas.map((n) => parseFloat(n) || 0);
  ["min", "rpe", "km"].forEach((k) => { if (s[k] !== undefined) s[k] = parseFloat(s[k]) || 0; });
  s.blocos.forEach((b) => { if (!Array.isArray(b.itens)) b.itens = []; });
  return true;
};
const okR = (r) => r === null || r === undefined || (typeof r.titulo === "string" && Array.isArray(r.passos) && Array.isArray(r.zonas) && r.zonas.length === 5);
const valida = (w) => w && Array.isArray(w.dias) && w.dias.length === 7 && w.dias.every((d) => d && okS(d.power) && d.pace && okS(d.pace.a) && okS(d.pace.b) && okR(d.pace.corrida));

// o que ficou fora das regras (regras.js), mais o domingo repetido
const DIAS = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];
function foraDaFaixa(w, atual) {
  const out = w.dias.flatMap((d, i) => [
    ...R.problemas(d.power, "power", i).map((p) => `${DIAS[i]} (power): ${p}`),
    ...["a", "b"].flatMap((o) => R.problemas(d.pace[o], "pace", i).map((p) => `${DIAS[i]} opção ${o} (pace): ${p}`))]);
  const sig = (s) => (s ? (s.titulo || "") + "|" + (s.blocos || []).flatMap((b) => (b.itens || []).map((x) => (x && x.t) || "")).join(";") : "");
  const dom = w.dias[6], ant = atual && Array.isArray(atual.dias) && atual.dias[6];
  if (dom && ant) {
    const velhos = [ant.power, ant.pace && ant.pace.a, ant.pace && ant.pace.b].map(sig);
    if ([dom.power, dom.pace.a, dom.pace.b].some((s) => s && velhos.includes(sig(s)))) out.push("Domingo: igual ao domingo da semana atual (monte um domingo regenerativo novo, com outros exercícios)");
  }
  return out;
}

async function porNaLista(plano, w) {
  const lista = await ler("semanas_lista/v2").catch(() => null);
  const L = ((lista && Array.isArray(lista.list)) ? lista.list : []).filter((x) => x && x.id && x.id !== w.id && x.id !== plano.id);
  L.push({ id: plano.id, nome: plano.nome || "" }, { id: w.id, nome: w.nome || "" });
  L.sort((a, b) => a.id.localeCompare(b.id));
  await gravarDoc("semanas_lista/v2", { list: L });
}

async function gerarSemana() {
  const inicio = Date.now(), ate = inicio + 240000; // cabe no limite de tempo da Vercel
  const plano = await ler("plano/v2");
  if (!plano || !plano.id || !Array.isArray(plano.dias)) return { motivo: "sem plano" };
  const prox = addDias(plano.id, 7);
  const i = diasEntre(plano.id, hojeBR());
  if (i < 6 || (i === 6 && agoraBR() < 19 * 60 - 15)) return { motivo: "ainda não é domingo 19h", plano: plano.id };
  if (i > 8) return { motivo: "plano parado há mais de uma semana: gere no app", plano: plano.id };
  const ja = await ler("semanas/v2-" + prox);
  if (ja && ja.id === prox && valida(ja)) {
    // uma tentativa anterior salvou a semana mas parou antes de abrir ela no app
    await gravarDoc("plano/v2", ja); await porNaLista(plano, ja);
    return { ok: true, motivo: "semana já existia: aberta no app", prox };
  }
  const trava = await ler("gerando/v2-" + prox);
  if (trava && Date.now() - (+trava.t || 0) < 10 * 60e3) return { motivo: "um celular está gerando agora", prox };
  const ped = await ler("pedido-semana/v2-" + prox);
  if (!ped || !ped.prompt) {
    const n = await avisarTodos("Semana nova", "Abra o app para montar a semana nova: ele monta sozinho em 1 a 2 minutos.");
    return { motivo: "sem pedido guardado (ninguém abriu o app de sexta a domingo)", avisados: n, prox };
  }
  await gravarDoc("gerando/v2-" + prox, { t: Date.now(), por: "servidor" });
  // se a função for cortada no meio, fica o início sem o fim: a tela Situação do app mostra
  await gravar("situacao/v2", { semana_ini: Date.now() }).catch(() => {});
  let w = null, erro = "", fora = [];
  // a IA às vezes esquece o domingo: entra o da semana que termina, e a correção abaixo pede um novo
  const completa = (r) => { if (r && Array.isArray(r.dias) && r.dias.length === 6) r.dias.push(JSON.parse(JSON.stringify(plano.dias[6]))); return r; };
  for (let tentativa = 0; tentativa < 2 && !w && Date.now() < ate - 30000; tentativa++) {
    try { const r = completa(await gemini(ped.prompt, ate)); if (valida(r)) w = r; else erro = "formato inesperado"; }
    catch (e) { erro = e.message; }
  }
  if (!w) {
    await gravarDoc("gerando/v2-" + prox, { t: 0 }).catch(() => {});
    const n = await avisarTodos("Semana nova", "Não deu para montar a semana nova sozinho agora. Abra o app: ele tenta de novo em 1 a 2 minutos.");
    return { motivo: "IA falhou: " + erro, avisados: n, prox };
  }
  // deixa a semana pronta para gravar
  const arruma = (x) => {
    x.id = prox; x.nome = "Semana " + (+ped.n || 0);
    // tempo, blocos, aquecimento, fase e corridas só da planilha: garantidos aqui, sem depender da IA
    R.aplicarSemana(x, { n: +ped.n || 0, corridas: Array.isArray(ped.corridas) ? ped.corridas : ped.semCorridas ? Array(7).fill("") : null });
    x.srv = true; // o primeiro celular que abrir confere o tempo real e guarda os aprendizados
    return x;
  };
  fora = foraDaFaixa(w, plano);
  arruma(w);
  // um celular pode ter montado a semana enquanto a IA pensava: vale a que já está lá
  const agora = await ler("plano/v2");
  if (agora && agora.id >= prox) return { motivo: "um celular já montou a semana", prox };
  // grava e avisa JÁ: se a função for cortada na correção, a semana existe do mesmo jeito
  await gravarDoc("semanas/v2-" + plano.id, plano);
  await gravarDoc("semanas/v2-" + prox, w);
  await gravarDoc("plano/v2", w);
  await porNaLista(plano, w);
  await gravarDoc("gerando/v2-" + prox, { t: 0, feito: Date.now(), por: "servidor" });
  const n = await avisarTodos("Semana nova pronta", `${w.nome} já está no app: confira os treinos de vocês.${ped.semCorridas ? " Quando a planilha de corrida chegar, envie os prints em Nova semana." : ""}`);
  // tempo real e estrutura fora das regras: pede a correção uma vez (como o app), se ainda der tempo
  if (fora.length && Date.now() < ate - 60000) {
    try {
      const r2 = completa(await gemini(ped.prompt + R.correcaoIA(fora), ate));
      if (valida(r2)) {
        const f2 = foraDaFaixa(r2, plano), p = await ler("plano/v2");
        // só troca se ninguém abriu a semana ainda (o app tira a marca "srv" ao abrir)
        if (f2.length <= fora.length && p && p.id === prox && p.srv) { arruma(r2); await gravarDoc("semanas/v2-" + prox, r2); await gravarDoc("plano/v2", r2); fora = f2; }
      }
    } catch (e) { /* fica com a primeira versão */ }
  }
  return { ok: true, prox, nome: w.nome, segundos: Math.round((Date.now() - inicio) / 1000), foraDasRegras: fora, avisados: n };
}

module.exports = async (req, res) => {
  const q = req.query || {};
  if (req.method === "GET" && q.tipo === "gerar") {
    const seg = process.env.CRON_SECRET;
    if (!seg || req.headers.authorization !== "Bearer " + seg) return res.status(401).json({ error: "Não autorizado" });
    try { const r = await gerarSemana(); console.log("semana: " + JSON.stringify(r)); if (r.motivo !== "ainda não é domingo 19h") await situacao("semana", r.ok || /celular/.test(r.motivo || ""), r.ok ? `${r.nome || r.prox} pronta` : r.motivo); return res.json(r); }
    catch (e) { console.log("semana falhou: " + e.message); await situacao("semana", false, e.message); return res.status(500).json({ error: e.message }); }
  }
  return res.status(405).json({ error: "Método não permitido" });
};
