-- =====================================================================
-- Erweiterung 05: Bericht im Entwurf erstellt (Datum)
-- Im Supabase SQL Editor (oben rechts "Database", nicht "Logs") einfügen
-- und "Run". Vorhandene Daten bleiben erhalten.
-- =====================================================================

alter table public.termine
  add column if not exists bericht_entwurf_datum date;

-- Schnittstelle sofort über die neue Spalte informieren
notify pgrst, 'reload schema';

-- Fertig: "Success. No rows returned"
