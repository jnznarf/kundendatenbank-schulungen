# Kundendatenbank Schulungen

Web-App (PWA) zur Verwaltung von Kunden und Schulungsterminen mit Bericht,
Schulungsbescheinigungen, Rechnungslegung und Übersicht der offenen ToDos.
Daten in Supabase (Postgres, Region Frankfurt) mit Echtzeit-Synchronisation
zwischen Mac, iPhone und iPad.

- Einrichtung: siehe `ANLEITUNG.html` (im Browser öffnen)
- Datenbank-Schema: `supabase-einrichtung.sql`, danach `supabase-erweiterung-01.sql` bis `supabase-erweiterung-07.sql`
- Verbindungsdaten: `config.js`
- Veröffentlichung: GitHub Pages (https://jnznarf.github.io/kundendatenbank-schulungen/), automatisch bei jedem Push auf `main`
- Bei jeder Veröffentlichung `APP_VERSION` in `app.js` und `VERSION` in `sw.js` erhöhen (automatische Aktualisierung der Geräte)

## iPhone/iPad/Mac-App (Capacitor)

Die App lädt die Kundendatenbank von der GitHub-Pages-Adresse (`capacitor.config.json` → `server.url`).
Jede Veröffentlichung auf `main` gilt deshalb sofort auch in der App – ein neuer App-Build ist nur
nötig, wenn sich `ios/`, `capacitor.config.json` oder die Plugins ändern.

- Zusatzfunktionen der App: `nativ.js` (Face ID, automatischer Kalender, Mitteilungen, Teilen) –
  wird nur in der App geladen, Bibliotheken in `vendor/capacitor/` (`npm run vendor` erneuert sie)
- Ohne Internet zeigt die App `offline.html`
- Auf dem Mac bauen: `npm install`, dann `npm run ios` (öffnet Xcode) – Schritt für Schritt siehe Anleitung
