-- =====================================================================
-- Erweiterung 01: Auftraggeber, Strober-Kundenart, Honorarsätze, Berichtsart/-nummer
-- Einmalig im Supabase-Dashboard unter "SQL Editor" einfügen und "Run".
-- Vorhandene Daten bleiben erhalten. Mehrfaches Ausführen schadet nicht.
-- =====================================================================

-- ---------- Kunden: Auftraggeber und Honorarsätze ----------
alter table public.kunden
  add column if not exists auftraggeber            text not null default 'eigen',
  add column if not exists hon_tagessatz           numeric(12,2),
  add column if not exists hon_stundensatz         numeric(12,2),
  add column if not exists hon_km                  numeric(12,3),
  add column if not exists hon_seminarunterlagen   numeric(12,2),
  add column if not exists hon_uebernachtung       numeric(12,2),
  add column if not exists hon_buerotag            numeric(12,2),
  add column if not exists hon_individuell_betrag  numeric(12,2),
  add column if not exists hon_individuell_art     text not null default '',
  add column if not exists hon_individuell_text    text not null default '',
  add column if not exists strober_art             text not null default '';

alter table public.kunden drop constraint if exists kunden_auftraggeber_check;
alter table public.kunden add constraint kunden_auftraggeber_check
  check (auftraggeber in ('eigen','strober'));

alter table public.kunden drop constraint if exists kunden_hon_individuell_art_check;
alter table public.kunden add constraint kunden_hon_individuell_art_check
  check (hon_individuell_art in ('','stunde','pauschal'));

alter table public.kunden drop constraint if exists kunden_strober_art_check;
alter table public.kunden add constraint kunden_strober_art_check
  check (strober_art in ('','gb','schulung'));

create index if not exists kunden_auftraggeber_idx on public.kunden(auftraggeber);

-- ---------- Termine: Berichtsart und Berichtsnummer ----------
alter table public.termine
  add column if not exists bericht_art  text not null default '',
  add column if not exists bericht_nr   text not null default '';

-- Schnittstelle sofort über die neuen Spalten informieren
notify pgrst, 'reload schema';

-- Fertig: "Success. No rows returned"
