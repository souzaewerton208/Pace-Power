// Cópia de segurança dos dados do app (treinos, registros, resultados, dieta, HYROX, configurações).
// - Automática: domingo às 2h (vercel.json), antes da semana nova. Também sob pedido, em Mais > Situação do app.
// - Fica no próprio Firestore: copias/<id> (resumo) e copias-partes/<id>-<n> (o conteúdo, comprimido).
//   Protege contra dado apagado ou trocado por engano. Para ter uma fora do Firebase, o app baixa o arquivo.
// - O resumo só é gravado depois que as partes foram lidas de volta e conferidas.
const crypto = require("crypto");
const zlib = require("zlib");
const { autorizado, origemOk } = require("./_auth");
const { ajudantes } = require("./lembretes");
const { tokenGoogle, ler, situacao, BASE } = ajudantes;

// controle interno e inscrições dos celulares: não entram na cópia
const FORA = /^(copias|copias-partes|push|status|gerando|avisos|erros|situacao|pedido-semana)$/;
const PARTE = 900000; // o Firestore aceita até 1 MiB por documento
const GUARDA_AUTO = 8, GUARDA_OUTRAS = 4;
const idOk = (id) => /^\d{4}-\d{2}-\d{2}-\d{6}-(auto|manual|antes)$/.test(String(id || ""));

async function pedir(url, opc = {}) {
  const r = await fetch(url, { ...opc, headers: { Authorization: "Bearer " + (await tokenGoogle()), "Content-Type": "application/json" } });
  if (r.status === 404) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("Firestore " + r.status + ": " + ((j.error && j.error.message) || ""));
  return j;
}
const doc = (col, id) => `${BASE}/${encodeURIComponent(col)}/${encodeURIComponent(id)}`;
const gravarBruto = (col, id, fields) => pedir(doc(col, id), { method: "PATCH", body: JSON.stringify({ fields }) });

async function colecoes() {
  const out = [];
  let pageToken = "";
  do {
    const j = await pedir(BASE + ":listCollectionIds", { method: "POST", body: JSON.stringify({ pageSize: 100, ...(pageToken ? { pageToken } : {}) }) });
    out.push(...((j && j.collectionIds) || [])); pageToken = (j && j.nextPageToken) || "";
  } while (pageToken);
  return out.filter((c) => !FORA.test(c));
}
async function documentos(col) {
  const out = [];
  let pageToken = "";
  do {
    const j = await pedir(`${BASE}/${encodeURIComponent(col)}?pageSize=100${pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : ""}`);
    ((j && j.documents) || []).forEach((d) => out.push({ col, id: decodeURIComponent(d.name.split("/").pop()), fields: d.fields || {} }));
    pageToken = (j && j.nextPageToken) || "";
  } while (pageToken);
  return out;
}
const hash = (s) => crypto.createHash("sha256").update(s).digest("hex");

async function abrir(id) {
  const meta = await ler("copias/" + id);
  if (!meta || !meta.partes) throw new Error("Cópia não encontrada");
  return juntar(id, meta);
}
async function juntar(id, meta) {
  const partes = [];
  for (let n = 0; n < meta.partes; n++) {
    const p = await ler(`copias-partes/${id}-${n}`);
    if (!p || typeof p.txt !== "string") throw new Error("Falta um pedaço da cópia");
    partes.push(p.txt);
  }
  const txt = partes.join("");
  if (hash(txt) !== meta.hash) throw new Error("A cópia não passou na conferência");
  return JSON.parse(zlib.gunzipSync(Buffer.from(txt, "base64")).toString("utf8"));
}
async function resumos() {
  return (await documentos("copias")).map((d) => ({
    id: d.id, t: +((d.fields.t || {}).integerValue || 0), docs: +((d.fields.docs || {}).integerValue || 0),
    semana: (d.fields.semana || {}).stringValue || "", partes: +((d.fields.partes || {}).integerValue || 0)
  })).filter((c) => idOk(c.id)).sort((a, b) => b.id.localeCompare(a.id));
}
async function fazer(tipo) {
  const cols = await colecoes();
  const docs = (await Promise.all(cols.map(documentos))).flat();
  // sem o plano, a leitura falhou ou o banco está vazio: não guarda uma cópia que não serve
  const plano = docs.find((d) => d.col === "plano" && d.id === "v2");
  if (!plano) throw new Error("plano da semana não encontrado na leitura");
  const txt = zlib.gzipSync(JSON.stringify({ app: "pace-power", versao: 1, docs })).toString("base64");
  const id = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 19).replace("T", "-").replace(/:/g, "") + "-" + tipo;
  const partes = Math.ceil(txt.length / PARTE), meta = { partes, hash: hash(txt) };
  for (let n = 0; n < partes; n++) await gravarBruto("copias-partes", `${id}-${n}`, { txt: { stringValue: txt.slice(n * PARTE, (n + 1) * PARTE) } });
  const volta = await juntar(id, meta);
  if (volta.docs.length !== docs.length) throw new Error("A cópia não passou na conferência");
  await gravarBruto("copias", id, {
    t: { integerValue: String(Date.now()) }, docs: { integerValue: String(docs.length) }, partes: { integerValue: String(partes) },
    hash: { stringValue: meta.hash }, semana: { stringValue: ((plano.fields.nome || {}).stringValue) || "" }
  });
  // só depois da nova pronta apaga as antigas; as automáticas não perdem lugar para as feitas à mão
  const todas = await resumos(), auto = todas.filter((c) => c.id.endsWith("-auto")), outras = todas.filter((c) => !c.id.endsWith("-auto"));
  for (const v of [...auto.slice(GUARDA_AUTO), ...outras.slice(GUARDA_OUTRAS)]) {
    await pedir(doc("copias", v.id), { method: "DELETE" });
    for (let n = 0; n < v.partes; n++) await pedir(doc("copias-partes", `${v.id}-${n}`), { method: "DELETE" });
  }
  return { ok: true, id, docs: docs.length, kb: Math.round(txt.length / 1024) };
}
async function restaurar(id) {
  const c = await abrir(id); // confere antes de mexer em qualquer coisa
  const antes = await fazer("antes"); // o estado de agora também fica guardado
  const atual = await ler("plano/v2");
  const idDe = (d) => (d.fields.id || {}).stringValue || "";
  // não volta a semana aberta para uma semana passada: a semana antiga é restaurada no histórico
  const docs = c.docs.filter((d) => d && d.col && d.id && d.fields && !FORA.test(d.col) && !(d.col === "plano" && atual && atual.id && Array.isArray(atual.dias) && idDe(d) !== atual.id));
  let feitos = 0;
  try {
    for (let n = 0; n < docs.length; n += 10) { await Promise.all(docs.slice(n, n + 10).map((d) => gravarBruto(d.col, d.id, d.fields))); feitos += Math.min(10, docs.length - n); }
  } catch (e) { throw new Error(`Parou em ${feitos} de ${docs.length} itens (${e.message}). O estado anterior está na cópia ${antes.id}: tente de novo`); }
  return { ok: true, docs: docs.length, antes: antes.id };
}

module.exports = async (req, res) => {
  const q = req.query || {};
  if (req.method === "GET" && q.tipo === "auto") {
    const seg = process.env.CRON_SECRET;
    if (!seg || req.headers.authorization !== "Bearer " + seg) return res.status(401).json({ error: "Não autorizado" });
    try { const r = await fazer("auto"); console.log("copia: " + JSON.stringify(r)); await situacao("copia", true, `${r.docs} itens`); return res.json(r); }
    catch (e) { console.log("copia falhou: " + e.message); await situacao("copia", false, e.message); return res.status(500).json({ error: e.message }); }
  }
  if (req.method === "POST") {
    if (!origemOk(req)) return res.status(403).json({ error: "Origem não permitida" });
    const neg = await autorizado(req);
    if (neg) return res.status(neg.status).json({ error: neg.error });
    let b;
    try { b = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {}); } catch (e) { b = {}; }
    try {
      if (b.acao === "listar") return res.json({ copias: await resumos() });
      if (b.acao === "fazer") return res.json(await fazer("manual"));
      if ((b.acao === "baixar" || b.acao === "restaurar") && !idOk(b.id)) return res.status(400).json({ error: "Cópia inválida" });
      if (b.acao === "baixar") return res.json(await abrir(b.id));
      if (b.acao === "restaurar") return res.json(await restaurar(b.id));
      return res.status(400).json({ error: "Pedido desconhecido" });
    } catch (e) { console.log("copia " + b.acao + " falhou: " + e.message); return res.status(500).json({ error: e.message }); }
  }
  return res.status(405).json({ error: "Método não permitido" });
};
