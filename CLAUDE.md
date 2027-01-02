# Hinweise für die Arbeit an dieser App

## Versionsnummer
Schema: `JJ.MM.N`, z. B. `27.01.1`.
- `JJ` – Jahr. **Nur ändern, wenn der Inhaber es ausdrücklich sagt** (auch nicht automatisch zum Jahreswechsel).
- `MM` – Monat, zweistellig (`01`–`12`). Mit dem ersten Release in einem neuen Monat auf den aktuellen Monat setzen.
- `N` – fortlaufende Nummer im Monat, beginnt in jedem neuen Monat bei `1`, danach `2`, `3`, …

Bei jedem Release ändern: `APP_VERSION` in `app.js`, `VERSION` (`"v…"`) in `sw.js`,
die Versionsangaben in `hilfe/handbuch.html` und `hilfe/index.html` (inkl. „Stand: Monat Jahr“),
danach die Hilfe-PDFs neu erzeugen (`cd hilfe && node render.js handbuch; node render.js`).
