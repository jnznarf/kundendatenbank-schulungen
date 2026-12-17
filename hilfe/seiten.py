# Hilfsskript für render.js: Seitenzahlen der Sprungziele lesen bzw. PDF-Eigenschaften setzen.
import sys, json
from pypdf import PdfReader, PdfWriter
datei = sys.argv[1]
if len(sys.argv) > 2 and sys.argv[2] == "--metadaten":
    w = PdfWriter(clone_from=PdfReader(datei))
    if len(sys.argv) > 4 and sys.argv[4] == "handbuch":
        w.add_metadata({"/Title": "Kundendatenbank Schulungen – Nutzerhandbuch",
            "/Subject": "Bedienungsanleitung zur App Kundendatenbank Schulungen, Version " + sys.argv[3],
            "/Keywords": "Kundendatenbank, Nutzerhandbuch, Bedienung, Hilfe, FAQ, Stichwortverzeichnis, Anmeldung, Zwei-Faktor, Code, "
                         "Offene ToDos, Termine, Kunden, E-Mails, Bearbeitet von, Apple Mail, Archiv, Papierkorb, iCloud, PDF, "
                         "Jahresberichte, Terminplanung, Numbers, Hotel, Auswertung, Sicherung, Update"})
        w.write(datei); sys.exit(0)
    w.add_metadata({"/Title": "Kundendatenbank Schulungen – Anleitung, FAQ und Stichwortverzeichnis",
        "/Subject": "Anleitung zur Web-App Kundendatenbank Schulungen, Version " + sys.argv[3],
        "/Keywords": "Kundendatenbank, Anleitung, Hilfe, FAQ, Stichwortverzeichnis, Zwei-Faktor, 2FA, MFA, Code, Sicherung, Backup, "
                     "E-Mails, Archiv, Papierkorb, iCloud, PDF, Jahresberichte, Gb-Kunde, Auswertung, Kundenart, Supabase, SQL, "
                     "GitHub Pages, Numbers, Hotel, Update"})
    w.write(datei)
else:
    r = PdfReader(datei); out = {}
    for name, d in r.named_destinations.items():
        try: out[name.lstrip("/")] = r.get_destination_page_number(d) + 1
        except Exception: pass
    print(json.dumps(out))
