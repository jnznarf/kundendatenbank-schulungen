-- =====================================================================
-- Erweiterung 11: Mehrere Postfächer beim E-Mail-Abruf
-- Im Supabase SQL Editor einfügen und "Run". Vorhandene Daten bleiben
-- erhalten. Mehrfaches Ausführen schadet nicht. Setzt Erweiterung 10 voraus.
--
-- Merkt sich bei jeder E-Mail, über welches Postfach sie kam. Die Zugangs-
-- daten weiterer Postfächer stehen nur in Supabase unter Edge Functions →
-- Secrets (IMAP2_HOST, IMAP2_USER, IMAP2_PASSWORT, optional IMAP2_NAME).
-- =====================================================================

alter table public.emails add column if not exists postfach text not null default '';

-- Schnittstelle (PostgREST) die neue Spalte sofort bekannt machen
notify pgrst, 'reload schema';
