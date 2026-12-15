-- =====================================================================
-- Erweiterung 08: Kundenart "Onlineschulung IHK" (Strober und Partner)
--                 und zweiter Ansprechpartner mit E-Mail und Telefon
-- Im Supabase SQL Editor (oben rechts "Database", nicht "Logs") einfügen
-- und "Run". Vorhandene Daten bleiben erhalten.
-- =====================================================================

-- Neue Kundenart bei Strober und Partner
alter table public.kunden drop constraint if exists kunden_strober_art_check;
alter table public.kunden add constraint kunden_strober_art_check
  check (strober_art in ('','gb','schulung','ihk'));

-- Zweiter Ansprechpartner
alter table public.kunden
  add column if not exists ansprechpartner2 text not null default '',
  add column if not exists telefon2         text not null default '',
  add column if not exists email2           text not null default '';

notify pgrst, 'reload schema';

-- Kontrolle: muss 3 Zeilen zeigen
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'kunden' and column_name in ('ansprechpartner2','telefon2','email2');
