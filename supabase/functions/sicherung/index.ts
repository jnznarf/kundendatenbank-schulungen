// =====================================================================
// Supabase Edge Function „sicherung“
// Sichert alle Daten der Kundendatenbank als JSON-Datei in den privaten
// Speicherbereich „sicherungen“ (Supabase Storage, Frankfurt).
//
//   { "art": "aenderungen" }  alle 10 Minuten: nur geänderte Einträge seit
//                             der letzten Sicherung (plus die Liste aller
//                             vorhandenen IDs, damit Löschungen erkennbar sind)
//   { "art": "voll" }         täglich: alle Tabellen komplett
//
// Dateien: voll/JJJJ-MM-TT_HHMM.json und aenderungen/JJJJ-MM-TT/HHMM.json
// Aufbewahrung: AUFBEWAHRUNG_TAGE, ältere Dateien werden gelöscht.
//
// Aufruf: durch die Datenbank (pg_cron, Erweiterung 14) und über
// „Jetzt sichern“ in der App. Jeder Aufruf muss das Geheimnis aus dem
// Tresor (Vault, dasselbe wie beim E-Mail-Abruf) mitsenden.
// =====================================================================
import { createClient } from "npm:@supabase/supabase-js@2.119.2";

const BUCKET = "sicherungen";
const AUFBEWAHRUNG_TAGE = 30;
// Tabelle → Schlüsselspalte; ohne „geaendert_am“ nur in der Vollsicherung
const TABELLEN: { name: string; id: string; aenderungen: boolean }[] = [
  { name: "kunden", id: "id", aenderungen: true },
  { name: "termine", id: "id", aenderungen: true },
  { name: "hotelbuchungen", id: "id", aenderungen: true },
  { name: "hotelliste", id: "id", aenderungen: true },
  { name: "jahresberichte", id: "id", aenderungen: true },
  { name: "emails", id: "id", aenderungen: true },
  { name: "einstellungen", id: "schluessel", aenderungen: true },
  { name: "erlaubte_benutzer", id: "email", aenderungen: false },
];
// Laufend aktualisierte Statuswerte lösen keine Änderungssicherung aus
const NUR_STATUS = (z: Record<string, unknown>) => /_stand$/.test(String(z.schluessel || ""));

const antwort = (status: number, daten: unknown) =>
  new Response(JSON.stringify(daten), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  const geheimnis = req.headers.get("x-abruf-geheimnis") || "";
  if (geheimnis.length < 32) return antwort(401, { fehler: "nicht berechtigt" });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: ok } = await sb.rpc("mail_abruf_pruefen", { geheimnis });
  if (ok !== true) return antwort(401, { fehler: "nicht berechtigt" });

  let art = "aenderungen";
  try { const b = await req.json(); if (b?.art === "voll") art = "voll"; } catch { /* Standard */ }

  const { data: st } = await sb.from("einstellungen").select("wert").eq("schluessel", "sicherung_stand").maybeSingle();
  let stand: Record<string, unknown> = {};
  try { stand = JSON.parse(st?.wert || "{}"); } catch { stand = {}; }
  const standSpeichern = async (neu: Record<string, unknown>) => {
    stand = { ...stand, ...neu };
    await sb.from("einstellungen").upsert({ schluessel: "sicherung_stand", wert: JSON.stringify(stand) });
  };

  const jetzt = new Date();
  // Änderungen seit der letzten Sicherung (gleich welcher Art); 1 Minute Überlappung gegen Lücken
  const seit = art === "aenderungen" && stand.letzte ? new Date(new Date(String(stand.letzte)).getTime() - 60_000).toISOString() : null;
  if (art === "aenderungen" && !seit) art = "voll";   // allererste Sicherung immer komplett

  try {
    const daten: Record<string, unknown> = {};
    const ids: Record<string, unknown[]> = {};
    let anzahl = 0, fehlend: string[] = [];
    for (const t of TABELLEN) {
      if (art === "aenderungen" && !t.aenderungen) continue;
      const zeilen: Record<string, unknown>[] = [];
      for (let von = 0; ; von += 1000) {
        let q = sb.from(t.name).select("*").order(t.id).range(von, von + 999);
        if (seit) q = q.gt("geaendert_am", seit);
        const { data, error } = await q;
        if (error) {
          // Tabelle (noch) nicht vorhanden: überspringen, aber vermerken
          if (/does not exist|schema cache|relation/i.test(error.message)) { fehlend.push(t.name); break; }
          throw new Error(`${t.name}: ${error.message}`);
        }
        zeilen.push(...(data || []));
        if (!data || data.length < 1000) break;
      }
      if (fehlend.includes(t.name)) continue;
      daten[t.name] = zeilen;
      anzahl += seit ? zeilen.filter((z) => !NUR_STATUS(z)).length : zeilen.length;
      if (seit) {
        // Alle vorhandenen Schlüssel – so lässt sich beim Wiederherstellen erkennen, was gelöscht wurde
        const alle: unknown[] = [];
        for (let von = 0; ; von += 1000) {
          const { data, error } = await sb.from(t.name).select(t.id).order(t.id).range(von, von + 999);
          if (error) throw new Error(`${t.name}: ${error.message}`);
          alle.push(...((data || []) as unknown as Record<string, unknown>[]).map((z) => z[t.id]));
          if (!data || data.length < 1000) break;
        }
        ids[t.name] = alle;
      }
    }

    const iso = jetzt.toISOString();
    const tag = iso.slice(0, 10), uhr = iso.slice(11, 16).replace(":", "");
    let pfad: string | null = null, groesse = 0;
    if (art === "voll" || anzahl > 0) {
      pfad = art === "voll" ? `voll/${tag}_${uhr}.json` : `aenderungen/${tag}/${uhr}.json`;
      const inhalt = JSON.stringify({ art, erstellt: iso, seit, tabellen: daten, ...(seit ? { alle_ids: ids } : {}) });
      groesse = inhalt.length;
      const { error } = await sb.storage.from(BUCKET).upload(pfad, new Blob([inhalt], { type: "application/json" }), { contentType: "application/json", upsert: true });
      if (error) throw new Error("Speichern fehlgeschlagen: " + error.message);
    }

    // Alte Sicherungen entfernen
    const grenze = new Date(jetzt.getTime() - AUFBEWAHRUNG_TAGE * 864e5).toISOString().slice(0, 10);
    const weg: string[] = [];
    const { data: voll } = await sb.storage.from(BUCKET).list("voll", { limit: 1000 });
    for (const f of voll || []) if (f.name.slice(0, 10) < grenze) weg.push(`voll/${f.name}`);
    const { data: tage } = await sb.storage.from(BUCKET).list("aenderungen", { limit: 1000 });
    for (const d of tage || []) {
      if (d.name >= grenze) continue;
      const { data: dateien } = await sb.storage.from(BUCKET).list(`aenderungen/${d.name}`, { limit: 1000 });
      for (const f of dateien || []) weg.push(`aenderungen/${d.name}/${f.name}`);
    }
    if (weg.length) await sb.storage.from(BUCKET).remove(weg);

    const neu: Record<string, unknown> = { letzte: iso, fehler: null, hinweis: fehlend.length ? `nicht vorhanden: ${fehlend.join(", ")}` : null };
    if (art === "voll") Object.assign(neu, { letzte_voll: iso, voll_datei: pfad, voll_groesse: groesse });
    else if (pfad) Object.assign(neu, { letzte_aenderung: iso, aenderung_datei: pfad, aenderung_anzahl: anzahl });
    await standSpeichern(neu);
    console.log("Sicherung", art, { pfad, anzahl, geloescht: weg.length });
    return antwort(200, { art, pfad, anzahl, entfernt: weg.length });
  } catch (e) {
    const text = String((e as Error)?.message || e);
    console.error("Sicherung fehlgeschlagen:", text);
    await standSpeichern({ fehler: `${art === "voll" ? "Vollsicherung" : "Änderungssicherung"} fehlgeschlagen (${jetzt.toISOString()}): ${text}` }).catch(() => {});
    return antwort(500, { fehler: text });
  }
});
