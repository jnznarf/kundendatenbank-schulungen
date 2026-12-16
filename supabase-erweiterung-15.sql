-- =====================================================================
-- Erweiterung 15: Zwei-Faktor-Anmeldung in der Datenbank verlangen
--   Erst ausführen, NACHDEM die Zwei-Faktor-Anmeldung in der App
--   eingerichtet ist (QR-Code gescannt, Code bestätigt) – für jeden
--   freigegebenen Benutzer.
--   Danach liefert die Datenbank Daten nur noch, wenn die Anmeldung
--   mit Code bestätigt wurde (Stufe „aal2“). Ein gestohlenes Passwort
--   allein reicht dann nicht mehr.
-- Im Supabase SQL Editor (oben rechts "Database") einfügen und "Run".
--
-- Notfall (Handy mit der Code-App verloren): Supabase → Authentication
-- → Users → Benutzer anklicken → bei „Multi-Factor“ den Faktor löschen.
-- Danach richtet die App beim nächsten Anmelden einen neuen ein.
-- =====================================================================

create or replace function public.ist_erlaubt()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
     and exists (
       select 1 from public.erlaubte_benutzer
       where email = lower(coalesce(auth.jwt() ->> 'email', ''))
     );
$$;
revoke all on function public.ist_erlaubt() from public, anon;
grant execute on function public.ist_erlaubt() to authenticated;

-- Kontrolle: muss "Zwei-Faktor verlangt" zeigen
select case when pg_get_functiondef('public.ist_erlaubt()'::regprocedure) like '%aal2%'
            then 'Zwei-Faktor verlangt' else 'NICHT aktiv' end as pruefung;
