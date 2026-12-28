// Testes das regras dos treinos: "npm test". Rodar antes de cada mudança.
const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), path = require("path");
const R = require("../regras.js");
let sem = 7; const rnd = () => (sem = (sem * 16807) % 2147483647) / 2147483647, ri = (a, b) => a + Math.floor(rnd() * (b - a + 1)), um = (l) => l[ri(0, l.length - 1)], J = (x) => JSON.parse(JSON.stringify(x));
const ex = (n, s = 3, r = 10, d = 60) => ({ t: `${s} × ${r} ${n}`, series: s, reps: r, seg: 0, desc: d, lados: 1 });
const tempo = (n, min) => ({ t: `${n} ${min} min`, series: 1, reps: 0, seg: min * 60, desc: 0 });
const S = (...b) => ({ titulo: "Treino", tipo: "Força", rpe: 7, min: 30, zonas: [0, 0, 0, 0, 0], blocos: b });
const B = (nome, ...itens) => ({ nome, voltas: 1, modo: "series", itens });
// resposta ruim da IA: curta, longa, sem números, sem aquecimento, com corrida no aquecimento, blocos demais...
function ruim() {
  const nomes = ["Força 1", "Força 2: glúteo", "Core", "Pliometria", "Condicionamento", "AMRAP 12 min", "EMOM 10 min", "Circuito", "Blindagem", "Volta à calma", "Mobilidade", "Principal"], bl = [];
  if (rnd() < 0.8) bl.push(B("Aquecimento", ...Array.from({ length: ri(1, 4) }, () => um([tempo("Trote", ri(2, 15)), tempo("Remo", ri(2, 12)), { t: "10 polichinelos", series: 2, reps: 10, seg: 0, desc: 20 }, "Mobilidade geral", ex("Ponte", 2, 12, 30)]))));
  for (let i = ri(0, 9); i > 0; i--) {
    const b = B(um(nomes), ...Array.from({ length: ri(0, 5) }, (_, j) => um([ex("Ex" + ri(1, 99), ri(1, 8), ri(1, 25), ri(0, 240)), tempo("Remo", ri(1, 30)), "4 x 8 Leg press", "Prancha 40 s", "Algo sem número", { t: "Remada" }, { t: "Salto", series: "3", reps: "5", desc: 90, lados: 2 }])));
    if (rnd() < 0.3) { b.voltas = ri(2, 8); b.modo = "circuito"; }
    bl.push(b);
  }
  const s = S(...bl); if (rnd() < 0.2 && bl.length > 1) { const it = um(bl).itens.find((x) => typeof x === "object"); if (it) it.principal = true; } if (rnd() < 0.05) s.titulo = "Descanso";
  return s;
}
test("qualquer resposta ruim sai dentro das regras, nas 4 fases, com e sem corrida", () => {
  for (let n = 0; n < 20000; n++) {
    const who = um(["power", "pace"]), d = ri(0, 6), s = ruim(), antes = J(s), o = { fase: R.fase(ri(1, 4)), corrida: rnd() < 0.5 ? {} : null, slot: um(["a", "b"]) };
    R.completar(s, who, d, o);
    assert.deepEqual(R.problemas(s, who, d), [], `${who} dia ${d}\n${JSON.stringify(antes)}\n=> ${JSON.stringify(s)}`);
    const uma = J(s); R.completar(s, who, d, o); assert.deepEqual(s, uma, "a segunda passada não pode mudar nada");
  }
});
test("treino certo não é tocado", () => {
  const s = S(B("Aquecimento", tempo("Remo", 5)), ...[1, 2, 3, 4, 5].map((i) => B("Força " + i, ex("A" + i, 4), ex("B" + i, 2, 10, 30))));
  assert.deepEqual(R.problemas(s, "pace", 1), []); const c = J(s); R.completar(s, "pace", 1, {}); assert.deepEqual(s, c);
});
test("descarga não encurta o treino", () => { assert.match(R.fase(8), /Descarga/); assert.doesNotMatch(R.fase(8), /volume|menos séries/i); assert.match(R.fase(9), /Acumula/); });
test("sábado do Ewerton pode ser descanso e o dia de Z2 fica com um bloco só", () => {
  const folga = { titulo: "Descanso", blocos: [], min: 0 }; R.completar(folga, "power", 5, {}); assert.equal(folga.blocos.length, 0);
  const z2 = S(B("Z2", tempo("Corrida Z2", 45))); R.completar(z2, "power", 2, {}); assert.equal(R.trabalho(z2).length, 1); assert.ok(R.kpiMin(z2) >= 60);
});
test("corrida só nos dias da planilha", () => {
  const w = { dias: Array.from({ length: 7 }, () => ({ power: ruim(), pace: { corrida: { titulo: "inventada" }, a: ruim(), b: ruim() } })) };
  R.aplicarSemana(w, { n: 8, corridas: ["", "5 km Z2", "", "", "", "", ""] });
  assert.deepEqual(w.dias.map((d) => !!d.pace.corrida), [false, true, false, false, false, false, false]); assert.match(w.fase, /Descarga/);
  w.dias[1].pace.corrida = null; R.aplicarSemana(w, { corridas: ["", "5 km Z2", "", "", "", "", ""] }); assert.equal(w.dias[1].pace.corrida.km, 5);
  R.aplicarSemana(w, { corridas: Array(7).fill("") }); assert.ok(w.semCorridas && w.dias.every((d) => !d.pace.corrida));
});
test("só pedido claro de treino curto desliga os 60 min", () => {
  for (const t of ["MODO VIAGEM de terça", "MODO DOENTE: x", "treino de 40 minutos", "sessões de 30 a 40 minutos", "no máximo 45 min"]) assert.ok(R.pedeCurto(t), t);
  for (const t of ["", "mais 10 min de SkiErg", "aquecimento de 5 min", "treino de 60 min", "SEMANA LEVE", "quero mais glúteo", "mais leve"]) assert.ok(!R.pedeCurto(t), t);
});
test("as regras existem num lugar só", () => {
  for (const f of ["index.html", "api/semana.js"]) { const t = fs.readFileSync(path.join(__dirname, "..", f), "utf8"); assert.doesNotMatch(t, /const KPI ?= ?\{|NAO_FORCA ?=|function kpiItem|function completarPace|const COMPLETA/, f); }
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, "../index.html"), "utf8"), /40% menos volume|volume −40|segurar volume/);
});
