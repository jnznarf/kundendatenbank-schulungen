/* Kundendatenbank Schulungen – App-Logik
 * Daten: Supabase (Postgres) mit Echtzeit-Abgleich zwischen allen Geräten.
 * Ohne Netz: letzte Lesekopie aus dem Gerätespeicher (nur ansehen, nicht ändern).
 */
(() => {
"use strict";

// Versionsnummer der App – bei jeder Veröffentlichung zusammen mit VERSION in sw.js erhöhen
const APP_VERSION = "11";

const SCHULUNGSARTEN = [
  "Unterweisung nach Kap. 1.3 ADR/RID",
  "ADR-Fahrerschulung Basiskurs",
  "ADR-Fahrerschulung Aufbaukurs Tank",
  "ADR-Fahrerschulung Auffrischung",
  "Gefahrgutbeauftragter Fortbildung",
  "IATA-DGR Luftfracht",
  "IMDG-Code Seeverkehr",
  "Ladungssicherung",
  "Betriebsbegehung / Audit",
  "Beratung"
];
const ITEMS = {bericht:"Bericht", bescheinigung:"Bescheinigungen", rechnung:"Rechnung", zahlung:"Zahlung", univelop:"UNIVELOP"};
const UEBERFAELLIG_TAGE = 14;
const BERICHTSARTEN = ["Besuchsbericht","Überwachungsbericht","Audit","Gutachten"];
const AUFTRAGGEBER = {strober:"Strober und Partner", eigen:"Eigene Kunden"};
const HON_FELDER = {
  eigen: [["tagessatz","Tagessatz (€)"],["km","Kilometersatz (€ pro km)"],["seminarunterlagen","Seminarunterlagen (€)"],["uebernachtung","Übernachtungspauschale (€)"],["buerotag","Bürotagessatz Jahresbericht (€)"],["jahrespauschale","Jahrespauschale (€)"]],
  strober: [["tagessatz","Tagessatz (€)"],["bericht_prozent","Bericht-Zuschlag (% vom Tagessatz)"],["stundensatz","Stundensatz (€)"],["km","Kilometersatz (€ pro km)"],["buerotag","Strober Bürotag (€)"]]
};
const STROBER_ART = {gb:"Gb-Kunde", schulung:"Schulungskunde"};
// Welche Honorarfelder gelten: bei Strober haben nur Gb-Kunden Bürotag und Bericht-Zuschlag
const honFelder = (ag, art) => ag === "strober" ? HON_FELDER.strober.filter(([key]) => !["buerotag","bericht_prozent"].includes(key) || art === "gb") : HON_FELDER.eigen;
const isGb = id => { const k = kunden.get(id); return k?.auftraggeber === "strober" && k?.stroberArt === "gb"; };
// Gesamttagessatz = Tagessatz + Bericht-Zuschlag in %
function gesamtTagessatz(hon){
  const t = nnum(hon?.tagessatz), p = nnum(hon?.bericht_prozent);
  if(t === null) return null;
  return {tag: t, prozent: p || 0, bericht: t * (p || 0) / 100, gesamt: t * (1 + (p || 0) / 100)};
}
const fmtPct = v => (+v).toLocaleString("de-DE", {maximumFractionDigits:2}) + " %";
const agLabel = k => k?.auftraggeber === "strober" ? "Strober und Partner" + (STROBER_ART[k.stroberArt] ? " · " + STROBER_ART[k.stroberArt] : "") : "Eigene Kunden";
const HON_KURZ = {tagessatz:"Tagessatz", stundensatz:"Stundensatz", km:"km", seminarunterlagen:"Unterlagen", uebernachtung:"Übernachtung", buerotag:"Bürotag JB", bericht_prozent:"Bericht", jahrespauschale:"Jahrespauschale"};
const HON_ALL = ["tagessatz","bericht_prozent","stundensatz","km","seminarunterlagen","uebernachtung","buerotag","jahrespauschale"];
// Vorbelegung für neue Kunden bzw. beim Umstellen (nur leere Felder)
const HON_STANDARD = {eigen:{km:0.70}, strober:{km:0.65}, gb:{tagessatz:700, bericht_prozent:25, buerotag:700}, schulung:{tagessatz:800}};
const SNAP_KEY = "kdb_snapshot_v1";
const CFG_KEY = "kdb_config_v1";

let sb = null, channel = null;
let session = null;
let kunden = new Map(), termine = new Map();
let loaded = false, offlineMode = false, liveState = "wait";
let view = "todos";
let openDialog = null; // {type, id, stamp}
const ui = {todoFilter:null, q:"", ag:"", kunde:"", status:"alle", kq:"", kag:""};

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const todayISO = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset()*60000).toISOString().slice(0,10); };
const fmtDate = iso => { if(!iso) return "–"; const [y,m,d] = String(iso).slice(0,10).split("-"); return `${d}.${m}.${y}`; };
const daysSince = iso => iso ? Math.round((new Date(todayISO()) - new Date(String(iso).slice(0,10))) / 864e5) : 0;
const fmtEur = v => (v === "" || v == null || isNaN(+v)) ? "" : (+v).toLocaleString("de-DE",{style:"currency",currency:"EUR"});
const kName = id => kunden.get(id)?.name || "Unbekannter Kunde";
const agOf = id => kunden.get(id)?.auftraggeber || "eigen";
const agChip = (ag, art) => `<span class="chip ${ag==="strober"?"c-sp":"c-eigen"}">${ag==="strober" ? "Strober und Partner" + (STROBER_ART[art] ? " · " + STROBER_ART[art] : "") : "Eigener Kunde"}</span>`;
const kChip = id => { const k = kunden.get(id); return agChip(k?.auftraggeber || "eigen", k?.stroberArt); };
const fmtKm = v => (v === "" || v == null || isNaN(+v)) ? "" : (+v).toLocaleString("de-DE",{minimumFractionDigits:2, maximumFractionDigits:3}) + " €/km";
function honSummary(k){
  if(!k) return "";
  const parts = honFelder(k.auftraggeber, k.stroberArt)
    .filter(([key]) => k.hon?.[key] !== "" && k.hon?.[key] != null)
    .map(([key]) => {
      if(key === "bericht_prozent"){ const g = gesamtTagessatz(k.hon); return g ? `Bericht ${fmtPct(g.prozent)} (${fmtEur(g.bericht)}) · Gesamttagessatz ${fmtEur(g.gesamt)}` : `Bericht ${fmtPct(k.hon[key])}`; }
      return `${HON_KURZ[key]} ${key==="km" ? fmtKm(k.hon[key]) : fmtEur(k.hon[key])}`;
    });
  const hi = k.honInd || {};
  if(hi.betrag !== "" && hi.betrag != null) parts.push(`Individuell ${fmtEur(hi.betrag)}${hi.art==="stunde"?" je Std.":hi.art==="pauschal"?" pauschal":""}`);
  else if(hi.text) parts.push("Individuell: " + hi.text);
  return parts.join(" · ");
}
// Schulungsinhalte als Liste: ein Punkt je Zeile, gespeichert als "• Punkt"
const PUNKT = "• ";
const inhaltPunkte = text => String(text||"").split(/\r?\n/)
  .map(z => z.replace(/^\s*(?:[-–—•*·▪●◦]\s*|\d+[.)]\s+)/, "").trim()).filter(Boolean);
const inhaltListe = text => inhaltPunkte(text).map(x => PUNKT + x).join("\n");
// Fließtext an Komma/Semikolon in Punkte zerlegen (Kommas in Klammern bleiben erhalten)
const inhaltZerlegen = text => inhaltPunkte(text).flatMap(z => z.split(/[;,](?![^()]*\))/)).map(x => x.trim()).filter(Boolean).map(x => PUNKT + x).join("\n");
const ANREDEN = ["Herr","Frau","Divers"];
const tnText = p => [p.anrede, p.vorname, p.name].filter(Boolean).join(" ");
// Eine Zeile wie "Herr Max Mustermann", "Mustermann, Max" oder "Frau Dr. Anna Beispiel" zerlegen
function parseTeilnehmer(zeile){
  let z = zeile.replace(/[\t;]+/g, " ").replace(/\s+/g, " ").trim(); if(!z) return null;
  let anrede = "";
  const m = z.match(/^(Herr|Hr\.?|Frau|Fr\.?|Divers)\s+/i);
  if(m){ const a = m[1].toLowerCase(); anrede = a.startsWith("h") ? "Herr" : a.startsWith("f") ? "Frau" : "Divers"; z = z.slice(m[0].length); }
  if(z.includes(",")){ const [n, ...v] = z.split(","); return {anrede, vorname: v.join(",").trim(), name: n.trim()}; }
  const teile = z.split(" "); let name = teile.pop() || "";
  // Namenszusätze (von, van, de, zu …) gehören zum Nachnamen
  while(teile.length > 1 && /^(von|van|vom|zu|zum|zur|de|der|den|di|da|du|le|la|ten|ter)$/.test(teile[teile.length-1])) name = teile.pop() + " " + name;
  return {anrede, vorname: teile.join(" "), name};
}
function kundeOptions(ag, selected){
  return [...kunden.values()].filter(k => !ag || (k.auftraggeber||"eigen") === ag)
    .sort((a,b)=>a.name.localeCompare(b.name,"de"))
    .map(k => `<option value="${esc(k.id)}" ${selected===k.id?"selected":""}>${esc(k.name)}</option>`).join("");
}
const stOf = (t,k) => t?.[k]?.st || "offen";
const canWrite = () => !offlineMode && !!session;

/* ---------- Umwandlung Datenbankzeile <-> App-Modell ---------- */
const nz = v => (v === "" || v == null) ? null : v;
const nint = v => (v === "" || v == null || isNaN(parseInt(v,10))) ? null : parseInt(v,10);
const deNum = v => { let x = String(v).trim().replace(/\s|€/g, ""); if(x.includes(",")) x = x.replace(/\./g, "").replace(",", "."); return /^-?\d+(\.\d+)?$/.test(x) ? parseFloat(x) : NaN; };
const nnum = v => (v === "" || v == null || isNaN(deNum(v))) ? null : deNum(v);
const fmtEdit = v => (v === "" || v == null) ? "" : String(v).replace(".", ",");

function rowToKunde(r){ return {id:r.id, name:r.name, ansprechpartner:r.ansprechpartner||"", telefon:r.telefon||"", mobil:r.mobil||"", email:r.email||"",
  kundennr:r.kundennr||"", strasse:r.strasse||"", ort:r.ort||"", notizen:r.notizen||"",
  auftraggeber:r.auftraggeber||"eigen", stroberArt:r.strober_art||"",
  hon:Object.fromEntries(HON_ALL.map(key => [key, r["hon_"+key] ?? ""])),
  honInd:{betrag:r.hon_individuell_betrag ?? "", art:r.hon_individuell_art||"", text:r.hon_individuell_text||""},
  stamp:r.geaendert_am}; }
function kundeToRow(k){
  const ag = k.auftraggeber === "strober" ? "strober" : "eigen";
  const art = ag === "strober" && STROBER_ART[k.stroberArt] ? k.stroberArt : "";
  const erlaubt = new Set(honFelder(ag, art).map(x => x[0]));
  const r = {name:k.name, ansprechpartner:k.ansprechpartner||"", telefon:k.telefon||"", mobil:k.mobil||"", email:k.email||"",
    kundennr:k.kundennr||"", strasse:k.strasse||"", ort:k.ort||"", notizen:k.notizen||"", auftraggeber:ag, strober_art:art,
    hon_individuell_betrag:nnum(k.honInd?.betrag), hon_individuell_art:k.honInd?.art||"", hon_individuell_text:k.honInd?.text||""};
  for(const key of HON_ALL) r["hon_"+key] = erlaubt.has(key) ? nnum(k.hon?.[key]) : null;
  return r;
}
function rowToTermin(r){ return {
  id:r.id, kundeId:r.kunde_id, datum:r.datum||"", uhrzeit:r.uhrzeit||"", ort:r.ort||"", teilnehmer:r.teilnehmer ?? "",
  schulungsart:r.schulungsart||"", status:r.status||"geplant", notizen:r.notizen||"",
  bericht:{st:r.bericht_status||"offen", datum:r.bericht_datum||"", info:r.bericht_info||"", art:r.bericht_art||"", nr:r.bericht_nr||"", entwurf:r.bericht_entwurf_datum||""},
  bescheinigung:{st:r.besch_status||"offen", datum:r.besch_datum||"", anzahl:r.besch_anzahl ?? "", info:r.besch_info||""},
  rechnung:{st:r.rechnung_status||"offen", datum:r.rechnung_datum||"", nummer:r.rechnung_nr||"", betrag:r.rechnung_betrag ?? "", bezahltAm:r.bezahlt_am||""},
  km:r.km ?? "", strecke:r.strecke||"", univelop:{st:r.univelop_status||"offen", datum:r.univelop_datum||""},
  schulungsinhalte:r.schulungsinhalte||"", teilnehmerListe:Array.isArray(r.teilnehmer_liste) ? r.teilnehmer_liste : [],
  stamp:r.geaendert_am }; }
function terminToRow(t){ return {
  kunde_id:t.kundeId, datum:t.datum, uhrzeit:t.uhrzeit||"", ort:t.ort||"", teilnehmer:nint(t.teilnehmer),
  schulungsart:t.schulungsart||"", status:t.status||"geplant", notizen:t.notizen||"",
  bericht_status:t.bericht.st, bericht_datum:nz(t.bericht.datum), bericht_info:t.bericht.info||"", bericht_art:t.bericht.art||"", bericht_nr:t.bericht.nr||"", bericht_entwurf_datum:nz(t.bericht.entwurf),
  besch_status:t.bescheinigung.st, besch_datum:nz(t.bescheinigung.datum), besch_anzahl:nint(t.bescheinigung.anzahl), besch_info:t.bescheinigung.info||"",
  rechnung_status:t.rechnung.st, rechnung_datum:nz(t.rechnung.datum), rechnung_nr:t.rechnung.nummer||"", rechnung_betrag:nnum(t.rechnung.betrag), bezahlt_am:nz(t.rechnung.bezahltAm),
  km:nnum(t.km), strecke:t.strecke||"", univelop_status:t.univelop?.st||"offen", univelop_datum:nz(t.univelop?.datum),
  schulungsinhalte:t.schulungsinhalte||"",
  teilnehmer_liste:(t.teilnehmerListe||[]).map(p => ({anrede:p.anrede||"", vorname:(p.vorname||"").trim(), name:(p.name||"").trim()})).filter(p => p.vorname || p.name) }; }

/* ---------- Fachlogik ---------- */
function todosFor(t){
  if(!t || t.status === "abgesagt") return [];
  const faellig = t.status === "durchgefuehrt" || (t.datum && t.datum <= todayISO());
  // Ein Bericht im Entwurf ist immer ein offener Punkt – auch vor dem Termindatum
  if(!faellig) return istEntwurf(t) ? ["bericht"] : [];
  const out = [];
  for(const k of ["bericht","bescheinigung","rechnung"]) if(stOf(t,k) === "offen") out.push(k);
  // Zahlung offen: nur wenn eine Rechnung mit Datum gestellt und noch nicht bezahlt ist
  if(stOf(t,"rechnung") === "erledigt" && t.rechnung?.datum && !t.rechnung?.bezahltAm) out.push("zahlung");
  if(isGb(t.kundeId) && stOf(t,"univelop") === "offen") out.push("univelop");
  return out;
}
const isOver = t => daysSince(t.datum) > UEBERFAELLIG_TAGE;

/* ---------- Hilfen ---------- */
function toast(msg){ document.querySelectorAll(".toast").forEach(x => x.remove()); const el = document.createElement("div"); el.className = "toast"; el.textContent = msg; document.body.appendChild(el); setTimeout(() => el.remove(), 2800); }
function setStatus(html, bad){ $("#status").innerHTML = html ? `<div class="note ${bad?"bad":""}">${html}</div>` : ""; }
function setLive(state){
  liveState = state;
  const dot = $("#syncDot"), txt = $("#syncText");
  dot.className = "dot " + ({live:"live", wait:"wait", off:"off"}[state] || "");
  txt.textContent = {live:"Live synchronisiert", wait:"Verbinde …", off:"Offline – nur Lesen"}[state] || "";
}
function show(id){ for(const s of ["setup","login","newpw","app"]) $("#"+s).hidden = s !== id; }
function errText(e){
  const m = (e?.message || "").toLowerCase();
  if(m.includes("failed to fetch") || m.includes("network")) return "Keine Verbindung. Bitte Internet prüfen.";
  if(m.includes("foreign key")) return "Dieser Kunde hat noch Termine. Bitte diese zuerst löschen.";
  if(m.includes("jwt") || m.includes("auth")) return "Ihre Anmeldung ist abgelaufen. Bitte neu anmelden.";
  return "Speichern fehlgeschlagen: " + (e?.message || "unbekannter Fehler");
}
function saveSnapshot(){
  try { localStorage.setItem(SNAP_KEY, JSON.stringify({at:new Date().toISOString(), kunden:[...kunden.values()], termine:[...termine.values()]})); } catch(e){}
}
function loadSnapshot(){
  try { const s = JSON.parse(localStorage.getItem(SNAP_KEY) || "null"); if(!s) return null;
    kunden = new Map(s.kunden.map(k => [k.id,k])); termine = new Map(s.termine.map(t => [t.id,t])); return s.at; } catch(e){ return null; }
}

/* ---------- Routing ---------- */
function setView(v, push=true){
  view = ["todos","termine","kunden"].includes(v) ? v : "todos";
  document.querySelectorAll(".tab").forEach(b => b.setAttribute("aria-selected", b.dataset.view === view));
  if(push && location.hash !== "#"+view) history.replaceState(null, "", "#"+view);
  render();
}
document.querySelectorAll(".tab").forEach(b => b.addEventListener("click", () => setView(b.dataset.view)));
window.addEventListener("hashchange", () => setView(location.hash.slice(1), false));

/* ---------- Darstellung ---------- */
function render(){
  const tList = [...termine.values()];
  $("#cntTodos").textContent = tList.reduce((n,t) => n + todosFor(t).length, 0);
  $("#cntTermine").textContent = tList.length;
  $("#cntKunden").textContent = kunden.size;
  $("#btnNewKunde").hidden = !canWrite(); $("#btnNewTermin").hidden = !canWrite();
  if(!loaded) return;
  const v = $("#view");
  const y = window.scrollY;
  if(view === "todos") v.innerHTML = renderTodos(tList);
  else if(view === "termine") v.innerHTML = renderTermine(tList);
  else v.innerHTML = renderKunden(tList);
  bindView();
  window.scrollTo(0, y);
}

// Offener Bericht, für den schon ein Entwurf erstellt wurde
const istEntwurf = t => stOf(t,"bericht") === "offen" && !!t.bericht?.entwurf;
const ALARM = `<span class="alarm" aria-label="Achtung">!</span>`;
function todoChip(t,k){
  const over = isOver(t);
  const entwurf = k === "bericht" && istEntwurf(t);
  return `<span class="todo ${over?"over":""} ${entwurf?"entwurf":""}">${entwurf?ALARM:""}${ITEMS[k]}${entwurf?" · Entwurf":""}${over?" überfällig":""}${canWrite()?` <button type="button" data-done="${esc(t.id)}" data-k="${k}" title="Als erledigt markieren (heute)" aria-label="${ITEMS[k]} erledigt">✓</button>`:""}</span>`;
}

function renderTodos(tList){
  if(!kunden.size && !tList.length) return `<div class="empty"><strong>Noch keine Kunden angelegt</strong>Legen Sie über „+ Kunde“ den ersten Kunden an und tragen Sie dann mit „+ Termin“ die Schulungstermine ein.</div>`;
  const counts = Object.fromEntries(Object.keys(ITEMS).map(k => [k, [0,0]]));
  tList.forEach(t => todosFor(t).forEach(k => { counts[k][0]++; if(isOver(t)) counts[k][1]++; }));
  const entwuerfe = tList.filter(t => todosFor(t).includes("bericht") && istEntwurf(t)).length;
  const stats = Object.keys(ITEMS).map(k => `
    <button type="button" class="stat ${k==="bericht"&&entwuerfe?"has-alarm":""}" data-filter="${k}" aria-pressed="${ui.todoFilter===k}">
      ${k==="bericht"&&entwuerfe ? `<span class="stat-alarm" title="${entwuerfe} Bericht(e) im Entwurf erstellt">!</span>` : ""}
      <span class="n">${counts[k][0]}</span>
      <span class="l">${k==="zahlung"?"Zahlungseingänge offen":k==="univelop"?"UNIVELOP-Abschlüsse offen":ITEMS[k]+" offen"}</span>
      <span class="od">${counts[k][1] ? counts[k][1]+" überfällig (> "+UEBERFAELLIG_TAGE+" Tage)" : "&nbsp;"}</span>
      ${k==="bericht" && entwuerfe ? `<span class="od">davon ${entwuerfe} im Entwurf erstellt</span>` : ""}
    </button>`).join("");

  const byK = new Map();
  tList.forEach(t => {
    let td = todosFor(t);
    if(ui.todoFilter) td = td.filter(k => k === ui.todoFilter);
    if(!td.length) return;
    if(!byK.has(t.kundeId)) byK.set(t.kundeId, []);
    byK.get(t.kundeId).push({t, td});
  });
  const groups = [...byK.entries()].sort((a,b) => kName(a[0]).localeCompare(kName(b[0]),"de")).map(([kid, rows]) => {
    rows.sort((a,b) => (a.t.datum||"").localeCompare(b.t.datum||""));
    const n = rows.reduce((s,r) => s + r.td.length, 0);
    return `<section class="group">
      <div class="group-h"><span class="gh-l"><button class="link" type="button" data-kunde="${esc(kid)}">${esc(kName(kid))}</button>${kChip(kid)}</span><span class="chip c-offen">${n} offen</span></div>
      ${rows.map(({t,td}) => `<div class="trow">
        <div class="when">${fmtDate(t.datum)}<small>${daysSince(t.datum)===0?"heute":"vor "+daysSince(t.datum)+" Tagen"}</small></div>
        <div class="what"><button class="link" type="button" data-termin="${esc(t.id)}"><b>${esc(t.schulungsart||"Termin")}</b></button><br><span>${esc([t.ort, t.teilnehmer!==""?t.teilnehmer+" TN":""].filter(Boolean).join(" · "))}</span></div>
        <div class="todos">${td.map(k => todoChip(t,k)).join("")}</div>
      </div>`).join("")}
    </section>`;
  }).join("");

  const today = todayISO();
  const limD = new Date(); limD.setDate(limD.getDate()+60);
  const lim = new Date(limD.getTime() - limD.getTimezoneOffset()*60000).toISOString().slice(0,10);
  const next = tList.filter(t => t.status !== "abgesagt" && t.status !== "durchgefuehrt" && t.datum > today && t.datum <= lim).sort((a,b) => a.datum.localeCompare(b.datum));
  const upcoming = next.length ? `<div class="klist">${next.map(t => `<div class="trow" data-termin="${esc(t.id)}">
      <div class="when">${fmtDate(t.datum)}<small>${t.uhrzeit?esc(t.uhrzeit)+" Uhr":"in "+(-daysSince(t.datum))+" Tagen"}</small></div>
      <div class="what"><b>${esc(kName(t.kundeId))}</b><br><span>${esc(t.schulungsart||"")}${t.ort?" · "+esc(t.ort):""}</span></div>
      <div class="todos"><span class="chip c-geplant">geplant</span></div></div>`).join("")}</div>`
    : `<div class="empty">In den nächsten 60 Tagen sind keine Termine geplant.</div>`;

  return `<div class="stats">${stats}</div>
    <div class="sec-h"><h2>${ui.todoFilter ? ITEMS[ui.todoFilter]+": offen je Kunde" : "Offen je Kunde und Termin"}</h2><p>Fällig ab Termindatum · rot = älter als ${UEBERFAELLIG_TAGE} Tage · ✓ setzt erledigt mit heutigem Datum</p></div>
    ${groups || `<div class="empty"><strong>Alles erledigt</strong>${ui.todoFilter?"Für diesen Filter gibt es keine offenen Punkte.":"Zu vergangenen Terminen ist nichts mehr offen."}</div>`}
    <div class="sec-h"><h2>Anstehende Termine</h2><p>nächste 60 Tage</p></div>${upcoming}`;
}

function itemChip(t,k){
  const extra = k === "bericht" && (t.bericht?.art || t.bericht?.nr) ? `<span class="sub">${esc([t.bericht.art, t.bericht.nr && "Nr. " + t.bericht.nr].filter(Boolean).join(" · "))}</span>` : "";
  return itemChipCore(t,k) + extra;
}
function itemChipCore(t,k){
  if(k === "bericht" && istEntwurf(t)) return `<span class="chip c-entwurf">! Entwurf ${fmtDate(t.bericht.entwurf)}</span>`;
  const st = stOf(t,k);
  if(st === "erledigt"){
    const d = t[k]?.datum ? fmtDate(t[k].datum) : "erledigt";
    if(k === "rechnung"){
      const paid = t.rechnung?.bezahltAm;
      return `<span class="chip c-erledigt">${d}</span><span class="sub">${esc(t.rechnung?.nummer||"")} ${fmtEur(t.rechnung?.betrag)}${paid?" · bezahlt":t.rechnung?.datum?" · Zahlung offen":""}</span>`;
    }
    return `<span class="chip c-erledigt">${d}</span>${k==="bescheinigung"&&t.bescheinigung?.anzahl!==""?`<span class="sub">${esc(t.bescheinigung.anzahl)} Stück</span>`:""}`;
  }
  if(st === "entfaellt") return `<span class="chip c-entfaellt">entfällt</span>`;
  if(todosFor(t).includes(k)) return `<span class="chip ${isOver(t)?"c-over":"c-offen"}">offen</span>`;
  return `<span class="chip c-geplant">noch nicht fällig</span>`;
}
function terminStatusChip(t){
  if(t.status === "abgesagt") return `<span class="chip c-abgesagt">abgesagt</span>`;
  const n = todosFor(t).length;
  if(t.status === "durchgefuehrt" || (t.datum && t.datum <= todayISO())) return n ? `<span class="chip c-offen">${n} offen</span>` : `<span class="chip c-erledigt">abgeschlossen</span>`;
  return `<span class="chip c-geplant">geplant</span>`;
}

function renderTermine(tList){
  const q = ui.q.trim().toLowerCase();
  const today = todayISO();
  const rows = tList.filter(t => {
    if(ui.ag && agOf(t.kundeId) !== ui.ag) return false;
    if(ui.kunde && t.kundeId !== ui.kunde) return false;
    const open = todosFor(t).length > 0;
    const past = t.status === "durchgefuehrt" || t.datum <= today;
    if(ui.status === "offen" && !open) return false;
    if(ui.status === "abgeschlossen" && (open || t.status === "abgesagt" || !past)) return false;
    if(ui.status === "geplant" && (t.status === "abgesagt" || past)) return false;
    if(ui.status === "abgesagt" && t.status !== "abgesagt") return false;
    if(q){ const hay = [kName(t.kundeId), t.schulungsart, t.ort, t.notizen, t.rechnung?.nummer, t.bericht?.nr, t.bericht?.art, t.strecke, t.schulungsinhalte, (t.teilnehmerListe||[]).map(tnText).join(" ")].join(" ").toLowerCase(); if(!hay.includes(q)) return false; }
    return true;
  }).sort((a,b) => (b.datum||"").localeCompare(a.datum||""));
  const kOpts = kundeOptions(ui.ag, ui.kunde);
  const filters = `<div class="filters">
    <input type="search" id="fq" placeholder="Suchen: Kunde, Schulungsart, Ort, Rechnungs- oder Berichts-Nr." value="${esc(ui.q)}" aria-label="Termine durchsuchen">
    <select id="fa" aria-label="Auftraggeber"><option value="">Alle Auftraggeber</option>${Object.entries(AUFTRAGGEBER).map(([v,l])=>`<option value="${v}" ${ui.ag===v?"selected":""}>${l}</option>`).join("")}</select>
    <select id="fk" aria-label="Kunde"><option value="">Alle Kunden</option>${kOpts}</select>
    <select id="fs" aria-label="Status">${[["alle","Alle Termine"],["offen","Mit offenen ToDos"],["abgeschlossen","Abgeschlossen"],["geplant","Geplant"],["abgesagt","Abgesagt"]].map(([v,l])=>`<option value="${v}" ${ui.status===v?"selected":""}>${l}</option>`).join("")}</select>
  </div>`;
  if(!tList.length) return filters + `<div class="empty"><strong>Noch keine Termine</strong>Mit „+ Termin“ legen Sie den ersten Schulungstermin an.</div>`;
  return filters + `<div class="tablebox"><table>
    <thead><tr><th>Datum</th><th>Kunde</th><th>Schulungsart</th><th>TN</th><th>km</th><th>Status</th><th>Bericht</th><th>Bescheinigungen</th><th>Rechnung</th><th>UNIVELOP</th></tr></thead>
    <tbody>${rows.map(t => `<tr data-termin="${esc(t.id)}" tabindex="0">
      <td class="num">${fmtDate(t.datum)}${t.uhrzeit?`<span class="sub">${esc(t.uhrzeit)} Uhr</span>`:""}</td>
      <td>${esc(kName(t.kundeId))}<span class="sub">${esc([agLabel(kunden.get(t.kundeId)), t.ort].filter(Boolean).join(" · "))}</span></td>
      <td>${esc(t.schulungsart||"–")}</td>
      <td class="num">${t.teilnehmer!==""?esc(t.teilnehmer):"–"}</td>
      <td class="num">${t.km!==""&&t.km!=null?esc(fmtEdit(t.km)):"–"}</td>
      <td>${terminStatusChip(t)}</td>
      <td>${itemChip(t,"bericht")}</td>
      <td>${itemChip(t,"bescheinigung")}</td>
      <td>${itemChip(t,"rechnung")}</td>
      <td>${isGb(t.kundeId) ? itemChip(t,"univelop") : `<span class="sub">–</span>`}</td>
    </tr>`).join("") || `<tr><td colspan="10" style="text-align:center;color:var(--muted);padding:24px">Keine Termine für diese Filter.</td></tr>`}</tbody>
  </table></div>`;
}

function renderKunden(tList){
  const q = ui.kq.trim().toLowerCase();
  const list = [...kunden.values()].filter(k => (!ui.kag || (k.auftraggeber||"eigen") === ui.kag) && (!q || [k.name,k.ansprechpartner,k.ort,k.email,k.kundennr,k.telefon,k.mobil].join(" ").toLowerCase().includes(q))).sort((a,b)=>a.name.localeCompare(b.name,"de"));
  const cnt = ag => [...kunden.values()].filter(k => !ag || (k.auftraggeber||"eigen") === ag).length;
  const filters = `<div class="filters">
    <span class="seg segf" role="group" aria-label="Auftraggeber">${[["","Alle"],["strober","Strober und Partner"],["eigen","Eigene Kunden"]].map(([v,l]) => `<button type="button" data-kag="${v}" aria-pressed="${ui.kag===v}">${l} <span class="num">${cnt(v)}</span></button>`).join("")}</span>
    <input type="search" id="fkq" placeholder="Kunden suchen" value="${esc(ui.kq)}" aria-label="Kunden durchsuchen"></div>`;
  if(kunden.size && !list.length) return filters + `<div class="empty">Keine Kunden für diesen Filter.</div>`;
  if(!kunden.size) return filters + `<div class="empty"><strong>Noch keine Kunden</strong>Mit „+ Kunde“ legen Sie den ersten Kunden mit Ansprechpartner und Kontaktdaten an.</div>`;
  const today = todayISO();
  return filters + `<div class="cards">${list.map(k => {
    const ts = tList.filter(t => t.kundeId === k.id);
    const open = ts.reduce((n,t)=>n+todosFor(t).length,0);
    const next = ts.filter(t => t.datum > today && t.status !== "abgesagt").sort((a,b)=>a.datum.localeCompare(b.datum))[0];
    return `<button type="button" class="kcard" data-kunde="${esc(k.id)}">
      <div class="kc-h"><h3>${esc(k.name)}</h3>${agChip(k.auftraggeber||"eigen", k.stroberArt)}</div>
      <div class="meta">${k.ansprechpartner?`<span>${esc(k.ansprechpartner)}</span>`:""}${k.telefon?`<span class="mono">${esc(k.telefon)}</span>`:""}${k.mobil?`<span class="mono">${esc(k.mobil)} <small>(mobil)</small></span>`:""}${k.email?`<span>${esc(k.email)}</span>`:""}${k.ort?`<span>${esc(k.ort)}</span>`:""}</div>
      ${honSummary(k) ? `<div class="hon">${esc(honSummary(k))}</div>` : ""}
      <div class="foot"><span class="chip c-geplant">${ts.length} Termin${ts.length===1?"":"e"}</span>${open?`<span class="chip c-offen">${open} ToDo${open===1?"":"s"} offen</span>`:`<span class="chip c-erledigt">nichts offen</span>`}${next?`<span class="chip c-geplant">nächster: ${fmtDate(next.datum)}</span>`:""}</div>
    </button>`;}).join("")}</div>`;
}

function bindView(){
  const v = $("#view");
  v.querySelectorAll("[data-filter]").forEach(b => b.onclick = () => { ui.todoFilter = ui.todoFilter === b.dataset.filter ? null : b.dataset.filter; render(); });
  v.querySelectorAll("[data-done]").forEach(b => b.onclick = e => { e.stopPropagation(); quickDone(b.dataset.done, b.dataset.k, b); });
  v.querySelectorAll("[data-termin]").forEach(el => {
    el.onclick = () => openTermin(el.dataset.termin);
    el.onkeydown = e => { if(e.key === "Enter" && el.tagName === "TR") openTermin(el.dataset.termin); };
  });
  v.querySelectorAll("[data-kunde]").forEach(el => el.onclick = () => openKunde(el.dataset.kunde));
  const keepFocus = (id, key) => { const el = $("#"+id); if(!el) return; el.oninput = () => { ui[key] = el.value; const p = el.selectionStart; render(); const n = $("#"+id); n.focus(); try{ n.setSelectionRange(p,p); }catch(e){} }; };
  keepFocus("fq","q"); keepFocus("fkq","kq");
  const fk = $("#fk"); if(fk) fk.onchange = () => { ui.kunde = fk.value; render(); };
  const fs = $("#fs"); if(fs) fs.onchange = () => { ui.status = fs.value; render(); };
  const fa = $("#fa"); if(fa) fa.onchange = () => { ui.ag = fa.value; if(ui.kunde && ui.ag && agOf(ui.kunde) !== ui.ag) ui.kunde = ""; render(); };
  v.querySelectorAll("[data-kag]").forEach(b => b.onclick = () => { ui.kag = b.dataset.kag; render(); });
}

/* ---------- Schreiben ---------- */
function applyKunde(row){ kunden.set(row.id, rowToKunde(row)); }
function applyTermin(row){ termine.set(row.id, rowToTermin(row)); }

async function quickDone(id, k, btn){
  const t = termine.get(id); if(!t || !canWrite()) return;
  btn.disabled = true;
  const patch = {};
  if(k === "zahlung") patch.bezahlt_am = todayISO();
  else if(k === "univelop"){ patch.univelop_status = "erledigt"; if(!t.univelop?.datum) patch.univelop_datum = todayISO(); }
  else {
    const col = {bericht:"bericht", bescheinigung:"besch", rechnung:"rechnung"}[k];
    patch[col+"_status"] = "erledigt";
    if(!t[k]?.datum) patch[col+"_datum"] = todayISO();
  }
  if(t.status === "geplant" && t.datum <= todayISO()) patch.status = "durchgefuehrt";
  const {data, error} = await sb.from("termine").update(patch).eq("id", id).select();
  if(error){ toast(errText(error)); btn.disabled = false; return; }
  if(data?.[0]) applyTermin(data[0]);
  saveSnapshot(); render();
  toast(`${ITEMS[k]} als erledigt markiert`);
}

// Speichern mit Konfliktprüfung: schlägt fehl, wenn der Datensatz inzwischen auf einem anderen Gerät geändert wurde.
async function saveRow(table, id, row, stamp, force){
  if(!id){
    const {data, error} = await sb.from(table).insert(row).select();
    return {error, row: data?.[0]};
  }
  let q = sb.from(table).update(row).eq("id", id);
  if(stamp && !force) q = q.eq("geaendert_am", stamp);
  const {data, error} = await q.select();
  if(error) return {error};
  if(!data || !data.length) return {conflict:true};
  return {row: data[0]};
}

function showConflict(onForce, onReload){
  const box = $("#conflictBox"); if(!box) return;
  box.hidden = false;
  box.innerHTML = `<div class="note bad conflict"><b>Dieser Datensatz wurde inzwischen auf einem anderen Gerät geändert.</b>
    <span>Sie können Ihre Eingaben trotzdem speichern (die andere Änderung wird überschrieben) oder die aktuelle Fassung laden (Ihre Eingaben gehen verloren).</span>
    <div class="row"><button class="btn small danger" type="button" id="cfForce">Meine Fassung speichern</button><button class="btn small" type="button" id="cfReload">Aktuelle Fassung laden</button></div></div>`;
  $("#cfForce").onclick = onForce; $("#cfReload").onclick = onReload;
  box.scrollIntoView({block:"nearest"});
}

/* ---------- Dialoge ---------- */
function closeModal(){ $("#modalRoot").innerHTML = ""; openDialog = null; document.removeEventListener("keydown", escClose); if(updateWartet) neuLaden(); }
function escClose(e){ if(e.key === "Escape") closeModal(); }
function showModal(html){
  $("#modalRoot").innerHTML = `<div class="overlay" id="ov"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`;
  $("#ov").addEventListener("mousedown", e => { if(e.target.id === "ov") closeModal(); });
  $("#modalRoot").querySelectorAll("[data-close]").forEach(b => b.onclick = closeModal);
  document.addEventListener("keydown", escClose);
  if(window.matchMedia("(hover:hover)").matches){ const first = $("#modalRoot").querySelector("input,select,textarea"); if(first) first.focus(); }
}
const field = (id,label,val,type="text",attrs="",wide=false) => `<div class="field ${wide?"wide":""}"><label for="${id}">${label}</label><input id="${id}" type="${type}" value="${esc(val??"")}" ${attrs} ${canWrite()?"":"disabled"}></div>`;
const seg = (k, st) => `<span class="seg" data-seg="${k}">${[["offen","offen"],["erledigt","erledigt"],["entfaellt","entfällt"]].map(([v,l]) => `<button type="button" data-v="${v}" aria-pressed="${st===v}" ${canWrite()?"":"disabled"}>${l}</button>`).join("")}</span>`;

function notifyRemoteChange(type, id){
  if(openDialog && openDialog.type === type && openDialog.id === id){
    const n = $("#remoteNote"); if(n) n.hidden = false;
  }
}

function openTermin(id, presetKunde){
  const isNew = !id;
  if(isNew && !kunden.size){ toast("Bitte zuerst einen Kunden anlegen"); openKunde(null); return; }
  const t = isNew ? {kundeId: presetKunde || ui.kunde || "", datum: todayISO(), status:"geplant", teilnehmer:"",
      bericht:{st:"offen"}, bescheinigung:{st:"offen", anzahl:""}, rechnung:{st:"offen", betrag:""}} : termine.get(id);
  if(!t) return;
  openDialog = {type:"termin", id, stamp: t.stamp};
  let tAg = t.kundeId ? agOf(t.kundeId) : (ui.ag || "");
  const dis = canWrite() ? "" : "disabled";
  showModal(`
    <div class="modal-h"><h2>${isNew?"Neuer Termin":"Termin bearbeiten"}</h2><button class="x" type="button" data-close aria-label="Schließen">×</button></div>
    <form id="tf" class="modal-b" onsubmit="return false">
      <div class="note" id="remoteNote" hidden>Dieser Termin wurde gerade auf einem anderen Gerät geändert. Beim Speichern werden Sie gefragt, welche Fassung gilt.</div>
      <div id="conflictBox" hidden></div>
      <div class="grid">
        <div class="field"><label for="t_ag">Auftraggeber</label><select id="t_ag" ${dis}><option value="">Alle</option>${Object.entries(AUFTRAGGEBER).map(([v,l])=>`<option value="${v}" ${tAg===v?"selected":""}>${l}</option>`).join("")}</select></div>
        <div class="field" style="grid-column:span 2"><label for="t_kunde">Kunde</label><select id="t_kunde" required ${dis}><option value="">Kunde wählen …</option>${kundeOptions(tAg, t.kundeId)}</select></div>
        <div class="field wide hint" id="t_hon"></div>
        ${field("t_datum","Datum",t.datum,"date","required")}
        ${field("t_uhrzeit","Uhrzeit",t.uhrzeit,"time")}
        ${field("t_ort","Ort",t.ort)}
        ${field("t_km","Gefahrene Kilometer",fmtEdit(t.km),"text",'inputmode="decimal" placeholder="z. B. 420"')}
        <div class="field" style="grid-column:span 2"><label for="t_strecke">Strecke</label><input id="t_strecke" type="text" value="${esc(t.strecke||"")}" placeholder="z. B. Koblenz – Waldkraiburg und zurück" ${dis}></div>
        <div class="field wide"><label for="t_art">Schulungsart</label><input id="t_art" list="arten" value="${esc(t.schulungsart||"")}" placeholder="Auswählen oder frei eingeben" ${dis}><datalist id="arten">${SCHULUNGSARTEN.map(a=>`<option value="${esc(a)}">`).join("")}</datalist></div>
        <div class="field"><label for="t_status">Terminstatus</label><select id="t_status" ${dis}>${[["geplant","geplant"],["durchgefuehrt","durchgeführt"],["abgesagt","abgesagt"]].map(([v,l])=>`<option value="${v}" ${t.status===v?"selected":""}>${l}</option>`).join("")}</select></div>
      </div>
      <fieldset><legend>Bericht ${seg("bericht", stOf(t,"bericht"))}</legend>
        <div class="grid">
          <div class="field"><label for="b_art">Berichtsart</label><select id="b_art" ${dis}><option value="">– wählen –</option>${BERICHTSARTEN.map(a=>`<option ${t.bericht?.art===a?"selected":""}>${a}</option>`).join("")}${t.bericht?.art && !BERICHTSARTEN.includes(t.bericht.art) ? `<option selected>${esc(t.bericht.art)}</option>` : ""}</select></div>
          ${field("b_nr","Berichtsnummer",t.bericht?.nr)}
          ${field("b_datum","Bericht erstellt / versandt am",t.bericht?.datum,"date")}
          ${field("b_entwurf","Bericht im Entwurf erstellt am",t.bericht?.entwurf,"date")}
          ${field("b_info","Notiz zum Bericht",t.bericht?.info,"text","",true)}
        </div>
        <div class="erinnerung">
          <button class="btn small" type="button" id="er_open">📅 Erinnerung im Kalender</button>
          <div class="er-box" id="er_box" hidden>
            <div class="grid">
              ${field("er_datum","Erinnerung am","", "date")}
              ${field("er_zeit","Uhrzeit","09:00","time")}
              ${field("er_wer","Zuständig (Name)","","text",'placeholder="z. B. Frau Müller"')}
            </div>
            <p class="er-hint">Erstellt einen Termin mit Erinnerungsalarm für den Apple-Kalender. Zum Zuweisen tippen Sie den Termin im Kalender an und fügen unter „Teilnehmer“ die Person hinzu.</p>
            <div class="tn-actions"><button class="btn small primary" type="button" id="er_ok">Kalendereintrag erstellen</button><button class="btn small" type="button" id="er_cancel">Abbrechen</button></div>
          </div>
        </div>
      </fieldset>
      <fieldset><legend>Schulungsbescheinigungen ${seg("bescheinigung", stOf(t,"bescheinigung"))}</legend>
        <div class="grid">${field("s_datum","Ausgestellt / versandt am",t.bescheinigung?.datum,"date")}${field("s_anz","Anzahl Bescheinigungen",t.bescheinigung?.anzahl,"number",'min="0" inputmode="numeric"')}${field("s_info","Notiz (z. B. Bescheinigungs-Nr.)",t.bescheinigung?.info)}</div>
        <div class="field wide inhalte" style="margin-top:10px">
          <div class="inhalte-h"><label for="s_inhalte">Schulungsinhalte <span class="sub-l">· ein Punkt je Zeile</span></label>${canWrite() ? `<button class="btn small" type="button" id="s_inhalte_liste" title="Fließtext an Kommas und Semikolons in einzelne Punkte aufteilen">In Liste umwandeln</button>` : ""}</div>
          <textarea id="s_inhalte" class="inhalte-liste" rows="3" placeholder="• Klassifizierung gefährlicher Güter&#10;• Verpackung und Kennzeichnung&#10;• Beförderungspapiere&#10;• Notfallmaßnahmen" ${dis}>${esc(t.schulungsinhalte||"")}</textarea>
        </div>
        <div class="tn-head">
          <span class="tn-title">Teilnehmer</span>
          <div class="field tn-count"><label for="t_tn">Teilnehmeranzahl</label><input id="t_tn" type="number" min="0" inputmode="numeric" value="${esc(t.teilnehmer ?? "")}" ${dis}></div>
        </div>
        <div id="tn_list" class="tn-list"></div>
        <div class="tn-actions">
          ${canWrite() ? `<button class="btn small" type="button" id="tn_add">+ Teilnehmer</button>
          <button class="btn small" type="button" id="tn_paste">Liste einfügen</button>` : ""}
          <button class="btn small tn-csv" type="button" id="tn_csv" title="Teilnehmerliste als CSV-Datei für Numbers oder Excel">⤓ Teilnehmer als CSV</button>
        </div>
        ${canWrite() ? `<div id="tn_bulk_box" class="tn-bulk" hidden>
          <label for="tn_bulk">Eine Person je Zeile, z. B. „Herr Max Mustermann“ oder „Mustermann, Max“</label>
          <textarea id="tn_bulk" placeholder="Herr Max Mustermann&#10;Frau Erika Beispiel&#10;Schmidt, Peter"></textarea>
          <div class="tn-actions"><button class="btn small primary" type="button" id="tn_bulk_ok">Übernehmen</button><button class="btn small" type="button" id="tn_bulk_cancel">Abbrechen</button></div>
        </div>` : ""}
      </fieldset>
      <fieldset><legend>Rechnungslegung ${seg("rechnung", stOf(t,"rechnung"))}</legend>
        <div class="grid">${field("r_datum","Rechnungsdatum",t.rechnung?.datum,"date")}${field("r_nr","Rechnungs-Nr.",t.rechnung?.nummer)}${field("r_betrag","Betrag netto (€)",fmtEdit(t.rechnung?.betrag),"text",'inputmode="decimal" placeholder="0,00"')}${field("r_bez","Bezahlt am",t.rechnung?.bezahltAm,"date")}</div>
      </fieldset>
      <fieldset id="univelop_box" hidden><legend>UNIVELOP · Termin abgeschlossen ${seg("univelop", stOf(t,"univelop"))}</legend>
        <div class="grid">${field("u_datum","In UNIVELOP abgeschlossen am",t.univelop?.datum,"date")}</div>
      </fieldset>
      <div class="field wide"><label for="t_notiz">Notizen</label><textarea id="t_notiz" ${dis}>${esc(t.notizen||"")}</textarea></div>
    </form>
    <div class="modal-f">
      ${!isNew && canWrite() ? `<button class="btn danger" type="button" id="t_del">Termin löschen</button>` : ""}
      <div class="r"><button class="btn" type="button" data-close>${canWrite()?"Abbrechen":"Schließen"}</button>${canWrite()?`<button class="btn primary" type="button" id="t_save">Speichern</button>`:""}</div>
    </div>`);

  const showHon = () => {
    const k = kunden.get($("#t_kunde").value); const h = honSummary(k);
    const km = nnum($("#t_km").value), satz = nnum(k?.hon?.km);
    const fahrt = k && km !== null && satz !== null ? ` · <b>Fahrtkosten ${esc(fmtEdit(km))} km × ${esc(fmtKm(satz))} = ${esc(fmtEur(km * satz))}</b>` : "";
    $("#t_hon").innerHTML = k ? `${agChip(k.auftraggeber||"eigen", k.stroberArt)} <span>${h ? esc(h) : "Keine Honorarsätze hinterlegt."}${fahrt}</span>` : "";
    $("#t_hon").hidden = !k;
    $("#univelop_box").hidden = !(k && k.auftraggeber === "strober" && k.stroberArt === "gb");
  };
  $("#t_km").addEventListener("input", showHon);
  $("#t_ag").onchange = () => { tAg = $("#t_ag").value; const cur = $("#t_kunde").value; $("#t_kunde").innerHTML = `<option value="">Kunde wählen …</option>${kundeOptions(tAg, cur)}`; showHon(); };
  $("#t_kunde").onchange = () => { const k = kunden.get($("#t_kunde").value); if(k && !$("#t_ag").value){ /* Auftraggeber bleibt "Alle" */ } showHon(); };
  showHon();
  // ---- Teilnehmerliste ----
  let tnListe = (t.teilnehmerListe || []).map(p => ({...p}));
  const tnLesen = () => { document.querySelectorAll("#tn_list .tn-row").forEach((row, i) => { if(!tnListe[i]) return;
    tnListe[i] = {anrede: row.querySelector(".tn-anrede").value, vorname: row.querySelector(".tn-vorname").value, name: row.querySelector(".tn-name").value}; }); };
  const tnZaehlen = () => { const n = tnListe.filter(p => (p.vorname||"").trim() || (p.name||"").trim()).length; if(n > 0) $("#t_tn").value = n; };
  const tnZeichnen = () => {
    $("#tn_list").innerHTML = tnListe.length ? tnListe.map((p, i) => `<div class="tn-row">
        <span class="tn-nr num">${i + 1}.</span>
        <select class="tn-anrede" aria-label="Anrede" ${dis}><option value="">–</option>${ANREDEN.map(a => `<option ${p.anrede===a?"selected":""}>${a}</option>`).join("")}</select>
        <input class="tn-vorname" type="text" placeholder="Vorname" aria-label="Vorname" value="${esc(p.vorname||"")}" ${dis}>
        <input class="tn-name" type="text" placeholder="Name" aria-label="Name" value="${esc(p.name||"")}" ${dis}>
        ${canWrite() ? `<button class="tn-del" type="button" data-i="${i}" aria-label="Teilnehmer entfernen" title="Entfernen">×</button>` : ""}
      </div>`).join("") : `<div class="tn-empty">Noch keine Teilnehmer eingetragen.</div>`;
    document.querySelectorAll("#tn_list input, #tn_list select").forEach(el => el.addEventListener("input", () => { tnLesen(); tnZaehlen(); }));
    document.querySelectorAll("#tn_list .tn-del").forEach(b => b.onclick = () => { tnLesen(); tnListe.splice(+b.dataset.i, 1); tnZeichnen(); tnZaehlen(); });
  };
  tnZeichnen();
  // ---- Schulungsinhalte als Liste bearbeiten ----
  const inh = $("#s_inhalte");
  const inhGroesse = () => { inh.style.height = "auto"; inh.style.height = Math.max(inh.scrollHeight + 2, 70) + "px"; };
  inh.addEventListener("input", inhGroesse);
  inh.addEventListener("focus", () => { if(!inh.value.trim() && canWrite()){ inh.value = PUNKT; inh.setSelectionRange(inh.value.length, inh.value.length); } });
  inh.addEventListener("blur", () => { if(inh.value.trim() === PUNKT.trim()) inh.value = ""; });
  inh.addEventListener("keydown", e => {
    if(e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    const a = inh.selectionStart, b = inh.selectionEnd, v = inh.value;
    const zeileStart = v.lastIndexOf("\n", a - 1) + 1, zeile = v.slice(zeileStart, a);
    // Enter in einer leeren Aufzählungszeile beendet den Punkt
    if(zeile.trim() === PUNKT.trim()){ inh.value = v.slice(0, zeileStart) + v.slice(b); inh.setSelectionRange(zeileStart, zeileStart); inhGroesse(); return; }
    const neu = "\n" + PUNKT; inh.value = v.slice(0, a) + neu + v.slice(b); inh.setSelectionRange(a + neu.length, a + neu.length); inhGroesse();
  });
  const inhBtn = $("#s_inhalte_liste");
  if(inhBtn) inhBtn.onclick = () => { inh.value = inhaltZerlegen(inh.value); inhGroesse(); toast(`${inhaltPunkte(inh.value).length} Punkte`); };
  setTimeout(inhGroesse, 0);
  // ---- Erinnerung im Kalender (ICS) ----
  const plusTage = (iso, n) => { const d = new Date((iso || todayISO()) + "T12:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0,10); };
  $("#er_open").onclick = () => {
    const basis = $("#b_entwurf").value || $("#t_datum").value;
    const vorschlag = plusTage(basis && basis > todayISO() ? basis : todayISO(), 7);
    if(!$("#er_datum").value) $("#er_datum").value = vorschlag;
    $("#er_box").hidden = false; $("#er_open").hidden = true;
  };
  $("#er_cancel").onclick = () => { $("#er_box").hidden = true; $("#er_open").hidden = false; };
  $("#er_ok").onclick = async () => {
    const datum = $("#er_datum").value, zeit = $("#er_zeit").value || "09:00";
    if(!datum){ toast("Bitte ein Datum für die Erinnerung wählen"); $("#er_datum").focus(); return; }
    const k = kunden.get($("#t_kunde").value);
    const art = [$("#b_art").value, $("#b_nr").value.trim() && "Nr. " + $("#b_nr").value.trim()].filter(Boolean).join(" ");
    const wer = $("#er_wer").value.trim();
    const titel = `Bericht fertigstellen: ${k?.name || "Kunde"}${art ? " – " + art : ""}`;
    const notiz = [
      `Kunde: ${k?.name || "–"}`,
      `Termin: ${$("#t_datum").value ? fmtDate($("#t_datum").value) : "–"}${$("#t_art").value.trim() ? " · " + $("#t_art").value.trim() : ""}`,
      $("#b_entwurf").value ? `Entwurf erstellt am: ${fmtDate($("#b_entwurf").value)}` : "",
      wer ? `Zuständig: ${wer}` : "",
      `Kundendatenbank: ${location.origin + location.pathname}`
    ].filter(Boolean).join("\n");
    await kalenderEintrag({titel: wer ? `${titel} (${wer})` : titel, datum, zeit, notiz, uid: (id || "neu") + "-bericht-" + datum});
    $("#er_box").hidden = true; $("#er_open").hidden = false;
  };
  // Teilnehmerliste als CSV (eine Zeile je Person) – z. B. für Bescheinigungen per Serienbrief in Numbers
  $("#tn_csv").onclick = async () => {
    tnLesen();
    const liste = tnListe.filter(p => (p.vorname||"").trim() || (p.name||"").trim());
    if(!liste.length){ toast("Keine Teilnehmer eingetragen"); return; }
    const k = kunden.get($("#t_kunde").value);
    const datum = $("#t_datum").value;
    const inhalte = inhaltListe($("#s_inhalte").value);
    const kopf = ["Nr.","Anrede","Vorname","Name","Firma","Schulungsdatum","Schulungsart","Schulungsinhalte","Ort"];
    const zeilen = [kopf.map(csvQ).join(";"), ...liste.map((p, i) => [
      i + 1, p.anrede || "", (p.vorname||"").trim(), (p.name||"").trim(), k?.name || "",
      datum ? fmtDate(datum) : "", $("#t_art").value.trim(), inhalte, $("#t_ort").value.trim()
    ].map(csvQ).join(";"))];
    await csvSpeichern(`Teilnehmer_${dateiName(k?.name || "Termin")}_${datum || todayISO()}.csv`, zeilen);
  };
  if($("#tn_add")){
    $("#tn_add").onclick = () => { tnLesen(); tnListe.push({anrede:"", vorname:"", name:""}); tnZeichnen(); const rows = document.querySelectorAll("#tn_list .tn-row"); rows[rows.length-1]?.querySelector(".tn-anrede").focus(); };
    $("#tn_paste").onclick = () => { $("#tn_bulk_box").hidden = false; $("#tn_bulk").focus(); };
    $("#tn_bulk_cancel").onclick = () => { $("#tn_bulk").value = ""; $("#tn_bulk_box").hidden = true; };
    $("#tn_bulk_ok").onclick = () => {
      tnLesen();
      const neu = $("#tn_bulk").value.split(/\r?\n/).map(parseTeilnehmer).filter(Boolean);
      tnListe = tnListe.filter(p => (p.vorname||"").trim() || (p.name||"").trim()).concat(neu);
      $("#tn_bulk").value = ""; $("#tn_bulk_box").hidden = true; tnZeichnen(); tnZaehlen();
      toast(`${neu.length} Teilnehmer übernommen`);
    };
  }
  const segState = {bericht: stOf(t,"bericht"), bescheinigung: stOf(t,"bescheinigung"), rechnung: stOf(t,"rechnung"), univelop: stOf(t,"univelop")};
  const setSeg = (k,v) => { segState[k] = v; document.querySelectorAll(`[data-seg="${k}"] button`).forEach(b => b.setAttribute("aria-pressed", b.dataset.v === v)); };
  document.querySelectorAll("[data-seg]").forEach(s => s.querySelectorAll("button").forEach(b => b.onclick = () => setSeg(s.dataset.seg, b.dataset.v)));
  // Entwurf eingetragen und noch kein Versanddatum: Bericht ist offen
  $("#b_entwurf").addEventListener("change", () => { if($("#b_entwurf").value && !$("#b_datum").value && segState.bericht !== "offen") setSeg("bericht", "offen"); });
  [["b_datum","bericht"],["s_datum","bescheinigung"],["r_datum","rechnung"],["u_datum","univelop"]].forEach(([f,k]) => { const el = $("#"+f); el.addEventListener("change", () => { if(el.value && segState[k] === "offen") setSeg(k,"erledigt"); }); });

  const del = $("#t_del");
  if(del) del.onclick = async () => {
    if(!del.dataset.armed){ del.dataset.armed = "1"; del.textContent = "Wirklich löschen?"; return; }
    const {error} = await sb.from("termine").delete().eq("id", id);
    if(error){ toast(errText(error)); return; }
    termine.delete(id); saveSnapshot(); render(); closeModal(); toast("Termin gelöscht");
  };
  const sv = $("#t_save");
  if(sv) sv.onclick = async (ev, force=false) => {
    const kid = $("#t_kunde").value, datum = $("#t_datum").value;
    if(!kid){ toast("Bitte einen Kunden wählen"); $("#t_kunde").focus(); return; }
    if(!datum){ toast("Bitte ein Datum eingeben"); $("#t_datum").focus(); return; }
    const betrag = $("#r_betrag").value.trim();
    if(betrag && nnum(betrag) === null){ toast("Bitte den Betrag als Zahl eingeben, z. B. 950,00"); $("#r_betrag").focus(); return; }
    const kmWert = $("#t_km").value.trim();
    if(kmWert && nnum(kmWert) === null){ toast("Bitte die Kilometer als Zahl eingeben, z. B. 420"); $("#t_km").focus(); return; }
    const model = {
      kundeId: kid, datum, uhrzeit: $("#t_uhrzeit").value, ort: $("#t_ort").value.trim(),
      teilnehmer: $("#t_tn").value, schulungsart: $("#t_art").value.trim(), status: $("#t_status").value,
      notizen: $("#t_notiz").value.trim(),
      bericht: {st: segState.bericht, datum: $("#b_datum").value, info: $("#b_info").value.trim(), art: $("#b_art").value, nr: $("#b_nr").value.trim(), entwurf: $("#b_entwurf").value},
      bescheinigung: {st: segState.bescheinigung, datum: $("#s_datum").value, anzahl: $("#s_anz").value, info: $("#s_info").value.trim()},
      rechnung: {st: segState.rechnung, datum: $("#r_datum").value, nummer: $("#r_nr").value.trim(), betrag, bezahltAm: $("#r_bez").value},
      km: kmWert, strecke: $("#t_strecke").value.trim(),
      schulungsinhalte: inhaltListe($("#s_inhalte").value),
      teilnehmerListe: (tnLesen(), tnListe),
      univelop: {st: segState.univelop, datum: $("#u_datum").value}
    };
    sv.disabled = true;
    const res = await saveRow("termine", id, terminToRow(model), openDialog?.stamp, force);
    sv.disabled = false;
    if(res.error){ toast(errText(res.error)); return; }
    if(res.conflict){ showConflict(() => sv.onclick(null, true), () => { closeModal(); openTermin(id); }); return; }
    applyTermin(res.row); saveSnapshot(); render(); closeModal();
    toast(isNew ? "Termin angelegt" : "Termin gespeichert");
  };
}

function honorFields(ag, art, hon){
  return honFelder(ag, art).map(([key,label]) =>
    field("h_"+key, label, fmtEdit(hon?.[key]), "text", 'inputmode="decimal" placeholder="' + (key==="km" ? "0,65" : key==="bericht_prozent" ? "25" : "0,00") + '"')).join("");
}

function openKunde(id){
  const isNew = !id;
  const k = isNew ? {auftraggeber: ui.kag || "eigen", hon:{}, honInd:{}} : kunden.get(id);
  if(!k) return;
  openDialog = {type:"kunde", id, stamp: k.stamp};
  const ts = isNew ? [] : [...termine.values()].filter(t => t.kundeId === id).sort((a,b)=>(b.datum||"").localeCompare(a.datum||""));
  const dis = canWrite() ? "" : "disabled";
  let ag = k.auftraggeber === "strober" ? "strober" : "eigen";
  let art = STROBER_ART[k.stroberArt] ? k.stroberArt : "";
  const honDraft = {...(k.hon || {})};
  const vorbelegen = () => { for(const src of [HON_STANDARD[ag], ag === "strober" ? HON_STANDARD[art] : null]) for(const [key, v] of Object.entries(src || {})) if(honDraft[key] === "" || honDraft[key] == null) honDraft[key] = v; };
  // Beim Umschalten: Standardwerte der bisherigen Auswahl entfernen, selbst eingetragene Werte behalten
  const standardEntfernen = (altAg, altArt) => { for(const src of [HON_STANDARD[altAg], altAg === "strober" ? HON_STANDARD[altArt] : null]) for(const [key, v] of Object.entries(src || {})) if(nnum(honDraft[key]) === v) honDraft[key] = ""; };
  if(isNew) vorbelegen();
  const hi = k.honInd || {};
  showModal(`
    <div class="modal-h"><h2>${isNew?"Neuer Kunde":esc(k.name)}</h2><button class="x" type="button" data-close aria-label="Schließen">×</button></div>
    <div class="modal-b">
      <div class="note" id="remoteNote" hidden>Dieser Kunde wurde gerade auf einem anderen Gerät geändert.</div>
      <div id="conflictBox" hidden></div>
      <div class="field"><label>Auftraggeber</label>
        <span class="seg segf" id="k_ag" role="group" aria-label="Auftraggeber">${Object.entries(AUFTRAGGEBER).map(([v,l]) => `<button type="button" data-v="${v}" aria-pressed="${ag===v}" ${dis}>${l}</button>`).join("")}</span>
      </div>
      <div class="field" id="k_art_box" ${ag==="strober"?"":"hidden"}><label>Kundenart bei Strober und Partner</label>
        <span class="seg segf" id="k_art" role="group" aria-label="Kundenart">${Object.entries(STROBER_ART).map(([v,l]) => `<button type="button" data-v="${v}" aria-pressed="${art===v}" ${dis}>${l}</button>`).join("")}</span>
      </div>
      <div class="grid">
        ${field("k_name","Firma / Name",k.name,"text","required",true)}
        ${field("k_ap","Ansprechpartner",k.ansprechpartner)}
        ${field("k_tel","Telefon",k.telefon,"tel")}
        ${field("k_mobil","Telefon mobil",k.mobil,"tel")}
        ${field("k_mail","E-Mail",k.email,"email")}
        ${field("k_kdnr","Kunden-Nr.",k.kundennr)}
        ${field("k_str","Straße",k.strasse)}
        ${field("k_ort","PLZ / Ort",k.ort)}
      </div>
      <fieldset><legend id="hon_legend">Honorarsätze · ${AUFTRAGGEBER[ag]}</legend>
        <div class="grid" id="hon_grid">${honorFields(ag, art, honDraft)}</div>
        <div class="hint" id="hon_gesamt"></div>
        <div class="grid hon-ind">
          ${field("hi_betrag","Individuelles Honorar (€)",fmtEdit(hi.betrag),"text",'inputmode="decimal" placeholder="0,00"')}
          <div class="field"><label for="hi_art">Abrechnung</label><select id="hi_art" ${dis}><option value="">–</option><option value="stunde" ${hi.art==="stunde"?"selected":""}>je Stunde</option><option value="pauschal" ${hi.art==="pauschal"?"selected":""}>Pauschale</option></select></div>
          ${field("hi_text","Beschreibung (Leistung, Vereinbarung)",hi.text,"text","",true)}
        </div>
      </fieldset>
      <div class="field wide"><label for="k_notiz">Notizen</label><textarea id="k_notiz" ${dis}>${esc(k.notizen||"")}</textarea></div>
      ${isNew ? "" : `<div><div class="sec-h" style="margin-top:4px"><h3>Termine (${ts.length})</h3>${canWrite()?`<button class="btn small" type="button" id="k_newt">+ Termin für diesen Kunden</button>`:""}</div>
        ${ts.length ? `<div class="klist">${ts.map(t => { const td = todosFor(t); return `<div class="trow" data-kt="${esc(t.id)}">
          <div class="when">${fmtDate(t.datum)}</div>
          <div class="what"><b>${esc(t.schulungsart||"Termin")}</b><br><span>${esc([t.ort, t.bericht?.art, t.bericht?.nr && "Nr. "+t.bericht.nr].filter(Boolean).join(" · "))}</span></div>
          <div class="todos">${td.length ? td.map(x=>`<span class="chip ${isOver(t)?"c-over":"c-offen"}">${ITEMS[x]}</span>`).join("") : terminStatusChip(t)}</div></div>`;}).join("")}</div>`
          : `<div class="empty">Für diesen Kunden sind noch keine Termine eingetragen.</div>`}</div>`}
    </div>
    <div class="modal-f">
      ${!isNew && canWrite() ? `<button class="btn danger" type="button" id="k_del">Kunde löschen</button>` : ""}
      <div class="r"><button class="btn" type="button" data-close>${canWrite()?"Abbrechen":"Schließen"}</button>${canWrite()?`<button class="btn primary" type="button" id="k_save">Speichern</button>`:""}</div>
    </div>`);

  // Auftraggeber wechseln: eingegebene Sätze merken, Felder passend zum Auftraggeber zeigen
  const readHon = () => honFelder(ag, art).forEach(([key]) => { const el = $("#h_"+key); if(el) honDraft[key] = el.value; });
  const showGesamt = () => {
    const box = $("#hon_gesamt"); const tEl = $("#h_tagessatz"), pEl = $("#h_bericht_prozent");
    const g = pEl ? gesamtTagessatz({tagessatz: tEl?.value, bericht_prozent: pEl.value}) : null;
    box.innerHTML = g ? `Tagessatz ${esc(fmtEur(g.tag))} + Bericht ${esc(fmtPct(g.prozent))} (${esc(fmtEur(g.bericht))}) = <b>Gesamttagessatz ${esc(fmtEur(g.gesamt))}</b>` : "";
    box.hidden = !g;
  };
  const redrawHon = () => {
    $("#hon_grid").innerHTML = honorFields(ag, art, honDraft);
    $("#hon_grid").querySelectorAll("input").forEach(el => el.addEventListener("input", showGesamt)); showGesamt();
    $("#hon_legend").textContent = "Honorarsätze · " + (ag === "strober" ? "Strober und Partner" + (STROBER_ART[art] ? " · " + STROBER_ART[art] : "") : AUFTRAGGEBER[ag]);
    $("#k_art_box").hidden = ag !== "strober";
  };
  document.querySelectorAll("#k_ag button").forEach(b => b.onclick = () => {
    if(b.dataset.v === ag) return;
    readHon(); standardEntfernen(ag, art); ag = b.dataset.v; vorbelegen();
    document.querySelectorAll("#k_ag button").forEach(x => x.setAttribute("aria-pressed", x.dataset.v === ag));
    redrawHon();
  });
  document.querySelectorAll("#k_art button").forEach(b => b.onclick = () => {
    if(b.dataset.v === art) return;
    readHon(); standardEntfernen(ag, art); art = b.dataset.v;
    // Standardsätze vorbelegen (Gb: Tagessatz 700 €, Bericht 25 %, Bürotag 700 €; Schulung: 800 €), nur leere Felder
    vorbelegen();
    document.querySelectorAll("#k_art button").forEach(x => x.setAttribute("aria-pressed", x.dataset.v === art));
    redrawHon();
  });
  redrawHon();

  document.querySelectorAll("[data-kt]").forEach(el => el.onclick = () => openTermin(el.dataset.kt));
  const nt = $("#k_newt"); if(nt) nt.onclick = () => openTermin(null, id);
  const del = $("#k_del");
  if(del) del.onclick = async () => {
    if(ts.length){ toast(`Kunde hat noch ${ts.length} Termin(e). Bitte diese zuerst löschen.`); return; }
    if(!del.dataset.armed){ del.dataset.armed = "1"; del.textContent = "Wirklich löschen?"; return; }
    const {error} = await sb.from("kunden").delete().eq("id", id);
    if(error){ toast(errText(error)); return; }
    kunden.delete(id); saveSnapshot(); render(); closeModal(); toast("Kunde gelöscht");
  };
  const sv = $("#k_save");
  if(sv) sv.onclick = async (ev, force=false) => {
    const name = $("#k_name").value.trim();
    if(!name){ toast("Bitte einen Namen eingeben"); $("#k_name").focus(); return; }
    readHon();
    const hon = {};
    if(ag === "strober" && !art){ toast("Bitte die Kundenart wählen: Gb-Kunde oder Schulungskunde"); return; }
    for(const [key,label] of honFelder(ag, art)){
      const v = (honDraft[key] ?? "").toString().trim();
      if(v && nnum(v) === null){ toast(`Bitte bei „${label}“ eine Zahl eingeben, z. B. ${key==="bericht_prozent"?"25":"950,00"}`); $("#h_"+key).focus(); return; }
      hon[key] = v;
    }
    const hiBetrag = $("#hi_betrag").value.trim();
    if(hiBetrag && nnum(hiBetrag) === null){ toast("Bitte beim individuellen Honorar eine Zahl eingeben"); $("#hi_betrag").focus(); return; }
    const model = {name, ansprechpartner: $("#k_ap").value.trim(), telefon: $("#k_tel").value.trim(), mobil: $("#k_mobil").value.trim(), email: $("#k_mail").value.trim(),
      kundennr: $("#k_kdnr").value.trim(), strasse: $("#k_str").value.trim(), ort: $("#k_ort").value.trim(), notizen: $("#k_notiz").value.trim(),
      auftraggeber: ag, stroberArt: art, hon, honInd: {betrag: hiBetrag, art: $("#hi_art").value, text: $("#hi_text").value.trim()}};
    sv.disabled = true;
    const res = await saveRow("kunden", id, kundeToRow(model), openDialog?.stamp, force);
    sv.disabled = false;
    if(res.error){ toast(errText(res.error)); return; }
    if(res.conflict){ showConflict(() => sv.onclick(null, true), () => { closeModal(); openKunde(id); }); return; }
    applyKunde(res.row); saveSnapshot(); render(); closeModal();
    toast(isNew ? "Kunde angelegt" : "Kunde gespeichert");
  };
}

$("#btnNewTermin").onclick = () => openTermin(null);
$("#btnNewKunde").onclick = () => openKunde(null);

/* ---------- CSV-Export (Excel/Numbers, Semikolon, UTF-8) ---------- */
const csvQ = v => `"${String(v??"").replace(/"/g,'""')}"`;
const dateiName = s => String(s||"").replace(/[äöüÄÖÜß]/g, c => ({ä:"ae",ö:"oe",ü:"ue",Ä:"Ae",Ö:"Oe",Ü:"Ue",ß:"ss"}[c]))
  .normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9.-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "Termin";
// Datei an den Nutzer geben: auf iPhone/iPad über "Teilen" (Sichern in Dateien, AirDrop, Numbers), sonst als Download
async function csvSpeichern(name, zeilen){
  const csv = "\ufeff" + zeilen.join("\r\n") + "\r\n";
  const file = new File([csv], name, {type:"text/csv"});
  if(navigator.canShare && navigator.canShare({files:[file]}) && /iPhone|iPad|Macintosh/.test(navigator.userAgent) && "ontouchend" in document){
    try { await navigator.share({files:[file], title:name}); return; } catch(e){ if(e.name === "AbortError") return; }
  }
  const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
// Kalendereintrag (.ics) mit Erinnerungsalarm – öffnet sich im Apple-Kalender
async function kalenderEintrag({titel, datum, zeit, notiz, uid}){
  const esc_ = v => String(v||"").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  const [h, m] = (zeit || "09:00").split(":").map(Number);
  const start = datum.replace(/-/g, "") + "T" + String(h).padStart(2,"0") + String(m||0).padStart(2,"0") + "00";
  const endD = new Date(datum + "T00:00:00"); endD.setHours(h, (m||0) + 30);
  const pad = n => String(n).padStart(2, "0");
  const ende = `${endD.getFullYear()}${pad(endD.getMonth()+1)}${pad(endD.getDate())}T${pad(endD.getHours())}${pad(endD.getMinutes())}00`;
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  // Zeilen über 75 Zeichen nach RFC 5545 falten
  const falten = z => { const out = []; let rest = z; while(rest.length > 74){ out.push(rest.slice(0, 74)); rest = " " + rest.slice(74); } out.push(rest); return out.join("\r\n"); };
  const ics = ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Kundendatenbank Schulungen//DE","CALSCALE:GREGORIAN","METHOD:PUBLISH",
    "BEGIN:VEVENT", `UID:${uid}@kundendatenbank`, `DTSTAMP:${stamp}`, `DTSTART:${start}`, `DTEND:${ende}`,
    `SUMMARY:${esc_(titel)}`, `DESCRIPTION:${esc_(notiz)}`,
    "BEGIN:VALARM","ACTION:DISPLAY",`DESCRIPTION:${esc_(titel)}`,"TRIGGER:PT0M","END:VALARM",
    "END:VEVENT","END:VCALENDAR"].map(falten).join("\r\n") + "\r\n";
  const name = `Erinnerung_${dateiName(titel)}_${datum}.ics`;
  const file = new File([ics], name, {type:"text/calendar"});
  // iPhone/iPad: Teilen-Menü (Kalender oder "In Dateien sichern") – die App bleibt dabei geöffnet
  if(navigator.canShare && navigator.canShare({files:[file]}) && /iPhone|iPad|Macintosh/.test(navigator.userAgent) && "ontouchend" in document){
    try { await navigator.share({files:[file], title:titel}); return; } catch(e){ if(e.name === "AbortError") return; }
  }
  // Mac/PC: Datei herunterladen, Doppelklick öffnet den Kalender
  const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  toast("Kalendereintrag erstellt – Datei öffnen, um ihn in den Kalender zu übernehmen");
}
$("#btnExport").onclick = async () => {
  const cols = ["Datum","Uhrzeit","Kunde","Auftraggeber","Kunden-Nr.","Ort","Schulungsart","Teilnehmer","Terminstatus","Bericht","Bericht Datum","Bericht Entwurf","Berichtsart","Berichts-Nr.","Bescheinigungen","Bescheinigungen Datum","Anzahl","Rechnung","Rechnungsdatum","Rechnungs-Nr.","Betrag","Bezahlt am","Kilometer","Strecke","Kilometersatz","Fahrtkosten","UNIVELOP","UNIVELOP Datum","Schulungsinhalte","Teilnehmernamen","Offene ToDos","Notizen"];
  const q = csvQ;
  const rows = [...termine.values()].sort((a,b)=>(a.datum||"").localeCompare(b.datum||"")).map(t => [
    fmtDate(t.datum), t.uhrzeit, kName(t.kundeId), agLabel(kunden.get(t.kundeId)), kunden.get(t.kundeId)?.kundennr, t.ort, t.schulungsart, t.teilnehmer, t.status,
    stOf(t,"bericht"), t.bericht?.datum?fmtDate(t.bericht.datum):"", t.bericht?.entwurf?fmtDate(t.bericht.entwurf):"", t.bericht?.art, t.bericht?.nr, stOf(t,"bescheinigung"), t.bescheinigung?.datum?fmtDate(t.bescheinigung.datum):"", t.bescheinigung?.anzahl,
    stOf(t,"rechnung"), t.rechnung?.datum?fmtDate(t.rechnung.datum):"", t.rechnung?.nummer, t.rechnung?.betrag!==""?String(t.rechnung.betrag).replace(".",","):"", t.rechnung?.bezahltAm?fmtDate(t.rechnung.bezahltAm):"",
    fmtEdit(t.km), t.strecke, fmtEdit(kunden.get(t.kundeId)?.hon?.km),
    (nnum(t.km) !== null && nnum(kunden.get(t.kundeId)?.hon?.km) !== null) ? fmtEdit((nnum(t.km) * nnum(kunden.get(t.kundeId).hon.km)).toFixed(2)) : "",
    isGb(t.kundeId) ? stOf(t,"univelop") : "", t.univelop?.datum ? fmtDate(t.univelop.datum) : "",
    inhaltListe(t.schulungsinhalte), (t.teilnehmerListe||[]).map(tnText).join("; "),
    todosFor(t).map(k=>ITEMS[k]).join(", "), t.notizen
  ].map(q).join(";"));
  await csvSpeichern(`Schulungstermine_${todayISO()}.csv`, [cols.map(q).join(";"), ...rows]);
};

/* ---------- Laden & Echtzeit ---------- */
async function fetchAll(table){
  const out = []; const size = 1000;
  for(let from = 0; ; from += size){
    const {data, error} = await sb.from(table).select("*").order("id").range(from, from + size - 1);
    if(error) throw error;
    out.push(...data);
    if(data.length < size) break;
  }
  return out;
}

async function loadAll(){
  try {
    const [ks, ts] = await Promise.all([fetchAll("kunden"), fetchAll("termine")]);
    kunden = new Map(ks.map(r => [r.id, rowToKunde(r)]));
    termine = new Map(ts.map(r => [r.id, rowToTermin(r)]));
    loaded = true; offlineMode = false;
    saveSnapshot(); setStatus("");
    render();
    return true;
  } catch(e){
    const at = loadSnapshot();
    if(at){
      loaded = true; offlineMode = true; setLive("off");
      setStatus(`Keine Verbindung zur Datenbank. Sie sehen die Lesekopie vom ${new Date(at).toLocaleString("de-DE")}. Änderungen sind wieder möglich, sobald eine Verbindung besteht.`);
    } else {
      setStatus("Keine Verbindung zur Datenbank. Bitte Internetverbindung prüfen.", true);
    }
    render();
    return false;
  }
}

function subscribe(){
  if(channel) sb.removeChannel(channel);
  channel = sb.channel("kdb-sync")
    .on("postgres_changes", {event:"*", schema:"public", table:"kunden"}, p => {
      if(p.eventType === "DELETE") kunden.delete(p.old.id); else applyKunde(p.new);
      notifyRemoteChange("kunde", p.new?.id || p.old?.id);
      saveSnapshot(); render();
    })
    .on("postgres_changes", {event:"*", schema:"public", table:"termine"}, p => {
      if(p.eventType === "DELETE") termine.delete(p.old.id); else applyTermin(p.new);
      const rid = p.new?.id || p.old?.id;
      if(!(openDialog && openDialog.type === "termin" && openDialog.id === rid && p.new?.geaendert_am === openDialog.stamp)) notifyRemoteChange("termin", rid);
      saveSnapshot(); render();
    })
    .subscribe(status => {
      if(status === "SUBSCRIBED"){ if(liveState !== "live"){ setLive("live"); if(loaded && offlineMode) loadAll(); } }
      else if(status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED"){ setLive(navigator.onLine ? "wait" : "off"); }
    });
}

// Wenn die App aus dem Hintergrund zurückkommt (typisch iPhone/iPad), alles frisch laden.
let hiddenAt = 0;
document.addEventListener("visibilitychange", async () => {
  if(document.hidden){ hiddenAt = Date.now(); return; }
  if(session && Date.now() - hiddenAt > 20000){ await loadAll(); subscribe(); }
});
window.addEventListener("online", async () => { if(session){ setLive("wait"); await loadAll(); subscribe(); } });
window.addEventListener("offline", () => { if(session) setLive("off"); });

/* ---------- Anmeldung ---------- */
async function startApp(){
  show("app");
  $("#userMail").textContent = session.user?.email || "";
  setLive("wait");
  setView(location.hash.slice(1) || "todos", false);
  await loadAll();
  subscribe();
}

$("#loginForm").addEventListener("submit", async e => {
  e.preventDefault();
  const btn = $("#loginBtn"); btn.disabled = true;
  const email = $("#li_mail").value.trim(), password = $("#li_pw").value;
  const {error} = await sb.auth.signInWithPassword({email, password});
  btn.disabled = false;
  if(error){
    $("#loginMsg").textContent = /invalid/i.test(error.message) ? "E-Mail oder Passwort ist falsch." : "Anmeldung fehlgeschlagen: " + error.message;
    $("#loginMsg").style.color = "var(--bad)";
  }
});
$("#forgotBtn").onclick = async () => {
  const email = $("#li_mail").value.trim();
  if(!email){ $("#loginMsg").textContent = "Bitte zuerst Ihre E-Mail-Adresse eintragen."; $("#li_mail").focus(); return; }
  const {error} = await sb.auth.resetPasswordForEmail(email, {redirectTo: location.origin + location.pathname});
  $("#loginMsg").style.color = "";
  $("#loginMsg").textContent = error ? "Senden fehlgeschlagen: " + error.message : "Falls die Adresse bekannt ist, wurde ein Link zum Zurücksetzen gesendet.";
};
$("#newpwForm").addEventListener("submit", async e => {
  e.preventDefault();
  const {error} = await sb.auth.updateUser({password: $("#np_pw").value});
  if(error){ toast("Passwort konnte nicht gespeichert werden: " + error.message); return; }
  toast("Neues Passwort gespeichert");
  history.replaceState(null, "", location.pathname + "#todos");
  startApp();
});
$("#logoutBtn").onclick = async () => {
  try { localStorage.removeItem(SNAP_KEY); } catch(e){}
  if(channel){ sb.removeChannel(channel); channel = null; }
  await sb.auth.signOut();
  kunden.clear(); termine.clear(); loaded = false;
};

$("#setupForm").addEventListener("submit", e => {
  e.preventDefault();
  try { localStorage.setItem(CFG_KEY, JSON.stringify({supabaseUrl: $("#su_url").value.trim(), supabaseAnonKey: $("#su_key").value.trim()})); } catch(err){}
  location.reload();
});

function getConfig(){
  const c = window.APP_CONFIG || {};
  if(c.supabaseUrl && c.supabaseAnonKey) return c;
  try { const s = JSON.parse(localStorage.getItem(CFG_KEY) || "null"); if(s?.supabaseUrl && s?.supabaseAnonKey) return s; } catch(e){}
  return null;
}

function boot(){
  const cfg = getConfig();
  if(!cfg){ show("setup"); return; }
  if(!window.supabase?.createClient){ show("login"); $("#loginMsg").textContent = "Programmbibliothek fehlt (vendor/supabase.js)."; return; }
  sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {auth:{persistSession:true, autoRefreshToken:true, detectSessionInUrl:true}});
  let started = false;
  sb.auth.onAuthStateChange((event, s) => {
    session = s;
    if(event === "PASSWORD_RECOVERY"){ show("newpw"); return; }
    if(!s){ started = false; show("login"); return; }
    if(event === "TOKEN_REFRESHED" && channel){ return; }
    if(!started && $("#newpw").hidden){ started = true; setTimeout(startApp, 0); }
  });
  // Ohne Netz und mit gespeicherter Anmeldung: Lesekopie zeigen
  setTimeout(() => { if(!session && !navigator.onLine && loadSnapshot()){ show("app"); loaded = true; offlineMode = true; setLive("off");
    setStatus("Offline: Sie sehen die zuletzt gespeicherte Lesekopie."); setView(location.hash.slice(1) || "todos", false); } }, 1500);
}

/* ---------- Automatische Aktualisierung ----------
 * Der Service Worker (sw.js) ändert sich bei jeder Veröffentlichung. Die App sucht beim Start,
 * beim Zurückkehren in den Vordergrund und alle 30 Minuten nach einer neuen Version. Wird eine
 * gefunden, lädt sie sich neu – aber nie, während ein Kunde oder Termin geöffnet ist.
 */
let updateWartet = false;
function neuLaden(){
  if(openDialog || document.querySelector("#modalRoot .overlay")){
    updateWartet = true;
    setStatus("Eine neue Version der App ist verfügbar. Sie wird geladen, sobald Sie dieses Fenster schließen.");
    return;
  }
  toast("Neue Version wird geladen …");
  setTimeout(() => location.reload(), 700);
}
$("#appVersion").textContent = "Version " + APP_VERSION;
if("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")){
  let bisher = navigator.serviceWorker.controller;
  let neuGeladen = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    const vorher = bisher; bisher = navigator.serviceWorker.controller;
    // Beim allerersten Installieren nicht neu laden, nur bei einem echten Update
    if(!vorher || neuGeladen) return;
    neuGeladen = true; neuLaden();
  });
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").then(reg => {
      const pruefen = () => reg.update().catch(() => {});
      document.addEventListener("visibilitychange", () => { if(!document.hidden) pruefen(); });
      window.addEventListener("online", pruefen);
      setInterval(pruefen, 30 * 60 * 1000);
    }).catch(() => {});
  });
}
boot();
})();
