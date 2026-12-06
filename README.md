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


## iPhone/iPad/Mac-App

Die App ist ein eigenes Projekt: https://github.com/jnznarf/kundendatenbank-app
Sie lädt diese Web-App von GitHub Pages. Hier in `app.js` steht nur der kleine Anschluss
(`ISTNATIV`, `nativStarten`); in `index.html` die Face ID-Sperrfläche (`#sperre`).
Im Browser wird davon nichts geladen.
