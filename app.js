/* Kundendatenbank Schulungen – App-Logik
 * Daten: Supabase (Postgres) mit Echtzeit-Abgleich zwischen allen Geräten.
 * Ohne Netz: letzte Lesekopie aus dem Gerätespeicher (nur ansehen, nicht ändern).
 */
(() => {
"use strict";

// Versionsnummer der App: Jahr.Version.Update (z. B. 26.12.01) – bei jeder Veröffentlichung
// zusammen mit VERSION in sw.js erhöhen
const APP_VERSION = "27.01.7";
// Aus dem GCF-Portal geöffnet (Adresse mit ?von=portal)? Dann führt „Abmelden“ zurück zur Portalansicht.
// Der Merker gilt nur für diese Registerkarte; Aufrufe ohne Portal melden sich wie bisher ab.
const PORTAL = "https://jnznarf.github.io/portal/", VON_PORTAL_KEY = "kdb_von_portal";
try {
  const u = new URL(location.href);
  if(u.searchParams.get("von") === "portal"){
    sessionStorage.setItem(VON_PORTAL_KEY, "1");
    u.searchParams.delete("von");
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  }
} catch(e){}
// Läuft die Seite in der installierten iPhone/iPad/Mac-App (Capacitor)? Dann wird nativ.js nachgeladen.
const ISTNATIV = !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === "function" && window.Capacitor.isNativePlatform());
let nativ = null;
// Face ID-Sperre sofort zeigen, bevor Daten sichtbar werden (nativ.js entsperrt)
if(ISTNATIV){ document.documentElement.classList.add("nativ"); try { if(localStorage.getItem("kdb_faceid") !== "0") document.documentElement.classList.add("nativ-sperre"); } catch(e){} }

const SCHULUNGSARTEN = [
  "SCH BP",
  "SCH LaSi GrdK",
  "SCH LaSi FoBi",
  "SCH Unterweisung",
  "SCH Onlineschulung",
  "SCH Gb FoBi",
  "SCH Gb GrdK ADR",
  "Begehung + Unterweisung",
  "Unterweisung nach Kap. 1.3 ADR/RID",
  "Gefahrgutbeauftragter Fortbildung",
  "IMDG-Code Seeverkehr",
  "Betriebsbegehung / Audit",
  "Beratung"
];
const ITEMS = {bericht:"Bericht", bescheinigung:"Bescheinigungen", rechnung:"Rechnung", zahlung:"Zahlung", univelop:"UNIVELOP", hotel:"Hotel"};
// E-Mail-Adresse für Erinnerungen: wird in der App unter "Terminplanung → Einstellungen" eingetragen
// und in der Datenbank gespeichert (nicht im öffentlichen Programmcode).
const erinnerungMail = () => (einstellungen.get("erinnerung_mail") || "").trim();
// Hotelbuchung: Erinnerung so viele Tage vor dem Termin (6 Wochen)
const HOTEL_VORLAUF_TAGE = 42;
const HOTEL_STATUS = {offen:"offen", angefragt:"angefragt", gebucht:"gebucht", storniert:"storniert"};
const UEBERFAELLIG_TAGE = 14;
const BERICHTSARTEN = ["Besuchsbericht","Überwachungsbericht","Audit","Gutachten"];
const AUFTRAGGEBER = {strober:"Strober und Partner", eigen:"Eigene Kunden"};
const HON_FELDER = {
  eigen: [["tagessatz","Tagessatz (€)"],["km","Kilometersatz (€ pro km)"],["seminarunterlagen","Seminarunterlagen (€)"],["uebernachtung","Übernachtungspauschale (€)"],["buerotag","Bürotagessatz Jahresbericht (€)"],["jahrespauschale","Jahrespauschale (€)"]],
  strober: [["tagessatz","Tagessatz (€)"],["bericht_prozent","Bericht-Zuschlag (% vom Tagessatz)"],["stundensatz","Stundensatz (€)"],["km","Kilometersatz (€ pro km)"],["buerotag","Strober Bürotag (€)"]]
};
const STROBER_ART = {gb:"Gb-Kunde", schulung:"Schulungskunde", ihk:"Onlineschulung IHK"};
// Welche Honorarfelder gelten: bei Strober haben nur Gb-Kunden Bürotag und Bericht-Zuschlag
// Onlineschulung IHK: Abrechnung nach Stunden oder Pauschale, ohne Kilometersatz
const HON_FELDER_IHK = [["stundensatz","Stundensatz (€)"],["halbtag","Pauschale Halbtagesschulung (€)"],["tagessatz","Pauschale Tagesschulung (€)"]];
const honFelder = (ag, art) => ag === "strober" ? (art === "ihk" ? HON_FELDER_IHK : HON_FELDER.strober.filter(([key]) => !["buerotag","bericht_prozent"].includes(key) || art === "gb")) : HON_FELDER.eigen;
const isOnline = id => { const k = kunden.get(id); return k?.auftraggeber === "strober" && k?.stroberArt === "ihk"; };
// Trainer: leer = Jürgen Franz, "?" = anderer Trainer, noch nicht bekannt
const TRAINER_STANDARD = "Jürgen Franz", TRAINER_OFFEN = "?";
const TRAINER_VORSCHLAG = ["Stanley Seelig"];
const trainerText = t => !t?.trainer ? TRAINER_STANDARD : t.trainer === TRAINER_OFFEN ? "noch offen" : t.trainer;
// Onlineschulung: Abrechnungsart und Honorar des Termins
const ONLINE_ART = {stunden:"nach Stunden", halbtag:"Halbtagesschulung (Pauschale)", tag:"Tagesschulung (Pauschale)"};
function onlineHonorar(o){
  const satz = nnum(o?.satz); if(!o?.art || satz === null) return null;
  if(o.art === "stunden"){ const h = nnum(o.stunden); return h === null ? null : h * satz; }
  return satz;
}
const isGb = id => { const k = kunden.get(id); return k?.auftraggeber === "strober" && k?.stroberArt === "gb"; };
// Gesamttagessatz = Tagessatz + Bericht-Zuschlag in %
function gesamtTagessatz(hon){
  const t = nnum(hon?.tagessatz), p = nnum(hon?.bericht_prozent);
  if(t === null) return null;
  return {tag: t, prozent: p || 0, bericht: t * (p || 0) / 100, gesamt: t * (1 + (p || 0) / 100)};
}
const fmtPct = v => (+v).toLocaleString("de-DE", {maximumFractionDigits:2}) + " %";
const agLabel = k => k?.auftraggeber === "strober" ? "Strober und Partner" + (STROBER_ART[k.stroberArt] ? " · " + STROBER_ART[k.stroberArt] : "") : "Eigene Kunden";
const HON_KURZ = {tagessatz:"Tagessatz", stundensatz:"Stundensatz", km:"km", seminarunterlagen:"Unterlagen", uebernachtung:"Übernachtung", buerotag:"Bürotag JB", bericht_prozent:"Bericht", jahrespauschale:"Jahrespauschale", halbtag:"Halbtag"};
const HON_ALL = ["tagessatz","bericht_prozent","stundensatz","km","seminarunterlagen","uebernachtung","buerotag","jahrespauschale","halbtag"];
// Vorbelegung für neue Kunden bzw. beim Umstellen (nur leere Felder)
const HON_STANDARD = {eigen:{km:0.70}, strober:{km:0.65}, gb:{tagessatz:700, bericht_prozent:25, buerotag:700}, schulung:{tagessatz:800}};
const SNAP_KEY = "kdb_snapshot_v1";
const CFG_KEY = "kdb_config_v1";

let sb = null, channel = null;
let session = null;
let kunden = new Map(), termine = new Map(), hotels = new Map(), einstellungen = new Map(), emails = new Map(), jahresberichte = new Map();
let emailsDa = false;   // Tabelle "emails" vorhanden (Erweiterung 10)
let loaded = false, offlineMode = false, liveState = "wait";
let view = "todos";
let openDialog = null; // {type, id, stamp}
const ui = {todoFilter:null, q:"", ag:"", kunde:"", status:"alle", kq:"", kag:"", hfilter:"kommend", efilter:"offen", sort:"desc", jahr:"", monat:""};
// Sortierung und Zeitraum der Terminliste pro Gerät merken
const ANSICHT_KEY = "kdb_terminansicht_v1";
try { const a = JSON.parse(localStorage.getItem(ANSICHT_KEY) || "null"); if(a){ ui.sort = a.sort === "asc" ? "asc" : "desc"; ui.jahr = a.jahr || ""; ui.monat = a.monat || ""; } } catch(e){}
const ansichtMerken = () => { try { localStorage.setItem(ANSICHT_KEY, JSON.stringify({sort: ui.sort, jahr: ui.jahr, monat: ui.monat})); } catch(e){} };
const MONATSNAMEN = ["Januar","Februar","März","April","Mai","Juni","Juli","August","September","Oktober","November","Dezember"];

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const todayISO = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset()*60000).toISOString().slice(0,10); };
const fmtDate = iso => { if(!iso) return "–"; const [y,m,d] = String(iso).slice(0,10).split("-"); return `${d}.${m}.${y}`; };
const daysSince = iso => iso ? Math.round((new Date(todayISO()) - new Date(String(iso).slice(0,10))) / 864e5) : 0;
const fmtEur = v => (v === "" || v == null || isNaN(+v)) ? "" : (+v).toLocaleString("de-DE",{style:"currency",currency:"EUR"});
const kName = id => kunden.get(id)?.name || "Unbekannter Kunde";
const agOf = id => kunden.get(id)?.auftraggeber || "eigen";
const EIGENE_ARTEN = {schulung: "Schulungskunde", gb: "Gb-Kunde", beratung: "Beratungskunde", ihk: "IHK-Kunde"};
// Chip mit Auftraggeber und Kundenart(en); bei eigenen Kunden alle angehakten Kundenarten
const agChip = (ag, art, gb, arten) => `<span class="chip ${ag==="strober"?"c-sp":"c-eigen"}">${ag==="strober" ? "Strober und Partner" + (STROBER_ART[art] ? " · " + STROBER_ART[art] : "")
  : ["Eigener Kunde", ...Object.entries(EIGENE_ARTEN).filter(([key]) => key === "gb" ? gb : (arten || []).includes(key)).map(([, l]) => l)].join(" · ")}</span>`;
const kChipK = k => agChip(k?.auftraggeber || "eigen", k?.stroberArt, k?.gbKunde, k?.kundenarten);
const kChip = id => kChipK(kunden.get(id));
const fmtKm = v => (v === "" || v == null || isNaN(+v)) ? "" : (+v).toLocaleString("de-DE",{minimumFractionDigits:2, maximumFractionDigits:3}) + " €/km";
// Haken „Jahres-/Monatspauschale vereinbart“: gesetzt, oder (noch nie gespeichert) ein Betrag vorhanden.
// Zu jedem Haken gehören die Pauschalen gemäß Angebot mit derselben Gruppe (PAUSCH_FELDER[3]).
const hatBetrag = v => v !== "" && v != null && nnum(v) !== null;
const pHaken = (k, grp) => { const p = k?.pausch || {}, f = grp === "jp" ? "jp_anzeigen" : "mp_anzeigen";
  if(p[f] !== undefined) return p[f] === true;
  return PAUSCH_FELDER.some(([key,,, g]) => g === grp && hatBetrag(p[key]?.betrag)) || (grp === "jp" && hatBetrag(k?.hon?.jahrespauschale)); };
const jpHaken = k => pHaken(k, "jp");
// Pauschalen für die Kundenübersicht – nur eigene Kunden mit gesetztem Haken
function pauschBand(k, grp){
  if(!k || k.auftraggeber === "strober" || !pHaken(k, grp)) return null;
  const p = k.pausch || {}, t = [];
  if(grp === "jp" && hatBetrag(k.hon?.jahrespauschale)) t.push(`Jahrespauschale ${fmtEur(k.hon.jahrespauschale)}`);
  for(const [key,, kurz, g] of PAUSCH_FELDER) if(g === grp && hatBetrag(p[key]?.betrag)) t.push(`${kurz} ${fmtEur(p[key].betrag)}${p[key].angebot ? ` (Angebot ${p[key].angebot})` : ""}`);
  return t.length ? t : [grp === "jp" ? "Jahrespauschale vereinbart" : "Monatspauschale vereinbart"];
}
const jpAnzeige = k => pauschBand(k, "jp");
function honSummary(k, ohnePausch){
  if(!k) return "";
  const parts = honFelder(k.auftraggeber, k.stroberArt)
    .filter(([key]) => k.hon?.[key] !== "" && k.hon?.[key] != null && !(key === "jahrespauschale" && k.auftraggeber !== "strober" && (ohnePausch || !jpHaken(k))))
    .map(([key]) => {
      if(key === "bericht_prozent"){ const g = gesamtTagessatz(k.hon); return g ? `Bericht ${fmtPct(g.prozent)} (${fmtEur(g.bericht)}) · Gesamttagessatz ${fmtEur(g.gesamt)}` : `Bericht ${fmtPct(k.hon[key])}`; }
      const kurz = k.stroberArt === "ihk" && k.auftraggeber === "strober" ? ({tagessatz:"Tagespauschale", halbtag:"Halbtagespauschale"}[key] || HON_KURZ[key]) : HON_KURZ[key];
      return `${kurz} ${key==="km" ? fmtKm(k.hon[key]) : fmtEur(k.hon[key])}`;
    });
  if(k.auftraggeber !== "strober") parts.push(...pauschSummary(k.pausch, ohnePausch ? null : k));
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
// Deutsche Zahlen: „1.234,56“, „129,00“, „1.200“ (Tausenderpunkt) und „129.50“
const deNum = v => { let x = String(v).trim().replace(/\s|€/g, ""); if(x.includes(",")) x = x.replace(/\./g, "").replace(",", "."); else if(/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(x)) x = x.replace(/\./g, ""); return /^-?\d+(\.\d+)?$/.test(x) ? parseFloat(x) : NaN; };
const nnum = v => (v === "" || v == null || isNaN(deNum(v))) ? null : deNum(v);
const fmtEdit = v => (v === "" || v == null) ? "" : String(v).replace(".", ",");

// Kundenarten eigener Kunden (Erweiterung 14; Gb-Kunde steht weiter in „gb_kunde“)
const EIGEN_ART = {schulung:"Schulungskunde", beratung:"Beratungskunde", ihk:"IHK-Kunde"};
// SQL-Erweiterung 18 (Mobil 2. Ansprechpartner, Lieferantennummer, Entfernung): Spalten nur senden,
// wenn die Datenbank sie kennt oder ein Wert eingetragen ist
let kunde18Da = false, kunde21Da = false;
// Pauschalen eigener Kunden (SQL-Erweiterung 21), je mit Angebotsnummer
const PAUSCH_FELDER = [["gb_jahr","Jahrespauschale Gb-Tätigkeit (€)","Gb-Jahrespauschale","jp"],["lasi_jahr","Jahrespauschale Ladungssicherungsschulungen (€)","LaSi-Jahrespauschale","jp"],["gb_monat","Monatspauschale Gb-Tätigkeit (€)","Gb-Monatspauschale","mp"]];
const PAPIERE = [["adr","ADR",80],["iata","IATA-DGR",100],["imdg","IMDG-Code",80]];
const SQL21_TEXT = "Für die Pauschalen (Gb-Tätigkeit, Ladungssicherung, Beförderungspapiere) fehlt noch die Datenbank-Erweiterung (SQL-Schritt 21).";
const pauschLeer = p => !p || (!p.jp_anzeigen && !p.mp_anzeigen && !PAUSCH_FELDER.some(([k]) => p[k]?.betrag !== "" && p[k]?.betrag != null || p[k]?.angebot) && !PAPIERE.some(([k]) => p.papiere?.[k]?.aktiv) && !p.papiere?.angebot);
function pauschSummary(p, kunde){
  if(!p) return [];
  const t = PAUSCH_FELDER.filter(([k,,, g]) => (kunde === undefined || (kunde && pHaken(kunde, g))) && p[k]?.betrag !== "" && p[k]?.betrag != null).map(([k,, kurz]) => `${kurz} ${fmtEur(p[k].betrag)}${p[k].angebot ? ` (Angebot ${p[k].angebot})` : ""}`);
  const pap = PAPIERE.filter(([k]) => p.papiere?.[k]?.aktiv).map(([k, l]) => `${l} ${fmtEur(p.papiere[k].betrag)}`);
  if(pap.length) t.push(`Beförderungspapiere ${pap.join(", ")} je Dokument${p.papiere.angebot ? ` (Angebot ${p.papiere.angebot})` : ""}`);
  return t;
}
// Sortierung der Termine im Kundenfenster (wird gemerkt)
const KT_SORT_KEY = "kdb_kunde_terminsort";
function ktSort(v){ try { if(v) localStorage.setItem(KT_SORT_KEY, v); return localStorage.getItem(KT_SORT_KEY) === "asc" ? "asc" : "desc"; } catch(e){ return v === "asc" ? "asc" : "desc"; } }
function ktListe(ts){
  const dir = ktSort() === "asc" ? 1 : -1;
  return [...ts].sort((a,b) => dir * (((a.datum||"") + (a.uhrzeit||"")).localeCompare((b.datum||"") + (b.uhrzeit||"")))).map(t => { const td = todosFor(t); return `<div class="trow" data-kt="${esc(t.id)}">
          <div class="when">${fmtDate(t.datum)}</div>
          <div class="what"><b>${esc(t.schulungsart||"Termin")}</b><br><span>${esc([t.ort, berichtKurz(t)].filter(Boolean).join(" · "))}</span></div>
          <div class="todos">${td.length ? td.map(x=>`<span class="chip ${isOver(t)?"c-over":"c-offen"}">${ITEMS[x]}</span>`).join("") : terminStatusChip(t)}</div></div>`; }).join("");
}
function rowToKunde(r){ if(r && "mobil2" in r) kunde18Da = true; if(r && "pauschalen" in r) kunde21Da = true; if(r && "hotel_id" in r) hotel19Da = true; return {
  hotelId:r.hotel_id||"", hotelWeg:r.hotel_buchungsweg||"",
  lieferantennr:r.lieferantennr||"", entfernungKm:r.entfernung_km ?? "",id:r.id, name:r.name, ansprechpartner:r.ansprechpartner||"", telefon:r.telefon||"", mobil:r.mobil||"", email:r.email||"",
  ansprechpartner2:r.ansprechpartner2||"", telefon2:r.telefon2||"", mobil2:r.mobil2||"", email2:r.email2||"",
  kundennr:r.kundennr||"", strasse:r.strasse||"", ort:r.ort||"", notizen:r.notizen||"",
  auftraggeber:r.auftraggeber||"eigen", stroberArt:r.strober_art||"", gbKunde:!!r.gb_kunde,
  kundenarten:Array.isArray(r.kundenarten) ? r.kundenarten.filter(a => EIGEN_ART[a]) : [],
  hon:Object.fromEntries(HON_ALL.map(key => [key, r["hon_"+key] ?? ""])),
  honInd:{betrag:r.hon_individuell_betrag ?? "", art:r.hon_individuell_art||"", text:r.hon_individuell_text||""},
  pausch:(r.pauschalen && typeof r.pauschalen === "object") ? r.pauschalen : {},
  stamp:r.geaendert_am}; }
function kundeToRow(k){
  const ag = k.auftraggeber === "strober" ? "strober" : "eigen";
  const art = ag === "strober" && STROBER_ART[k.stroberArt] ? k.stroberArt : "";
  const erlaubt = new Set(honFelder(ag, art).map(x => x[0]));
  const r = {name:k.name, ansprechpartner:k.ansprechpartner||"", telefon:k.telefon||"", mobil:k.mobil||"", email:k.email||"",
    ansprechpartner2:k.ansprechpartner2||"", telefon2:k.telefon2||"", email2:k.email2||"",
    ...((kunde18Da || k.mobil2 || k.lieferantennr || nnum(k.entfernungKm) !== null) ? {mobil2:k.mobil2||"", lieferantennr:k.lieferantennr||"", entfernung_km:nnum(k.entfernungKm)} : {}),
    ...hotelSpalten(k.hotelId, k.hotelWeg, "hotel_buchungsweg"),
    kundennr:k.kundennr||"", strasse:k.strasse||"", ort:k.ort||"", notizen:k.notizen||"", auftraggeber:ag, strober_art:art, gb_kunde: ag === "eigen" && !!k.gbKunde,
    kundenarten: ag === "eigen" ? (k.kundenarten || []).filter(a => EIGEN_ART[a]) : [],
    hon_individuell_betrag:nnum(k.honInd?.betrag), hon_individuell_art:k.honInd?.art||"", hon_individuell_text:k.honInd?.text||""};
  for(const key of HON_ALL) r["hon_"+key] = erlaubt.has(key) ? nnum(k.hon?.[key]) : null;
  if(kunde21Da) r.pauschalen = ag === "eigen" ? (k.pausch || {}) : {};
  else if(ag === "eigen" && !pauschLeer(k.pausch)) r.pauschalen = k.pausch;
  return r;
}
// Zweiter Bericht (SQL-Erweiterung 17): Spalten nur senden, wenn die Datenbank sie kennt oder ein Wert eingetragen ist
let bericht2Da = false;
const hatBericht2 = b => !!(b && (b.art || b.nr || b.datum || b.entwurf));
function rowToTermin(r){ if(r && "bericht2_art" in r) bericht2Da = true; if(r && "hotel_id" in r) hotel19Da = true; return {
  hotelId:r.hotel_id||"", hotelWeg:r.hotel_buchungsweg||"",
  id:r.id, kundeId:r.kunde_id, datum:r.datum||"", uhrzeit:r.uhrzeit||"", ort:r.ort||"", teilnehmer:r.teilnehmer ?? "",
  schulungsart:r.schulungsart||"", status:r.status||"geplant", notizen:r.notizen||"",
  bericht:{st:r.bericht_status||"offen", datum:r.bericht_datum||"", info:r.bericht_info||"", art:r.bericht_art||"", nr:r.bericht_nr||"", entwurf:r.bericht_entwurf_datum||""},
  bericht2:{art:r.bericht2_art||"", nr:r.bericht2_nr||"", datum:r.bericht2_datum||"", entwurf:r.bericht2_entwurf_datum||""},
  bescheinigung:{st:r.besch_status||"offen", datum:r.besch_datum||"", anzahl:r.besch_anzahl ?? "", info:r.besch_info||""},
  rechnung:{st:r.rechnung_status||"offen", datum:r.rechnung_datum||"", nummer:r.rechnung_nr||"", betrag:r.rechnung_betrag ?? "", bezahltAm:r.bezahlt_am||""},
  km:r.km ?? "", strecke:r.strecke||"", univelop:{st:r.univelop_status||"offen", datum:r.univelop_datum||""},
  schulungsinhalte:r.schulungsinhalte||"", teilnehmerListe:Array.isArray(r.teilnehmer_liste) ? r.teilnehmer_liste : [],
  hotelNoetig:!!r.hotel_noetig, hotelErinnert:r.hotel_erinnert_am || "",
  trainer:r.trainer || "", online:{art:r.online_art || "", stunden:r.online_stunden ?? "", satz:r.online_satz ?? ""},
  stamp:r.geaendert_am }; }
function terminToRow(t){ return {
  kunde_id:t.kundeId, datum:t.datum, uhrzeit:t.uhrzeit||"", ort:t.ort||"", teilnehmer:nint(t.teilnehmer),
  schulungsart:t.schulungsart||"", status:t.status||"geplant", notizen:t.notizen||"",
  bericht_status:t.bericht.st, bericht_datum:nz(t.bericht.datum), bericht_info:t.bericht.info||"", bericht_art:t.bericht.art||"", bericht_nr:t.bericht.nr||"", bericht_entwurf_datum:nz(t.bericht.entwurf),
  besch_status:t.bescheinigung.st, besch_datum:nz(t.bescheinigung.datum), besch_anzahl:nint(t.bescheinigung.anzahl), besch_info:t.bescheinigung.info||"",
  rechnung_status:t.rechnung.st, rechnung_datum:nz(t.rechnung.datum), rechnung_nr:t.rechnung.nummer||"", rechnung_betrag:nnum(t.rechnung.betrag), bezahlt_am:nz(t.rechnung.bezahltAm),
  km:nnum(t.km), strecke:t.strecke||"", univelop_status:t.univelop?.st||"offen", univelop_datum:nz(t.univelop?.datum),
  schulungsinhalte:t.schulungsinhalte||"", hotel_noetig:!!t.hotelNoetig,
  trainer:t.trainer||"", online_art:t.online?.art||"", online_stunden:t.online?.art === "stunden" ? nnum(t.online?.stunden) : null, online_satz:t.online?.art ? nnum(t.online?.satz) : null,
  teilnehmer_liste:(t.teilnehmerListe||[]).map(p => ({anrede:p.anrede||"", vorname:(p.vorname||"").trim(), name:(p.name||"").trim()})).filter(p => p.vorname || p.name),
  ...hotelSpalten(t.hotelId, t.hotelWeg, "hotel_buchungsweg"),
  ...((bericht2Da || hatBericht2(t.bericht2)) ? {bericht2_art:t.bericht2?.art||"", bericht2_nr:t.bericht2?.nr||"", bericht2_datum:nz(t.bericht2?.datum), bericht2_entwurf_datum:nz(t.bericht2?.entwurf)} : {}) }; }

/* ---------- Hotelliste, Hotelpräferenz und Buchungsweg (SQL-Erweiterung 19) ---------- */
const BUCHUNGSWEGE = ["Direktbuchung beim Hotel", "Booking.com", "HRS", "Expedia", "hotel.de", "Anderes Buchungsportal"];
let hotelliste = new Map(), hotellisteDa = false, hotel19Da = false, hotel20Da = false;
// Spalten nur senden, wenn die Datenbank sie kennt oder etwas gewählt ist
const hotelSpalten = (hid, weg, wegSpalte) => (hotel19Da || hid || weg) ? {hotel_id: hid || null, [wegSpalte]: weg || ""} : {};
function rowToHotelStamm(r){ return {id:r.id, name:r.name||"", ort:r.ort||"", adresse:r.adresse||"", telefon:r.telefon||"", email:r.email||"",
  buchungsweg:r.buchungsweg||"", link:r.link||"", notizen:r.notizen||"", stamp:r.geaendert_am}; }
function hotelStammToRow(h){ return {name:h.name||"", ort:h.ort||"", adresse:h.adresse||"", telefon:h.telefon||"", email:h.email||"",
  buchungsweg:h.buchungsweg||"", link:h.link||"", notizen:h.notizen||""}; }
const hotelStammName = h => h ? [h.name, h.ort].filter(Boolean).join(", ") : "";
const hotelListeSortiert = () => [...hotelliste.values()].sort((a,b) => (a.name||"").localeCompare(b.name||"", "de") || (a.ort||"").localeCompare(b.ort||"", "de"));
const sicherLink = u => /^https?:\/\//i.test(u || "") ? u : (/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(u || "") ? "https://" + u : "");
const SQL19_TEXT = "Für Hotelliste, Hotelpräferenz und Reservierungen fehlt noch die Datenbank-Erweiterung (SQL-Schritt 19).";
const SQL20_TEXT = "Für Frühstück, Parken und die Kalkulation fehlt noch die Datenbank-Erweiterung (SQL-Schritt 20).";
const istSql20Fehler = e => /fruehstueck|parken|quelle/i.test(e?.message || "");
const istSql19Fehler = e => /hotel_id|hotel_buchungsweg|buchungsweg|hotelliste|bucket not found|row-level security/i.test(e?.message || "");
function hotelOptionen(hid){
  return `<option value="">– kein Hotel gewählt –</option>${hotelListeSortiert().map(h => `<option value="${esc(h.id)}" ${h.id===hid?"selected":""}>${esc(hotelStammName(h))}</option>`).join("")}
    ${hid && !hotelliste.has(hid) ? `<option value="${esc(hid)}" selected>(Hotel nicht mehr in der Liste)</option>` : ""}
    ${canWrite() && hotellisteDa ? `<option value="__neu">+ Neues Hotel anlegen …</option>` : ""}`;
}
function wegOptionen(weg){
  return `<option value="">– wählen –</option>${BUCHUNGSWEGE.map(w => `<option ${w===weg?"selected":""}>${esc(w)}</option>`).join("")}${weg && !BUCHUNGSWEGE.includes(weg) ? `<option selected>${esc(weg)}</option>` : ""}`;
}
// Auswahlfelder Hotel + Buchungsweg (in einem .grid), p = Präfix der Feld-IDs
function hotelWahlHtml(p, hid, weg, dis, opts = {}){
  return `<div class="field hw-h"><label for="${p}_hsel">${esc(opts.label || "Hotelpräferenz")} <span class="f-quelle" id="${p}_hquelle" ${opts.hinweis ? "" : "hidden"}>${esc(opts.hinweis || "")}</span></label><select id="${p}_hsel" ${dis} ${hotellisteDa ? "" : "disabled"}>${hotelOptionen(hid)}</select></div>
    <div class="field hw-w"><label for="${p}_hweg">Buchungsweg</label><select id="${p}_hweg" ${dis}>${wegOptionen(weg)}</select></div>
    <div class="field wide hotel-info" id="${p}_hinfo" hidden></div>
    ${hotellisteDa ? "" : `<div class="field wide hint">${esc(SQL19_TEXT)}</div>`}
    ${canWrite() ? `<div class="field wide hotel-neu" id="${p}_hneu" hidden>
      <div class="hotel-neu-h">Neues Hotel für die Hotelliste</div>
      <div class="grid">
        ${field(p+"_hn_name","Hotel","","text","",false)}
        ${field(p+"_hn_ort","PLZ / Ort","")}
        ${field(p+"_hn_adr","Straße","")}
        ${field(p+"_hn_tel","Telefon","","tel")}
        ${field(p+"_hn_mail","E-Mail","","email")}
        <div class="field"><label for="${p}_hn_weg">Üblicher Buchungsweg</label><select id="${p}_hn_weg">${wegOptionen("")}</select></div>
        ${field(p+"_hn_link","Internetseite / Buchungslink","","url",'placeholder="https://…"',true)}
      </div>
      <div class="tn-actions"><button class="btn small primary" type="button" id="${p}_hn_ok">Hotel speichern und auswählen</button><button class="btn small" type="button" id="${p}_hn_cancel">Abbrechen</button></div>
    </div>` : ""}`;
}
function hotelInfoHtml(h){
  if(!h) return "";
  const link = sicherLink(h.link);
  return [h.adresse || h.ort ? `<span>📍 ${esc([h.adresse, h.ort].filter(Boolean).join(", "))}</span>` : "",
    h.telefon ? `<a href="tel:${esc(h.telefon.replace(/[^\d+]/g, ""))}">☎ ${esc(h.telefon)}</a>` : "",
    h.email ? `<a href="mailto:${esc(h.email)}">✉ ${esc(h.email)}</a>` : "",
    link ? `<a href="${esc(link)}" target="_blank" rel="noopener">Buchungsseite öffnen ↗</a>` : ""].filter(Boolean).join("");
}
// Verhalten der Auswahl; onWahl(hotel) nach jeder Änderung des Hotels
function hotelWahlBinden(p, {onWahl} = {}){
  const sel = $("#"+p+"_hsel"), weg = $("#"+p+"_hweg"), info = $("#"+p+"_hinfo"), neu = $("#"+p+"_hneu");
  if(!sel) return {};
  let bisher = sel.value, wegAuto = !weg.value;
  const infoZeigen = () => { const h = hotelliste.get(sel.value); info.innerHTML = hotelInfoHtml(h); info.hidden = !info.innerHTML; };
  const waehlen = (hid, {vonHand = true} = {}) => {
    sel.value = hid; bisher = hid; infoZeigen();
    const h = hotelliste.get(hid);
    if(h?.buchungsweg && (wegAuto || !weg.value)){ weg.value = h.buchungsweg; wegAuto = true; }
    if(vonHand){ const q = $("#"+p+"_hquelle"); if(q) q.hidden = true; }
    onWahl?.(h || null, vonHand);
  };
  weg.addEventListener("change", () => { wegAuto = !weg.value; const q = $("#"+p+"_hquelle"); if(q) q.hidden = true; });
  sel.addEventListener("change", () => {
    if(sel.value === "__neu"){ sel.value = bisher; if(neu){ neu.hidden = false; $("#"+p+"_hn_name").focus(); } return; }
    waehlen(sel.value);
  });
  if(neu){
    $("#"+p+"_hn_cancel").onclick = () => { neu.hidden = true; };
    $("#"+p+"_hn_ok").onclick = async () => {
      const m = {name: $("#"+p+"_hn_name").value.trim(), ort: $("#"+p+"_hn_ort").value.trim(), adresse: $("#"+p+"_hn_adr").value.trim(),
        telefon: $("#"+p+"_hn_tel").value.trim(), email: $("#"+p+"_hn_mail").value.trim(), buchungsweg: $("#"+p+"_hn_weg").value, link: $("#"+p+"_hn_link").value.trim()};
      if(!m.name){ toast("Bitte den Namen des Hotels eingeben"); $("#"+p+"_hn_name").focus(); return; }
      const b = $("#"+p+"_hn_ok"); b.disabled = true;
      const {data, error} = await sb.from("hotelliste").insert(hotelStammToRow(m)).select();
      b.disabled = false;
      if(error){ toast(istSql19Fehler(error) ? SQL19_TEXT : errText(error)); return; }
      const h = rowToHotelStamm(data[0]); hotelliste.set(h.id, h); saveSnapshot();
      sel.innerHTML = hotelOptionen(h.id); neu.hidden = true;
      if(m.buchungsweg){ weg.value = m.buchungsweg; wegAuto = true; }
      waehlen(h.id); toast(`„${h.name}“ in die Hotelliste aufgenommen`);
    };
  }
  infoZeigen();
  return {
    wert: () => ({hotelId: sel.value === "__neu" ? "" : sel.value, weg: weg.value}),
    // Vorgabe (z. B. aus dem Kunden) setzen, ohne dass es als Handänderung gilt
    vorgabe: (hid, w, hinweis) => { sel.innerHTML = hotelOptionen(hid || ""); sel.value = hid || ""; bisher = sel.value; weg.innerHTML = wegOptionen(w || ""); wegAuto = !w; infoZeigen();
      if(!w && hotelliste.get(hid)?.buchungsweg){ weg.value = hotelliste.get(hid).buchungsweg; wegAuto = true; }
      const q = $("#"+p+"_hquelle"); if(q){ q.textContent = hinweis || ""; q.hidden = !hinweis; } }
  };
}
function rowToHotel(r){ if(r && "hotel_id" in r) hotel19Da = true; if(r && "fruehstueck" in r) hotel20Da = true; return {fruehstueck:r.fruehstueck ?? "", fruehstueckInkl:!!r.fruehstueck_inkl, parken:r.parken ?? "", quelle:r.quelle || "",id:r.id, terminId:r.termin_id, hotelId:r.hotel_id||"", buchungsweg:r.buchungsweg||"", hotel:r.hotel||"", adresse:r.adresse||"", telefon:r.telefon||"",
  anreise:r.anreise||"", abreise:r.abreise||"", buchungsnr:r.buchungsnr||"", preis:r.preis ?? "", status:r.status||"offen", notizen:r.notizen||"", stamp:r.geaendert_am}; }
function hotelToRow(h){ return {termin_id:h.terminId, hotel:h.hotel||"", adresse:h.adresse||"", telefon:h.telefon||"", anreise:nz(h.anreise), abreise:nz(h.abreise),
  buchungsnr:h.buchungsnr||"", preis:nnum(h.preis), status:h.status||"offen", notizen:h.notizen||"", ...hotelSpalten(h.hotelId, h.buchungsweg, "buchungsweg"),
  ...((hotel20Da || !leer(h.fruehstueck) || h.fruehstueckInkl || !leer(h.parken)) ? {fruehstueck:nnum(h.fruehstueck), fruehstueck_inkl:!!h.fruehstueckInkl, parken:nnum(h.parken), quelle:h.quelle||""} : {})}; }
const hotelsFor = terminId => [...hotels.values()].filter(h => h.terminId === terminId);
const tageBis = iso => iso ? Math.round((new Date(String(iso).slice(0,10)) - new Date(todayISO())) / 864e5) : null;
// Hotel muss noch gebucht werden (Übernachtung nötig, keine gültige Buchung, Termin in der Zukunft)
const hotelOffen = t => !!t && t.hotelNoetig && t.status !== "abgesagt" && t.datum >= todayISO() && !hotelsFor(t.id).some(h => h.status === "gebucht");
// … und die 6-Wochen-Frist hat begonnen
const hotelFaellig = t => hotelOffen(t) && tageBis(t.datum) <= HOTEL_VORLAUF_TAGE;

// E-Mail mit fertigem Betreff und Text in der Mail-App öffnen
function mailOeffnen(betreff, text){
  const an = erinnerungMail();
  if(!an){ toast("Bitte zuerst unter „Terminplanung → Einstellungen“ die E-Mail-Adresse für Erinnerungen eintragen"); return; }
  const a = document.createElement("a");
  a.href = `mailto:${encodeURIComponent(an).replace(/%40/g, "@")}?subject=${encodeURIComponent(betreff)}&body=${encodeURIComponent(text)}`;
  a.className = "mail-link"; a.hidden = true; document.body.appendChild(a); a.click(); setTimeout(() => a.remove(), 1000);
}
function hotelMail(t){
  const k = kunden.get(t.kundeId);
  const betreff = `Hotelbuchung zum Termin des Kunden durchführen: ${k?.name || "Kunde"} – ${fmtDate(t.datum)}`;
  const text = [
    "Hotelbuchung zum Termin des Kunden durchführen.", "",
    `Kunde: ${k?.name || "–"}`,
    `Termin: ${fmtDate(t.datum)}${t.uhrzeit ? " " + t.uhrzeit + " Uhr" : ""}`,
    t.schulungsart ? `Schulungsart: ${t.schulungsart}` : "",
    t.ort ? `Ort: ${t.ort}` : (k?.ort ? `Ort: ${k.ort}` : ""),
    `Noch ${tageBis(t.datum)} Tage bis zum Termin.`, "",
    `Kundendatenbank: ${location.origin + location.pathname}#hotels`
  ].filter(x => x !== "").join("\n");
  mailOeffnen(betreff, text);
}

/* ---------- Fachlogik ---------- */
function todosFor(t){
  if(!t || t.status === "abgesagt") return [];
  const faellig = t.status === "durchgefuehrt" || (t.datum && t.datum <= todayISO());
  const out = [];
  if(!faellig){
    // Ein Bericht im Entwurf ist immer ein offener Punkt – auch vor dem Termindatum
    if(istEntwurf(t)) out.push("bericht");
  } else {
    for(const k of ["bericht","bescheinigung","rechnung"]) if(stOf(t,k) === "offen") out.push(k);
    // Zahlung offen: nur wenn eine Rechnung mit Datum gestellt und noch nicht bezahlt ist
    if(stOf(t,"rechnung") === "erledigt" && t.rechnung?.datum && !t.rechnung?.bezahltAm) out.push("zahlung");
    if(isGb(t.kundeId) && stOf(t,"univelop") === "offen") out.push("univelop");
  }
  // Hotel: ab 6 Wochen vor dem Termin, solange nicht gebucht
  if(hotelFaellig(t)) out.push("hotel");
  return out;
}
const isOver = t => daysSince(t.datum) > UEBERFAELLIG_TAGE;

/* ---------- Hilfen ---------- */
function toast(msg, dauer = 2800){ document.querySelectorAll(".toast").forEach(x => x.remove()); const el = document.createElement("div"); el.className = "toast"; el.textContent = msg; document.body.appendChild(el); setTimeout(() => el.remove(), dauer); }
function setStatus(html, bad){ $("#status").innerHTML = html ? `<div class="note ${bad?"bad":""}">${html}</div>` : ""; }
function setLive(state){
  liveState = state;
  const dot = $("#syncDot"), txt = $("#syncText");
  dot.className = "dot " + ({live:"live", wait:"wait", off:"off"}[state] || "");
  txt.textContent = {live:"Live synchronisiert", wait:"Verbinde …", off:"Offline – nur Lesen"}[state] || "";
}
function show(id){ for(const s of ["setup","login","newpw","mfa","app"]) $("#"+s).hidden = s !== id; }
function errText(e){
  const m = (e?.message || "").toLowerCase();
  if(m.includes("failed to fetch") || m.includes("network")) return "Keine Verbindung. Bitte Internet prüfen.";
  if(m.includes("foreign key")) return "Dieser Kunde hat noch Termine. Bitte diese zuerst löschen.";
  if(m.includes("jwt") || m.includes("auth")) return "Ihre Anmeldung ist abgelaufen. Bitte neu anmelden.";
  return "Speichern fehlgeschlagen: " + (e?.message || "unbekannter Fehler");
}
function saveSnapshot(){
  try { localStorage.setItem(SNAP_KEY, JSON.stringify({at:new Date().toISOString(), kunden:[...kunden.values()], termine:[...termine.values()], hotels:[...hotels.values()], hotelliste:[...hotelliste.values()], einstellungen:[...einstellungen.entries()], jahresberichte:[...jahresberichte.values()],
    emails: emailsDa ? offeneEmails().map(e => ({...e, auszug: e.auszug.slice(0, 1500)})) : null})); } catch(e){}
}
function loadSnapshot(){
  try { const s = JSON.parse(localStorage.getItem(SNAP_KEY) || "null"); if(!s) return null;
    kunden = new Map(s.kunden.map(k => [k.id,k])); termine = new Map(s.termine.map(t => [t.id,t]));
    hotels = new Map((s.hotels||[]).map(h => [h.id,h])); hotelliste = new Map((s.hotelliste||[]).map(h => [h.id,h])); hotellisteDa = hotelliste.size > 0; einstellungen = new Map(s.einstellungen||[]); jahresberichte = new Map((s.jahresberichte||[]).map(j => [j.id,j]));
    emailsDa = Array.isArray(s.emails); emails = new Map((s.emails||[]).map(e => [e.id,e])); return s.at; } catch(e){ return null; }
}

/* ---------- Routing ---------- */
function setView(v, push=true){
  view = ["todos","emails","termine","kunden","jahresberichte","planung","hotels","auswertung"].includes(v) ? v : "todos";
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
  $("#cntHotels").textContent = tList.filter(hotelOffen).length;
  $("#cntJb").textContent = jbKunden().filter(k => !jbErledigt(k, jbJahr())).length;
  $("#cntEmails").textContent = offeneEmails().length;
  $("#tabEmails").classList.toggle("hat-anfrage", offeneEmails().some(e => e.kategorie === "terminanfrage"));
  $("#btnNewKunde").hidden = !canWrite(); $("#btnNewTermin").hidden = !canWrite();
  if(!loaded) return;
  const v = $("#view");
  const y = window.scrollY;
  if(view === "todos") v.innerHTML = renderTodos(tList);
  else if(view === "termine") v.innerHTML = renderTermine(tList);
  else if(view === "planung") v.innerHTML = renderPlanung();
  else if(view === "hotels") v.innerHTML = renderHotels(tList);
  else if(view === "jahresberichte") v.innerHTML = renderJahresberichte();
  else if(view === "auswertung") v.innerHTML = renderAuswertung();
  else if(view === "emails") v.innerHTML = renderEmails();
  else v.innerHTML = renderKunden(tList);
  bindView();
  window.scrollTo(0, y);
  if(nativ) nativ.aenderung();
}

// Offener Bericht, für den schon ein Entwurf erstellt wurde
const berichtKurz = t => [t.bericht, t.bericht2].map(b => [b?.art, b?.nr && "Nr. " + b.nr].filter(Boolean).join(" ")).filter(Boolean).join(" · ");
const istEntwurf = t => stOf(t,"bericht") === "offen" && !!(t.bericht?.entwurf || t.bericht2?.entwurf);
const entwurfDatum = t => [t.bericht?.entwurf, t.bericht2?.entwurf].filter(Boolean).sort()[0] || "";
const ALARM = `<span class="alarm" aria-label="Achtung">!</span>`;
function todoChip(t,k){
  if(k === "hotel"){
    const n = tageBis(t.datum);
    return `<span class="todo hotel ${n <= 14 ? "over" : ""}">🏨 Hotel buchen · noch ${n} Tage${t.hotelErinnert ? ` · ✉ ${fmtDate(t.hotelErinnert.slice(0,10))}` : ""} <button type="button" data-hotelmail="${esc(t.id)}" title="Erinnerung per E-Mail" aria-label="Erinnerung per E-Mail">✉</button>${canWrite() ? `<button type="button" data-hotelneu="${esc(t.id)}" title="Hotelbuchung eintragen" aria-label="Hotelbuchung eintragen">+</button>` : ""}</span>`;
  }
  const over = isOver(t);
  const entwurf = k === "bericht" && istEntwurf(t);
  return `<span class="todo ${over?"over":""} ${entwurf?"entwurf":""}">${entwurf?ALARM:""}${ITEMS[k]}${entwurf?" · Entwurf":""}${over?" überfällig":""}${canWrite()?` <button type="button" data-done="${esc(t.id)}" data-k="${k}" title="Als erledigt markieren (heute)" aria-label="${ITEMS[k]} erledigt">✓</button>`:""}</span>`;
}

function renderTodos(tList){
  if(!kunden.size && !tList.length) return mailHinweis() + `<div class="empty"><strong>Noch keine Kunden angelegt</strong>Legen Sie über „+ Kunde“ den ersten Kunden an und tragen Sie dann mit „+ Termin“ die Schulungstermine ein.</div>`;
  const counts = Object.fromEntries(Object.keys(ITEMS).map(k => [k, [0,0]]));
  tList.forEach(t => todosFor(t).forEach(k => { counts[k][0]++; if(isOver(t)) counts[k][1]++; }));
  const entwuerfe = tList.filter(t => todosFor(t).includes("bericht") && istEntwurf(t)).length;
  const stats = Object.keys(ITEMS).map(k => `
    <button type="button" class="stat ${k==="bericht"&&entwuerfe?"has-alarm":""}" data-filter="${k}" aria-pressed="${ui.todoFilter===k}">
      ${k==="bericht"&&entwuerfe ? `<span class="stat-alarm" title="${entwuerfe} Bericht(e) im Entwurf erstellt">!</span>` : ""}
      <span class="n">${counts[k][0]}</span>
      <span class="l">${k==="zahlung"?"Zahlungseingänge offen":k==="univelop"?"UNIVELOP-Abschlüsse offen":k==="hotel"?"Hotelbuchungen offen":ITEMS[k]+" offen"}</span>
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

  return `${mailHinweis()}<div class="stats">${stats}</div>
    <div class="sec-h"><h2>${ui.todoFilter ? ITEMS[ui.todoFilter]+": offen je Kunde" : "Offen je Kunde und Termin"}</h2><p>Fällig ab Termindatum · rot = älter als ${UEBERFAELLIG_TAGE} Tage · ✓ setzt erledigt mit heutigem Datum</p></div>
    ${groups || `<div class="empty"><strong>Alles erledigt</strong>${ui.todoFilter?"Für diesen Filter gibt es keine offenen Punkte.":"Zu vergangenen Terminen ist nichts mehr offen."}</div>`}
    <div class="sec-h"><h2>Anstehende Termine</h2><p>nächste 60 Tage</p></div>${upcoming}`;
}

function itemChip(t,k){
  const extra = k === "bericht" && (t.bericht?.art || t.bericht?.nr || hatBericht2(t.bericht2)) ? `<span class="sub">${esc(berichtKurz(t))}</span>` : "";
  return itemChipCore(t,k) + extra;
}
function itemChipCore(t,k){
  if(k === "bericht" && istEntwurf(t)) return `<span class="chip c-entwurf">! Entwurf ${fmtDate(entwurfDatum(t))}</span>`;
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
    if(ui.jahr && !(t.datum || "").startsWith(ui.jahr + "-")) return false;
    if(ui.monat && (t.datum || "").slice(5, 7) !== String(ui.monat).padStart(2, "0")) return false;
    const open = todosFor(t).length > 0;
    const past = t.status === "durchgefuehrt" || t.datum <= today;
    if(ui.status === "offen" && !open) return false;
    if(ui.status === "abgeschlossen" && (open || t.status === "abgesagt" || !past)) return false;
    if(ui.status === "geplant" && (t.status === "abgesagt" || past)) return false;
    if(ui.status === "abgesagt" && t.status !== "abgesagt") return false;
    if(q){ const hay = [kName(t.kundeId), t.schulungsart, t.ort, t.notizen, t.rechnung?.nummer, t.bericht?.nr, t.bericht?.art, t.bericht2?.nr, t.bericht2?.art, t.strecke, t.schulungsinhalte, t.trainer ? trainerText(t) : "", (t.teilnehmerListe||[]).map(tnText).join(" ")].join(" ").toLowerCase(); if(!hay.includes(q)) return false; }
    return true;
  }).sort((a,b) => {
    const x = (a.datum||"") + (a.uhrzeit||""), y = (b.datum||"") + (b.uhrzeit||"");
    return ui.sort === "asc" ? x.localeCompare(y) : y.localeCompare(x);
  });
  const kOpts = kundeOptions(ui.ag, ui.kunde);
  const jahre = [...new Set(tList.map(t => (t.datum || "").slice(0, 4)).filter(Boolean))].sort();
  if(ui.jahr && !jahre.includes(ui.jahr)) jahre.push(ui.jahr);
  const filters = `<div class="filters">
    <input type="search" id="fq" placeholder="Suchen: Kunde, Schulungsart, Ort, Rechnungs- oder Berichts-Nr." value="${esc(ui.q)}" aria-label="Termine durchsuchen">
    <select id="fa" aria-label="Auftraggeber"><option value="">Alle Auftraggeber</option>${Object.entries(AUFTRAGGEBER).map(([v,l])=>`<option value="${v}" ${ui.ag===v?"selected":""}>${l}</option>`).join("")}</select>
    <select id="fk" aria-label="Kunde"><option value="">Alle Kunden</option>${kOpts}</select>
    <select id="fs" aria-label="Status">${[["alle","Alle Termine"],["offen","Mit offenen ToDos"],["abgeschlossen","Abgeschlossen"],["geplant","Geplant"],["abgesagt","Abgesagt"]].map(([v,l])=>`<option value="${v}" ${ui.status===v?"selected":""}>${l}</option>`).join("")}</select>
  </div>
  <div class="filters filters-zeit">
    <select id="fsort" aria-label="Sortierung"><option value="desc" ${ui.sort==="desc"?"selected":""}>Datum absteigend (neueste zuerst)</option><option value="asc" ${ui.sort==="asc"?"selected":""}>Datum aufsteigend (älteste zuerst)</option></select>
    <select id="fjahr" aria-label="Jahr"><option value="">Alle Jahre</option>${jahre.map(j => `<option value="${j}" ${ui.jahr===j?"selected":""}>${j}</option>`).join("")}</select>
    <select id="fmonat" aria-label="Monat"><option value="">Alle Monate</option>${MONATSNAMEN.map((m, i) => `<option value="${i+1}" ${String(ui.monat)===String(i+1)?"selected":""}>${m}</option>`).join("")}</select>
    <span class="treffer">${rows.length} Termin${rows.length===1?"":"e"}</span>
  </div>`;
  if(!tList.length) return filters + `<div class="empty"><strong>Noch keine Termine</strong>Mit „+ Termin“ legen Sie den ersten Schulungstermin an.</div>`;
  return filters + `<div class="tablebox"><table>
    <thead><tr><th>Datum</th><th>Kunde</th><th>Schulungsart</th><th>TN</th><th>km</th><th>Status</th><th>Bericht</th><th>Bescheinigungen</th><th>Rechnung</th><th>UNIVELOP</th></tr></thead>
    <tbody>${rows.map(t => `<tr data-termin="${esc(t.id)}" tabindex="0">
      <td class="num">${fmtDate(t.datum)}${t.uhrzeit?`<span class="sub">${esc(t.uhrzeit)} Uhr</span>`:""}</td>
      <td>${esc(kName(t.kundeId))}<span class="sub">${esc([agLabel(kunden.get(t.kundeId)), t.ort].filter(Boolean).join(" · "))}</span></td>
      <td>${esc(t.schulungsart||"–")}${t.trainer && agOf(t.kundeId) !== "strober" ? `<span class="sub">Trainer: ${esc(trainerText(t))}</span>` : ""}${isOnline(t.kundeId) && t.online?.art ? `<span class="sub">Online · ${esc(ONLINE_ART[t.online.art])}${onlineHonorar(t.online) !== null ? " · " + esc(fmtEur(onlineHonorar(t.online))) : ""}</span>` : ""}</td>
      <td class="num">${t.teilnehmer!==""?esc(t.teilnehmer):"–"}</td>
      <td class="num">${isOnline(t.kundeId) ? "online" : t.km!==""&&t.km!=null?esc(fmtEdit(t.km)):"–"}</td>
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
  const list = [...kunden.values()].filter(k => (!ui.kag || (k.auftraggeber||"eigen") === ui.kag) && (!q || [k.name,k.ansprechpartner,k.ort,k.email,k.kundennr,k.telefon,k.mobil,k.ansprechpartner2,k.telefon2,k.mobil2,k.email2,k.lieferantennr,hotelliste.get(k.hotelId)?.name].join(" ").toLowerCase().includes(q))).sort((a,b)=>a.name.localeCompare(b.name,"de"));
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
    return `<div class="kcard" role="button" tabindex="0" data-kunde="${esc(k.id)}">
      <div class="kc-h"><h3>${esc(k.name)}</h3>${kChipK(k)}</div>
      <div class="meta">${k.ansprechpartner?`<span>${esc(k.ansprechpartner)}</span>`:""}${k.telefon?`<span class="tel">${esc(k.telefon)}</span>`:""}${k.mobil?`<span class="tel">${esc(k.mobil)} <small>(mobil)</small></span>`:""}${k.email?`<span>${esc(k.email)}</span>`:""}${(k.ansprechpartner2||k.telefon2||k.mobil2||k.email2)?`<span class="ap2">2. Ansprechpartner: ${esc([k.ansprechpartner2, k.telefon2, k.mobil2 && k.mobil2 + " (mobil)", k.email2].filter(Boolean).join(" · "))}</span>`:""}${k.ort?`<span>${esc(k.ort)}</span>`:""}${nnum(k.entfernungKm)!==null?`<span>${esc(fmtEdit(k.entfernungKm))} km ab Koblenz</span>`:""}${k.hotelId && hotelliste.get(k.hotelId) ? `<span>🏨 ${esc(hotelliste.get(k.hotelId).name)}${k.hotelWeg ? " · " + esc(k.hotelWeg) : ""}</span>` : ""}</div>
      ${["jp","mp"].map(g => { const b = pauschBand(k, g); return b ? `<div class="jp-band" title="${g === "jp" ? "Jahrespauschale" : "Monatspauschale"} laut Stammdaten">📌 ${b.map(esc).join(" · ")}</div>` : ""; }).join("")}
      ${honSummary(k, true) ? `<div class="hon">${esc(honSummary(k, true))}</div>` : ""}
      <div class="foot"><span class="chip c-geplant">${ts.length} Termin${ts.length===1?"":"e"}</span>${open?`<span class="chip c-offen">${open} ToDo${open===1?"":"s"} offen</span>`:`<span class="chip c-erledigt">nichts offen</span>`}${next?`<span class="chip c-geplant">nächster: ${fmtDate(next.datum)}</span>`:""}${emailsVon(k.id).length?`<span class="chip c-sp">✉️ ${emailsVon(k.id).length} offen</span>`:""}</div>
    </div>`;}).join("")}</div>`;
}

function bindView(){
  const v = $("#view");
  v.querySelectorAll("[data-filter]").forEach(b => b.onclick = () => { ui.todoFilter = ui.todoFilter === b.dataset.filter ? null : b.dataset.filter; render(); });
  v.querySelectorAll("[data-done]").forEach(b => b.onclick = e => { e.stopPropagation(); quickDone(b.dataset.done, b.dataset.k, b); });
  v.querySelectorAll("[data-termin]").forEach(el => {
    el.onclick = () => openTermin(el.dataset.termin);
    el.onkeydown = e => { if(e.key === "Enter" && el.tagName === "TR") openTermin(el.dataset.termin); };
  });
  v.querySelectorAll("[data-kunde]").forEach(el => { el.onclick = () => openKunde(el.dataset.kunde); if(el.matches(".kcard")) el.onkeydown = e => { if(e.key === "Enter" || e.key === " "){ e.preventDefault(); openKunde(el.dataset.kunde); } }; });
  const keepFocus = (id, key) => { const el = $("#"+id); if(!el) return; el.oninput = () => { ui[key] = el.value; const p = el.selectionStart; render(); const n = $("#"+id); n.focus(); try{ n.setSelectionRange(p,p); }catch(e){} }; };
  keepFocus("fq","q"); keepFocus("fkq","kq");
  const fk = $("#fk"); if(fk) fk.onchange = () => { ui.kunde = fk.value; render(); };
  const fs = $("#fs"); if(fs) fs.onchange = () => { ui.status = fs.value; render(); };
  const fsort = $("#fsort"); if(fsort) fsort.onchange = () => { ui.sort = fsort.value; ansichtMerken(); render(); };
  const fjahr = $("#fjahr"); if(fjahr) fjahr.onchange = () => { ui.jahr = fjahr.value; ansichtMerken(); render(); };
  const fmonat = $("#fmonat"); if(fmonat) fmonat.onchange = () => { ui.monat = fmonat.value; ansichtMerken(); render(); };
  const fa = $("#fa"); if(fa) fa.onchange = () => { ui.ag = fa.value; if(ui.kunde && ui.ag && agOf(ui.kunde) !== ui.ag) ui.kunde = ""; render(); };
  v.querySelectorAll("[data-kag]").forEach(b => b.onclick = () => { ui.kag = b.dataset.kag; render(); });
  v.querySelectorAll("[data-hotelmail]").forEach(b => b.onclick = e => { e.stopPropagation(); const t = termine.get(b.dataset.hotelmail); if(t) hotelMail(t); });
  v.querySelectorAll("[data-hotelneu]").forEach(b => b.onclick = e => { e.stopPropagation(); openHotel(null, b.dataset.hotelneu); });
  v.querySelectorAll("[data-hotel]").forEach(el => el.onclick = () => openHotel(el.dataset.hotel));
  if(view === "planung") bindPlanung();
  if(view === "jahresberichte") bindJahresberichte();
  if(view === "emails") bindEmailView();
  v.querySelectorAll("[data-goto]").forEach(b => b.onclick = () => setView(b.dataset.goto));
  if(view === "hotels"){ const nb = $("#hotelNeu"); if(nb) nb.onclick = () => openHotel(null, null); const ha = $("#hotelAusw"); if(ha) ha.onclick = openHotelAuswertung;
    const ns = $("#hotelStammNeu"); if(ns) ns.onclick = () => openHotelStamm(null); v.querySelectorAll("[data-hstamm]").forEach(el => { el.onclick = () => openHotelStamm(el.dataset.hstamm); el.onkeydown = e => { if(e.key === "Enter") openHotelStamm(el.dataset.hstamm); }; }); v.querySelectorAll("[data-hfilter]").forEach(b => b.onclick = () => { ui.hfilter = b.dataset.hfilter; render(); }); }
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

// nachSpeichern(row): nur bei neuen Terminen, wird nach dem Anlegen aufgerufen (z. B. E-Mail erledigen)
function openTermin(id, presetKunde, entwurf, nachSpeichern){
  const isNew = !id;
  if(isNew && !kunden.size){ toast("Bitte zuerst einen Kunden anlegen"); openKunde(null); return; }
  const t = isNew ? {kundeId: presetKunde || ui.kunde || "", datum: todayISO(), status:"geplant", teilnehmer:"",
      bericht:{st:"offen"}, bescheinigung:{st:"offen", anzahl:""}, rechnung:{st:"offen", betrag:""}, ...(entwurf || {})} : termine.get(id);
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
        <div class="field" style="grid-column:span 2"><label for="t_kunde">Kunde</label><select id="t_kunde" required ${dis}><option value="">Kunde wählen …</option>${isNew && canWrite() ? NEU_KUNDE_OPTS : ""}${kundeOptions(tAg, t.kundeId)}${isNew && canWrite() ? "</optgroup>" : ""}</select></div>
        <div class="field wide hint" id="t_hon"></div>
        ${field("t_datum","Datum (von)",t.datum,"date","required")}
        <div class="field"><label for="t_bis">bis <span class="opt">(mehrtägig, optional)</span></label><input id="t_bis" type="date" value="" ${canWrite()?"":"disabled"} aria-describedby="t_bis_h"><small class="f-hint" id="t_bis_h" hidden></small></div>
        ${field("t_uhrzeit","Uhrzeit",t.uhrzeit,"time")}
        ${field("t_ort","Ort",t.ort)}
        <div class="field" id="t_km_box"><label for="t_km">Gefahrene Kilometer</label><input id="t_km" type="text" value="${esc(fmtEdit(t.km))}" inputmode="decimal" placeholder="z. B. 420" ${dis}><span class="f-hint" id="t_km_h" hidden></span></div>
        <div class="field" style="grid-column:span 2" id="t_strecke_box"><label for="t_strecke">Strecke</label><input id="t_strecke" type="text" value="${esc(t.strecke||"")}" placeholder="z. B. Koblenz – Waldkraiburg und zurück" ${dis}></div>
        <div class="field wide"><label for="t_art">Schulungsart</label><input id="t_art" list="arten" value="${esc(t.schulungsart||"")}" placeholder="Auswählen oder frei eingeben" ${dis}><datalist id="arten">${SCHULUNGSARTEN.map(a=>`<option value="${esc(a)}">`).join("")}</datalist></div>
        <div class="field"><label for="t_status">Terminstatus</label><select id="t_status" ${dis}>${[["geplant","geplant"],["durchgefuehrt","durchgeführt"],["abgesagt","abgesagt"]].map(([v,l])=>`<option value="${v}" ${t.status===v?"selected":""}>${l}</option>`).join("")}</select></div>
        <div class="field" id="t_trainer_feld"><label for="t_trainer">Trainer</label><select id="t_trainer" ${dis}>
          <option value="">${TRAINER_STANDARD} (Standard)</option>
          ${TRAINER_VORSCHLAG.map(n => `<option value="${esc(n)}" ${t.trainer===n?"selected":""}>${esc(n)}</option>`).join("")}
          <option value="__anders" ${t.trainer && !TRAINER_VORSCHLAG.includes(t.trainer) ? "selected" : ""}>Anderer Trainer …</option></select></div>
        <div class="field" id="t_trainer_box" ${t.trainer && !TRAINER_VORSCHLAG.includes(t.trainer) ? "" : "hidden"}><label for="t_trainer_name">Name des Trainers</label><input id="t_trainer_name" type="text" value="${esc(t.trainer && t.trainer !== TRAINER_OFFEN && !TRAINER_VORSCHLAG.includes(t.trainer) ? t.trainer : "")}" placeholder="leer lassen, wenn noch nicht bekannt" ${dis}></div>
        <label class="chk" for="t_hotel"><input type="checkbox" id="t_hotel" ${t.hotelNoetig?"checked":""} ${dis}> Hotelübernachtung erforderlich</label>
      </div>
      <fieldset id="online_box" hidden><legend>Onlineschulung · Abrechnung</legend>
        <div class="grid">
          <div class="field"><label for="on_art">Abrechnung</label><select id="on_art" ${dis}><option value="">– bitte wählen –</option>${Object.entries(ONLINE_ART).map(([v,l]) => `<option value="${v}" ${t.online?.art===v?"selected":""}>${l}</option>`).join("")}</select></div>
          <div class="field" id="on_std_box"><label for="on_std">Dauer (Stunden)</label><input id="on_std" type="text" inputmode="decimal" placeholder="z. B. 3,5" value="${esc(fmtEdit(t.online?.stunden))}" ${dis}></div>
          <div class="field"><label for="on_satz" id="on_satz_l">Stundensatz (€)</label><input id="on_satz" type="text" inputmode="decimal" value="${esc(fmtEdit(t.online?.satz))}" ${dis}></div>
          <div class="field wide hint" id="on_summe"></div>
        </div>
      </fieldset>
      <fieldset><legend>Bericht ${seg("bericht", stOf(t,"bericht"))}</legend>
        <div class="grid">
          <div class="field"><label for="b_art">Berichtsart</label><select id="b_art" ${dis}><option value="">– wählen –</option>${BERICHTSARTEN.map(a=>`<option ${t.bericht?.art===a?"selected":""}>${a}</option>`).join("")}${t.bericht?.art && !BERICHTSARTEN.includes(t.bericht.art) ? `<option selected>${esc(t.bericht.art)}</option>` : ""}</select></div>
          ${field("b_nr","Berichtsnummer",t.bericht?.nr)}
          ${field("b_datum","Bericht erstellt / versandt am",t.bericht?.datum,"date")}
          ${field("b_entwurf","Bericht im Entwurf erstellt am",t.bericht?.entwurf,"date")}
          <div class="field wide b2-kopf"><span class="b2-titel">2. Bericht <span class="opt">(optional)</span></span></div>
          <div class="field"><label for="b2_art">Berichtsart (2. Bericht)</label><select id="b2_art" ${dis}><option value="">– keiner –</option>${BERICHTSARTEN.map(a=>`<option ${t.bericht2?.art===a?"selected":""}>${a}</option>`).join("")}${t.bericht2?.art && !BERICHTSARTEN.includes(t.bericht2.art) ? `<option selected>${esc(t.bericht2.art)}</option>` : ""}</select></div>
          ${field("b2_nr","Berichtsnummer (2. Bericht)",t.bericht2?.nr)}
          ${field("b2_datum","2. Bericht erstellt / versandt am",t.bericht2?.datum,"date")}
          ${field("b2_entwurf","2. Bericht im Entwurf erstellt am",t.bericht2?.entwurf,"date")}
          ${field("b_info","Notiz zum Bericht",t.bericht?.info,"text","",true)}
        </div>
        <div class="erinnerung">
          <div class="tn-actions" style="margin-top:0"><button class="btn small" type="button" id="er_open">📅 Erinnerung im Kalender</button><button class="btn small" type="button" id="er_mail" title="Erinnerung per E-Mail versenden">✉️ Erinnerung per E-Mail</button></div>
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
      <fieldset id="hotel_box" ${t.hotelNoetig || (id && hotelsFor(id).length) ? "" : "hidden"}><legend>Hotelbuchung</legend>
        <div class="grid">${(() => { const kd = kunden.get(t.kundeId); const vonKunde = !t.hotelId && !t.hotelWeg && !!(kd?.hotelId || kd?.hotelWeg);
          return hotelWahlHtml("t", t.hotelId || kd?.hotelId || "", t.hotelWeg || kd?.hotelWeg || "", dis, {label: "Hotel", hinweis: vonKunde ? "· aus Kundenstammdaten" : ""}); })()}</div>
        <div id="hotel_list" class="klist">${terminHotelListeHtml(id)}</div>
        <div class="tn-actions">
          ${canWrite() ? `<button class="btn small" type="button" id="h_neu">+ Hotelbuchung</button>` : ""}
          <button class="btn small" type="button" id="h_mail" title="Erinnerung per E-Mail versenden">✉️ Erinnerung Hotel per E-Mail</button>
        </div>
        <div class="hdok">
          <div class="hdok-h"><span class="b2-titel">Hotelreservierungen</span><span class="opt">PDF, E-Mail (.eml, .msg), Word (.docx), Kalender (.ics)</span>${canWrite() && id ? `<button class="btn small hdok-lesen" type="button" id="hdok_lesen" title="Buchungsnummer, Preis, Frühstück, Parken usw. aus den abgelegten Dateien in die Hotelbuchung übernehmen">↻ Angaben übernehmen</button>` : ""}</div>
          <div id="hdok_list" class="klist hdok-list">${id ? `<div class="tn-empty">Wird geladen …</div>` : `<div class="tn-empty">Dateien können abgelegt werden, sobald der Termin gespeichert ist.</div>`}</div>
          ${canWrite() && id ? `<div class="hdok-drop" id="hdok_drop"><input type="file" id="hdok_file" class="vh" multiple accept="${DOK_ACCEPT}"><label for="hdok_file" class="btn small">📎 Reservierung ablegen</label><span class="hdok-tipp">oder Datei hierher ziehen</span></div>` : ""}
        </div>
        <p class="er-hint">Eine abgelegte Reservierung legt die Hotelbuchung automatisch an (Status „gebucht“) und übernimmt Buchungsnummer, Zeitraum, Preis, Frühstück und Parken. Ist eine Übernachtung nötig und noch nichts gebucht, erscheint ab 6 Wochen vor dem Termin ein Hinweis unter „Offene ToDos“ und im Reiter „Hotels“.</p>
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
    const entfK = nnum(k?.entfernungKm);
    const entfH = $("#t_km_h"); if(entfH){ entfH.hidden = entfK === null; entfH.innerHTML = entfK === null ? "" : `Entfernung Koblenz – Kunde: ${esc(fmtEdit(entfK))} km einfach, ${esc(fmtEdit(entfK * 2))} km hin und zurück ${canWrite() ? `<button class="link" type="button" id="t_km_ueb">übernehmen</button>` : ""}`; }
    const fahrt = k && km !== null && satz !== null ? ` · <b>Fahrtkosten ${esc(fmtEdit(km))} km × ${esc(fmtKm(satz))} = ${esc(fmtEur(km * satz))}</b>` : "";
    $("#t_hon").innerHTML = k ? `${kChipK(k)} <span>${h ? esc(h) : "Keine Honorarsätze hinterlegt."}${fahrt}</span>` : "";
    $("#t_hon").hidden = !k;
    $("#univelop_box").hidden = !(k && k.auftraggeber === "strober" && k.stroberArt === "gb");
    // Trainerauswahl nur bei eigenen Kunden
    const stroberK = !!k && k.auftraggeber === "strober";
    $("#t_trainer_feld").hidden = stroberK;
    $("#t_trainer_box").hidden = stroberK || $("#t_trainer").value !== "__anders";
    const online = !!k && isOnline(k.id);
    $("#t_km_box").hidden = online; $("#t_strecke_box").hidden = online;
    $("#online_box").hidden = !online;
    if(online) onlineZeigen(false);
  };
  // Onlineschulung: Satz aus den Honorarsätzen des Kunden vorbelegen, Honorar berechnen
  let autoBetrag = onlineHonorar(t.online);
  const onlineZeigen = (artGewechselt) => {
    const k = kunden.get($("#t_kunde").value), art = $("#on_art").value;
    $("#on_std_box").hidden = art !== "stunden";
    $("#on_satz_l").textContent = art === "stunden" ? "Stundensatz (€)" : "Pauschale (€)";
    $("#on_satz").closest(".field").hidden = !art;
    const quelle = {stunden:"stundensatz", halbtag:"halbtag", tag:"tagessatz"}[art];
    if(art && quelle && (artGewechselt || !$("#on_satz").value.trim()) && k?.hon?.[quelle] !== "" && k?.hon?.[quelle] != null) $("#on_satz").value = fmtEdit(k.hon[quelle]);
    const betrag = onlineHonorar({art, stunden: $("#on_std").value, satz: $("#on_satz").value});
    // Honorar automatisch als Rechnungsbetrag übernehmen, solange der Betrag nicht von Hand geändert wurde
    if(betrag !== null && canWrite()){
      const rb = $("#r_betrag"), alt = nnum(rb.value);
      if(alt === null || (autoBetrag !== null && Math.abs(alt - autoBetrag) < 0.005)){ if(alt === null || Math.abs(alt - betrag) >= 0.005) rb.value = fmtEdit(betrag.toFixed(2)); autoBetrag = betrag; }
    }
    $("#on_summe").innerHTML = !art ? "Bitte wählen: nach Stunden, Halbtages- oder Tagesschulung." : betrag === null ? "" :
      `<b>Honorar: ${art === "stunden" ? `${esc($("#on_std").value.trim())} Std. × ${esc(fmtEur(nnum($("#on_satz").value)))} = ` : ""}${esc(fmtEur(betrag))}</b>${nnum($("#r_betrag").value) !== null && Math.abs(nnum($("#r_betrag").value) - betrag) < 0.005 ? " · als Rechnungsbetrag übernommen" : ""}`;
  };
  $("#on_art").onchange = () => onlineZeigen(true);
  $("#on_std").addEventListener("input", () => onlineZeigen(false));
  $("#on_satz").addEventListener("input", () => onlineZeigen(false));
  $("#t_trainer").onchange = () => { $("#t_trainer_box").hidden = $("#t_trainer").value !== "__anders"; if(!$("#t_trainer_box").hidden) $("#t_trainer_name").focus(); };
  $("#t_km").addEventListener("input", showHon);
  $("#t_km_h").addEventListener("click", e => { if(e.target.id !== "t_km_ueb") return; const v = nnum(kunden.get($("#t_kunde").value)?.entfernungKm); if(v === null) return; $("#t_km").value = fmtEdit(v * 2); showHon(); });
  // Zeitraum: für jeden weiteren Tag wird beim Speichern ein eigener Termin angelegt
  const bisZeigen = () => { const von = $("#t_datum").value, bis = $("#t_bis").value, h = $("#t_bis_h");
    const n = von && bis && bis > von ? Math.round((new Date(bis + "T12:00:00") - new Date(von + "T12:00:00")) / 864e5) + 1 : 0;
    h.hidden = !bis; h.textContent = !bis ? "" : !von ? "Bitte zuerst das Datum (von) eingeben." : bis <= von ? "„bis“ muss nach dem Datum (von) liegen." : n > 31 ? "Höchstens 31 Tage." : `${n} Tage – je Tag ein eigener Termin`;
    h.classList.toggle("warn", !!bis && !(n >= 2 && n <= 31)); };
  $("#t_bis").addEventListener("input", bisZeigen); $("#t_datum").addEventListener("input", bisZeigen);
  $("#t_ag").onchange = () => { tAg = $("#t_ag").value; const cur = $("#t_kunde").value; $("#t_kunde").innerHTML = `<option value="">Kunde wählen …</option>${isNew && canWrite() ? NEU_KUNDE_OPTS : ""}${kundeOptions(tAg, cur)}${isNew && canWrite() ? "</optgroup>" : ""}`; showHon(); };
  $("#t_kunde").onchange = () => {
    const wahl = $("#t_kunde").value;
    if(istNeu(wahl)){
      // Neuen Kunden anlegen, danach mit den bisherigen Eingaben zum Termin zurück
      const art = wahl.split(":")[1] || "";
      const entwurf = {datum: $("#t_datum").value, uhrzeit: $("#t_uhrzeit").value, schulungsart: $("#t_art").value.trim(), ort: $("#t_ort").value.trim()};
      const $notizEntwurf = $("#t_notiz").value.trim();
      closeModal();
      openKunde(null, {ag: art ? "strober" : "eigen", art, danach: kid => openTermin(null, kid, {...entwurf, notizen: $notizEntwurf}, nachSpeichern)});
      return;
    } const k = kunden.get($("#t_kunde").value); if(k && !$("#t_ag").value){ /* Auftraggeber bleibt "Alle" */ } showHon(); };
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
  // ---- E-Mail-Erinnerung zum Bericht ----
  $("#er_mail").onclick = () => {
    const k = kunden.get($("#t_kunde").value);
    const datum = $("#t_datum").value, entwurf = $("#b_entwurf").value;
    const art = [$("#b_art").value, $("#b_nr").value.trim() && "Nr. " + $("#b_nr").value.trim()].filter(Boolean).join(" ");
    const betreff = [`Erinnerung Bericht: ${k?.name || "Kunde"}`, datum ? `Termin ${fmtDate(datum)}` : "", entwurf ? `Bericht im Entwurf erstellt ${fmtDate(entwurf)}` : "Bericht noch nicht im Entwurf"].filter(Boolean).join(" – ");
    const text = [
      `Kunde: ${k?.name || "–"}`,
      `Termin: ${datum ? fmtDate(datum) : "–"}${$("#t_art").value.trim() ? " · " + $("#t_art").value.trim() : ""}`,
      art ? `Bericht: ${art}` : "",
      `Bericht im Entwurf erstellt: ${entwurf ? fmtDate(entwurf) : "nein"}`,
      $("#b_info").value.trim() ? `Notiz: ${$("#b_info").value.trim()}` : "", "",
      `Kundendatenbank: ${location.origin + location.pathname}`
    ].filter(x => x !== "").join("\n");
    mailOeffnen(betreff, text);
  };
  // ---- Hotel ----
  $("#t_hotel").addEventListener("change", () => { $("#hotel_box").hidden = !$("#t_hotel").checked && !(id && hotelsFor(id).length); });
  $("#h_mail").onclick = () => {
    const tt = {...(t||{}), kundeId: $("#t_kunde").value, datum: $("#t_datum").value, uhrzeit: $("#t_uhrzeit").value, schulungsart: $("#t_art").value.trim(), ort: $("#t_ort").value.trim()};
    if(!tt.kundeId || !tt.datum){ toast("Bitte zuerst Kunde und Datum eintragen"); return; }
    hotelMail(tt);
  };
  // Hotel und Buchungsweg: Vorgabe aus dem Kunden, solange im Termin nichts von Hand gewählt wurde
  let tHotelVonHand = !!(t.hotelId || t.hotelWeg);
  const tHotel = hotelWahlBinden("t", {onWahl: (h, vonHand) => { if(vonHand) tHotelVonHand = true; }});
  $("#t_hweg")?.addEventListener("change", () => { tHotelVonHand = true; });
  $("#t_kunde").addEventListener("change", () => { if(tHotelVonHand || !tHotel.vorgabe || !$("#t_kunde") || !$("#t_hsel")) return; const kd = kunden.get($("#t_kunde").value);
    tHotel.vorgabe(kd?.hotelId || "", kd?.hotelWeg || "", kd?.hotelId || kd?.hotelWeg ? "· aus Kundenstammdaten" : ""); });
  // Hotelreservierungen (Dateien)
  if(id) dokBinden(id);
  // Hotelbuchung anlegen/öffnen: Termin vorher speichern, danach zurück zum Termin
  const zumHotel = hid => { if(!canWrite()){ if(hid) openHotel(hid, id, () => openTermin(id)); return; } $("#t_save").onclick(null, false, row => openHotel(hid, row.id, () => openTermin(row.id))); };
  if($("#h_neu")) $("#h_neu").onclick = () => zumHotel(null);
  terminHotelBinden = () => document.querySelectorAll("#hotel_list [data-th]").forEach(el => el.onclick = () => zumHotel(el.dataset.th));
  terminHotelBinden();
  const segState = {bericht: stOf(t,"bericht"), bescheinigung: stOf(t,"bescheinigung"), rechnung: stOf(t,"rechnung"), univelop: stOf(t,"univelop")};
  const setSeg = (k,v) => { segState[k] = v; document.querySelectorAll(`[data-seg="${k}"] button`).forEach(b => b.setAttribute("aria-pressed", b.dataset.v === v)); };
  document.querySelectorAll("[data-seg]").forEach(s => s.querySelectorAll("button").forEach(b => b.onclick = () => setSeg(s.dataset.seg, b.dataset.v)));
  // Entwurf eingetragen und noch kein Versanddatum: Bericht ist offen
  ["b_entwurf","b2_entwurf"].forEach(f => $("#"+f).addEventListener("change", () => { const d = f === "b_entwurf" ? "b_datum" : "b2_datum"; if($("#"+f).value && !$("#"+d).value && segState.bericht !== "offen") setSeg("bericht", "offen"); }));
  // Bericht gilt als erledigt, wenn jeder eingetragene Bericht ein Versanddatum hat
  const b2Belegt = () => !!($("#b2_art").value || $("#b2_nr").value.trim() || $("#b2_datum").value || $("#b2_entwurf").value);
  ["b_datum","b2_datum"].forEach(f => $("#"+f).addEventListener("change", () => { if($("#"+f).value && segState.bericht === "offen" && $("#b_datum").value && (!b2Belegt() || $("#b2_datum").value)) setSeg("bericht","erledigt"); }));
  [["s_datum","bescheinigung"],["r_datum","rechnung"],["u_datum","univelop"]].forEach(([f,k]) => { const el = $("#"+f); el.addEventListener("change", () => { if(el.value && segState[k] === "offen") setSeg(k,"erledigt"); }); });

  const del = $("#t_del");
  if(del) del.onclick = async () => {
    if(!del.dataset.armed){ del.dataset.armed = "1"; del.textContent = "Wirklich löschen?"; return; }
    const {error} = await sb.from("termine").delete().eq("id", id);
    if(error){ toast(errText(error)); return; }
    dokeLoeschenAlle(id);
    termine.delete(id); saveSnapshot(); render(); closeModal(); toast("Termin gelöscht");
  };
  const sv = $("#t_save");
  if(sv) sv.onclick = async (ev, force=false, danach=null) => {
    const kid = $("#t_kunde").value, datum = $("#t_datum").value;
    if(!kid){ toast("Bitte einen Kunden wählen"); $("#t_kunde").focus(); return; }
    if(!datum){ toast("Bitte ein Datum eingeben"); $("#t_datum").focus(); return; }
    const bis = $("#t_bis").value;
    const tageAnz = bis ? Math.round((new Date(bis + "T12:00:00") - new Date(datum + "T12:00:00")) / 864e5) + 1 : 1;
    if(bis && (tageAnz < 2 || tageAnz > 31)){ toast(tageAnz < 2 ? "„bis“ muss nach dem Datum (von) liegen" : "Ein Zeitraum darf höchstens 31 Tage umfassen"); $("#t_bis").focus(); return; }
    const zeitraum = tageAnz > 1 ? `mehrtägig ${fmtDate(datum)}–${fmtDate(bis)}` : "";
    const betrag = $("#r_betrag").value.trim();
    if(betrag && nnum(betrag) === null){ toast("Bitte den Betrag als Zahl eingeben, z. B. 950,00"); $("#r_betrag").focus(); return; }
    const online = isOnline(kid);
    const kmWert = online ? "" : $("#t_km").value.trim();
    if(kmWert && nnum(kmWert) === null){ toast("Bitte die Kilometer als Zahl eingeben, z. B. 420"); $("#t_km").focus(); return; }
    const on = online ? {art: $("#on_art").value, stunden: $("#on_std").value.trim(), satz: $("#on_satz").value.trim()} : {art:"", stunden:"", satz:""};
    if(on.art === "stunden" && on.stunden && nnum(on.stunden) === null){ toast("Bitte die Dauer als Zahl eingeben, z. B. 3,5"); $("#on_std").focus(); return; }
    if(on.art && on.satz && nnum(on.satz) === null){ toast("Bitte den Satz als Zahl eingeben, z. B. 95,00"); $("#on_satz").focus(); return; }
    const tw = $("#t_trainer").value;
    const trainer = kunden.get(kid)?.auftraggeber === "strober" ? "" : tw === "__anders" ? ($("#t_trainer_name").value.trim() || TRAINER_OFFEN) : tw;
    const model = {
      kundeId: kid, datum, uhrzeit: $("#t_uhrzeit").value, ort: $("#t_ort").value.trim(),
      teilnehmer: $("#t_tn").value, schulungsart: $("#t_art").value.trim(), status: $("#t_status").value,
      notizen: [$("#t_notiz").value.trim(), zeitraum ? `${zeitraum}, Tag 1 von ${tageAnz}` : ""].filter(Boolean).join(" · "),
      bericht: {st: segState.bericht, datum: $("#b_datum").value, info: $("#b_info").value.trim(), art: $("#b_art").value, nr: $("#b_nr").value.trim(), entwurf: $("#b_entwurf").value},
      bericht2: {art: $("#b2_art").value, nr: $("#b2_nr").value.trim(), datum: $("#b2_datum").value, entwurf: $("#b2_entwurf").value},
      bescheinigung: {st: segState.bescheinigung, datum: $("#s_datum").value, anzahl: $("#s_anz").value, info: $("#s_info").value.trim()},
      rechnung: {st: segState.rechnung, datum: $("#r_datum").value, nummer: $("#r_nr").value.trim(), betrag, bezahltAm: $("#r_bez").value},
      km: kmWert, strecke: online ? "" : $("#t_strecke").value.trim(), trainer, online: on,
      schulungsinhalte: inhaltListe($("#s_inhalte").value),
      teilnehmerListe: (tnLesen(), tnListe),
      univelop: {st: segState.univelop, datum: $("#u_datum").value},
      hotelNoetig: $("#t_hotel").checked,
      hotelId: tHotel.wert?.().hotelId || "", hotelWeg: tHotel.wert?.().weg || ""
    };
    sv.disabled = true;
    const res = await saveRow("termine", id, terminToRow(model), openDialog?.stamp, force);
    sv.disabled = false;
    if(res.error && /hotel_id|hotel_buchungsweg/.test(res.error.message||"")){ toast(SQL19_TEXT); return; }
    if(res.error){ toast(/bericht2/.test(res.error.message||"") ? "Für den 2. Bericht fehlt noch die Datenbank-Erweiterung (SQL-Schritt 17)." : errText(res.error)); return; }
    if(res.conflict){ showConflict(() => sv.onclick(null, true, danach), () => { closeModal(); openTermin(id); }); return; }
    applyTermin(res.row);
    // Weitere Tage eines Zeitraums als eigene Termine anlegen (gleiche Angaben, Notiz „Tag x von n“)
    let weitere = 0;
    if(tageAnz > 1){
      const rows = [];
      for(let i = 1; i < tageAnz; i++){ const d = new Date(datum + "T12:00:00"); d.setDate(d.getDate() + i);
        const iso = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
        rows.push(terminToRow({...model, datum: iso, notizen: [$("#t_notiz").value.trim(), `${zeitraum}, Tag ${i + 1} von ${tageAnz}`].filter(Boolean).join(" · ")})); }
      const {data, error} = await sb.from("termine").insert(rows).select();
      if(error){ saveSnapshot(); render(); closeModal(); toast("Erster Tag gespeichert, weitere Tage fehlgeschlagen: " + errText(error)); return; }
      (data||[]).forEach(applyTermin); weitere = (data||[]).length;
    }
    saveSnapshot(); render(); closeModal();
    if(danach) danach(res.row); else { toast(weitere ? `${weitere + 1} Termine angelegt (${fmtDate(datum)}–${fmtDate(bis)})` : isNew ? "Termin angelegt" : "Termin gespeichert"); if(isNew && nachSpeichern) nachSpeichern(res.row); }
  };
}

function honorFields(ag, art, hon, jpAnz, mpAnz){
  return honFelder(ag, art).map(([key,label]) => {
    // Jahrespauschale (eigene Kunden): nur ein Haken – erscheint dann orange in der Kundenübersicht
    if(ag === "eigen" && key === "jahrespauschale"){ const alt = nnum(hon?.[key]), d = canWrite() ? "" : "disabled";
      const box = (id, titel, an, hint) => `<div class="field jp-feld"><label for="${id}">${titel}${hint}</label><label class="jp-box" for="${id}" title="Haken setzen: Beträge unten eintragen, Anzeige orange in der Kundenübersicht"><input type="checkbox" id="${id}" ${an ? "checked" : ""} ${d}> vereinbart</label></div>`;
      return box("h_jp_anz", "Jahrespauschale", jpAnz, alt !== null ? ` <span class="opt">(bisher ${esc(fmtEur(alt))})</span>` : "") + box("h_mp_anz", "Monatspauschale", mpAnz, ""); }
    return field("h_"+key, label, fmtEdit(hon?.[key]), "text", 'inputmode="decimal" placeholder="' + (key==="km" ? "0,65" : key==="bericht_prozent" ? "25" : "0,00") + '"');
  }).join("");
}

// opts (nur neue Kunden): {ag, art} vorbelegen, danach(kundeId) wird nach dem Speichern aufgerufen
function openKunde(id, opts){
  const isNew = !id;
  const k = isNew ? {auftraggeber: opts?.ag || ui.kag || "eigen", stroberArt: opts?.art || "", hon:{}, honInd:{}} : kunden.get(id);
  if(!k) return;
  openDialog = {type:"kunde", id, stamp: k.stamp};
  const ts = isNew ? [] : [...termine.values()].filter(t => t.kundeId === id);
  const dis = canWrite() ? "" : "disabled";
  let ag = k.auftraggeber === "strober" ? "strober" : "eigen";
  let art = STROBER_ART[k.stroberArt] ? k.stroberArt : "";
  const honDraft = {...(k.hon || {})};
  let jpAnz = jpHaken(k), mpAnz = pHaken(k, "mp");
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
      <div class="field wide" id="k_gb_box" ${ag==="eigen"?"":"hidden"}><label>Kundenart (mehrere möglich)</label>
        <div class="k-arten">
          <label class="chk" for="k_art_schulung"><input type="checkbox" id="k_art_schulung" data-eigenart="schulung" ${(k.kundenarten||[]).includes("schulung")?"checked":""} ${dis}> Schulungskunde</label>
          <label class="chk" for="k_gb"><input type="checkbox" id="k_gb" ${k.gbKunde?"checked":""} ${dis}> Gb-Kunde</label>
          <label class="chk" for="k_art_beratung"><input type="checkbox" id="k_art_beratung" data-eigenart="beratung" ${(k.kundenarten||[]).includes("beratung")?"checked":""} ${dis}> Beratungskunde</label>
          <label class="chk" for="k_art_ihk"><input type="checkbox" id="k_art_ihk" data-eigenart="ihk" ${(k.kundenarten||[]).includes("ihk")?"checked":""} ${dis}> IHK-Kunde</label>
        </div>
        <p class="k-hinweis">Gb-Kunde = Gefahrgutbeauftragter, erscheint im Reiter „Jahresberichte“.</p>
      </div>
      <div class="field" id="k_art_box" ${ag==="strober"?"":"hidden"}><label>Kundenart bei Strober und Partner</label>
        <span class="seg segf" id="k_art" role="group" aria-label="Kundenart">${Object.entries(STROBER_ART).map(([v,l]) => `<button type="button" data-v="${v}" aria-pressed="${art===v}" ${dis}>${l}</button>`).join("")}</span>
      </div>
      <div class="grid">
        ${field("k_name","Firma / Name",k.name,"text","required",true)}
        ${field("k_kdnr","Kundennummer",k.kundennr)}
        ${field("k_lfnr","Lieferantennummer",k.lieferantennr)}
        ${field("k_str","Straße",k.strasse)}
        ${field("k_ort","PLZ / Ort",k.ort)}
        ${field("k_entf","Entfernung Koblenz – Kunde (einfach, km)",fmtEdit(k.entfernungKm),"text",'inputmode="decimal" placeholder="z. B. 85"')}
        ${hotelWahlHtml("k", k.hotelId, k.hotelWeg, dis)}
        <div class="field wide b2-kopf"><span class="b2-titel">1. Ansprechpartner</span></div>
        ${field("k_ap","Ansprechpartner",k.ansprechpartner)}
        ${field("k_tel","Telefon",k.telefon,"tel")}
        ${field("k_mobil","Telefon mobil",k.mobil,"tel")}
        ${field("k_mail","E-Mail",k.email,"email")}
        <div class="field wide b2-kopf"><span class="b2-titel">2. Ansprechpartner <span class="opt">(optional)</span></span></div>
        ${field("k_ap2","Ansprechpartner",k.ansprechpartner2)}
        ${field("k_tel2","Telefon",k.telefon2,"tel")}
        ${field("k_mobil2","Telefon mobil",k.mobil2,"tel")}
        ${field("k_mail2","E-Mail",k.email2,"email")}
      </div>
      <fieldset><legend id="hon_legend">Honorarsätze · ${AUFTRAGGEBER[ag]}</legend>
        <div class="grid" id="hon_grid">${honorFields(ag, art, honDraft, jpAnz, mpAnz)}</div>
        <div class="hint" id="hon_gesamt"></div>
        <div class="grid hon-ind">
          ${field("hi_betrag","Individuelles Honorar (€)",fmtEdit(hi.betrag),"text",'inputmode="decimal" placeholder="0,00"')}
          <div class="field"><label for="hi_art">Abrechnung</label><select id="hi_art" ${dis}><option value="">–</option><option value="stunde" ${hi.art==="stunde"?"selected":""}>je Stunde</option><option value="pauschal" ${hi.art==="pauschal"?"selected":""}>Pauschale</option></select></div>
          ${field("hi_text","Beschreibung (Leistung, Vereinbarung)",hi.text,"text","",true)}
        </div>
        ${(() => { const pp = k.pausch || {}; const num = 'inputmode="decimal" placeholder="0,00"';
          return `<div class="hon-pausch" id="hp_box" ${ag !== "eigen" ? "hidden" : ""}>
          <div class="hp-h">Pauschalen gemäß Angebot${kunde21Da || isNew ? "" : ` <span class="opt">· ${esc(SQL21_TEXT)}</span>`}</div>
          <div class="opt hp-leer" id="hp_leer" ${jpAnz || mpAnz ? "hidden" : ""}>Für die Beträge oben „Jahrespauschale“ bzw. „Monatspauschale“ anhaken.</div>
          ${PAUSCH_FELDER.map(([key, label,, grp]) => `<div class="grid hp-zeile" data-grp="${grp}" ${(grp === "jp" ? jpAnz : mpAnz) ? "" : "hidden"}>${field("hp_"+key, label, fmtEdit(pp[key]?.betrag), "text", num)}${field("hp_"+key+"_nr", "Angebots-Nr.", pp[key]?.angebot || "", "text", 'placeholder="z. B. A-2027-014"')}</div>`).join("")}
          <div class="hp-pap">
            ${(() => { const an = PAPIERE.some(([key]) => pp.papiere?.[key]?.aktiv) || !!pp.papiere?.angebot; return `<label class="chk hp-pap-t" for="hpp_an"><input type="checkbox" id="hpp_an" ${an ? "checked" : ""} ${dis}> Pauschale für Beförderungspapiere vereinbart</label>
            <div id="hpp_felder" ${an ? "" : "hidden"}>
            <div class="opt hp-pap-hin">Dokumentarten wählen (Betrag je Dokument):</div>`; })()}
            <div class="hp-pap-l">${PAPIERE.map(([key, label, std]) => { const x = pp.papiere?.[key] || {};
              return `<div class="hp-pap-z"><label class="chk" for="hpp_${key}"><input type="checkbox" id="hpp_${key}" data-std="${std}" ${x.aktiv ? "checked" : ""} ${dis}> ${label}</label>
                <span class="hp-eur"><input id="hpp_${key}_b" aria-label="${label}: Betrag je Dokument" ${num} value="${esc(fmtEdit(x.aktiv ? (x.betrag ?? std) : std))}" ${x.aktiv && !dis ? "" : "disabled"}> € je Dokument</span></div>`; }).join("")}</div>
            <div class="grid hp-zeile">${field("hpp_nr", "Angebots-Nr.", pp.papiere?.angebot || "", "text", 'placeholder="z. B. A-2027-014"')}</div>
            </div>
          </div></div>`; })()}
      </fieldset>
      <div class="field wide"><label for="k_notiz">Notizen</label><textarea id="k_notiz" ${dis}>${esc(k.notizen||"")}</textarea></div>
      ${isNew ? "" : `<div><div class="sec-h" style="margin-top:4px"><h3>Termine (${ts.length})</h3><span class="kt-tools">${ts.length > 1 ? `<label class="kt-sort"><select id="k_tsort" aria-label="Sortierung der Termine"><option value="desc" ${ktSort()==="desc"?"selected":""}>Absteigend (neueste zuerst)</option><option value="asc" ${ktSort()==="asc"?"selected":""}>Aufsteigend (älteste zuerst)</option></select></label>` : ""}${canWrite()?`<button class="btn small" type="button" id="k_newt">+ Termin für diesen Kunden</button>`:""}</span></div>
        ${ts.length ? `<div class="klist" id="k_tlist">${ktListe(ts)}</div>`
          : `<div class="empty">Für diesen Kunden sind noch keine Termine eingetragen.</div>`}</div>`}
      ${isNew || !emailsDa ? "" : (() => { const ms = [...emails.values()].filter(e => e.kundeId === id && e.status === "offen").sort((a,b) => b.datum.localeCompare(a.datum));
        return `<div><div class="sec-h" style="margin-top:4px"><h3>Offene E-Mails (${ms.length})</h3></div>
        ${ms.length ? `<div class="klist">${ms.map(e => `<div class="trow" data-km="${esc(e.id)}">
          <div class="when">${fmtDate(String(e.datum).slice(0,10))}<small>${esc(e.vonName || e.von)}</small></div>
          <div class="what"><b>${esc(e.betreff || "(ohne Betreff)")}</b><br><span>${esc(e.auszug.replace(/\s+/g, " ").slice(0, 90))}</span></div>
          <div class="todos">${e.kategorie === "terminanfrage" ? `<span class="chip ${AMPEL[mailAmpel(e)]?.[0] || "c-sp"}">📅 Terminanfrage</span>` : `<span class="chip c-offen">offen</span>`}</div></div>`).join("")}</div>`
          : `<div class="empty">Keine offenen E-Mails von diesem Kunden.</div>`}</div>`; })()}
    </div>
    <div class="modal-f">
      ${!isNew && canWrite() ? `<button class="btn danger" type="button" id="k_del">Kunde löschen</button>` : ""}
      <div class="r"><button class="btn" type="button" data-close>${canWrite()?"Abbrechen":"Schließen"}</button>${canWrite()?`<button class="btn primary" type="button" id="k_save">Speichern</button>`:""}</div>
    </div>`);

  // Auftraggeber wechseln: eingegebene Sätze merken, Felder passend zum Auftraggeber zeigen
  const readHon = () => { honFelder(ag, art).forEach(([key]) => { const el = $("#h_"+key); if(el) honDraft[key] = el.value; }); if($("#h_jp_anz")) jpAnz = $("#h_jp_anz").checked; if($("#h_mp_anz")) mpAnz = $("#h_mp_anz").checked; };
  const showGesamt = () => {
    const box = $("#hon_gesamt"); const tEl = $("#h_tagessatz"), pEl = $("#h_bericht_prozent");
    const g = pEl ? gesamtTagessatz({tagessatz: tEl?.value, bericht_prozent: pEl.value}) : null;
    box.innerHTML = g ? `Tagessatz ${esc(fmtEur(g.tag))} + Bericht ${esc(fmtPct(g.prozent))} (${esc(fmtEur(g.bericht))}) = <b>Gesamttagessatz ${esc(fmtEur(g.gesamt))}</b>` : "";
    box.hidden = !g;
  };
  const redrawHon = () => {
    $("#hon_grid").innerHTML = honorFields(ag, art, honDraft, jpAnz, mpAnz); pauschGruppen();
    $("#hon_grid").querySelectorAll("input").forEach(el => el.addEventListener("input", showGesamt)); showGesamt();
    $("#hon_legend").textContent = "Honorarsätze · " + (ag === "strober" ? "Strober und Partner" + (STROBER_ART[art] ? " · " + STROBER_ART[art] : "") : AUFTRAGGEBER[ag]);
    $("#k_art_box").hidden = ag !== "strober";
    $("#k_gb_box").hidden = ag !== "eigen";
    if($("#hp_box")) $("#hp_box").hidden = ag !== "eigen";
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

  const kHotel = hotelWahlBinden("k");
  // Pauschalen gemäß Angebot: Eingabezeilen nur mit Haken „Jahres-/Monatspauschale vereinbart“
  function pauschGruppen(){
    const an = {jp: !!$("#h_jp_anz")?.checked, mp: !!$("#h_mp_anz")?.checked};
    document.querySelectorAll("#hp_box .hp-zeile[data-grp]").forEach(z => { z.hidden = !an[z.dataset.grp]; });
    if($("#hp_leer")) $("#hp_leer").hidden = an.jp || an.mp;
  }
  $("#hon_grid").addEventListener("change", e => { if(e.target.id === "h_jp_anz" || e.target.id === "h_mp_anz") pauschGruppen(); });
  // Beförderungspapiere: Felder nur mit Haken „vereinbart“
  $("#hpp_an")?.addEventListener("change", () => { $("#hpp_felder").hidden = !$("#hpp_an").checked; });
  // Beförderungspapiere: Auswahl schaltet den Betrag frei und setzt den Standardpreis
  PAPIERE.forEach(([key]) => { const c = $("#hpp_"+key), b = $("#hpp_"+key+"_b"); if(!c || !b) return;
    c.addEventListener("change", () => { b.disabled = !c.checked || !canWrite(); if(c.checked && !b.value.trim()) b.value = fmtEdit(+c.dataset.std); if(c.checked) b.focus(); }); });
  const ktBinden = () => document.querySelectorAll("[data-kt]").forEach(el => el.onclick = () => openTermin(el.dataset.kt));
  ktBinden();
  $("#k_tsort")?.addEventListener("change", e => { ktSort(e.target.value); $("#k_tlist").innerHTML = ktListe(ts); ktBinden(); });
  document.querySelectorAll("[data-km]").forEach(el => el.onclick = () => openEmail(el.dataset.km, () => openKunde(id)));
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
    const entf = $("#k_entf").value.trim();
    if(entf && (nnum(entf) === null || nnum(entf) < 0)){ toast("Bitte die Entfernung in km als Zahl eingeben, z. B. 85"); $("#k_entf").focus(); return; }
    const hiBetrag = $("#hi_betrag").value.trim();
    if(hiBetrag && nnum(hiBetrag) === null){ toast("Bitte beim individuellen Honorar eine Zahl eingeben"); $("#hi_betrag").focus(); return; }
    // Pauschalen gemäß Angebot
    const pausch = {};
    if(ag === "eigen"){
      const grpAn = {jp: !!$("#h_jp_anz")?.checked, mp: !!$("#h_mp_anz")?.checked};
      for(const [key, label,, grp] of PAUSCH_FELDER){ if(!grpAn[grp]) continue; const v = $("#hp_"+key).value.trim(), nr = $("#hp_"+key+"_nr").value.trim();
        if(v && nnum(v) === null){ toast(`Bitte bei „${label}“ eine Zahl eingeben, z. B. 1.200,00`); $("#hp_"+key).focus(); return; }
        if(v || nr) pausch[key] = {betrag: v ? nnum(v) : null, angebot: nr}; }
      const pap = {}, papAn = $("#hpp_an").checked;
      for(const [key, label] of PAPIERE){ if(!papAn || !$("#hpp_"+key).checked) continue; const v = $("#hpp_"+key+"_b").value.trim();
        if(!v || nnum(v) === null){ toast(`Bitte bei „${label}“ den Betrag je Dokument eingeben, z. B. 80,00`); $("#hpp_"+key+"_b").focus(); return; }
        pap[key] = {aktiv: true, betrag: nnum(v)}; }
      const papNr = $("#hpp_nr").value.trim(); if(papAn && papNr) pap.angebot = papNr;
      if(papAn && !PAPIERE.some(([key]) => pap[key])){ toast("Bitte bei den Beförderungspapieren mindestens ADR, IATA-DGR oder IMDG-Code wählen – oder den Haken „vereinbart“ entfernen"); $("#hpp_adr").focus(); return; }
      if(Object.keys(pap).length) pausch.papiere = pap;
      if($("#h_jp_anz")) pausch.jp_anzeigen = grpAn.jp;
      if($("#h_mp_anz")) pausch.mp_anzeigen = grpAn.mp;
    }
    const model = {name, ansprechpartner: $("#k_ap").value.trim(), telefon: $("#k_tel").value.trim(), mobil: $("#k_mobil").value.trim(), email: $("#k_mail").value.trim(),
      ansprechpartner2: $("#k_ap2").value.trim(), telefon2: $("#k_tel2").value.trim(), mobil2: $("#k_mobil2").value.trim(), lieferantennr: $("#k_lfnr").value.trim(), entfernungKm: $("#k_entf").value.trim(), email2: $("#k_mail2").value.trim(),
      hotelId: kHotel.wert?.().hotelId || "", hotelWeg: kHotel.wert?.().weg || "",
      kundennr: $("#k_kdnr").value.trim(), strasse: $("#k_str").value.trim(), ort: $("#k_ort").value.trim(), notizen: $("#k_notiz").value.trim(),
      auftraggeber: ag, stroberArt: art, gbKunde: ag === "eigen" && $("#k_gb").checked,
      kundenarten: ag === "eigen" ? [...document.querySelectorAll("#k_gb_box [data-eigenart]:checked")].map(c => c.dataset.eigenart) : [], hon, honInd: {betrag: hiBetrag, art: $("#hi_art").value, text: $("#hi_text").value.trim()}, pausch};
    sv.disabled = true;
    const res = await saveRow("kunden", id, kundeToRow(model), openDialog?.stamp, force);
    sv.disabled = false;
    if(res.error && /hotel_id|hotel_buchungsweg/.test(res.error.message||"")){ toast(SQL19_TEXT); return; }
    if(res.error && /pauschalen/.test(res.error.message||"")){ toast(SQL21_TEXT); return; }
    if(res.error){ toast(/mobil2|lieferantennr|entfernung_km/.test(res.error.message||"") ? "Für Lieferantennummer, Entfernung und Mobilnummer des 2. Ansprechpartners fehlt noch die Datenbank-Erweiterung (SQL-Schritt 18)." : errText(res.error)); return; }
    if(res.conflict){ showConflict(() => sv.onclick(null, true), () => { closeModal(); openKunde(id); }); return; }
    applyKunde(res.row); saveSnapshot(); render(); closeModal();
    toast(isNew ? "Kunde angelegt" : "Kunde gespeichert");
    if(isNew && opts?.danach) opts.danach(res.row.id);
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
  if(nativ) return nativ.dateiTeilen(name, csv, name);
  const file = new File([csv], name, {type:"text/csv"});
  if(navigator.canShare && navigator.canShare({files:[file]}) && /iPhone|iPad|Macintosh/.test(navigator.userAgent) && "ontouchend" in document){
    try { await navigator.share({files:[file], title:name}); return; } catch(e){ if(e.name === "AbortError") return; }
  }
  const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
// Kalendereintrag (.ics) mit Erinnerungsalarm – öffnet sich im Apple-Kalender
async function kalenderEintrag({titel, datum, zeit, notiz, uid}){
  // In der App: direkt in den Apple-Kalender eintragen
  if(nativ) return nativ.erinnerungEintragen({titel, datum, zeit, notiz});
  const esc_ = v => String(v||"").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  const [h, m] = (zeit || "09:00").split(":").map(Number);
  const start = datum.replace(/-/g, "") + "T" + String(h).padStart(2,"0") + String(m||0).padStart(2,"0") + "00";
  const endD = new Date(datum + "T00:00:00"); endD.setHours(h, (m||0) + 30);
  const pad = n => String(n).padStart(2, "0");
  const ende = `${endD.getFullYear()}${pad(endD.getMonth()+1)}${pad(endD.getDate())}T${pad(endD.getHours())}${pad(endD.getMinutes())}00`;
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  // Zeilen über 75 Zeichen nach RFC 5545 falten
  const falten = z => { const out = []; let rest = z; while(rest.length > 74){ out.push(rest.slice(0, 74)); rest = " " + rest.slice(74); } out.push(rest); return out.join("\r\n"); };
  // ohne METHOD: gewöhnlicher Import, der Eintrag bleibt im Kalender bearbeitbar
  const ics = ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Kundendatenbank Schulungen//DE","CALSCALE:GREGORIAN",
    "BEGIN:VEVENT", `UID:${uid}@kundendatenbank`, `DTSTAMP:${stamp}`, `CREATED:${stamp}`, `LAST-MODIFIED:${stamp}`, "SEQUENCE:0", `DTSTART:${start}`, `DTEND:${ende}`,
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
  const cols = ["Datum","Uhrzeit","Kunde","Auftraggeber","Kunden-Nr.","Ort","Schulungsart","Trainer","Teilnehmer","Terminstatus","Bericht","Bericht Datum","Bericht Entwurf","Berichtsart","Berichts-Nr.","2. Berichtsart","2. Berichts-Nr.","2. Bericht Datum","2. Bericht Entwurf","Bescheinigungen","Bescheinigungen Datum","Anzahl","Rechnung","Rechnungsdatum","Rechnungs-Nr.","Betrag","Bezahlt am","Kilometer","Strecke","Kilometersatz","Fahrtkosten","Online-Abrechnung","Stunden","Stundensatz / Pauschale","Online-Honorar","UNIVELOP","UNIVELOP Datum","Schulungsinhalte","Teilnehmernamen","Hotel","Offene ToDos","Notizen"];
  const q = csvQ;
  const rows = [...termine.values()].sort((a,b)=>(a.datum||"").localeCompare(b.datum||"")).map(t => [
    fmtDate(t.datum), t.uhrzeit, kName(t.kundeId), agLabel(kunden.get(t.kundeId)), kunden.get(t.kundeId)?.kundennr, t.ort, t.schulungsart, trainerText(t), t.teilnehmer, t.status,
    stOf(t,"bericht"), t.bericht?.datum?fmtDate(t.bericht.datum):"", t.bericht?.entwurf?fmtDate(t.bericht.entwurf):"", t.bericht?.art, t.bericht?.nr, t.bericht2?.art, t.bericht2?.nr, t.bericht2?.datum?fmtDate(t.bericht2.datum):"", t.bericht2?.entwurf?fmtDate(t.bericht2.entwurf):"", stOf(t,"bescheinigung"), t.bescheinigung?.datum?fmtDate(t.bescheinigung.datum):"", t.bescheinigung?.anzahl,
    stOf(t,"rechnung"), t.rechnung?.datum?fmtDate(t.rechnung.datum):"", t.rechnung?.nummer, t.rechnung?.betrag!==""?String(t.rechnung.betrag).replace(".",","):"", t.rechnung?.bezahltAm?fmtDate(t.rechnung.bezahltAm):"",
    fmtEdit(t.km), t.strecke, fmtEdit(kunden.get(t.kundeId)?.hon?.km),
    (nnum(t.km) !== null && nnum(kunden.get(t.kundeId)?.hon?.km) !== null) ? fmtEdit((nnum(t.km) * nnum(kunden.get(t.kundeId).hon.km)).toFixed(2)) : "",
    ONLINE_ART[t.online?.art] || "", t.online?.art === "stunden" ? fmtEdit(t.online.stunden) : "", fmtEdit(t.online?.satz), onlineHonorar(t.online) !== null ? fmtEdit(onlineHonorar(t.online).toFixed(2)) : "",
    isGb(t.kundeId) ? stOf(t,"univelop") : "", t.univelop?.datum ? fmtDate(t.univelop.datum) : "",
    inhaltListe(t.schulungsinhalte), (t.teilnehmerListe||[]).map(tnText).join("; "),
    t.hotelNoetig ? (hotelsFor(t.id).some(h => h.status === "gebucht") ? "gebucht" : "offen") : "",
    todosFor(t).map(k=>ITEMS[k]).join(", "), t.notizen
  ].map(q).join(";"));
  await csvSpeichern(`Schulungstermine_${todayISO()}.csv`, [cols.map(q).join(";"), ...rows]);
};

/* ---------- Jahresberichte der Gb-Kunden ---------- */
const JB_KEY = "kdb_jahresberichte_v1";
const JB_ABRECHNUNG = {pauschale:"in der Pauschale enthalten", buerotag:"Bürotag (Honorar)"};
// Strober-Kunden mit mehreren Standorten: Der Bürotag wird nur bei einem Standort abgerechnet,
// die anderen Standorte verweisen darauf (erkannt an Name oder Ort des Kunden).
const JB_BUEROTAG_GRUPPEN = [
  {gruppe: /yunex/i, haupt: /essen/i},
  {gruppe: /thermo\s*-?\s*fisher/i, haupt: /erlangen/i},
];
const jbKundenText = k => `${k.name || ""} ${k.ort || ""}`;
// Name mit Ort, falls der Ort nicht schon im Namen steht (unterscheidet die Standorte)
const jbStandortName = k => k.name + (k.ort && !k.name.toLowerCase().includes(k.ort.toLowerCase()) ? ", " + k.ort : "");
const jbGruppe = k => k?.auftraggeber === "strober" ? JB_BUEROTAG_GRUPPEN.find(g => g.gruppe.test(jbKundenText(k))) || null : null;
// Liefert den Standort, über den der Bürotag dieses Kunden abgerechnet wird (sonst null)
function jbBuerotagUeber(k){
  const g = jbGruppe(k); if(!g || g.haupt.test(jbKundenText(k))) return null;
  return jbKunden().find(x => x.id !== k.id && jbGruppe(x) === g && g.haupt.test(jbKundenText(x))) || null;
}
// Standorte, die auf diesen (Haupt-)Kunden verweisen
const jbVerweiseAuf = k => jbKunden().filter(x => x.id !== k.id && jbBuerotagUeber(x)?.id === k.id);
const jbUi = (() => { const jetzt = new Date(); const std = {jahr: jetzt.getMonth() >= 6 ? jetzt.getFullYear() : jetzt.getFullYear() - 1, filter:"alle", ag:""};
  try { return {...std, ...JSON.parse(localStorage.getItem(JB_KEY) || "{}")}; } catch(e){ return std; } })();
const jbUiMerken = () => { try { localStorage.setItem(JB_KEY, JSON.stringify(jbUi)); } catch(e){} };
const jbJahr = () => +jbUi.jahr;
function rowToJb(r){ return {id:r.id, kundeId:r.kunde_id, jahr:+r.jahr, zuarbeit:r.zuarbeit_datum||"", erstellt:r.erstellt_datum||"", versandt:r.versandt_datum||"",
  abrechnung:r.abrechnung||"", honorar:r.honorar ?? "", univelop:r.univelop_datum||"", notizen:r.notizen||"", stamp:r.geaendert_am}; }
// Gb-Kunden: Strober und Partner · Gb-Kunde sowie eigene Kunden mit Kennzeichen „Gb-Kunde“
const istJbKunde = k => !!k && ((k.auftraggeber === "strober" && k.stroberArt === "gb") || (k.auftraggeber !== "strober" && k.gbKunde));
const jbKunden = () => [...kunden.values()].filter(istJbKunde).sort((a,b) => a.name.localeCompare(b.name, "de"));
const jbFor = (kid, jahr) => [...jahresberichte.values()].find(j => j.kundeId === kid && j.jahr === jahr) || null;
// Arbeitsschritte je Kunde (UNIVELOP nur bei Strober-Gb-Kunden)
const jbSchritte = k => [["zuarbeit","Zuarbeit Daten erfolgt"],["erstellt","Bericht erstellt"],["versandt","Bericht verschickt"], ...(k.auftraggeber === "strober" ? [["univelop","In UNIVELOP erledigt"]] : [])];
const jbErledigt = (k, jahr) => { const j = jbFor(k.id, jahr); return !!j && jbSchritte(k).every(([f]) => j[f]); };

function renderJahresberichte(){
  const jahr = jbJahr(), jetzt = new Date().getFullYear();
  const jahre = []; for(let y = jetzt + 1; y >= Math.min(jetzt - 4, jahr); y--) jahre.push(y);
  const alle = jbKunden().filter(k => !jbUi.ag || (jbUi.ag === "strober") === (k.auftraggeber === "strober"));
  const liste = alle.filter(k => jbUi.filter === "alle" || (jbUi.filter === "erledigt") === jbErledigt(k, jahr));
  const nOffen = alle.filter(k => !jbErledigt(k, jahr)).length;
  const dis = canWrite() ? "" : "disabled";
  const kopf = `<div class="filters">
    <select id="jb_jahr" aria-label="Berichtsjahr">${jahre.map(y => `<option value="${y}" ${y===jahr?"selected":""}>Jahresbericht ${y}</option>`).join("")}</select>
    <span class="seg segf" role="group" aria-label="Status">${[["alle","Alle",alle.length],["offen","Offen",nOffen],["erledigt","Erledigt",alle.length-nOffen]].map(([v,l,n]) => `<button type="button" data-jbfilter="${v}" aria-pressed="${jbUi.filter===v}">${l} <span class="num">${n}</span></button>`).join("")}</span>
    <span class="seg segf" role="group" aria-label="Auftraggeber">${[["","Alle"],["strober","Strober und Partner"],["eigen","Eigene Kunden"]].map(([v,l]) => `<button type="button" data-jbag="${v}" aria-pressed="${jbUi.ag===v}">${l}</button>`).join("")}</span>
    <button class="btn" type="button" id="jb_csv" style="margin-left:auto">CSV-Export</button>
  </div>`;
  if(!jahresberichteDa()) return kopf + `<div class="empty"><strong>Datenbank noch nicht erweitert</strong>Bitte den SQL-Text „Erweiterung 12“ im Supabase SQL Editor ausführen.</div>`;
  if(!alle.length) return kopf + `<div class="empty"><strong>Noch keine Gb-Kunden</strong>Strober-Kunden mit Kundenart „Gb-Kunde“ erscheinen hier automatisch. Eigene Kunden im Kundenfenster als „Gb-Kunde“ kennzeichnen.</div>`;
  if(!liste.length) return kopf + `<div class="empty"><strong>Keine Einträge</strong>Für diese Auswahl gibt es keine Gb-Kunden.</div>`;
  return kopf + `<div class="cards jb-cards">${liste.map(k => {
    const j = jbFor(k.id, jahr) || {}, schritte = jbSchritte(k), fertig = schritte.filter(([f]) => j[f]).length;
    const satz = k.hon?.buerotag;
    const id = f => `jb_${k.id}_${f}`;
    const ueber = jbBuerotagUeber(k), verweise = ueber ? [] : jbVerweiseAuf(k);
    const honorarFeld = ueber
      ? `<div class="field wide"><span class="lbl">Honorar Bericht</span><p class="jb-verweis">↪ Bürotag wird über <button class="link" type="button" data-jbziel="${esc(ueber.id)}">${esc(jbStandortName(ueber))}</button> abgerechnet.</p></div>`
      : `<div class="field wide"><label for="${id("abrechnung")}">Honorar Bericht</label><select id="${id("abrechnung")}" data-jbk="${esc(k.id)}" data-jbf="abrechnung" ${dis}><option value="">– wählen –</option>${Object.entries(JB_ABRECHNUNG).map(([v,l]) => `<option value="${v}" ${j.abrechnung===v?"selected":""}>${l}</option>`).join("")}</select>${verweise.length ? `<p class="jb-verweis">Gilt auch für: ${verweise.map(x => `<button class="link" type="button" data-jbziel="${esc(x.id)}">${esc(jbStandortName(x))}</button>`).join(", ")}</p>` : ""}</div>
        <div class="field" ${j.abrechnung === "buerotag" ? "" : "hidden"}><label for="${id("honorar")}">Honorar Bürotag (€)</label><input type="text" inputmode="decimal" id="${id("honorar")}" data-jbk="${esc(k.id)}" data-jbf="honorar" value="${esc(fmtEdit(j.honorar))}" placeholder="${satz !== "" && satz != null ? esc(fmtEdit(satz)) : "z. B. 700,00"}" ${dis}></div>`;
    const datum = ([f, l]) => `<div class="field"><label for="${id(f)}">${l} am</label><input type="date" id="${id(f)}" data-jbk="${esc(k.id)}" data-jbf="${f}" value="${esc(j[f]||"")}" ${dis}></div>`;
    return `<div class="kcard jb ${fertig === schritte.length ? "jb-fertig" : ""}" id="jbk_${esc(k.id)}">
      <div class="kc-h"><h3><button class="link" type="button" data-kunde="${esc(k.id)}">${esc(k.name)}</button></h3>${kChipK(k)}</div>
      <div class="jb-stand"><span class="chip ${fertig === schritte.length ? "c-ok" : fertig ? "c-warn" : "c-eigen"}">${fertig === schritte.length ? "✓ erledigt" : `${fertig} von ${schritte.length} erledigt`}</span></div>
      <div class="grid jb-grid">
        ${schritte.filter(([f]) => f !== "univelop").map(datum).join("")}
        ${honorarFeld}
        ${schritte.filter(([f]) => f === "univelop").map(datum).join("")}
      </div>
    </div>`;
  }).join("")}</div>`;
}
let jahresberichteGeladen = null;
const jahresberichteDa = () => jahresberichteGeladen !== false;
// Neu zeichnen, ohne eine gerade bearbeitete Eingabe zu stören
function jbNeuZeichnen(){
  const fokus = document.activeElement;
  if(view === "jahresberichte" && fokus && fokus.dataset?.jbk && fokus.tagName === "INPUT" && fokus.type !== "date"){ $("#cntJb").textContent = jbKunden().filter(k => !jbErledigt(k, jbJahr())).length; return; }
  const fid = fokus?.id;
  render();
  if(fid && fid.startsWith("jb_")){ const el = document.getElementById(fid); if(el) el.focus(); }
}
async function jbSpeichern(kid, feld, wert){
  const jahr = jbJahr(), j = jbFor(kid, jahr);
  const spalte = {zuarbeit:"zuarbeit_datum", erstellt:"erstellt_datum", versandt:"versandt_datum", univelop:"univelop_datum", abrechnung:"abrechnung", honorar:"honorar"}[feld];
  const payload = {[spalte]: feld === "honorar" ? nnum(wert) : feld === "abrechnung" ? wert : (wert || null)};
  // Bürotag gewählt: Honorar aus dem Bürotagessatz des Kunden vorbelegen
  if(feld === "abrechnung" && wert === "buerotag" && (j?.honorar === "" || j?.honorar == null)){ const satz = nnum(kunden.get(kid)?.hon?.buerotag); if(satz !== null) payload.honorar = satz; }
  if(feld === "abrechnung" && wert !== "buerotag") payload.honorar = null;
  const res = j ? await sb.from("jahresberichte").update(payload).eq("id", j.id).select()
                : await sb.from("jahresberichte").insert({kunde_id: kid, jahr, ...payload}).select();
  if(res.error){ toast(/jahresberichte/.test(res.error.message||"") ? "Die Datenbank ist noch nicht erweitert (SQL-Schritt 12 fehlt)." : errText(res.error)); render(); return; }
  const row = res.data?.[0]; if(row) jahresberichte.set(row.id, rowToJb(row));
  saveSnapshot(); jbNeuZeichnen();
}
function bindJahresberichte(){
  const v = $("#view");
  const js = $("#jb_jahr"); if(js) js.onchange = () => { jbUi.jahr = +js.value; jbUiMerken(); render(); };
  v.querySelectorAll("[data-jbfilter]").forEach(b => b.onclick = () => { jbUi.filter = b.dataset.jbfilter; jbUiMerken(); render(); });
  v.querySelectorAll("[data-jbag]").forEach(b => b.onclick = () => { jbUi.ag = b.dataset.jbag; jbUiMerken(); render(); });
  // Verweis auf den abrechnenden Standort: zur Karte springen (Filter bei Bedarf auf „Alle“)
  v.querySelectorAll("[data-jbziel]").forEach(b => b.onclick = () => {
    const zid = b.dataset.jbziel;
    if(!document.getElementById("jbk_" + zid)){ jbUi.filter = "alle"; jbUi.ag = ""; jbUiMerken(); render(); }
    const karte = document.getElementById("jbk_" + zid); if(!karte) return;
    karte.scrollIntoView({behavior: "smooth", block: "center"});
    karte.classList.remove("jb-blink"); void karte.offsetWidth; karte.classList.add("jb-blink");
  });
  v.querySelectorAll("[data-jbf]").forEach(el => el.onchange = () => {
    if(!canWrite()) return;
    const f = el.dataset.jbf;
    if(f === "honorar" && el.value.trim() && nnum(el.value) === null){ toast("Bitte das Honorar als Zahl eingeben, z. B. 700,00"); el.focus(); return; }
    jbSpeichern(el.dataset.jbk, f, el.value.trim());
  });
  const csv = $("#jb_csv"); if(csv) csv.onclick = () => {
    const jahr = jbJahr();
    const cols = ["Jahr","Kunde","Auftraggeber","Kunden-Nr.","Zuarbeit Daten erfolgt","Bericht erstellt","Bericht verschickt","Honorar Bericht","Honorar Bürotag","In UNIVELOP erledigt","Status"];
    const rows = jbKunden().map(k => { const j = jbFor(k.id, jahr) || {};
      return [jahr, k.name, agLabel(k) + (k.gbKunde && k.auftraggeber !== "strober" ? " · Gb-Kunde" : ""), k.kundennr, j.zuarbeit ? fmtDate(j.zuarbeit) : "", j.erstellt ? fmtDate(j.erstellt) : "", j.versandt ? fmtDate(j.versandt) : "",
        jbBuerotagUeber(k) ? "Bürotag über " + jbStandortName(jbBuerotagUeber(k)) : JB_ABRECHNUNG[j.abrechnung] || "", !jbBuerotagUeber(k) && j.abrechnung === "buerotag" ? fmtEdit(j.honorar) : "", k.auftraggeber === "strober" ? (j.univelop ? fmtDate(j.univelop) : "") : "–", jbErledigt(k, jahr) ? "erledigt" : "offen"].map(csvQ).join(";"); });
    csvSpeichern(`Jahresberichte_${jahr}.csv`, [cols.map(csvQ).join(";"), ...rows]);
  };
}

/* ---------- Hotelreservierungen als Dateien (Speicher „hotel-dokumente“, SQL-Erweiterung 19) ----------
 * Ablage je Termin im Ordner <Termin-ID>/, Dateiname „<Zeitstempel>-<Name>“.
 */
const DOK_BUCKET = "hotel-dokumente", DOK_MAX = 20 * 1024 * 1024;
const DOK_TYPEN = {pdf:["📄","application/pdf"], eml:["✉️","message/rfc822"], msg:["✉️","application/vnd.ms-outlook"],
  docx:["📝","application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ics:["📅","text/calendar"], ical:["📅","text/calendar"], ifb:["📅","text/calendar"], vcs:["📅","text/calendar"]};
const DOK_ACCEPT = Object.keys(DOK_TYPEN).map(e => "." + e).join(",") + ",application/pdf,message/rfc822,text/calendar";
const dokEndung = n => (String(n).match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();
const dokAnzeige = n => String(n).replace(/^\d{10,}-/, "");
const dokPfad = (tid, name) => `${tid}/${name}`;
function dokSicherName(name){
  const end = dokEndung(name), basis = end ? name.slice(0, -(end.length + 1)) : name;
  return `${Date.now()}-${dateiName(basis).slice(0, 80) || "Reservierung"}.${end}`;
}
async function dokeLaden(tid){
  const {data, error} = await sb.storage.from(DOK_BUCKET).list(tid, {limit: 100, sortBy: {column: "name", order: "asc"}});
  if(error) throw error;
  return (data || []).filter(o => o.name && !o.name.startsWith(".") && o.id !== null);
}
async function dokeLoeschenAlle(tid){
  try { const l = await dokeLaden(tid); if(l.length) await sb.storage.from(DOK_BUCKET).remove(l.map(o => dokPfad(tid, o.name))); } catch(e){}
}
// Datei auf dem Gerät öffnen / teilen (iPad: Teilen-Menü mit Vorschau, Mail, Kalender, Dateien)
async function dokAusgeben(name, blob){
  const typ = DOK_TYPEN[dokEndung(name)]?.[1] || blob.type || "application/octet-stream";
  if(nativ) return nativ.dateiTeilen(name, new Uint8Array(await blob.arrayBuffer()), name);
  const file = new File([blob], name, {type: typ});
  if(navigator.canShare && navigator.canShare({files:[file]}) && /iPhone|iPad|Macintosh/.test(navigator.userAgent) && "ontouchend" in document){
    try { await navigator.share({files:[file], title:name}); return; } catch(e){ if(e.name === "AbortError") return; }
  }
  const url = URL.createObjectURL(file);
  if(typ === "application/pdf"){ const w = window.open(url, "_blank"); if(w){ setTimeout(() => URL.revokeObjectURL(url), 60000); return; } }
  const a = document.createElement("a"); a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
}

/* ---------- Vorschau abgelegter Dateien in der App (kein Download) ----------
 * PDF: eingebettete PDF-Ansicht · E-Mail (.eml, .msg): Kopf, Text und Anhänge · Word (.docx): als Seite
 * Kalender (.ics): Termine mit Knopf „In Kalender übernehmen“. Bibliotheken werden erst bei Bedarf geladen.
 */
const VENDOR_BASIS = ISTNATIV ? "https://jnznarf.github.io/kundendatenbank-schulungen/" : "";
const bibliothek = {};
const bibLaden = (name, datei, global) => bibliothek[name] ||= skriptLaden(VENDOR_BASIS + "vendor/" + datei + "?v=" + encodeURIComponent(APP_VERSION))
  .then(() => { if(!window[global]) throw new Error(datei + " nicht geladen"); return window[global]; })
  .catch(e => { delete bibliothek[name]; throw e; });
let dokUrls = [];
const dokUrl = blob => { const u = URL.createObjectURL(blob); dokUrls.push(u); return u; };
function dokZu(){
  const f = $("#dokFenster"); if(!f) return;
  f.remove(); dokUrls.forEach(u => URL.revokeObjectURL(u)); dokUrls = [];
  document.removeEventListener("keydown", dokEsc, true);
}
function dokEsc(e){ if(e.key === "Escape"){ e.stopPropagation(); e.preventDefault(); const z = $("#dokFenster .dok-zurueck:not([hidden])"); if(z) z.click(); else dokZu(); } }
function dokFensterOeffnen(){
  let f = $("#dokFenster");
  if(!f){
    f = document.createElement("div"); f.id = "dokFenster"; f.className = "dok-fenster";
    f.innerHTML = `<div class="dok-karte" role="dialog" aria-modal="true" aria-labelledby="dokTitel">
      <div class="dok-kopf"><button class="btn small dok-zurueck" type="button" hidden>‹ Zurück</button><h2 id="dokTitel"></h2><span class="dok-aktionen"></span><button class="x" type="button" aria-label="Schließen">×</button></div>
      <div class="dok-inhalt"></div></div>`;
    f.addEventListener("mousedown", e => { if(e.target === f) dokZu(); });
    f.querySelector(".x").onclick = dokZu;
    document.body.append(f);
    document.addEventListener("keydown", dokEsc, true);
  }
  return f;
}
// Datei aus der Ablage laden und anzeigen
async function dokOeffnen(tid, objName){
  const name = dokAnzeige(objName);
  const f = dokFensterOeffnen();
  f.querySelector("#dokTitel").textContent = name;
  f.querySelector(".dok-aktionen").innerHTML = ""; f.querySelector(".dok-zurueck").hidden = true;
  f.querySelector(".dok-inhalt").innerHTML = `<div class="dok-laden">Wird geöffnet …</div>`;
  const {data, error} = await sb.storage.from(DOK_BUCKET).download(dokPfad(tid, objName));
  if(!$("#dokFenster")) return;
  if(error){ f.querySelector(".dok-inhalt").innerHTML = `<div class="dok-fehler">Die Datei konnte nicht geladen werden: ${esc(error.message || String(error))}</div>`; return; }
  await dokZeigen(name, data);
}
// Inhalt anzeigen; stapel = bisherige Ansichten (für Anhänge in E-Mails)
async function dokZeigen(name, blob, {stapel = []} = {}){
  const f = dokFensterOeffnen(), box = f.querySelector(".dok-inhalt"), akt = f.querySelector(".dok-aktionen"), zur = f.querySelector(".dok-zurueck");
  f.querySelector("#dokTitel").textContent = name; akt.innerHTML = ""; box.scrollTop = 0;
  zur.hidden = !stapel.length;
  zur.onclick = () => { const vorher = stapel[stapel.length - 1]; if(vorher) dokZeigen(vorher.name, vorher.blob, {stapel: stapel.slice(0, -1)}); };
  const weiter = {stapel: [...stapel, {name, blob}]};
  const end = dokEndung(name);
  try {
    if(end === "pdf") await pdfZeigen(box, akt, blob); else if(end === "eml" || end === "msg"){
      const m = end === "eml" ? await emlLesen(blob) : await msgLesen(blob);
      await mailZeigen(box, akt, m, weiter);
    } else if(end === "docx"){
      const mammoth = await bibLaden("mammoth", "mammoth.browser.min.js", "mammoth");
      const r = await mammoth.convertToHtml({arrayBuffer: await blob.arrayBuffer()});
      box.innerHTML = `<iframe class="dok-seite" sandbox="allow-popups allow-popups-to-escape-sandbox" title="${esc(name)}"></iframe>`;
      box.querySelector("iframe").srcdoc = seiteHtml(r.value || "<p>(leeres Dokument)</p>");
    } else if(["ics","ical","ifb","vcs"].includes(end)){
      const text = await blob.text();
      icsZeigen(box, akt, name, text);
    } else if(/^image\//.test(blob.type) || ["png","jpg","jpeg","gif","webp","heic"].includes(end)){
      box.innerHTML = `<div class="dok-bild"><img alt="${esc(name)}" src="${esc(dokUrl(blob))}"></div>`;
    } else if(/^text\//.test(blob.type) || ["txt","csv"].includes(end)){
      box.innerHTML = `<pre class="dok-text">${esc(await blob.text())}</pre>`;
    } else if(["html","htm"].includes(end) || blob.type === "text/html"){
      box.innerHTML = `<iframe class="dok-seite" sandbox="allow-popups allow-popups-to-escape-sandbox" title="${esc(name)}"></iframe>`;
      box.querySelector("iframe").srcdoc = seiteHtml(await blob.text(), true);
    } else {
      box.innerHTML = `<div class="dok-fehler">Für diesen Dateityp (${esc(end ? "." + end : "unbekannt")}) gibt es keine Vorschau in der App.${(nativ || navigator.canShare) ? " Über „In anderer App öffnen“ lässt er sich mit einer passenden App ansehen." : ""}</div>`;
      if(nativ || (navigator.canShare && "ontouchend" in document)){ akt.innerHTML = `<button class="btn small" type="button" id="dokTeilen">In anderer App öffnen</button>`; $("#dokTeilen").onclick = () => dokAusgeben(name, blob); }
    }
  } catch(e){
    box.innerHTML = `<div class="dok-fehler">Die Datei lässt sich nicht anzeigen: ${esc(e?.message || String(e))}</div>`;
  }
  // iPad/iPhone und App: zusätzlich an eine andere App übergeben (Teilen-Menü, kein Download)
  if(!akt.querySelector("#dokTeilen") && (nativ || (navigator.canShare && "ontouchend" in document && /iPhone|iPad|Macintosh/.test(navigator.userAgent)))){
    const b = document.createElement("button"); b.className = "btn small"; b.type = "button"; b.id = "dokTeilen"; b.textContent = "Teilen …"; b.title = "In einer anderen App öffnen (z. B. Mail, Kalender, Dateien)";
    b.onclick = () => dokAusgeben(name, blob); akt.append(b);
  }
}
// ---- PDF: Seiten mit pdf.js selbst zeichnen (funktioniert gleich auf Mac, iPad und in der App) ----
let pdfjsLib = null;
async function pdfjsLaden(){
  if(pdfjsLib) return pdfjsLib;
  const basis = new URL((VENDOR_BASIS || "./") + "vendor/pdfjs/", location.href).href, v = "?v=" + encodeURIComponent(APP_VERSION);
  const lib = await import(basis + "pdf.min.mjs" + v);
  lib.GlobalWorkerOptions.workerSrc = basis + "pdf.worker.min.mjs" + v;
  return pdfjsLib = lib;
}
async function pdfZeigen(box, akt, blob){
  const lib = await pdfjsLaden();
  const doc = await lib.getDocument({data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false}).promise;
  let zoom = 1;
  box.innerHTML = `<div class="dok-pdfseiten"></div>`;
  const seiten = box.firstElementChild;
  akt.innerHTML = `<span class="dok-seiten-info">${doc.numPages} ${doc.numPages === 1 ? "Seite" : "Seiten"}</span><button class="btn small" type="button" data-z="-" aria-label="Verkleinern">−</button><button class="btn small" type="button" data-z="+" aria-label="Vergrößern">+</button>`;
  let lauf = 0;
  const zeichnen = async () => {
    const meinLauf = ++lauf;
    seiten.innerHTML = "";
    const breite = Math.max(200, (box.clientWidth || 600) - 24) * zoom, dpr = Math.min(window.devicePixelRatio || 1, 2);
    for(let i = 1; i <= doc.numPages; i++){
      if(meinLauf !== lauf || !box.isConnected) return;
      const seite = await doc.getPage(i);
      const v1 = seite.getViewport({scale: 1}), vp = seite.getViewport({scale: breite / v1.width * dpr});
      const c = document.createElement("canvas"); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      c.style.width = Math.floor(vp.width / dpr) + "px"; c.setAttribute("aria-label", "Seite " + i);
      seiten.append(c);
      await seite.render({canvasContext: c.getContext("2d"), viewport: vp}).promise;
    }
  };
  akt.querySelectorAll("[data-z]").forEach(b => b.onclick = () => { zoom = Math.min(3, Math.max(0.5, zoom * (b.dataset.z === "+" ? 1.25 : 0.8))); zeichnen(); });
  await zeichnen();
}
// HTML-Seite für die Vorschau (ohne Skripte, Links öffnen ein neues Fenster)
function seiteHtml(body, komplett = false){
  const stil = `<base target="_blank"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#1b2230;background:#fff;margin:16px;word-wrap:break-word}img{max-width:100%;height:auto}table{border-collapse:collapse;max-width:100%}td,th{border:1px solid #d5dae2;padding:4px 6px;vertical-align:top}td>p:first-child,th>p:first-child{margin-top:0}td>p:last-child,th>p:last-child{margin-bottom:0}pre{white-space:pre-wrap}</style>`;
  return komplett ? (/<head[^>]*>/i.test(body) ? body.replace(/<head[^>]*>/i, m => m + stil) : stil + body) : `<!DOCTYPE html><html><head><meta charset="utf-8">${stil}</head><body>${body}</body></html>`;
}
// ---- E-Mails lesen ----
async function emlLesen(blob){
  const PostalMime = await bibLaden("postalmime", "postal-mime.min.js", "KDBPostalMime");
  const m = await PostalMime.parse(await blob.arrayBuffer());
  const adr = a => (a ? [].concat(a) : []).flatMap(x => x.group ? x.group : [x]).filter(Boolean).map(x => ({name: x.name || "", email: x.address || ""}));
  return {von: adr(m.from)[0] || null, an: adr(m.to), cc: adr(m.cc), betreff: m.subject || "", datum: m.date || "", html: m.html || "", text: m.text || "",
    anhaenge: (m.attachments || []).map(a => ({name: a.filename || (a.mimeType === "message/rfc822" ? "Nachricht.eml" : "Anhang"), typ: a.mimeType || "", cid: (a.contentId || "").replace(/^<|>$/g, ""), inline: a.disposition === "inline", daten: a.content}))};
}
async function msgLesen(blob){
  const MsgReader = await bibLaden("msgreader", "msgreader.min.js", "KDBMsgReader");
  const r = new MsgReader(new Uint8Array(await blob.arrayBuffer()));
  const d = r.getFileData();
  if(d.error) throw new Error(d.error);
  const html = d.bodyHtml || (d.html ? new TextDecoder().decode(d.html) : "");
  const empf = (d.recipients || []).map(x => ({name: x.name || "", email: x.smtpAddress || x.email || "", art: x.recipType || "to"}));
  return {von: {name: d.senderName || "", email: d.senderSmtpAddress || d.senderEmail || ""}, an: empf.filter(x => x.art !== "cc" && x.art !== "bcc"), cc: empf.filter(x => x.art === "cc"),
    betreff: d.subject || "", datum: d.messageDeliveryTime || d.clientSubmitTime || d.creationTime || "", html, text: d.body || "",
    anhaenge: (d.attachments || []).map(a => { let inhalt = null; try { inhalt = r.getAttachment(a); } catch(e){}
      return {name: a.fileName || a.fileNameShort || a.name || "Anhang", typ: a.attachMimeTag || "", cid: (a.pidContentId || "").replace(/^<|>$/g, ""), inline: !!a.attachmentHidden, daten: inhalt?.content || null}; })};
}
const alsDataUrl = blob => new Promise((ok, f) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => f(r.error); r.readAsDataURL(blob); });
async function mailZeigen(box, akt, m, weiter){
  const person = p => p ? esc(p.name && p.email ? `${p.name} <${p.email}>` : p.name || p.email) : "–";
  let datum = "";
  if(m.datum){ const d = new Date(m.datum); datum = isNaN(d) ? String(m.datum) : d.toLocaleString("de-DE", {dateStyle: "medium", timeStyle: "short"}); }
  // Eingebettete Bilder (cid:) im HTML anzeigen
  let html = m.html;
  const cids = new Set();
  // (als data:-Adresse, weil die abgeschottete Vorschau keine blob:-Adressen laden darf)
  if(html) for(const a of m.anhaenge) if(a.cid && a.daten){ const re = new RegExp("cid:" + a.cid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"); if(re.test(html)){ const url = await alsDataUrl(new Blob([a.daten], {type: a.typ || "application/octet-stream"})); html = html.replace(re, () => url); cids.add(a); } }
  const sichtbar = m.anhaenge.filter(a => !cids.has(a));
  box.innerHTML = `<div class="dok-mail">
    <dl class="dok-mkopf"><dt>Von</dt><dd>${person(m.von)}</dd><dt>An</dt><dd>${m.an.length ? m.an.map(person).join(", ") : "–"}</dd>${m.cc.length ? `<dt>Kopie</dt><dd>${m.cc.map(person).join(", ")}</dd>` : ""}<dt>Datum</dt><dd>${esc(datum || "–")}</dd><dt>Betreff</dt><dd><b>${esc(m.betreff || "(ohne Betreff)")}</b></dd></dl>
    ${sichtbar.length ? `<div class="dok-anh"><span class="dok-anh-t">Anhänge</span>${sichtbar.map((a, i) => `<button class="btn small" type="button" data-anh="${i}" ${a.daten ? "" : "disabled"}>${DOK_TYPEN[dokEndung(a.name)]?.[0] || "📎"} ${esc(a.name)}</button>`).join("")}</div>` : ""}
    ${html ? `<iframe class="dok-seite dok-mtext" sandbox="allow-popups allow-popups-to-escape-sandbox" title="Inhalt der E-Mail"></iframe>` : `<pre class="dok-text">${esc(m.text || "(kein Text)")}</pre>`}
  </div>`;
  if(html) box.querySelector("iframe").srcdoc = seiteHtml(html, true);
  box.querySelectorAll("[data-anh]").forEach(b => b.onclick = () => { const a = sichtbar[+b.dataset.anh]; dokZeigen(a.name, new Blob([a.daten], {type: a.typ || ""}), {stapel: weiter.stapel}); });
  if(m.von?.email) akt.innerHTML = `<a class="btn small" href="mailto:${esc(m.von.email)}?subject=${encodeURIComponent((/^(re|aw):/i.test(m.betreff) ? "" : "AW: ") + m.betreff)}">Antworten in Mail</a>`;
}
// ---- Kalenderdateien (.ics) ----
function icsLesen(text){
  const zeilen = text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const termine = []; let t = null;
  const wert = v => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
  const zeit = (v, p) => {
    const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/); if(!m) return null;
    if(!m[4] || /VALUE=DATE(?!-)/i.test(p)) return {ganz: true, d: new Date(+m[1], +m[2] - 1, +m[3])};
    return {ganz: false, d: m[7] ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6]||0))) : new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6]||0))};
  };
  for(const z of zeilen){
    if(/^BEGIN:VEVENT/i.test(z)){ t = {}; continue; }
    if(/^END:VEVENT/i.test(z)){ if(t) termine.push(t); t = null; continue; }
    if(!t) continue;
    const i = z.indexOf(":"); if(i < 0) continue;
    const kopf = z.slice(0, i), v = z.slice(i + 1), [key, ...par] = kopf.split(";"), p = par.join(";");
    const k = key.toUpperCase();
    if(k === "SUMMARY") t.titel = wert(v); else if(k === "LOCATION") t.ort = wert(v); else if(k === "DESCRIPTION") t.text = wert(v);
    else if(k === "DTSTART") t.start = zeit(v, p); else if(k === "DTEND") t.ende = zeit(v, p);
    else if(k === "ORGANIZER") t.von = (p.match(/CN="?([^";:]+)/i)?.[1] || "") || v.replace(/^mailto:/i, "");
  }
  return termine;
}
function icsZeigen(box, akt, name, text){
  const ts = icsLesen(text);
  const fmt = z => !z ? "" : z.ganz ? z.d.toLocaleDateString("de-DE", {weekday: "short", day: "2-digit", month: "2-digit", year: "numeric"}) : z.d.toLocaleString("de-DE", {weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit"});
  box.innerHTML = ts.length ? `<div class="dok-ics">${ts.map(t => `<div class="dok-termin">
      <div class="dok-t-titel">📅 ${esc(t.titel || "Termin")}</div>
      <dl class="dok-mkopf"><dt>Beginn</dt><dd>${esc(fmt(t.start) || "–")}</dd>${t.ende ? `<dt>Ende</dt><dd>${esc(fmt(t.ende))}</dd>` : ""}${t.ort ? `<dt>Ort</dt><dd>${esc(t.ort)}</dd>` : ""}${t.von ? `<dt>Von</dt><dd>${esc(t.von)}</dd>` : ""}</dl>
      ${t.text ? `<pre class="dok-text">${esc(t.text)}</pre>` : ""}</div>`).join("")}</div>`
    : `<div class="dok-fehler">In der Kalenderdatei wurde kein Termin gefunden.</div>`;
  if(ts.length){
    akt.innerHTML = `<button class="btn small" type="button" id="dokKal">In Kalender übernehmen</button>`;
    $("#dokKal").onclick = async () => {
      if(nativ) return nativ.dateiTeilen(name, text, name);
      const file = new File([text], name, {type: "text/calendar"});
      if(navigator.canShare && navigator.canShare({files:[file]}) && "ontouchend" in document){ try { await navigator.share({files:[file], title: name}); return; } catch(e){ if(e.name === "AbortError") return; } }
      // Mac/PC: Kalenderdatei an den Kalender übergeben (der Browser fragt ggf. nach)
      const a = document.createElement("a"); a.href = dokUrl(file); a.download = name; document.body.appendChild(a); a.click(); a.remove();
      toast("Die Kalenderdatei wird an den Kalender übergeben – bitte dort bestätigen");
    };
  }
}

function dokBinden(tid){
  const liste = $("#hdok_list"); if(!liste) return;
  const zeichnen = async () => {
    let l;
    try { l = await dokeLaden(tid); }
    catch(e){ if(!$("#hdok_list")) return; liste.innerHTML = `<div class="tn-empty">${esc(istSql19Fehler(e) ? SQL19_TEXT : "Reservierungen konnten nicht geladen werden: " + (e?.message || e))}</div>`; return; }
    if(!$("#hdok_list")) return;
    liste.innerHTML = l.length ? l.map(o => { const n = dokAnzeige(o.name), typ = DOK_TYPEN[dokEndung(n)]; const kb = o.metadata?.size ? Math.max(1, Math.round(o.metadata.size / 1024)) : null;
      return `<div class="trow hdok-row" data-dok="${esc(o.name)}" tabindex="0" role="button" title="Öffnen">
        <div class="when hdok-ic" aria-hidden="true">${typ ? typ[0] : "📎"}</div>
        <div class="what"><b>${esc(n)}</b><br><span>${esc([o.created_at ? fmtDate(o.created_at.slice(0,10)) : "", kb ? (kb >= 1024 ? fmtEdit((kb / 1024).toFixed(1)) + " MB" : kb + " KB") : ""].filter(Boolean).join(" · "))}</span></div>
        <div class="todos">${canWrite() ? `<button class="tn-del" type="button" data-dokdel="${esc(o.name)}" title="Datei löschen" aria-label="Datei löschen">×</button>` : ""}</div></div>`; }).join("")
      : `<div class="tn-empty">Noch keine Reservierung abgelegt.</div>`;
    liste.querySelectorAll("[data-dok]").forEach(el => {
      const oeffnen = () => dokOeffnen(tid, el.dataset.dok);
      el.onclick = e => { if(e.target.closest("[data-dokdel]")) return; oeffnen(); };
      el.onkeydown = e => { if(e.key === "Enter"){ e.preventDefault(); oeffnen(); } };
    });
    liste.querySelectorAll("[data-dokdel]").forEach(b => b.onclick = async e => {
      e.stopPropagation();
      if(!b.dataset.armed){ b.dataset.armed = "1"; b.textContent = "Löschen?"; b.classList.add("armed"); setTimeout(() => { if(b.isConnected){ delete b.dataset.armed; b.textContent = "×"; b.classList.remove("armed"); } }, 4000); return; }
      const {error} = await sb.storage.from(DOK_BUCKET).remove([dokPfad(tid, b.dataset.dokdel)]);
      if(error){ toast("Löschen fehlgeschlagen: " + (error.message || error)); return; }
      toast("Datei gelöscht"); zeichnen();
    });
  };
  const hochladen = async files => {
    const ok = [], abgelehnt = [];
    for(const f of files){
      if(!DOK_TYPEN[dokEndung(f.name)]){ abgelehnt.push(`${f.name} (Dateityp nicht erlaubt)`); continue; }
      if(f.size > DOK_MAX){ abgelehnt.push(`${f.name} (größer als 20 MB)`); continue; }
      ok.push(f);
    }
    if(abgelehnt.length) toast("Nicht abgelegt: " + abgelehnt.join(", ") + ". Erlaubt sind PDF, E-Mail (.eml, .msg), Word (.docx) und Kalender (.ics).");
    if(!ok.length) return;
    const drop = $("#hdok_drop"); drop?.classList.add("laedt");
    let n = 0;
    for(const f of ok){
      const {error} = await sb.storage.from(DOK_BUCKET).upload(dokPfad(tid, dokSicherName(f.name)), f, {contentType: DOK_TYPEN[dokEndung(f.name)][1], upsert: false});
      if(error){ toast(istSql19Fehler(error) ? SQL19_TEXT : "Hochladen fehlgeschlagen: " + (error.message || error)); break; }
      n++;
    }
    drop?.classList.remove("laedt");
    if(n) toast(n === 1 ? "Reservierung abgelegt – Angaben werden ausgelesen …" : `${n} Dateien abgelegt – Angaben werden ausgelesen …`);
    zeichnen();
    // Hotelbuchung anlegen bzw. ergänzen (nur mit Dateien, die sich lesen lassen)
    if(n) await reservierungUebernehmen(tid, ok.slice(0, n).map(f => ({name: f.name, blob: f})));
  };
  // Bereits abgelegte Reservierungen erneut auswerten
  const neuLesen = $("#hdok_lesen");
  if(neuLesen) neuLesen.onclick = async () => {
    neuLesen.disabled = true; neuLesen.textContent = "Wird ausgelesen …";
    try {
      const l = await dokeLaden(tid); const dateien = [];
      for(const o of l){ const {data} = await sb.storage.from(DOK_BUCKET).download(dokPfad(tid, o.name)); if(data) dateien.push({name: dokAnzeige(o.name), blob: data}); }
      if(!dateien.length) toast("Noch keine Reservierung abgelegt"); else await reservierungUebernehmen(tid, dateien);
    } finally { if(neuLesen.isConnected){ neuLesen.disabled = false; neuLesen.textContent = "↻ Angaben übernehmen"; } }
  };
  const inp = $("#hdok_file");
  if(inp) inp.onchange = () => { const f = [...inp.files]; inp.value = ""; hochladen(f); };
  const drop = $("#hdok_drop");
  if(drop){
    drop.addEventListener("dragover", e => { e.preventDefault(); drop.classList.add("ueber"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("ueber"));
    drop.addEventListener("drop", e => { e.preventDefault(); drop.classList.remove("ueber"); hochladen([...(e.dataTransfer?.files || [])]); });
  }
  zeichnen();
}

/* ---------- Hotelbuchungen ---------- */
function hotelChip(st){
  const cls = {offen:"c-offen", angefragt:"c-geplant", gebucht:"c-erledigt", storniert:"c-abgesagt"}[st] || "c-geplant";
  return `<span class="chip ${cls}">${esc(HOTEL_STATUS[st] || st || "offen")}</span>`;
}
const terminLabel = t => [fmtDate(t.datum), kName(t.kundeId), t.schulungsart].filter(Boolean).join(" · ");

function openHotel(hid, terminId, zurueck, kundeFilter){
  const isNew = !hid;
  const h = isNew ? {terminId: terminId || "", status:"offen"} : hotels.get(hid);
  if(!h) return;
  const t0 = termine.get(h.terminId);
  // Hotel und Buchungsweg: aus der Buchung, sonst aus dem Termin, sonst aus dem Kunden
  const k0 = kunden.get(t0?.kundeId || kundeFilter);
  const hbHid = h.hotelId || (isNew ? (t0?.hotelId || k0?.hotelId || "") : ""), hbWeg = h.buchungsweg || (isNew ? (t0?.hotelWeg || k0?.hotelWeg || "") : "");
  const hbStamm = hotelliste.get(hbHid);
  if(isNew && hbStamm && !h.hotel){ h.hotel = hbStamm.name; h.adresse = [hbStamm.adresse, hbStamm.ort].filter(Boolean).join(", "); h.telefon = hbStamm.telefon; }
  if(isNew && t0 && !h.anreise){ const d = new Date(t0.datum + "T12:00:00"); d.setDate(d.getDate() - 1); h.anreise = d.toISOString().slice(0,10); h.abreise = t0.datum; }
  // Auswahl: künftige, nicht abgesagte Termine (optional nur eines Kunden) plus der aktuell zugeordnete
  const auswahl = [...termine.values()].filter(t => (t.id === h.terminId) || (t.status !== "abgesagt" && t.datum >= todayISO() && (!kundeFilter || t.kundeId === kundeFilter)))
    .sort((a,b) => (a.datum||"").localeCompare(b.datum||""));
  const dis = canWrite() ? "" : "disabled";
  openDialog = {type:"hotel", id: hid, stamp: h.stamp};
  showModal(`
    <div class="modal-h"><h2>${isNew ? "Neue Hotelbuchung" : "Hotelbuchung"}</h2><button class="x" type="button" data-close aria-label="Schließen">×</button></div>
    <div class="modal-b">
      <div class="note" id="remoteNote" hidden>Diese Buchung wurde gerade auf einem anderen Gerät geändert.</div>
      <div id="conflictBox" hidden></div>
      <div class="grid">
        <div class="field wide"><label for="hb_termin">Termin</label><select id="hb_termin" ${dis}><option value="">Termin wählen …</option>${auswahl.map(t => `<option value="${esc(t.id)}" ${t.id===h.terminId?"selected":""}>${esc(terminLabel(t))}</option>`).join("")}</select></div>
        ${hotelWahlHtml("hb", hbHid, hbWeg, dis, {label: "Hotel aus der Hotelliste", hinweis: isNew && (t0?.hotelId || k0?.hotelId) ? (t0?.hotelId ? "· aus dem Termin" : "· aus Kundenstammdaten") : ""})}
        ${field("hb_hotel","Hotel (Name)",h.hotel,"text","",true)}
        ${field("hb_adresse","Adresse",h.adresse,"text","",true)}
        ${field("hb_tel","Telefon",h.telefon,"tel")}
        ${field("hb_nr","Buchungsnummer",h.buchungsnr)}
        ${field("hb_an","Anreise",h.anreise,"date")}
        ${field("hb_ab","Abreise",h.abreise,"date")}
        ${field("hb_preis","Zimmerpreis gesamt (€)",fmtEdit(h.preis),"text",'inputmode="decimal" placeholder="0,00"')}
        ${field("hb_fr","Frühstück gesamt (€)",fmtEdit(h.fruehstueck),"text",`inputmode="decimal" placeholder="0,00" ${h.fruehstueckInkl ? "disabled" : ""}`)}
        <div class="field hb-inkl"><label>&nbsp;</label><label class="chk" for="hb_frinkl"><input type="checkbox" id="hb_frinkl" ${h.fruehstueckInkl ? "checked" : ""} ${dis}> Frühstück im Zimmerpreis enthalten</label></div>
        ${field("hb_park","Parken gesamt (€)",fmtEdit(h.parken),"text",'inputmode="decimal" placeholder="0,00 = kostenlos"')}
        <div class="field wide"><div class="hb-kosten" id="hb_kosten"></div></div>
        <div class="field"><label for="hb_status">Status</label><select id="hb_status" ${dis}>${Object.entries(HOTEL_STATUS).map(([v,l]) => `<option value="${v}" ${h.status===v?"selected":""}>${l}</option>`).join("")}</select></div>
        <div class="field wide"><label for="hb_notiz">Notizen</label><textarea id="hb_notiz" ${dis}>${esc(h.notizen||"")}</textarea></div>
      </div>
    </div>
    <div class="modal-f">
      ${!isNew && canWrite() ? `<button class="btn danger" type="button" id="hb_del">Buchung löschen</button>` : ""}
      <div class="r"><button class="btn" type="button" id="hb_cancel">${canWrite()?"Abbrechen":"Schließen"}</button>${canWrite()?`<button class="btn primary" type="button" id="hb_save">Speichern</button>`:""}</div>
    </div>`);
  const zu = () => { closeModal(); if(zurueck) zurueck(); };
  // Hotel aus der Liste gewählt: Name, Adresse und Telefon übernehmen
  const hbHotel = hotelWahlBinden("hb", {onWahl: hs => { if(!hs) return; $("#hb_hotel").value = hs.name; $("#hb_adresse").value = [hs.adresse, hs.ort].filter(Boolean).join(", "); if(hs.telefon) $("#hb_tel").value = hs.telefon; }});
  // Wechsel des Termins: Vorgabe aus Termin bzw. Kunde, solange nichts gewählt ist
  $("#hb_termin").addEventListener("change", () => { const w = hbHotel.wert?.(); if(!w || w.hotelId || w.weg) return; const tt = termine.get($("#hb_termin").value), kk = kunden.get(tt?.kundeId);
    const hid = tt?.hotelId || kk?.hotelId || "", weg = tt?.hotelWeg || kk?.hotelWeg || ""; if(!hid && !weg) return;
    hbHotel.vorgabe(hid, weg, tt?.hotelId ? "· aus dem Termin" : "· aus Kundenstammdaten");
    const hs = hotelliste.get(hid); if(hs && !$("#hb_hotel").value.trim()){ $("#hb_hotel").value = hs.name; $("#hb_adresse").value = [hs.adresse, hs.ort].filter(Boolean).join(", "); $("#hb_tel").value = hs.telefon || ""; } });
  // Kosten je Nacht und Deckung durch die Pauschale laufend anzeigen
  const kostenZeigen = () => { const el = $("#hb_kosten"); if(!el) return;
    const k = hotelKosten({anreise: $("#hb_an").value, abreise: $("#hb_ab").value, preis: nnum($("#hb_preis").value) ?? "", fruehstueck: nnum($("#hb_fr").value) ?? "", fruehstueckInkl: $("#hb_frinkl").checked, parken: nnum($("#hb_park").value) ?? ""});
    el.innerHTML = k.proNacht === null ? `<span class="opt">Kosten je Nacht: Zimmerpreis, Anreise und Abreise eintragen.</span>`
      : `<b>${k.n} ${k.n === 1 ? "Nacht" : "Nächte"} · ${fmtEur(k.proNacht)} je Nacht</b> <span class="opt">(Zimmer ${fmtEur(k.zimmerNacht)}${k.frNacht !== null ? ", Frühstück " + fmtEur(k.frNacht) : $("#hb_frinkl").checked ? ", Frühstück inkl." : ""}${k.pkNacht !== null ? ", Parken " + fmtEur(k.pkNacht) : ""})</span>
        <span class="chip ${k.deckung < 0 ? "c-over" : "c-erledigt"}">${k.deckung < 0 ? "Unterdeckung" : "Überdeckung"} ${fmtEur(Math.abs(k.deckung))} bei ${fmtEur(hotelPauschale())} Pauschale</span>`; };
  ["hb_an","hb_ab","hb_preis","hb_fr","hb_park","hb_frinkl"].forEach(i => $("#"+i)?.addEventListener("input", kostenZeigen));
  $("#hb_frinkl")?.addEventListener("change", () => { $("#hb_fr").disabled = $("#hb_frinkl").checked || !canWrite(); if($("#hb_frinkl").checked) $("#hb_fr").value = ""; kostenZeigen(); });
  kostenZeigen();
  $("#hb_cancel").onclick = zu;
  $("#modalRoot").querySelector(".x").onclick = zu;
  const del = $("#hb_del");
  if(del) del.onclick = async () => {
    if(!del.dataset.armed){ del.dataset.armed = "1"; del.textContent = "Wirklich löschen?"; return; }
    const {error} = await sb.from("hotelbuchungen").delete().eq("id", hid);
    if(error){ toast(errText(error)); return; }
    hotels.delete(hid); saveSnapshot(); render(); toast("Hotelbuchung gelöscht"); zu();
  };
  const sv = $("#hb_save");
  if(sv) sv.onclick = async (ev, force=false) => {
    const tid = $("#hb_termin").value;
    if(!tid){ toast("Bitte einen Termin wählen"); $("#hb_termin").focus(); return; }
    const preis = $("#hb_preis").value.trim();
    if(preis && nnum(preis) === null){ toast("Bitte den Preis als Zahl eingeben, z. B. 129,00"); $("#hb_preis").focus(); return; }
    for(const [i, l] of [["hb_fr","Frühstück"],["hb_park","Parken"]]) if($("#"+i).value.trim() && nnum($("#"+i).value) === null){ toast(`Bitte ${l} als Zahl eingeben, z. B. 15,00`); $("#"+i).focus(); return; }
    // Buchungsnummer eingetragen = gebucht
    if($("#hb_nr").value.trim() && ["offen","angefragt"].includes($("#hb_status").value)){ $("#hb_status").value = "gebucht"; toast("Buchungsnummer eingetragen – Status auf „gebucht“ gesetzt"); }
    if($("#hb_an").value && $("#hb_ab").value && $("#hb_ab").value < $("#hb_an").value){ toast("Die Abreise liegt vor der Anreise"); $("#hb_ab").focus(); return; }
    const model = {terminId: tid, hotel: $("#hb_hotel").value.trim(), adresse: $("#hb_adresse").value.trim(), telefon: $("#hb_tel").value.trim(),
      anreise: $("#hb_an").value, abreise: $("#hb_ab").value, buchungsnr: $("#hb_nr").value.trim(), preis, status: $("#hb_status").value, notizen: $("#hb_notiz").value.trim(),
      hotelId: hbHotel.wert?.().hotelId || "", buchungsweg: hbHotel.wert?.().weg || "",
      fruehstueck: $("#hb_frinkl").checked ? "" : $("#hb_fr").value.trim(), fruehstueckInkl: $("#hb_frinkl").checked, parken: $("#hb_park").value.trim(), quelle: h.quelle || ""};
    if(!model.hotel && hotelliste.get(model.hotelId)) model.hotel = hotelliste.get(model.hotelId).name;
    sv.disabled = true;
    const res = await hotelRowSpeichern(hid, hotelToRow(model), openDialog?.stamp, force);
    sv.disabled = false;
    if(res.ohne20) setTimeout(() => toast(SQL20_TEXT + " Frühstück und Parken wurden nicht gespeichert.", 6000), 3000);
    if(res.error){ toast(istSql20Fehler(res.error) ? SQL20_TEXT : istSql19Fehler(res.error) ? SQL19_TEXT : errText(res.error)); return; }
    if(res.conflict){ showConflict(() => sv.onclick(null, true), () => { closeModal(); openHotel(hid, terminId, zurueck, kundeFilter); }); return; }
    hotels.set(res.row.id, rowToHotel(res.row));
    // Eine Buchung bedeutet: Übernachtung ist nötig
    const t = termine.get(tid);
    if(t && !t.hotelNoetig){ const r2 = await sb.from("termine").update({hotel_noetig: true}).eq("id", tid).select(); if(r2.data?.[0]) applyTermin(r2.data[0]); }
    saveSnapshot(); render(); toast(isNew ? "Hotelbuchung angelegt" : "Hotelbuchung gespeichert"); zu();
  };
}

/* ---------- Reservierungen auslesen → Hotelbuchung anlegen/ergänzen ----------
 * Liest Text aus PDF, E-Mail (.eml/.msg samt Anhängen), Word und Kalenderdatei und sucht Buchungsnummer,
 * An-/Abreise, Zimmerpreis, Frühstück und Parken. Fehlende Angaben einer vorhandenen Buchung werden ergänzt,
 * sonst wird eine neue Buchung (Status „gebucht“) angelegt – damit verschwindet der Termin aus „Hotel noch zu buchen“.
 */
const R_MONATE = {jan:1,januar:1,january:1,feb:2,februar:2,february:2,"mär":3,maerz:3,"märz":3,mrz:3,mar:3,march:3,apr:4,april:4,mai:5,may:5,jun:6,juni:6,june:6,jul:7,juli:7,july:7,aug:8,august:8,sep:9,sept:9,september:9,okt:10,oktober:10,oct:10,october:10,nov:11,november:11,dez:12,dezember:12,dec:12,december:12};
const MON_RE = "(Januar|January|Jan|Februar|February|Feb|März|Maerz|Mär|Mrz|March|Mar|April|Apr|Mai|May|Juni|June|Jun|Juli|July|Jul|August|Aug|September|Sept|Sep|Oktober|October|Okt|Oct|November|Nov|Dezember|December|Dez|Dec)";
function isoAus(j, m, t){ j = +j; if(j < 100) j += 2000; m = +m; t = +t; if(!(j >= 2000 && j < 2100 && m >= 1 && m <= 12 && t >= 1 && t <= 31)) return "";
  const d = new Date(Date.UTC(j, m - 1, t)); return d.getUTCDate() === t ? d.toISOString().slice(0,10) : ""; }
// Alle Datumsangaben im Text mit Position
function datenImText(s){
  const erg = [], re = [
    [/(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})(?!\d)/g, m => isoAus(m[3], m[2], m[1])],
    [/(\d{4})-(\d{2})-(\d{2})/g, m => isoAus(m[1], m[2], m[3])],
    [/(\d{1,2})\/(\d{1,2})\/(\d{4})/g, m => isoAus(m[3], m[2], m[1])],
    [new RegExp("(\\d{1,2})\\.?\\s+" + MON_RE + "\\.?,?\\s+(\\d{4})", "gi"), m => isoAus(m[3], R_MONATE[m[2].toLowerCase()], m[1])],
    [new RegExp(MON_RE + "\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})", "gi"), m => isoAus(m[3], R_MONATE[m[1].toLowerCase()], m[2])],
  ];
  for(const [r, f] of re) for(const m of s.matchAll(r)){ const iso = f(m); if(iso) erg.push({iso, i: m.index, ende: m.index + m[0].length}); }
  return erg.sort((a,b) => a.i - b.i);
}
// Beträge: 1.234,56 · 1,234.56 · 129,00 · 129.- · 129 €
function betragLesen(s){
  s = String(s).replace(/\s/g, "").replace(/[,.]-$/, "");
  if(/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s) || /^\d+,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else if(/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) s = s.replace(/,/g, "");
  const n = parseFloat(s); return isFinite(n) ? Math.round(n * 100) / 100 : null;
}
const BETRAG = "(?:(?:€|EUR)\\s?)?(\\d{1,3}(?:[.,]\\d{3})*(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)(?:,-|\\.-)?\\s?(€|EUR|Euro)?";
// Betrag nach einer Bezeichnung (im selben Satzteil)
function betragNach(s, label, weite = 70){
  const re = new RegExp(label, "gi"); let m;
  while((m = re.exec(s))){
    const rest = s.slice(m.index + m[0].length, m.index + m[0].length + weite).split(/\n\s*\n/)[0];
    const r2 = rest.replace(/\d{1,2}\.\d{1,2}\.\d{2,4}/g, d => " ".repeat(d.length));
    // gültige Beträge (mit € oder Nachkommastellen); steht ein „=“ davor, gilt das Ergebnis (z. B. „2 x 112,00 € = 224,00 €“)
    const treffer = [...r2.matchAll(new RegExp(BETRAG, "gi"))].filter(b => b[2] || /(€|EUR)\s?$/i.test(r2.slice(Math.max(0, b.index - 4), b.index)) || /[.,]\d{2}\b/.test(b[1]));
    const b = treffer.find(x => /=\s*(?:€|EUR)?\s*$/.test(r2.slice(0, x.index))) || treffer[0];
    if(b){ const v = betragLesen(b[1]); if(v !== null && v < 100000) return {wert: v, nach: r2.slice(b.index + b[0].length, b.index + b[0].length + 30)}; }
  }
  return null;
}
const proEinheit = t => /^\s*(?:€|EUR)?\s*(?:\/|pro|je|per|p\.)\s*(?:Nacht|Tag|Übernachtung|night|day|Person|P\.)/i.test(t || "");
function reservierungLesen(text, ics){
  const s = String(text || "").replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ");
  const r = {};
  // Buchungsnummer
  const nrRe = /(?:Buchungs|Reservierungs|Bestätigungs|Auftrags|Confirmation|Booking|Reservation|Confirmation)[\s-]*(?:nummer|nr\.?|number|no\.?|code|id|#)\s*[:#]?\s*([A-Z0-9][A-Z0-9\-\/.]{2,29})/gi;
  for(const m of s.matchAll(nrRe)){ const v = m[1].replace(/[.\-\/]+$/, ""); if(/\d/.test(v) && !/^\d{1,2}\.\d{1,2}\.\d{2,4}$/.test(v)){ r.buchungsnr = v; break; } }
  // An- und Abreise
  const daten = datenImText(s);
  const datumNach = label => { const m = new RegExp(label, "i").exec(s); if(!m) return ""; const d = daten.find(x => x.i >= m.index && x.i - (m.index + m[0].length) < 80); return d?.iso || ""; };
  r.anreise = datumNach("(?:Anreise|Ankunft|Check-?\\s?in|Arrival|Anreisetag)");
  r.abreise = datumNach("(?:Abreise|Abfahrt|Check-?\\s?out|Departure|Abreisetag)");
  if(!r.anreise || !r.abreise){ // Zeitraum „09.03.2027 – 10.03.2027“ bzw. „vom … bis …“
    for(let i = 0; i + 1 < daten.length; i++){ const zw = s.slice(daten[i].ende, daten[i+1].i);
      if(/^\s*(?:-|–|—|bis|to|until)\s*$/i.test(zw) && daten[i+1].iso > daten[i].iso){ r.anreise ||= daten[i].iso; r.abreise ||= daten[i+1].iso; break; } }
  }
  if(ics?.length){ const e = ics[0]; if(e.start?.d && !r.anreise) r.anreise = isoLokal(e.start.d); if(e.ende?.d && !r.abreise) r.abreise = isoLokal(e.ende.d); }
  const nm = /(\d{1,2})\s*(?:Nacht|Nächte|Naechte|Übernachtung(?:en)?|nights?)\b/i.exec(s); if(nm) r.naechte = +nm[1];
  if(r.anreise && !r.abreise && r.naechte){ const d = new Date(r.anreise + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + r.naechte); r.abreise = d.toISOString().slice(0,10); }
  if(r.abreise && r.anreise && r.abreise <= r.anreise) delete r.abreise;
  const naechte = r.anreise && r.abreise ? Math.round((new Date(r.abreise) - new Date(r.anreise)) / 864e5) : (r.naechte || 1);
  // Frühstück
  if(/(?:inkl\.?|inklusive|mit|including|incl\.?)\s+Frühstück|Frühstück\s*(?:ist\s+)?(?:inkl|inklusive|enthalten|inbegriffen|included)|Übernachtung\s*(?:mit|\/|&|und)\s*Frühstück|breakfast\s+(?:is\s+)?included|including\s+breakfast|Bed\s*(?:&|and)\s*Breakfast/i.test(s)) r.fruehstueckInkl = true;
  else { const f = betragNach(s, "(?:Frühstück|Fruehstueck|breakfast)"); if(f) r.fruehstueck = proEinheit(f.nach) ? Math.round(f.wert * naechte * 100) / 100 : f.wert; }
  // Parken
  const pRe = "(?:Parken|Parkplatz|Parkgebühr|Parkhaus|Tiefgarage|Garage|Stellplatz|parking)";
  if(new RegExp(pRe + "[^\\n.]{0,40}(?:kostenlos|kostenfrei|gratis|inklusive|inkl\\.|free|included)|(?:kostenlos|kostenfrei|gratis|free)\\w*\\s+" + pRe, "i").test(s)) r.parken = 0;
  else { const p = betragNach(s, pRe); if(p) r.parken = proEinheit(p.nach) ? Math.round(p.wert * naechte * 100) / 100 : p.wert; }
  // Zimmerpreis (Gesamtbetrag)
  for(const lab of ["(?:Gesamtpreis|Gesamtbetrag|Gesamtsumme|Gesamtkosten|Endbetrag|Reisepreis|Zu zahlender Betrag|Zu zahlen|Total price|Total amount|Grand total|Total)", "(?:Zimmerpreis|Übernachtungspreis|Preis für|Preis|Betrag|Summe|Price|Amount)"]){
    const b = betragNach(s, lab, 60); if(b && b.wert > 0){ r.preis = b.wert; break; } }
  if(r.preis == null){ const alle = [...s.matchAll(new RegExp(BETRAG, "gi"))].filter(m => m[2] || /(€|EUR)\s?$/i.test(s.slice(Math.max(0, m.index - 4), m.index))).map(m => betragLesen(m[1])).filter(v => v > 0 && v < 100000);
    if(alle.length) r.preis = Math.max(...alle); }
  // Frühstück/Parken nicht doppelt zählen, wenn sie im Gesamtbetrag stecken: Gesamtbetrag = Zimmerpreis
  if(r.preis != null && r.fruehstueck != null && /(?:Gesamt|Total)[^\n]{0,40}(?:inkl|inklusive|including)[^\n]{0,30}Frühstück/i.test(s)){ r.fruehstueckInkl = true; delete r.fruehstueck; }
  // Hotelname
  const hm = /\b((?:Hotel|Gasthof|Gasthaus|Pension|Landhaus|Motel|Resort|Inn|Hostel|Boardinghouse)\b[^\n,:;|]{2,40})/.exec(s); if(hm) r.hotel = hm[1].trim().replace(/\s+(?:GmbH|Ihre|Your|vom|am|in)\b.*$/i, "");
  if(/Stornierungsbestätigung|Buchung\s+(?:wurde\s+)?storniert|wurde\s+storniert|Reservierung\s+(?:wurde\s+)?storniert|cancellation confirmation|(?:has|have) been cancel+ed|booking cancel+ed/i.test(s)) r.storniert = true;
  return r;
}
const isoLokal = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
// Text aus einer Datei (Anhänge von E-Mails werden mit gelesen)
async function dateiText(name, blob, tiefe = 0){
  const end = dokEndung(name), erg = {text: "", ics: [], von: ""};
  try {
    if(end === "pdf"){
      const lib = await pdfjsLaden();
      const doc = await lib.getDocument({data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false}).promise;
      for(let i = 1; i <= Math.min(doc.numPages, 10); i++){ const tc = await (await doc.getPage(i)).getTextContent();
        erg.text += tc.items.map(it => it.str + (it.hasEOL ? "\n" : " ")).join("") + "\n\n"; }
    } else if(end === "eml" || end === "msg"){
      const m = end === "eml" ? await emlLesen(blob) : await msgLesen(blob);
      erg.von = m.von?.name || m.von?.email || "";
      const html = m.html ? new DOMParser().parseFromString(m.html, "text/html").body?.innerText || new DOMParser().parseFromString(m.html, "text/html").body?.textContent || "" : "";
      erg.text = [m.betreff, m.text || html].join("\n\n");
      if(tiefe < 2) for(const a of m.anhaenge) if(a.daten && ["pdf","ics","docx","eml","msg"].includes(dokEndung(a.name))){
        const x = await dateiText(a.name, new Blob([a.daten]), tiefe + 1); erg.text += "\n\n" + x.text; erg.ics.push(...x.ics); }
    } else if(end === "docx"){
      const mammoth = await bibLaden("mammoth", "mammoth.browser.min.js", "mammoth");
      erg.text = (await mammoth.extractRawText({arrayBuffer: await blob.arrayBuffer()})).value || "";
    } else if(["ics","ical","ifb","vcs"].includes(end)){
      const t = await blob.text(); erg.ics = icsLesen(t);
      erg.text = erg.ics.map(e => [e.titel, e.ort, e.text].filter(Boolean).join("\n")).join("\n\n");
    }
  } catch(e){ console.warn("Reservierung nicht lesbar:", name, e); }
  return erg;
}
// Hotelbuchung speichern; fehlt SQL-Schritt 20, ohne Frühstück/Parken speichern (Hinweis folgt)
async function hotelRowSpeichern(id, row, stamp, force){
  let res = await saveRow("hotelbuchungen", id, row, stamp, force);
  if(res.error && istSql20Fehler(res.error)){ const r2 = {...row}; ["fruehstueck","fruehstueck_inkl","parken","quelle"].forEach(k => delete r2[k]); res = await saveRow("hotelbuchungen", id, r2, stamp, force); res.ohne20 = !res.error; }
  return res;
}
const HB_FELDER = {buchungsnr: "Buchungs-Nr.", anreise: "Anreise", abreise: "Abreise", preis: "Zimmerpreis", fruehstueck: "Frühstück", fruehstueckInkl: "Frühstück inklusive", parken: "Parken", hotel: "Hotel"};
const leer = v => v === "" || v === null || v === undefined;
// Dateien eines Termins auswerten und die Hotelbuchung anlegen bzw. ergänzen
async function reservierungUebernehmen(tid, dateien){
  const t = termine.get(tid); if(!t || !dateien.length || !canWrite()) return;
  const r = {}, quellen = [];
  for(const d of dateien){
    const x = await dateiText(d.name, d.blob);
    const e = reservierungLesen(x.text, x.ics); if(!e.hotel && x.von && /hotel|gasthof|pension|inn\b/i.test(x.von)) e.hotel = x.von;
    if(Object.keys(e).length) quellen.push(d.name);
    for(const [k, v] of Object.entries(e)) if(leer(r[k]) && !leer(v)) r[k] = v;
  }
  const aktiv = hotelsFor(tid).filter(h => h.status !== "storniert").sort((a,b) => (b.status === "gebucht") - (a.status === "gebucht"));
  const h0 = aktiv[0];
  if(r.storniert){
    if(!h0){ toast("Die Datei ist eine Stornierung – es gibt keine aktive Hotelbuchung zu diesem Termin."); return; }
    const res = await hotelRowSpeichern(h0.id, hotelToRow({...h0, status: "storniert", notizen: [h0.notizen, `Storniert laut „${dateien[0].name}“ (${fmtDate(todayISO())}).`].filter(Boolean).join("\n")}), h0.stamp, true);
    if(res.error){ toast(errText(res.error)); return; }
    hotels.set(res.row.id, rowToHotel(res.row)); saveSnapshot(); render(); terminHotelListeNeu(tid);
    toast("Hotelbuchung auf „storniert“ gesetzt (laut Stornierungsbestätigung)"); return;
  }
  const kd = kunden.get(t.kundeId);
  const hid = t.hotelId || kd?.hotelId || "", hs = hotelliste.get(hid);
  const m = h0 ? {...h0} : {terminId: tid, hotelId: hid, buchungsweg: t.hotelWeg || kd?.hotelWeg || hs?.buchungsweg || "", hotel: hs?.name || "",
    adresse: hs ? [hs.adresse, hs.ort].filter(Boolean).join(", ") : "", telefon: hs?.telefon || "", anreise: "", abreise: "", buchungsnr: "", preis: "", status: "gebucht", notizen: "", fruehstueck: "", fruehstueckInkl: false, parken: "", quelle: ""};
  const uebernommen = [];
  for(const k of Object.keys(HB_FELDER)){ if(leer(r[k])) continue;
    if(k === "fruehstueckInkl"){ if(!m.fruehstueckInkl){ m.fruehstueckInkl = true; uebernommen.push(HB_FELDER[k]); } continue; }
    if(leer(m[k])){ m[k] = r[k]; uebernommen.push(`${HB_FELDER[k]} ${["anreise","abreise"].includes(k) ? fmtDate(r[k]) : ["preis","fruehstueck","parken"].includes(k) ? fmtEur(r[k]) : r[k]}`); } }
  if(!m.anreise){ const d = new Date(t.datum + "T12:00:00"); d.setDate(d.getDate() - 1); m.anreise = isoLokal(d); }
  if(!m.abreise) m.abreise = t.datum;
  const warGebucht = m.status === "gebucht";
  if(m.status === "offen" || m.status === "angefragt") m.status = "gebucht";
  m.quelle = [...new Set([...(m.quelle ? m.quelle.split("\n") : []), ...dateien.map(d => d.name)])].join("\n");
  m.notizen = [m.notizen, `${fmtDate(todayISO())}: aus Reservierung „${dateien.map(d => d.name).join("“, „")}“ übernommen${uebernommen.length ? ": " + uebernommen.join(", ") : " (keine Angaben erkannt)"}.`].filter(Boolean).join("\n");
  if(!hotel20Da){ const x = [m.fruehstueckInkl ? "Frühstück inklusive" : !leer(m.fruehstueck) ? "Frühstück " + fmtEur(m.fruehstueck) : "", !leer(m.parken) ? "Parken " + fmtEur(m.parken) : ""].filter(Boolean); if(x.length && !m.notizen.includes(x.join(", "))) m.notizen += `\n${x.join(", ")}`; }
  const res = await hotelRowSpeichern(h0?.id || null, hotelToRow(m), h0?.stamp, true);
  if(res.error){ toast(istSql19Fehler(res.error) ? SQL19_TEXT : "Hotelbuchung konnte nicht angelegt werden: " + errText(res.error)); return; }
  hotels.set(res.row.id, rowToHotel(res.row));
  if(!t.hotelNoetig){ const r2 = await sb.from("termine").update({hotel_noetig: true}).eq("id", tid).select(); if(r2.data?.[0]) applyTermin(r2.data[0]); }
  saveSnapshot(); render(); terminHotelListeNeu(tid);
  const was = h0 ? (warGebucht ? "Hotelbuchung ergänzt" : "Hotelbuchung auf „gebucht“ gesetzt") : "Hotelbuchung angelegt (gebucht)";
  toast((uebernommen.length ? `${was} – übernommen: ${uebernommen.join(", ")}` : `${was} – aus der Datei ließen sich keine Angaben lesen, bitte in der Buchung ergänzen`) + (res.ohne20 ? ". Frühstück und Parken stehen in den Notizen (SQL-Schritt 20 fehlt)." : ""), 7000);
}
// Liste der Buchungen im offenen Terminfenster auffrischen
let terminHotelBinden = null;
function terminHotelListeHtml(id){
  return id && hotelsFor(id).length ? hotelsFor(id).map(h => `<div class="trow" data-th="${esc(h.id)}">
    <div class="when">${h.anreise ? fmtDate(h.anreise) : "–"}<small>${h.abreise ? "bis " + fmtDate(h.abreise) : ""}</small></div>
    <div class="what"><b>${esc(h.hotel || "Hotel")}</b><br><span>${esc([h.adresse, h.buchungsnr && "Nr. " + h.buchungsnr, h.preis !== "" && h.preis != null ? fmtEur(h.preis) : ""].filter(Boolean).join(" · "))}</span></div>
    <div class="todos">${hotelChip(h.status)}</div></div>`).join("") : `<div class="tn-empty" style="padding:8px 12px">Noch keine Hotelbuchung eingetragen.</div>`;
}
function terminHotelListeNeu(tid){ const l = $("#hotel_list"); if(!l || openDialog?.type !== "termin" || openDialog?.id !== tid) return; l.innerHTML = terminHotelListeHtml(tid); if(terminHotelBinden) terminHotelBinden(); }

/* ---------- Kosten und Kalkulation der Hotelbuchungen ---------- */
const PAUSCHALE_STANDARD = 150;
const hotelPauschale = () => { const v = nnum(einstellungen.get("hotel_pauschale")); return v > 0 ? v : PAUSCHALE_STANDARD; };
const naechteVon = h => h.anreise && h.abreise && h.abreise > h.anreise ? Math.round((new Date(h.abreise) - new Date(h.anreise)) / 864e5) : null;
function hotelKosten(h, pauschale = hotelPauschale()){
  const n = naechteVon(h), zimmer = leer(h.preis) ? null : +h.preis;
  const fr = h.fruehstueckInkl ? 0 : (leer(h.fruehstueck) ? null : +h.fruehstueck), pk = leer(h.parken) ? null : +h.parken;
  const gesamt = zimmer === null ? null : zimmer + (fr || 0) + (pk || 0);
  const pro = v => v === null || !n ? null : v / n;
  return {n, zimmer, fr, pk, gesamt, zimmerNacht: pro(zimmer), frNacht: pro(fr), pkNacht: pro(pk), proNacht: pro(gesamt),
    pauschale: n ? pauschale * n : null, deckung: n && gesamt !== null ? pauschale * n - gesamt : null};
}
// Klärungsbedarf einer Buchung
function hotelKlaerung(h, k, doks, pauschale){
  const t = termine.get(h.terminId), g = [];
  if(!t) g.push(["bad", "Termin fehlt oder wurde gelöscht"]);
  if(t && t.status === "abgesagt" && h.status !== "storniert") g.push(["bad", "Termin abgesagt – Hotel noch nicht storniert"]);
  if(h.status === "storniert") return g;
  if(h.status !== "gebucht") g.push([t && tageBis(t.datum) <= HOTEL_VORLAUF_TAGE ? "bad" : "warn", `Status „${HOTEL_STATUS[h.status] || h.status}“ – Buchung bestätigen`]);
  if(!h.buchungsnr) g.push(["warn", "Buchungsnummer fehlt"]);
  if(k.zimmer === null) g.push(["warn", "Zimmerpreis fehlt"]);
  if(!h.anreise || !h.abreise) g.push(["warn", "An- oder Abreise fehlt"]);
  else if(k.n === null) g.push(["bad", "Abreise liegt nicht nach der Anreise"]);
  if(t && h.anreise && h.anreise > t.datum) g.push(["bad", "Anreise nach dem Schulungstag"]);
  if(t && h.abreise && h.abreise < t.datum) g.push(["bad", "Abreise vor dem Schulungstag"]);
  if(!h.fruehstueckInkl && leer(h.fruehstueck)) g.push(["info", "Frühstück nicht angegeben (inklusive oder Betrag)"]);
  if(leer(h.parken)) g.push(["info", "Parken nicht angegeben (0 = kostenlos)"]);
  if(hotel20Da && h.terminId && doks && !doks.has(h.terminId)) g.push(["info", "Keine Reservierung abgelegt"]);
  if(k.proNacht !== null && k.proNacht > pauschale) g.push(["warn", `Unterdeckung: ${fmtEur(k.proNacht)} je Nacht über der Pauschale`]);
  if(hotelsFor(h.terminId).filter(x => x.status !== "storniert").length > 1) g.push(["warn", "Mehrere aktive Buchungen für diesen Termin"]);
  return g;
}
// Perioden: Monat, Quartal, Jahr
const periodeVon = (iso, art) => { const j = +iso.slice(0,4), m = +iso.slice(5,7); return art === "jahr" ? {key: j, label: String(j)} : art === "quartal" ? {key: j * 4 + Math.floor((m - 1) / 3), label: `Q${Math.floor((m - 1) / 3) + 1}/${String(j).slice(2)}`} : {key: j * 12 + m - 1, label: `${String(m).padStart(2,"0")}/${String(j).slice(2)}`}; };
const periodeLabel = (key, art) => art === "jahr" ? String(key) : art === "quartal" ? `Q${key % 4 + 1}/${String(Math.floor(key / 4)).slice(2)}` : `${String(key % 12 + 1).padStart(2,"0")}/${String(Math.floor(key / 12)).slice(2)}`;
function hotelPerioden(zeilen, art){
  const map = new Map();
  for(const z of zeilen){ if(z.k.proNacht === null) continue; const p = periodeVon(z.h.anreise, art);
    const e = map.get(p.key) || {key: p.key, label: p.label, kosten: 0, naechte: 0, deckung: 0, anzahl: 0};
    e.kosten += z.k.gesamt; e.naechte += z.k.n; e.deckung += z.k.deckung; e.anzahl++; map.set(p.key, e); }
  return [...map.values()].sort((a,b) => a.key - b.key).map(e => ({...e, proNacht: e.kosten / e.naechte}));
}
// Lineare Trendlinie (gewichtet nach Nächten) und Fortschreibung
function hotelTrend(per, art){
  if(per.length < 3) return null;   // erst ab drei Perioden ist eine Trendlinie aussagekräftig
  let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for(const p of per){ const w = p.naechte; sw += w; sx += w * p.key; sy += w * p.proNacht; sxx += w * p.key * p.key; sxy += w * p.key * p.proNacht; }
  const nenner = sw * sxx - sx * sx; if(Math.abs(nenner) < 1e-9) return null;
  const b = (sw * sxy - sx * sy) / nenner, a = (sy - b * sx) / sw, f = x => a + b * x;
  const schritte = art === "jahr" ? 2 : art === "quartal" ? 4 : 6, letzte = per[per.length - 1].key;
  return {f, steigung: b, fort: Array.from({length: schritte}, (_, i) => ({key: letzte + i + 1, label: periodeLabel(letzte + i + 1, art), wert: Math.max(0, f(letzte + i + 1))}))};
}
const aufFuenf = v => Math.ceil(v / 5) * 5;
// Diagramm: Ø Kosten je Nacht pro Periode, Pauschale, Trend und Fortschreibung (SVG)
function hotelDiagramm(per, trend, pauschale, art){
  if(!per.length) return `<div class="empty">Für das Diagramm fehlen Buchungen mit Zimmerpreis, Anreise und Abreise.</div>`;
  const alle = [...per.map(p => ({key: p.key, label: p.label})), ...(trend ? trend.fort : [])];
  const min = alle[0].key, max = alle[alle.length - 1].key, spalten = max - min + 1;
  const W = 720, H = 280, L = 52, R = 14, T = 16, B = 40, bw = (W - L - R) / spalten;
  const werte = [...per.map(p => p.proNacht), pauschale, ...(trend ? trend.fort.map(f => f.wert) : [])];
  const yMax = Math.max(50, Math.ceil(Math.max(...werte) * 1.15 / 25) * 25), y = v => T + (H - T - B) * (1 - Math.max(0, v) / yMax), x = key => L + (key - min + 0.5) * bw;
  const ticks = []; for(let v = 0; v <= yMax; v += yMax > 200 ? 50 : 25) ticks.push(v);
  const jede = Math.max(1, Math.ceil(spalten / 12));
  const labels = []; for(let k = min; k <= max; k++) if((k - min) % jede === 0) labels.push(`<text class="hd-achse" x="${x(k)}" y="${H - B + 16}" text-anchor="middle">${esc(periodeLabel(k, art))}</text>`);
  const balken = per.map(p => { const bx = x(p.key) - Math.min(28, bw * 0.6) / 2, bb = Math.min(28, bw * 0.6), top = y(p.proNacht);
    return `<g class="hd-b${p.proNacht > pauschale ? " ueber" : ""}" tabindex="0"><rect x="${bx}" y="${top}" width="${bb}" height="${Math.max(0, H - B - top)}" rx="3"/><rect class="hd-hit" x="${x(p.key) - bw / 2}" y="${T}" width="${bw}" height="${H - T - B}"/>
      <title>${esc(p.label)}: Ø ${fmtEur(p.proNacht)} je Nacht · ${p.naechte} Nächte · ${p.anzahl} Buchung${p.anzahl === 1 ? "" : "en"} · ${p.deckung >= 0 ? "Überdeckung" : "Unterdeckung"} ${fmtEur(Math.abs(p.deckung))}</title></g>`; }).join("");
  let tr = "";
  if(trend){ const x0 = per[0].key, x1 = per[per.length - 1].key, xe = trend.fort[trend.fort.length - 1].key;
    tr = `<line class="hd-trend" x1="${x(x0)}" y1="${y(trend.f(x0))}" x2="${x(x1)}" y2="${y(trend.f(x1))}"/>
      <line class="hd-fort" x1="${x(x1)}" y1="${y(trend.f(x1))}" x2="${x(xe)}" y2="${y(trend.f(xe))}"/>
      ${trend.fort.map(f => `<circle class="hd-fp" cx="${x(f.key)}" cy="${y(f.wert)}" r="4.5"><title>Fortschreibung ${esc(f.label)}: ${fmtEur(f.wert)} je Nacht</title></circle>`).join("")}
      <text class="hd-lab" x="${x(xe)}" y="${y(Math.max(0, trend.f(xe))) - 14}" text-anchor="end">Fortschreibung ${fmtEur(trend.f(xe))}</text>`; }
  return `<svg class="hd" viewBox="0 0 ${W} ${H}" role="img" aria-label="Durchschnittliche Hotelkosten je Nacht pro ${art === "jahr" ? "Jahr" : art === "quartal" ? "Quartal" : "Monat"} mit Pauschale und Trend">
    ${ticks.map(v => `<line class="hd-grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="hd-achse" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v} €</text>`).join("")}
    ${balken}
    <line class="hd-pausch" x1="${L}" x2="${W - R}" y1="${y(pauschale)}" y2="${y(pauschale)}"/><text class="hd-lab hd-lab-p" x="${L + 4}" y="${y(pauschale) - 6}">Pauschale ${fmtEur(pauschale)}</text>
    ${tr}${labels.join("")}</svg>
    <div class="hd-legende"><span><i class="l-b"></i>Ø Kosten je Nacht</span><span><i class="l-u"></i>über der Pauschale</span><span><i class="l-p"></i>Pauschale</span>${trend ? `<span><i class="l-t"></i>Trend</span><span><i class="l-f"></i>Fortschreibung</span>` : ""}</div>`;
}
let hAusw = {art: "monat", jahr: "alle", nurKlaerung: false};
async function openHotelAuswertung(){
  const pauschale = hotelPauschale();
  // Welche Termine haben abgelegte Reservierungen? (Ordner im Speicher)
  let doks = null;
  try { const {data, error} = await sb.storage.from(DOK_BUCKET).list("", {limit: 1000}); if(!error) doks = new Set((data || []).filter(o => o.id === null).map(o => o.name)); } catch(e){}
  const zeichnen = () => {
    const p = hotelPauschale();
    const alle = [...hotels.values()].map(h => { const k = hotelKosten(h, p); return {h, t: termine.get(h.terminId), k, g: hotelKlaerung(h, k, doks, p)}; });
    const jahre = [...new Set(alle.map(z => (z.h.anreise || z.t?.datum || "").slice(0,4)).filter(Boolean))].sort();
    const imJahr = z => hAusw.jahr === "alle" || (z.h.anreise || z.t?.datum || "").startsWith(hAusw.jahr);
    const zeilen = alle.filter(imJahr).sort((a,b) => (a.h.anreise || a.t?.datum || "").localeCompare(b.h.anreise || b.t?.datum || ""));
    const aktiv = zeilen.filter(z => z.h.status !== "storniert");
    // Termine mit Übernachtung, aber ohne Buchung
    const ohne = [...termine.values()].filter(t => t.hotelNoetig && t.status !== "abgesagt" && !hotelsFor(t.id).some(h => h.status !== "storniert") && (hAusw.jahr === "alle" || t.datum.startsWith(hAusw.jahr)))
      .sort((a,b) => a.datum.localeCompare(b.datum));
    const bewertet = aktiv.filter(z => z.k.proNacht !== null);
    const sum = (l, f) => l.reduce((s, z) => s + f(z), 0);
    const naechte = sum(bewertet, z => z.k.n), kosten = sum(bewertet, z => z.k.gesamt), deckung = sum(bewertet, z => z.k.deckung);
    const klaer = zeilen.filter(z => z.g.some(x => x[0] !== "info")).length + ohne.filter(t => t.datum >= todayISO()).length;
    const per = hotelPerioden(bewertet, hAusw.art), trend = hotelTrend(per, hAusw.art);
    const zeigen = hAusw.nurKlaerung ? zeilen.filter(z => z.g.length) : zeilen;
    const eur = v => v === null ? "–" : fmtEur(v);
    const box = $("#ha_inhalt"); if(!box) return;
    box.innerHTML = `
      <div class="stats ha-stats">
        <div class="stat"><span class="k">Buchungen</span><b>${aktiv.length}</b><small>${bewertet.length} mit vollständigen Kosten</small></div>
        <div class="stat"><span class="k">Nächte</span><b>${naechte}</b><small>Pauschale ${fmtEur(p)} je Nacht</small></div>
        <div class="stat"><span class="k">Ø Kosten je Nacht</span><b>${naechte ? fmtEur(kosten / naechte) : "–"}</b><small>Zimmer, Frühstück, Parken</small></div>
        <div class="stat ${deckung < 0 ? "st-bad" : "st-ok"}"><span class="k">${deckung < 0 ? "Unterdeckung" : "Überdeckung"}</span><b>${fmtEur(Math.abs(deckung))}</b><small>${naechte ? fmtEur(p * naechte) + " Pauschale − " + fmtEur(kosten) + " Kosten" : "keine Daten"}</small></div>
        <div class="stat ${klaer ? "st-warn" : ""}"><span class="k">Klärungsbedarf</span><b>${klaer}</b><small>Buchungen/Termine mit offenen Punkten</small></div>
      </div>
      <h3 class="ha-h">Kalkulation · Entwicklung der Kosten je Nacht</h3>
      <div class="ha-diagramm">${hotelDiagramm(per, trend, p, hAusw.art)}</div>
      ${trend ? `<div class="note ha-fort"><b>Fortschreibung der notwendigen Pauschale:</b> ${trend.fort.map(f => `${esc(f.label)}: <b>${fmtEur(f.wert)}</b>`).join(" · ")}
        <br>Trend ${trend.steigung >= 0 ? "+" : "−"}${fmtEur(Math.abs(trend.steigung))} je ${hAusw.art === "jahr" ? "Jahr" : hAusw.art === "quartal" ? "Quartal" : "Monat"}. ${Math.max(...trend.fort.map(f => f.wert)) > p
          ? `Um die Kosten zu decken, wäre eine Pauschale von mindestens <b>${fmtEur(aufFuenf(Math.max(...trend.fort.map(f => f.wert))))}</b> je Nacht nötig.`
          : `Die Pauschale von ${fmtEur(p)} reicht nach dem Trend aus (Reserve ${fmtEur(p - Math.max(...trend.fort.map(f => f.wert)))} je Nacht).`}</div>`
        : `<p class="er-hint">Für Trendlinie und Fortschreibung werden Buchungen aus mindestens drei ${hAusw.art === "jahr" ? "Jahren" : hAusw.art === "quartal" ? "Quartalen" : "Monaten"} gebraucht.</p>`}
      ${per.length ? `<div class="tablebox"><table class="t-hotel ha-per"><thead><tr><th>${hAusw.art === "jahr" ? "Jahr" : hAusw.art === "quartal" ? "Quartal" : "Monat"}</th><th class="num">Buchungen</th><th class="num">Nächte</th><th class="num">Kosten</th><th class="num">Ø je Nacht</th><th class="num">Pauschale</th><th class="num">Über-/Unterdeckung</th></tr></thead><tbody>
        ${per.map(e => `<tr><td>${esc(e.label)}</td><td class="num">${e.anzahl}</td><td class="num">${e.naechte}</td><td class="num">${fmtEur(e.kosten)}</td><td class="num">${fmtEur(e.proNacht)}</td><td class="num">${fmtEur(p * e.naechte)}</td><td class="num ${e.deckung < 0 ? "neg" : "pos"}">${e.deckung < 0 ? "−" : "+"}${fmtEur(Math.abs(e.deckung))}</td></tr>`).join("")}
        ${trend ? trend.fort.map(f => `<tr class="ha-fortz"><td>${esc(f.label)} <span class="sub">Fortschreibung</span></td><td class="num">–</td><td class="num">–</td><td class="num">–</td><td class="num">${fmtEur(f.wert)}</td><td class="num">${fmtEur(p)}</td><td class="num ${p - f.wert < 0 ? "neg" : "pos"}">${p - f.wert < 0 ? "−" : "+"}${fmtEur(Math.abs(p - f.wert))} je Nacht</td></tr>`).join("") : ""}
      </tbody></table></div>` : ""}
      <h3 class="ha-h">Hotelbuchungsliste${hAusw.nurKlaerung ? " · nur mit Klärungsbedarf" : ""}</h3>
      ${ohne.length ? `<div class="note warn ha-ohne"><b>Übernachtung nötig, aber keine Buchung:</b> ${ohne.map(t => `<button class="link" type="button" data-hatermin="${esc(t.id)}">${fmtDate(t.datum)} ${esc(kName(t.kundeId))}</button>`).join(", ")}</div>` : ""}
      ${zeigen.length ? `<div class="tablebox"><table class="t-hotel ha-liste"><thead><tr><th>Termin / Kunde</th><th>Hotel</th><th>Zeitraum</th><th class="num">Nächte</th><th class="num">Zimmer je Nacht</th><th class="num">Frühstück je Nacht</th><th class="num">Parken je Nacht</th><th class="num">Kosten je Nacht</th><th class="num">Über-/Unterdeckung</th><th>Klärungsbedarf</th></tr></thead><tbody>
        ${zeigen.map(z => `<tr data-habuchung="${esc(z.h.id)}" tabindex="0" class="${z.h.status === "storniert" ? "storno" : ""}">
          <td class="num">${z.t ? fmtDate(z.t.datum) : "–"}<span class="sub">${esc(z.t ? kName(z.t.kundeId) : "")}</span></td>
          <td>${esc(z.h.hotel || "–")}<span class="sub">${esc([z.h.buchungsnr && "Nr. " + z.h.buchungsnr, HOTEL_STATUS[z.h.status]].filter(Boolean).join(" · "))}</span></td>
          <td class="num">${z.h.anreise ? fmtDate(z.h.anreise) : "–"}${z.h.abreise ? "<br>– " + fmtDate(z.h.abreise) : ""}</td>
          <td class="num">${z.k.n ?? "–"}</td><td class="num">${eur(z.k.zimmerNacht)}</td>
          <td class="num">${z.h.fruehstueckInkl ? "inkl." : eur(z.k.frNacht)}</td><td class="num">${eur(z.k.pkNacht)}</td>
          <td class="num"><b>${eur(z.k.proNacht)}</b></td>
          <td class="num ${z.k.deckung === null ? "" : z.k.deckung < 0 ? "neg" : "pos"}">${z.k.deckung === null ? "–" : (z.k.deckung < 0 ? "−" : "+") + fmtEur(Math.abs(z.k.deckung))}</td>
          <td class="ha-kl">${z.g.length ? z.g.map(([s, txt]) => `<span class="chip ${s === "bad" ? "c-over" : s === "warn" ? "c-offen" : "c-geplant"}">${esc(txt)}</span>`).join("") : `<span class="chip c-erledigt">in Ordnung</span>`}</td></tr>`).join("")}
      </tbody></table></div>` : `<div class="empty">${hAusw.nurKlaerung ? "Keine Buchung mit Klärungsbedarf." : "Keine Hotelbuchungen im gewählten Zeitraum."}</div>`}
      <p class="er-hint">Kosten je Nacht = (Zimmerpreis + Frühstück + Parken) ÷ Nächte. Über-/Unterdeckung = Pauschale × Nächte − Kosten. Stornierte Buchungen zählen nicht. Die Trendlinie ist nach Nächten gewichtet; die Fortschreibung setzt sie für die nächsten ${hAusw.art === "jahr" ? "2 Jahre" : hAusw.art === "quartal" ? "4 Quartale" : "6 Monate"} fort.</p>`;
    $("#ha_jahr").innerHTML = `<option value="alle">Alle Jahre</option>${jahre.map(j => `<option value="${j}" ${hAusw.jahr === j ? "selected" : ""}>${j}</option>`).join("")}`;
    box.querySelectorAll("[data-habuchung]").forEach(el => { const f = () => { closeModal(); openHotel(el.dataset.habuchung, null, openHotelAuswertung); }; el.onclick = f; el.onkeydown = e => { if(e.key === "Enter") f(); }; });
    box.querySelectorAll("[data-hatermin]").forEach(el => el.onclick = () => { closeModal(); openTermin(el.dataset.hatermin); });
    hAuswCsv = () => ["Termin;Kunde;Hotel;Buchungs-Nr.;Status;Anreise;Abreise;Nächte;Zimmer gesamt;Frühstück gesamt;Frühstück inkl.;Parken gesamt;Kosten gesamt;Kosten je Nacht;Pauschale gesamt;Über-/Unterdeckung;Klärungsbedarf"].concat(zeilen.map(z => [
      z.t ? fmtDate(z.t.datum) : "", z.t ? kName(z.t.kundeId) : "", z.h.hotel, z.h.buchungsnr, HOTEL_STATUS[z.h.status] || z.h.status, z.h.anreise ? fmtDate(z.h.anreise) : "", z.h.abreise ? fmtDate(z.h.abreise) : "", z.k.n ?? "",
      z.k.zimmer, z.h.fruehstueckInkl ? "" : z.k.fr, z.h.fruehstueckInkl ? "ja" : "", z.k.pk, z.k.gesamt, z.k.proNacht, z.k.pauschale, z.k.deckung, z.g.map(x => x[1]).join(" | ")]
      .map(v => typeof v === "number" ? v.toFixed(2).replace(".", ",") : `"${String(v ?? "").replace(/"/g, '""')}"`).join(";")));
  };
  showModal(`
    <div class="modal-h"><h2>Hotelbuchungen · Klärungsbedarf und Kalkulation</h2><button class="x" type="button" data-close aria-label="Schließen">×</button></div>
    <div class="modal-b">
      <div class="filters ha-filter">
        <label class="ha-f">Zeitraum <select id="ha_jahr"></select></label>
        <span class="seg segf" role="group" aria-label="Diagramm nach">${[["monat","Monat"],["quartal","Quartal"],["jahr","Jahr"]].map(([v,l]) => `<button type="button" data-haart="${v}" aria-pressed="${hAusw.art===v}">${l}</button>`).join("")}</span>
        <label class="ha-f">Übernachtungspauschale <span class="ha-eur"><input id="ha_pausch" inputmode="decimal" value="${esc(fmtEdit(pauschale))}" ${canWrite() ? "" : "disabled"}> € je Nacht</span></label>
        <label class="chk"><input type="checkbox" id="ha_nur" ${hAusw.nurKlaerung ? "checked" : ""}> nur mit Klärungsbedarf</label>
      </div>
      <div id="ha_inhalt"><div class="empty">Wird berechnet …</div></div>
    </div>
    <div class="modal-f"><button class="btn" type="button" id="ha_csv">⤓ Liste als CSV</button><div class="r"><button class="btn" type="button" id="ha_druck">🖨 Drucken / PDF</button><button class="btn primary" type="button" data-close>Schließen</button></div></div>`);
  $("#modalRoot .modal").classList.add("modal-breit", "ha-modal");
  $("#ha_jahr").onchange = e => { hAusw.jahr = e.target.value; zeichnen(); };
  $("#ha_nur").onchange = e => { hAusw.nurKlaerung = e.target.checked; zeichnen(); };
  document.querySelectorAll("[data-haart]").forEach(b => b.onclick = () => { hAusw.art = b.dataset.haart; document.querySelectorAll("[data-haart]").forEach(x => x.setAttribute("aria-pressed", x === b)); zeichnen(); });
  $("#ha_pausch").onchange = async e => { const v = nnum(e.target.value); if(!(v > 0)){ toast("Bitte die Pauschale als Zahl eingeben, z. B. 150,00"); e.target.value = fmtEdit(hotelPauschale()); return; }
    try { await einstellungSpeichern("hotel_pauschale", String(v)); saveSnapshot(); e.target.value = fmtEdit(v); zeichnen(); toast(`Übernachtungspauschale ${fmtEur(v)} gespeichert`); } catch(err){ toast(errText(err)); } };
  $("#ha_csv").onclick = () => csvSpeichern(`Hotelbuchungen_Kalkulation_${todayISO()}.csv`, hAuswCsv());
  $("#ha_druck").onclick = () => { document.body.classList.add("druck-ha"); window.print(); setTimeout(() => document.body.classList.remove("druck-ha"), 500); };
  zeichnen();
}
let hAuswCsv = () => [];

/* ---------- Hotelliste (Reiter „Hotels“) ---------- */
function hotellisteHtml(){
  const kopf = `<div class="sec-h"><h2>Hotelliste</h2><p>Hotels mit Buchungsweg – Auswahl als Hotelpräferenz beim Kunden und im Termin</p>${canWrite() && hotellisteDa ? `<button class="btn small" type="button" id="hotelStammNeu" style="margin-left:auto">+ Hotel</button>` : ""}</div>`;
  if(!hotellisteDa) return kopf + `<div class="empty">${esc(SQL19_TEXT)}</div>`;
  const l = hotelListeSortiert();
  if(!l.length) return kopf + `<div class="empty">Noch keine Hotels eingetragen. Legen Sie Hotels hier an oder direkt im Kundenfenster unter „Hotelpräferenz“ → „+ Neues Hotel anlegen …“.</div>`;
  const kundenJe = id => [...kunden.values()].filter(k => k.hotelId === id).length;
  return kopf + `<div class="tablebox"><table class="t-hotel"><thead><tr><th>Hotel</th><th>Ort</th><th>Buchungsweg</th><th>Telefon</th><th class="num">Kunden</th></tr></thead><tbody>
    ${l.map(h => `<tr data-hstamm="${esc(h.id)}" tabindex="0"><td>${esc(h.name)}<span class="sub">${esc(h.adresse || "")}</span></td><td>${esc(h.ort || "–")}</td><td>${esc(h.buchungsweg || "–")}</td><td>${esc(h.telefon || "–")}</td><td class="num">${kundenJe(h.id) || "–"}</td></tr>`).join("")}
  </tbody></table></div>`;
}
function openHotelStamm(hid){
  const isNew = !hid;
  const h = isNew ? {} : hotelliste.get(hid);
  if(!h) return;
  const dis = canWrite() ? "" : "disabled";
  const kundenMit = isNew ? [] : [...kunden.values()].filter(k => k.hotelId === hid).sort((a,b) => a.name.localeCompare(b.name, "de"));
  openDialog = {type:"hotelstamm", id: hid, stamp: h.stamp};
  showModal(`
    <div class="modal-h"><h2>${isNew ? "Neues Hotel" : esc(h.name)}</h2><button class="x" type="button" data-close aria-label="Schließen">×</button></div>
    <div class="modal-b">
      <div class="note" id="remoteNote" hidden>Dieses Hotel wurde gerade auf einem anderen Gerät geändert.</div>
      <div id="conflictBox" hidden></div>
      <div class="grid">
        ${field("hs_name","Hotel",h.name,"text","required",true)}
        ${field("hs_adr","Straße",h.adresse)}
        ${field("hs_ort","PLZ / Ort",h.ort)}
        ${field("hs_tel","Telefon",h.telefon,"tel")}
        ${field("hs_mail","E-Mail",h.email,"email")}
        <div class="field"><label for="hs_weg">Üblicher Buchungsweg</label><select id="hs_weg" ${dis}>${wegOptionen(h.buchungsweg || "")}</select></div>
        ${field("hs_link","Internetseite / Buchungslink",h.link,"url",'placeholder="https://…"',true)}
        <div class="field wide"><label for="hs_notiz">Notizen (z. B. Firmenrate, Parken, Ansprechpartner)</label><textarea id="hs_notiz" ${dis}>${esc(h.notizen||"")}</textarea></div>
        ${kundenMit.length ? `<div class="field wide hint">Hotelpräferenz von: ${esc(kundenMit.map(k => k.name).join(", "))}</div>` : ""}
      </div>
    </div>
    <div class="modal-f">
      ${!isNew && canWrite() ? `<button class="btn danger" type="button" id="hs_del">Hotel löschen</button>` : ""}
      <div class="r"><button class="btn" type="button" data-close>${canWrite()?"Abbrechen":"Schließen"}</button>${canWrite()?`<button class="btn primary" type="button" id="hs_save">Speichern</button>`:""}</div>
    </div>`);
  const del = $("#hs_del");
  if(del) del.onclick = async () => {
    if(!del.dataset.armed){ del.dataset.armed = "1"; del.textContent = kundenMit.length ? `Wirklich löschen? (bei ${kundenMit.length} Kunde${kundenMit.length === 1 ? "" : "n"} hinterlegt)` : "Wirklich löschen?"; return; }
    const {error} = await sb.from("hotelliste").delete().eq("id", hid);
    if(error){ toast(errText(error)); return; }
    hotelliste.delete(hid);
    for(const k of kunden.values()) if(k.hotelId === hid) k.hotelId = "";
    for(const t of termine.values()) if(t.hotelId === hid) t.hotelId = "";
    saveSnapshot(); render(); closeModal(); toast("Hotel gelöscht");
  };
  const sv = $("#hs_save");
  if(sv) sv.onclick = async (ev, force=false) => {
    const m = {name: $("#hs_name").value.trim(), adresse: $("#hs_adr").value.trim(), ort: $("#hs_ort").value.trim(), telefon: $("#hs_tel").value.trim(),
      email: $("#hs_mail").value.trim(), buchungsweg: $("#hs_weg").value, link: $("#hs_link").value.trim(), notizen: $("#hs_notiz").value.trim()};
    if(!m.name){ toast("Bitte den Namen des Hotels eingeben"); $("#hs_name").focus(); return; }
    sv.disabled = true;
    const res = await saveRow("hotelliste", hid, hotelStammToRow(m), openDialog?.stamp, force);
    sv.disabled = false;
    if(res.error){ toast(istSql19Fehler(res.error) ? SQL19_TEXT : errText(res.error)); return; }
    if(res.conflict){ showConflict(() => sv.onclick(null, true), () => { closeModal(); openHotelStamm(hid); }); return; }
    hotelliste.set(res.row.id, rowToHotelStamm(res.row)); saveSnapshot(); render(); closeModal();
    toast(isNew ? "Hotel angelegt" : "Hotel gespeichert");
  };
}

function renderHotels(tList){
  const heute = todayISO();
  const offen = tList.filter(hotelOffen).sort((a,b) => a.datum.localeCompare(b.datum));
  const liste = [...hotels.values()].filter(h => ui.hfilter === "alle" || (termine.get(h.terminId)?.datum || "") >= heute)
    .sort((a,b) => (termine.get(a.terminId)?.datum || "").localeCompare(termine.get(b.terminId)?.datum || ""));
  const kopf = `<div class="filters">
    <span class="seg segf" role="group" aria-label="Zeitraum">${[["kommend","Kommende Termine"],["alle","Alle"]].map(([v,l]) => `<button type="button" data-hfilter="${v}" aria-pressed="${ui.hfilter===v}">${l}</button>`).join("")}</span>
    <button class="btn" type="button" id="hotelAusw" style="margin-left:auto" title="Liste mit Klärungsbedarf, Kosten je Nacht, Kalkulation zur Übernachtungspauschale und Trend">📊 Klärungsbedarf &amp; Kalkulation</button>
    ${canWrite() ? `<button class="btn primary" type="button" id="hotelNeu">+ Hotelbuchung</button>` : ""}</div>`;
  const offenHtml = offen.length ? `<div class="klist">${offen.map(t => { const n = tageBis(t.datum), faellig = n <= HOTEL_VORLAUF_TAGE;
      const ab = new Date(t.datum + "T12:00:00"); ab.setDate(ab.getDate() - HOTEL_VORLAUF_TAGE);
      return `<div class="trow">
        <div class="when">${fmtDate(t.datum)}<small>in ${n} Tagen</small></div>
        <div class="what"><button class="link" type="button" data-termin="${esc(t.id)}"><b>${esc(kName(t.kundeId))}</b></button><br><span>${esc([t.schulungsart, t.ort].filter(Boolean).join(" · "))}</span></div>
        <div class="todos">${faellig ? `<span class="chip ${n <= 14 ? "c-over" : "c-offen"}">jetzt buchen</span>` : `<span class="chip c-geplant">Erinnerung ab ${fmtDate(ab.toISOString().slice(0,10))}</span>`}${t.hotelErinnert ? `<span class="chip c-erledigt" title="Automatische E-Mail-Erinnerung">✉ versandt ${fmtDate(t.hotelErinnert.slice(0,10))}</span>` : ""}
          <span class="todo"><button type="button" data-hotelmail="${esc(t.id)}" title="Erinnerung per E-Mail">✉ E-Mail</button>${canWrite() ? `<button type="button" data-hotelneu="${esc(t.id)}" title="Hotelbuchung eintragen">+ Buchung</button>` : ""}</span></div>
      </div>`; }).join("")}</div>`
    : `<div class="empty">Keine offenen Hotelbuchungen. Markieren Sie im Termin „Hotelübernachtung erforderlich“, dann erscheint der Termin hier.</div>`;
  const tabelle = liste.length ? `<div class="tablebox"><table class="t-hotel"><thead><tr><th>Termin</th><th>Kunde</th><th>Hotel</th><th>Zeitraum</th><th>Status</th><th>Buchungs-Nr.</th><th>Preis</th><th class="num">je Nacht</th></tr></thead><tbody>
      ${liste.map(h => { const t = termine.get(h.terminId); return `<tr data-hotel="${esc(h.id)}" tabindex="0">
        <td class="num">${t ? fmtDate(t.datum) : "–"}</td><td>${esc(t ? kName(t.kundeId) : "–")}<span class="sub">${esc(t?.schulungsart || "")}</span></td>
        <td>${esc(h.hotel || "–")}<span class="sub">${esc([h.adresse, h.buchungsweg].filter(Boolean).join(" · "))}</span></td>
        <td class="num">${h.anreise ? fmtDate(h.anreise) : "–"}${h.abreise ? " – " + fmtDate(h.abreise) : ""}</td>
        <td>${hotelChip(h.status)}</td><td>${esc(h.buchungsnr || "–")}</td><td class="num">${h.preis !== "" && h.preis != null ? esc(fmtEur(h.preis)) : "–"}</td><td class="num">${(() => { const k = hotelKosten(h); return k.proNacht === null ? "–" : `<span class="${k.deckung < 0 ? "neg" : ""}">${esc(fmtEur(k.proNacht))}</span>`; })()}</td></tr>`; }).join("")}
    </tbody></table></div>` : `<div class="empty">${ui.hfilter === "alle" ? "Noch keine Hotelbuchungen eingetragen." : "Keine Hotelbuchungen für kommende Termine."}</div>`;
  return kopf + `<div class="sec-h"><h2>Hotel noch zu buchen</h2><p>Automatische E-Mail ${HOTEL_VORLAUF_TAGE / 7} Wochen vor dem Termin (täglich morgens)</p></div>${offenHtml}
    <div class="sec-h"><h2>Hotelbuchungen</h2><p>${liste.length} Buchung${liste.length===1?"":"en"}</p></div>${tabelle}
    ${hotellisteHtml()}`;
}

/* ---------- Terminplanung (Numbers) ---------- */
let plan = null;   // {datei, jahr, eintraege:[...], zuordnung:{firma: kundeId|"__neu"|""}, fehlen:[...], ergebnis}
const normName = s => String(s||"").toLowerCase().replace(/[äöüß]/g, c => ({ä:"ae",ö:"oe",ü:"ue",ß:"ss"}[c])).normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
const nameTokens = s => normName(s).split(/[^a-z0-9]+/).filter(w => w.length >= 3);
// Numbers-Firmenname einem Kunden zuordnen: erst exakt, dann über gemeinsame Namensbestandteile
function kundeFinden(name){
  const kompakt = normName(name).replace(/[^a-z0-9]/g, "");
  for(const k of kunden.values()) if(normName(k.name).replace(/[^a-z0-9]/g, "") === kompakt) return k.id;
  const a = new Set(nameTokens(name)); if(!a.size) return "";
  let best = [], bestScore = 0;
  for(const k of kunden.values()){
    const b = nameTokens(k.name); if(!b.length) continue;
    const treffer = b.filter(w => a.has(w) || [...a].some(x => x.length >= 4 && w.length >= 4 && (w.startsWith(x) || x.startsWith(w)))).length; if(!treffer) continue;
    const score = treffer / Math.min(a.size, b.length);
    if(score > bestScore){ bestScore = score; best = [k.id]; } else if(score === bestScore) best.push(k.id);
  }
  return bestScore >= 0.99 && best.length === 1 ? best[0] : "";
}
// CSV (Komma oder Semikolon, Anführungszeichen, Zeilenumbrüche in Zellen)
function csvLesen(text, umbruecheBehalten){
  text = text.replace(/^\ufeff/, "");
  const erste = text.split(/\r?\n/, 1)[0] || "";
  const trenn = (erste.match(/;/g)||[]).length > (erste.match(/,/g)||[]).length ? ";" : ",";
  const zeilen = []; let zeile = [], zelle = "", inQ = false;
  for(let i = 0; i < text.length; i++){
    const c = text[i];
    if(inQ){ if(c === '"'){ if(text[i+1] === '"'){ zelle += '"'; i++; } else inQ = false; } else zelle += c; continue; }
    if(c === '"') inQ = true;
    else if(c === trenn){ zeile.push(zelle); zelle = ""; }
    else if(c === "\n" || c === "\r"){ if(c === "\r" && text[i+1] === "\n") i++; zeile.push(zelle); zeilen.push(zeile); zeile = []; zelle = ""; }
    else zelle += c;
  }
  if(zelle !== "" || zeile.length){ zeile.push(zelle); zeilen.push(zeile); }
  return zeilen.map(z => z.map(x => umbruecheBehalten
    ? x.replace(/\r/g, "").split("\n").map(l => l.replace(/[ \t]+/g, " ").trim()).join("\n").trim()
    : x.replace(/\s+/g, " ").trim()));
}
const MONATE = {jan:1, feb:2, mar:3, "mär":3, mrz:3, apr:4, mai:5, jun:6, jul:7, aug:8, sep:9, okt:10, oct:10, nov:11, dez:12, dec:12};
// Datumstext aus der Tabelle lesen – das Jahr kommt immer aus dem gewählten Planungsjahr
function datumLesen(s, jahr){
  s = String(s||"").trim(); if(!s) return null;
  let tag, mon;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if(m){ tag = +m[3]; mon = +m[2]; }
  else if((m = s.match(/^\s*(\d{1,2})\.\s*([A-Za-zÄäÖöÜü]{3})/)) && MONATE[m[2].toLowerCase()]){ tag = +m[1]; mon = MONATE[m[2].toLowerCase()]; }
  else { const mm = s.match(/\d{1,2}\.(\d{1,2})(?:\.|\b)/), dd = s.match(/^\s*(\d{1,2})\./); if(!mm || !dd) return null; tag = +dd[1]; mon = +mm[1]; }
  const d = new Date(jahr, mon - 1, tag); if(d.getMonth() !== mon - 1) return null;
  const t = s.match(/(\d{1,2})[.:](\d{2})\s*Uhr/) || s.match(/(\d{1,2})()\s*Uhr/);
  const iso = `${jahr}-${String(mon).padStart(2,"0")}-${String(tag).padStart(2,"0")}`;
  const nurDatum = /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\.\d{1,2}\.(\d{2}|\d{4})?)$/.test(s);
  return {datum: iso, uhrzeit: t ? `${String(+t[1]).padStart(2,"0")}:${t[2] || "00"}` : "", abgesagt: /abgesagt|storniert/i.test(s), notiz: nurDatum ? "" : `Aus Numbers-Terminplanung: „${s}“`};
}
const plusTage = (iso, n) => { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; };
// Mehrere Tage in einer Zelle der Terminliste, z. B. „12.–14.03.“, „30.3.–1.4.“, „12./13.03.“, „12. u. 13.3.“, „12.–14. Mär“.
// Liefert die einzelnen Tage (ISO) oder null, wenn die Zelle nur einen Tag nennt.
function tageLesen(s, jahr){
  s = String(s||"").trim();
  const iso = (t, m) => { const d = new Date(jahr, m - 1, t); return d.getMonth() === m - 1 ? `${jahr}-${String(m).padStart(2,"0")}-${String(t).padStart(2,"0")}` : null; };
  const monat = x => /^\d+$/.test(x) ? +x : MONATE[String(x).toLowerCase().slice(0, 3)] || MONATE[String(x).toLowerCase()];
  const MON = "(\\d{1,2}|[A-Za-zÄäÖöÜü]{3,})";
  let m;
  // Von–bis über einen Monatswechsel: 30.3.–1.4.
  if((m = s.match(new RegExp(`^(\\d{1,2})\\.\\s*${MON}\\.?(?:\\s*\\d{2,4})?\\s*(?:[-–—]|bis)\\s*(\\d{1,2})\\.\\s*${MON}`)))){
    const a = iso(+m[1], monat(m[2])), b = iso(+m[3], monat(m[4]));
    if(a && b && b > a){ const tage = []; for(let d = a; d <= b && tage.length < 31; d = plusTage(d, 1)) tage.push(d); return tage; }
  }
  // Von–bis im selben Monat: 12.–14.03.
  if((m = s.match(new RegExp(`^(\\d{1,2})\\.?\\s*(?:[-–—]|bis)\\s*(\\d{1,2})\\.\\s*${MON}`)))){
    const mon = monat(m[3]), a = iso(+m[1], mon), b = iso(+m[2], mon);
    if(a && b && b > a){ const tage = []; for(let d = a; d <= b && tage.length < 31; d = plusTage(d, 1)) tage.push(d); return tage; }
  }
  // Einzelne Tage: 12./13.03., 12. + 13.3., 12. u. 13.3., 12., 13. und 15.3.
  if((m = s.match(new RegExp(`^((?:\\d{1,2}\\.?\\s*(?:\\/|\\+|&|,|u\\.|und)\\s*)+)(\\d{1,2})\\.\\s*${MON}`)))){
    const mon = monat(m[3]); if(!mon) return null;
    const tage = [...m[1].matchAll(/\d{1,2}/g)].map(x => iso(+x[0], mon)).concat(iso(+m[2], mon));
    if(tage.every(Boolean) && tage.length > 1) return [...new Set(tage)].sort();
  }
  return null;
}
const KURS = /^(Fortbildung Gb|Gb[- ]|Sicherung)/i;
function planLesen(text, jahr){
  // Jahreskalender (Monate als Spalten, Tage als Zeilen)?
  const kopf0 = (csvLesen(text.split(/\r?\n/, 1)[0] || "")[0] || []).map(x => x.toLowerCase());
  if(KALENDER_MONATE.filter(m => kopf0.includes(m)).length >= 6) return planLesenKalender(text, jahr);
  const z = csvLesen(text);
  const kopfIdx = z.findIndex(r => /^firma$/i.test(r[0] || ""));
  const kopf = kopfIdx >= 0 ? z[kopfIdx] : [];
  let spalten = kopf.map((h, i) => /termin/i.test(h) ? i : -1).filter(i => i >= 0);
  if(!spalten.length) spalten = [2,3,4,5,6];
  const eintraege = [], uebersprungen = [];
  let firma = "";
  for(const r of z.slice(kopfIdx + 1)){
    const f = r[0] || "";
    if(/^(strober bürotage|eigene firma)/i.test(f)) break;
    if(/^strober-kurse$/i.test(f)){ firma = "Strober-Kurse"; continue; }
    let art = r[1] || "", ort = "";
    if(f && KURS.test(f)){ art = f; ort = /online/i.test(f) ? "online" : ""; }
    else if(f) firma = f;
    const kundeName = f && KURS.test(f) ? "Strober-Kurse" : firma;
    if(!kundeName) continue;
    for(const i of spalten){
      const zelle = r[i]; if(!zelle) continue;
      const d = datumLesen(zelle, jahr), tage = tageLesen(zelle, jahr);
      if(tage){
        const basis = d || {uhrzeit: "", abgesagt: /abgesagt|storniert/i.test(zelle)};
        tage.forEach((datum, i) => eintraege.push({firma: kundeName, art, ort, ...basis, datum, tag: i + 1, tage: tage.length, von: tage[0], bis: tage[tage.length - 1],
          notiz: `Aus Numbers-Terminplanung: „${zelle}“ · mehrtägig ${fmtDate(tage[0])}–${fmtDate(tage[tage.length - 1])}, Tag ${i + 1} von ${tage.length}`}));
        continue;
      }
      if(!d){ uebersprungen.push(`${kundeName} · ${art || "–"} · „${zelle}“`); continue; }
      eintraege.push({firma: kundeName, art, ort, ...d});
    }
  }
  return {eintraege, uebersprungen};
}
/* --- Jahreskalender: je Monat 5 Spalten (Tag, Wochentag, Eintrag 1, Eintrag 2, Randnotiz) --- */
const KALENDER_MONATE = ["januar","februar","märz","april","mai","juni","juli","august","september","oktober","november","dezember"];
// Einträge, die keine Kundentermine sind (Feiertage, Urlaub, Reisen, Eigenes)
const KEIN_TERMIN = /^(neujahr|tag der (arbeit|dt|deutschen)|allerheiligen|heiligabend|\d\.?\s*weih|weihnacht|silvester|\d\.?\s*advent|oster|karfreitag|pfingst|fronleichnam|christi himmelfahrt|muttertag|rosenmontag|karneval|frei\b|ur\s*l\s*aub|urlaub|anreise|anfahrt|rückreise|abreise|abflug|ankunft|trainert|zug$)|musical|gefahrguttage/i;
// Beginn der Terminart innerhalb eines Eintrags
const ART_START = /(?:^|\s)(Begehung|B\.?\s*\d|SCH\b|Sch\b|LaSi|ADR|BP\b|IMDG|Neuerungen|Grundkurs|Gb\b|Prüfungsvorbereitung|Unterweisung|Kurs\b|Führungskräfte|Verpacker|CTU|IATA|Batterien|Vortrag)/;
const ZAEHLER = /\s*\b\d+\s*v\.?\s*\d+\b\.?/;
function zeitLesen(t){
  let m = t.match(/(\d{1,2})(?:[:.](\d{2}))?\s*[–-]\s*\d{1,2}(?:[:.]\d{2})?\s*Uhr/) || t.match(/(\d{1,2})[:.](\d{2})\s*Uhr/) || t.match(/(\d{1,2})()\s*Uhr/);
  return m ? `${String(+m[1]).padStart(2,"0")}:${m[2] || "00"}` : "";
}
function eintragZerlegen(text){
  const zeilen = text.split("\n").map(z => z.trim()).filter(Boolean);
  const voll = zeilen.join(" ");
  if(KURS.test(voll)) return {firma: "Strober-Kurse", art: voll.replace(/\s+/g, " ")};
  const firma = [], art = [];
  for(const z of zeilen){
    if(art.length){ art.push(z); continue; }
    const m = z.match(ART_START);
    if(m){
      const pos = m.index + (m[0].startsWith(" ") ? 1 : 0);
      if(pos === 0 && firma.length){ art.push(z); continue; }
      if(pos > 0){ firma.push(z.slice(0, pos).trim()); art.push(z.slice(pos).trim()); continue; }
    }
    firma.push(z);
  }
  let f = firma.join(" ").replace(/\b\d{5}\b/g, "").replace(/\s+/g, " ").trim(), a = art.join(" · ").replace(/\s+/g, " ").trim();
  const zm = f.match(ZAEHLER); if(zm){ f = f.replace(ZAEHLER, "").trim(); a = [a, `(${zm[0].trim()})`].filter(Boolean).join(" "); }
  // Angaben wie "1 Tag" am Ende des Firmennamens gehören zur Terminart
  const tm = f.match(/\s+(\d+\.?\s*Tag(e)?)$/i); if(tm){ f = f.slice(0, tm.index).trim(); a = [tm[1], a].filter(Boolean).join(" "); }
  return {firma: f.replace(/[.,;:]+$/, ""), art: a};
}
function planLesenKalender(text, jahr){
  const z = csvLesen(text, true);
  const kopf = (z[0] || []).map(x => x.toLowerCase());
  const monate = KALENDER_MONATE.map((m, i) => ({mon: i + 1, basis: kopf.indexOf(m) - 1})).filter(m => m.basis >= 0);
  const roh = [], uebersprungen = [];
  for(const r of z.slice(1)){
    for(const {mon, basis} of monate){
      const tag = parseInt(r[basis], 10);
      if(!tag || String(tag) !== (r[basis] || "").trim()) continue;
      const d = new Date(jahr, mon - 1, tag); if(d.getMonth() !== mon - 1) continue;
      const datum = `${jahr}-${String(mon).padStart(2,"0")}-${String(tag).padStart(2,"0")}`;
      for(const zelle of [r[basis + 2], r[basis + 3]]){        // Randnotiz (basis + 4) bleibt außen vor
        const t = (zelle || "").trim();
        if(!t || t.replace(/\s/g, "").length <= 2) continue;
        if(KEIN_TERMIN.test(t.replace(/\s+/g, " "))) { uebersprungen.push(`${fmtDate(datum)} · ${t.replace(/\s+/g, " ")}`); continue; }
        const {firma, art} = eintragZerlegen(t);
        if(!firma){ uebersprungen.push(`${fmtDate(datum)} · ${t.replace(/\s+/g, " ")}`); continue; }
        roh.push({firma, art, datum, uhrzeit: zeitLesen(t), text: t.replace(/\s+/g, " ")});
      }
    }
  }
  // Mehrtägige Termine (gleicher Eintrag an aufeinanderfolgenden Tagen): jeder Tag wird ein eigener Termin,
  // die Notiz nennt den Zeitraum und den wievielten Tag
  roh.sort((x, y) => x.text.localeCompare(y.text) || x.datum.localeCompare(y.datum));
  const eintraege = [];
  let block = [];
  const blockAbschliessen = () => {
    block.forEach((e, i) => eintraege.push({firma: e.firma, art: e.art, ort: "", datum: e.datum, uhrzeit: e.uhrzeit, abgesagt: false, quelle: "kalender", text: e.text,
      tag: block.length > 1 ? i + 1 : 0, tage: block.length > 1 ? block.length : 0, von: block[0].datum, bis: block.length > 1 ? block[block.length - 1].datum : "",
      notiz: `Aus Numbers-Jahreskalender: „${e.text}“${block.length > 1 ? ` · mehrtägig ${fmtDate(block[0].datum)}–${fmtDate(block[block.length - 1].datum)}, Tag ${i + 1} von ${block.length}` : ""}`}));
    block = [];
  };
  for(const e of roh){
    const letzter = block[block.length - 1];
    if(letzter && letzter.text === e.text && plusTage(letzter.datum, 1) === e.datum){ block.push(e); continue; }
    if(letzter && letzter.text === e.text && letzter.datum === e.datum) continue;   // doppelt am selben Tag
    blockAbschliessen(); block.push(e);
  }
  blockAbschliessen();
  eintraege.sort((x, y) => x.datum.localeCompare(y.datum));
  return {eintraege, uebersprungen};
}

// Neue Kunden beim Import anlegen: eigener Kunde oder Strober und Partner (je Kundenart)
const NEU_OPTIONEN = [["__neu", "➕ neu anlegen: eigener Kunde"], ...Object.entries(STROBER_ART).map(([art, l]) => ["__neu:" + art, "➕ neu anlegen: Strober und Partner · " + l])];
const istNeu = v => typeof v === "string" && v.startsWith("__neu");
const NEU_KUNDE_OPTS = `<optgroup label="Neuen Kunden anlegen">${NEU_OPTIONEN.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</optgroup><optgroup label="Vorhandene Kunden">`;
function neuerKundeRow(firma, wahl){
  const art = wahl.split(":")[1] || "";
  const k = {name: firma, ort: firma.includes(", ") ? firma.split(", ").slice(1).join(", ") : "", auftraggeber: art ? "strober" : "eigen", stroberArt: art, hon: {}, honInd: {}};
  // Standard-Honorarsätze wie beim Anlegen im Kundenfenster
  for(const src of [HON_STANDARD[k.auftraggeber], art ? HON_STANDARD[art] : null]) Object.assign(k.hon, src || {});
  const r = kundeToRow(k);
  for(const key of ["ansprechpartner2","telefon2","mobil2","email2","gb_kunde","kundenarten","lieferantennr","entfernung_km","hotel_id","hotel_buchungsweg"]) delete r[key];   // funktioniert auch vor Erweiterung 08
  return r;
}
function planAuswerten(){
  if(!plan) return;
  const heute = todayISO();
  for(const e of plan.eintraege){
    const kid = plan.zuordnung[e.firma];
    e.kundeId = kid && !istNeu(kid) ? kid : "";
    e.vorhanden = e.kundeId ? [...termine.values()].find(t => t.kundeId === e.kundeId && t.datum === e.datum && (e.quelle === "kalender" || (t.schulungsart||"") === (e.art||""))) : null;
    e.status = !kid ? "fehlt" : e.vorhanden ? "vorhanden" : "neu";
  }
  // Künftige, geplante App-Termine der zugeordneten Kunden im Planungsjahr, die in Numbers nicht (mehr) vorkommen
  const kids = new Set(Object.values(plan.zuordnung).filter(v => v && !istNeu(v)));
  const inNumbers = new Set(plan.eintraege.filter(e => e.kundeId).map(e => e.kundeId + "|" + e.datum));
  plan.fehlen = [...termine.values()].filter(t => kids.has(t.kundeId) && t.status === "geplant" && t.datum >= heute && t.datum.startsWith(String(plan.jahr)) && !inNumbers.has(t.kundeId + "|" + t.datum))
    .sort((a,b) => a.datum.localeCompare(b.datum));
}

function renderPlanung(){
  const link = einstellungen.get("numbers_link") || "";
  const mail = erinnerungMail();
  const dis = canWrite() ? "" : "disabled";
  const jahrJetzt = new Date().getFullYear();
  let vorschau = "";
  if(plan){
    planAuswerten();
    const firmen = [...new Set(plan.eintraege.map(e => e.firma))].sort((a,b) => a.localeCompare(b, "de"));
    const kOpts = sel => [...kunden.values()].sort((a,b) => a.name.localeCompare(b.name,"de")).map(k => `<option value="${esc(k.id)}" ${sel===k.id?"selected":""}>${esc(k.name)}</option>`).join("");
    const n = s => plan.eintraege.filter(e => e.status === s).length;
    const offeneZuordnung = firmen.filter(f => !plan.zuordnung[f]).length;
    vorschau = `<div class="plan-res">
      <div class="plan-sum"><span class="chip c-erledigt">${n("neu")} neu</span><span class="chip c-geplant">${n("vorhanden")} schon vorhanden</span>${n("fehlt") ? `<span class="chip c-over">${n("fehlt")} ohne Kundenzuordnung</span>` : ""}${plan.uebersprungen.length ? `<span class="chip c-entfaellt">${plan.uebersprungen.length} ohne Datum übersprungen</span>` : ""}<span class="sub-l">Datei: ${esc(plan.datei)} · Jahr ${plan.jahr}</span></div>
      <h3>1. Kunden zuordnen ${offeneZuordnung ? `<span class="chip c-over">${offeneZuordnung} offen</span>` : `<span class="chip c-erledigt">alle zugeordnet</span>`}</h3>
      <div class="tablebox"><table class="t-plan"><thead><tr><th>Firma in Numbers</th><th>Kunde in der App</th><th>Termine</th></tr></thead><tbody>
        ${firmen.map(f => `<tr><td>${esc(f)}</td><td><select data-zuord="${esc(f)}" ${dis}><option value="">– nicht übernehmen –</option>${NEU_OPTIONEN.map(([v, l]) => `<option value="${v}" ${plan.zuordnung[f]===v?"selected":""}>${l}</option>`).join("")}${kOpts(plan.zuordnung[f])}</select></td><td class="num">${plan.eintraege.filter(e => e.firma === f).length}</td></tr>`).join("")}
      </tbody></table></div>
      <h3>2. Termine prüfen</h3>
      <div class="tablebox plan-scroll"><table class="t-plan"><thead><tr><th>Datum</th><th>Firma</th><th>Art</th><th>Status</th></tr></thead><tbody>
        ${plan.eintraege.slice().sort((a,b) => a.datum.localeCompare(b.datum)).map(e => `<tr><td class="num">${fmtDate(e.datum)}${e.uhrzeit ? `<span class="sub">${e.uhrzeit} Uhr</span>` : ""}</td><td>${esc(e.firma)}</td><td>${esc(e.art || "–")}${e.tage ? ` <span class="chip c-geplant" title="Mehrtägig ${fmtDate(e.von)}–${fmtDate(e.bis)}">Tag ${e.tag} von ${e.tage}</span>` : ""}${e.abgesagt ? ` <span class="chip c-abgesagt">abgesagt</span>` : ""}</td>
          <td>${e.status === "neu" ? `<span class="chip c-erledigt">neu</span>` : e.status === "vorhanden" ? `<span class="chip c-geplant">vorhanden</span>` : `<span class="chip c-over">Kunde fehlt</span>`}</td></tr>`).join("")}
      </tbody></table></div>
      ${plan.fehlen.length ? `<h3>3. In der App, aber nicht (mehr) in Numbers <span class="chip c-offen">${plan.fehlen.length}</span></h3>
        <p class="er-hint">Künftige, geplante Termine der zugeordneten Kunden im Jahr ${plan.jahr}, die in der Datei nicht vorkommen – z. B. weil der Termin in Numbers verschoben wurde.</p>
        <div class="klist">${plan.fehlen.map(t => `<label class="trow plan-fehlt"><input type="checkbox" data-absagen="${esc(t.id)}" ${dis}><span class="when">${fmtDate(t.datum)}</span><span class="what"><b>${esc(kName(t.kundeId))}</b><br><span>${esc(t.schulungsart || "")}</span></span></label>`).join("")}</div>
        ${canWrite() ? `<div class="tn-actions"><button class="btn small" type="button" id="np_absagen">Ausgewählte als „abgesagt“ markieren</button></div>` : ""}` : ""}
      <div class="tn-actions plan-go">
        ${canWrite() ? `<button class="btn primary" type="button" id="np_import" ${n("neu") || firmen.some(f => istNeu(plan.zuordnung[f])) ? "" : "disabled"}>${n("neu") + plan.eintraege.filter(e => e.status === "fehlt" && istNeu(plan.zuordnung[e.firma])).length} Termine übernehmen</button>` : ""}
        <button class="btn" type="button" id="np_ics_plan">📅 Kalenderdatei für diese ${plan.eintraege.filter(e => e.status !== "fehlt").length} Termine</button>
        <button class="btn" type="button" id="np_verwerfen">Vorschau schließen</button>
      </div>
      ${plan.uebersprungen.length ? `<details class="plan-skip"><summary>${plan.uebersprungen.length} Einträge ohne Datum übersprungen</summary><ul>${plan.uebersprungen.map(x => `<li>${esc(x)}</li>`).join("")}</ul></details>` : ""}
    </div>`;
  }
  return `
  <section class="card">
    <h2>📊 Numbers-Tabelle „Terminplanung“</h2>
    ${link ? `<p><a class="btn primary" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Tabelle öffnen</a></p>
      <p class="er-hint">Öffnet Ihre Tabelle über den iCloud-Freigabelink. Ob sie dort nur angesehen oder auch bearbeitet werden kann, legen Sie in Numbers unter <b>Zusammenarbeit verwalten → Berechtigung</b> fest. Bei „Änderungen möglich“ kann jeder mit dem Link bearbeiten – den Link daher nicht weitergeben.</p>`
      : `<p class="er-hint">Noch kein Link hinterlegt. So erhalten Sie ihn: Numbers → Tabelle öffnen → <b>Zusammenarbeit</b> (Symbol oben) → Zugriff „Jeder mit dem Link“ (oder gezielt eingeladene Personen), Berechtigung <b>„Änderungen möglich“</b> oder „Nur ansehen“ → <b>Link kopieren</b>. Dann unten einfügen.</p>`}
  </section>
  <section class="card">
    <h2>🔄 Termine aus Numbers übernehmen</h2>
    <ol class="plan-steps">
      <li>In Numbers: <b>Ablage → Exportieren → CSV …</b> → <b>Weiter</b> → Speichern. Numbers erstellt je Tabellenblatt eine Datei, z. B. „Termin 2027-Tabelle 1.csv“. Eingelesen werden die Terminliste (Firma, 1.–5. Termin) <b>und</b> der Jahreskalender (Monate als Spalten, Tage als Zeilen).</li>
      <li>Hier das Planungsjahr wählen und die Datei des passenden Blatts auswählen.</li>
      <li>Vorschau prüfen, Kunden zuordnen und übernehmen. Bereits vorhandene Termine werden nicht doppelt angelegt.</li>
    </ol>
    <div class="filters">
      <select id="np_jahr" aria-label="Planungsjahr">${[jahrJetzt - 1, jahrJetzt, jahrJetzt + 1, jahrJetzt + 2].map(j => `<option ${(plan?.jahr || jahrJetzt) === j ? "selected" : ""}>${j}</option>`).join("")}</select>
      <label class="btn" for="np_file">📄 CSV-Datei auswählen</label><input id="np_file" type="file" accept=".csv,text/csv" hidden>
    </div>
    ${vorschau}
  </section>
  <section class="card">
    <h2>📅 Apple-Kalender aktualisieren</h2>
    <p class="er-hint">Erstellt eine Kalenderdatei mit allen Terminen (Titel: Firma – Schulungsart). Beim Öffnen fragt der Kalender, in welchen Kalender sie übernommen werden sollen – bitte einen eigenen Kalender wie „Firma“ wählen, keinen abonnierten (z. B. Feiertage). Danach lassen sich die Einträge im Kalender ganz normal bearbeiten. Wiederholtes Übernehmen aktualisiert die Einträge, statt sie zu verdoppeln – Änderungen, die Sie im Kalender an diesen Einträgen gemacht haben, werden dabei überschrieben. Abgesagte Termine werden als abgesagt markiert.</p>
    <div class="tn-actions">
      <button class="btn" type="button" id="np_ics_kuenftig">Alle künftigen Termine</button>
      <button class="btn" type="button" id="np_ics_jahr">Alle Termine ${jahrJetzt}</button>
    </div>
  </section>
  ${nativ ? nativ.einstellungenHtml() : ""}
  <section class="card">
    <h2>⚙️ Einstellungen</h2>
    <div class="grid">
      <div class="field wide"><label for="np_link">Link zur Numbers-Tabelle (iCloud)</label><input id="np_link" type="url" placeholder="https://www.icloud.com/numbers/…" value="${esc(link)}" ${dis}></div>
      <div class="field wide"><label for="np_mail">E-Mail-Adresse für Erinnerungen (Bericht, Hotel)</label><input id="np_mail" type="email" placeholder="name@firma.de" value="${esc(mail)}" ${dis}></div>
      <div class="field wide"><label for="np_absender">Absender der automatischen E-Mails (optional, erst nach Domain-Bestätigung in Resend)</label><input id="np_absender" type="text" placeholder="Kundendatenbank &lt;erinnerung@ihre-domain.de&gt;" value="${esc(einstellungen.get("mail_absender") || "")}" ${dis}></div>
    </div>
    ${canWrite() ? `<div class="tn-actions"><button class="btn primary" type="button" id="np_save">Einstellungen speichern</button></div>` : ""}
    <p class="er-hint">Die Einstellungen werden geschützt in Ihrer Datenbank gespeichert und gelten auf allen Geräten.</p>
  </section>`;
}

async function einstellungSpeichern(schluessel, wert){
  const {data, error} = await sb.from("einstellungen").upsert({schluessel, wert}).select();
  if(error) throw error;
  if(data?.[0]) einstellungen.set(data[0].schluessel, data[0].wert);
}

function bindPlanung(){
  if(nativ) nativ.einstellungenBinden();
  const sv = $("#np_save");
  if(sv) sv.onclick = async () => {
    const link = $("#np_link").value.trim(), mail = $("#np_mail").value.trim();
    if(link && !/^https:\/\//i.test(link)){ toast("Der Link muss mit https:// beginnen"); $("#np_link").focus(); return; }
    if(mail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)){ toast("Bitte eine gültige E-Mail-Adresse eingeben"); $("#np_mail").focus(); return; }
    sv.disabled = true;
    const absender = $("#np_absender").value.trim();
    if(absender && !/@[^@\s]+\.[^@\s>]+/.test(absender)){ toast("Der Absender muss eine E-Mail-Adresse enthalten"); $("#np_absender").focus(); sv.disabled = false; return; }
    try { await einstellungSpeichern("numbers_link", link); await einstellungSpeichern("erinnerung_mail", mail); await einstellungSpeichern("mail_absender", absender); saveSnapshot(); render(); toast("Einstellungen gespeichert"); }
    catch(e){ sv.disabled = false; toast(/einstellungen/.test(e?.message||"") ? "Die Datenbank ist noch nicht erweitert (SQL-Schritt fehlt)." : errText(e)); }
  };
  const jahrSel = $("#np_jahr");
  if(jahrSel) jahrSel.onchange = () => { if(plan){ plan.jahr = +jahrSel.value; const neu = planLesen(plan.text, plan.jahr); plan.eintraege = neu.eintraege; plan.uebersprungen = neu.uebersprungen; render(); } };
  const file = $("#np_file");
  if(file) file.onchange = async () => {
    const f = file.files?.[0]; if(!f) return;
    const text = await f.text();
    const jahrDatei = (f.name.match(/20\d{2}/) || [])[0];
    const jahr = jahrDatei ? +jahrDatei : +($("#np_jahr")?.value || new Date().getFullYear());
    const {eintraege, uebersprungen} = planLesen(text, jahr);
    if(!eintraege.length){ toast("In der Datei wurden keine Termine gefunden. Bitte die CSV-Datei eines Jahresblatts wählen."); return; }
    const zuordnung = {};
    for(const firma of new Set(eintraege.map(e => e.firma))) zuordnung[firma] = kundeFinden(firma);
    plan = {datei: f.name, text, jahr, eintraege, uebersprungen, zuordnung};
    render(); toast(`${eintraege.length} Termine gelesen`);
  };
  document.querySelectorAll("[data-zuord]").forEach(s => s.onchange = () => { plan.zuordnung[s.dataset.zuord] = s.value; render(); });
  const vw = $("#np_verwerfen"); if(vw) vw.onclick = () => { plan = null; render(); };
  const imp = $("#np_import"); if(imp) imp.onclick = () => planUebernehmen(imp);
  const abs = $("#np_absagen");
  if(abs) abs.onclick = async () => {
    const ids = [...document.querySelectorAll("[data-absagen]:checked")].map(c => c.dataset.absagen);
    if(!ids.length){ toast("Bitte zuerst Termine auswählen"); return; }
    abs.disabled = true;
    const {data, error} = await sb.from("termine").update({status: "abgesagt"}).in("id", ids).select();
    abs.disabled = false;
    if(error){ toast(errText(error)); return; }
    (data||[]).forEach(applyTermin); saveSnapshot(); render(); toast(`${ids.length} Termin(e) als abgesagt markiert`);
  };
  const icsPlan = $("#np_ics_plan");
  if(icsPlan) icsPlan.onclick = () => {
    const liste = plan.eintraege.filter(e => e.status !== "fehlt").map(e => e.vorhanden || {id: `plan-${e.kundeId}-${e.datum}-${normName(e.art).replace(/[^a-z0-9]/g, "")}`, kundeId: e.kundeId, datum: e.datum, uhrzeit: e.uhrzeit, ort: e.ort, schulungsart: e.art, status: e.abgesagt ? "abgesagt" : "geplant"});
    kalenderVieleTermine(liste, `Termine_${plan.jahr}`);
  };
  const icsK = $("#np_ics_kuenftig"); if(icsK) icsK.onclick = () => kalenderVieleTermine([...termine.values()].filter(t => t.datum >= todayISO()), "Termine_kuenftig");
  const icsJ = $("#np_ics_jahr"); if(icsJ) icsJ.onclick = () => { const j = String(new Date().getFullYear()); kalenderVieleTermine([...termine.values()].filter(t => (t.datum||"").startsWith(j)), `Termine_${j}`); };
}

async function planUebernehmen(btn){
  if(!plan || !canWrite()) return;
  btn.disabled = true;
  try {
    // 1) neue Kunden anlegen
    const neueFirmen = Object.entries(plan.zuordnung).filter(([, v]) => istNeu(v)).map(([f]) => f);
    if(neueFirmen.length){
      const {data, error} = await sb.from("kunden").insert(neueFirmen.map(f => neuerKundeRow(f, plan.zuordnung[f]))).select();
      if(error) throw error;
      for(const r of data){ applyKunde(r); const f = neueFirmen.find(x => x === r.name); if(f) plan.zuordnung[f] = r.id; }
    }
    planAuswerten();
    // 2) neue Termine anlegen (vergangene als erledigt, künftige als geplant)
    const heute = todayISO();
    const rows = plan.eintraege.filter(e => e.status === "neu").map(e => {
      const fertig = !e.abgesagt && e.datum < heute, st = fertig ? "erledigt" : "offen";
      return {kunde_id: e.kundeId, datum: e.datum, uhrzeit: e.uhrzeit || "", ort: e.ort || "", schulungsart: e.art || "",
        status: e.abgesagt ? "abgesagt" : fertig ? "durchgefuehrt" : "geplant",
        bericht_status: st, besch_status: st, rechnung_status: st, univelop_status: fertig ? "erledigt" : "offen",
        notizen: [e.notiz, fertig ? "Import: Bericht, Bescheinigungen und Rechnung als erledigt übernommen." : ""].filter(Boolean).join(" ")};
    });
    let angelegt = 0;
    for(let i = 0; i < rows.length; i += 200){
      const {data, error} = await sb.from("termine").insert(rows.slice(i, i + 200)).select();
      if(error) throw error;
      (data||[]).forEach(applyTermin); angelegt += (data||[]).length;
    }
    saveSnapshot(); render();
    toast(`${angelegt} Termine übernommen${neueFirmen.length ? `, ${neueFirmen.length} Kunden angelegt` : ""}`);
  } catch(e){ btn.disabled = false; toast(errText(e)); }
}

/* ---------- Kalenderdateien (.ics) ---------- */
const icsText = v => String(v||"").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const icsFalten = z => { const out = []; let rest = z; while(rest.length > 74){ out.push(rest.slice(0, 74)); rest = " " + rest.slice(74); } out.push(rest); return out.join("\r\n"); };
const icsDatum = iso => iso.replace(/-/g, "");
function icsBauen(ereignisse, kalenderName){
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const pad = n => String(n).padStart(2, "0");
  // Bewusst ohne METHOD (PUBLISH/REQUEST), ohne Kalendernamen und ohne Organisator: Die Datei wird dann als
  // gewöhnlicher Import behandelt. Mit METHOD:PUBLISH und X-WR-CALNAME legt der Kalender die Einträge als
  // „veröffentlicht“ bzw. abonniert an – sie lassen sich danach nicht mehr bearbeiten.
  const zeilen = ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Kundendatenbank Schulungen//DE","CALSCALE:GREGORIAN"];
  for(const e of ereignisse){
    zeilen.push("BEGIN:VEVENT", `UID:${e.uid}@kundendatenbank`, `DTSTAMP:${stamp}`, `CREATED:${stamp}`, `LAST-MODIFIED:${stamp}`, "SEQUENCE:0", "CLASS:PUBLIC", "TRANSP:OPAQUE");
    if(e.zeit){
      const [h, m] = e.zeit.split(":").map(Number);
      const ende = new Date(e.datum + "T00:00:00"); ende.setHours(h, (m||0) + (e.dauerMin || 60));
      zeilen.push(`DTSTART:${icsDatum(e.datum)}T${pad(h)}${pad(m||0)}00`, `DTEND:${ende.getFullYear()}${pad(ende.getMonth()+1)}${pad(ende.getDate())}T${pad(ende.getHours())}${pad(ende.getMinutes())}00`);
    } else {
      const n = new Date(e.datum + "T12:00:00"); n.setDate(n.getDate() + 1);
      zeilen.push(`DTSTART;VALUE=DATE:${icsDatum(e.datum)}`, `DTEND;VALUE=DATE:${icsDatum(n.toISOString().slice(0,10))}`);
    }
    zeilen.push(`SUMMARY:${icsText(e.titel)}`);
    if(e.ort) zeilen.push(`LOCATION:${icsText(e.ort)}`);
    if(e.notiz) zeilen.push(`DESCRIPTION:${icsText(e.notiz)}`);
    if(e.abgesagt) zeilen.push("STATUS:CANCELLED");
    if(e.alarm) zeilen.push("BEGIN:VALARM","ACTION:DISPLAY",`DESCRIPTION:${icsText(e.titel)}`,"TRIGGER:PT0M","END:VALARM");
    zeilen.push("END:VEVENT");
  }
  zeilen.push("END:VCALENDAR");
  return zeilen.map(icsFalten).join("\r\n") + "\r\n";
}
async function icsTeilen(name, ics, titel){
  if(nativ) return nativ.dateiTeilen(name, ics, titel);
  const file = new File([ics], name, {type:"text/calendar"});
  // iPhone/iPad: Teilen-Menü (Kalender oder "In Dateien sichern") – die App bleibt dabei geöffnet
  if(navigator.canShare && navigator.canShare({files:[file]}) && /iPhone|iPad|Macintosh/.test(navigator.userAgent) && "ontouchend" in document){
    try { await navigator.share({files:[file], title:titel}); return; } catch(e){ if(e.name === "AbortError") return; }
  }
  // Mac/PC: Datei herunterladen, Doppelklick öffnet den Kalender
  const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  toast("Kalenderdatei erstellt – Datei öffnen, um sie in den Kalender zu übernehmen");
}
async function kalenderVieleTermine(liste, name){
  liste = liste.filter(t => t && t.datum && t.kundeId);
  if(!liste.length){ toast("Keine Termine für die Kalenderdatei gefunden"); return; }
  const app = location.origin + location.pathname;
  const ereignisse = liste.map(t => ({
    uid: t.id, datum: t.datum, zeit: t.uhrzeit || "", dauerMin: 60,
    titel: `${kName(t.kundeId)}${t.schulungsart ? " – " + t.schulungsart : ""}`,
    ort: t.ort || kunden.get(t.kundeId)?.ort || "",
    notiz: [`Kunde: ${kName(t.kundeId)}`, t.schulungsart ? `Schulungsart: ${t.schulungsart}` : "", t.teilnehmer ? `Teilnehmer: ${t.teilnehmer}` : "", `Kundendatenbank: ${app}`].filter(Boolean).join("\n"),
    abgesagt: t.status === "abgesagt"
  }));
  await icsTeilen(`${dateiName(name)}.ics`, icsBauen(ereignisse), name);
}

/* ---------- E-Mails aus dem Postfach (automatischer Abruf, Erweiterung 10) ---------- */
// Werden alle 10 Minuten von der Supabase-Funktion "mail-abruf" aus dem Postfach gelesen,
// nach den Kriterien gefiltert und dem Kunden zugeordnet. Hier: Anzeige, Zuordnung,
// Machbarkeit der Wunschtermine und Termin anlegen.
const MAIL_TAGE = 60;   // erledigte E-Mails so lange in der App anzeigen
// Liegt die E-Mail im Postfach nicht mehr im abgerufenen Ordner (im E-Mail-Programm verschoben)?
const imAnderenOrdner = e => !!e.ordner && e.ordner !== ((einstellungen.has("mail_ordner") && einstellungen.get("mail_ordner")) || "INBOX");
function rowToEmail(r){ return {id:r.id, messageId:r.message_id||"", ordner:r.ordner||"", datum:r.datum||"", von:r.von_email||"", vonName:r.von_name||"", an:r.an||"",
  betreff:r.betreff||"", auszug:r.auszug||"", kundeId:r.kunde_id||"", zuordnung:r.zuordnung||"", kategorie:r.kategorie||"allgemein",
  stichworte:r.stichworte||"", wuensche:Array.isArray(r.terminwuensche) ? r.terminwuensche : [], status:r.status||"offen",
  erledigtAm:r.erledigt_am||"", terminId:r.termin_id||"", postfach:r.postfach||"", loeschFehler:r.loesch_fehler||"", postfachAktion:r.postfach_aktion||"", archiviertAm:r.archiviert_am||"",
  bearbeitetVon: r.bearbeitet_von ?? null, bearbeitetAm: r.bearbeitet_am || "", markierung: r.markierung ?? "", stamp:r.geaendert_am}; }
// Wer hat die E-Mail bearbeitet (Erweiterung 16). Im Postfach als farbige Markierung, die Apple Mail zeigt;
// „mail-abruf“ gleicht sie in beide Richtungen ab.
const BEARBEITER = {beatrix: {name: "Beatrix Franz", farbe: "Grün"}, juergen: {name: "Jürgen Franz", farbe: "Orange"}};
const BEARBEITER_KEY = "kdb_bearbeiter_v1";
const bearbeiterMerken = v => { try { if(v) localStorage.setItem(BEARBEITER_KEY, v); } catch(e){} };
const bearbeiterGemerkt = () => { try { const v = localStorage.getItem(BEARBEITER_KEY) || ""; return BEARBEITER[v] ? v : ""; } catch(e){ return ""; } };
const bearbeiterDa = () => [...emails.values()].some(e => e.bearbeitetVon !== null);
const bearbeiterText = e => e.bearbeitetVon && BEARBEITER[e.bearbeitetVon] ? `${BEARBEITER[e.bearbeitetVon].name}${e.bearbeitetAm ? " am " + fmtZeit(e.bearbeitetAm) : ""}` : "";
// Wird eine E-Mail bearbeitet (erledigt, Termin, archiviert) und ist noch niemand eingetragen:
// die auf diesem Gerät zuletzt gewählte Person übernehmen
const bearbeiterAuto = e => (e && e.bearbeitetVon === "" && bearbeiterGemerkt()) ? {bearbeitet_von: bearbeiterGemerkt(), bearbeitet_am: new Date().toISOString()} : {};
// Gelöscht (Status „loeschen“): wartet darauf, dass „mail-abruf“ sie im Postfach in den Papierkorb verschiebt
const erledigteEmails = () => [...emails.values()].filter(e => e.status === "erledigt" || e.status === "ignoriert");
const geloeschteEmails = () => [...emails.values()].filter(e => e.status === "loeschen");
let mailWahl = new Set();   // in der Übersicht markierte E-Mails
const offeneEmails = () => [...emails.values()].filter(e => e.status === "offen");
const emailsVon = kid => [...emails.values()].filter(e => e.kundeId === kid && e.status === "offen").sort((a,b) => b.datum.localeCompare(a.datum));
const fmtZeit = iso => { if(!iso) return "–"; const d = new Date(iso); return isNaN(d) ? "–" : d.toLocaleString("de-DE", {day:"2-digit", month:"2-digit", year:"numeric", hour:"2-digit", minute:"2-digit"}); };
const WT = ["So","Mo","Di","Mi","Do","Fr","Sa"];
const isoPlus = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0,10); };
const wtag = iso => new Date(iso + "T12:00:00Z").getUTCDay();
const fmtTag = iso => `${WT[wtag(iso)]} ${fmtDate(iso)}`;

// Feiertage: bundesweit (nicht machbar) und in einzelnen Bundesländern (Hinweis)
const feiertagCache = new Map();
function feiertage(j){
  if(feiertagCache.has(j)) return feiertagCache.get(j);
  const a = j % 19, b = Math.floor(j / 100), c = j % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const ostern = `${j}-${String(Math.floor((h + l - 7 * m + 114) / 31)).padStart(2,"0")}-${String(((h + l - 7 * m + 114) % 31) + 1).padStart(2,"0")}`;
  const ft = new Map([
    [`${j}-01-01`, {name:"Neujahr"}], [isoPlus(ostern, -2), {name:"Karfreitag"}], [isoPlus(ostern, 1), {name:"Ostermontag"}],
    [`${j}-05-01`, {name:"Tag der Arbeit"}], [isoPlus(ostern, 39), {name:"Christi Himmelfahrt"}], [isoPlus(ostern, 50), {name:"Pfingstmontag"}],
    [`${j}-10-03`, {name:"Tag der Deutschen Einheit"}], [`${j}-12-25`, {name:"1. Weihnachtstag"}], [`${j}-12-26`, {name:"2. Weihnachtstag"}],
    [`${j}-01-06`, {name:"Heilige Drei Könige", regional:true}], [isoPlus(ostern, 60), {name:"Fronleichnam", regional:true}],
    [`${j}-10-31`, {name:"Reformationstag", regional:true}], [`${j}-11-01`, {name:"Allerheiligen", regional:true}]
  ]);
  feiertagCache.set(j, ft); return ft;
}
const feiertag = iso => feiertage(+iso.slice(0,4)).get(iso) || null;
// Belegt = geplanter oder durchgeführter Termin, den Jürgen Franz selbst hält (Trainer leer)
const belegtAm = iso => [...termine.values()].filter(t => t.datum === iso && t.status !== "abgesagt" && !t.trainer);
const terminKurz = t => `${kName(t.kundeId)}${t.schulungsart ? " – " + t.schulungsart : ""}`;
function tagPruefen(iso){
  const w = wtag(iso), ft = feiertag(iso);
  const p = {iso, belegt: belegtAm(iso), wochenende: w === 0 || w === 6, feiertag: ft, vortag: belegtAm(isoPlus(iso, -1)), folgetag: belegtAm(isoPlus(iso, 1))};
  p.werktag = !p.wochenende && !(ft && !ft.regional);
  p.frei = p.werktag && !p.belegt.length;
  return p;
}
// Freie Werktage in der Nähe eines Datums (nächste zuerst, nichts in der Vergangenheit)
function freieTage(um, n, nurDanach){
  const heute = todayISO(), out = [];
  for(let i = 0; i <= 30 && out.length < n; i++){
    for(const s of nurDanach || i === 0 ? [i] : [i, -i]){
      const d = isoPlus(um, s);
      if(d > heute && tagPruefen(d).frei && !out.includes(d)) out.push(d);
      if(out.length >= n) break;
    }
  }
  return out.sort();
}
const AMPEL = {gruen:["c-erledigt","🟢 machbar"], gelb:["c-offen","🟡 mit Einschränkung"], rot:["c-over","🔴 nicht frei"], grau:["c-entfaellt","⚪ vergangen"]};
function machbarkeit(w){
  const heute = todayISO();
  if(!w?.von || (w.bis || w.von) < heute) return {ampel:"grau", text:"Der Wunschtermin liegt in der Vergangenheit.", vorschlaege:[]};
  const von = w.von < heute ? heute : w.von, bis = w.bis || w.von;
  if(w.art === "tag" || von === bis){
    const p = tagPruefen(von);
    if(p.belegt.length) return {ampel:"rot", text:`Belegt: ${p.belegt.map(terminKurz).join(", ")}`, vorschlaege: freieTage(von, 3)};
    if(p.feiertag && !p.feiertag.regional) return {ampel:"rot", text:`Feiertag: ${p.feiertag.name}`, vorschlaege: freieTage(von, 3)};
    const h = [];
    if(p.wochenende) h.push(wtag(von) === 6 ? "Samstag" : "Sonntag");
    if(p.feiertag) h.push(`${p.feiertag.name} (Feiertag in einigen Bundesländern)`);
    if(p.vortag.length) h.push(`Vortag belegt: ${p.vortag.map(terminKurz).join(", ")}`);
    if(p.folgetag.length) h.push(`Folgetag belegt: ${p.folgetag.map(terminKurz).join(", ")}`);
    return h.length ? {ampel:"gelb", text: h.join(" · "), vorschlaege: p.wochenende ? freieTage(von, 3) : []} : {ampel:"gruen", text:"Der Tag ist frei.", vorschlaege:[]};
  }
  const tage = []; for(let d = von; d <= bis && tage.length < 62; d = isoPlus(d, 1)) tage.push(tagPruefen(d));
  const werktage = tage.filter(p => p.werktag), frei = werktage.filter(p => p.frei), belegt = werktage.filter(p => p.belegt.length);
  const liste = ps => ps.slice(0, 6).map(p => fmtTag(p.iso)).join(", ") + (ps.length > 6 ? " …" : "");
  if(!werktage.length) return {ampel:"gelb", text:"Im Zeitraum liegen keine Werktage.", vorschlaege: freieTage(isoPlus(bis, 1), 3, true)};
  // Konkreter mehrtägiger Termin (z. B. 12.–14.03.): alle Tage werden gebraucht
  if(w.art === "zeitraum" && werktage.length <= 5){
    if(!belegt.length) return {ampel:"gruen", text: werktage.length === 1 ? "Der Werktag ist frei." : `Alle ${werktage.length} Werktage sind frei.`, vorschlaege:[]};
    if(frei.length) return {ampel:"gelb", text:`Frei: ${liste(frei)} · belegt: ${belegt.map(p => `${fmtTag(p.iso)} (${p.belegt.map(terminKurz).join(", ")})`).join(", ")}`, vorschlaege: frei.map(p => p.iso)};
    return {ampel:"rot", text:`Alle Tage belegt: ${belegt.map(p => `${fmtTag(p.iso)} (${p.belegt.map(terminKurz).join(", ")})`).join(", ")}`, vorschlaege: freieTage(isoPlus(bis, 1), 3, true)};
  }
  // Flexibler Wunschzeitraum (Kalenderwoche, Monat): mindestens ein freier Werktag genügt
  if(!frei.length) return {ampel:"rot", text:`Kein freier Werktag (${belegt.length} belegt).`, vorschlaege: freieTage(isoPlus(bis, 1), 3, true)};
  return {ampel: frei.length >= 2 ? "gruen" : "gelb", text:`${frei.length} von ${werktage.length} Werktagen frei.`, vorschlaege: frei.slice(0, 5).map(p => p.iso)};
}
const wunschText = w => w.art === "woche" ? `${w.kw || "Kalenderwoche"} (${fmtDate(w.von)} – ${fmtDate(w.bis)})` : w.art === "monat" ? (w.monat || `${fmtDate(w.von)} – ${fmtDate(w.bis)}`)
  : w.von === w.bis ? fmtTag(w.von) : `${fmtTag(w.von)} – ${fmtTag(w.bis)}`;
function wunschZeile(e, w){
  const m = machbarkeit(w), [cls, label] = AMPEL[m.ampel];
  const knopf = d => canWrite() ? `<button class="btn small" type="button" data-mail-termin="${esc(e.id)}" data-datum="${d}" title="Termin an diesem Tag anlegen">${esc(fmtTag(d))}</button>` : `<span class="chip c-geplant">${esc(fmtTag(d))}</span>`;
  const direkt = m.ampel !== "rot" && m.ampel !== "grau" && (w.art === "tag" || w.von === w.bis || w.art === "zeitraum") && canWrite()
    ? `<button class="btn small primary" type="button" data-mail-termin="${esc(e.id)}" data-datum="${w.von < todayISO() ? todayISO() : w.von}">+ Termin</button>` : "";
  return `<div class="wunsch"><span class="chip ${cls}">${label}</span><b>${esc(wunschText(w))}</b>${direkt}
    <span class="wunsch-t">${esc(m.text)}</span>
    ${m.vorschlaege.length ? `<span class="vorschl"><span class="sub-l">${m.ampel === "gruen" || m.ampel === "gelb" ? "Freie Tage:" : "Freie Ausweichtermine:"}</span>${m.vorschlaege.map(knopf).join("")}</span>` : ""}</div>`;
}
// Bestes Ampel-Ergebnis einer E-Mail (für die Übersicht)
function mailAmpel(e){
  const r = (e.wuensche || []).map(w => machbarkeit(w).ampel);
  return ["gruen","gelb","rot","grau"].find(a => r.includes(a)) || "";
}
const apfelMail = () => /Macintosh|iPhone|iPad/.test(navigator.userAgent);
function mailLink(e){
  const id = (e.messageId || "").replace(/^<|>$/g, "");
  return id.includes("@") && !/^\d+-\d+@/.test(id) ? `message:%3C${encodeURIComponent(id)}%3E` : "";
}
function emailKarte(e, voll, wahl){
  const k = e.kundeId ? kunden.get(e.kundeId) : null;
  const zu = e.status !== "offen";
  const kundeHtml = k
    ? `<span class="sub-l">Kunde:</span><button class="link" type="button" data-kunde="${esc(k.id)}"><b>${esc(k.name)}</b></button>${kChip(k.id)}${e.zuordnung === "domain" ? `<span class="sub-l">(über die Firmen-Domain erkannt)</span>` : ""}
       ${canWrite() && !zu ? `<button class="linkbtn" type="button" data-mail-umordnen="${esc(e.id)}">ändern</button>` : ""}`
    : `<span class="chip c-over">nicht zugeordnet</span>${canWrite() ? `<select data-mail-kunde="${esc(e.id)}" aria-label="Kunde zuordnen"><option value="">Kunde zuordnen …</option>${kundeOptions("", "")}</select>` : ""}`;
  const link = apfelMail() ? mailLink(e) : "";
  const vorschau = e.auszug.replace(/\s+/g, " ").slice(0, 180);
  return `<article class="mail ${e.kategorie === "terminanfrage" ? "anfrage" : ""} ${zu ? "zu" : ""}" data-mail="${esc(e.id)}">
    <div class="mail-h"><span>${wahl ? `<input type="checkbox" class="mail-wahl" data-mail-wahl="${esc(e.id)}" ${mailWahl.has(e.id) ? "checked" : ""} aria-label="E-Mail markieren">` : ""}<b>${esc(e.vonName || e.von)}</b>${e.vonName ? ` &lt;${esc(e.von)}&gt;` : ""}</span><span>${e.postfach && mehrerePostfaecher() ? `<span class="chip c-pf" title="Eingegangen im Postfach">📥 ${esc(e.postfach)}</span> ` : ""}<span class="num">${esc(fmtZeit(e.datum))}</span></span></div>
    <div class="mail-betreff">${e.kategorie === "terminanfrage" ? `<span class="chip c-sp">📅 Terminanfrage</span> ` : ""}${esc(e.betreff || "(ohne Betreff)")}${zu ? ` <span class="chip c-entfaellt">${e.status === "ignoriert" ? "ignoriert" : "erledigt"}${e.erledigtAm ? " " + fmtDate(e.erledigtAm.slice(0,10)) : ""}</span>` : ""}${e.postfachAktion === "archivieren" ? ` <span class="chip c-geplant" title="Wird beim nächsten Abruf im Postfach ins Archiv verschoben">🗄 wird archiviert</span>` : e.archiviertAm ? ` <span class="chip c-erledigt" title="Im Postfach im Ordner ${esc(e.ordner || "Archiv")}">🗄 archiviert ${fmtDate(e.archiviertAm.slice(0,10))}</span>` : imAnderenOrdner(e) ? ` <span class="chip c-geplant" title="Im E-Mail-Programm in diesen Ordner verschoben">📁 ${esc(e.ordner)}</span>` : ""}</div>
    ${e.loeschFehler && e.status !== "loeschen" ? `<div class="note bad">Postfach: ${esc(e.loeschFehler)}</div>` : ""}
    <div class="mail-kunde" ${k && !zu ? `data-umordnen-box="${esc(e.id)}"` : ""}>${kundeHtml}</div>
    ${e.auszug ? (voll ? `<div class="mail-voll">${esc(e.auszug)}</div>` : `<details class="mail-text"><summary>${esc(vorschau)}${e.auszug.length > 180 ? " …" : ""}</summary><div class="mail-voll">${esc(e.auszug)}</div></details>`) : ""}
    ${e.wuensche.length ? `<div class="wunsch-liste">${e.wuensche.map(w => wunschZeile(e, w)).join("")}</div>` : ""}
    ${e.stichworte ? `<div class="sub-l">Stichworte: ${esc(e.stichworte)}</div>` : ""}
    ${bearbeiterZeile(e)}
    <div class="mail-akt">
      ${canWrite() && !zu ? `<button class="btn small" type="button" data-mail-status="${esc(e.id)}" data-v="erledigt">✓ Erledigt</button>
        <button class="btn small" type="button" data-mail-termin="${esc(e.id)}">+ Termin anlegen</button>` : ""}
      ${e.terminId && termine.has(e.terminId) ? `<button class="btn small" type="button" data-termin="${esc(e.terminId)}">📅 Termin ${esc(fmtDate(termine.get(e.terminId).datum))}</button>` : ""}
      <button class="btn small" type="button" data-mail-antwort="${esc(e.id)}">↩︎ Antworten</button>
      ${link ? `<a class="btn small" href="${esc(link)}">In Apple Mail öffnen</a>` : ""}
      ${canWrite() && !zu ? `<button class="btn small" type="button" data-mail-status="${esc(e.id)}" data-v="ignoriert" title="Gehört nicht in die Kundendatenbank">Ignorieren</button>` : ""}
      ${canWrite() && zu ? `<button class="btn small" type="button" data-mail-status="${esc(e.id)}" data-v="offen">Wieder öffnen</button>` : ""}
      ${canWrite() && !e.archiviertAm && e.postfachAktion !== "archivieren" ? `<button class="btn small" type="button" data-mail-archiv="${esc(e.id)}" title="Erledigt und im Postfach in den Archiv-Ordner verschieben">🗄 Archivieren</button>` : ""}
      <button class="btn small" type="button" data-mail-pdf="${esc(e.id)}" title="Als PDF sichern, z. B. in iCloud Drive im Kundenordner">☁︎ In iCloud sichern</button>
      ${canWrite() ? `<button class="btn small danger" type="button" data-mail-loeschen="${esc(e.id)}" title="Aus der App löschen und im Postfach in den Papierkorb verschieben">🗑 Löschen</button>` : ""}
    </div>
  </article>`;
}

// Zeile „Bearbeitet von … am …“ mit Stand der Markierung in Apple Mail
function bearbeiterZeile(e){
  if(e.bearbeitetVon === null || e.status === "loeschen") return "";
  const wer = e.bearbeitetVon, abgeglichen = wer === (e.markierung || "");
  const stand = !e.ordner && !wer ? ""
    : abgeglichen ? (wer ? `<span class="chip c-erledigt" title="Im Postfach markiert (${esc(BEARBEITER[wer]?.farbe || "")}) – Apple Mail zeigt die Markierung">⚑ in Apple Mail markiert</span>` : "")
    : `<span class="chip c-geplant" title="Die Markierung im Postfach wird beim nächsten Abruf (spätestens nach 10 Minuten) angepasst">⚑ ${wer ? "wird in Apple Mail markiert" : "Markierung wird entfernt"}</span>`;
  const auswahl = canWrite()
    ? `<select data-mail-bearbeiter="${esc(e.id)}" aria-label="Bearbeitet von"><option value="">– niemand –</option>${Object.entries(BEARBEITER).map(([v, b]) => `<option value="${v}" ${wer === v ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select>`
    : `<b>${esc(wer ? BEARBEITER[wer]?.name || wer : "–")}</b>`;
  return `<div class="mail-bearb"><span class="lbl">Bearbeitet von</span>${auswahl}${wer && e.bearbeitetAm ? `<span class="num">am ${esc(fmtZeit(e.bearbeitetAm))}</span>` : ""}${stand}</div>`;
}
async function bearbeiterSetzen(id, v){
  const e = emails.get(id); if(!e || !canWrite()) return;
  const {data, error} = await sb.from("emails").update({bearbeitet_von: v, bearbeitet_am: v ? new Date().toISOString() : null}).eq("id", id).select();
  if(error){ toast(/bearbeitet|schema cache|column/i.test(error.message) ? "„Bearbeitet von“ ist noch nicht eingerichtet: bitte zuerst supabase-erweiterung-16.sql in Supabase ausführen." : errText(error)); render(); return; }
  if(data?.[0]) emails.set(data[0].id, rowToEmail(data[0]));
  bearbeiterMerken(v);
  saveSnapshot(); render();
  toast(v ? `Bearbeitet von ${BEARBEITER[v].name} – wird in Apple Mail markiert` : "Bearbeiter entfernt – Markierung in Apple Mail wird entfernt");
  sb.rpc("mail_abruf_starten").then(() => {}, () => {});
}

function abrufStand(){
  try { return JSON.parse(einstellungen.get("mail_abruf_stand") || "null"); } catch(e){ return null; }
}
// Mehrere Postfächer eingerichtet (Secrets IMAP2_… usw.)? Dann Postfach bei jeder E-Mail anzeigen.
function postfachListe(){ const p = abrufStand()?.postfaecher; return p && typeof p === "object" ? Object.values(p) : []; }
const mehrerePostfaecher = () => postfachListe().length > 1 || new Set([...emails.values()].map(e => e.postfach).filter(Boolean)).size > 1;
function postfachZeilen(st){
  const liste = postfachListe();
  if(liste.length < 2 || st.laeuft) return "";
  return `<ul class="pf-liste">${liste.map(p => `<li class="${p.fehler ? "bad" : ""}">📥 <b>${esc(p.name || "Postfach")}</b>: ${p.fehler ? `Fehler – ${esc(p.fehler)}`
    : p.hinweis ? esc(p.hinweis)
    : `${p.neu || 0} neue E-Mail${p.neu === 1 ? "" : "s"}${p.rest ? ` · ${p.rest} weitere folgen beim nächsten Abruf` : ""}${p.zeit ? ` (${esc(fmtZeit(p.zeit))})` : ""}`}</li>`).join("")}</ul>`;
}
function renderEmails(){
  if(!emailsDa) return `<div class="empty"><strong>E-Mail-Abruf noch nicht eingerichtet</strong>Bitte zuerst <b>supabase-erweiterung-10.sql</b> in Supabase ausführen und die Funktion „mail-abruf“ einrichten (Anleitung, Schritt 8).</div>`;
  const st = abrufStand();
  const offen = offeneEmails();
  const n = {offen: offen.length, anfragen: offen.filter(e => e.kategorie === "terminanfrage").length, ohne: offen.filter(e => !e.kundeId).length,
    erledigt: erledigteEmails().length};
  const liste = (ui.efilter === "erledigt" ? erledigteEmails()
    : ui.efilter === "anfragen" ? offen.filter(e => e.kategorie === "terminanfrage")
    : ui.efilter === "ohne" ? offen.filter(e => !e.kundeId) : offen)
    .sort((a,b) => ui.efilter === "erledigt" ? (b.erledigtAm || b.datum).localeCompare(a.erledigtAm || a.datum) : b.datum.localeCompare(a.datum));
  // Abruf gestartet, aber nicht beendet: läuft noch (bis 3 Minuten) oder wurde von Supabase abgebrochen
  const haengt = st?.laeuft && Date.now() - new Date(st.zeit).getTime() > 3 * 60e3;
  const standText = !st ? `Noch kein Abruf erfolgt. Nach der Einrichtung wird das Postfach alle 10 Minuten geprüft.`
    : st.laeuft && !haengt ? `Abruf läuft … (${esc(st.schritt || "Start")}, seit ${esc(fmtZeit(st.zeit))})`
    : `Letzter Abruf: ${esc(fmtZeit(st.zeit))}${st.fehler ? "" : ` · ${st.neu || 0} neue E-Mail${st.neu === 1 ? "" : "s"}${st.rest ? ` · ${st.rest} weitere folgen beim nächsten Abruf` : ""}`}${st.archiviert ? ` · ${st.archiviert} archiviert` : ""}${st.geloescht ? ` · ${st.geloescht} in den Papierkorb verschoben` : ""}${st.entfernt ? ` · ${st.entfernt} im E-Mail-Programm gelöscht und hier entfernt` : ""}${st.verschoben ? ` · ${st.verschoben} im E-Mail-Programm verschoben` : ""}${st.hinweis ? " · " + esc(st.hinweis) : ""}`;
  return `<div class="abruf">
      <span class="hint">✉️ ${standText}</span>
      <span class="actions">${canWrite() ? `<button class="btn small" type="button" id="em_jetzt">↻ Jetzt abrufen</button><button class="btn small" type="button" id="em_kriterien">⚙️ Kriterien</button>` : ""}</span>
    </div>
    ${st ? postfachZeilen(st) : ""}
    ${st?.fehler && !st.laeuft && postfachListe().length < 2 ? `<div class="note bad">Abruf fehlgeschlagen: ${esc(st.fehler)}</div>` : ""}
    ${haengt ? `<div class="note bad">Der Abruf vom ${esc(fmtZeit(st.zeit))} wurde nicht beendet. Zuletzt bei: ${esc(st.schritt || "Start")}.</div>` : ""}
    <div class="filters"><span class="seg segf" role="group" aria-label="Filter">${[["offen","Offen"],["anfragen","Terminanfragen"],["ohne","Nicht zugeordnet"],["erledigt","Erledigt"]].map(([v,l]) =>
      `<button type="button" data-efilter="${v}" aria-pressed="${ui.efilter===v}">${l} <span class="num">${n[v]}</span></button>`).join("")}</span></div>
    ${geloeschtHinweis()}
    ${canWrite() && liste.length ? (() => { mailWahl = new Set([...mailWahl].filter(id => liste.some(e => e.id === id))); const alle = liste.every(e => mailWahl.has(e.id));
      return `<div class="mail-auswahl"><label><input type="checkbox" id="em_alle" ${alle ? "checked" : ""}> Alle ${liste.length} auswählen</label><span class="actions"><button class="btn small" type="button" id="em_archiv" ${mailWahl.size ? "" : "disabled"}>🗄 Markierte archivieren (${mailWahl.size})</button><button class="btn small danger" type="button" id="em_loeschen" ${mailWahl.size ? "" : "disabled"}>🗑 Markierte löschen (${mailWahl.size})</button></span></div>`; })() : ""}
    ${liste.length ? liste.map(e => emailKarte(e, false, canWrite())).join("") : `<div class="empty">${ui.efilter === "erledigt" ? `In den letzten ${MAIL_TAGE} Tagen wurden keine E-Mails erledigt.` : "Keine offenen E-Mails."}</div>`}
    <p class="er-hint">Die Ampel vergleicht die Wunschtermine mit den Terminen in dieser App, die Sie selbst halten (Trainer „${TRAINER_STANDARD}“). Urlaub und private Termine kennt die App nicht. Bitte vor der Zusage kurz im Kalender prüfen.</p>`;
}

// Hinweis auf gelöschte E-Mails, die im Postfach noch in den Papierkorb verschoben werden
function geloeschtHinweis(){
  const g = geloeschteEmails(); if(!g.length) return "";
  const f = g.filter(e => e.loeschFehler);
  return `<div class="note ${f.length ? "bad" : ""}">🗑 ${g.length} gelöschte E-Mail${g.length === 1 ? " wird" : "s werden"} beim nächsten Abruf im Postfach in den Papierkorb verschoben.${f.length ? ` ${f.length} davon bisher nicht möglich: ${esc(f[0].loeschFehler)}${f.length > 1 ? " …" : ""}` : ""}</div>`;
}
// E-Mails archivieren: in der App erledigt, im Postfach verschiebt „mail-abruf“ sie in den Archiv-Ordner
async function emailsArchivieren(ids){
  ids = ids.filter(id => emails.has(id) && !emails.get(id).archiviertAm); if(!ids.length || !canWrite()) return false;
  const jetzt = new Date().toISOString();
  const basis = {status: "erledigt", erledigt_am: jetzt, postfach_aktion: "archivieren", loesch_fehler: ""};
  // Ohne Bearbeiter: die auf diesem Gerät gewählte Person eintragen (einzeln, nur bei leeren Einträgen)
  const ohne = ids.filter(id => Object.keys(bearbeiterAuto(emails.get(id))).length);
  const mit = ids.filter(id => !ohne.includes(id));
  const teile = [ohne.length ? sb.from("emails").update({...basis, ...bearbeiterAuto(emails.get(ohne[0]))}).in("id", ohne).select() : null,
    mit.length ? sb.from("emails").update(basis).in("id", mit).select() : null].filter(Boolean);
  const ergebnisse = await Promise.all(teile);
  const error = ergebnisse.find(r => r.error)?.error, data = ergebnisse.flatMap(r => r.data || []);
  if(error){ toast(/postfach_aktion|archiviert_am|schema cache|column/i.test(error.message) ? "Archivieren ist noch nicht eingerichtet: bitte zuerst supabase-erweiterung-14.sql in Supabase ausführen." : errText(error)); return false; }
  (data || []).forEach(r => emails.set(r.id, rowToEmail(r)));
  ids.forEach(id => mailWahl.delete(id));
  saveSnapshot(); render();
  toast(`${ids.length} E-Mail${ids.length === 1 ? "" : "s"} archiviert – im Postfach in den Archiv-Ordner verschoben beim Abruf`);
  sb.rpc("mail_abruf_starten").then(() => {}, () => {});
  return true;
}

/* ---------- E-Mail als PDF (für iCloud Drive im Kundenordner, über das Teilen-Menü) ----------
 * Kleiner eigener PDF-Erzeuger (Schrift Helvetica, Umlaute über WinAnsi), damit keine fremde Bibliothek nötig ist.
 */
const WINANSI = {"€":0x80,"‚":0x82,"„":0x84,"…":0x85,"‘":0x91,"’":0x92,"“":0x93,"”":0x94,"•":0x95,"–":0x96,"—":0x97,"™":0x99};
function pdfText(str){
  let out = "";
  for(const ch of String(str)){
    let c = ch.codePointAt(0);
    if(WINANSI[ch]) c = WINANSI[ch]; else if(c > 255 || (c < 32 && c !== 9)) c = 63;
    if(c === 9) c = 32;
    const z = String.fromCharCode(c);
    out += z === "(" || z === ")" || z === "\\" ? "\\" + z : z;
  }
  return out;
}
function pdfUmbruch(text, max){
  const zeilen = [];
  for(const absatz of String(text).replace(/\r/g, "").split("\n")){
    if(!absatz.trim()){ zeilen.push(""); continue; }
    let z = "";
    for(const wort of absatz.split(/ +/)){
      let w = wort;
      while(w.length > max){ if(z){ zeilen.push(z); z = ""; } zeilen.push(w.slice(0, max)); w = w.slice(max); }
      if(!z) z = w; else if((z + " " + w).length <= max) z += " " + w; else { zeilen.push(z); z = w; }
    }
    zeilen.push(z);
  }
  return zeilen;
}
// zeilen: [{t, fett, gross}] → PDF als Uint8Array
function pdfErzeugen(zeilen){
  const B = 595, H = 842, RAND = 56, ZH = 14;
  const seiten = []; let akt = [], y = H - RAND;
  for(const z of zeilen){
    const h = z.gross ? 22 : ZH;
    if(y - h < RAND){ seiten.push(akt); akt = []; y = H - RAND; }
    y -= h; akt.push({...z, y});
  }
  seiten.push(akt);
  const objekte = [];   // Inhalt je Objekt (ab Nummer 1)
  const seitenNr = seiten.map((_, i) => 5 + i * 2);
  objekte[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objekte[2] = `<< /Type /Pages /Kids [${seitenNr.map(n => n + " 0 R").join(" ")}] /Count ${seiten.length} >>`;
  objekte[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objekte[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  seiten.forEach((seite, i) => {
    const strom = seite.map(z => `BT /${z.fett ? "F2" : "F1"} ${z.gross ? 15 : 10} Tf ${RAND} ${z.y} Td (${pdfText(z.t)}) Tj ET`).join("\n")
      + `\nBT /F1 8 Tf ${RAND} 30 Td (${pdfText(`Seite ${i + 1} von ${seiten.length}`)}) Tj ET`;
    objekte[seitenNr[i]] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${B} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${seitenNr[i] + 1} 0 R >>`;
    objekte[seitenNr[i] + 1] = `<< /Length ${strom.length} >>\nstream\n${strom}\nendstream`;
  });
  let pdf = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"; const pos = [];
  for(let n = 1; n < objekte.length; n++){ pos[n] = pdf.length; pdf += `${n} 0 obj\n${objekte[n]}\nendobj\n`; }
  const xref = pdf.length;
  pdf += `xref\n0 ${objekte.length}\n0000000000 65535 f \n` + pos.slice(1).map(p => String(p).padStart(10, "0") + " 00000 n \n").join("");
  pdf += `trailer\n<< /Size ${objekte.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(pdf.length);
  for(let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 255;
  return bytes;
}
const pdfDateiName = s => String(s).replace(/[\/\\:*?"<>|\n\r\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
function emailPdf(e){
  const k = e.kundeId ? kunden.get(e.kundeId) : null;
  const tag = String(e.datum).slice(0,10);
  const z = [{t: e.betreff || "(ohne Betreff)", fett: true, gross: true}, {t: ""}];
  const kopf = [["Von", e.vonName ? `${e.vonName} <${e.von}>` : e.von], ["An", e.an], ["Datum", fmtZeit(e.datum)], ["Kunde", k ? k.name : "nicht zugeordnet"],
    ...(e.postfach ? [["Postfach", e.postfach]] : []), ...(e.stichworte ? [["Stichworte", e.stichworte]] : []),
    ...(e.bearbeitetVon !== null ? [["Bearbeitet von", bearbeiterText(e) || "noch niemand"]] : []),
    ...(e.status !== "offen" ? [["Status", (e.status === "ignoriert" ? "ignoriert" : "erledigt") + (e.erledigtAm ? " am " + fmtZeit(e.erledigtAm) : "") + (e.archiviertAm ? ", archiviert am " + fmtZeit(e.archiviertAm) : "")]] : [])];
  for(const [l, w] of kopf) pdfUmbruch(`${l}: ${w || "–"}`, 92).forEach((t, i) => z.push({t, fett: i === 0 && false}));
  z.push({t: ""}, {t: "Nachricht", fett: true});
  pdfUmbruch(e.auszug || "(Kein Text gespeichert – bitte die E-Mail im Postfach öffnen.)", 95).forEach(t => z.push({t}));
  z.push({t: ""}, {t: `Gesichert aus der Kundendatenbank am ${fmtZeit(new Date().toISOString())}. Text ohne Anhänge (Auszug, max. 4000 Zeichen).`});
  const name = pdfDateiName(`${tag} ${k ? k.name : (e.vonName || e.von)} - ${e.betreff || "E-Mail"}`) + ".pdf";
  return {name, bytes: pdfErzeugen(z)};
}
async function emailInICloud(id){
  const e = emails.get(id); if(!e) return;
  const {name, bytes} = emailPdf(e);
  if(nativ?.dateiTeilen) return nativ.dateiTeilen(name, bytes, name);
  const datei = new File([bytes], name, {type: "application/pdf"});
  try {
    // Teilen-Menü nur auf iPhone/iPad: dort gibt es „In Dateien sichern“ mit Ordnerwahl.
    // Am Mac fehlt diese Möglichkeit im Teilen-Menü – dort wird gespeichert (Safari fragt nach dem Ordner,
    // wenn in den Safari-Einstellungen „Bei jedem Download nachfragen“ gewählt ist).
    if("ontouchend" in document && navigator.canShare && navigator.canShare({files: [datei]})){
      await navigator.share({files: [datei], title: name});
      return;
    }
  } catch(err){ if(err?.name === "AbortError") return; }
  const a = document.createElement("a"); a.href = URL.createObjectURL(datei);
  a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  toast("PDF gespeichert – ggf. aus „Downloads“ in iCloud Drive in den Kundenordner ziehen");
}

// E-Mails löschen: in der App sofort weg, im Postfach verschiebt „mail-abruf“ sie in den Papierkorb
async function emailsLoeschen(ids){
  ids = ids.filter(id => emails.has(id)); if(!ids.length || !canWrite()) return false;
  const {data, error} = await sb.from("emails").update({status: "loeschen", loesch_fehler: ""}).in("id", ids).select();
  if(error){ toast(/loesch_fehler|check constraint|status_check|violates/i.test(error.message) ? "Löschen ist noch nicht eingerichtet: bitte zuerst supabase-erweiterung-13.sql in Supabase ausführen." : errText(error)); return false; }
  (data || []).forEach(r => emails.set(r.id, rowToEmail(r)));
  ids.forEach(id => mailWahl.delete(id));
  saveSnapshot(); render();
  toast(`${ids.length} E-Mail${ids.length === 1 ? "" : "s"} gelöscht – im Postfach in den Papierkorb verschoben beim Abruf`);
  // Abruf gleich anstoßen, damit das Postfach sofort aufgeräumt wird
  sb.rpc("mail_abruf_starten").then(() => {}, () => {});
  return true;
}
async function emailAendern(id, patch){
  const {data, error} = await sb.from("emails").update(patch).eq("id", id).select();
  if(error){ toast(errText(error)); return null; }
  if(data?.[0]) emails.set(data[0].id, rowToEmail(data[0]));
  saveSnapshot(); render();
  return data?.[0] || null;
}
function emailStatus(id, v){
  const patch = {status: v, erledigt_am: v === "offen" ? null : new Date().toISOString(), ...(v === "offen" ? {} : bearbeiterAuto(emails.get(id)))};
  return emailAendern(id, patch).then(r => { if(r) toast(v === "erledigt" ? "E-Mail erledigt" : v === "ignoriert" ? "E-Mail ignoriert" : "E-Mail wieder offen"); return r; });
}
function emailAntworten(e){
  const a = document.createElement("a");
  const betreff = /^(re|aw|antw)\s*:/i.test(e.betreff) ? e.betreff : "AW: " + e.betreff;
  a.href = `mailto:${encodeURIComponent(e.von).replace(/%40/g, "@")}?subject=${encodeURIComponent(betreff)}`;
  a.hidden = true; document.body.appendChild(a); a.click(); setTimeout(() => a.remove(), 1000);
}
function terminAusEmail(id, datum){
  const e = emails.get(id); if(!e || !canWrite()) return;
  if(!datum){
    const w = e.wuensche.find(x => (x.bis || x.von) >= todayISO());
    if(w){ const m = machbarkeit(w); datum = (w.art === "tag" || w.von === w.bis) ? w.von : (m.vorschlaege[0] || w.von); }
    if(datum && datum < todayISO()) datum = "";
  }
  const entwurf = {datum: datum || todayISO(), notizen: `Aus E-Mail vom ${fmtDate(String(e.datum).slice(0,10))} von ${e.vonName || e.von}: „${e.betreff}“`};
  closeModal();
  openTermin(null, e.kundeId || "", entwurf, row => {
    emailAendern(id, {status: "erledigt", erledigt_am: new Date().toISOString(), termin_id: row.id, ...bearbeiterAuto(emails.get(id)), ...(e.kundeId ? {} : {kunde_id: row.kunde_id, zuordnung: "manuell"})})
      .then(r => toast(r ? "Termin angelegt, E-Mail erledigt" : "Termin angelegt"));
  });
}
// Knöpfe in E-Mail-Karten (Ansicht, Kundenfenster, E-Mail-Fenster)
function bindEmails(root, nachher){
  root.querySelectorAll("[data-mail-status]").forEach(b => b.onclick = async e => { e.stopPropagation(); b.disabled = true; await emailStatus(b.dataset.mailStatus, b.dataset.v); if(nachher) nachher(); });
  root.querySelectorAll("[data-mail-termin]").forEach(b => b.onclick = e => { e.stopPropagation(); terminAusEmail(b.dataset.mailTermin, b.dataset.datum || ""); });
  root.querySelectorAll("[data-mail-loeschen]").forEach(b => b.onclick = async e => {
    e.stopPropagation();
    if(!b.dataset.armed){ b.dataset.armed = "1"; b.textContent = "Wirklich löschen?"; setTimeout(() => { if(b.isConnected && !b.disabled){ delete b.dataset.armed; b.textContent = "🗑 Löschen"; } }, 5000); return; }
    b.disabled = true;
    const ok = await emailsLoeschen([b.dataset.mailLoeschen]);
    if(!ok) b.disabled = false;
    if(ok && nachher) nachher();
  });
  root.querySelectorAll("[data-mail-archiv]").forEach(b => b.onclick = async e => {
    e.stopPropagation(); b.disabled = true;
    const ok = await emailsArchivieren([b.dataset.mailArchiv]);
    if(!ok) b.disabled = false; else if(nachher) nachher();
  });
  root.querySelectorAll("[data-mail-pdf]").forEach(b => b.onclick = e => { e.stopPropagation(); emailInICloud(b.dataset.mailPdf); });
  root.querySelectorAll("[data-mail-bearbeiter]").forEach(s => { s.onclick = e => e.stopPropagation(); s.onchange = async () => { s.disabled = true; await bearbeiterSetzen(s.dataset.mailBearbeiter, s.value); if(nachher) nachher(); }; });
  root.querySelectorAll("[data-mail-antwort]").forEach(b => b.onclick = e => { e.stopPropagation(); const m = emails.get(b.dataset.mailAntwort); if(m) emailAntworten(m); });
  root.querySelectorAll("[data-mail-kunde]").forEach(s => s.onchange = async () => {
    if(!s.value) return; s.disabled = true;
    const r = await emailAendern(s.dataset.mailKunde, {kunde_id: s.value, zuordnung: "manuell"});
    if(r) toast(`E-Mail zugeordnet: ${kName(s.value)}`);
    if(nachher) nachher();
  });
  root.querySelectorAll("[data-mail-umordnen]").forEach(b => b.onclick = e => {
    e.stopPropagation();
    const box = root.querySelector(`[data-umordnen-box="${CSS.escape(b.dataset.mailUmordnen)}"]`); if(!box) return;
    const m = emails.get(b.dataset.mailUmordnen);
    box.innerHTML = `<select data-mail-kunde="${esc(m.id)}" aria-label="Kunde zuordnen"><option value="">Kunde wählen …</option>${kundeOptions("", m.kundeId)}</select>`;
    bindEmails(box, nachher);
  });
}
function openEmail(id, zurueck){
  const e = emails.get(id); if(!e) return;
  openDialog = {type:"email", id, stamp: e.stamp};
  showModal(`
    <div class="modal-h"><h2>E-Mail</h2><button class="x" type="button" aria-label="Schließen">×</button></div>
    <div class="modal-b">${emailKarte(e, true)}</div>`);
  const zu = () => { closeModal(); if(zurueck) zurueck(); };
  $("#modalRoot").querySelector(".x").onclick = zu;
  const box = $("#modalRoot .modal-b");
  bindEmails(box, () => { if(emails.get(id)?.status === "offen" && openDialog?.type === "email") openEmail(id, zurueck); else zu(); });
  box.querySelectorAll("[data-kunde]").forEach(el => el.onclick = () => { closeModal(); openKunde(el.dataset.kunde); });
  box.querySelectorAll("[data-termin]").forEach(el => el.onclick = () => { closeModal(); openTermin(el.dataset.termin); });
}
function mailHinweis(){
  if(!emailsDa) return "";
  const o = offeneEmails(); if(!o.length) return "";
  const a = o.filter(e => e.kategorie === "terminanfrage").length, ohne = o.filter(e => !e.kundeId).length;
  return `<button type="button" class="mail-banner" data-goto="emails">✉️ <b>${o.length} offene E-Mail${o.length === 1 ? "" : "s"}</b>${a ? ` · davon ${a} Terminanfrage${a === 1 ? "" : "n"}` : ""}${ohne ? ` · ${ohne} nicht zugeordnet` : ""}<span>anzeigen →</span></button>`;
}
function bindEmailView(){
  const v = $("#view");
  bindEmails(v);
  v.querySelectorAll("[data-efilter]").forEach(b => b.onclick = () => { ui.efilter = b.dataset.efilter; mailWahl.clear(); render(); });
  // Mehrere E-Mails markieren und löschen
  const loeschKnopf = $("#em_loeschen"), alle = $("#em_alle");
  const archivKnopf = $("#em_archiv");
  const wahlZeigen = () => { if(!loeschKnopf) return; delete loeschKnopf.dataset.armed; loeschKnopf.disabled = !mailWahl.size; loeschKnopf.textContent = `🗑 Markierte löschen (${mailWahl.size})`;
    if(archivKnopf){ archivKnopf.disabled = !mailWahl.size; archivKnopf.textContent = `🗄 Markierte archivieren (${mailWahl.size})`; }
    const boxen = [...v.querySelectorAll("[data-mail-wahl]")]; if(alle) alle.checked = boxen.length > 0 && boxen.every(x => x.checked); };
  v.querySelectorAll("[data-mail-wahl]").forEach(c => { c.onclick = e => e.stopPropagation(); c.onchange = () => { if(c.checked) mailWahl.add(c.dataset.mailWahl); else mailWahl.delete(c.dataset.mailWahl); wahlZeigen(); }; });
  if(alle) alle.onchange = () => { v.querySelectorAll("[data-mail-wahl]").forEach(c => { c.checked = alle.checked; if(alle.checked) mailWahl.add(c.dataset.mailWahl); else mailWahl.delete(c.dataset.mailWahl); }); wahlZeigen(); };
  if(archivKnopf) archivKnopf.onclick = async () => {
    if(!mailWahl.size) return;
    archivKnopf.disabled = true;
    if(!await emailsArchivieren([...mailWahl])) wahlZeigen();
  };
  if(loeschKnopf) loeschKnopf.onclick = async () => {
    if(!mailWahl.size) return;
    if(!loeschKnopf.dataset.armed){ loeschKnopf.dataset.armed = "1"; loeschKnopf.textContent = `${mailWahl.size} E-Mail${mailWahl.size === 1 ? "" : "s"} wirklich löschen?`; return; }
    loeschKnopf.disabled = true;
    if(!await emailsLoeschen([...mailWahl])) wahlZeigen();
  };
  const jetzt = $("#em_jetzt");
  if(jetzt) jetzt.onclick = async () => {
    jetzt.disabled = true;
    const {error} = await sb.rpc("mail_abruf_starten");
    if(error){ jetzt.disabled = false; toast(/function|schema/i.test(error.message) ? "Die Datenbank ist noch nicht erweitert (Erweiterung 10 fehlt)." : errText(error)); return; }
    toast("Abruf gestartet – neue E-Mails erscheinen in wenigen Sekunden");
    setTimeout(() => { const b = $("#em_jetzt"); if(b) b.disabled = false; }, 15000);
  };
  const kr = $("#em_kriterien"); if(kr) kr.onclick = openMailKriterien;
}
// Kriterien für den Abruf (in den Einstellungen der Datenbank gespeichert)
const MAIL_STANDARD = {mail_aktiv:"1", mail_modus:"alle", mail_unbekannte:"1", mail_ordner:"INBOX", mail_start_tage:"30",
  mail_stichworte:"Schulung, Termin, Terminanfrage, Unterweisung, ADR, Gefahrgut, Fortbildung, Kurs, Seminar, Begehung, Audit, Angebot, Anfrage, Gefahrgutbeauftragter, Ladungssicherung, IATA, IMDG",
  mail_ausschluss:"noreply, no-reply, donotreply, do-not-reply, newsletter, mailer-daemon, postmaster, Abwesenheitsnotiz, Automatische Antwort, Out of Office, Unzustellbar, Undeliverable, Delivery Status Notification"};
function openMailKriterien(){
  const g = key => einstellungen.has(key) ? einstellungen.get(key) : MAIL_STANDARD[key];
  openDialog = {type:"mailkriterien"};
  const dis = canWrite() ? "" : "disabled";
  showModal(`
    <div class="modal-h"><h2>Kriterien für den E-Mail-Abruf</h2><button class="x" type="button" data-close aria-label="Schließen">×</button></div>
    <div class="modal-b">
      <label class="chk" for="em_aktiv"><input type="checkbox" id="em_aktiv" ${g("mail_aktiv") !== "0" ? "checked" : ""} ${dis}> Postfach automatisch abrufen (alle 10 Minuten)</label>
      <div class="field"><label for="em_modus">E-Mails von bekannten Kunden</label><select id="em_modus" ${dis}>
        <option value="alle" ${g("mail_modus") !== "stichwort" ? "selected" : ""}>alle übernehmen</option>
        <option value="stichwort" ${g("mail_modus") === "stichwort" ? "selected" : ""}>nur mit einem der Stichworte übernehmen</option></select></div>
      <label class="chk" for="em_unbekannte"><input type="checkbox" id="em_unbekannte" ${g("mail_unbekannte") !== "0" ? "checked" : ""} ${dis}> Unbekannte Absender mit Stichwort übernehmen (als „nicht zugeordnet“, z. B. Neukunden-Anfragen)</label>
      <div class="field"><label for="em_stichworte">Stichworte (durch Komma getrennt; „Schulung“ findet auch „Schulungstermin“)</label><textarea id="em_stichworte" rows="3" ${dis}>${esc(g("mail_stichworte"))}</textarea></div>
      <div class="field"><label for="em_ausschluss">Nie übernehmen, wenn Absender oder Betreff enthält (durch Komma getrennt)</label><textarea id="em_ausschluss" rows="3" ${dis}>${esc(g("mail_ausschluss"))}</textarea></div>
      <div class="grid">
        <div class="field"><label for="em_ordner">Postfach-Ordner</label><input id="em_ordner" type="text" value="${esc(g("mail_ordner"))}" placeholder="INBOX" ${dis}></div>
        <div class="field"><label for="em_start">Beim ersten Abruf E-Mails der letzten … Tage</label><input id="em_start" type="number" min="1" max="365" inputmode="numeric" value="${esc(g("mail_start_tage"))}" ${dis}></div>
      </div>
      <p class="er-hint">Newsletter, Verteiler und automatische Antworten werden immer übergangen. Zugeordnet wird über die E-Mail-Adressen der Kunden (auch 2. Ansprechpartner) und – wenn eindeutig – über die Firmen-Domain (z. B. @spedition-mueller.de). Das Postfach wird nur gelesen: E-Mails bleiben ungelesen und werden nicht verschoben.</p>
    </div>
    <div class="modal-f"><div class="r"><button class="btn" type="button" data-close>${canWrite() ? "Abbrechen" : "Schließen"}</button>${canWrite() ? `<button class="btn primary" type="button" id="em_save">Speichern</button>` : ""}</div></div>`);
  const sv = $("#em_save");
  if(sv) sv.onclick = async () => {
    const tage = parseInt($("#em_start").value, 10);
    if(!(tage >= 1 && tage <= 365)){ toast("Bitte eine Zahl zwischen 1 und 365 Tagen eingeben"); $("#em_start").focus(); return; }
    const norm = s => s.split(/[,;\n]+/).map(x => x.trim()).filter(Boolean).join(", ");
    const werte = {mail_aktiv: $("#em_aktiv").checked ? "1" : "0", mail_modus: $("#em_modus").value, mail_unbekannte: $("#em_unbekannte").checked ? "1" : "0",
      mail_stichworte: norm($("#em_stichworte").value), mail_ausschluss: norm($("#em_ausschluss").value), mail_ordner: $("#em_ordner").value.trim() || "INBOX", mail_start_tage: String(tage)};
    if(werte.mail_modus === "stichwort" && !werte.mail_stichworte){ toast("Bitte mindestens ein Stichwort eintragen"); $("#em_stichworte").focus(); return; }
    sv.disabled = true;
    try { for(const [k, v] of Object.entries(werte)) await einstellungSpeichern(k, v); saveSnapshot(); closeModal(); render(); toast("Kriterien gespeichert – gelten ab dem nächsten Abruf"); }
    catch(e){ sv.disabled = false; toast(errText(e)); }
  };
}

/* ---------- Laden & Echtzeit ---------- */
async function fetchAll(table, sortierung = "id"){
  const out = []; const size = 1000;
  for(let from = 0; ; from += size){
    const {data, error} = await sb.from(table).select("*").order(sortierung).range(from, from + size - 1);
    if(error) throw error;
    out.push(...data);
    if(data.length < size) break;
  }
  return out;
}

async function loadAll(){
  try {
    // Hotelbuchungen und Einstellungen sind optional (fehlen, solange die Datenbank-Erweiterung 06 nicht ausgeführt ist)
    const optional = (tab, sortierung) => fetchAll(tab, sortierung).catch(e => { console.warn(`Tabelle ${tab} nicht geladen:`, e?.message || e); return null; });
    // E-Mails: alle offenen und die der letzten Wochen (Erweiterung 10, optional)
    const seit = new Date(Date.now() - MAIL_TAGE * 864e5).toISOString();
    const mailsLaden = sb.from("emails").select("*").or(`status.eq.offen,datum.gte."${seit}",erledigt_am.gte."${seit}"`).order("datum", {ascending:false}).limit(2000)
      .then(({data, error}) => { if(error) throw error; return data; }).catch(e => { console.warn("Tabelle emails nicht geladen:", e?.message || e); return null; });
    const [ks, ts, hs, es, ms, js, hl] = await Promise.all([fetchAll("kunden"), fetchAll("termine"), optional("hotelbuchungen"), optional("einstellungen", "schluessel"), mailsLaden, optional("jahresberichte"), optional("hotelliste")]);
    if(hl){ hotelliste = new Map(hl.map(r => [r.id, rowToHotelStamm(r)])); hotellisteDa = true; }
    kunden = new Map(ks.map(r => [r.id, rowToKunde(r)]));
    termine = new Map(ts.map(r => [r.id, rowToTermin(r)]));
    // Konnte eine optionale Tabelle nicht geladen werden, bisherigen Stand behalten statt ihn zu leeren
    if(hs) hotels = new Map(hs.map(r => [r.id, rowToHotel(r)]));
    if(es) einstellungen = new Map(es.map(r => [r.schluessel, r.wert]));
    if(ms){ emails = new Map(ms.map(r => [r.id, rowToEmail(r)])); emailsDa = true; }
    if(js){ jahresberichte = new Map(js.map(r => [r.id, rowToJb(r)])); jahresberichteGeladen = true; } else if(jahresberichteGeladen === null) jahresberichteGeladen = false;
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
    .on("postgres_changes", {event:"*", schema:"public", table:"hotelliste"}, p => {
      if(p.eventType === "DELETE") hotelliste.delete(p.old.id); else hotelliste.set(p.new.id, rowToHotelStamm(p.new));
      notifyRemoteChange("hotelstamm", p.new?.id || p.old?.id);
      saveSnapshot(); if(!openDialog) render();
    })
    .on("postgres_changes", {event:"*", schema:"public", table:"hotelbuchungen"}, p => {
      if(p.eventType === "DELETE") hotels.delete(p.old.id); else hotels.set(p.new.id, rowToHotel(p.new));
      notifyRemoteChange("hotel", p.new?.id || p.old?.id);
      saveSnapshot(); render();
    })
    .on("postgres_changes", {event:"*", schema:"public", table:"emails"}, p => {
      if(p.eventType === "DELETE") emails.delete(p.old.id); else { emails.set(p.new.id, rowToEmail(p.new)); emailsDa = true; }
      saveSnapshot(); render();
    })
    .on("postgres_changes", {event:"*", schema:"public", table:"jahresberichte"}, p => {
      if(p.eventType === "DELETE") jahresberichte.delete(p.old.id); else jahresberichte.set(p.new.id, rowToJb(p.new));
      saveSnapshot(); jbNeuZeichnen();
    })
    .on("postgres_changes", {event:"*", schema:"public", table:"einstellungen"}, p => {
      if(p.eventType === "DELETE") einstellungen.delete(p.old.schluessel); else einstellungen.set(p.new.schluessel, p.new.wert);
      saveSnapshot(); if(!openDialog) render();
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
  if(session && appFreigegeben && Date.now() - hiddenAt > 20000){ await loadAll(); subscribe(); }
});
window.addEventListener("online", async () => { if(session && appFreigegeben){ setLive("wait"); await loadAll(); subscribe(); } });
window.addEventListener("offline", () => { if(session) setLive("off"); });

/* ---------- Zwei-Faktor-Anmeldung (Code-App, TOTP über Supabase) ----------
 * Ohne eingerichteten Faktor: Einrichtung mit QR-Code erzwingen. Mit Faktor: Code bei der Anmeldung
 * und bei jedem Start der App (in einer laufenden Sitzung, z. B. nach einem Update, nicht erneut).
 * Die Datenbank verlangt nach supabase-erweiterung-15.sql zusätzlich Stufe „aal2“.
 */
const MFA_OK_KEY = "kdb_mfa_ok";
let appFreigegeben = false;   // erst nach dem Code: Daten laden und Live-Abgleich
let mfaInfo = null;   // {faktor, seit} für die Anzeige unter „Sicherheit“
async function mfaPruefen(){
  if(!sb.auth.mfa) return true;
  let faktoren, alle, aal;
  try {
    const [f, a] = await Promise.all([sb.auth.mfa.listFactors(), sb.auth.mfa.getAuthenticatorAssuranceLevel()]);
    if(f.error || a.error) throw f.error || a.error;
    alle = f.data?.all || f.data?.totp || [];
    faktoren = (f.data?.totp || []).filter(x => x.status === "verified"); aal = a.data || {};
  } catch(e){
    // Ohne Verbindung kann der Code nicht geprüft werden; die Datenbank schützt sich selbst (Stufe aal2)
    console.warn("Zwei-Faktor-Prüfung nicht möglich:", e?.message || e);
    return true;
  }
  mfaInfo = faktoren[0] ? {faktor: faktoren[0]} : null;
  let bestaetigt = false; try { bestaetigt = sessionStorage.getItem(MFA_OK_KEY) === (session?.user?.id || "1"); } catch(e){}
  if(faktoren.length && aal.currentLevel === "aal2" && bestaetigt) return true;
  return new Promise(fertig => mfaDialog(faktoren[0] || null, alle, fertig));
}
async function mfaDialog(faktor, alle, fertig){
  const msg = $("#mfaMsg"), btn = $("#mfaBtn"), feld = $("#mfa_code");
  let factorId = faktor?.id || "";
  $("#mfaQr").hidden = true; $("#mfaOhne").hidden = true; feld.value = ""; msg.style.color = "";
  show("mfa");
  if(!faktor){
    // Einrichtung: übrig gebliebene, nicht bestätigte Versuche entfernen, dann neu anlegen
    $("#mfaTitel").textContent = "Zwei-Faktor einrichten";
    msg.textContent = "Einmalig: Öffnen Sie auf dem iPhone die App „Passwörter“ (oder Google/Microsoft Authenticator), fügen Sie einen Bestätigungscode hinzu und scannen Sie den QR-Code – auf dem iPhone selbst stattdessen auf „Auf diesem Gerät zur Code-App hinzufügen“ tippen. Danach den angezeigten 6-stelligen Code hier eingeben.";
    for(const f of alle.filter(x => x.status !== "verified")) await sb.auth.mfa.unenroll({factorId: f.id}).catch(() => {});
    const {data, error} = await sb.auth.mfa.enroll({factorType: "totp", friendlyName: "Kundendatenbank " + new Date().toISOString().slice(0,16).replace("T"," ")});
    if(error){
      msg.textContent = "Die Zwei-Faktor-Anmeldung konnte nicht eingerichtet werden: " + error.message + ". Bitte in Supabase unter Authentication → Multi-Factor „TOTP“ einschalten.";
      msg.style.color = "var(--bad)"; $("#mfaOhne").hidden = false;
    } else {
      factorId = data.id;
      $("#mfaQrImg").src = data.totp?.qr_code || ""; $("#mfaSecret").textContent = data.totp?.secret || "";
      // Auf dem iPhone selbst lässt sich der QR-Code nicht scannen: Link öffnet die Passwörter-App
      $("#mfaUri").hidden = !data.totp?.uri; if(data.totp?.uri) $("#mfaUri").href = data.totp.uri;
      $("#mfaQr").hidden = false;
    }
  } else {
    $("#mfaTitel").textContent = "Bestätigungscode";
    msg.textContent = "Bitte den 6-stelligen Code aus Ihrer Code-App eingeben (Eintrag „Kundendatenbank“).";
  }
  setTimeout(() => feld.focus(), 50);
  const fertigMachen = ok => { $("#mfaForm").onsubmit = null; $("#mfaOhne").onclick = null; fertig(ok); };
  $("#mfaOhne").onclick = () => fertigMachen(true);
  $("#mfaForm").onsubmit = async e => {
    e.preventDefault();
    const code = feld.value.replace(/\s/g, "");
    if(!/^\d{6}$/.test(code)){ msg.textContent = "Bitte genau 6 Ziffern eingeben."; msg.style.color = "var(--bad)"; return; }
    if(!factorId){ msg.textContent = "Kein Faktor vorhanden – bitte abmelden und neu anmelden."; return; }
    btn.disabled = true;
    const {error} = await sb.auth.mfa.challengeAndVerify({factorId, code});
    btn.disabled = false;
    if(error){
      msg.textContent = /invalid|expired|code/i.test(error.message) ? "Der Code ist falsch oder abgelaufen. Bitte den aktuellen Code eingeben." : "Prüfung fehlgeschlagen: " + error.message;
      msg.style.color = "var(--bad)"; feld.select(); return;
    }
    try { sessionStorage.setItem(MFA_OK_KEY, session?.user?.id || "1"); } catch(err){}
    if(!faktor) toast("Zwei-Faktor-Anmeldung eingerichtet");
    mfaInfo = {faktor: {id: factorId, friendly_name: faktor?.friendly_name || "", created_at: faktor?.created_at || new Date().toISOString()}};
    fertigMachen(true);
  };
}
$("#mfaAbmelden").onclick = () => $("#logoutBtn").click();

/* ---------- Auswertung: Kundenverteilung in % ----------
 * Gesamt: eigene Firma / Strober und Partner. Eigene Firma: Schulungs-, Gb-, Beratungs-, IHK-Kunden
 * (Mehrfachnennung möglich). Strober und Partner: Gb- und Schulungskunden (ohne Onlineschulung IHK).
 */
const prozent = (n, basis) => basis ? Math.round(n / basis * 1000) / 10 : 0;
const fmtProzent = p => String(p).replace(".", ",") + " %";
function balken(zeilen, basis){
  return `<div class="aw-balken">${zeilen.map(([label, n, hinweis]) => { const p = prozent(n, basis);
    return `<div class="aw-zeile" title="${esc(label)}: ${n} von ${basis} Kunden (${fmtProzent(p)})">
      <span class="aw-l">${esc(label)}${hinweis ? `<span class="sub-l">${esc(hinweis)}</span>` : ""}</span>
      <span class="aw-spur" role="img" aria-label="${esc(label)} ${fmtProzent(p)}"><span class="aw-wert" style="width:${Math.min(100, p)}%"></span></span>
      <span class="aw-z"><b>${fmtProzent(p)}</b> <span class="num">${n} von ${basis}</span></span></div>`; }).join("")}</div>`;
}
function renderAuswertung(){
  const alle = [...kunden.values()];
  const eigen = alle.filter(k => k.auftraggeber !== "strober"), strober = alle.filter(k => k.auftraggeber === "strober");
  const stroberIhk = strober.filter(k => k.stroberArt === "ihk"), stroberOhneIhk = strober.filter(k => k.stroberArt !== "ihk");
  const hat = (k, a) => a === "gb" ? k.gbKunde : (k.kundenarten || []).includes(a);
  const ohneArt = eigen.filter(k => !k.gbKunde && !(k.kundenarten || []).length).length;
  const sOhneArt = stroberOhneIhk.filter(k => !k.stroberArt).length;
  if(!alle.length) return `<div class="empty">Noch keine Kunden angelegt.</div>`;
  return `<div class="stats aw-stats">
      <div class="stat aw-stat"><span class="n">${alle.length}</span><span class="l">Kunden gesamt</span></div>
      <div class="stat aw-stat"><span class="n">${fmtProzent(prozent(eigen.length, alle.length))}</span><span class="l">Eigene Firma · ${eigen.length} Kunden</span></div>
      <div class="stat aw-stat"><span class="n">${fmtProzent(prozent(strober.length, alle.length))}</span><span class="l">Strober und Partner · ${strober.length} Kunden</span></div>
    </div>
    <section class="aw-karte"><h2>Gesamt: Anteil eigene Firma und Strober und Partner</h2><p class="hint">Anteil an allen ${alle.length} Kunden</p>
      ${balken([["Eigene Firma", eigen.length], ["Strober und Partner", strober.length, stroberIhk.length ? `davon ${stroberIhk.length} Onlineschulung IHK` : ""]], alle.length)}</section>
    <section class="aw-karte"><h2>Eigene Firma nach Kundenart</h2><p class="hint">Anteil an ${eigen.length} eigenen Kunden · ein Kunde kann mehrere Kundenarten haben, die Summe kann daher über 100 % liegen</p>
      ${eigen.length ? balken([["Schulungskunden", eigen.filter(k => hat(k, "schulung")).length], ["Gb-Kunden", eigen.filter(k => hat(k, "gb")).length],
        ["Beratungskunden", eigen.filter(k => hat(k, "beratung")).length], ["IHK-Kunden", eigen.filter(k => hat(k, "ihk")).length],
        ...(ohneArt ? [["Ohne Kundenart", ohneArt, "im Kundenfenster ergänzen"]] : [])], eigen.length) : `<div class="empty">Keine eigenen Kunden.</div>`}</section>
    <section class="aw-karte"><h2>Strober und Partner nach Kundenart</h2><p class="hint">Anteil an ${stroberOhneIhk.length} Strober-Kunden ohne Onlineschulung IHK${stroberIhk.length ? ` (${stroberIhk.length} IHK-Kunde${stroberIhk.length === 1 ? "" : "n"} nicht enthalten)` : ""}</p>
      ${stroberOhneIhk.length ? balken([["Gb-Kunden", stroberOhneIhk.filter(k => k.stroberArt === "gb").length], ["Schulungskunden", stroberOhneIhk.filter(k => k.stroberArt === "schulung").length],
        ...(sOhneArt ? [["Ohne Kundenart", sOhneArt, "im Kundenfenster ergänzen"]] : [])], stroberOhneIhk.length) : `<div class="empty">Keine Strober-Kunden.</div>`}</section>
    <p class="er-hint">Stand: ${esc(fmtDate(todayISO()))} · gezählt werden alle Kunden in der Datenbank.</p>`;
}

/* ---------- Sicherheit: Zwei-Faktor-Status und automatische Sicherungen (Erweiterung 14) ----------
 * Die Funktion „sicherung“ legt alle 10 Minuten die Änderungen und täglich eine Vollsicherung
 * im privaten Speicher „sicherungen“ ab (30 Tage). Hier: Stand anzeigen, herunterladen, jetzt sichern.
 */
function sicherungStand(){ try { return JSON.parse(einstellungen.get("sicherung_stand") || "null"); } catch(e){ return null; } }
const fmtGroesse = n => n > 1e6 ? (n / 1e6).toFixed(1).replace(".", ",") + " MB" : Math.max(1, Math.round(n / 1e3)) + " KB";
async function sicherungLaden(pfad){
  const {data, error} = await sb.storage.from("sicherungen").download(pfad);
  if(error || !data){ toast("Herunterladen fehlgeschlagen: " + (error?.message || "keine Daten")); return; }
  const name = "Kundendatenbank-Sicherung_" + pfad.replace(/^voll\//, "voll_").replace(/^aenderungen\//, "aenderungen_").replace(/\//g, "_");
  if(nativ?.dateiTeilen) return nativ.dateiTeilen(name, new Uint8Array(await data.arrayBuffer()), name);
  const datei = new File([data], name, {type: "application/json"});
  try { if(navigator.canShare && navigator.canShare({files: [datei]}) && "ontouchend" in document){ await navigator.share({files: [datei], title: name}); return; } }
  catch(err){ if(err?.name === "AbortError") return; }
  const a = document.createElement("a"); a.href = URL.createObjectURL(datei); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}
async function openSicherheit(){
  openDialog = {type: "sicherheit"};
  const st = sicherungStand();
  const mfaText = !sb.auth.mfa ? "nicht verfügbar"
    : mfaInfo?.faktor ? `✓ eingerichtet${mfaInfo.faktor.created_at ? " seit " + fmtDate(String(mfaInfo.faktor.created_at).slice(0,10)) : ""}`
    : "nicht eingerichtet";
  showModal(`
    <div class="modal-h"><h2>Sicherheit</h2><button class="x" type="button" data-close aria-label="Schließen">×</button></div>
    <div class="modal-b">
      <fieldset><legend>Zwei-Faktor-Anmeldung</legend>
        <p><b>${esc(mfaText)}</b> · Code aus der Code-App bei der Anmeldung und bei jedem Start der App.</p>
        <p class="er-hint"><button class="linkbtn" type="button" data-hilfe="zweifaktor">Hilfe zur Zwei-Faktor-Anmeldung</button> · Handy mit der Code-App verloren? In Supabase unter Authentication → Users → Benutzer → „Multi-Factor“ den Faktor löschen. Beim nächsten Anmelden richtet die App einen neuen ein.</p>
      </fieldset>
      <fieldset><legend>Automatische Sicherung</legend>
        <p>${st ? `Letzte Vollsicherung: <b>${esc(fmtZeit(st.letzte_voll))}</b>${st.voll_groesse ? ` (${esc(fmtGroesse(st.voll_groesse))})` : ""}<br>Letzte Änderungssicherung: <b>${esc(st.letzte_aenderung ? fmtZeit(st.letzte_aenderung) : "–")}</b>${st.aenderung_anzahl ? ` (${st.aenderung_anzahl} geänderte Einträge)` : ""}<br>Zuletzt geprüft: ${esc(fmtZeit(st.letzte))}`
          : "Noch keine Sicherung erfolgt. Bitte supabase-erweiterung-14.sql ausführen und die Funktion „sicherung“ anlegen (Anleitung)."}</p>
        ${st?.fehler ? `<div class="note bad">${esc(st.fehler)}</div>` : ""}
        <p class="er-hint">Alle 10 Minuten werden die Änderungen gesichert, jede Nacht alles komplett. Die Sicherungen liegen 30 Tage verschlüsselt im privaten Speicher Ihres Supabase-Projekts (Frankfurt).</p>
        <div class="tn-actions" style="margin-top:0">${canWrite() ? `<button class="btn small" type="button" id="sich_jetzt">⟳ Jetzt komplett sichern</button>` : ""}</div>
        <div id="sich_liste"><p class="er-hint">Sicherungen werden geladen …</p></div>
      </fieldset>
    </div>
    <div class="modal-f"><div class="r"><button class="btn" type="button" data-close>Schließen</button></div></div>`);
  const jetzt = $("#sich_jetzt");
  if(jetzt) jetzt.onclick = async () => {
    jetzt.disabled = true;
    const {error} = await sb.rpc("sicherung_starten");
    if(error){ jetzt.disabled = false; toast(/function|schema/i.test(error.message) ? "Die Sicherung ist noch nicht eingerichtet (Erweiterung 14 fehlt)." : errText(error)); return; }
    toast("Sicherung gestartet – sie erscheint in wenigen Sekunden in der Liste");
    setTimeout(() => { if(openDialog?.type === "sicherheit") openSicherheit(); }, 8000);
  };
  // Liste der Sicherungen (neueste zuerst)
  const box = $("#sich_liste");
  try {
    const [v, a] = await Promise.all([
      sb.storage.from("sicherungen").list("voll", {limit: 40, sortBy: {column: "name", order: "desc"}}),
      sb.storage.from("sicherungen").list("aenderungen/" + new Date().toISOString().slice(0,10), {limit: 200, sortBy: {column: "name", order: "desc"}})]);
    if(v.error) throw v.error;
    const voll = (v.data || []).filter(f => /\.json$/.test(f.name)).sort((x, y) => y.name.localeCompare(x.name));
    const heute = (a.data || []).filter(f => /\.json$/.test(f.name));
    if(openDialog?.type !== "sicherheit" || !box.isConnected) return;
    const zeit = n => { const m = n.match(/(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})/); return m ? fmtZeit(`${m[1]}T${m[2]}:${m[3]}:00Z`) : n; };
    box.innerHTML = voll.length ? `<p style="margin:10px 0 0"><b>Vollsicherungen</b> (${voll.length}) · heute ${heute.length} Änderungssicherung${heute.length === 1 ? "" : "en"}</p>
      <ul class="sich-liste">${voll.slice(0, 14).map(f => `<li><span>${esc(zeit(f.name))} <span class="num">${f.metadata?.size ? esc(fmtGroesse(f.metadata.size)) : ""}</span></span><button class="btn small" type="button" data-sich="voll/${esc(f.name)}">⬇︎ Herunterladen</button></li>`).join("")}</ul>`
      : `<p class="er-hint">Noch keine Vollsicherung vorhanden.</p>`;
    box.querySelectorAll("[data-sich]").forEach(b => b.onclick = async () => { b.disabled = true; await sicherungLaden(b.dataset.sich); b.disabled = false; });
  } catch(e){
    if(box.isConnected) box.innerHTML = `<p class="er-hint">Liste nicht verfügbar: ${esc(e?.message || String(e))}</p>`;
  }
}
$("#sicherheitBtn").onclick = () => { if(session && !offlineMode) openSicherheit(); else toast("Nur mit Verbindung verfügbar"); };

/* ---------- Anmeldung ---------- */
async function startApp(){
  appFreigegeben = false;
  if(!(await mfaPruefen())) return;
  appFreigegeben = true;
  show("app");
  $("#userMail").textContent = session.user?.email || "";
  setLive("wait");
  const tLink = (location.hash.match(/^#termin=([\w-]+)/) || [])[1];
  setView(tLink ? "termine" : (location.hash.slice(1) || "todos"), !!tLink);
  await loadAll();
  subscribe();
  if(tLink && termine.has(tLink)) openTermin(tLink);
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
  // Der Link führt immer zur Web-App (in der iPad-App gibt es keine aufrufbare Adresse)
  const ziel = ISTNATIV ? "https://jnznarf.github.io/kundendatenbank-schulungen/" : location.origin + location.pathname;
  const {error} = await sb.auth.resetPasswordForEmail(email, {redirectTo: ziel});
  $("#loginMsg").style.color = error ? "var(--bad)" : "";
  $("#loginMsg").textContent = error
    ? (/rate|seconds|zu viele/i.test(error.message) ? "Bitte etwas warten und es dann erneut versuchen." : "Senden fehlgeschlagen: " + error.message)
    : `Falls ${email} als Zugang eingerichtet ist, kommt in wenigen Minuten eine E-Mail mit einem Link (auch im Spam-Ordner nachsehen). Kommt keine: Ist genau diese Adresse in der Kundendatenbank angelegt?`;
};
// Nach dem Link aus der E-Mail: neues Passwort setzen. Mit Zwei-Faktor-Anmeldung verlangt Supabase
// dafür zuerst den Bestätigungscode (Stufe aal2).
let recoveryFaktor = null;
async function neuesPasswortZeigen(){
  show("newpw");
  $("#np_msg").textContent = ""; recoveryFaktor = null;
  try {
    const [f, a] = await Promise.all([sb.auth.mfa.listFactors(), sb.auth.mfa.getAuthenticatorAssuranceLevel()]);
    const v = (f.data?.totp || []).filter(x => x.status === "verified");
    if(v.length && a.data?.currentLevel !== "aal2") recoveryFaktor = v[0];
  } catch(e){}
  $("#np_code_f").hidden = !recoveryFaktor; $("#np_code").required = !!recoveryFaktor;
}
$("#newpwForm").addEventListener("submit", async e => {
  e.preventDefault();
  const msg = $("#np_msg"), btn = $("#np_btn"); msg.style.color = "var(--bad)"; msg.textContent = "";
  btn.disabled = true;
  try {
    if(recoveryFaktor){
      const {error} = await sb.auth.mfa.challengeAndVerify({factorId: recoveryFaktor.id, code: $("#np_code").value.trim()});
      if(error){ msg.textContent = /invalid|expired/i.test(error.message) ? "Der Bestätigungscode stimmt nicht. Bitte den aktuellen Code eingeben." : "Code-Prüfung fehlgeschlagen: " + error.message; return; }
      recoveryFaktor = null; $("#np_code_f").hidden = true;
      try { sessionStorage.setItem(MFA_OK_KEY, session?.user?.id || "1"); } catch(err){}
    }
    const {error} = await sb.auth.updateUser({password: $("#np_pw").value});
    if(error){
      msg.textContent = /aal2|insufficient/i.test(error.message + (error.code || "")) ? "Bitte zuerst den Bestätigungscode aus Ihrer Code-App eingeben."
        : /same|different/i.test(error.message) ? "Das neue Passwort muss sich vom bisherigen unterscheiden."
        : /weak|least|short/i.test(error.message) ? "Das Passwort ist zu kurz oder zu einfach (mindestens 8 Zeichen)."
        : /session|jwt|expired/i.test(error.message) ? "Der Link ist abgelaufen. Bitte auf der Anmeldeseite erneut „Passwort vergessen?“ wählen."
        : "Passwort konnte nicht gespeichert werden: " + error.message;
      if(/aal2|insufficient/i.test(error.message + (error.code || ""))) await neuesPasswortZeigen();
      return;
    }
    toast("Neues Passwort gespeichert");
    recoveryModus = false;
    history.replaceState(null, "", location.pathname + "#todos");
    startApp();
  } finally { btn.disabled = false; }
});
$("#logoutBtn").onclick = async () => {
  try { localStorage.removeItem(SNAP_KEY); sessionStorage.removeItem(MFA_OK_KEY); } catch(e){}
  if(channel){ sb.removeChannel(channel); channel = null; }
  appFreigegeben = false;
  await sb.auth.signOut();
  kunden.clear(); termine.clear(); hotels.clear(); hotelliste.clear(); einstellungen.clear(); emails.clear(); jahresberichte.clear(); emailsDa = false; plan = null; loaded = false;
  let vonPortal = false; try { vonPortal = sessionStorage.getItem(VON_PORTAL_KEY) === "1"; } catch(e){}
  if(vonPortal && !ISTNATIV) location.replace(PORTAL);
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

// Link „Passwort zurücksetzen“ aus der E-Mail: nicht die App starten, sondern das neue Passwort abfragen
let recoveryModus = /type=recovery/.test(location.hash) || /type=recovery/.test(location.search);
function boot(){
  const cfg = getConfig();
  if(!cfg){ show("setup"); return; }
  if(!window.supabase?.createClient){ show("login"); $("#loginMsg").textContent = "Programmbibliothek fehlt (vendor/supabase.js)."; return; }
  sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {auth:{persistSession:true, autoRefreshToken:true, detectSessionInUrl:true}});
  let started = false;
  sb.auth.onAuthStateChange((event, s) => {
    session = s;
    if(event === "PASSWORD_RECOVERY"){ recoveryModus = true; setTimeout(neuesPasswortZeigen, 0); return; }
    if(!s){ started = false; if(!recoveryModus) show("login"); return; }
    if(event === "TOKEN_REFRESHED" && channel){ return; }
    if(!started && !recoveryModus){ started = true; setTimeout(startApp, 0); }
  });
  // Abgelaufener oder schon benutzter Link: Supabase hängt error_code=otp_expired an
  const linkFehler = new URLSearchParams(location.hash.slice(1)).get("error_code") || new URLSearchParams(location.search).get("error_code");
  if(linkFehler){
    history.replaceState(null, "", location.pathname);
    setTimeout(() => { if(!session){ show("login"); $("#loginMsg").style.color = "var(--bad)";
      $("#loginMsg").textContent = linkFehler === "otp_expired" ? "Der Link aus der E-Mail ist abgelaufen oder wurde schon benutzt. Bitte erneut „Passwort vergessen?“ wählen und den neuen Link gleich öffnen."
        : "Der Link aus der E-Mail funktioniert nicht (" + linkFehler + "). Bitte erneut „Passwort vergessen?“ wählen."; } }, 300);
  }
  if(recoveryModus) setTimeout(() => { if(!session){ recoveryModus = false; show("login");
    $("#loginMsg").textContent = "Der Link zum Zurücksetzen ist abgelaufen oder wurde schon benutzt. Bitte erneut „Passwort vergessen?“ wählen."; $("#loginMsg").style.color = "var(--bad)"; } }, 4000);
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
  if(openDialog || document.querySelector("#modalRoot .overlay") || $("#hilfeFenster")){
    updateWartet = true;
    setStatus("Eine neue Version der App ist verfügbar. Sie wird geladen, sobald Sie dieses Fenster schließen.");
    return;
  }
  toast("Neue Version wird geladen …");
  setTimeout(() => location.reload(), 700);
}
$("#appVersion").textContent = "Version " + APP_VERSION;

/* ---------- Hilfe: Nutzerhandbuch (hilfe/handbuch.html) und Anleitung (hilfe/index.html) mit Suche als Fenster über der App ----------
 * Jeder Knopf mit data-hilfe öffnet sie; der Wert ist ein Sprungziel (z. B. "zweifaktor").
 * Standard ist das Nutzerhandbuch; oben in der Hilfe lässt sich zur Anleitung (Verwaltung) umschalten.
 */
const HILFE_ZIELE = {zweifaktor: "k1c", "f-app": "k1"};   // Sprungziele der Anleitung → Kapitel im Nutzerhandbuch
function openHilfe(ziel){
  if($("#hilfeFenster")) return;
  const d = document.createElement("div");
  d.id = "hilfeFenster"; d.className = "hilfe-fenster";
  const anker = ziel ? (HILFE_ZIELE[ziel] || ziel) : "";
  d.innerHTML = `<iframe src="hilfe/handbuch.html?v=${encodeURIComponent(APP_VERSION)}${anker ? "#" + encodeURIComponent(anker) : ""}" title="Hilfe"></iframe>`;
  d.addEventListener("click", e => { if(e.target === d) hilfeZu(); });
  document.body.append(d);
  document.addEventListener("keydown", hilfeEsc);
  d.querySelector("iframe").addEventListener("load", e => { try { e.target.contentWindow.focus(); } catch(err){} });
}
function hilfeZu(){
  const d = $("#hilfeFenster"); if(!d) return;
  d.remove(); document.removeEventListener("keydown", hilfeEsc);
  if(updateWartet && !openDialog) neuLaden();
}
function hilfeEsc(e){ if(e.key === "Escape") hilfeZu(); }
window.addEventListener("message", e => { if(e.origin === location.origin && e.data && e.data.hilfe === "schliessen") hilfeZu(); });
document.addEventListener("click", e => { const b = e.target.closest("[data-hilfe]"); if(b){ e.preventDefault(); openHilfe(b.dataset.hilfe); } });
if(!ISTNATIV && "serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")){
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
/* ---------- App (iPhone/iPad/Mac): Zusatzfunktionen nachladen ---------- */
const skriptLaden = src => new Promise((ok, fehler) => { const el = document.createElement("script"); el.src = src; el.onload = ok; el.onerror = () => fehler(new Error(src)); document.head.appendChild(el); });
// Die App-Funktionen liegen im eigenen Projekt "kundendatenbank-app" (GitHub Pages)
const NATIV_BASIS = "https://jnznarf.github.io/kundendatenbank-app/";
async function nativStarten(){
  const v = "?v=" + APP_VERSION + "-" + Math.floor(Date.now() / 3600e3);
  try {
    await skriptLaden(NATIV_BASIS + "vendor/capacitor/capacitor.js" + v);
    await skriptLaden(NATIV_BASIS + "vendor/capacitor/synapse.js" + v);
    window.synapse = window.outsystemsSynapse;
    await Promise.all(["app","app-launcher","filesystem","local-notifications","share","splash-screen","biometric","calendar"].map(n => skriptLaden(NATIV_BASIS + `vendor/capacitor/${n}.js${v}`)));
    await skriptLaden(NATIV_BASIS + "nativ.js" + v);
    nativ = window.KDBNativ;
    nativ.init({
      APP_VERSION, HOTEL_VORLAUF_TAGE, ITEMS,
      termine: () => termine, kunden: () => kunden, geladen: () => loaded && !offlineMode,
      kName, fmtDate, todayISO, hotelOffen, toast, render, neuLaden,
      appUrl: () => location.origin + location.pathname,
      terminOeffnen: id => { const los = () => { if(termine.has(id)){ setView("termine"); openTermin(id); } }; loaded ? los() : setTimeout(los, 2500); }
    });
    if(loaded && !openDialog) render();
  } catch(e){
    console.warn("App-Funktionen nicht geladen:", e?.message || e);
    document.documentElement.classList.remove("nativ-sperre");
  }
}
boot();
if(ISTNATIV) nativStarten();
})();
