// Service Worker: hält die App-Dateien auf dem Gerät vor, damit die App schnell
// startet und auch ohne Netz geöffnet werden kann. Daten aus Supabase werden hier
// NICHT zwischengespeichert (das macht die App selbst als Lesekopie).
const VERSION = "v26.12.26";
const CACHE = "kundendatenbank-" + VERSION;
const SHELL = [
  "./", "./index.html", "./app.js", "./config.js", "./manifest.webmanifest",
  "./vendor/supabase.js", "./hilfe/index.html", "./hilfe/handbuch.html", "./hilfe/hilfe.css", "./hilfe/hilfe.js",
  ...["tab-todos", "tab-termine", "tab-kunden", "tab-emails", "tab-jahresberichte-c", "tab-planung", "tab-hotels-c", "tab-auswertung",
       "dlg-termin-c", "dlg-kunde-c", "dlg-sicherheit-c", "mail-karte-c", "mfa", "iphone-todos"].map(n => "./hilfe/bilder/" + n + ".png"),
  "./icons/logo.png", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon.png", "./icons/favicon.png"
];

self.addEventListener("install", e => {
  // cache: "reload" – frisch vom Server holen, nicht aus dem Browser-Zwischenspeicher (GitHub Pages: 10 Minuten)
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, {cache: "reload"})))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Netzwerk zuerst (damit Updates sofort ankommen), bei fehlendem Netz aus dem Speicher.
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith(
    // cache: "no-cache" – beim Server nachfragen (ETag), damit eine neue Version sofort ankommt
    // (Seitenaufrufe „navigate“ lassen sich nicht mit Optionen kopieren – dann nur die Adresse übernehmen)
    fetch(e.request.mode === "navigate" ? new Request(e.request.url, {cache: "no-cache"}) : new Request(e.request, {cache: "no-cache"})).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match("./index.html")))
  );
});
