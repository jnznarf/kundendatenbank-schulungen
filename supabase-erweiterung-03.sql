-- =====================================================================
-- Erweiterung 03: Telefon mobil, Schulungsinhalte und Teilnehmerliste
-- Im Supabase SQL Editor (oben rechts "Database", nicht "Logs") einfügen
-- und "Run". Vorhandene Daten bleiben erhalten.
-- =====================================================================

-- Kunden: Mobilnummer
alter table public.kunden
  add column if not exists mobil text not null default '';

-- Termine: Schulungsinhalte und Teilnehmerliste (Anrede, Vorname, Name)
alter table public.termine
  add column if not exists schulungsinhalte  text  not null default '',
  add column if not exists teilnehmer_liste  jsonb not null default '[]'::jsonb;

alter table public.termine drop constraint if exists termine_teilnehmer_liste_check;
alter table public.termine add constraint termine_teilnehmer_liste_check
  check (jsonb_typeof(teilnehmer_liste) = 'array');

-- Schnittstelle sofort über die neuen Spalten informieren
notify pgrst, 'reload schema';

-- Fertig: "Success. No rows returned"
