-- =====================================================================
-- Erweiterung 17: Termine – zweiter Bericht
--   Zu jedem Termin kann ein zweiter Bericht eingetragen werden
--   (Berichtsart, Berichtsnummer, erstellt/versandt am, Entwurf am).
-- Im Supabase SQL Editor einfügen und "Run". Vorhandene Daten bleiben erhalten.
-- =====================================================================

alter table public.termine add column if not exists bericht2_art text not null default '';
alter table public.termine add column if not exists bericht2_nr text not null default '';
alter table public.termine add column if not exists bericht2_datum date;
alter table public.termine add column if not exists bericht2_entwurf_datum date;

notify pgrst, 'reload schema';

-- Kontrolle: muss vier Zeilen zeigen
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'termine'
  and column_name like 'bericht2_%'
order by column_name;
