/* REGRAS DOS TREINOS: fonte única, usada pelo app (index.html) e pelo servidor (api/semana.js).
   Mudou uma regra? Mude SÓ aqui e rode "npm test". A IA escolhe os exercícios; tempo, blocos, aquecimento, corridas e
   fase são conferidos e completados por este arquivo, então o treino sai certo mesmo quando a IA erra. */
(function (raiz, criar) {
  const R = criar();
  if (typeof module === "object" && module.exports) module.exports = R; else raiz.REGRAS = R;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  // ===== os números =====
  const TEMPO = [60, 70];          // segunda a sábado, para os dois (min reais)
  const TEMPO_DOMINGO = [40, 50];  // regenerativo
  const BLOCOS = [5, 6];           // blocos de trabalho, sem contar aquecimento, mobilidade e volta à calma
  const FORCA_PACE = 3;            // desses, quantos de força no mínimo para a Joanna
  const AQUEC_MAX = 7;             // aquecimento da Joanna, sem corrida
  const KPI = { rep: 4, prep: 60, troca: 15 }; // 4 s por repetição, 60 s de preparação, 15 s de troca no circuito
  const FASES = [
    { rx: /acumula/i, txt: "Acumulação, semana 1 de 4: 3 a 4 séries de 8 a 10 repetições, esforço 7, com 2 a 3 repetições sobrando" },
    { rx: /desenvolv/i, txt: "Desenvolvimento, semana 2 de 4: 4 séries de 6 a 8 repetições, esforço 7 a 8, com 2 repetições sobrando" },
    { rx: /intensifica/i, txt: "Intensificação, semana 3 de 4: 4 a 5 séries de 3 a 6 repetições, esforço 8 a 9, com 1 a 2 repetições sobrando" },
    { rx: /descarga|deload/i, txt: "Descarga, semana 4 de 4: cargas 15 a 20% mais leves e esforço 6, com 3 a 4 repetições sobrando, sem encurtar o treino" }];
  const fase = (n) => FASES[(((n - 1) % 4) + 4) % 4].txt;
  const faixa = (d) => (d === 6 ? TEMPO_DOMINGO : TEMPO);

  // ===== tempo real =====
  function kpiItem(i) {
    if (!i || typeof i !== "object") return null;
    const se = +i.series || 0, re = +i.reps || 0, sg = +i.seg || 0, de = +i.desc || 0, la = Math.max(1, +i.lados || 1);
    if (!se || (!re && !sg)) return null;
    return { trab: se * la * (re ? re * KPI.rep : sg), desc: se * de, forca: re > 0 };
  }
  function blocoSeg(b) {
    const it = (b.itens || []).map(kpiItem);
    if (!it.length || it.some((x) => !x)) return null;
    const v = Math.max(1, +b.voltas || 1);
    return v > 1 ? v * it.reduce((a, x) => a + x.trab + x.desc + KPI.troca, 0) : it.reduce((a, x) => a + x.trab + x.desc + (x.forca ? KPI.prep : 0), 0);
  }
  function kpiMin(s) {
    if (!s || !Array.isArray(s.blocos) || !s.blocos.length) return 0;
    let tot = 0;
    for (const b of s.blocos) { const x = blocoSeg(b); if (x === null) return 0; tot += x; }
    return Math.round(tot / 60);
  }

  // ===== leitura da estrutura =====
  const AQUEC = /aquec/i, APOIO = /aquec|volta à calma|calma|along|mobilidade|respira/i;
  const NAO_FORCA = /aquec|mobilidade|ativa[çc]|calma|respira|along|core|blindagem|cardio|condicion|resist|pliometr|salto|pot[eê]ncia|estabilidade|tend[aã]o|regenera/i;
  const CORRIDA_AQ = /corr(a|ida|er)|trote|esteira|caminhad|skipping|\bjog|\brun\b/i;
  const txt = (i) => (typeof i === "string" ? i : (i && i.t) || "");
  const descanso = (s) => !s || (!(+s.min) && !(s.blocos || []).length) || /descanso|folga|repouso|\boff\b/i.test((s.titulo || "") + " " + (s.tipo || ""));
  const trabalho = (s) => ((s && s.blocos) || []).filter((b) => !APOIO.test(b.nome || ""));
  const deForca = (s) => ((s && s.blocos) || []).filter((b) => !NAO_FORCA.test(b.nome || "") && (b.itens || []).some((i) => i && +i.reps > 0));
  const aquecs = (s) => ((s && s.blocos) || []).filter((b) => AQUEC.test(b.nome || ""));
  const aquecSeg = (s) => aquecs(s).reduce((a, b) => a + (blocoSeg(b) || 0), 0);
  const aquecCorrida = (s) => aquecs(s).some((b) => (b.itens || []).some((i) => CORRIDA_AQ.test(txt(i))));
  /* dia de Z2 ou corrida contínua do Ewerton: um bloco longo basta (não se enche de musculação) */
  function aerobica(s, who) {
    if (who !== "power" || !s) return false;
    const B = s.blocos || [];
    if (!B.length) return /corrida|rodagem|long[aã]o|\brun\b|z2|aer[oó]bic/i.test((s.titulo || "") + " " + (s.tipo || ""));
    const longo = B.filter((b) => !AQUEC.test(b.nome || "") && !(+b.voltas > 1)).flatMap((b) => b.itens || []).reduce((a, i) => a + (i && !+i.reps && +i.seg >= 900 ? (+i.series || 1) * +i.seg : 0), 0);
    return longo >= 1500 && longo / 60 >= kpiMin(s) / 2;
  }
  /* sábado do Ewerton é opcional: pode ser descanso */
  const livre = (s, who, d) => !!(s && s.junto) || (who === "power" && d === 5 && descanso(s));

  // ===== conferência: o que está fora das regras (lista vazia = tudo certo) =====
  function problemas(s, who, d) {
    if (livre(s, who, d)) return [];
    const out = [], f = faixa(d), k = kpiMin(s), aer = d < 6 && aerobica(s, who);
    if (!k || k < f[0] || (k > f[1] && !aer)) out.push(`${k ? k + " min" : "sem os números do KPI"} (alvo ${f[0]} a ${f[1]} min)`);
    if (d < 6 && !aer) {
      const nb = trabalho(s).length;
      if (nb < BLOCOS[0] || nb > BLOCOS[1]) out.push(`${nb} ${nb === 1 ? "bloco" : "blocos"} de trabalho depois do aquecimento (precisa de ${BLOCOS[0]} a ${BLOCOS[1]})`);
    }
    if (who === "pace") {
      const nf = deForca(s).length, aq = Math.ceil(aquecSeg(s) / 60);
      if (d < 6 && nf < FORCA_PACE) out.push(`${nf} ${nf === 1 ? "bloco" : "blocos"} de força (mínimo ${FORCA_PACE}, com nomes começando por "Força")`);
      if (d < 6 && aq > AQUEC_MAX) out.push(`aquecimento de ${aq} min (máximo ${AQUEC_MAX} min)`);
      if (aquecCorrida(s)) out.push("aquecimento com corrida, esteira ou caminhada (troque por air bike ou remo, em tempo ou calorias)");
    }
    return out;
  }
  const correcaoIA = (fora) => `\n\nCORREÇÃO OBRIGATÓRIA: pelo cálculo de tempo real (KPI) e pela estrutura pedida, estas sessões ficaram fora das regras: ${fora.join("; ")}. Refaça a resposta COMPLETA no mesmo formato, ajustando séries, exercícios, blocos ou descansos para cada sessão cumprir a faixa de tempo e os ${BLOCOS[0]} a ${BLOCOS[1]} blocos de trabalho; para o "pace", também o aquecimento de até ${AQUEC_MAX} min sem corrida (air bike ou remo, em tempo ou calorias) e pelo menos ${FORCA_PACE} blocos de força. Preencha todos os números do KPI.`;

  // ===== o que o app usa para completar (sem IA) =====
  // [nome do bloco, [exercício, como fazer, lados], ...]
  const COMPLETA = {
    inf: [
      ["Força: posterior", ["Mesa flexora", "Puxe os calcanhares até o glúteo e volte devagar."], ["Terra romeno com halteres", "Desça os halteres rente às pernas, com as costas retas e o quadril para trás."]],
      ["Força: glúteo", ["Elevação pélvica na máquina", "Suba o quadril até alinhar o tronco e segure 1 segundo em cima."], ["Coice no cabo", "Leve a perna para trás sem arquear a lombar.", 2]],
      ["Força: abdutora e adutora", ["Cadeira abdutora", "Abra as pernas com o tronco à frente e volte controlando."], ["Cadeira adutora", "Feche as pernas e volte devagar."]],
      ["Força: quadríceps", ["Cadeira extensora", "Estenda os joelhos e segure 1 segundo em cima."], ["Leg press unilateral", "Empurre com o pé inteiro, sem travar o joelho.", 2]],
      ["Força: panturrilha", ["Panturrilha sentada", "Suba tudo, segure 1 segundo e desça até alongar."], ["Panturrilha no leg press", "Empurre só com a ponta dos pés, com amplitude completa."]],
      ["Força: unilateral", ["Agachamento búlgaro com halteres", "Pé de trás no banco; desça reto e suba pelo calcanhar da frente.", 2], ["Step-up com halteres", "Suba na caixa usando só a perna de cima.", 2]]],
    sup: [
      ["Força: costas", ["Puxada na polia aberta", "Puxe a barra até o peito levando os cotovelos para baixo."], ["Remada baixa no cabo", "Puxe até o umbigo e junte as escápulas."]],
      ["Força: ombros", ["Desenvolvimento na máquina", "Empurre para cima sem arquear a lombar."], ["Elevação lateral na polia", "Suba o braço até a altura do ombro e desça devagar.", 2]],
      ["Força: peito", ["Supino na máquina", "Empurre à frente e volte até sentir o peito alongar."], ["Crucifixo no peck deck", "Feche os braços à frente do peito com os cotovelos levemente dobrados."]],
      ["Força: costas e postura", ["Pulldown com braços estendidos", "Leve a barra até as coxas com os braços quase retos."], ["Face pull", "Puxe a corda até o rosto abrindo os cotovelos."]],
      ["Força: braços", ["Rosca no cabo", "Dobre os cotovelos sem balançar o tronco."], ["Tríceps na corda", "Estenda os cotovelos e abra a corda embaixo."]],
      ["Força: remada e deltoide posterior", ["Remada unilateral com halter", "Apoie a mão no banco e puxe o halter até a cintura.", 2], ["Crucifixo invertido no peck deck", "Abra os braços para trás juntando as escápulas."]]],
    power: [
      ["Força: posterior", ["Terra romeno com barra", "Desça a barra rente às pernas, com as costas retas e o quadril para trás."], ["Extensão de quadril no GHD", "Suba até alinhar o tronco, sem jogar a lombar para trás."]],
      ["Força: costas e pegada", ["Remada pendlay", "Puxe a barra do chão até o abdômen com o tronco parado."], ["Barra fixa estrita", "Suba até o queixo passar a barra, sem balanço."]],
      ["Força: unilateral", ["Agachamento búlgaro com halteres", "Pé de trás no banco; desça reto e suba pelo calcanhar da frente.", 2], ["Step-up com halteres", "Suba na caixa usando só a perna de cima.", 2]],
      ["Força: ombro e empurrar", ["Strict press com barra", "Empurre a barra acima da cabeça sem usar as pernas."], ["Landmine press", "Empurre a ponta da barra para cima e à frente.", 2]],
      ["Força: panturrilha e tibial", ["Panturrilha em pé com carga", "Suba tudo, segure 1 segundo e desça até alongar."], ["Tibial com anilha", "Puxe a ponta dos pés para cima e volte devagar."]],
      ["Força: braços e postura", ["Rosca direta com barra", "Dobre os cotovelos sem balançar o tronco."], ["Face pull no elástico", "Puxe até o rosto abrindo os cotovelos."]]],
    domingo: [
      ["Mobilidade", ["Mobilidade de quadril, tornozelo e coluna", "Movimentos lentos, sem dor, respirando fundo.", 480]],
      ["Aeróbico leve", ["Bike leve em Z1", "Bem leve, dá para conversar.", 600]],
      ["Alongamento", ["Alongamento de posterior, quadríceps e peitoral", "Segure cada posição sem forçar.", 360]],
      ["Respiração", ["Respiração deitado, soltando o ar devagar", "Inspire em 4 segundos e solte em 6.", 240]]]
  };

  // ===== ajudantes de edição =====
  /* exercício sem os números do tempo: tira do texto ("3 × 10", "5 min", "40 s") ou usa 3 × 10 */
  function numerar(s) {
    (s.blocos = Array.isArray(s.blocos) ? s.blocos : []).forEach((b) => {
      const apoio = APOIO.test(b.nome || "");
      b.itens = (b.itens || []).map((i) => {
        if (kpiItem(i)) return i;
        const o = typeof i === "string" ? { t: i } : (i && typeof i === "object" ? i : { t: "" }), t = String(o.t || ""); let m;
        if ((m = t.match(/(\d+)\s*[x×]\s*(\d+)(\s*(?:s|seg|segundos)\b)?/i))) { o.series = +m[1] || 3; if (m[3]) { o.seg = +m[2] || 30; o.reps = 0; } else o.reps = +m[2] || 10; }
        else if ((m = t.match(/(\d+)\s*(?:min|'|’)/i))) { o.series = 1; o.reps = 0; o.seg = (+m[1] || 1) * 60; }
        else if ((m = t.match(/(\d+)\s*(?:s|seg|segundos)\b/i))) { o.series = +o.series || (apoio ? 1 : 3); o.reps = 0; o.seg = +m[1] || 30; }
        else if (apoio) { o.series = 1; o.reps = 0; o.seg = 60; } else { o.series = +o.series || 3; o.reps = +o.reps || 10; }
        if (o.desc == null) o.desc = apoio ? 0 : 60;
        return o;
      }).filter((i) => i.t);
    });
    s.blocos = s.blocos.filter((b) => b.itens.length);
  }
  function porSerie(i, n) { i.series = n; if (typeof i.t === "string") i.t = i.t.replace(/^(\s*)\d+(\s*[x×]\s*\d)/i, (m, a, z) => a + n + z); }
  /* muda a duração de um item por tempo, no número e no texto (e no nome do bloco, se repetir o tempo) */
  function porMin(i, min, b) {
    const antes = Math.round(+i.seg / 60), troca = (t) => String(t || "").replace(/(\d+)(\s*(?:min\b|minutos|'|’))/i, (m, n, u) => (+n === antes ? min : n) + u);
    i.seg = min * 60; i.t = troca(i.t); if (b) b.nome = troca(b.nome);
  }
  const itemForca = ([n, d, lados], leve) => ({ t: `3 × 10 ${n}`, d, series: 3, reps: 10, seg: 0, desc: 60, lados: lados || 1, carga: leve ? "carga moderada, com 3 a 4 repetições sobrando" : "carga desafiadora, com 2 repetições sobrando" });
  const itemTempo = ([n, d, seg]) => ({ t: `${n} ${Math.round(seg / 60)} min`, d, series: 1, reps: 0, seg, desc: 0, lados: 1, carga: "peso do corpo" });

  // aquecimento: existe sempre; o da Joanna é sem corrida e com até 7 min
  function acertarAquec(s, who, d) {
    if (!aquecs(s).length && d < 6) s.blocos.unshift({ nome: "Aquecimento", voltas: 1, modo: "", como: "Em sequência, sem pausa.", itens: [itemTempo([d % 2 ? "Remo" : "Air bike", "Leve, acelerando no último minuto.", 180]), itemTempo(["Mobilidade de quadril e ombros", "Movimentos amplos, sem forçar.", 120])] });
    if (who !== "pace") return;
    const nome = d % 2 ? "Remo" : "Air bike";
    aquecs(s).forEach((b) => b.itens.forEach((i) => {
      if (!CORRIDA_AQ.test(txt(i))) return;
      const min = Math.min(5, Math.max(1, Math.round((kpiItem(i).trab || 180) / 60)));
      Object.assign(i, itemTempo([nome, nome === "Remo" ? "Reme leve: empurre com as pernas e depois puxe até o umbigo." : "Pedale leve usando braços e pernas juntos.", min * 60]));
    }));
    if (d === 6 || aquecSeg(s) <= AQUEC_MAX * 60) return;
    // aquecimento longo: repetições passam a contar por tempo, depois o item mais longo encolhe
    aquecs(s).forEach((b) => { b.itens.forEach((i) => { if (+i.reps) { i.seg = +i.reps * KPI.rep; i.reps = 0; } i.desc = 0; }); if (+b.voltas > 1 && blocoSeg(b) > AQUEC_MAX * 60) b.voltas = 1; });
    for (let g = 0; g < 300 && aquecSeg(s) > AQUEC_MAX * 60; g++) {
      const todos = aquecs(s).flatMap((b) => b.itens.map((i) => ({ b, i, t: kpiItem(i).trab }))).sort((x, y) => y.t - x.t), { b, i } = todos[0];
      if (+i.series > 1) porSerie(i, +i.series - 1);
      else if (+i.lados > 1 && +i.seg <= 60) i.lados = 1;
      else if (+i.seg > 60) porMin(i, Math.max(1, Math.ceil(+i.seg / 60) - 1), b);
      else { const m = todos[todos.length - 1]; m.b.itens = m.b.itens.filter((x) => x !== m.i); s.blocos = s.blocos.filter((x) => x.itens.length); }
    }
  }

  function completarDomingo(s) {
    const [mi, ma] = TEMPO_DOMINGO, k = () => kpiMin(s), ja = () => s.blocos.map((b) => String(b.nome) + " " + b.itens.map(txt).join(" ")).join("|").toLowerCase();
    for (const [nome, ex] of COMPLETA.domingo) { if (k() >= mi) break; if (!ja().includes(nome.toLowerCase())) s.blocos.push({ nome, voltas: 1, modo: "", como: "", itens: [itemTempo(ex)] }); }
    encurtar(s, ma, 2);
    // faltou pouco: alonga o item por tempo mais curto (ou acrescenta uma soltura no fim)
    const porTempo = () => s.blocos.filter((b) => !(+b.voltas > 1)).flatMap((b) => b.itens.filter((i) => !+i.reps && +i.series === 1 && +i.seg >= 180).map((i) => ({ b, i })));
    if (k() < mi && !porTempo().length) s.blocos.push({ nome: "Soltura", voltas: 1, modo: "", como: "", itens: [itemTempo(["Soltura e alongamento leve", "Movimentos lentos, sem dor.", 180])] });
    for (let g = 0; g < 60 && k() < mi; g++) { const x = porTempo().sort((a, b) => +a.i.seg - +b.i.seg)[0]; porMin(x.i, Math.round(+x.i.seg / 60) + 1, x.b); }
  }

  /* passou do tempo: tira séries, voltas e descanso, do fim para o começo, poupando o exercício principal */
  function encurtar(s, max, minSeries) {
    const k = () => kpiMin(s), normais = () => s.blocos.filter((b) => !(+b.voltas > 1) && !AQUEC.test(b.nome || ""));
    const forca = () => normais().flatMap((b) => b.itens).filter((i) => +i.series > 1 && !i.principal).reverse();
    const corta = (f) => { for (const i of forca()) { if (k() <= max) return; f(i); } };
    for (let n = 6; n > minSeries; n--) corta((i) => { if (+i.series >= n) porSerie(i, n - 1); });
    for (const b of s.blocos) while (k() > max && +b.voltas > 3) b.voltas = +b.voltas - 1;
    corta((i) => { if (+i.desc > 60) i.desc = 60; }); corta((i) => { if (+i.desc > 45) i.desc = 45; });
    for (let g = 0; g < 200 && k() > max; g++) {
      const longos = s.blocos.flatMap((b) => b.itens.filter((i) => !+i.reps && +i.seg > 300).map((i) => ({ b, i, t: +i.seg * (+i.series || 1) * Math.max(1, +b.voltas || 1) }))).sort((x, y) => y.t - x.t);
      if (longos.length) { porMin(longos[0].i, Math.ceil(+longos[0].i.seg / 60) - 1, longos[0].b); continue; }
      const v = s.blocos.filter((b) => +b.voltas > 2).pop(); if (v) { v.voltas = +v.voltas - 1; continue; }
      const cheio = s.blocos.filter((b) => !AQUEC.test(b.nome || "") && b.itens.length > 1).sort((x, y) => y.itens.length - x.itens.length)[0];
      if (cheio) { // fica sempre um exercício com repetições, para o bloco de força continuar de força
        const so = cheio.itens.filter((i) => +i.reps > 0).length === 1; let p = cheio.itens.length - 1; if (cheio.itens[p].principal || (so && +cheio.itens[p].reps > 0)) p--; cheio.itens.splice(p, 1); continue; }
      // só sobrou um exercício por bloco: encolhe o bloco mais longo
      const b = s.blocos.filter((x) => !AQUEC.test(x.nome || "")).sort((x, y) => blocoSeg(y) - blocoSeg(x))[0], it = b && b.itens[0];
      if (!it) break;
      if (+it.series > 2) porSerie(it, +it.series - 1); else if (+it.desc > 30) it.desc = 30; else if (+b.voltas > 1) b.voltas = +b.voltas - 1;
      else if (+it.reps > 8) { const r = Math.max(8, Math.floor(+it.reps * 0.8)); it.t = txt(it).replace(new RegExp("\\b" + it.reps + "\\b"), r); it.reps = r; } else if (!+it.reps && +it.seg > 60) porMin(it, Math.ceil(+it.seg / 60) - 1, b); else break;
    }
  }

  // ===== garantia: devolve a sessão dentro das regras. O que já está certo não é tocado. =====
  function completar(s, who, d, o) {
    // resposta muito ruim pode pedir mais de uma passada
    for (let n = 0; n < 4 && s && problemas(s, who, d).length; n++) passada(s, who, d, o || {});
    return s;
  }
  function passada(s, who, d, o) {
    if (!s || livre(s, who, d) || !problemas(s, who, d).length) return s;
    const inf = who === "pace" && !!o.corrida, leve = /descarga|deload/i.test(o.fase || "");
    if (d < 6 && descanso(s)) { s.titulo = who === "power" ? "Força estrutural" : inf ? "Força: inferiores" : "Força: superiores"; s.tipo = "Força"; s.rpe = +s.rpe || (leve ? 6 : 7); }
    if (!(s.blocos || []).length && d < 6 && aerobica(s, who)) s.blocos = [{ nome: "Aeróbico contínuo", voltas: 1, modo: "", como: "Ritmo constante, dá para conversar.", itens: [itemTempo(["Corrida ou remo em Z2", "Mantenha o ritmo confortável do começo ao fim.", Math.max(60, +s.min || 0) * 60])] }];
    numerar(s);
    acertarAquec(s, who, d);
    if (d === 6) { completarDomingo(s); s.min = kpiMin(s) || s.min; return s; }
    const k = () => kpiMin(s);
    if (aerobica(s, who)) {
      const x = s.blocos.flatMap((b) => b.itens.map((i) => ({ b, i }))).filter((y) => !+y.i.reps).sort((a, b) => +b.i.seg - +a.i.seg)[0];
      while (k() < TEMPO[0]) porMin(x.i, Math.round(+x.i.seg / 60) + 1, x.b);
      s.min = k(); return s;
    }
    // blocos demais: junta os do fim (sem perder exercício), senão tira
    while (trabalho(s).length > BLOCOS[1]) {
      const T = trabalho(s), sai = T.slice().reverse().find((b) => !b.itens.some((i) => i.principal) && (who !== "pace" || deForca(s).length > FORCA_PACE || !deForca(s).includes(b))) || T[T.length - 1];
      s.blocos = s.blocos.filter((b) => b !== sai);
    }
    const lista = COMPLETA[who === "power" ? "power" : inf ? "inf" : "sup"], giro = d * 2 + (o.slot === "b" ? 1 : 0);
    let tent = 0;
    const tem = (n) => s.blocos.some((b) => b.itens.some((i) => txt(i).toLowerCase().includes(n.toLowerCase())));
    const poeBloco = () => {
      while (tent < lista.length) {
        const [nome, ...ex] = lista[(giro + tent++) % lista.length], novos = ex.filter(([n]) => !tem(n)); if (!novos.length) continue;
        const faltam = Math.max(1, BLOCOS[0] - trabalho(s).length), usa = (63 - k()) / faltam > 9 ? novos : novos.slice(0, 1);
        let p = s.blocos.length; while (p > 1 && /core|mobilidade|calma|along|respira/i.test(s.blocos[p - 1].nome || "")) p--;
        s.blocos.splice(p, 0, { nome, voltas: 1, modo: "series", como: "Faça todas as séries de um exercício antes de passar para o próximo.", itens: usa.map((e) => itemForca(e, leve)) });
        return true;
      }
      return false;
    };
    const faltaForca = () => who === "pace" && deForca(s).length < FORCA_PACE;
    while ((trabalho(s).length < BLOCOS[0] || faltaForca()) && poeBloco()) {
      // já tinha 6 blocos e faltava força: sai o último que não é de força
      if (trabalho(s).length > BLOCOS[1]) { const F = deForca(s), sai = trabalho(s).reverse().find((b) => !F.includes(b)); if (!sai) break; s.blocos = s.blocos.filter((b) => b !== sai); }
    }
    const forca = () => s.blocos.filter((b) => !(+b.voltas > 1) && !APOIO.test(b.nome || "") && !/emom|amrap/i.test(`${b.modo || ""} ${b.nome || ""}`)).flatMap((b) => b.itens).filter((i) => +i.reps > 0 && +i.series > 1);
    const sobe = (max) => { for (const i of forca()) { if (k() >= TEMPO[0] + 1) return; if (+i.series < max) porSerie(i, +i.series + 1); } };
    sobe(4); if (k() < TEMPO[0] && trabalho(s).length < BLOCOS[1]) poeBloco(); sobe(4);
    // ainda curto com 6 blocos: entra exercício novo nos blocos de força
    const encher = () => { for (const [, ...ex] of lista) for (const e of ex) { if (k() >= TEMPO[0]) break; const b = deForca(s).filter((x) => !(+x.voltas > 1) && !/emom|amrap/i.test(`${x.modo || ""} ${x.nome || ""}`)).sort((x, y) => x.itens.length - y.itens.length)[0]; if (b && !tem(e[0])) b.itens.push(itemForca(e, leve)); } };
    encher();
    sobe(5);
    for (const alvo of [75, 90, 120]) for (const i of forca()) { if (k() >= TEMPO[0]) break; if ((+i.desc || 0) < alvo) i.desc = alvo; }
    if (k() > TEMPO[1]) { encurtar(s, TEMPO[1], 3); encher(); }
    // acabamento: descanso sobe de 5 em 5 s até fechar os 60 min
    for (let g = 0; g < 40 && k() < TEMPO[0]; g++) for (const i of forca()) { if (k() >= TEMPO[0]) break; i.desc = (+i.desc || 0) + 5; }
    s.min = k() || s.min;
    return s;
  }

  // ===== semana inteira =====
  /* a corrida entra com o texto da planilha como está, quando a IA não a trouxe */
  function corridaSimples(t) {
    const km = t.match(/(\d+(?:[.,]\d+)?)\s*km\b/i), min = t.match(/(\d+)\s*min/i);
    return { titulo: "Corrida da planilha", desc: "", km: km ? parseFloat(km[1].replace(",", ".")) : 0, min: min ? +min[1] : 0, rpe: 0, zonas: [0, 0, 0, 0, 0], passos: t.split(/\n+/).map((x) => x.trim()).filter(Boolean), obs: "" };
  }
  /* o: { n: número da semana, corridas: 7 textos da planilha, curto: pedido de treino curto } */
  function aplicarSemana(w, o) {
    o = o || {};
    if (o.n) w.fase = fase(o.n);
    if (Array.isArray(o.corridas)) {
      // corrida só nos dias da planilha: nem inventada, nem esquecida
      w.dias.forEach((d, i) => { const t = String(o.corridas[i] || "").trim(); d.pace.corrida = t ? d.pace.corrida || corridaSimples(t) : null; });
      if (o.corridas.some((t) => String(t || "").trim())) delete w.semCorridas; else w.semCorridas = true;
    }
    w.dias.forEach((d, i) => {
      if (!d.pace.corrida) d.pace.corrida = null;
      if (!o.curto) { completar(d.power, "power", i, { fase: w.fase }); ["a", "b"].forEach((x) => completar(d.pace[x], "pace", i, { fase: w.fase, corrida: d.pace.corrida, slot: x })); }
      [d.power, d.pace.a, d.pace.b].forEach((s) => { const k = kpiMin(s); if (s && k) s.min = k; });
    });
    return w;
  }
  /* pedido que quer treino curto de propósito: viagem, doente ou uma duração menor que 60 min */
  function pedeCurto(p) {
    p = String(p || "");
    if (/modo viagem|modo doente|troque por mobilidade|curtinho|mais curto/i.test(p)) return true;
    for (const m of p.matchAll(/(?:treinos?|sess(?:ão|ões)|no máximo|até|só|apenas)\b[^.;:\d]{0,25}(?:\d+\s*a\s*)?(\d+)\s*min/gi)) if (+m[1] >= 15 && +m[1] < TEMPO[0]) return true;
    return false;
  }

  // ===== o texto das regras, para a IA e para a tela "Regras do treino" =====
  const textoIA = (who) => `REGRAS FIXAS (acima de qualquer outra regra de volume, fase, descarga, prontidão ou ciclo): de segunda a sábado, cada sessão tem de ${TEMPO[0]} a ${TEMPO[1]} min REAIS e de ${BLOCOS[0]} a ${BLOCOS[1]} BLOCOS DE TRABALHO depois do aquecimento, com 8 a 10 exercícios${who === "power" ? ` (o sábado é opcional: treino completo ou descanso; o dia de aeróbico contínuo em Z2 pode ter só o bloco longo, com no mínimo ${TEMPO[0]} min)` : `, sendo pelo menos ${FORCA_PACE} de força, e aquecimento de até ${AQUEC_MAX} min sem corrida`}. Domingo: regenerativo de ${TEMPO_DOMINGO[0]} a ${TEMPO_DOMINGO[1]} min reais. Quando for preciso aliviar, reduza carga e esforço, NUNCA o tempo nem o número de blocos.`;
  const resumo = (np, na) => [
    ["Para os dois", [
      `Segunda a sábado: de ${TEMPO[0]} a ${TEMPO[1]} min reais e de ${BLOCOS[0]} a ${BLOCOS[1]} blocos de trabalho, sem contar o aquecimento.`,
      `Domingo: regenerativo, de ${TEMPO_DOMINGO[0]} a ${TEMPO_DOMINGO[1]} min.`,
      "Prontidão baixa: mesma duração, com menos carga e esforço. Se estiver muito baixa, vira recuperação ativa.",
      "Viagem, doente ou um tempo menor pedido por vocês: aí o treino pode ser mais curto."]],
    [np, ["Sábado é opcional: treino completo ou descanso.", `Dia de aeróbico contínuo (Z2): pode ser um bloco só, com no mínimo ${TEMPO[0]} min.`]],
    [na, [
      `Pelo menos ${FORCA_PACE} blocos de força por treino.`,
      `Aquecimento de até ${AQUEC_MAX} min, com air bike ou remo, nunca corrida.`,
      "Corridas só as da planilha. Semana sem planilha fica sem corridas."]],
    ["Orientação para a IA", ["Dia de corrida da " + na + ": inferiores. Dia sem corrida: superiores ou funcional.", "Exercícios variam toda semana; o levantamento principal se mantém durante o ciclo."]],
    ["Ciclo de 4 semanas da força da " + na, FASES.map((f) => f.txt + ".")],
    ["Semana", ["Vale sempre a semana da data de hoje. A próxima é montada sozinha no domingo às 19h."]]];

  return { TEMPO, TEMPO_DOMINGO, BLOCOS, FORCA_PACE, AQUEC_MAX, KPI, FASES, fase, faixa, kpiItem, blocoSeg, kpiMin, descanso, trabalho, deForca, aquecSeg, aquecCorrida, aerobica, problemas, correcaoIA, completar, corridaSimples, aplicarSemana, pedeCurto, textoIA, resumo };
});
