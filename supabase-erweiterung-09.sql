-- =====================================================================
-- Erweiterung 09: Onlineschulungen (IHK) nach Stunden oder Pauschale,
--                 Trainer je Termin
-- Im Supabase SQL Editor (oben rechts "Database", nicht "Logs") einfügen
-- und "Run". Vorhandene Daten bleiben erhalten.
-- =====================================================================

-- Kunde: Pauschale für Halbtagesschulungen (Tagespauschale = Tagessatz)
alter table public.kunden
  add column if not exists hon_halbtag numeric(12,2);

-- Onlineschulung IHK braucht keinen Kilometersatz
update public.kunden set hon_km = null where auftraggeber = 'strober' and strober_art = 'ihk';

-- Termin: Trainer (leer = Jürgen Franz) und Abrechnung der Onlineschulung
alter table public.termine
  add column if not exists trainer        text not null default '',
  add column if not exists online_art     text not null default '',
  add column if not exists online_stunden numeric(6,2),
  add column if not exists online_satz    numeric(12,2);
alter table public.termine drop constraint if exists termine_online_art_check;
alter table public.termine add constraint termine_online_art_check
  check (online_art in ('','stunden','halbtag','tag'));

notify pgrst, 'reload schema';

-- Kontrolle: muss 5 Zeilen zeigen
select table_name, column_name from information_schema.columns
where table_schema = 'public' and column_name in ('hon_halbtag','trainer','online_art','online_stunden','online_satz')
order by table_name, column_name;
