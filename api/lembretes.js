// Lembretes no celular (notificações push), inclusive no iPhone com o app na tela inicial.
// - De manhã (~6h): o treino do dia de cada um e o lembrete da prontidão.
// - À noite (~20h): o que ainda falta registrar no dia (treino feito, dieta).
// A Vercel chama este endereço sozinha nos horários do vercel.json (com o CRON_SECRET).
// Variáveis na Vercel: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, CRON_SECRET e FIREBASE_SERVICE_ACCOUNT
// (o JSON da conta de serviço do Firebase, para o servidor ler o plano e os registros).
const crypto = require("crypto");
const webpush = require("web-push");
const { autorizado, origemOk } = require("./_auth");

const PROJ = "power-e-pace";
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJ}/databases/(default)/documents/artifacts/${PROJ}/public/data`;

// acesso ao Firestore como servidor (conta de serviço), sem bibliotecas extras
let tok = null, tokAte = 0;
async function tokenGoogle() {
  if (tok && Date.now() < tokAte) return tok;
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || "{}");
  if (!sa.client_email || !sa.private_key) throw new Error("FIREBASE_SERVICE_ACCOUNT ausente");
  const agora = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const h = b64({ alg: "RS256", typ: "JWT" });
  const p = b64({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: agora, exp: agora + 3600 });
  const s = crypto.createSign("RSA-SHA256").update(h + "." + p).sign(sa.private_key).toString("base64url");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + h + "." + p + "." + s
  });
  const j = await r.json();
  if (!r.ok) throw new Error("token Google: " + (j.error_description || j.error));
  tok = j.access_token; tokAte = Date.now() + 50 * 60 * 1000;
  return tok;
}
function val(v) {
  if (!v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return +v.integerValue;
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("mapValue" in v) return campos(v.mapValue.fields || {});
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(val);
  if ("timestampValue" in v) return v.timestampValue;
  return null;
}
const campos = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, val(v)]));
async function ler(caminho) {
  const r = await fetch(BASE + "/" + caminho, { headers: { Authorization: "Bearer " + (await tokenGoogle()) } });
  if (r.status === 404) return null;
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || "Firestore " + r.status);
  return campos(j.fields || {});
}
async function listar(colecao) {
  const r = await fetch(BASE + "/" + colecao + "?pageSize=100", { headers: { Authorization: "Bearer " + (await tokenGoogle()) } });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || "Firestore " + r.status);
  return (j.documents || []).map((d) => ({ id: d.name.split("/").pop(), ...campos(d.fields || {}) }));
}
async function apagar(caminho) {
  await fetch(BASE + "/" + caminho, { method: "DELETE", headers: { Authorization: "Bearer " + (await tokenGoogle()) } }).catch(() => {});
}

function vapid() {
  const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return null;
  webpush.setVapidDetails("https://pace-power.vercel.app", pub, priv);
  return pub;
}
async function notificar(item, msg) {
  try {
    await webpush.sendNotification(item.sub, JSON.stringify(msg), { TTL: 6 * 3600, urgency: "normal" });
    return true;
  } catch (e) {
    // aparelho que desinstalou o app ou desligou as notificações: some da lista
    if (e && (e.statusCode === 404 || e.statusCode === 410) && item.id) await apagar("push/" + item.id);
    return false;
  }
}

// ----- conteúdo dos lembretes -----
const hojeBR = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10); // Fortaleza, UTC−3
const diasEntre = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5);
// a semana nova é montada no domingo às 19h: depois disso, os lembretes de domingo continuam com a semana que termina
async function planoDeHoje(plano) {
  let i = plano && plano.id ? diasEntre(plano.id, hojeBR()) : -99, novaPronta = false;
  if (i === -1) {
    const idAnt = new Date(Date.parse(plano.id + "T12:00:00Z") - 7 * 864e5).toISOString().slice(0, 10);
    const ant = await ler("semanas/v2-" + idAnt).catch(() => null);
    if (ant && Array.isArray(ant.dias)) { ant.id = idAnt; return { plano: ant, i: 6, novaPronta: true }; }
  }
  return { plano, i, novaPronta };
}
const descanso = (s) => !s || (!(+s.min) && !((s.blocos || []).length)) || /descanso|folga|repouso|\boff\b/i.test((s.titulo || "") + " " + (s.tipo || ""));
function textoNomes(t, cfg) {
  const np = (cfg && cfg.nomes && cfg.nomes.power) || "Ewerton", na = (cfg && cfg.nomes && cfg.nomes.pace) || "Joanna";
  return String(t || "").replace(/\{power\}/g, np).replace(/\{pace\}/g, na);
}
function sessoes(w, dia, i, log) {
  if (w === "power") return { treino: dia.power, corrida: null };
  const o = ((log && log.opt) || {})[i] || "a";
  return { treino: (dia.pace && (dia.pace[o] || dia.pace.a)) || null, corrida: (dia.pace && dia.pace.corrida) || null };
}
function manha(w, dia, i, log, cfg) {
  const { treino, corrida } = sessoes(w, dia, i, log), p = [];
  if (corrida) p.push(`corrida ${textoNomes(corrida.titulo, cfg)}${+corrida.km ? ` (${String(corrida.km).replace(".", ",")} km)` : ""}`);
  if (!descanso(treino)) p.push(`${textoNomes(treino.titulo, cfg)}${+treino.min ? ` (${+treino.min} min)` : ""}`);
  return p.length ? `Hoje: ${p.join(" + ")}. Responda a prontidão antes de treinar.` : "Hoje é dia de descanso. Responda a prontidão e capriche na água.";
}
function noite(w, dia, i, log) {
  const chk = (log && log.chk) || {}, falta = [];
  const { treino, corrida } = sessoes(w, dia, i, log);
  // "Não treinei hoje (imprevisto)" marcado: não cobra treino nem corrida
  const naoFez = !!chk[`${i}:${w}:naofez`];
  if (corrida && !naoFez && !chk[`${i}:${w}:corrida`]) falta.push("a corrida");
  if (!descanso(treino) && !naoFez && !chk[`${i}:${w}:treino`]) falta.push("o treino");
  const dieta = !((log && log.dietStatus) || {})[`${i}:${w}`];
  if (!falta.length && !dieta) return "";
  const partes = [];
  if (falta.length) partes.push(`marcar ${falta.join(" e ")} como feito${falta.length > 1 ? "s" : ""} (com o esforço)`);
  if (dieta) partes.push("contar como foi a dieta");
  return `Falta ${partes.join(" e ")} de hoje.`;
}

async function rodar(tipo) {
  if (!vapid()) throw new Error("Chaves VAPID ausentes");
  const [planoNuvem, cfg, lista] = await Promise.all([ler("plano/v2"), ler("config/v2"), listar("push")]);
  if (!planoNuvem || !Array.isArray(planoNuvem.dias) || !planoNuvem.id) return { enviados: 0, motivo: "sem plano" };
  const { plano, i, novaPronta } = await planoDeHoje(planoNuvem);
  // segunda de manhã e a semana nova ainda não existe (a geração de domingo falhou): avisa para abrir o app
  if (tipo === "manha" && i >= 7 && i <= 8) {
    let n = 0;
    for (const item of lista) {
      if (!item || !item.sub || !item.sub.endpoint || item.ativo === false) continue;
      if (await notificar(item, { title: "Semana nova", body: "A semana nova ainda não está no app. Abra o app: ele monta sozinho em 1 a 2 minutos.", tag: "pp-semana", url: "/" })) n++;
    }
    return { enviados: n, motivo: "semana nova faltando" };
  }
  if (i < 0 || i >= plano.dias.length) return { enviados: 0, motivo: "hoje fora da semana do plano" };
  const log = await ler("registro/v2-" + plano.id).catch(() => null);
  const dia = plano.dias[i];
  const nome = (w) => w === "power" ? ((cfg && cfg.nomes && cfg.nomes.power) || "Ewerton") : ((cfg && cfg.nomes && cfg.nomes.pace) || "Joanna");
  let enviados = 0;
  for (const item of lista) {
    if (!item || !item.sub || !item.sub.endpoint || item.ativo === false) continue;
    const quem = item.who === "power" || item.who === "pace" ? [item.who] : ["power", "pace"];
    const linhas = quem.map((w) => {
      const t = tipo === "noite" ? noite(w, dia, i, log) : manha(w, dia, i, log, cfg);
      return t && quem.length > 1 ? `${nome(w)}: ${t}` : t;
    }).filter(Boolean);
    // domingo à noite com a semana nova ainda por montar (o plano ainda é o da semana que termina)
    if (tipo === "noite" && i === 6 && !novaPronta) linhas.push("A semana nova ainda não ficou pronta: o app tenta de novo às 21h30. Se preferir, gere agora em Nova semana.");
    if (!linhas.length) continue;
    const ok = await notificar(item, {
      title: tipo === "noite" ? "Registro do dia" : "Treino de hoje",
      body: linhas.join("\n"),
      tag: "pp-" + tipo,
      url: "/"
    });
    if (ok) enviados++;
  }
  return { enviados };
}

// ----- ao longo do dia: refeição do horário que passou sem marcar e água abaixo do esperado -----
// A agenda das refeições (horários) vem do app, em agenda/v2. Cada aviso vai uma vez só por dia (avisos/v2-<data>).
const agoraBR = () => { const d = new Date(Date.now() - 3 * 3600 * 1000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const minDe = (h) => { const m = String(h || "").match(/(\d{1,2})[:h](\d{2})?/); return m ? +m[1] * 60 + (+m[2] || 0) : null; };
async function gravar(caminho, obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) fields[k] = typeof v === "boolean" ? { booleanValue: v } : typeof v === "number" ? { integerValue: String(Math.round(v)) } : { stringValue: String(v) };
  const mask = Object.keys(obj).map((k) => "updateMask.fieldPaths=" + encodeURIComponent("`" + k + "`")).join("&");
  await fetch(BASE + "/" + caminho + "?" + mask, { method: "PATCH", headers: { Authorization: "Bearer " + (await tokenGoogle()), "Content-Type": "application/json" }, body: JSON.stringify({ fields }) }).catch(() => {});
}
// resultado de cada tarefa automática, para a tela "Situação do app" (situacao/v2)
const situacao = (nome, ok, txt) => gravar("situacao/v2", { [nome + "_t"]: Date.now(), [nome + "_ok"]: !!ok, [nome + "_txt"]: String(txt || "").slice(0, 300) }).catch(() => {});
function pendenciasDia(w, i, log, agenda, avisados, agora, novos) {
  const chk = (log && log.chk) || {}, linhas = [];
  // refeições: horário passou há 30 min a 3 h e ainda não foi marcada
  const dieta = ((log && log.dietStatus) || {})[`${i}:${w}`];
  if (!dieta) {
    const atras = ((agenda && agenda[w]) || []).filter((m) => {
      const t = minDe(m.h);
      return t != null && !/opcional/i.test(m.n || "") && agora - t >= 30 && agora - t <= 180 && !chk[`${i}:${w}:${m.k}`] && !avisados[`${w}:${m.k}`];
    });
    atras.forEach((m) => { novos[`${w}:${m.k}`] = true; });
    if (atras.length) linhas.push(`${atras.map((m) => m.n).join(" e ")} ainda sem marcar. Se já comeu, marque no app.`);
  }
  // água: o esperado sobe das 7h às 21h; avisa se estiver 500 ml ou mais atrás, no máximo a cada 3 h
  const meta = +((agenda && agenda.agua && agenda.agua[w]) || (w === "power" ? 3000 : 2800));
  const ml = +(((log && log.agua) || {})[`${i}:${w}`] || 0);
  const esperado = Math.round(meta * Math.min(1, Math.max(0, (agora - 420) / (840))) / 100) * 100;
  const ultimo = +avisados[`${w}:agua`] || 0;
  if (agora >= 600 && agora <= 1230 && ml < meta && esperado - ml >= 500 && agora - ultimo >= 170) {
    novos[`${w}:agua`] = agora;
    linhas.push(`Água: ${(ml / 1000).toFixed(1).replace(".", ",")} L de ${(meta / 1000).toFixed(1).replace(".", ",")} L. Beba uns ${esperado - ml >= 750 ? "750" : "500"} ml agora.`);
  }
  return linhas;
}
async function rodarDia(enviar = true) {
  if (!vapid()) throw new Error("Chaves VAPID ausentes");
  const [planoNuvem, cfg, lista, agenda] = await Promise.all([ler("plano/v2"), ler("config/v2"), listar("push"), ler("agenda/v2").catch(() => null)]);
  if (!planoNuvem || !Array.isArray(planoNuvem.dias) || !planoNuvem.id) return { enviados: 0, motivo: "sem plano", lista };
  const { plano, i } = await planoDeHoje(planoNuvem);
  if (i < 0 || i >= plano.dias.length) return { enviados: 0, motivo: "hoje fora da semana do plano", lista };
  const caminhoAv = "avisos/v2-" + hojeBR();
  const [log, avisados] = await Promise.all([ler("registro/v2-" + plano.id).catch(() => null), ler(caminhoAv).catch(() => null)]);
  const agora = agoraBR(), novos = {}, porPessoa = {};
  for (const w of ["power", "pace"]) porPessoa[w] = pendenciasDia(w, i, log, agenda, avisados || {}, agora, novos);
  const nome = (w) => w === "power" ? ((cfg && cfg.nomes && cfg.nomes.power) || "Ewerton") : ((cfg && cfg.nomes && cfg.nomes.pace) || "Joanna");
  let enviados = 0;
  for (const item of enviar ? lista : []) {
    if (!item || !item.sub || !item.sub.endpoint || item.ativo === false) continue;
    const quem = item.who === "power" || item.who === "pace" ? [item.who] : ["power", "pace"];
    const linhas = quem.flatMap((w) => porPessoa[w].map((t) => (quem.length > 1 ? `${nome(w)}: ${t}` : t)));
    if (!linhas.length) continue;
    if (await notificar(item, { title: "Lembrete do dia", body: linhas.join("\n"), tag: "pp-dia", url: "/" })) enviados++;
  }
  if (enviar && Object.keys(novos).length) await gravar(caminhoAv, novos);
  // resumo para os registros (Logs) da Vercel: mostra por que chegou ou não chegou notificação
  const diag = {};
  for (const w of ["power", "pace"]) {
    const meta = +((agenda && agenda.agua && agenda.agua[w]) || (w === "power" ? 3000 : 2800));
    diag[w] = { agua_ml: +(((log && log.agua) || {})[`${i}:${w}`] || 0), agua_esperada: Math.round(meta * Math.min(1, Math.max(0, (agora - 420) / 840)) / 100) * 100, refeicoes_na_agenda: ((agenda && agenda[w]) || []).length, pendencias: porPessoa[w] };
  }
  const aparelhos = lista.filter((x) => x && x.sub && x.sub.endpoint && x.ativo !== false).map((x) => x.who || "ambos");
  return { enviados, lista, hora: `${Math.floor(agora / 60)}h${String(agora % 60).padStart(2, "0")}`, aparelhos, agenda: !!agenda, ...diag };
}

module.exports = async (req, res) => {
  const q = req.query || {};
  // chave pública para o app assinar as notificações (não é segredo)
  if (req.method === "GET" && q.chave) return res.json({ chave: process.env.VAPID_PUBLIC_KEY || "" });

  // chamada automática da Vercel nos horários do vercel.json
  if (req.method === "GET" && (q.tipo === "manha" || q.tipo === "noite" || q.tipo === "dia")) {
    const seg = process.env.CRON_SECRET;
    if (!seg || req.headers.authorization !== "Bearer " + seg) return res.status(401).json({ error: "Não autorizado" });
    try { const r = q.tipo === "dia" ? await rodarDia() : await rodar(q.tipo); if (r) delete r.lista; console.log("lembretes " + q.tipo + ": " + JSON.stringify(r)); await situacao("lembretes", true, `${(r && r.enviados) || 0} enviados${r && r.motivo ? " (" + r.motivo + ")" : ""}`); return res.json(r); }
    catch (e) { console.log("lembretes " + q.tipo + " falhou: " + e.message); await situacao("lembretes", false, e.message); return res.status(500).json({ error: e.message }); }
  }

  if (req.method === "POST") {
    if (!origemOk(req)) return res.status(403).json({ error: "Origem não permitida" });
    const neg = await autorizado(req);
    if (neg) return res.status(neg.status).json({ error: neg.error });
    if (!vapid()) return res.status(503).json({ error: "Chaves dos lembretes não configuradas na Vercel", code: "sem_chave" });
    let b;
    try { b = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {}); } catch (e) { b = {}; }
    // diagnóstico pedido pelo app: o que o lembrete do dia mandaria agora, sem mandar nada
    if (b.acao === "diagnostico") {
      const r = await rodarDia(false);
      const meu = (r.lista || []).find((x) => x && x.id === b.id);
      delete r.lista;
      return res.json({ ...r, inscrito: !!(meu && meu.sub && meu.sub.endpoint), ativo: !!(meu && meu.ativo !== false), para: meu ? (meu.who || "ambos") : null });
    }
    // aviso do app para os outros aparelhos: semana nova, treino alterado, treino concluído, parabéns
    if (b.acao === "aviso") {
      const titulo = String(b.titulo || "Pace & Power").slice(0, 60), texto = String(b.texto || "").slice(0, 240);
      if (!texto) return res.status(400).json({ error: "Aviso vazio" });
      const para = b.para === "power" || b.para === "pace" ? b.para : "ambos";
      let enviados = 0;
      for (const item of await listar("push")) {
        if (!item || !item.sub || !item.sub.endpoint || item.ativo === false || item.id === b.exceto) continue;
        // aviso para uma pessoa: vai para o celular dela e para os que acompanham os dois
        if (para !== "ambos" && item.who && item.who !== "ambos" && item.who !== para) continue;
        if (await notificar(item, { title: titulo, body: texto, tag: "pp-aviso-" + String(b.tag || "geral").slice(0, 20), url: "/" })) enviados++;
      }
      return res.json({ enviados });
    }
    // teste pedido pelo app: manda uma notificação agora para este aparelho
    if (!b.sub || !b.sub.endpoint) return res.status(400).json({ error: "Aparelho sem inscrição" });
    const ok = await notificar({ sub: b.sub }, { title: "Pace & Power", body: "Lembretes ligados ✓ Você vai receber o treino do dia de manhã e o que falta registrar à noite.", tag: "pp-teste", url: "/" });
    return ok ? res.json({ ok: true }) : res.status(502).json({ error: "O aparelho não aceitou a notificação" });
  }
  return res.status(405).json({ error: "Método não permitido" });
};
// usados também pela geração automática da semana (api/semana.js)
module.exports.ajudantes = { tokenGoogle, ler, listar, vapid, notificar, hojeBR, diasEntre, agoraBR, BASE, gravar, situacao };
