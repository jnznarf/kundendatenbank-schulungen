# Ladekosten E-Auto

SQLite-Datenbank (`ladekosten.db`) für Ladevorgänge mit Monatsbericht:
gefahrene Kilometer (optional), Ø-Preis je kWh gesamt, je Monat und je Ladeanbieter.

## So benutzt du es mit Claude

1. Rechnungs-PDFs im Chat hochladen (oder in `ladekosten/eingang/` legen) und schreiben:
   „Bitte diese Ladekosten-Rechnungen erfassen.“ Optional dazu: „Kilometerstand Ende November: 45.320“.
2. Claude liest jede PDF aus, trägt Ladevorgänge, Grund- und Blockiergebühren ein,
   prüft die Summe gegen den Rechnungsbetrag und legt die PDF in `rechnungen/` ab.
   Dieselbe Rechnung wird nie doppelt erfasst.
3. Claude erstellt den Bericht (`berichte/Ladekostenbericht_JJJJ.html`) und fasst ihn im Chat zusammen.

## Kennzahlen

- **Ø €/kWh** = (Ladekosten + Gebühren) ÷ geladene kWh – der tatsächliche Durchschnittspreis.
- **Ø je Vorgang** = einfacher Mittelwert der €/kWh der einzelnen Ladevorgänge.
- **kWh/100 km** und **€/100 km**, sobald Kilometer erfasst sind.

## Befehle (Python 3, keine Zusatzpakete nötig)

```bash
python3 ladekosten.py pdftext rechnung.pdf          # Text der PDF anzeigen
python3 ladekosten.py import rechnung.json [--probe] # Rechnung übernehmen
python3 ladekosten.py laden --datum 2026-11-02 --anbieter "Wallbox zu Hause" --kwh 40 --preis 0,32
python3 ladekosten.py km --monat 2026-11 --stand 45320   # oder --km 1250
python3 ladekosten.py liste
python3 ladekosten.py loeschen 3
python3 ladekosten.py bericht --jahr 2026            # oder --von 2026-01 --bis 2026-06
python3 ladekosten.py csv                            # alle Ladevorgänge für Excel
python3 ladekosten.py csv --monat 2026-11            # Kostenaufstellung eines Monats
python3 ladekosten.py kosten --kategorie Leasing --betrag 650 --intervall monatlich --von 2026-10
python3 ladekosten.py kosten-liste
```

## JSON-Format für den Import

```json
{
  "anbieter": "EnBW mobility+",
  "rechnung": { "nummer": "R-123", "datum": "2026-11-05", "gesamt_brutto": 33.09,
                "datei": "eingang/rechnung.pdf" },
  "ladevorgaenge": [
    { "datum": "2026-10-03", "uhrzeit": "14:22", "ort": "Rastanlage A8", "art": "DC",
      "kwh": 32.5, "kosten": 19.18 }
  ],
  "zusatzkosten": [ { "monat": "2026-10", "art": "Grundgebühr", "betrag": 4.99 } ]
}
```

Zahlen dürfen auch deutsch geschrieben sein (`"32,50"`), Datumsangaben als `TT.MM.JJJJ`.
Mehrere Rechnungen: eine JSON-Liste `[ {...}, {...} ]`.

## Datenschutz

Datenbank, Rechnungen und Berichte sind per `.gitignore` vom Repository ausgeschlossen,
weil das Repository öffentlich ist. Die Netlify-Seite liefert `/ladekosten/*` zusätzlich nicht aus.
