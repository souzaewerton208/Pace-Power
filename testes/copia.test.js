// Cópia de segurança com um Firestore de mentira, em memória: fazer, conferir, limpar as antigas e restaurar.
const test = require("node:test"), assert = require("node:assert"), path = require("path"), crypto = require("crypto");
process.env.CRON_SECRET = "s";
const DB = {};
const f = path.join(__dirname, "../api/lembretes.js"), BASE = "http://db/documents/x";
const val = (v) => "mapValue" in v ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, y]) => [k, val(y)])) : "integerValue" in v ? +v.integerValue : "arrayValue" in v ? (v.arrayValue.values || []).map(val) : Object.values(v)[0];
const sit = [];
require.cache[f] = { id: f, filename: f, loaded: true, exports: { ajudantes: { BASE, tokenGoogle: async () => "t", situacao: async (...a) => sit.push(a),
  ler: async (p) => DB[p] ? Object.fromEntries(Object.entries(DB[p]).map(([k, v]) => [k, val(v)])) : null } } };
const a = path.join(__dirname, "../api/_auth.js");
let neg = null;
require.cache[a] = { id: a, filename: a, loaded: true, exports: { origemOk: () => true, autorizado: async () => neg } };
let falhaEm = "";
global.fetch = async (u, o = {}) => {
  const r = (j, ok = true, status = 200) => ({ ok, status, json: async () => j });
  if (u.endsWith(":listCollectionIds")) return r({ collectionIds: [...new Set(Object.keys(DB).map((k) => k.split("/")[0]))] });
  const url = new URL(u), p = decodeURIComponent(url.pathname.replace("/documents/x/", ""));
  if (falhaEm && p === falhaEm && o.method === "PATCH") return r({ error: { message: "caiu" } }, false, 500);
  if (o.method === "PATCH") { DB[p] = JSON.parse(o.body).fields; return r({}); }
  if (o.method === "DELETE") { delete DB[p]; return r({}); }
  const ids = Object.keys(DB).filter((k) => k.startsWith(p + "/")).sort(), i = +(url.searchParams.get("pageToken") || 0), n = 3; // páginas pequenas de propósito
  return r({ documents: ids.slice(i, i + n).map((k) => ({ name: "projects/p/" + k, fields: DB[k] })), ...(i + n < ids.length ? { nextPageToken: String(i + n) } : {}) });
};
const api = require("../api/copia.js");
const chama = (req) => new Promise((ok) => { const res = { c: 200, status(c) { res.c = c; return res; }, json: (j) => ok({ c: res.c, ...j }) }; api({ headers: {}, query: {}, ...req }, res); });
const post = (body) => chama({ method: "POST", body });
const s = (x) => ({ stringValue: x });
console.log = () => {};
test("cópia: faz, confere, pagina, limpa e restaura", async () => {
  const plano = { id: s("2026-12-28"), nome: s("Semana 8"), dias: { arrayValue: { values: [{ doubleValue: 1.5 }] } } };
  DB["plano/v2"] = plano;
  for (let i = 0; i < 11; i++) DB["semanas/v2-" + i] = { n: { integerValue: String(i) }, t: s("ação " + crypto.randomBytes(120000).toString("hex")) };
  DB["push/x"] = { k: s("segredo") }; DB["erros/v2"] = { a: s("b") };
  assert.equal((await chama({ method: "GET", query: { tipo: "auto" } })).c, 401);
  const r = await chama({ method: "GET", query: { tipo: "auto" }, headers: { authorization: "Bearer s" } });
  assert.equal(r.ok, true, r.error); assert.equal(r.docs, 12);
  assert.ok(+DB["copias/" + r.id].partes.integerValue > 1, "vários pedaços");
  for (const k in DB) if (k.startsWith("copias-partes/")) assert.ok(DB[k].txt.stringValue.length < 1000000);
  const b = await post({ acao: "baixar", id: r.id });
  assert.ok(!JSON.stringify(b).includes("segredo"));
  const antes = JSON.stringify(DB["semanas/v2-3"]);
  DB["semanas/v2-3"] = { n: s("estragado") }; delete DB["semanas/v2-4"];
  const x = await post({ acao: "restaurar", id: r.id });
  assert.equal(x.ok, true, x.error); assert.equal(JSON.stringify(DB["semanas/v2-3"]), antes); assert.ok(DB["semanas/v2-4"]); assert.ok(DB["copias/" + x.antes]);
  // semana aberta mais nova não volta para trás
  DB["plano/v2"] = { ...plano, id: s("2027-01-04") };
  await post({ acao: "restaurar", id: r.id }); assert.equal(DB["plano/v2"].id.stringValue, "2027-01-04");
  // cópia estragada: recusa sem mexer em nada
  const pk = Object.keys(DB).find((k) => k.startsWith("copias-partes/" + r.id)); const bom = DB[pk]; DB[pk] = { txt: s("lixo") }; const foto = JSON.stringify(DB);
  const e = await post({ acao: "restaurar", id: r.id }); assert.equal(e.c, 500); assert.equal(JSON.stringify(DB), foto); DB[pk] = bom;
  // falha no meio avisa
  falhaEm = "semanas/v2-5"; const m = await post({ acao: "restaurar", id: r.id }); assert.equal(m.c, 500); assert.match(m.error, /cópia .*antes/); falhaEm = "";
  // limpeza: 8 automáticas
  for (let i = 10; i < 22; i++) DB[`copias/2026-01-${i}-020000-auto`] = { t: { integerValue: "1" }, partes: { integerValue: "1" } }, DB[`copias-partes/2026-01-${i}-020000-auto-0`] = { txt: s("") };
  await post({ acao: "fazer" });
  assert.equal(Object.keys(DB).filter((k) => /^copias\/.*-auto$/.test(k)).length, 8); assert.ok(DB["copias/" + r.id]);
  assert.equal(Object.keys(DB).filter((k) => /^copias-partes\/2026-01/.test(k)).length, 7);
  // sem login, id inválido, banco sem plano
  neg = { status: 401, error: "x" }; assert.equal((await post({ acao: "listar" })).c, 401); neg = null;
  assert.equal((await post({ acao: "baixar", id: "../plano" })).c, 400);
  delete DB["plano/v2"]; const q = await chama({ method: "GET", query: { tipo: "auto" }, headers: { authorization: "Bearer s" } }); assert.equal(q.c, 500); assert.equal(sit.at(-1)[1], false);
});
