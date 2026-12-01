# Hinweise für Claude

Dieses Repository enthält zwei getrennte Dinge:
1. Die Schulungs-Kundendatenbank (PWA, Wurzelverzeichnis).
2. `ladekosten/` – nur das Programm der Ladekosten-Datenbank (E-Auto).

**Die echten Ladekosten-Daten liegen im privaten Repository `jnznarf/ladekosten-daten`.**
Rechnungen dort erfassen und nach dessen CLAUDE.md vorgehen – nie in diesem öffentlichen Repository.

## Ablauf, wenn der Nutzer Lade-Rechnungen (PDF) schickt

1. Für jede PDF: `python3 ladekosten/ladekosten.py pdftext <pdf>`. Liefert das keinen Text
   (Scan), die PDF-Seiten als Bild lesen.
2. Daraus eine JSON-Datei im Format aus `ladekosten/README.md` bauen (im Scratchpad):
   - jeder Ladevorgang mit Datum, kWh und Bruttobetrag; Ort/AC-DC/Uhrzeit wenn vorhanden
   - Grundgebühren, Monatspauschalen, Blockier-/Parkgebühren, Roaming-Pauschalen ohne kWh
     → `zusatzkosten` (Monat = Leistungsmonat)
   - Rabatte/Gutschriften als negative `zusatzkosten`
   - Anbietername einheitlich halten (vorher `liste` ansehen, gleiche Schreibweise wiederverwenden)
3. `python3 ladekosten/ladekosten.py import <json> --probe`, Abweichungswarnung klären, dann ohne `--probe`.
4. Kilometerangaben des Nutzers mit `km` erfassen (Stand am Monatsende oder gefahrene km).
5. `python3 ladekosten/ladekosten.py bericht --jahr <Jahr>`; Ergebnis kurz auf Deutsch
   zusammenfassen und den HTML-Bericht dem Nutzer zeigen.
6. NIEMALS `ladekosten.db`, Rechnungs-PDFs oder Berichte in dieses Repository committen –
   es ist öffentlich (per `.gitignore` ausgeschlossen). Rechnungen und Bericht dem Nutzer
   als Datei schicken; dauerhafte Ablage nur in einem privaten Speicherort, den der Nutzer bestimmt.
