-- =====================================================================
-- Erweiterung 16: E-Mails – wer hat sie wann bearbeitet
--   - bearbeitet_von: '' (niemand), 'beatrix' (Beatrix Franz), 'juergen' (Jürgen Franz)
--   - bearbeitet_am:  Zeitpunkt der Bearbeitung
--   - markierung:     zuletzt im Postfach abgeglichene Markierung (für den Abgleich
--                     in beide Richtungen mit Apple Mail; setzt die Funktion „mail-abruf“)
-- Im Supabase SQL Editor (oben rechts "Database", nicht "Logs") einfügen
-- und "Run". Vorhandene Daten bleiben erhalten.
-- =====================================================================

alter table public.emails add column if not exists bearbeitet_von text not null default '';
alter table public.emails add column if not exists bearbeitet_am timestamptz;
alter table public.emails add column if not exists markierung text not null default '';

alter table public.emails drop constraint if exists emails_bearbeitet_von_check;
alter table public.emails add constraint emails_bearbeitet_von_check
  check (bearbeitet_von in ('','beatrix','juergen'));
alter table public.emails drop constraint if exists emails_markierung_check;
alter table public.emails add constraint emails_markierung_check
  check (markierung in ('','beatrix','juergen'));

grant select, insert, update, delete on public.emails to service_role;

notify pgrst, 'reload schema';

-- Kontrolle: muss drei Zeilen zeigen (bearbeitet_am, bearbeitet_von, markierung)
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'emails'
  and column_name in ('bearbeitet_von','bearbeitet_am','markierung')
order by column_name;
