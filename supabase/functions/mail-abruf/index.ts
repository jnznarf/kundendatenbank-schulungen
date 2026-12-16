// =====================================================================
// Supabase Edge Function „mail-abruf“
// Liest neue E-Mails aus einem oder mehreren Postfächern (all-inkl, IMAP,
// lesend), prüft sie nach den Kriterien aus der App und legt passende
// E-Mails in der Tabelle „emails“ als offene E-Mails beim Kunden ab.
// In der App gelöschte E-Mails (Status „loeschen“, Erweiterung 13) werden
// im Postfach in den Papierkorb verschoben und danach aus „emails“ entfernt.
//
// Aufruf: alle 10 Minuten durch die Datenbank (pg_cron, Erweiterung 10)
// und über „Jetzt abrufen“ in der App. Jeder Aufruf muss das Geheimnis
// aus dem Tresor (Vault) mitsenden.
//
// Zugangsdaten (Edge Functions → Secrets), erstes Postfach:
//   IMAP_HOST      z. B. w0123456.kasserver.com
//   IMAP_USER      Postfach-Name (z. B. m0123456) oder E-Mail-Adresse
//   IMAP_PASSWORT  Passwort des Postfachs
//   IMAP_PORT      optional, Standard 993 (SSL)
//   IMAP_NAME      optional, Anzeigename in der App (sonst IMAP_USER)
// Weitere Postfächer genauso mit IMAP2_…, IMAP3_… bis IMAP5_…
// (z. B. IMAP2_HOST, IMAP2_USER, IMAP2_PASSWORT).
// =====================================================================
import { ImapFlow } from "npm:imapflow@2.12.2";
import PostalMime from "npm:postal-mime@4.2.1";
import { createClient } from "npm:@supabase/supabase-js@2.119.2";
import { STANDARD, adressen, htmlZuText, mailPruefen } from "./mailfilter.js";

const MAX_GROESSE = 5 * 1024 * 1024;   // größere E-Mails (Anhänge): nur Kopfdaten
const ZEITBUDGET_MS = 100_000;         // danach weiter beim nächsten Abruf (für alle Postfächer zusammen)
const AUSZUG_ZEICHEN = 4000;
const GESAMTFRIST_MS = 125_000;        // spätestens dann Abbruch mit Fehlermeldung (Supabase-Grenze: 150 s)
const MIN_REST_MS = 25_000;            // weniger Zeit übrig: Postfach erst beim nächsten Abruf

// Wartet höchstens ms Millisekunden, sonst Fehler mit dem Namen des Schritts
function mitFrist<T>(p: PromiseLike<T>, ms: number, schritt: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    Promise.resolve(p).finally(() => clearTimeout(t)),
    new Promise<T>((_, nein) => { t = setTimeout(() => nein(new Error(`Zeitüberschreitung bei „${schritt}“`)), ms); }),
  ]);
}

const antwort = (status: number, daten: unknown) =>
  new Response(JSON.stringify(daten), { status, headers: { "Content-Type": "application/json" } });

type Postfach = { key: string; vor: string; name: string; host: string; user: string; pass: string; port: number };
type PfStand = { name?: string; ordner?: string; uidValidity?: string; letzteUid?: number; neu?: number; geprueft?: number;
  rest?: number; geloescht?: number; fehler?: string | null; hinweis?: string | null; zeit?: string };

// Postfächer aus den Secrets: IMAP_… (1), IMAP2_… bis IMAP5_…
function postfaecherLesen(): { liste: Postfach[]; unvollstaendig: string[] } {
  const liste: Postfach[] = [], unvollstaendig: string[] = [];
  for (const nr of ["", "2", "3", "4", "5"]) {
    const vor = `IMAP${nr}_`;
    const host = (Deno.env.get(vor + "HOST") || "").trim(), user = (Deno.env.get(vor + "USER") || "").trim();
    const pass = Deno.env.get(vor + "PASSWORT") || "";
    if (!host && !user && !pass) continue;
    if (!host || !user || !pass) { unvollstaendig.push(`${vor}HOST, ${vor}USER, ${vor}PASSWORT`); continue; }
    liste.push({ key: "p" + (nr || "1"), vor, name: (Deno.env.get(vor + "NAME") || "").trim() || user, host, user, pass,
      port: +(Deno.env.get(vor + "PORT") || 993) });
  }
  return { liste, unvollstaendig };
}

type Loeschauftrag = { id: string; message_id: string; ordner: string; uid: number | null; postfach: string };
const ohneKlammern = (m: string) => String(m || "").trim().replace(/^<|>$/g, "").toLowerCase();
// Ersatz-Kennung „uidValidity-uid@ordner“ (E-Mails ohne Message-ID) – siehe unten beim Speichern
const ersatzKennung = (m: string) => /^\d+-\d+@/.test(m || "");

// Papierkorb des Postfachs finden (Sonderordner \Trash, sonst üblicher Name), notfalls anlegen
// deno-lint-ignore no-explicit-any
async function papierkorbFinden(client: any): Promise<string> {
  const boxen = (await client.list()) as { path: string; specialUse?: string; flags?: Set<string> }[];
  const sonder = boxen.find((b) => b.specialUse === "\\Trash" || b.flags?.has?.("\\Trash"));
  if (sonder) return sonder.path;
  const name = boxen.find((b) => /^(inbox[./])?(trash|papierkorb|gel(ö|oe)schte (elemente|objekte|e-mails)|deleted( items| messages)?)$/i.test(b.path));
  if (name) return name.path;
  await client.mailboxCreate("Trash");
  return "Trash";
}

// Löschaufträge eines Postfachs: E-Mail per UID suchen (zur Sicherheit über die Message-ID prüfen),
// in den Papierkorb verschieben. Rückgabe: erledigte Aufträge (verschoben oder im Postfach nicht mehr vorhanden)
// deno-lint-ignore no-explicit-any
async function inPapierkorb(client: any, auftraege: Loeschauftrag[], frist: (s: string) => (p: PromiseLike<any>) => Promise<any>) {
  const erledigt: string[] = [], fehler: Record<string, string> = {};
  const papierkorb = await frist("Papierkorb suchen")(papierkorbFinden(client));
  const nachOrdner = new Map<string, Loeschauftrag[]>();
  for (const a of auftraege) nachOrdner.set(a.ordner || "INBOX", [...(nachOrdner.get(a.ordner || "INBOX") || []), a]);
  for (const [ordner, liste] of nachOrdner) {
    // Liegt die E-Mail schon im Papierkorb: nur aus der App entfernen
    if (ordner === papierkorb) { erledigt.push(...liste.map((a) => a.id)); continue; }
    let lock;
    try { lock = await frist(`Ordner „${ordner}“ zum Verschieben öffnen`)(client.getMailboxLock(ordner)); }
    catch (e) { for (const a of liste) fehler[a.id] = `Ordner „${ordner}“ nicht gefunden: ${(e as Error)?.message || e}`; continue; }
    try {
      const uidValidity = String((client.mailbox as { uidValidity: bigint | number }).uidValidity);
      for (const a of liste) {
        try {
          let uid: number | null = null;
          if (ersatzKennung(a.message_id)) {
            // Ohne Message-ID: UID gilt nur, solange das Postfach nicht neu aufgebaut wurde
            if (a.uid && a.message_id.startsWith(uidValidity + "-")) uid = Number(a.uid);
          } else {
            if (a.uid) {
              const m = await frist("E-Mail prüfen")(client.fetchOne(String(a.uid), { uid: true, envelope: true }, { uid: true }));
              if (m && ohneKlammern((m as { envelope?: { messageId?: string } }).envelope?.messageId || "") === ohneKlammern(a.message_id)) uid = Number(a.uid);
            }
            if (!uid) {
              const treffer = ((await frist("E-Mail suchen")(client.search({ header: { "message-id": a.message_id } }, { uid: true }))) || []) as number[];
              uid = treffer.length ? treffer[0] : null;
            }
          }
          if (uid) await frist("In den Papierkorb verschieben")(client.messageMove(String(uid), papierkorb, { uid: true }));
          erledigt.push(a.id);   // verschoben – oder im Postfach schon nicht mehr vorhanden
        } catch (e) {
          fehler[a.id] = String((e as Error)?.message || e);
        }
      }
    } finally {
      lock.release();
    }
  }
  return { erledigt, fehler, papierkorb };
}

Deno.serve(async (req) => {
  const start = Date.now();
  // Nur Aufrufe mit dem Geheimnis aus dem Tresor zulassen
  const geheimnis = req.headers.get("x-abruf-geheimnis") || "";
  if (geheimnis.length < 32) return antwort(401, { fehler: "nicht berechtigt" });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const { data: ok, error: pErr } = await mitFrist(sb.rpc("mail_abruf_pruefen", { geheimnis }), 15_000, "Prüfung des Geheimnisses");
  if (ok !== true) return antwort(401, { fehler: "nicht berechtigt", grund: pErr?.message });

  const { data: zeilen } = await mitFrist(sb.from("einstellungen").select("schluessel, wert").like("schluessel", "mail_%"), 15_000, "Einstellungen lesen");
  const einst: Record<string, string> = { ...STANDARD };
  for (const z of zeilen || []) if (z.wert !== "" || z.schluessel === "mail_abruf_stand") einst[z.schluessel] = z.wert;
  let stand: Record<string, unknown> = {};
  try { stand = JSON.parse(einst.mail_abruf_stand || "{}"); } catch { stand = {}; }
  // Stand je Postfach; ältere Fassung (nur ein Postfach) übernehmen
  const pfStand: Record<string, PfStand> = (stand.postfaecher && typeof stand.postfaecher === "object")
    ? stand.postfaecher as Record<string, PfStand>
    : (stand.letzteUid ? { p1: { ordner: stand.ordner as string, uidValidity: stand.uidValidity as string, letzteUid: Number(stand.letzteUid) } } : {});

  const standSpeichern = async (neu: Record<string, unknown>) => {
    stand = { ...stand, ...neu, postfaecher: pfStand, zeit: new Date().toISOString() };
    for (const alt of ["ordner", "uidValidity", "letzteUid"]) delete stand[alt];
    await mitFrist(sb.from("einstellungen").upsert({ schluessel: "mail_abruf_stand", wert: JSON.stringify(stand) }), 15_000, "Stand speichern")
      .catch((e) => console.error("Stand nicht gespeichert:", e));
  };

  // In der App gelöschte E-Mails (Erweiterung 13; fehlt die Spalte, gibt es keine Aufträge)
  const { data: loeschDaten } = await mitFrist(
    sb.from("emails").select("id, message_id, ordner, uid, postfach").eq("status", "loeschen").limit(500), 15_000, "Löschaufträge lesen")
    .catch(() => ({ data: null }));
  const loeschAuftraege = (loeschDaten || []) as Loeschauftrag[];
  const abrufAus = einst.mail_aktiv === "0";
  if (abrufAus && !loeschAuftraege.length) {
    await standSpeichern({ fehler: null, hinweis: "Abruf ist ausgeschaltet", neu: 0, laeuft: false });
    return antwort(200, { aus: true });
  }
  const { liste, unvollstaendig } = postfaecherLesen();
  if (!liste.length) {
    await standSpeichern({ laeuft: false, fehler: unvollstaendig.length
      ? `Zugangsdaten unvollständig (${unvollstaendig.join("; ")} unter Edge Functions → Secrets)`
      : "Zugangsdaten zum Postfach fehlen (IMAP_HOST, IMAP_USER, IMAP_PASSWORT unter Edge Functions → Secrets)" });
    return antwort(500, { fehler: "Zugangsdaten fehlen" });
  }
  // Nicht mehr eingerichtete Postfächer aus der Anzeige nehmen
  for (const k of Object.keys(pfStand)) if (!liste.some((p) => p.key === k)) delete pfStand[k];
  // Löschauftrag gehört zu diesem Postfach? (ohne Angabe: erstes Postfach)
  const gehoertZu = (a: Loeschauftrag, pf: Postfach) => liste.length === 1 || a.postfach === pf.name || (!a.postfach && pf.key === "p1")
    || (!liste.some((p) => p.name === a.postfach) && pf.key === liste[0].key);

  const { data: kunden, error: kErr } = await sb.from("kunden").select("id, name, email, email2");
  if (kErr) {
    await standSpeichern({ laeuft: false, fehler: "Kunden konnten nicht gelesen werden: " + kErr.message });
    return antwort(500, { fehler: kErr.message });
  }

  const ordner = einst.mail_ordner || "INBOX";
  let mitPostfachSpalte = true;   // Spalte „postfach“ kommt mit Erweiterung 11
  let schritt = "Start";
  const mehrere = liste.length > 1;
  const schrittName = (pf: Postfach, s: string) => (mehrere ? `${pf.name}: ` : "") + s;
  await standSpeichern({ laeuft: true, schritt: "Start" });

  // Ein Postfach abrufen. Fehler bleiben bei diesem Postfach, die anderen laufen weiter.
  async function postfachAbrufen(pf: Postfach, frist: number): Promise<PfStand> {
    const alt = pfStand[pf.key] || {};
    const erg: PfStand = { name: pf.name, ordner, uidValidity: alt.uidValidity, letzteUid: Number(alt.letzteUid || 0), neu: 0, geprueft: 0, rest: 0, geloescht: 0 };
    const auftraege = loeschAuftraege.filter((a) => gehoertZu(a, pf));
    if (abrufAus && !auftraege.length) return { ...alt, name: pf.name, neu: 0, geprueft: 0, hinweis: "Abruf ist ausgeschaltet", fehler: null };
    if (frist - Date.now() < MIN_REST_MS) {
      return { ...alt, name: pf.name, neu: 0, geprueft: 0, hinweis: "Zeit reichte nicht – wird beim nächsten Abruf geprüft", fehler: alt.fehler ?? null };
    }
    const client = new ImapFlow({
      host: pf.host, port: pf.port, secure: true,
      auth: { user: pf.user, pass: pf.pass }, logger: false, disableAutoIdle: true,
      connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 60_000,
    });
    // Notbremse: Verbindung schließen, bevor Supabase die Funktion abbricht
    let fertig = false;
    const notbremse = setTimeout(() => {
      if (fertig) return;
      console.error("Zeitüberschreitung bei", schritt);
      try { client.close(); } catch { /* egal */ }
    }, Math.max(5_000, start + GESAMTFRIST_MS - Date.now()));
    const setzeSchritt = async (s: string, speichern = false) => {
      schritt = schrittName(pf, s);
      console.log(schritt);
      if (speichern) await standSpeichern({ schritt });
    };
    try {
      await setzeSchritt(`Verbindung und Anmeldung am Postfach (${pf.host}:${pf.port})`, mehrere);
      await mitFrist(client.connect(), 40_000, schritt);
      // In der App gelöschte E-Mails in den Papierkorb verschieben, dann aus der Datenbank entfernen
      if (auftraege.length) {
        await setzeSchritt(`${auftraege.length} gelöschte E-Mail${auftraege.length === 1 ? "" : "s"} in den Papierkorb verschieben`, true);
        try {
          const r = await inPapierkorb(client, auftraege, (s) => (p) => mitFrist(p, 30_000, schrittName(pf, s)));
          if (r.erledigt.length) {
            const { error } = await sb.from("emails").delete().in("id", r.erledigt);
            if (error) throw new Error("Entfernen aus der Datenbank fehlgeschlagen: " + error.message);
          }
          for (const [id, text] of Object.entries(r.fehler)) await sb.from("emails").update({ loesch_fehler: text.slice(0, 300) }).eq("id", id);
          erg.geloescht = r.erledigt.length;
          if (Object.keys(r.fehler).length) erg.hinweis = `${Object.keys(r.fehler).length} E-Mail(s) konnten nicht in den Papierkorb verschoben werden`;
        } catch (e) {
          console.error("Löschen fehlgeschlagen:", e);
          erg.hinweis = "Löschen im Postfach fehlgeschlagen: " + String((e as Error)?.message || e);
        }
      }
      if (abrufAus) {
        fertig = true; clearTimeout(notbremse);
        await mitFrist(client.logout(), 10_000, "Abmelden").catch(() => {});
        return { ...alt, name: pf.name, neu: 0, geprueft: 0, geloescht: erg.geloescht, fehler: null, hinweis: erg.hinweis || "Abruf ist ausgeschaltet", zeit: new Date().toISOString() };
      }
      // Lesend öffnen: E-Mails bleiben ungelesen, beim Abruf wird nichts verschoben oder gelöscht
      await setzeSchritt(`Ordner „${ordner}“ öffnen`);
      const lock = await mitFrist(client.getMailboxLock(ordner, { readOnly: true }), 30_000, schritt);
      try {
        const box = client.mailbox as { uidValidity: bigint | number };
        // Neues Postfach, anderer Ordner oder Postfach neu aufgebaut: von vorn beginnen
        if (String(box.uidValidity) !== String(erg.uidValidity || "") || alt.ordner !== ordner) {
          erg.uidValidity = String(box.uidValidity); erg.letzteUid = 0;
        }
        const letzteUid = erg.letzteUid || 0;
        let uids: number[];
        await setzeSchritt("E-Mails suchen");
        if (letzteUid) {
          uids = ((await client.search({ uid: `${letzteUid + 1}:*` }, { uid: true })) || []) as number[];
        } else {
          // Erster Abruf (oder Postfach neu aufgebaut): E-Mails der letzten Tage
          const seit = new Date(Date.now() - (+einst.mail_start_tage || 30) * 864e5);
          uids = ((await client.search({ since: seit }, { uid: true })) || []) as number[];
        }
        uids = uids.filter((u) => u > letzteUid).sort((a, b) => a - b);

        for (let i = 0; i < uids.length; i++) {
          if (Date.now() > frist) { erg.rest = uids.length - i; break; }
          const uid = uids[i];
          schritt = schrittName(pf, `E-Mail ${i + 1} von ${uids.length} lesen`);
          const kopf = await client.fetchOne(String(uid), { uid: true, envelope: true, size: true }, { uid: true });
          if (!kopf) { erg.letzteUid = uid; continue; }
          let mail: { von: string; vonName: string; an: string; betreff: string; text: string; datum: string; header: Record<string, string>; messageId: string };
          const env = kopf.envelope || {};
          const basis = {
            von: (env.from?.[0]?.address || "").toLowerCase(),
            vonName: env.from?.[0]?.name || "",
            an: (env.to || []).map((x: { address?: string }) => x.address).filter(Boolean).join(", "),
            betreff: env.subject || "",
            datum: (env.date ? new Date(env.date) : new Date()).toISOString(),
            messageId: env.messageId || "",
          };
          if ((kopf.size || 0) <= MAX_GROESSE) {
            const voll = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
            try {
              const p = await PostalMime.parse(voll && voll.source ? voll.source : new Uint8Array());
              const header: Record<string, string> = {};
              for (const h of p.headers || []) header[h.key] = h.value;
              mail = {
                ...basis,
                von: (p.from?.address || basis.von).toLowerCase(),
                vonName: p.from?.name || basis.vonName,
                betreff: p.subject ?? basis.betreff,
                text: p.text || htmlZuText(p.html || ""),
                header,
              };
            } catch {
              // Fehlerhaft aufgebaute E-Mail: mit den Kopfdaten weiterarbeiten
              mail = { ...basis, text: "", header: {} };
            }
          } else {
            mail = { ...basis, text: "", header: {} };
          }
          erg.geprueft = (erg.geprueft || 0) + 1;
          const r = mailPruefen(mail, kunden || [], einst);
          if (r.speichern) {
            const zeile: Record<string, unknown> = {
              message_id: mail.messageId || `${erg.uidValidity}-${uid}@${ordner}${pf.key === "p1" ? "" : "." + pf.key}`,
              ordner, uid,
              datum: mail.datum,
              von_email: adressen(mail.von)[0] || mail.von,
              von_name: mail.vonName,
              an: mail.an,
              betreff: mail.betreff,
              auszug: (r.text || "").slice(0, AUSZUG_ZEICHEN) || ((kopf.size || 0) > MAX_GROESSE ? "(Große E-Mail mit Anhängen – Text bitte im Postfach lesen.)" : ""),
              kunde_id: r.kundeId,
              zuordnung: r.zuordnung,
              kategorie: r.kategorie,
              stichworte: (r.stichworte || []).join(", "),
              terminwuensche: r.terminwuensche,
            };
            if (mitPostfachSpalte) zeile.postfach = pf.name;
            let { data, error } = await sb.from("emails").upsert(zeile, { onConflict: "message_id", ignoreDuplicates: true }).select("id");
            if (error && mitPostfachSpalte && /postfach/i.test(error.message)) {
              // Erweiterung 11 noch nicht ausgeführt: ohne Postfach-Angabe speichern
              mitPostfachSpalte = false;
              delete zeile.postfach;
              ({ data, error } = await sb.from("emails").upsert(zeile, { onConflict: "message_id", ignoreDuplicates: true }).select("id"));
            }
            if (error) throw new Error("Speichern fehlgeschlagen: " + error.message);
            erg.neu = (erg.neu || 0) + (data?.length || 0);
          }
          erg.letzteUid = uid;
        }
      } finally {
        lock.release();
      }
      fertig = true; clearTimeout(notbremse);
      await mitFrist(client.logout(), 10_000, "Abmelden").catch(() => {});
      console.log("fertig", pf.name, { neu: erg.neu, geprueft: erg.geprueft, rest: erg.rest });
      return { ...erg, fehler: null, hinweis: erg.hinweis || null, zeit: new Date().toISOString() };
    } catch (e) {
      fertig = true; clearTimeout(notbremse);
      console.error("Fehler bei", schritt, e);
      try { client.close(); } catch { /* bereits geschlossen */ }
      const fe = e as { message?: string; authenticationFailed?: boolean; responseText?: string; serverResponseCode?: string };
      const msg = String(fe?.message || e) + (fe?.responseText ? ` (${fe.responseText})` : "");
      const text = fe?.authenticationFailed || fe?.serverResponseCode === "AUTHENTICATIONFAILED" || /auth|login|credentials|AUTHENTICATIONFAILED/i.test(msg)
        ? `Anmeldung am Postfach fehlgeschlagen – bitte ${pf.vor}USER und ${pf.vor}PASSWORT prüfen`
        : /ENOTFOUND|getaddrinfo|ECONNREFUSED|EHOSTUNREACH/i.test(msg)
        ? `Postfach-Server nicht erreichbar (${pf.host}) – bitte ${pf.vor}HOST prüfen`
        : /Zeitüberschreitung/.test(msg) ? msg
        : /greeting|timed? ?out|ETIMEDOUT/i.test(msg) ? `Keine Antwort vom Postfach-Server (${pf.host}) bei „${schritt}“`
        : `${msg} (bei: ${schritt})`;
      // Bereits verarbeitete E-Mails gelten als erledigt (letzteUid), der Rest folgt beim nächsten Abruf
      return { ...erg, fehler: text, hinweis: null, zeit: new Date().toISOString() };
    }
  }

  // Postfächer nacheinander; jedes bekommt seinen Anteil der Zeit,
  // nicht verbrauchte Zeit geht an die folgenden Postfächer
  let neu = 0, geprueft = 0, rest = 0, geloescht = 0;
  const fehler: string[] = [];
  for (let i = 0; i < liste.length; i++) {
    const pf = liste[i];
    const frist = start + ZEITBUDGET_MS * (i + 1) / liste.length;
    const erg = await postfachAbrufen(pf, frist);
    pfStand[pf.key] = erg;
    neu += erg.neu || 0; geprueft += erg.geprueft || 0; rest += erg.rest || 0; geloescht += erg.geloescht || 0;
    if (erg.fehler) fehler.push(mehrere ? `${pf.name}: ${erg.fehler}` : erg.fehler);
  }
  if (unvollstaendig.length) fehler.push(`Zugangsdaten unvollständig: ${unvollstaendig.join("; ")}`);
  const fehlerText = fehler.length ? fehler.join(" · ") : null;
  const hinweise = liste.map((p) => pfStand[p.key]?.hinweis).filter((h) => h && h !== "Abruf ist ausgeschaltet");
  await standSpeichern({ neu, geprueft, rest, geloescht, fehler: fehlerText, hinweis: abrufAus ? "Abruf ist ausgeschaltet" : (hinweise.join(" · ") || null), laeuft: false, schritt: null });
  console.log("fertig", { neu, geprueft, rest, geloescht, fehler: fehlerText });
  return antwort(liste.every((p) => pfStand[p.key]?.fehler) ? 500 : 200, { neu, geprueft, rest, geloescht, fehler: fehlerText });
});
