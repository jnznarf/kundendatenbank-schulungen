// =====================================================================
// Abgleich Postfach → App (Erweiterung 26.12.28)
// Wird eine E-Mail im E-Mail-Programm (z. B. Apple Mail) gelöscht oder in
// einen anderen Ordner verschoben, übernimmt die App das beim nächsten Abruf:
//   - im Papierkorb oder ganz gelöscht  → E-Mail wird aus der App entfernt
//   - in den Archiv-Ordner verschoben    → in der App „erledigt · archiviert“
//   - in einen anderen Ordner verschoben → in der App steht der neue Ordner
// Sicherheitsregeln:
//   - „ganz gelöscht“ gilt nur, wenn ALLE Ordner des Postfachs erfolgreich
//     durchsucht wurden (sonst wird nichts entfernt, nächster Versuch beim
//     nächsten Abruf);
//   - verschwinden ungewöhnlich viele E-Mails auf einmal (z. B. Ordner
//     umbenannt, Server-Störung), wird nichts entfernt und ein Hinweis gezeigt;
//   - E-Mails ohne Message-ID lassen sich nicht wiederfinden und bleiben.
// =====================================================================

export const ohneKlammern = (m) => String(m || "").trim().replace(/^<|>$/g, "").toLowerCase();
export const ersatzKennung = (m) => /^\d+-\d+@/.test(m || "");

// Höchstens so viele E-Mails werden ohne Rückfrage auf einmal entfernt
export const MAX_ENTFERNEN = 25;

// Ordner des Postfachs mit Art (papierkorb, archiv, sonst ""); nicht wählbare Ordner fallen weg
export function ordnerArten(boxen) {
  const liste = [];
  for (const b of boxen || []) {
    const flags = b.flags || new Set();
    if (flags.has?.("\\Noselect") || flags.has?.("\\NonExistent")) continue;
    const su = b.specialUse || "";
    const art = su === "\\Trash" || flags.has?.("\\Trash") || /^(inbox[./])?(trash|papierkorb|gel(ö|oe)schte (elemente|objekte|e-mails)|deleted( items| messages)?)$/i.test(b.path) ? "papierkorb"
      : su === "\\Archive" || flags.has?.("\\Archive") || /^(inbox[./])?(archiv|archive|archives)$/i.test(b.path) ? "archiv" : "";
    liste.push({ path: b.path, art });
  }
  return liste;
}

// Fehlende E-Mails (Message-ID bekannt) in allen Ordnern suchen.
// Rückgabe: gefunden (id → {ordner, uid, art}), vollstaendig (alle Ordner durchsucht)
export async function fehlendeSuchen(client, fehlend, frist, zeitEnde) {
  const gefunden = new Map();
  let vollstaendig = true;
  const suchbar = fehlend.filter((z) => z.message_id && !ersatzKennung(z.message_id));
  if (!suchbar.length) return { gefunden, vollstaendig };
  const ordner = ordnerArten(await frist("Ordner auflisten")(client.list()));
  for (const o of ordner) {
    const offen = suchbar.filter((z) => !gefunden.has(z.id));
    if (!offen.length) break;
    if (zeitEnde && Date.now() > zeitEnde) { vollstaendig = false; break; }
    let lock;
    try { lock = await frist(`Ordner „${o.path}“ durchsuchen`)(client.getMailboxLock(o.path, { readOnly: true })); }
    catch { vollstaendig = false; continue; }
    try {
      for (let i = 0; i < offen.length; i += 20) {
        const teil = offen.slice(i, i + 20);
        const anfrage = teil.length === 1 ? { header: { "message-id": teil[0].message_id } }
          : { or: teil.map((z) => ({ header: { "message-id": z.message_id } })) };
        const uids = (await frist("E-Mails suchen")(client.search(anfrage, { uid: true }))) || [];
        if (!uids.length) continue;
        const treffer = await frist("Treffer lesen")((async () => {
          const out = [];
          for await (const m of client.fetch(uids.join(","), { uid: true, envelope: true }, { uid: true })) out.push(m);
          return out;
        })());
        for (const m of treffer) {
          const mid = ohneKlammern(m.envelope?.messageId || "");
          const z = teil.find((x) => ohneKlammern(x.message_id) === mid);
          if (z && !gefunden.has(z.id)) gefunden.set(z.id, { ordner: o.path, uid: Number(m.uid), art: o.art });
        }
      }
    } catch { vollstaendig = false; }
    finally { lock.release(); }
  }
  return { gefunden, vollstaendig };
}

// Aus dem Suchergebnis die Änderungen für die Datenbank ableiten
export function entscheiden(fehlend, { gefunden, vollstaendig }, jetzt = new Date().toISOString()) {
  const entfernen = [], aendern = [];
  let unklar = 0;
  for (const z of fehlend) {
    if (!z.message_id || ersatzKennung(z.message_id)) { unklar++; continue; }
    const g = gefunden.get(z.id);
    if (!g) { if (vollstaendig) entfernen.push(z.id); else unklar++; continue; }
    if (g.art === "papierkorb") { entfernen.push(z.id); continue; }
    const neu = { ordner: g.ordner, uid: g.uid };
    if (g.art === "archiv") {
      if (!z.archiviert_am) neu.archiviert_am = jetzt;
      if (!z.status || z.status === "offen") { neu.status = "erledigt"; neu.erledigt_am = jetzt; }
    }
    aendern.push({ id: z.id, neu, archiv: g.art === "archiv" });
  }
  // Schutz: ungewöhnlich viele auf einmal verschwunden → nichts entfernen
  const gesperrt = entfernen.length > MAX_ENTFERNEN;
  return { entfernen: gesperrt ? [] : entfernen, gesperrt: gesperrt ? entfernen.length : 0, aendern, unklar };
}
