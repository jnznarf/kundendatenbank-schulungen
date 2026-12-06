#!/usr/bin/env python3
"""Ladekosten-Datenbank für das E-Auto.

Erfasst Ladevorgänge aus Rechnungen (PDF) in einer SQLite-Datenbank und
erstellt Monatsberichte: gefahrene Kilometer (optional), Ø-Preis je kWh
gesamt und je Ladeanbieter.

Befehle (Übersicht: python3 ladekosten.py -h):
  init                      Datenbank anlegen
  pdftext RECHNUNG.pdf      Text einer PDF-Rechnung ausgeben (zum Auslesen)
  import DATEN.json         Rechnung + Ladevorgänge aus JSON übernehmen
  laden ...                 Einzelnen Ladevorgang manuell erfassen (z. B. Wallbox)
  km ...                    Kilometer je Monat erfassen (optional)
  liste                     Rechnungen und Ladevorgänge anzeigen
  loeschen RECHNUNG_ID      Rechnung samt Ladevorgängen löschen
  bericht                   Monatsbericht (Konsole + HTML-Datei)
  csv                       Alle Ladevorgänge als CSV exportieren
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import html
import json
import re
import shutil
import sqlite3
import subprocess
import sys
from collections import defaultdict
from datetime import date, datetime
from pathlib import Path

BASIS = Path(__file__).resolve().parent
DB_PFAD = BASIS / "ladekosten.db"
RECHNUNGEN = BASIS / "rechnungen"
BERICHTE = BASIS / "berichte"

SCHEMA = """
CREATE TABLE IF NOT EXISTS anbieter (
    id    INTEGER PRIMARY KEY,
    name  TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE IF NOT EXISTS rechnungen (
    id              INTEGER PRIMARY KEY,
    anbieter_id     INTEGER NOT NULL REFERENCES anbieter(id),
    rechnungsnummer TEXT,
    rechnungsdatum  TEXT,              -- YYYY-MM-DD
    gesamt_brutto   REAL,              -- Rechnungsbetrag laut PDF
    datei           TEXT,              -- Pfad relativ zu ladekosten/
    sha256          TEXT UNIQUE,       -- verhindert Doppelimport derselben PDF
    notiz           TEXT,
    erfasst_am      TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE (anbieter_id, rechnungsnummer)
);

CREATE TABLE IF NOT EXISTS ladevorgaenge (
    id            INTEGER PRIMARY KEY,
    rechnung_id   INTEGER REFERENCES rechnungen(id) ON DELETE CASCADE,
    anbieter_id   INTEGER NOT NULL REFERENCES anbieter(id),
    datum         TEXT NOT NULL,       -- YYYY-MM-DD
    uhrzeit       TEXT,                -- HH:MM
    ort           TEXT,
    art           TEXT,                -- AC / DC / HPC / Wallbox
    kwh           REAL NOT NULL CHECK (kwh > 0),
    kosten_brutto REAL NOT NULL CHECK (kosten_brutto >= 0),
    notiz         TEXT
);

-- Grundgebühren, Blockiergebühren, Roaming-Aufschläge usw., die keinem
-- einzelnen Ladevorgang zugeordnet sind. Fließen in den effektiven Preis ein.
CREATE TABLE IF NOT EXISTS zusatzkosten (
    id            INTEGER PRIMARY KEY,
    rechnung_id   INTEGER REFERENCES rechnungen(id) ON DELETE CASCADE,
    anbieter_id   INTEGER NOT NULL REFERENCES anbieter(id),
    monat         TEXT NOT NULL,       -- YYYY-MM
    art           TEXT NOT NULL,
    betrag_brutto REAL NOT NULL
);

-- Optional: gefahrene Kilometer je Monat, direkt oder über den Kilometerstand
CREATE TABLE IF NOT EXISTS kilometer (
    monat      TEXT PRIMARY KEY,       -- YYYY-MM
    km         REAL,                   -- gefahrene km im Monat (hat Vorrang)
    km_stand   REAL,                   -- Kilometerstand am Monatsende
    notiz      TEXT
);

-- Fahrzeugkosten außerhalb des Ladens: Leasing, Garage, Versicherung, Wartung, Reifen ...
--   monatlich: Betrag in jedem Monat von..bis
--   jaehrlich: Betrag / 12 in jedem Monat von..bis (z. B. Versicherung)
--   einmalig:  Betrag auf `verteilen` Monate ab `von` verteilt (Standard 1 = nur dieser Monat)
CREATE TABLE IF NOT EXISTS fahrzeugkosten (
    id            INTEGER PRIMARY KEY,
    kategorie     TEXT NOT NULL,       -- Leasing, Garage, Versicherung, Wartung, Reifen, Sonstiges
    bezeichnung   TEXT,
    betrag_brutto REAL NOT NULL,
    intervall     TEXT NOT NULL CHECK (intervall IN ('monatlich','jaehrlich','einmalig')),
    von_monat     TEXT NOT NULL,       -- YYYY-MM
    bis_monat     TEXT,                -- YYYY-MM, leer = laufend
    verteilen     INTEGER NOT NULL DEFAULT 1,
    datei         TEXT,                -- Beleg (PDF) relativ zu ladekosten/
    notiz         TEXT
);

CREATE INDEX IF NOT EXISTS idx_lv_datum ON ladevorgaenge(datum);
"""


# --------------------------------------------------------------------------- #
# Hilfsfunktionen
# --------------------------------------------------------------------------- #
def verbinden() -> sqlite3.Connection:
    con = sqlite3.connect(DB_PFAD)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    con.executescript(SCHEMA)
    spalten = [r[1] for r in con.execute("PRAGMA table_info(fahrzeugkosten)")]
    if "ust_satz" not in spalten:   # Migration: abziehbare Umsatzsteuer je Kostenposition
        con.execute("ALTER TABLE fahrzeugkosten ADD COLUMN ust_satz REAL NOT NULL DEFAULT 19")
        con.commit()
    return con


UST_LADEN = 19.0   # Ladestrom in Deutschland: 19 % USt


def netto(brutto: float, ust: float = UST_LADEN) -> float:
    return brutto / (1 + ust / 100)


def anbieter_id(con: sqlite3.Connection, name: str) -> int:
    name = name.strip()
    if not name:
        raise SystemExit("Fehler: Anbietername fehlt.")
    row = con.execute("SELECT id FROM anbieter WHERE name = ?", (name,)).fetchone()
    if row:
        return row["id"]
    return con.execute("INSERT INTO anbieter(name) VALUES (?)", (name,)).lastrowid


def datum_pruefen(wert: str, feld: str = "datum") -> str:
    wert = str(wert).strip()
    for fmt in ("%Y-%m-%d", "%d.%m.%Y", "%d.%m.%y"):
        try:
            return datetime.strptime(wert, fmt).date().isoformat()
        except ValueError:
            pass
    raise SystemExit(f"Fehler: ungültiges {feld} '{wert}' (erwartet JJJJ-MM-TT oder TT.MM.JJJJ).")


def monat_pruefen(wert: str) -> str:
    wert = str(wert).strip()
    m = re.fullmatch(r"(\d{4})-(\d{1,2})", wert) or re.fullmatch(r"(\d{1,2})[./](\d{4})", wert)
    if not m:
        raise SystemExit(f"Fehler: ungültiger Monat '{wert}' (erwartet JJJJ-MM).")
    a, b = m.groups()
    jahr, mon = (int(a), int(b)) if len(a) == 4 else (int(b), int(a))
    if not 1 <= mon <= 12:
        raise SystemExit(f"Fehler: ungültiger Monat '{wert}'.")
    return f"{jahr:04d}-{mon:02d}"


def zahl(wert) -> float:
    """Akzeptiert 12.5, '12,50', '1.234,56 €', '0,59 €/kWh'."""
    if isinstance(wert, (int, float)):
        return float(wert)
    s = re.sub(r"[^\d,.\-]", "", str(wert))
    if "," in s and "." in s:
        s = s.replace(".", "").replace(",", ".")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        return float(s)
    except ValueError:
        raise SystemExit(f"Fehler: '{wert}' ist keine Zahl.")


def eur(x: float | None, stellen: int = 2) -> str:
    if x is None:
        return "–"
    s = f"{x:,.{stellen}f}"
    return s.replace(",", "X").replace(".", ",").replace("X", ".") + " €"


def num(x: float | None, stellen: int = 1) -> str:
    if x is None:
        return "–"
    s = f"{x:,.{stellen}f}"
    return s.replace(",", "X").replace(".", ",").replace("X", ".")


MONATSNAMEN = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli",
               "August", "September", "Oktober", "November", "Dezember"]


def monat_name(m: str) -> str:
    j, mo = m.split("-")
    return f"{MONATSNAMEN[int(mo) - 1]} {j}"


def sha256(pfad: Path) -> str:
    h = hashlib.sha256()
    with open(pfad, "rb") as f:
        for block in iter(lambda: f.read(65536), b""):
            h.update(block)
    return h.hexdigest()


# --------------------------------------------------------------------------- #
# Befehle
# --------------------------------------------------------------------------- #
def cmd_init(_args):
    verbinden().close()
    RECHNUNGEN.mkdir(exist_ok=True)
    BERICHTE.mkdir(exist_ok=True)
    print(f"Datenbank bereit: {DB_PFAD}")


def cmd_pdftext(args):
    pfad = Path(args.pdf)
    if not pfad.exists():
        raise SystemExit(f"Fehler: Datei nicht gefunden: {pfad}")
    text = ""
    try:
        out = subprocess.run(["pdftotext", "-layout", str(pfad), "-"],
                             capture_output=True, text=True, check=True)
        text = out.stdout
    except (FileNotFoundError, subprocess.CalledProcessError):
        pass
    if not text.strip():
        try:
            import pdfplumber
            with pdfplumber.open(pfad) as pdf:
                text = "\n\n".join((p.extract_text(layout=True) or "") for p in pdf.pages)
        except Exception as e:  # noqa: BLE001
            print(f"Hinweis: pdfplumber fehlgeschlagen ({e})", file=sys.stderr)
    if not text.strip():
        print("Kein Text gefunden – vermutlich eine eingescannte PDF. "
              "Bitte die Seiten als Bild auslesen (OCR).", file=sys.stderr)
        sys.exit(2)
    print(text)


def cmd_import(args):
    daten = json.loads(Path(args.json).read_text(encoding="utf-8"))
    pakete = daten if isinstance(daten, list) else [daten]
    con = verbinden()
    try:
        for p in pakete:
            _import_paket(con, p, args)
        if args.probe:
            con.rollback()
            print("Probelauf – nichts gespeichert.")
        else:
            con.commit()
    finally:
        con.close()


def _import_paket(con, p: dict, args):
    anb_name = p.get("anbieter") or raise_(f"'anbieter' fehlt")
    aid = anbieter_id(con, anb_name)
    r = p.get("rechnung", {}) or {}
    nummer = (str(r["nummer"]).strip() if r.get("nummer") else None)
    rdatum = datum_pruefen(r["datum"], "Rechnungsdatum") if r.get("datum") else None
    gesamt = zahl(r["gesamt_brutto"]) if r.get("gesamt_brutto") not in (None, "") else None

    # PDF archivieren + Doppelimport verhindern
    ziel_rel, hashwert = None, None
    if r.get("datei"):
        quelle = Path(r["datei"]).expanduser()
        if not quelle.exists():
            raise SystemExit(f"Fehler: PDF nicht gefunden: {quelle}")
        hashwert = sha256(quelle)
        dup = con.execute("SELECT id FROM rechnungen WHERE sha256 = ?", (hashwert,)).fetchone()
        if dup:
            print(f"Übersprungen: diese PDF ist bereits als Rechnung #{dup['id']} erfasst ({quelle.name}).")
            return
        RECHNUNGEN.mkdir(exist_ok=True)
        sicher = re.sub(r"[^\w\-]+", "_", f"{rdatum or 'ohne-datum'}_{anb_name}_{nummer or hashwert[:8]}")
        ziel = RECHNUNGEN / f"{sicher}.pdf"
        if not args.probe and quelle.resolve() != ziel.resolve():
            shutil.copy2(quelle, ziel)
        ziel_rel = str(ziel.relative_to(BASIS))

    if nummer:
        dup = con.execute("SELECT id FROM rechnungen WHERE anbieter_id = ? AND rechnungsnummer = ?",
                          (aid, nummer)).fetchone()
        if dup:
            print(f"Übersprungen: Rechnung {nummer} von {anb_name} ist bereits erfasst (#{dup['id']}).")
            return

    rid = con.execute(
        "INSERT INTO rechnungen(anbieter_id, rechnungsnummer, rechnungsdatum, gesamt_brutto, datei, sha256, notiz)"
        " VALUES (?,?,?,?,?,?,?)",
        (aid, nummer, rdatum, gesamt, ziel_rel, hashwert, r.get("notiz")),
    ).lastrowid

    summe = 0.0
    lv = p.get("ladevorgaenge", []) or []
    for i, v in enumerate(lv, 1):
        kwh = zahl(v["kwh"])
        kosten = zahl(v["kosten"])
        if kwh <= 0:
            raise SystemExit(f"Fehler: Ladevorgang {i}: kWh muss > 0 sein.")
        summe += kosten
        con.execute(
            "INSERT INTO ladevorgaenge(rechnung_id, anbieter_id, datum, uhrzeit, ort, art, kwh, kosten_brutto, notiz)"
            " VALUES (?,?,?,?,?,?,?,?,?)",
            (rid, aid, datum_pruefen(v["datum"]), v.get("uhrzeit"), v.get("ort"), v.get("art"),
             kwh, kosten, v.get("notiz")),
        )
    for z in p.get("zusatzkosten", []) or []:
        betrag = zahl(z["betrag"])
        summe += betrag
        con.execute(
            "INSERT INTO zusatzkosten(rechnung_id, anbieter_id, monat, art, betrag_brutto) VALUES (?,?,?,?,?)",
            (rid, aid, monat_pruefen(z["monat"]), z.get("art", "Gebühr"), betrag),
        )

    kwh_ges = sum(zahl(v["kwh"]) for v in lv)
    print(f"Rechnung #{rid} {anb_name} {nummer or ''}: {len(lv)} Ladevorgänge, "
          f"{num(kwh_ges, 2)} kWh, {eur(summe)}")
    if gesamt is not None and abs(gesamt - summe) > 0.02:
        print(f"  ⚠ Abweichung: Rechnungsbetrag {eur(gesamt)} ≠ Summe der Positionen {eur(summe)} "
              f"(Differenz {eur(gesamt - summe)}). Bitte prüfen.")


def raise_(msg):
    raise SystemExit("Fehler: " + msg)


def cmd_laden(args):
    con = verbinden()
    aid = anbieter_id(con, args.anbieter)
    kwh = zahl(args.kwh)
    if args.kosten is not None:
        kosten = zahl(args.kosten)
    elif args.preis is not None:
        kosten = round(kwh * zahl(args.preis), 2)
    else:
        raise SystemExit("Fehler: --kosten oder --preis (€/kWh) angeben.")
    lid = con.execute(
        "INSERT INTO ladevorgaenge(anbieter_id, datum, uhrzeit, ort, art, kwh, kosten_brutto, notiz)"
        " VALUES (?,?,?,?,?,?,?,?)",
        (aid, datum_pruefen(args.datum), args.uhrzeit, args.ort, args.art, kwh, kosten, args.notiz),
    ).lastrowid
    con.commit()
    print(f"Ladevorgang #{lid}: {args.anbieter}, {num(kwh, 2)} kWh, {eur(kosten)} "
          f"({eur(kosten / kwh, 3)}/kWh)")


def cmd_km(args):
    if args.km is None and args.stand is None:
        raise SystemExit("Fehler: --km oder --stand angeben.")
    con = verbinden()
    monat = monat_pruefen(args.monat)
    con.execute(
        "INSERT INTO kilometer(monat, km, km_stand, notiz) VALUES (?,?,?,?) "
        "ON CONFLICT(monat) DO UPDATE SET km = COALESCE(excluded.km, km), "
        "km_stand = COALESCE(excluded.km_stand, km_stand), notiz = COALESCE(excluded.notiz, notiz)",
        (monat, zahl(args.km) if args.km is not None else None,
         zahl(args.stand) if args.stand is not None else None, args.notiz),
    )
    con.commit()
    print(f"Kilometer für {monat_name(monat)} gespeichert.")


def monat_plus(m: str, n: int) -> str:
    j, mo = map(int, m.split("-"))
    t = j * 12 + (mo - 1) + n
    return f"{t // 12:04d}-{t % 12 + 1:02d}"


def fahrzeugkosten_je_monat(con, monate, als_netto: bool = False) -> dict:
    """{monat: {kategorie: betrag}} für die angegebenen Monate (brutto oder netto)."""
    erg = {m: defaultdict(float) for m in monate}
    for k in con.execute("SELECT * FROM fahrzeugkosten"):
        if k["intervall"] == "einmalig":
            n = max(1, k["verteilen"] or 1)
            betroffen = [monat_plus(k["von_monat"], i) for i in range(n)]
            anteil = k["betrag_brutto"] / n
            if als_netto:
                anteil = netto(anteil, k["ust_satz"])
        else:
            anteil = k["betrag_brutto"] / (12 if k["intervall"] == "jaehrlich" else 1)
            if als_netto:
                anteil = netto(anteil, k["ust_satz"])
            betroffen = [m for m in monate if m >= k["von_monat"] and (not k["bis_monat"] or m <= k["bis_monat"])]
        for m in betroffen:
            if m in erg:
                erg[m][k["kategorie"]] += anteil
    return erg


def cmd_kosten(args):
    con = verbinden()
    intervall = {"monat": "monatlich", "monatlich": "monatlich", "jahr": "jaehrlich", "jährlich": "jaehrlich",
                 "jaehrlich": "jaehrlich", "einmalig": "einmalig"}.get(args.intervall.lower())
    if not intervall:
        raise SystemExit("Fehler: --intervall monatlich | jaehrlich | einmalig")
    datei_rel = None
    if args.datei:
        q = Path(args.datei).expanduser()
        if not q.exists():
            raise SystemExit(f"Fehler: Datei nicht gefunden: {q}")
        ziel_dir = BASIS / "belege"
        ziel_dir.mkdir(exist_ok=True)
        ziel = ziel_dir / (re.sub(r"[^\w\-]+", "_", f"{monat_pruefen(args.von)}_{args.kategorie}_{args.bezeichnung or ''}")
                           .strip("_") + q.suffix.lower())
        shutil.copy2(q, ziel)
        datei_rel = str(ziel.relative_to(BASIS))
    kid = con.execute(
        "INSERT INTO fahrzeugkosten(kategorie, bezeichnung, betrag_brutto, intervall, von_monat, bis_monat, verteilen,"
        " datei, notiz, ust_satz) VALUES (?,?,?,?,?,?,?,?,?,?)",
        (args.kategorie, args.bezeichnung, zahl(args.betrag), intervall, monat_pruefen(args.von),
         monat_pruefen(args.bis) if args.bis else None, args.verteilen, datei_rel, args.notiz, zahl(args.ust)),
    ).lastrowid
    con.commit()
    print(f"Fahrzeugkosten #{kid}: {args.kategorie} {args.bezeichnung or ''} {eur(zahl(args.betrag))} {intervall} ab "
          f"{monat_name(monat_pruefen(args.von))}")


def cmd_kosten_liste(_args):
    con = verbinden()
    for k in con.execute("SELECT * FROM fahrzeugkosten ORDER BY kategorie, von_monat"):
        bis = monat_name(k["bis_monat"]) if k["bis_monat"] else "laufend"
        vert = f", auf {k['verteilen']} Monate verteilt" if k["intervall"] == "einmalig" and k["verteilen"] > 1 else ""
        print(f"#{k['id']:<3} {k['kategorie']:<13} {(k['bezeichnung'] or ''):<28} {eur(k['betrag_brutto']):>11} "
              f"{k['intervall']:<9} USt {k['ust_satz']:.0f} %  {monat_name(k['von_monat'])} – "
              f"{bis if k['intervall'] != 'einmalig' else ''}{vert}")


def cmd_kosten_loeschen(args):
    con = verbinden()
    n = con.execute("DELETE FROM fahrzeugkosten WHERE id = ?", (args.id,)).rowcount
    con.commit()
    print(f"Fahrzeugkosten #{args.id} gelöscht." if n else f"#{args.id} nicht gefunden.")


def gesamtkosten(monate, lade_k, fk, km):
    """Je Monat: Laden + Fahrzeugkosten, €/km. Liefert (zeilen, kategorien, summe)."""
    kategorien = sorted({c for m in fk for c in fk[m]})
    zeilen, summe = [], {"laden": 0.0, "fix": defaultdict(float), "gesamt": 0.0, "km": 0.0}
    for m in sorted(monate):
        laden = lade_k[m]["summe"]
        fix = {c: fk.get(m, {}).get(c, 0.0) for c in kategorien}
        ges = laden + sum(fix.values())
        kmw = km.get(m)
        zeilen.append({"monat": m, "laden": laden, "fix": fix, "gesamt": ges, "km": kmw,
                       "eur_km": ges / kmw if kmw else None})
        summe["laden"] += laden; summe["gesamt"] += ges
        for c in kategorien:
            summe["fix"][c] += fix[c]
        if kmw:
            summe["km"] += kmw
    summe["eur_km"] = summe["gesamt"] / summe["km"] if summe["km"] else None
    return zeilen, kategorien, summe


def cmd_liste(_args):
    con = verbinden()
    for r in con.execute(
        "SELECT r.*, a.name AS anbieter, (SELECT COUNT(*) FROM ladevorgaenge l WHERE l.rechnung_id=r.id) AS n,"
        " (SELECT SUM(kwh) FROM ladevorgaenge l WHERE l.rechnung_id=r.id) AS kwh"
        " FROM rechnungen r JOIN anbieter a ON a.id=r.anbieter_id ORDER BY r.rechnungsdatum, r.id"
    ):
        print(f"#{r['id']:<4} {r['rechnungsdatum'] or '':10}  {r['anbieter']:<22} Nr. {r['rechnungsnummer'] or '–':<16}"
              f" {r['n']:>3} Vorgänge {num(r['kwh'] or 0, 2):>9} kWh  {eur(r['gesamt_brutto']):>11}")
    ohne = con.execute("SELECT COUNT(*) FROM ladevorgaenge WHERE rechnung_id IS NULL").fetchone()[0]
    if ohne:
        print(f"(+ {ohne} manuell erfasste Ladevorgänge ohne Rechnung)")


def cmd_loeschen(args):
    con = verbinden()
    r = con.execute("SELECT datei FROM rechnungen WHERE id = ?", (args.id,)).fetchone()
    if not r:
        raise SystemExit(f"Rechnung #{args.id} nicht gefunden.")
    con.execute("DELETE FROM rechnungen WHERE id = ?", (args.id,))
    con.commit()
    if r["datei"] and (BASIS / r["datei"]).exists():
        (BASIS / r["datei"]).unlink()
    print(f"Rechnung #{args.id} samt Ladevorgängen gelöscht.")


def cmd_csv(args):
    if args.monat:
        return csv_monat(monat_pruefen(args.monat), args.datei)
    con = verbinden()
    ziel = Path(args.datei) if args.datei else BERICHTE / "ladevorgaenge.csv"
    ziel.parent.mkdir(exist_ok=True)
    rows = con.execute(
        "SELECT l.datum, l.uhrzeit, a.name AS anbieter, l.ort, l.art, l.kwh, l.kosten_brutto,"
        " ROUND(l.kosten_brutto / l.kwh, 4) AS eur_pro_kwh, r.rechnungsnummer"
        " FROM ladevorgaenge l JOIN anbieter a ON a.id=l.anbieter_id"
        " LEFT JOIN rechnungen r ON r.id=l.rechnung_id ORDER BY l.datum, l.uhrzeit"
    ).fetchall()
    with open(ziel, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["Datum", "Uhrzeit", "Anbieter", "Ort", "Art", "kWh", "Kosten €", "€/kWh", "Rechnung"])
        for r in rows:
            w.writerow([r["datum"], r["uhrzeit"] or "", r["anbieter"], r["ort"] or "", r["art"] or "",
                        num(r["kwh"], 3), num(r["kosten_brutto"], 2), num(r["eur_pro_kwh"], 4),
                        r["rechnungsnummer"] or ""])
    print(f"CSV geschrieben: {ziel} ({len(rows)} Zeilen)")


def csv_monat(monat: str, datei: str | None):
    """Kostenaufstellung eines Monats: Ladevorgänge, Gebühren, Summen je Anbieter."""
    con = verbinden()
    lv, zk, km = daten_sammeln(con, monat, monat)
    if not lv and not zk:
        raise SystemExit(f"Keine Daten für {monat_name(monat)}.")
    ziel = Path(datei) if datei else BERICHTE / f"Ladekosten_{monat}.csv"
    ziel.parent.mkdir(exist_ok=True)
    _, monat_anb, _, gesamt = auswerten(lv, zk, km)
    with open(ziel, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow([f"Ladekosten {monat_name(monat)}"])
        w.writerow([])
        w.writerow(["Datum", "Uhrzeit", "Anbieter", "Ort / Säulenbetreiber", "Art", "kWh", "Kosten brutto €", "€/kWh"])
        for v in lv:
            w.writerow([datetime.fromisoformat(v["datum"]).strftime("%d.%m.%Y"), v["uhrzeit"] or "", v["anbieter"],
                        v["ort"] or "", v["art"] or "", num(v["kwh"], 3), num(v["kosten_brutto"], 2),
                        num(v["kosten_brutto"] / v["kwh"], 3)])
        if zk:
            w.writerow([])
            w.writerow(["Gebühren", "", "Anbieter", "Art", "", "", "Betrag brutto €", ""])
            for z in zk:
                w.writerow(["", "", z["anbieter"], z["art"], "", "", num(z["betrag_brutto"], 2), ""])
        w.writerow([])
        w.writerow(["Zusammenfassung", "", "Anbieter", "Ladevorgänge", "kWh", "Ladekosten €", "Gebühren €",
                    "Gesamt €", "Ø €/kWh inkl. Gebühren"])
        for name, a in sorted(monat_anb[monat].items()):
            k = kennzahlen(a)
            w.writerow(["", "", name, k["n"], num(k["kwh"], 3), num(k["kosten"], 2), num(k["zusatz"], 2),
                        num(k["summe"], 2), num(k["preis_eff"], 3)])
        g = kennzahlen(gesamt, km.get(monat))
        w.writerow(["", "", "GESAMT", g["n"], num(g["kwh"], 3), num(g["kosten"], 2), num(g["zusatz"], 2),
                    num(g["summe"], 2), num(g["preis_eff"], 3)])
        if g["km"]:
            w.writerow(["", "", "Gefahrene km", num(g["km"], 0), "kWh/100 km", num(g["kwh_100"], 1),
                        "€/100 km", num(g["eur_100"], 2)])
        fk = fahrzeugkosten_je_monat(con, [monat])[monat]
        fkn = fahrzeugkosten_je_monat(con, [monat], als_netto=True)[monat]
        if fk:
            w.writerow([])
            w.writerow(["Tatsächliche Fahrzeugkosten", "", "Kostenart", "Brutto €", "Netto €"])
            w.writerow(["", "", "Laden (inkl. Gebühren)", num(g["summe"], 2), num(netto(g["summe"]), 2)])
            for c in sorted(fk):
                w.writerow(["", "", c, num(fk[c], 2), num(fkn[c], 2)])
            ges = g["summe"] + sum(fk.values())
            ges_n = netto(g["summe"]) + sum(fkn.values())
            w.writerow(["", "", "GESAMT", num(ges, 2), num(ges_n, 2)])
            if g["km"]:
                w.writerow(["", "", "Kosten je km", num(ges / g["km"], 3), num(ges_n / g["km"], 3)])
                w.writerow(["", "", "Kosten je 100 km", num(ges / g["km"] * 100, 2), num(ges_n / g["km"] * 100, 2)])
    print(f"CSV geschrieben: {ziel} ({len(lv)} Ladevorgänge, {eur(g['summe'])})")


# --------------------------------------------------------------------------- #
# Bericht
# --------------------------------------------------------------------------- #
def daten_sammeln(con, von: str | None, bis: str | None):
    where, par = [], []
    if von:
        where.append("substr(l.datum,1,7) >= ?"); par.append(von)
    if bis:
        where.append("substr(l.datum,1,7) <= ?"); par.append(bis)
    w = ("WHERE " + " AND ".join(where)) if where else ""
    lv = con.execute(
        f"SELECT l.*, a.name AS anbieter, substr(l.datum,1,7) AS monat FROM ladevorgaenge l"
        f" JOIN anbieter a ON a.id=l.anbieter_id {w} ORDER BY l.datum, l.uhrzeit", par
    ).fetchall()

    wz, pz = [], []
    if von:
        wz.append("z.monat >= ?"); pz.append(von)
    if bis:
        wz.append("z.monat <= ?"); pz.append(bis)
    zk = con.execute(
        "SELECT z.*, a.name AS anbieter FROM zusatzkosten z JOIN anbieter a ON a.id=z.anbieter_id "
        + (("WHERE " + " AND ".join(wz)) if wz else ""), pz
    ).fetchall()

    # Kilometer: explizite km haben Vorrang, sonst Differenz der Kilometerstände
    km_rows = con.execute("SELECT * FROM kilometer ORDER BY monat").fetchall()
    km = {}
    letzter_stand = None
    for k in km_rows:
        if k["km"] is not None:
            km[k["monat"]] = k["km"]
        elif k["km_stand"] is not None and letzter_stand is not None:
            km[k["monat"]] = k["km_stand"] - letzter_stand
        if k["km_stand"] is not None:
            letzter_stand = k["km_stand"]
    return lv, zk, km


def agg():
    return {"n": 0, "kwh": 0.0, "kosten": 0.0, "zusatz": 0.0, "preise": []}


def auswerten(lv, zk, km):
    monate = defaultdict(agg)
    monat_anb = defaultdict(lambda: defaultdict(agg))
    anb_ges = defaultdict(agg)
    gesamt = agg()
    for v in lv:
        p = v["kosten_brutto"] / v["kwh"]
        for a in (monate[v["monat"]], monat_anb[v["monat"]][v["anbieter"]], anb_ges[v["anbieter"]], gesamt):
            a["n"] += 1
            a["kwh"] += v["kwh"]
            a["kosten"] += v["kosten_brutto"]
            a["preise"].append(p)
    for z in zk:
        for a in (monate[z["monat"]], monat_anb[z["monat"]][z["anbieter"]], anb_ges[z["anbieter"]], gesamt):
            a["zusatz"] += z["betrag_brutto"]
    for m in km:
        if m in monate or not monate:
            monate[m]  # Monat auch ohne Ladevorgang anzeigen
    return monate, monat_anb, anb_ges, gesamt


def kennzahlen(a, km_wert=None):
    kwh, kosten, zusatz = a["kwh"], a["kosten"], a["zusatz"]
    k = {
        "n": a["n"], "kwh": kwh, "kosten": kosten, "zusatz": zusatz, "summe": kosten + zusatz,
        "preis": kosten / kwh if kwh else None,                      # Ø €/kWh (gewichtet)
        "preis_eff": (kosten + zusatz) / kwh if kwh else None,       # inkl. Grundgebühren
        "preis_min": min(a["preise"]) if a["preise"] else None,
        "preis_max": max(a["preise"]) if a["preise"] else None,
        "preis_mittel": sum(a["preise"]) / len(a["preise"]) if a["preise"] else None,  # Ø je Ladevorgang
        "kwh_vorgang": kwh / a["n"] if a["n"] else None,
        "kosten_vorgang": kosten / a["n"] if a["n"] else None,
        "km": km_wert,
    }
    if km_wert:
        k["kwh_100"] = kwh / km_wert * 100 if kwh else None
        k["eur_100"] = (kosten + zusatz) / km_wert * 100
        k["eur_km"] = (kosten + zusatz) / km_wert
    else:
        k["kwh_100"] = k["eur_100"] = k["eur_km"] = None
    return k


def cmd_bericht(args):
    con = verbinden()
    von = monat_pruefen(args.von) if args.von else None
    bis = monat_pruefen(args.bis) if args.bis else None
    if args.jahr:
        von, bis = f"{args.jahr}-01", f"{args.jahr}-12"
    lv, zk, km = daten_sammeln(con, von, bis)
    if von or bis:
        km = {m: v for m, v in km.items() if (not von or m >= von) and (not bis or m <= bis)}
    if not lv and not zk:
        print("Noch keine Ladevorgänge im gewählten Zeitraum erfasst.")
        return
    monate, monat_anb, anb_ges, gesamt = auswerten(lv, zk, km)
    km_summe = sum(v for v in km.values() if v) or None
    zeitraum = f"{monat_name(min(monate))} – {monat_name(max(monate))}"

    fk = fahrzeugkosten_je_monat(con, sorted(monate))
    lade_k = {m: kennzahlen(monate[m]) for m in monate}
    gk = gesamtkosten(monate, lade_k, fk, km) if any(fk[m] for m in fk) else None
    gk_n = None
    if gk:
        fk_n = fahrzeugkosten_je_monat(con, sorted(monate), als_netto=True)
        gk_n = gesamtkosten(monate, {m: {"summe": netto(lade_k[m]["summe"])} for m in monate}, fk_n, km)

    print(markdown_bericht(monate, monat_anb, anb_ges, gesamt, km, km_summe, zeitraum))
    for titel, daten in (("Tatsächliche Fahrzeugkosten (brutto)", gk), ("Tatsächliche Fahrzeugkosten (netto)", gk_n)):
        if not daten:
            continue
        zeilen, kat, su = daten
        print(f"\n## {titel}\n")
        print("| Monat | km | Laden | " + " | ".join(kat) + " | Gesamt | €/km |")
        print("|---|--:|--:|" + "--:|" * len(kat) + "--:|--:|")
        for z in zeilen:
            print(f"| {monat_name(z['monat'])} | {num(z['km'], 0)} | {eur(z['laden'])} | "
                  + " | ".join(eur(z['fix'][c]) for c in kat) + f" | {eur(z['gesamt'])} | {eur(z['eur_km'], 3)} |")
        print(f"| **Gesamt** | {num(su['km'], 0)} | {eur(su['laden'])} | "
              + " | ".join(eur(su['fix'][c]) for c in kat) + f" | {eur(su['gesamt'])} | {eur(su['eur_km'], 3)} |")

    BERICHTE.mkdir(exist_ok=True)
    ziel = Path(args.html) if args.html else BERICHTE / (
        f"Ladekostenbericht_{args.jahr}.html" if args.jahr else
        f"Ladekostenbericht_{min(monate)}_bis_{max(monate)}.html")
    ziel.write_text(html_bericht(monate, monat_anb, anb_ges, gesamt, km, km_summe, zeitraum, lv, zk, gk, gk_n),
                    encoding="utf-8")
    print(f"\nHTML-Bericht: {ziel}")


def markdown_bericht(monate, monat_anb, anb_ges, gesamt, km, km_summe, zeitraum):
    g = kennzahlen(gesamt, km_summe)
    z = [f"# Ladekostenbericht {zeitraum}", "",
         f"**Gesamt:** {g['n']} Ladevorgänge · {num(g['kwh'], 1)} kWh · {eur(g['summe'])} · "
         f"Ø {eur(g['preis'], 3)}/kWh" + (f" (effektiv inkl. Gebühren {eur(g['preis_eff'], 3)}/kWh)"
                                         if g['zusatz'] else "")
         + (f" · {num(km_summe, 0)} km · {num(g['kwh_100'], 1)} kWh/100 km · {eur(g['eur_100'])}/100 km"
            if km_summe else ""), "",
         "## Monatsübersicht", "",
         "| Monat | km | Vorgänge | kWh | Kosten | Ø €/kWh | eff. €/kWh | kWh/100 km | €/100 km |",
         "|---|--:|--:|--:|--:|--:|--:|--:|--:|"]
    for m in sorted(monate):
        k = kennzahlen(monate[m], km.get(m))
        z.append(f"| {monat_name(m)} | {num(k['km'], 0)} | {k['n']} | {num(k['kwh'], 1)} | {eur(k['summe'])} | "
                 f"{eur(k['preis'], 3)} | {eur(k['preis_eff'], 3)} | {num(k['kwh_100'], 1)} | {eur(k['eur_100'])} |")
    z += ["", "## Je Ladeanbieter (gesamter Zeitraum)", "",
          "| Anbieter | Vorgänge | kWh | Kosten | Ø €/kWh | eff. €/kWh | günstigster | teuerster |",
          "|---|--:|--:|--:|--:|--:|--:|--:|"]
    for name, a in sorted(anb_ges.items(), key=lambda x: (kennzahlen(x[1])["preis"] or 9)):
        k = kennzahlen(a)
        z.append(f"| {name} | {k['n']} | {num(k['kwh'], 1)} | {eur(k['summe'])} | {eur(k['preis'], 3)} | "
                 f"{eur(k['preis_eff'], 3)} | {eur(k['preis_min'], 3)} | {eur(k['preis_max'], 3)} |")
    z += ["", "## Je Monat und Ladeanbieter", ""]
    for m in sorted(monat_anb):
        z += [f"### {monat_name(m)}", "", "| Anbieter | Vorgänge | kWh | Kosten | Ø €/kWh |", "|---|--:|--:|--:|--:|"]
        for name, a in sorted(monat_anb[m].items()):
            k = kennzahlen(a)
            z.append(f"| {name} | {k['n']} | {num(k['kwh'], 1)} | {eur(k['summe'])} | {eur(k['preis_eff'], 3)} |")
        z.append("")
    return "\n".join(z)


def chrome_pfad() -> str | None:
    import os
    kandidaten = [os.environ.get("CHROME"), "/opt/pw-browsers/chromium",
                  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                  "/Applications/Chromium.app/Contents/MacOS/Chromium"]
    kandidaten += [shutil.which(n) for n in ("chromium", "chromium-browser", "google-chrome", "google-chrome-stable")]
    return next((k for k in kandidaten if k and Path(k).exists()), None)


def cmd_kosten_pdf(args):
    """Aufstellung der tatsächlichen Kosten je km (brutto + netto) als PDF."""
    con = verbinden()
    von = monat_pruefen(args.von) if args.von else None
    bis = monat_pruefen(args.bis) if args.bis else None
    if args.jahr:
        von, bis = f"{args.jahr}-01", f"{args.jahr}-12"
    lv, zk, km = daten_sammeln(con, von, bis)
    if von or bis:
        km = {m: v for m, v in km.items() if (not von or m >= von) and (not bis or m <= bis)}
    if not lv and not zk:
        raise SystemExit("Keine Daten im gewählten Zeitraum.")
    monate, _, _, gesamt = auswerten(lv, zk, km)
    mon = sorted(monate)
    lade_k = {m: kennzahlen(monate[m]) for m in monate}
    gk = gesamtkosten(monate, lade_k, fahrzeugkosten_je_monat(con, mon), km)
    gk_n = gesamtkosten(monate, {m: {"summe": netto(lade_k[m]["summe"])} for m in monate},
                        fahrzeugkosten_je_monat(con, mon, als_netto=True), km)
    su, sn = gk[2], gk_n[2]
    g = kennzahlen(gesamt, su["km"] or None)
    zeitraum = f"{monat_name(mon[0])} – {monat_name(mon[-1])}"
    e = html.escape

    pos = ""
    for k in con.execute("SELECT * FROM fahrzeugkosten ORDER BY kategorie, von_monat"):
        if k["intervall"] == "einmalig":
            n = max(1, k["verteilen"] or 1)
            ansatz, art = k["betrag_brutto"] / n, (f"einmalig, auf {n} Monate verteilt" if n > 1 else "einmalig")
        elif k["intervall"] == "jaehrlich":
            ansatz, art = k["betrag_brutto"] / 12, "jährlich, 1/12 je Monat"
        else:
            ansatz, art = k["betrag_brutto"], "monatlich"
        pos += (f"<tr><td>{e(k['kategorie'])}</td><td>{e(k['bezeichnung'] or '')}</td><td>{eur(k['betrag_brutto'])}</td>"
                f"<td>{e(art)}</td><td>{k['ust_satz']:.0f} %</td><td>{eur(ansatz)}</td>"
                f"<td>{eur(netto(ansatz, k['ust_satz']))}</td></tr>")
    pos = (f"<tr><td>Laden</td><td>{g['n']} Ladevorgänge, {num(g['kwh'], 1)} kWh, Ø {eur(g['preis_eff'], 3)}/kWh</td>"
           f"<td>{eur(g['summe'])}</td><td>laut Rechnungen</td><td>19 %</td><td>–</td><td>–</td></tr>") + pos

    def tabelle(daten, titel):
        zeilen, kat, s_ = daten
        kopf = "".join(f"<th>{e(c)}</th>" for c in kat)
        body = "".join(
            f"<tr><td>{e(monat_name(z['monat']))}</td><td>{num(z['km'], 0)}</td><td>{eur(z['laden'])}</td>"
            + "".join(f"<td>{eur(z['fix'][c])}</td>" for c in kat)
            + f"<td><b>{eur(z['gesamt'])}</b></td><td><b>{eur(z['eur_km'], 3)}</b></td>"
            f"<td>{eur(z['eur_km'] * 100 if z['eur_km'] else None)}</td></tr>" for z in zeilen)
        body += (f"<tr class='summe'><td>Gesamt</td><td>{num(s_['km'], 0)}</td><td>{eur(s_['laden'])}</td>"
                 + "".join(f"<td>{eur(s_['fix'][c])}</td>" for c in kat)
                 + f"<td>{eur(s_['gesamt'])}</td><td>{eur(s_['eur_km'], 3)}</td>"
                 f"<td>{eur(s_['eur_km'] * 100 if s_['eur_km'] else None)}</td></tr>")
        return (f"<h2>{e(titel)}</h2><table><thead><tr><th>Monat</th><th>km</th><th>Laden</th>{kopf}"
                f"<th>Gesamt</th><th>€/km</th><th>€/100 km</th></tr></thead><tbody>{body}</tbody></table>")

    anteile = " · ".join([f"Laden {su['laden'] / su['gesamt'] * 100:.0f} %"] +
                         [f"{e(c)} {v / su['gesamt'] * 100:.0f} %" for c, v in
                          sorted(su["fix"].items(), key=lambda x: -x[1])])
    seite = f"""<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Kosten je Kilometer</title>
<style>
@page {{ size: A4 landscape; margin: 14mm 14mm 16mm; }}
* {{ box-sizing: border-box; }}
body {{ font: 10pt/1.45 -apple-system, "Segoe UI", Roboto, "DejaVu Sans", sans-serif; color: #1d1d1f; margin: 0; }}
h1 {{ font-size: 18pt; margin: 0; }} h2 {{ font-size: 12pt; margin: 18px 0 6px; }}
.sub {{ color: #6b6b70; margin: 2px 0 14px; }}
.kacheln {{ display: flex; gap: 10px; }}
.k {{ flex: 1; border: 1px solid #d9d9d6; border-radius: 6px; padding: 8px 12px; }}
.k.haupt {{ border: 2px solid #1f7a5a; }}
.kl {{ color: #6b6b70; font-size: 8.5pt; }} .kw {{ font-size: 15pt; font-weight: 600; }}
table {{ width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }}
th, td {{ padding: 4px 7px; text-align: right; border-bottom: 1px solid #e3e3e0; white-space: nowrap; }}
th:first-child, td:first-child {{ text-align: left; }}
th {{ font-size: 7.5pt; text-transform: uppercase; letter-spacing: .03em; color: #6b6b70; }}
tr.summe td {{ font-weight: 600; border-top: 1.5px solid #1d1d1f; }}
table.pos td:nth-child(2), table.pos th:nth-child(2), table.pos td:nth-child(4), table.pos th:nth-child(4) {{ text-align: left; }}
.hinweis {{ color: #6b6b70; font-size: 8.5pt; margin: 5px 0 0; }}
.block {{ break-inside: avoid; }}
footer {{ color: #6b6b70; font-size: 8pt; margin-top: 14px; }}
</style></head><body>
<h1>Kosten je Kilometer – Mercedes GLC EQ 400</h1>
<p class="sub">Zeitraum {e(zeitraum)} · erstellt am {date.today().strftime('%d.%m.%Y')}</p>
<div class="kacheln">
 <div class="k haupt"><div class="kl">Kosten je km netto</div><div class="kw">{eur(sn['eur_km'], 3)}</div></div>
 <div class="k haupt"><div class="kl">Kosten je km brutto</div><div class="kw">{eur(su['eur_km'], 3)}</div></div>
 <div class="k"><div class="kl">Gefahren</div><div class="kw">{num(su['km'], 0)} km</div></div>
 <div class="k"><div class="kl">Gesamtkosten netto</div><div class="kw">{eur(sn['gesamt'])}</div></div>
 <div class="k"><div class="kl">Gesamtkosten brutto</div><div class="kw">{eur(su['gesamt'])}</div></div>
 <div class="k"><div class="kl">Verbrauch</div><div class="kw">{num(g['kwh_100'], 1)} kWh/100 km</div></div>
</div>
<div class="block">{tabelle(gk_n, "Kosten je Kilometer netto (ohne Vorsteuer)")}
<p class="hinweis">Netto = brutto abzüglich der enthaltenen, als Vorsteuer abziehbaren Umsatzsteuer (19 %). Versicherung und Garagenmiete enthalten keine Umsatzsteuer und sind unverändert.</p></div>
<div class="block">{tabelle(gk, "Kosten je Kilometer brutto")}
<p class="hinweis">Kostenanteile brutto: {anteile}.</p></div>
<div class="block"><h2>Erfasste Kostenpositionen</h2>
<table class="pos"><thead><tr><th>Kostenart</th><th>Bezeichnung</th><th>Betrag brutto</th><th>Ansatz</th><th>USt</th><th>je Monat brutto</th><th>je Monat netto</th></tr></thead>
<tbody>{pos}</tbody></table>
<p class="hinweis">Kilometer aus dem Fahrtenbuch (Kilometerstand am Monatsende). Ladekosten aus den Einzelrechnungen der Ladeanbieter inkl. Grundgebühren. Leasinglaufzeit 36 Monate; mehrjährige Einmalposten sind auf 36 Monate verteilt.</p></div>
<footer>Datenquelle: ladekosten.db</footer>
</body></html>"""
    BERICHTE.mkdir(exist_ok=True)
    name = f"Kosten_je_km_{args.jahr}" if args.jahr else f"Kosten_je_km_{mon[0]}_bis_{mon[-1]}"
    ziel_html = BERICHTE / f"{name}.html"
    ziel_html.write_text(seite, encoding="utf-8")
    ziel_pdf = Path(args.datei) if args.datei else BERICHTE / f"{name}.pdf"
    chrome = chrome_pfad()
    if not chrome:
        print(f"Kein Chrome/Chromium gefunden – HTML geschrieben: {ziel_html} (im Browser als PDF drucken)")
        return
    subprocess.run([chrome, "--headless", "--no-sandbox", "--disable-gpu", "--no-pdf-header-footer",
                    f"--print-to-pdf={ziel_pdf.resolve()}", ziel_html.resolve().as_uri()],
                   check=True, capture_output=True)
    print(f"PDF geschrieben: {ziel_pdf}")


def gk_tabelle(daten, titel, hinweis):
    e = html.escape
    zeilen, kat, su = daten
    kopf = "".join(f"<th>{e(c)}</th>" for c in kat)
    body = "".join(
        f"<tr><td>{e(monat_name(z['monat']))}</td><td>{num(z['km'], 0)}</td><td>{eur(z['laden'])}</td>"
        + "".join(f"<td>{eur(z['fix'][c])}</td>" for c in kat)
        + f"<td><b>{eur(z['gesamt'])}</b></td><td><b>{eur(z['eur_km'], 3)}</b></td>"
        f"<td>{eur(z['eur_km'] * 100 if z['eur_km'] else None)}</td></tr>" for z in zeilen)
    body += (f"<tr class='summe'><td>Gesamt</td><td>{num(su['km'], 0)}</td><td>{eur(su['laden'])}</td>"
             + "".join(f"<td>{eur(su['fix'][c])}</td>" for c in kat)
             + f"<td>{eur(su['gesamt'])}</td><td>{eur(su['eur_km'], 3)}</td>"
             f"<td>{eur(su['eur_km'] * 100 if su['eur_km'] else None)}</td></tr>")
    return f"""
<h2>{e(titel)}</h2>
<div class="tab"><table>
<thead><tr><th>Monat</th><th>km</th><th>Laden</th>{kopf}<th>Gesamt</th><th>€/km</th><th>€/100 km</th></tr></thead>
<tbody>{body}</tbody></table></div>
<p class="hinweis">{hinweis}</p>"""


def html_bericht(monate, monat_anb, anb_ges, gesamt, km, km_summe, zeitraum, lv, zk, gk=None, gk_n=None):
    e = html.escape
    g = kennzahlen(gesamt, km_summe)
    max_preis = max((kennzahlen(monate[m])["preis_eff"] or 0) for m in monate) or 1

    kacheln = [
        ("Ladevorgänge", str(g["n"])),
        ("Geladen", f"{num(g['kwh'], 1)} kWh"),
        ("Ladekosten gesamt", eur(g["summe"])),
        ("Ø Preis je kWh", eur(g["preis_eff"], 3)),
    ]
    if km_summe:
        kacheln += [("Gefahren", f"{num(km_summe, 0)} km"),
                    ("Ladekosten je 100 km", eur(g["eur_100"]))]
    gk_html = ""
    if gk:
        zeilen, kat, su = gk
        if su["eur_km"]:
            kacheln.insert(0, ("Kosten je km brutto", eur(su["eur_km"], 3)))
        kacheln.insert(1 if su["eur_km"] else 0, ("Fahrzeugkosten gesamt", eur(su["gesamt"])))
        anteile = " · ".join(f"{e(c)} {su['fix'][c] / su['gesamt'] * 100:.0f} %" for c in kat if su["gesamt"])
        gk_html = gk_tabelle(gk, "Tatsächliche Fahrzeugkosten (brutto)",
                             f"Anteile: Laden {su['laden'] / su['gesamt'] * 100:.0f} % · {anteile}. Jahreskosten sind mit "
                             "1/12 je Monat angesetzt, einmalige Rechnungen im Monat der Rechnung bzw. über die "
                             "angegebene Zahl von Monaten verteilt.")
        if gk_n:
            sn = gk_n[2]
            if sn["eur_km"]:
                kacheln.insert(1, ("Kosten je km netto", eur(sn["eur_km"], 3)))
            gk_html += gk_tabelle(gk_n, "Tatsächliche Fahrzeugkosten (netto, ohne Vorsteuer)",
                                  "Netto = Brutto abzüglich der enthaltenen, als Vorsteuer abziehbaren Umsatzsteuer "
                                  "(Laden, Leasing, Reifen, Digitale Dienste 19 %). Positionen ohne Umsatzsteuer "
                                  "(Versicherung, Garagenmiete) bleiben unverändert.")

    kachel_html = "".join(f'<div class="kachel"><div class="kl">{e(a)}</div><div class="kw">{e(b)}</div></div>'
                          for a, b in kacheln)

    zeilen = []
    for m in sorted(monate):
        k = kennzahlen(monate[m], km.get(m))
        breite = (k["preis_eff"] or 0) / max_preis * 100
        zeilen.append(
            f"<tr><td>{e(monat_name(m))}</td><td>{num(k['km'], 0)}</td><td>{k['n']}</td>"
            f"<td>{num(k['kwh'], 1)}</td><td>{eur(k['summe'])}</td>"
            f"<td class='balken'><span style='width:{breite:.0f}%'></span><b>{eur(k['preis_eff'], 3)}</b></td>"
            f"<td>{num(k['kwh_100'], 1)}</td><td>{eur(k['eur_100'])}</td></tr>")
    monat_tab = "".join(zeilen)
    gk = g
    monat_tab += (f"<tr class='summe'><td>Gesamt</td><td>{num(km_summe, 0)}</td><td>{gk['n']}</td>"
                  f"<td>{num(gk['kwh'], 1)}</td><td>{eur(gk['summe'])}</td><td>{eur(gk['preis_eff'], 3)}</td>"
                  f"<td>{num(gk['kwh_100'], 1)}</td><td>{eur(gk['eur_100'])}</td></tr>")

    anb_tab = ""
    for name, a in sorted(anb_ges.items(), key=lambda x: (kennzahlen(x[1])["preis_eff"] or 9)):
        k = kennzahlen(a)
        anb_tab += (f"<tr><td>{e(name)}</td><td>{k['n']}</td><td>{num(k['kwh'], 1)}</td>"
                    f"<td>{eur(k['kosten'])}</td><td>{eur(k['zusatz']) if k['zusatz'] else '–'}</td>"
                    f"<td><b>{eur(k['preis_eff'], 3)}</b></td><td>{eur(k['preis_mittel'], 3)}</td>"
                    f"<td>{eur(k['preis_min'], 3)} – {eur(k['preis_max'], 3)}</td>"
                    f"<td>{num(k['kwh_vorgang'], 1)}</td></tr>")

    monat_detail = ""
    for m in sorted(monat_anb):
        rows = ""
        for name, a in sorted(monat_anb[m].items(), key=lambda x: (kennzahlen(x[1])["preis_eff"] or 9)):
            k = kennzahlen(a)
            rows += (f"<tr><td>{e(name)}</td><td>{k['n']}</td><td>{num(k['kwh'], 1)}</td>"
                     f"<td>{eur(k['summe'])}</td><td><b>{eur(k['preis_eff'], 3)}</b></td>"
                     f"<td>{eur(k['preis_min'], 3)} – {eur(k['preis_max'], 3)}</td></tr>")
        vorgaenge = "".join(
            f"<tr><td>{datetime.fromisoformat(v['datum']).strftime('%d.%m.%Y')} {e(v['uhrzeit'] or '')}</td>"
            f"<td>{e(v['anbieter'])}</td><td>{e(v['ort'] or '')}</td><td>{e(v['art'] or '')}</td>"
            f"<td>{num(v['kwh'], 2)}</td><td>{eur(v['kosten_brutto'])}</td>"
            f"<td>{eur(v['kosten_brutto'] / v['kwh'], 3)}</td></tr>"
            for v in lv if v["monat"] == m)
        zus = "".join(f"<li>{e(z['anbieter'])}: {e(z['art'])} {eur(z['betrag_brutto'])}</li>"
                      for z in zk if z["monat"] == m)
        monat_detail += f"""
<section class="monat">
  <h3>{e(monat_name(m))}{f" · {num(km.get(m), 0)} km" if km.get(m) else ""}</h3>
  <table><thead><tr><th>Anbieter</th><th>Vorgänge</th><th>kWh</th><th>Kosten</th><th>Ø €/kWh</th><th>Spanne €/kWh</th></tr></thead>
  <tbody>{rows}</tbody></table>
  {f"<p class='hinweis'>Zusatzkosten:</p><ul>{zus}</ul>" if zus else ""}
  <details><summary>Einzelne Ladevorgänge</summary>
  <table class="klein"><thead><tr><th>Datum</th><th>Anbieter</th><th>Ort</th><th>Art</th><th>kWh</th><th>Kosten</th><th>€/kWh</th></tr></thead>
  <tbody>{vorgaenge}</tbody></table></details>
</section>"""

    return f"""<!doctype html>
<html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ladekostenbericht</title>
<style>
:root {{ --bg:#f7f7f5; --karte:#fff; --text:#1d1d1f; --leise:#6b6b70; --linie:#e3e3e0; --akzent:#1f7a5a; --balken:#cfe8dd; }}
@media (prefers-color-scheme: dark) {{ :root {{ --bg:#141416; --karte:#1e1e21; --text:#ececee; --leise:#9a9aa2; --linie:#2e2e33; --akzent:#5cc9a0; --balken:#1f4a3b; }} }}
* {{ box-sizing:border-box; }}
body {{ margin:0; background:var(--bg); color:var(--text); font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }}
main {{ max-width:1000px; margin:0 auto; padding:32px 16px 64px; }}
h1 {{ font-size:26px; margin:0 0 4px; }} h2 {{ font-size:19px; margin:40px 0 12px; }} h3 {{ font-size:16px; margin:0 0 10px; }}
.sub {{ color:var(--leise); margin:0 0 24px; }}
.kacheln {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px; }}
.kachel {{ background:var(--karte); border:1px solid var(--linie); border-radius:10px; padding:14px 16px; }}
.kl {{ color:var(--leise); font-size:13px; }} .kw {{ font-size:22px; font-weight:600; font-variant-numeric:tabular-nums; }}
.tab {{ overflow-x:auto; background:var(--karte); border:1px solid var(--linie); border-radius:10px; }}
table {{ width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }}
th,td {{ padding:8px 12px; text-align:right; border-bottom:1px solid var(--linie); white-space:nowrap; }}
th:first-child,td:first-child {{ text-align:left; }}
th {{ font-size:12px; text-transform:uppercase; letter-spacing:.03em; color:var(--leise); font-weight:600; }}
tr.summe td {{ font-weight:600; border-top:2px solid var(--text); }}
td.balken {{ position:relative; min-width:130px; }}
td.balken span {{ position:absolute; right:12px; top:7px; bottom:7px; background:var(--balken); border-radius:3px; max-width:calc(100% - 24px); }}
td.balken b {{ position:relative; }}
.monat {{ background:var(--karte); border:1px solid var(--linie); border-radius:10px; padding:16px; margin-bottom:14px; overflow-x:auto; }}
.monat table th,.monat table td {{ padding:6px 8px; }}
table.klein {{ font-size:13px; margin-top:8px; }}
details summary {{ cursor:pointer; color:var(--akzent); margin-top:10px; }}
.hinweis {{ color:var(--leise); font-size:13px; margin:10px 0 0; }}
footer {{ color:var(--leise); font-size:12px; margin-top:32px; }}
@media print {{ body {{ background:#fff; }} details {{ display:block; }} details > * {{ display:block; }} .monat {{ break-inside:avoid; }} }}
</style></head>
<body><main>
<h1>{"Fahrzeugkostenbericht" if gk else "Ladekostenbericht"}</h1>
<p class="sub">{e(zeitraum)} · erstellt am {date.today().strftime('%d.%m.%Y')}</p>
<div class="kacheln">{kachel_html}</div>

{gk_html}

<h2>Monatsübersicht Laden</h2>
<div class="tab"><table>
<thead><tr><th>Monat</th><th>km</th><th>Vorgänge</th><th>kWh</th><th>Kosten</th><th>Ø €/kWh</th><th>kWh/100 km</th><th>€/100 km</th></tr></thead>
<tbody>{monat_tab}</tbody></table></div>

<h2>Je Ladeanbieter</h2>
<div class="tab"><table>
<thead><tr><th>Anbieter</th><th>Vorgänge</th><th>kWh</th><th>Ladekosten</th><th>Gebühren</th><th>Ø €/kWh</th><th>Ø je Vorgang</th><th>Spanne €/kWh</th><th>Ø kWh/Vorgang</th></tr></thead>
<tbody>{anb_tab}</tbody></table></div>
<p class="hinweis">Ø €/kWh = (Ladekosten + Gebühren) ÷ geladene kWh. „Ø je Vorgang“ = einfacher Mittelwert der €/kWh der einzelnen Ladevorgänge. Sortiert vom günstigsten Anbieter.</p>

<h2>Je Monat und Ladeanbieter</h2>
{monat_detail}

<footer>Alle Beträge brutto. Datenquelle: ladekosten.db</footer>
</main></body></html>"""


# --------------------------------------------------------------------------- #
def main():
    ap = argparse.ArgumentParser(description="Ladekosten-Datenbank für das E-Auto")
    sp = ap.add_subparsers(dest="befehl", required=True)

    sp.add_parser("init", help="Datenbank anlegen").set_defaults(f=cmd_init)

    p = sp.add_parser("pdftext", help="Text einer PDF-Rechnung ausgeben")
    p.add_argument("pdf"); p.set_defaults(f=cmd_pdftext)

    p = sp.add_parser("import", help="Rechnung aus JSON-Datei übernehmen")
    p.add_argument("json"); p.add_argument("--probe", action="store_true", help="nur prüfen, nichts speichern")
    p.set_defaults(f=cmd_import)

    p = sp.add_parser("laden", help="Ladevorgang manuell erfassen")
    p.add_argument("--datum", required=True); p.add_argument("--anbieter", required=True)
    p.add_argument("--kwh", required=True); p.add_argument("--kosten"); p.add_argument("--preis", help="€/kWh")
    p.add_argument("--uhrzeit"); p.add_argument("--ort"); p.add_argument("--art"); p.add_argument("--notiz")
    p.set_defaults(f=cmd_laden)

    p = sp.add_parser("km", help="Kilometer eines Monats erfassen")
    p.add_argument("--monat", required=True); p.add_argument("--km", help="gefahrene km im Monat")
    p.add_argument("--stand", help="Kilometerstand am Monatsende"); p.add_argument("--notiz")
    p.set_defaults(f=cmd_km)

    sp.add_parser("liste", help="Rechnungen anzeigen").set_defaults(f=cmd_liste)

    p = sp.add_parser("kosten", help="Fahrzeugkosten erfassen (Leasing, Garage, Versicherung, Rechnungen)")
    p.add_argument("--kategorie", required=True, help="z. B. Leasing, Garage, Versicherung, Wartung, Reifen")
    p.add_argument("--bezeichnung"); p.add_argument("--betrag", required=True, help="brutto")
    p.add_argument("--intervall", required=True, help="monatlich | jaehrlich | einmalig")
    p.add_argument("--von", required=True, help="JJJJ-MM (bei einmalig: Monat der Rechnung)")
    p.add_argument("--bis", help="JJJJ-MM, leer = laufend")
    p.add_argument("--verteilen", type=int, default=1, help="einmalig: auf so viele Monate verteilen")
    p.add_argument("--datei", help="Beleg (PDF) ablegen"); p.add_argument("--notiz")
    p.add_argument("--ust", default="19", help="enthaltene, abziehbare USt in %% (0 z. B. Versicherung, private Miete)")
    p.set_defaults(f=cmd_kosten)

    sp.add_parser("kosten-liste", help="Fahrzeugkosten anzeigen").set_defaults(f=cmd_kosten_liste)

    p = sp.add_parser("kosten-pdf", help="Aufstellung Kosten je km (brutto/netto) als PDF")
    p.add_argument("--jahr", type=int); p.add_argument("--von"); p.add_argument("--bis")
    p.add_argument("--datei", help="Ziel-PDF"); p.set_defaults(f=cmd_kosten_pdf)
    p = sp.add_parser("kosten-loeschen", help="Fahrzeugkosten löschen")
    p.add_argument("id", type=int); p.set_defaults(f=cmd_kosten_loeschen)

    p = sp.add_parser("loeschen", help="Rechnung löschen")
    p.add_argument("id", type=int); p.set_defaults(f=cmd_loeschen)

    p = sp.add_parser("bericht", help="Monatsbericht erstellen")
    p.add_argument("--jahr", type=int); p.add_argument("--von", help="JJJJ-MM"); p.add_argument("--bis", help="JJJJ-MM")
    p.add_argument("--html", help="Zieldatei für den HTML-Bericht")
    p.set_defaults(f=cmd_bericht)

    p = sp.add_parser("csv", help="Ladevorgänge als CSV exportieren")
    p.add_argument("--datei"); p.add_argument("--monat", help="JJJJ-MM: Kostenaufstellung nur dieses Monats")
    p.set_defaults(f=cmd_csv)

    args = ap.parse_args()
    args.f(args)


if __name__ == "__main__":
    main()
