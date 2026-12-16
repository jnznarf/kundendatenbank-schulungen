-- =====================================================================
-- Erweiterung 13: E-Mails löschen (in der App und im Postfach)
--   - neuer Status "loeschen": die App markiert die E-Mail, die Funktion
--     "mail-abruf" verschiebt sie im Postfach in den Papierkorb und
--     entfernt sie danach aus der Datenbank
-- Im Supabase SQL Editor (oben rechts "Database", nicht "Logs") einfügen
-- und "Run". Vorhandene Daten bleiben erhalten.
-- Danach die Funktion "mail-abruf" neu bereitstellen (index.ts ersetzen).
-- =====================================================================

alter table public.emails drop constraint if exists emails_status_check;
alter table public.emails add constraint emails_status_check
  check (status in ('offen','erledigt','ignoriert','loeschen'));

-- Fehlerhinweis, falls das Verschieben im Postfach nicht klappt
alter table public.emails add column if not exists loesch_fehler text not null default '';

-- Die Funktion "mail-abruf" darf erledigte Löschaufträge entfernen
grant delete on public.emails to service_role;

notify pgrst, 'reload schema';

-- Kontrolle: muss eine Zeile mit "loeschen" zeigen
select pg_get_constraintdef(oid) as status_pruefung from pg_constraint
where conname = 'emails_status_check' and pg_get_constraintdef(oid) like '%loeschen%';
