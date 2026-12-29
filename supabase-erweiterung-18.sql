-- =====================================================================
-- Erweiterung 18: Kunden – Lieferantennummer, Entfernung, Mobilnummer 2. Ansprechpartner
--   - lieferantennr:  unsere Lieferantennummer beim Kunden
--   - entfernung_km:  einfache Entfernung Koblenz – Kunde in km
--   - mobil2:         Mobilnummer des 2. Ansprechpartners
-- Im Supabase SQL Editor einfügen und "Run". Vorhandene Daten bleiben erhalten.
-- =====================================================================

alter table public.kunden add column if not exists lieferantennr text not null default '';
alter table public.kunden add column if not exists entfernung_km numeric;
alter table public.kunden add column if not exists mobil2 text not null default '';

notify pgrst, 'reload schema';

-- Kontrolle: muss drei Zeilen zeigen (entfernung_km, lieferantennr, mobil2)
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'kunden'
  and column_name in ('lieferantennr','entfernung_km','mobil2')
order by column_name;
