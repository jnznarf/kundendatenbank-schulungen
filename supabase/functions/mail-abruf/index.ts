// =====================================================================
// Supabase Edge Function „mail-abruf“
// Liest neue E-Mails aus dem Postfach (all-inkl, IMAP, nur lesend),
// prüft sie nach den Kriterien aus der App und legt passende E-Mails
// in der Tabelle „emails“ als offene E-Mails beim jeweiligen Kunden ab.
//
// Aufruf: alle 10 Minuten durch die Datenbank (pg_cron, Erweiterung 10)
// und über „Jetzt abrufen“ in der App. Jeder Aufruf muss das Geheimnis
// aus dem Tresor (Vault) mitsenden.
//
// Zugangsdaten (Edge Functions → Secrets):
//   IMAP_HOST      z. B. w0123456.kasserver.com
//   IMAP_USER      Postfach-Name (z. B. m0123456) oder E-Mail-Adresse
//   IMAP_PASSWORT  Passwort des Postfachs
//   IMAP_PORT      optional, Standard 993 (SSL)
// =====================================================================
import { ImapFlow } from "npm:imapflow@2.12.2";
import PostalMime from "npm:postal-mime@4.2.1";
import { createClient } from "npm:@supabase/supabase-js@2.119.2";
import { STANDARD, adressen, htmlZuText, mailPruefen } from "./mailfilter.js";

const MAX_GROESSE = 5 * 1024 * 1024;   // größere E-Mails (Anhänge): nur Kopfdaten
const ZEITBUDGET_MS = 100_000;         // danach weiter beim nächsten Abruf
const AUSZUG_ZEICHEN = 4000;
const GESAMTFRIST_MS = 120_000;        // spätestens dann Abbruch mit Fehlermeldung (Supabase-Grenze: 150 s)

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

  let schritt = "Einstellungen lesen";
  const { data: zeilen } = await mitFrist(sb.from("einstellungen").select("schluessel, wert").like("schluessel", "mail_%"), 15_000, schritt);
  const einst: Record<string, string> = { ...STANDARD };
  for (const z of zeilen || []) if (z.wert !== "" || z.schluessel === "mail_abruf_stand") einst[z.schluessel] = z.wert;
  let stand: Record<string, unknown> = {};
  try { stand = JSON.parse(einst.mail_abruf_stand || "{}"); } catch { stand = {}; }

  const standSpeichern = async (neu: Record<string, unknown>) => {
    stand = { ...stand, ...neu, zeit: new Date().toISOString() };
    await mitFrist(sb.from("einstellungen").upsert({ schluessel: "mail_abruf_stand", wert: JSON.stringify(stand) }), 15_000, "Stand speichern")
      .catch((e) => console.error("Stand nicht gespeichert:", e));
  };

  if (einst.mail_aktiv === "0") {
    await standSpeichern({ fehler: null, hinweis: "Abruf ist ausgeschaltet", neu: 0 });
    return antwort(200, { aus: true });
  }
  const host = Deno.env.get("IMAP_HOST"), user = Deno.env.get("IMAP_USER"), pass = Deno.env.get("IMAP_PASSWORT");
  if (!host || !user || !pass) {
    await standSpeichern({ fehler: "Zugangsdaten zum Postfach fehlen (IMAP_HOST, IMAP_USER, IMAP_PASSWORT unter Edge Functions → Secrets)" });
    return antwort(500, { fehler: "Zugangsdaten fehlen" });
  }

  const { data: kunden, error: kErr } = await sb.from("kunden").select("id, name, email, email2");
  if (kErr) {
    await standSpeichern({ fehler: "Kunden konnten nicht gelesen werden: " + kErr.message });
    return antwort(500, { fehler: kErr.message });
  }

  const ordner = einst.mail_ordner || "INBOX";
  const port = +(Deno.env.get("IMAP_PORT") || 993);
  const client = new ImapFlow({
    host: host.trim(), port, secure: true,
    auth: { user: user.trim(), pass }, logger: false, disableAutoIdle: true,
    connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 60_000,
  });
  let neu = 0, geprueft = 0, rest = 0;
  let uidValidity = String(stand.uidValidity || ""), letzteUid = Number(stand.letzteUid || 0);
  await standSpeichern({ laeuft: true, schritt: "Start" });
  // Notbremse: Fehlermeldung speichern, bevor Supabase die Funktion abbricht
  let fertig = false;
  const notbremse = setTimeout(() => {
    if (fertig) return;
    console.error("Zeitüberschreitung bei", schritt);
    try { client.close(); } catch { /* egal */ }
  }, GESAMTFRIST_MS);
  try {
    schritt = `Verbindung und Anmeldung am Postfach (${host.trim()}:${port})`;
    console.log(schritt);
    await mitFrist(client.connect(), 45_000, schritt);
    // Nur lesend öffnen: E-Mails bleiben ungelesen, nichts wird verschoben oder gelöscht
    schritt = `Ordner „${ordner}“ öffnen`;
    console.log(schritt);
    const lock = await mitFrist(client.getMailboxLock(ordner, { readOnly: true }), 30_000, schritt);
    try {
      const box = client.mailbox as { uidValidity: bigint | number };
      // Neues Postfach, anderer Ordner oder Postfach neu aufgebaut: von vorn beginnen
      if (String(box.uidValidity) !== uidValidity || stand.ordner !== ordner) { uidValidity = String(box.uidValidity); letzteUid = 0; }
      let uids: number[];
      schritt = "E-Mails suchen";
      console.log(schritt);
      if (letzteUid) {
        uids = ((await client.search({ uid: `${letzteUid + 1}:*` }, { uid: true })) || []) as number[];
      } else {
        // Erster Abruf (oder Postfach neu aufgebaut): E-Mails der letzten Tage
        const seit = new Date(Date.now() - (+einst.mail_start_tage || 30) * 864e5);
        uids = ((await client.search({ since: seit }, { uid: true })) || []) as number[];
      }
      uids = uids.filter((u) => u > letzteUid).sort((a, b) => a - b);

      for (let i = 0; i < uids.length; i++) {
        if (Date.now() - start > ZEITBUDGET_MS) { rest = uids.length - i; break; }
        const uid = uids[i];
        schritt = `E-Mail ${i + 1} von ${uids.length} lesen`;
        const kopf = await client.fetchOne(String(uid), { uid: true, envelope: true, size: true }, { uid: true });
        if (!kopf) { letzteUid = uid; continue; }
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
        geprueft++;
        const r = mailPruefen(mail, kunden || [], einst);
        if (r.speichern) {
          const zeile = {
            message_id: mail.messageId || `${uidValidity}-${uid}@${ordner}`,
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
          const { data, error } = await sb.from("emails").upsert(zeile, { onConflict: "message_id", ignoreDuplicates: true }).select("id");
          if (error) throw new Error("Speichern fehlgeschlagen: " + error.message);
          neu += data?.length || 0;
        }
        letzteUid = uid;
      }
      await standSpeichern({ ordner, uidValidity, letzteUid, neu, geprueft, rest, fehler: null, hinweis: null, laeuft: false, schritt: null });
    } finally {
      lock.release();
    }
    fertig = true; clearTimeout(notbremse);
    await mitFrist(client.logout(), 10_000, "Abmelden").catch(() => {});
    console.log("fertig", { neu, geprueft, rest });
    return antwort(200, { neu, geprueft, rest });
  } catch (e) {
    fertig = true; clearTimeout(notbremse);
    console.error("Fehler bei", schritt, e);
    try { client.close(); } catch { /* bereits geschlossen */ }
    const msg = String((e as Error)?.message || e);
    const text = /auth|login|credentials|AUTHENTICATIONFAILED/i.test(msg)
      ? "Anmeldung am Postfach fehlgeschlagen – bitte IMAP_USER und IMAP_PASSWORT prüfen"
      : /ENOTFOUND|getaddrinfo|ECONNREFUSED|EHOSTUNREACH/i.test(msg)
      ? `Postfach-Server nicht erreichbar (${host}) – bitte IMAP_HOST prüfen`
      : /Zeitüberschreitung/.test(msg) ? msg
      : /greeting|timed? ?out|ETIMEDOUT/i.test(msg) ? `Keine Antwort vom Postfach-Server (${host}) bei „${schritt}“`
      : `${msg} (bei: ${schritt})`;
    await standSpeichern({ fehler: text, neu, geprueft, laeuft: false });
    return antwort(500, { fehler: text });
  }
});
