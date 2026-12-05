-- =====================================================================
-- Erweiterung 07: Automatische Hotel-Erinnerung per E-Mail (über Resend)
-- Voraussetzung: Der Resend-Schlüssel wurde vorher im Tresor (Vault)
-- gespeichert – siehe Anleitung. Der Schlüssel steht NICHT in dieser Datei.
-- Im Supabase SQL Editor (oben rechts "Database") einfügen und "Run".
-- =====================================================================

-- Benötigte Erweiterungen: Web-Anfragen (pg_net) und Zeitplan (pg_cron)
create extension if not exists pg_net;
create extension if not exists pg_cron;

-- Termin: wann wurde zuletzt an die Hotelbuchung erinnert?
alter table public.termine
  add column if not exists hotel_erinnert_am timestamptz;

-- Wird ein Termin verschoben, gibt es zum neuen Datum eine neue Erinnerung
create or replace function public.hotel_erinnerung_zuruecksetzen()
returns trigger language plpgsql as $$
begin
  if new.datum is distinct from old.datum then new.hotel_erinnert_am := null; end if;
  return new;
end $$;
drop trigger if exists termine_hotel_erinnerung on public.termine;
create trigger termine_hotel_erinnerung before update on public.termine
  for each row execute function public.hotel_erinnerung_zuruecksetzen();

-- Versand: alle fälligen Erinnerungen (6 Wochen vor dem Termin, Hotel nötig,
-- noch nicht gebucht, noch nicht erinnert). nur_test = true schickt eine Testmail.
create or replace function public.hotel_erinnerungen_senden(nur_test boolean default false)
returns integer language plpgsql security definer set search_path = public as $$
declare
  api_key    text;
  empfaenger text;
  absender   text;
  r          record;
  anzahl     integer := 0;
  app_link   text := 'https://jnznarf.github.io/kundendatenbank-schulungen/#hotels';
begin
  select decrypted_secret into api_key from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
  select wert into empfaenger from public.einstellungen where schluessel = 'erinnerung_mail';
  select coalesce(nullif(wert, ''), 'Kundendatenbank <onboarding@resend.dev>') into absender
    from public.einstellungen where schluessel = 'mail_absender';
  absender := coalesce(absender, 'Kundendatenbank <onboarding@resend.dev>');

  if api_key is null then raise notice 'Kein Resend-Schlüssel im Tresor (resend_api_key).'; return 0; end if;
  if coalesce(empfaenger, '') = '' then raise notice 'Keine Erinnerungs-Adresse in den App-Einstellungen.'; return 0; end if;

  if nur_test then
    perform net.http_post(
      url     := 'https://api.resend.com/emails',
      body    := jsonb_build_object('from', absender, 'to', jsonb_build_array(empfaenger),
                   'subject', 'Test: Hotel-Erinnerung der Kundendatenbank',
                   'text', 'Diese Testmail bestätigt, dass die automatischen Hotel-Erinnerungen eingerichtet sind.' || chr(10) || chr(10) || app_link),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || api_key));
    return 1;
  end if;

  for r in
    select t.id, t.datum, t.uhrzeit, t.schulungsart, t.ort, k.name as kunde, k.ort as kunde_ort
    from public.termine t join public.kunden k on k.id = t.kunde_id
    where t.hotel_noetig
      and t.status <> 'abgesagt'
      and t.datum >= current_date
      and t.datum - current_date <= 42
      and t.hotel_erinnert_am is null
      and not exists (select 1 from public.hotelbuchungen h where h.termin_id = t.id and h.status = 'gebucht')
    order by t.datum
  loop
    perform net.http_post(
      url     := 'https://api.resend.com/emails',
      body    := jsonb_build_object('from', absender, 'to', jsonb_build_array(empfaenger),
                   'subject', 'Hotelbuchung zum Termin des Kunden durchführen: ' || r.kunde || ' – ' || to_char(r.datum, 'DD.MM.YYYY'),
                   'text', concat_ws(chr(10),
                      'Hotelbuchung zum Termin des Kunden durchführen.', '',
                      'Kunde: ' || r.kunde,
                      'Termin: ' || to_char(r.datum, 'DD.MM.YYYY') || coalesce(nullif(' ' || r.uhrzeit || ' Uhr', '  Uhr'), ''),
                      'Schulungsart: ' || coalesce(nullif(r.schulungsart, ''), '–'),
                      'Ort: ' || coalesce(nullif(r.ort, ''), nullif(r.kunde_ort, ''), '–'),
                      'Noch ' || (r.datum - current_date) || ' Tage bis zum Termin.', '',
                      app_link)),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || api_key));
    update public.termine set hotel_erinnert_am = now() where id = r.id;
    anzahl := anzahl + 1;
  end loop;
  return anzahl;
end $$;

-- Nur die Datenbank selbst (Zeitplan, SQL Editor) darf versenden
revoke all on function public.hotel_erinnerungen_senden(boolean) from public, anon, authenticated;

-- Zeitplan: täglich um 6:00 UTC (= 7:00 Uhr Winterzeit, 8:00 Uhr Sommerzeit)
select cron.unschedule(jobid) from cron.job where jobname = 'hotel-erinnerungen';
select cron.schedule('hotel-erinnerungen', '0 6 * * *', $$select public.hotel_erinnerungen_senden()$$);

notify pgrst, 'reload schema';

-- Kontrolle
select jobname, schedule, active from cron.job where jobname = 'hotel-erinnerungen';
