/* Kundendatenbank – Zusatzfunktionen der iPhone/iPad/Mac-App (Capacitor)
 * Wird nur in der installierten App geladen, nie im Browser.
 *  - Face ID: App-Sperre beim Start und nach längerer Pause
 *  - Kalender: Termine automatisch in einen gewählten Apple-Kalender eintragen und aktuell halten
 *  - Mitteilungen: Hotel buchen (6 Wochen vorher), Termin am Vortag, offene ToDos nach dem Termin
 *  - Dateien (CSV, Kalenderdateien) über das Teilen-Menü weitergeben
 *  - Neue Version der Web-App automatisch übernehmen
 * Die Einstellungen gelten nur für dieses Gerät (Gerätespeicher).
 */
(() => {
"use strict";

const NATIV_KEY = "kdb_nativ_v1";
const KAL_KEY = "kdb_kalender_map_v1";
const SPERRE_NACH_MS = 60 * 1000;          // nach 1 Minute im Hintergrund erneut Face ID
const KALENDER_RUECKBLICK_TAGE = 30;       // ältere Termine nicht neu eintragen
const MAX_MITTEILUNGEN = 60;               // iOS erlaubt höchstens 64 geplante Mitteilungen

const P = () => {
  const c = window;
  return {
    App: c.capacitorApp?.App,
    Kal: c.capacitorCapacitorCalendar?.CapacitorCalendar,
    Mitt: c.capacitorLocalNotifications?.LocalNotifications,
    Bio: c.capacitorCapacitorBiometric?.NativeBiometric,
    Share: c.capacitorShare?.Share,
    FS: c.capacitorFilesystemPluginCapacitor?.Filesystem,
    Splash: c.capacitorSplashScreen?.SplashScreen
  };
};

let api = null;
const lesen = (k, std) => { try { return {...std, ...JSON.parse(localStorage.getItem(k) || "null")}; } catch(e){ return {...std}; } };
const schreiben = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch(e){} };
const STD = {faceId: true, kalender: false, kalenderId: "", alarm: "tag", mittHotel: true, mittVortag: true, mittTodo: true};
let cfg = lesen(NATIV_KEY, STD);
const cfgSpeichern = () => schreiben(NATIV_KEY, cfg);
let kalMap = lesen(KAL_KEY, {});           // terminId -> {e: eventId, h: hash}
const kalMapSpeichern = () => schreiben(KAL_KEY, kalMap);
let kalender = null;                       // beschreibbare Kalender (für die Auswahl)
let status = {kal: "", mitt: ""};
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

/* ---------- Face ID ---------- */
let entsperrt = false, imHintergrund = 0, pruefeGerade = false;
const sperreZeigen = () => document.documentElement.classList.add("nativ-sperre");
const sperreWeg = () => { document.documentElement.classList.remove("nativ-sperre"); entsperrt = true; };
async function entsperren(){
  if(pruefeGerade) return;
  const {Bio} = P();
  if(!cfg.faceId || !Bio){ sperreWeg(); return; }
  pruefeGerade = true;
  const msg = document.getElementById("sperreMsg");
  try {
    const v = await Bio.isAvailable({useFallback: true});
    if(!v.isAvailable && !v.deviceIsSecure){ sperreWeg(); return; }   // kein Face ID und kein Code eingerichtet
    await Bio.verifyIdentity({reason: "Kundendatenbank entsperren", title: "Kundendatenbank", useFallback: true, fallbackTitle: "Code eingeben"});
    sperreWeg(); if(msg) msg.textContent = "";
  } catch(e){
    if(msg) msg.textContent = "Nicht entsperrt. Tippen Sie auf „Entsperren“, um es erneut zu versuchen.";
  } finally { pruefeGerade = false; }
}

/* ---------- Kalender ---------- */
const kalOk = async (anfragen) => {
  const {Kal} = P(); if(!Kal) return false;
  try {
    const r = anfragen ? await Kal.requestFullCalendarAccess() : await Kal.checkPermission({scope: "readCalendar"});
    return r?.result === "granted";
  } catch(e){ return false; }
};
async function kalenderLaden(){
  const {Kal} = P(); if(!Kal) return;
  try {
    const {result} = await Kal.listCalendars();
    kalender = (result || []).filter(k => k.allowsContentModifications !== false && !k.isSubscribed)
      .map(k => ({id: k.id, titel: k.title || "Kalender", konto: k.source?.title || k.accountName || ""}))
      .sort((a, b) => (a.konto + a.titel).localeCompare(b.konto + b.titel, "de"));
  } catch(e){ kalender = []; }
}
const plusTag = (iso, n) => { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const ms = (iso, zeit) => { const [h, m] = (zeit || "00:00").split(":").map(Number); const d = new Date(iso + "T00:00:00"); d.setHours(h || 0, m || 0, 0, 0); return d.getTime(); };
const terminLink = id => api.appUrl() + "#termin=" + id;
function ereignis(t){
  const k = api.kunden().get(t.kundeId);
  const name = k?.name || "Kunde";
  const ganztags = !/^\d{1,2}:\d{2}/.test(t.uhrzeit || "");
  const start = ganztags ? ms(t.datum) : ms(t.datum, t.uhrzeit);
  const ende = ganztags ? ms(plusTag(t.datum, 1)) : start + 8 * 3600e3;
  const alarm = cfg.alarm === "keine" ? [] : cfg.alarm === "stunde" ? (ganztags ? [-900] : [-60]) : (ganztags ? [-900] : [-1440]);
  return {
    title: `${name}${t.schulungsart ? " – " + t.schulungsart : ""}`,
    startDate: start, endDate: ende, isAllDay: ganztags,
    location: t.ort || k?.ort || "",
    description: [`Kunde: ${name}`, t.schulungsart ? `Schulungsart: ${t.schulungsart}` : "", t.teilnehmer ? `Teilnehmer: ${t.teilnehmer}` : "",
      t.notizen ? `Notizen: ${t.notizen}` : "", "Eingetragen von der Kundendatenbank – Änderungen bitte dort vornehmen."].filter(Boolean).join("\n"),
    url: terminLink(t.id),
    alerts: alarm
  };
}
const hash = o => { const s = JSON.stringify(o); let h = 0; for(let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return String(h); };
const sollImKalender = t => t && t.datum && t.kundeId && t.status !== "abgesagt";

let kalLaeuft = false, kalNochmal = false;
async function kalenderAbgleichen(manuell){
  if(!cfg.kalender || !cfg.kalenderId || !api.geladen()) return;
  if(kalLaeuft){ kalNochmal = true; return; }
  const {Kal} = P(); if(!Kal) return;
  kalLaeuft = true;
  let neu = 0, geaendert = 0, entfernt = 0, fehler = 0;
  try {
    if(!(await kalOk(false))){ status.kal = "Kein Zugriff auf den Kalender – bitte in den iOS-Einstellungen erlauben."; return; }
    const termine = api.termine();
    const grenze = plusTag(api.todayISO(), -KALENDER_RUECKBLICK_TAGE);
    // Einträge entfernen, deren Termin gelöscht oder abgesagt wurde
    for(const [id, m] of Object.entries(kalMap)){
      const t = termine.get(id);
      if(sollImKalender(t)) continue;
      try { await Kal.deleteEvent({id: m.e}); entfernt++; } catch(e){ /* schon gelöscht */ }
      delete kalMap[id];
    }
    // Neue Einträge anlegen, geänderte aktualisieren
    for(const t of termine.values()){
      if(!sollImKalender(t)) continue;
      const m = kalMap[t.id];
      if(!m && t.datum < grenze) continue;
      const e = ereignis(t), h = hash([e, cfg.kalenderId]);
      if(m && m.h === h) continue;
      try {
        if(m){
          let vorhanden = false;
          try { vorhanden = !!(await Kal.getEventById({id: m.e}))?.event; } catch(x){}
          if(vorhanden){ await Kal.modifyEvent({id: m.e, calendarId: cfg.kalenderId, ...e}); kalMap[t.id] = {e: m.e, h}; geaendert++; continue; }
        }
        // Eintrag schon vorhanden (z. B. von einem anderen Gerät über iCloud)? Dann übernehmen statt doppelt anlegen.
        let fremd = null;
        try {
          const {result} = await Kal.listEventsInRange({from: ms(t.datum) - 864e5, to: ms(plusTag(t.datum, 2)), calendarIds: [cfg.kalenderId]});
          fremd = (result || []).find(x => (x.url || "").endsWith("#termin=" + t.id));
        } catch(x){}
        if(fremd){ await Kal.modifyEvent({id: fremd.id, calendarId: cfg.kalenderId, ...e}); kalMap[t.id] = {e: fremd.id, h}; geaendert++; continue; }
        const r = await Kal.createEvent({calendarId: cfg.kalenderId, commit: true, ...e});
        if(r?.id){ kalMap[t.id] = {e: r.id, h}; neu++; }
      } catch(x){ fehler++; console.warn("Kalender:", x?.message || x); }
    }
    kalMapSpeichern();
    const teile = [neu && `${neu} neu`, geaendert && `${geaendert} aktualisiert`, entfernt && `${entfernt} entfernt`, fehler && `${fehler} Fehler`].filter(Boolean);
    status.kal = `Zuletzt abgeglichen: ${new Date().toLocaleString("de-DE", {dateStyle: "short", timeStyle: "short"})} · ${Object.keys(kalMap).length} Einträge${teile.length ? " (" + teile.join(", ") + ")" : ""}`;
    if(manuell) api.toast(teile.length ? "Kalender: " + teile.join(", ") : "Kalender ist aktuell");
  } finally {
    kalLaeuft = false;
    statusZeigen();
    if(kalNochmal){ kalNochmal = false; setTimeout(kalenderAbgleichen, 500); }
  }
}
// Alle von der App angelegten Einträge aus dem Kalender entfernen (beim Ausschalten oder Kalenderwechsel)
async function kalenderLeeren(){
  const {Kal} = P(); if(!Kal) return 0;
  const ids = Object.values(kalMap).map(m => m.e);
  let n = 0;
  for(const id of ids){ try { await Kal.deleteEvent({id}); n++; } catch(e){} }
  kalMap = {}; kalMapSpeichern();
  return n;
}

/* ---------- Mitteilungen ---------- */
const mittOk = async (anfragen) => {
  const {Mitt} = P(); if(!Mitt) return false;
  try { const r = anfragen ? await Mitt.requestPermissions() : await Mitt.checkPermissions(); return r?.display === "granted"; } catch(e){ return false; }
};
const mittId = s => { let h = 0; for(let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h) % 2000000000 + 1; };
const um = (iso, h, m = 0) => { const d = new Date(iso + "T00:00:00"); d.setHours(h, m, 0, 0); return d; };
function mitteilungenBerechnen(){
  const jetzt = Date.now(), heute = api.todayISO(), out = [];
  for(const t of api.termine().values()){
    if(!t.datum || t.status === "abgesagt") continue;
    const name = api.kName(t.kundeId), art = t.schulungsart ? " – " + t.schulungsart : "";
    if(cfg.mittHotel && api.hotelOffen(t)){
      const tag = plusTag(t.datum, -api.HOTEL_VORLAUF_TAGE);
      // Frist schon begonnen: am nächsten Morgen erinnern (bis die Buchung eingetragen ist, jeden Tag erneut)
      let at = um(tag > heute ? tag : heute, 8);
      if(at.getTime() <= jetzt + 60e3) at = um(plusTag(heute, 1), 8);
      const rest = Math.round((um(t.datum, 8) - at) / 864e5);
      out.push({id: mittId(t.id + "hotel"), title: "🏨 Hotel buchen", body: `${name} am ${api.fmtDate(t.datum)}${art} – noch ${rest} Tage bis zum Termin.`, at, terminId: t.id});
    }
    if(cfg.mittVortag && t.datum > heute){
      out.push({id: mittId(t.id + "vortag"), title: "📅 Morgen: " + name, body: `${t.uhrzeit ? t.uhrzeit + " Uhr · " : ""}${t.schulungsart || "Termin"}${t.ort ? " · " + t.ort : ""}`, at: um(plusTag(t.datum, -1), 18), terminId: t.id});
    }
    if(cfg.mittTodo){
      // Zwei Tage nach dem Termin an offene Punkte erinnern (Bericht, Bescheinigungen, Rechnung)
      const tag = plusTag(t.datum, 2);
      if(tag >= heute){
        const offen = ["bericht", "bescheinigung", "rechnung"].filter(k => (t[k]?.st || "offen") === "offen");
        if(offen.length) out.push({id: mittId(t.id + "todo"), title: "✅ Offene Punkte: " + name, body: offen.map(k => api.ITEMS[k]).join(", ") + ` zum Termin vom ${api.fmtDate(t.datum)}`, at: um(tag, 9), terminId: t.id});
      }
    }
  }
  return out.filter(n => n.at.getTime() > jetzt + 60e3).sort((a, b) => a.at - b.at).slice(0, MAX_MITTEILUNGEN);
}
let mittLaeuft = false, mittNochmal = false, mittZuletzt = "";
async function mitteilungenPlanen(){
  const {Mitt} = P(); if(!Mitt || !api.geladen()) return;
  if(mittLaeuft){ mittNochmal = true; return; }
  mittLaeuft = true;
  try {
    const an = cfg.mittHotel || cfg.mittVortag || cfg.mittTodo;
    const liste = an && await mittOk(false) ? mitteilungenBerechnen() : [];
    const sig = hash(liste.map(n => [n.id, n.title, n.body, +n.at]));
    if(sig === mittZuletzt) return;
    const {notifications: alt} = await Mitt.getPending();
    if(alt?.length) await Mitt.cancel({notifications: alt.map(n => ({id: n.id}))});
    if(liste.length) await Mitt.schedule({notifications: liste.map(n => ({id: n.id, title: n.title, body: n.body, schedule: {at: n.at, allowWhileIdle: true}, extra: {terminId: n.terminId}}))});
    mittZuletzt = sig;
    status.mitt = an ? (liste.length ? `${liste.length} Mitteilungen geplant, nächste: ${liste[0].at.toLocaleString("de-DE", {dateStyle: "short", timeStyle: "short"})}` : "Zurzeit keine Mitteilungen geplant") : "";
  } catch(e){ console.warn("Mitteilungen:", e?.message || e); }
  finally {
    mittLaeuft = false; statusZeigen();
    if(mittNochmal){ mittNochmal = false; setTimeout(mitteilungenPlanen, 500); }
  }
}

/* ---------- Einstellungen (Terminplanung) ---------- */
function statusZeigen(){
  const a = document.getElementById("na_kal_status"); if(a) a.textContent = status.kal;
  const b = document.getElementById("na_mitt_status"); if(b) b.textContent = status.mitt;
}
function einstellungenHtml(){
  const kalOpts = (kalender || []).map(k => `<option value="${esc(k.id)}" ${k.id === cfg.kalenderId ? "selected" : ""}>${esc(k.titel)}${k.konto ? " (" + esc(k.konto) + ")" : ""}</option>`).join("");
  const chk = (id, an, text) => `<label class="chk"><input type="checkbox" id="${id}" ${an ? "checked" : ""}> ${text}</label>`;
  return `<section class="card">
    <h2>📱 App auf diesem Gerät</h2>
    ${chk("na_faceid", cfg.faceId, "Mit Face ID / Code schützen")}
    <p class="er-hint">Beim Öffnen und nach mehr als einer Minute im Hintergrund wird Face ID (oder der Gerätecode) abgefragt.</p>
    <h3 style="margin:14px 0 6px">Kalender</h3>
    ${chk("na_kal", cfg.kalender, "Termine automatisch in den Kalender eintragen")}
    <div class="grid" ${cfg.kalender ? "" : "hidden"} id="na_kal_box">
      <div class="field"><label for="na_kal_id">Kalender</label><select id="na_kal_id"><option value="">– bitte wählen –</option>${kalOpts}<option value="__neu">+ Neuen Kalender „Kundendatenbank“ anlegen</option></select></div>
      <div class="field"><label for="na_alarm">Erinnerung</label><select id="na_alarm">
        <option value="tag" ${cfg.alarm === "tag" ? "selected" : ""}>1 Tag vorher</option>
        <option value="stunde" ${cfg.alarm === "stunde" ? "selected" : ""}>1 Stunde vorher (ganztägig: Vortag 9 Uhr)</option>
        <option value="keine" ${cfg.alarm === "keine" ? "selected" : ""}>keine</option></select></div>
    </div>
    <div class="tn-actions" ${cfg.kalender ? "" : "hidden"} id="na_kal_aktionen"><button class="btn small" type="button" id="na_kal_jetzt">Jetzt abgleichen</button></div>
    <p class="er-hint" id="na_kal_status">${esc(status.kal)}</p>
    <p class="er-hint">Neue, geänderte und abgesagte Termine werden automatisch übernommen. Bitte nur auf <strong>einem</strong> Gerät einschalten – über iCloud erscheinen die Einträge auf allen Geräten.</p>
    <h3 style="margin:14px 0 6px">Mitteilungen</h3>
    ${chk("na_m_hotel", cfg.mittHotel, "Hotel buchen – 6 Wochen vor dem Termin, 8 Uhr")}
    ${chk("na_m_vortag", cfg.mittVortag, "Termin am Vortag – 18 Uhr")}
    ${chk("na_m_todo", cfg.mittTodo, "Offene Punkte (Bericht, Bescheinigungen, Rechnung) – 2 Tage nach dem Termin, 9 Uhr")}
    <p class="er-hint" id="na_mitt_status">${esc(status.mitt)}</p>
  </section>`;
}
function einstellungenBinden(){
  const $ = id => document.getElementById(id);
  if(!$("na_faceid")) return;
  if(cfg.kalender && kalender === null) kalenderLaden().then(() => api.render());
  $("na_faceid").onchange = async e => {
    if(!e.target.checked){
      // Ausschalten nur nach Bestätigung mit Face ID
      try { await P().Bio.verifyIdentity({reason: "Face ID-Schutz ausschalten", useFallback: true}); } catch(x){ e.target.checked = true; return; }
    }
    cfg.faceId = e.target.checked; cfgSpeichern();
    try { localStorage.setItem("kdb_faceid", cfg.faceId ? "1" : "0"); } catch(x){}
  };
  $("na_kal").onchange = async e => {
    if(e.target.checked){
      if(!(await kalOk(true))){ e.target.checked = false; api.toast("Kein Zugriff auf den Kalender. Bitte in Einstellungen → Datenschutz → Kalender erlauben."); return; }
      cfg.kalender = true; cfgSpeichern(); await kalenderLaden(); api.render();
      if(cfg.kalenderId) kalenderAbgleichen(true); else api.toast("Bitte den Kalender wählen");
    } else {
      cfg.kalender = false; cfgSpeichern();
      const weg = Object.keys(kalMap).length && confirm("Sollen die von der App eingetragenen Kalendereinträge entfernt werden?");
      if(weg){ const n = await kalenderLeeren(); api.toast(`${n} Kalendereinträge entfernt`); }
      status.kal = ""; api.render();
    }
  };
  $("na_kal_id").onchange = async e => {
    let id = e.target.value;
    if(id === "__neu"){
      try {
        const r = await P().Kal.createCalendar({title: "Kundendatenbank", color: "#e8710a"});
        id = r?.result || r?.id || "";
        await kalenderLaden();
      } catch(x){ api.toast("Kalender konnte nicht angelegt werden: " + (x?.message || x)); id = cfg.kalenderId; }
    }
    if(id && cfg.kalenderId && id !== cfg.kalenderId && Object.keys(kalMap).length){
      // Beim Wechsel die Einträge im bisherigen Kalender entfernen, damit nichts doppelt ist
      await kalenderLeeren();
    }
    cfg.kalenderId = id; cfgSpeichern(); api.render();
    if(id) kalenderAbgleichen(true);
  };
  $("na_alarm").onchange = e => { cfg.alarm = e.target.value; cfgSpeichern(); kalenderAbgleichen(true); };
  $("na_kal_jetzt").onclick = () => kalenderAbgleichen(true);
  const mitt = (id, key) => $(id).onchange = async e => {
    if(e.target.checked && !(await mittOk(true))){ e.target.checked = false; api.toast("Mitteilungen sind nicht erlaubt. Bitte in Einstellungen → Mitteilungen → Kundendatenbank erlauben."); return; }
    cfg[key] = e.target.checked; cfgSpeichern(); mittZuletzt = ""; mitteilungenPlanen();
  };
  mitt("na_m_hotel", "mittHotel"); mitt("na_m_vortag", "mittVortag"); mitt("na_m_todo", "mittTodo");
  statusZeigen();
}

/* ---------- Dateien teilen ---------- */
async function dateiTeilen(name, inhalt, titel){
  const {FS, Share} = P();
  try {
    const r = await FS.writeFile({path: name, data: inhalt, directory: "CACHE", encoding: "utf8"});
    await Share.share({title: titel || name, files: [r.uri]});
  } catch(e){
    if(!/cancel/i.test(e?.message || "")) api.toast("Teilen fehlgeschlagen: " + (e?.message || e));
  }
}
// Einzelne Erinnerung (z. B. "Bericht fertigstellen") direkt in den Kalender eintragen
async function erinnerungEintragen({titel, datum, zeit, notiz}){
  const {Kal} = P();
  if(!(await kalOk(true))){ api.toast("Kein Zugriff auf den Kalender. Bitte in den iOS-Einstellungen erlauben."); return; }
  const start = ms(datum, zeit || "09:00");
  try {
    await Kal.createEvent({title: titel, startDate: start, endDate: start + 30 * 60e3, description: notiz, alerts: [0], commit: true, ...(cfg.kalender && cfg.kalenderId ? {calendarId: cfg.kalenderId} : {})});
    api.toast(`Erinnerung am ${api.fmtDate(datum)} um ${zeit || "09:00"} Uhr im Kalender eingetragen`);
  } catch(e){ api.toast("Kalendereintrag fehlgeschlagen: " + (e?.message || e)); }
}

/* ---------- Neue Version der Web-App ---------- */
async function versionPruefen(){
  try {
    const txt = await (await fetch("sw.js", {cache: "no-store"})).text();
    const v = (txt.match(/VERSION\s*=\s*["']v?([\d.]+)["']/) || [])[1];
    if(v && v !== api.APP_VERSION) api.neuLaden();
  } catch(e){}
}

/* ---------- Abgleich nach Datenänderungen ---------- */
let timer = null;
function aenderung(){
  clearTimeout(timer);
  timer = setTimeout(() => { kalenderAbgleichen(); mitteilungenPlanen(); }, 1500);
}

/* ---------- Start ---------- */
async function init(appApi){
  api = appApi;
  const {App, Mitt, Splash} = P();
  try { Splash?.hide(); } catch(e){}
  document.getElementById("sperreBtn")?.addEventListener("click", entsperren);
  if(cfg.faceId) entsperren(); else sperreWeg();
  App?.addListener("pause", () => { imHintergrund = Date.now(); if(cfg.faceId) sperreZeigen(); });
  App?.addListener("resume", () => {
    if(cfg.faceId){ if(entsperrt && Date.now() - imHintergrund < SPERRE_NACH_MS) sperreWeg(); else { entsperrt = false; sperreZeigen(); entsperren(); } }
    if(Date.now() - imHintergrund > 20000) versionPruefen();
    aenderung();
  });
  // Tipp auf eine Mitteilung öffnet den Termin
  Mitt?.addListener("localNotificationActionPerformed", a => {
    const id = a?.notification?.extra?.terminId;
    if(id) api.terminOeffnen(id);
  });
  setInterval(versionPruefen, 30 * 60 * 1000);
}

window.KDBNativ = {init, aenderung, einstellungenHtml, einstellungenBinden, dateiTeilen, erinnerungEintragen};
})();
