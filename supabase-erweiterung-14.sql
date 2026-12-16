-- =====================================================================
-- Erweiterung 14:
--   1. E-Mails archivieren (im Postfach in den Archiv-Ordner verschieben)
--   2. Kundenarten für eigene Kunden (Schulung, Beratung, IHK) – Auswertung
--   3. Automatische Sicherung: privater Speicher „sicherungen“,
--      alle 10 Minuten Änderungen, täglich (ca. 2:47 Uhr) komplett
-- Im Supabase SQL Editor (oben rechts "Database", nicht "Logs") einfügen
-- und "Run". Vorhandene Daten bleiben erhalten.
-- Danach: Funktion „smart-endpoint“ (E-Mail-Abruf) aktualisieren und die
-- neue Funktion „sicherung“ anlegen (siehe Anleitung).
-- =====================================================================

-- ---------- 1. E-Mails archivieren ----------
alter table public.emails add column if not exists postfach_aktion text not null default '';
alter table public.emails drop constraint if exists emails_postfach_aktion_check;
alter table public.emails add constraint emails_postfach_aktion_check check (postfach_aktion in ('','archivieren'));
alter table public.emails add column if not exists archiviert_am timestamptz;
alter table public.emails add column if not exists loesch_fehler text not null default '';

-- ---------- 2. Kundenarten eigener Kunden (Gb-Kunde bleibt in „gb_kunde“) ----------
alter table public.kunden add column if not exists kundenarten text[] not null default '{}';
alter table public.kunden drop constraint if exists kunden_kundenarten_check;
alter table public.kunden add constraint kunden_kundenarten_check
  check (kundenarten <@ array['schulung','beratung','ihk']::text[]);

-- ---------- 3. Automatische Sicherung ----------
insert into storage.buckets (id, name, public)
values ('sicherungen', 'sicherungen', false)
on conflict (id) do update set public = false;

-- Freigegebene Benutzer dürfen die Sicherungen ansehen und herunterladen (nicht ändern)
drop policy if exists "Sicherungen lesen" on storage.objects;
create policy "Sicherungen lesen" on storage.objects
  for select to authenticated using (bucket_id = 'sicherungen' and public.ist_erlaubt());

-- Die Funktion „sicherung“ liest alle Tabellen
grant usage on schema public to service_role;
grant select on public.kunden, public.termine, public.hotelbuchungen, public.einstellungen,
  public.emails, public.erlaubte_benutzer to service_role;
grant insert, update on public.einstellungen to service_role;
do $$
begin
  if to_regclass('public.jahresberichte') is not null then
    execute 'grant select on public.jahresberichte to service_role';
  end if;
end $$;

-- Auslösen (mit dem Geheimnis aus dem Tresor, wie beim E-Mail-Abruf)
create or replace function public.sicherung_ausloesen(art text default 'aenderungen')
returns bigint language plpgsql security definer set search_path = public as $$
declare
  geheimnis text;
begin
  select decrypted_secret into geheimnis from vault.decrypted_secrets where name = 'mail_abruf_geheimnis' limit 1;
  if geheimnis is null then raise notice 'Kein Geheimnis im Tresor (mail_abruf_geheimnis).'; return null; end if;
  return net.http_post(
    url     := 'https://skuzrkzexginnldugmpo.supabase.co/functions/v1/sicherung',
    body    := jsonb_build_object('art', case when art = 'voll' then 'voll' else 'aenderungen' end),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-abruf-geheimnis', geheimnis, 'x-region', 'eu-central-1'),
    timeout_milliseconds := 150000);
end $$;
revoke all on function public.sicherung_ausloesen(text) from public, anon, authenticated;

-- „Jetzt sichern“ in der App
create or replace function public.sicherung_starten()
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not public.ist_erlaubt() then raise exception 'nicht berechtigt'; end if;
  perform public.sicherung_ausloesen('voll');
  return true;
end $$;
revoke all on function public.sicherung_starten() from public, anon;
grant execute on function public.sicherung_starten() to authenticated;

-- Zeitplan: alle 10 Minuten Änderungen (versetzt zum E-Mail-Abruf), täglich 01:47 UTC komplett
select cron.unschedule(jobid) from cron.job where jobname in ('sicherung-aenderungen', 'sicherung-voll');
select cron.schedule('sicherung-aenderungen', '5-59/10 * * * *', $$select public.sicherung_ausloesen('aenderungen')$$);
select cron.schedule('sicherung-voll', '47 1 * * *', $$select public.sicherung_ausloesen('voll')$$);

notify pgrst, 'reload schema';

-- Kontrolle: muss zwei Zeitpläne und die neuen Spalten zeigen
select jobname, schedule, active from cron.job where jobname like 'sicherung-%'
union all
select table_name || '.' || column_name, '', true from information_schema.columns
where table_schema = 'public' and ((table_name = 'emails' and column_name = 'postfach_aktion') or (table_name = 'kunden' and column_name = 'kundenarten'));
