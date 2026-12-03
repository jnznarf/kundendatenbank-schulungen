-- =====================================================================
-- Erweiterung 04: Jahrespauschale für eigene Kunden
-- Im Supabase SQL Editor (oben rechts "Database", nicht "Logs") einfügen
-- und "Run". Vorhandene Daten bleiben erhalten.
-- =====================================================================

alter table public.kunden
  add column if not exists hon_jahrespauschale numeric(12,2);

-- Schnittstelle sofort über die neue Spalte informieren
notify pgrst, 'reload schema';

-- Fertig: "Success. No rows returned"
