// Service worker do Pace & Power: deixa o app abrir sem internet.
// - A página (index.html) é sempre buscada na rede primeiro; a cópia guardada só é usada sem conexão.
//   Assim cada atualização publicada na Vercel chega na hora, sem ficar presa numa versão velha.
// - Arquivos fixos de terceiros (Firebase, fontes, bibliotecas) vêm da cópia guardada e se atualizam por trás.
// - Nada de dados: Firestore, login e a IA (/api) nunca passam por aqui.
const CACHE = "pp-v3";
const FIXOS = ["/", "/regras.js", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-180.png"];
const CDN = /^https:\/\/(www\.gstatic\.com\/firebasejs\/|fonts\.googleapis\.com\/|fonts\.gstatic\.com\/|cdnjs\.cloudflare\.com\/)/;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FIXOS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
// lembretes: mostra a notificação que o servidor mandou e, ao tocar, abre o app
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "Pace & Power", {
    body: d.body || "", tag: d.tag || "pp", icon: "/icons/icon-192.png", badge: "/icons/icon-192.png", data: { url: d.url || "/" }
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    for (const c of cs) { if ("focus" in c) return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // páginas do app: rede primeiro, cópia guardada se estiver sem internet
  if (req.mode === "navigate" && url.origin === location.origin) {
    e.respondWith(
      fetch(req).then((r) => {
        // o Safari no modo app (ícone da tela inicial) recusa página que veio de redirecionamento: entrega uma cópia limpa
        const limpa = r.redirected ? r.text().then((t) => new Response(t, { status: r.status, headers: r.headers })) : Promise.resolve(r);
        return limpa.then((ok) => { if (ok.ok) { const c = ok.clone(); caches.open(CACHE).then((k) => k.put("/", c)); } return ok; });
      })
        .catch(() => caches.match("/").then((m) => m || fetch(req)))
    );
    return;
  }
  // regras dos treinos: rede primeiro, para andar sempre junto com a página; cópia guardada sem internet
  if (url.origin === location.origin && url.pathname === "/regras.js") {
    e.respondWith(fetch(req).then((r) => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then((k) => k.put("/regras.js", c)); } return r; }).catch(() => caches.match("/regras.js")));
    return;
  }
  // ícones, manifesto e miniaturas dos exercícios (/mov/): cópia guardada; a primeira vez vem da rede e fica guardada
  if (url.origin === location.origin && (url.pathname.startsWith("/icons/") || url.pathname.startsWith("/mov/") || url.pathname === "/manifest.webmanifest")) {
    e.respondWith(caches.match(req).then((m) => m || fetch(req).then((r) => {
      if (r.ok && url.pathname.startsWith("/mov/")) { const c = r.clone(); caches.open(CACHE).then((k) => k.put(req, c)); }
      return r;
    })));
    return;
  }
  // Firebase, fontes e bibliotecas: cópia guardada na hora e atualização por trás
  // e a biblioteca de referência (/conhecimento.json), do mesmo jeito: abre sem internet e a versão nova chega na próxima abertura
  if (CDN.test(req.url) || (url.origin === location.origin && url.pathname === "/conhecimento.json")) {
    e.respondWith(
      caches.match(req).then((m) => {
        const rede = fetch(req).then((r) => { if (r.ok || r.type === "opaque") { const c = r.clone(); caches.open(CACHE).then((k) => k.put(req, c)); } return r; }).catch(() => m);
        return m || rede;
      })
    );
  }
});
