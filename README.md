# Kundendatenbank Schulungen

Web-App (PWA) zur Verwaltung von Kunden und Schulungsterminen mit Bericht,
Schulungsbescheinigungen, Rechnungslegung und Übersicht der offenen ToDos.
Daten in Supabase (Postgres, Region Frankfurt) mit Echtzeit-Synchronisation
zwischen Mac, iPhone und iPad.

- Einrichtung: siehe `ANLEITUNG.html` (im Browser öffnen)
- Hilfe in der App: `hilfe/handbuch.html` (Nutzerhandbuch für Bediener, Standard) und `hilfe/index.html` (Anleitung Verwaltung), umschaltbar, jeweils mit Suche, FAQ, Stichwortverzeichnis. PDFs mit `cd hilfe && node render.js handbuch` bzw. `node render.js` (Playwright, Python mit pypdf). Bilder in `hilfe/bilder/` (Beispieldaten)
- Datenbank-Schema: `supabase-einrichtung.sql`, danach `supabase-erweiterung-01.sql` bis `supabase-erweiterung-16.sql` (15 erst nach Einrichtung der Zwei-Faktor-Anmeldung)
- Verbindungsdaten: `config.js`
- E-Mail-Abruf (Reiter „E-Mails“): Edge Function `supabase/functions/mail-abruf` liest das Postfach (IMAP) alle 10 Minuten,
  filtert nach den Kriterien aus der App (`mailfilter.js`), ordnet die E-Mails Kunden zu und erkennt Wunschtermine.
  In der App gelöschte E-Mails verschiebt die Funktion im Postfach in den Papierkorb (`supabase-erweiterung-13.sql`).
  Hinweis: In Supabase ist die Funktion unter dem Namen `smart-endpoint` bereitgestellt; `mail_abruf_ausloesen()` ruft daher
  `/functions/v1/smart-endpoint` auf (in der Datenbank angepasst, abweichend von `supabase-erweiterung-10.sql`).
  Die Machbarkeit (Ampel) berechnet die App live gegen die Termine. Einrichtung: `ANLEITUNG.html`, Schritt 8.
  Zugangsdaten nur als Supabase-Secrets `IMAP_HOST`, `IMAP_USER`, `IMAP_PASSWORT` (optional `IMAP_PORT`, `IMAP_NAME`);
  weitere Postfächer mit `IMAP2_…` bis `IMAP5_…` (Erweiterung 11 speichert das Postfach je E-Mail).
- Bearbeitet von (Erweiterung 16): Beatrix Franz / Jürgen Franz je E-Mail; die Abruf-Funktion gleicht das in beide Richtungen
  mit dem Postfach ab (IMAP-Markierung \Flagged mit Apple-Mail-Farbe: Grün = Beatrix, Orange = Jürgen; frühere Lila/Blau-Markierungen werden umgefärbt; Spalte `markierung` = zuletzt abgeglichen).
- Archivieren: in der App archivierte E-Mails verschiebt die Abruf-Funktion in den Archiv-Ordner des Postfachs (Erweiterung 14).
- Sicherung: Edge Function `supabase/functions/sicherung` (in Supabase bereitgestellt als `quick-service`; `sicherung_ausloesen()` ruft daher `/functions/v1/quick-service` auf) speichert alle 10 Minuten die Änderungen
  und täglich alles als JSON im privaten Storage-Bucket `sicherungen` (30 Tage); Zeitpläne in Erweiterung 14.
- Zwei-Faktor-Anmeldung (TOTP, Supabase MFA) beim Anmelden und bei jedem App-Start; Erweiterung 15 verlangt `aal2` in `ist_erlaubt()`.
- Veröffentlichung: GitHub Pages (https://jnznarf.github.io/kundendatenbank-schulungen/), automatisch bei jedem Push auf `main`
- Bei jeder Veröffentlichung `APP_VERSION` in `app.js` und `VERSION` in `sw.js` erhöhen (automatische Aktualisierung der Geräte)


## iPhone/iPad/Mac-App

Die App ist ein eigenes Projekt: https://github.com/jnznarf/kundendatenbank-app
Sie lädt diese Web-App von GitHub Pages. Hier in `app.js` steht nur der kleine Anschluss
(`ISTNATIV`, `nativStarten`); in `index.html` die Face ID-Sperrfläche (`#sperre`).
Im Browser wird davon nichts geladen.
