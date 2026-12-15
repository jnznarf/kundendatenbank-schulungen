// =====================================================================
// E-Mail-Filter für den automatischen Abruf (ohne Abhängigkeiten).
// Entscheidet, ob eine E-Mail in die Kundendatenbank übernommen wird,
// ordnet sie einem Kunden zu und erkennt Terminwünsche im Text.
// Wird von index.ts (Supabase Edge Function) verwendet.
// =====================================================================

// Standardwerte der Kriterien (in der App unter „E-Mails → Kriterien“ änderbar)
export const STANDARD = {
  mail_aktiv: "1",
  // "alle" = alle E-Mails bekannter Kunden · "stichwort" = nur E-Mails mit einem Stichwort
  mail_modus: "alle",
  // Unbekannte Absender mit Stichwort als „nicht zugeordnet“ übernehmen
  mail_unbekannte: "1",
  mail_stichworte: "Schulung, Termin, Terminanfrage, Unterweisung, ADR, Gefahrgut, Fortbildung, Kurs, Seminar, Begehung, Audit, Angebot, Anfrage, Gefahrgutbeauftragter, Ladungssicherung, IATA, IMDG",
  mail_ausschluss: "noreply, no-reply, donotreply, do-not-reply, newsletter, mailer-daemon, postmaster, Abwesenheitsnotiz, Automatische Antwort, Out of Office, Unzustellbar, Undeliverable, Delivery Status Notification",
  mail_ordner: "INBOX",
  mail_start_tage: "30"
};

// Freemail-Domains: hier ist die Domain kein Hinweis auf die Firma
const FREEMAIL = new Set(["gmail.com","googlemail.com","web.de","gmx.de","gmx.net","gmx.at","gmx.ch","t-online.de","outlook.com","outlook.de",
  "hotmail.com","hotmail.de","live.com","live.de","msn.com","yahoo.com","yahoo.de","icloud.com","me.com","mac.com","aol.com","aol.de",
  "freenet.de","arcor.de","online.de","posteo.de","mailbox.org","1und1.de","vodafone.de","kabelmail.de","email.de","protonmail.com","proton.me"]);

const liste = s => String(s || "").split(/[,;\n]+/).map(x => x.trim()).filter(Boolean);
export const adressen = s => (String(s || "").toLowerCase().match(/[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || []);
const domainVon = a => (String(a).split("@")[1] || "").toLowerCase();
const klein = s => String(s || "").toLowerCase();

// HTML in lesbaren Text umwandeln (für E-Mails ohne Textteil)
export function htmlZuText(html){
  return String(html || "")
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|tr|li|h\d|table|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/&auml;/g, "ä").replace(/&ouml;/g, "ö").replace(/&uuml;/g, "ü").replace(/&Auml;/g, "Ä").replace(/&Ouml;/g, "Ö").replace(/&Uuml;/g, "Ü").replace(/&szlig;/g, "ß")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

// Zitierten Verlauf (frühere E-Mails unter der Antwort) abschneiden
export function zitatEntfernen(text){
  const zeilen = String(text || "").replace(/\r/g, "").split("\n");
  const out = [];
  for(let i = 0; i < zeilen.length; i++){
    const z = zeilen[i].trim();
    if(/^>/.test(z)) continue;
    if(/^(am|on)\s.{4,160}\s(schrieb|wrote|a écrit)\s*.*:$/i.test(z)) break;
    if(/^-{2,}\s*(ursprüngliche nachricht|original message|weitergeleitete nachricht|forwarded message)/i.test(z)) break;
    if(/^_{5,}$/.test(z)) break;
    // Outlook: Kopfblock „Von: … / Gesendet: … / An: …“
    if(/^(von|from)\s*:/i.test(z) && zeilen.slice(i + 1, i + 5).some(x => /^\s*(gesendet|sent|datum|date|an|to|betreff|subject)\s*:/i.test(x))) break;
    out.push(zeilen[i]);
  }
  return out.join("\n").trim();
}

// Kunden zuordnen: erst genaue Adresse, dann gleiche Firmen-Domain (nur wenn eindeutig)
export function kundeZuordnen(von, kunden){
  const a = klein(von).trim();
  if(!a) return {kundeId: null, zuordnung: ""};
  const genau = kunden.filter(k => adressen(`${k.email} ${k.email2}`).includes(a));
  if(genau.length === 1) return {kundeId: genau[0].id, zuordnung: "adresse"};
  if(genau.length > 1) return {kundeId: null, zuordnung: "", kandidaten: genau.map(k => k.id)};
  const d = domainVon(a);
  if(!d || FREEMAIL.has(d)) return {kundeId: null, zuordnung: ""};
  const perDomain = kunden.filter(k => adressen(`${k.email} ${k.email2}`).some(x => domainVon(x) === d));
  if(perDomain.length === 1) return {kundeId: perDomain[0].id, zuordnung: "domain"};
  return {kundeId: null, zuordnung: "", kandidaten: perDomain.map(k => k.id)};
}

// Stichworte am Wortanfang suchen („Schulung“ findet auch „Schulungstermin“)
export function stichworteFinden(text, worte){
  const t = klein(text);
  return liste(worte).filter(w => {
    const e = klein(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-zäöüß0-9])${e}`, "i").test(t);
  });
}

// Automatische E-Mails, Newsletter und Ausschluss-Begriffe erkennen
export function ausschlussGrund(mail, ausschluss){
  const h = mail.header || {};
  if(h["auto-submitted"] && !/^no$/i.test(h["auto-submitted"])) return "automatische E-Mail";
  if(h["list-unsubscribe"] || h["list-id"]) return "Newsletter / Verteiler";
  if(/bulk|list|junk/i.test(h["precedence"] || "")) return "Massen-E-Mail";
  const absender = klein(mail.von);
  const betreff = klein(mail.betreff);
  for(const w of liste(ausschluss)){ const x = klein(w); if(absender.includes(x) || betreff.includes(x)) return `Ausschluss „${w}“`; }
  return "";
}

/* ---------- Terminwünsche erkennen ---------- */
const MONATE = [["januar","jan"],["februar","feb"],["märz","maerz","mär","mrz"],["april","apr"],["mai"],["juni","jun"],["juli","jul"],["august","aug"],["september","sept","sep"],["oktober","okt"],["november","nov"],["dezember","dez"]];
const MONAT_RE = MONATE.flat().sort((a, b) => b.length - a.length).join("|");
const monatNr = s => { s = klein(s).replace(/\.$/, ""); return MONATE.findIndex(v => v.includes(s)) + 1; };
const iso = d => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
const utc = (j, m, t) => new Date(Date.UTC(j, m - 1, t));
const gueltig = (j, m, t) => { const d = utc(j, m, t); return d.getUTCMonth() === m - 1 && d.getUTCDate() === t ? d : null; };
const jahrVoll = j => j === undefined || j === "" ? null : (+j < 100 ? 2000 + +j : +j);
// Ohne Jahresangabe: nächstes Vorkommen ab dem E-Mail-Datum (bis 30 Tage zurück gilt noch das laufende Jahr)
function jahrRaten(m, t, bezug){
  const j = bezug.getUTCFullYear();
  const d = utc(j, m, t);
  return (d.getTime() < bezug.getTime() - 30 * 864e5) ? j + 1 : j;
}
function kwZuDatum(kw, jahr){
  const jan4 = utc(jahr, 1, 4);
  const montag = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 864e5 + (kw - 1) * 7 * 864e5);
  return [montag, new Date(montag.getTime() + 4 * 864e5)];   // Montag bis Freitag
}

export function termineFinden(text, bezugsdatum){
  const bezug = new Date(bezugsdatum || Date.now());
  const heute = utc(bezug.getUTCFullYear(), bezug.getUTCMonth() + 1, bezug.getUTCDate());
  const grenze = new Date(heute.getTime() + 2 * 365 * 864e5);
  let t = String(text || "").replace(/ /g, " ");
  const gefunden = [];
  // Treffer aus dem Text entfernen, damit spätere Muster sie nicht erneut finden
  const nimm = (re, fn) => { t = t.replace(re, (...m) => { const r = fn(...m); if(r) gefunden.push({...r, text: m[0].replace(/\s+/g, " ").trim()}); return r === false ? m[0] : " ".repeat(m[0].length); }); };
  const D = `(\\d{1,2})\\.\\s?(\\d{1,2})\\.\\s?(\\d{4}|\\d{2}(?![\\d]))?`;   // 12.03.2027 / 12.3.27 / 12.03.
  const ohneZahl = "(?![\\d.,:]*\\d)";

  // 1) Zeitraum mit zwei vollständigen Daten: 12.03.2027 – 14.03.2027 / 12.03. bis 14.03.2027
  nimm(new RegExp(`(?<![\\d.])${D}\\s*(?:-|–|—|bis)\\s*${D}${ohneZahl}`, "gi"), (_, t1, m1, j1, t2, m2, j2) => {
    const jb = jahrVoll(j2) ?? jahrVoll(j1); const ja = jahrVoll(j1) ?? jb;
    const a = gueltig(ja ?? jahrRaten(+m1, +t1, heute), +m1, +t1); const b = gueltig(jb ?? jahrRaten(+m2, +t2, heute), +m2, +t2);
    return a && b && b >= a ? {art: "zeitraum", von: iso(a), bis: iso(b)} : false;
  });
  // 2) Zeitraum im selben Monat: 12.–14.03.2027 / 12. bis 14.3.
  nimm(new RegExp(`(?<![\\d.])(\\d{1,2})\\.?\\s*(?:-|–|—|bis)\\s*${D}${ohneZahl}`, "gi"), (_, t1, t2, m, j) => {
    const jahr = jahrVoll(j) ?? jahrRaten(+m, +t2, heute);
    const a = gueltig(jahr, +m, +t1), b = gueltig(jahr, +m, +t2);
    return a && b && b >= a ? {art: "zeitraum", von: iso(a), bis: iso(b)} : false;
  });
  // 3) Zeitraum mit Monatsnamen: 12. bis 14. März 2027 / 12.–14. März
  nimm(new RegExp(`(?<![\\d.])(\\d{1,2})\\.?\\s*(?:-|–|—|bis)\\s*(\\d{1,2})\\.\\s*(${MONAT_RE})\\.?(?:\\s+(\\d{4}))?(?![a-zäöü])`, "gi"), (_, t1, t2, mn, j) => {
    const m = monatNr(mn); const jahr = jahrVoll(j) ?? jahrRaten(m, +t2, heute);
    const a = gueltig(jahr, m, +t1), b = gueltig(jahr, m, +t2);
    return a && b && b >= a ? {art: "zeitraum", von: iso(a), bis: iso(b)} : false;
  });
  // 4) Einzelnes Datum mit Monatsnamen: 12. März 2027 / 12. Mrz.
  nimm(new RegExp(`(?<![\\d.])(\\d{1,2})\\.\\s*(${MONAT_RE})\\.?(?:\\s+(\\d{4}))?(?![a-zäöü])`, "gi"), (_, tg, mn, j) => {
    const m = monatNr(mn); const d = gueltig(jahrVoll(j) ?? jahrRaten(m, +tg, heute), m, +tg);
    return d ? {art: "tag", von: iso(d), bis: iso(d)} : false;
  });
  // 5) Einzelnes Datum: 12.03.2027 / 12.3. (nicht: 1.3 ADR, 8.2.1, 10.30 Uhr)
  nimm(new RegExp(`(?<![\\d.])${D}(?![\\d]|\\s?Uhr)(?!\\.\\d)`, "gi"), (_, tg, m, j) => {
    if(!j && !/\.\s?$/.test(_)) return false;
    const d = gueltig(jahrVoll(j) ?? jahrRaten(+m, +tg, heute), +m, +tg);
    return d ? {art: "tag", von: iso(d), bis: iso(d)} : false;
  });
  // 6) Kalenderwochen: KW 11 / KW 11–13 / Kalenderwoche 11/2027
  nimm(/\b(?:KW|Kalenderwoche)\s*(\d{1,2})(?:\s*(?:-|–|bis)\s*(?:KW\s*)?(\d{1,2}))?(?:\s*[/.,]?\s*(?:20)?(\d{2})(?!\d))?/gi, (_, k1, k2, j) => {
    const a = +k1, b = +(k2 || k1); if(a < 1 || b > 53 || b < a) return false;
    let jahr = j ? 2000 + +j : heute.getUTCFullYear();
    if(!j && kwZuDatum(b, jahr)[1] < heute) jahr++;
    return {art: "woche", von: iso(kwZuDatum(a, jahr)[0]), bis: iso(kwZuDatum(b, jahr)[1]), kw: a === b ? `KW ${a}` : `KW ${a}–${b}`};
  });
  // 7) Monat: „im März“, „Anfang April“, „Mitte Mai 2027“, „Ende Juni“, „März 2027“
  nimm(new RegExp(`\\b(?:(anfang|mitte|ende|im|in|monat)\\s+(${MONAT_RE})\\.?(?:\\s+(\\d{4}))?|(${MONAT_RE})\\.?\\s+(\\d{4}))(?![a-zäöü\\d])`, "gi"), (_, wann, mn1, j1, mn2, j2) => {
    const m = monatNr(mn1 || mn2); if(!m) return false;
    let jahr = jahrVoll(j1 || j2); const letzter = (j) => new Date(Date.UTC(j, m, 0)).getUTCDate();
    if(!jahr){ jahr = heute.getUTCFullYear(); if(utc(jahr, m, letzter(jahr)) < heute) jahr++; }
    const w = klein(wann);
    const [a, b] = w === "anfang" ? [1, 10] : w === "mitte" ? [11, 20] : w === "ende" ? [21, letzter(jahr)] : [1, letzter(jahr)];
    return {art: "monat", von: iso(utc(jahr, m, a)), bis: iso(utc(jahr, m, b)), monat: `${w === "anfang" ? "Anfang " : w === "mitte" ? "Mitte " : w === "ende" ? "Ende " : ""}${["Januar","Februar","März","April","Mai","Juni","Juli","August","September","Oktober","November","Dezember"][m - 1]} ${jahr}`};
  });

  // Nur künftige Termine (ab E-Mail-Datum), höchstens 2 Jahre voraus, ohne Doppelte
  const gesehen = new Set();
  return gefunden
    .filter(g => g.bis >= iso(heute) && g.von <= iso(grenze))
    .filter(g => { const k = g.art + g.von + g.bis; if(gesehen.has(k)) return false; gesehen.add(k); return true; })
    .sort((a, b) => a.von.localeCompare(b.von))
    .slice(0, 12);
}

const ANFRAGE = /termin|schulung|unterweisung|kurs|seminar|fortbildung|begehung|audit|besuch|verfügbar|möglich|frei\b|zeit|datum|kw\b|kalenderwoche|vorschlag|angebot|anfrage/i;

// Gesamtprüfung einer E-Mail
// mail: {von, vonName, betreff, text, datum, header}
export function mailPruefen(mail, kunden, einst){
  const e = {...STANDARD, ...(einst || {})};
  const grund = ausschlussGrund(mail, e.mail_ausschluss);
  if(grund) return {speichern: false, grund};
  const text = zitatEntfernen(mail.text);
  const z = kundeZuordnen(mail.von, kunden);
  const stichworte = stichworteFinden(`${mail.betreff}\n${text}`, e.mail_stichworte);
  if(z.kundeId){
    if(e.mail_modus === "stichwort" && !stichworte.length) return {speichern: false, grund: "Kunde, aber kein Stichwort"};
  } else {
    if(e.mail_unbekannte !== "1") return {speichern: false, grund: "kein bekannter Kunde"};
    if(!stichworte.length) return {speichern: false, grund: "unbekannter Absender ohne Stichwort"};
  }
  const terminwuensche = termineFinden(`${mail.betreff}\n${text}`, mail.datum);
  const kategorie = terminwuensche.length && ANFRAGE.test(`${mail.betreff}\n${text}`) ? "terminanfrage" : "allgemein";
  return {speichern: true, kundeId: z.kundeId, zuordnung: z.zuordnung, stichworte, terminwuensche, kategorie, text};
}
