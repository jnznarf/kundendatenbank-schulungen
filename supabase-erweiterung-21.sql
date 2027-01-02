-- =====================================================================
-- Kundendatenbank – Erweiterung 21: Pauschalen der eigenen Kunden
--   Jahres-/Monatspauschale Gb-Tätigkeit, Jahrespauschale Ladungssicherungs-
--   schulungen und Pauschalen für Beförderungspapiere (ADR, IATA-DGR, IMDG-Code),
--   jeweils mit Angebotsnummer. Gespeichert als JSON in der Spalte „pauschalen“.
-- Im Supabase SQL Editor einfügen und „Run“ tippen. Mehrfaches Ausführen schadet nicht.
-- =====================================================================

alter table public.kunden add column if not exists pauschalen jsonb not null default '{}'::jsonb;

notify pgrst, 'reload schema';

-- Kontrolle: muss „ok“ zeigen
select case when exists (select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'kunden' and column_name = 'pauschalen') then 'ok' else 'FEHLT' end as stand;
