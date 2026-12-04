# Kundendatenbank Schulungen

Web-App (PWA) zur Verwaltung von Kunden und Schulungsterminen mit Bericht,
Schulungsbescheinigungen, Rechnungslegung und Übersicht der offenen ToDos.
Daten in Supabase (Postgres, Region Frankfurt) mit Echtzeit-Synchronisation
zwischen Mac, iPhone und iPad.

- Einrichtung: siehe `ANLEITUNG.html` (im Browser öffnen)
- Datenbank-Schema: `supabase-einrichtung.sql`, danach `supabase-erweiterung-01.sql` bis `supabase-erweiterung-05.sql`
- Verbindungsdaten: `config.js`
- Veröffentlichung: GitHub Pages (https://jnznarf.github.io/kundendatenbank-schulungen/), automatisch bei jedem Push auf `main`
- Bei jeder Veröffentlichung `APP_VERSION` in `app.js` und `VERSION` in `sw.js` erhöhen (automatische Aktualisierung der Geräte)
