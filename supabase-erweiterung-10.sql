-- =====================================================================
-- Erweiterung 10: Offene E-Mails aus dem Postfach (automatischer Abruf)
-- Im Supabase SQL Editor (oben rechts "Database", nicht "Logs") einfügen
-- und "Run". Vorhandene Daten bleiben erhalten. Mehrfaches Ausführen schadet nicht.
-- Danach die Edge Function "mail-abruf" einrichten (siehe Anleitung, Schritt 8).
-- =====================================================================

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- ---------- E-Mails ----------
create table if not exists public.emails (
  id              uuid primary key default gen_random_uuid(),
  message_id      text not null unique,
  ordner          text not null default 'INBOX',
  postfach        text not null default '',   -- ab Erweiterung 11
  uid             bigint,
  datum           timestamptz not null default now(),
  von_email       text not null default '',
  von_name        text not null default '',
  an              text not null default '',
  betreff         text not null default '',
  auszug          text not null default '',
  kunde_id        uuid references public.kunden(id) on delete set null,
  zuordnung       text not null default ''
                  check (zuordnung in ('','adresse','domain','manuell')),
  kategorie       text not null default 'allgemein'
                  check (kategorie in ('allgemein','terminanfrage')),
  stichworte      text not null default '',
  terminwuensche  jsonb not null default '[]'::jsonb
                  check (jsonb_typeof(terminwuensche) = 'array'),
  status          text not null default 'offen'
                  check (status in ('offen','erledigt','ignoriert')),
  erledigt_am     timestamptz,
  termin_id       uuid references public.termine(id) on delete set null,
  notiz           text not null default '',
  erstellt_am     timestamptz not null default now(),
  geaendert_am    timestamptz not null default now()
);
create index if not exists emails_kunde_idx  on public.emails(kunde_id);
create index if not exists emails_status_idx on public.emails(status);
create index if not exists emails_datum_idx  on public.emails(datum);

drop trigger if exists emails_geaendert on public.emails;
create trigger emails_geaendert before update on public.emails
  for each row execute function public.set_geaendert_am();

-- Zugriffsschutz wie bei allen Tabellen: angemeldet UND freigegeben
alter table public.emails enable row level security;
drop policy if exists "Freigegebene Benutzer" on public.emails;
create policy "Freigegebene Benutzer" on public.emails
  for all to authenticated using (public.ist_erlaubt()) with check (public.ist_erlaubt());
revoke all on public.emails from anon;
grant select, insert, update, delete on public.emails to authenticated;
-- Die Abruf-Funktion arbeitet mit der Rolle service_role: sie liest Kunden und Einstellungen
-- und legt E-Mails an (in neueren Supabase-Projekten nicht automatisch erlaubt)
grant usage on schema public to service_role;
grant select on public.kunden to service_role;
grant select, insert, update on public.einstellungen, public.emails to service_role;

-- Echtzeit-Synchronisation
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'emails') then
    alter publication supabase_realtime add table public.emails;
  end if;
end $$;

-- ---------- Standard-Kriterien (in der App änderbar) ----------
insert into public.einstellungen(schluessel, wert) values
  ('mail_aktiv', '1'),
  ('mail_modus', 'alle'),
  ('mail_unbekannte', '1'),
  ('mail_stichworte', 'Schulung, Termin, Terminanfrage, Unterweisung, ADR, Gefahrgut, Fortbildung, Kurs, Seminar, Begehung, Audit, Angebot, Anfrage, Gefahrgutbeauftragter, Ladungssicherung, IATA, IMDG'),
  ('mail_ausschluss', 'noreply, no-reply, donotreply, do-not-reply, newsletter, mailer-daemon, postmaster, Abwesenheitsnotiz, Automatische Antwort, Out of Office, Unzustellbar, Undeliverable, Delivery Status Notification'),
  ('mail_ordner', 'INBOX'),
  ('mail_start_tage', '30')
on conflict (schluessel) do nothing;

-- ---------- Geheimnis für den Abruf (wird automatisch erzeugt) ----------
-- Nur wer dieses Geheimnis kennt, kann den Abruf auslösen. Es liegt
-- verschlüsselt im Tresor (Vault) und muss nirgends abgetippt werden.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'mail_abruf_geheimnis') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
                                'mail_abruf_geheimnis', 'Schutz für die Edge Function mail-abruf');
  end if;
end $$;

-- Prüfung durch die Edge Function (nur mit dem geheimen Server-Schlüssel aufrufbar)
create or replace function public.mail_abruf_pruefen(geheimnis text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(length(geheimnis) >= 32, false) and exists (
    select 1 from vault.decrypted_secrets where name = 'mail_abruf_geheimnis' and decrypted_secret = geheimnis);
$$;
revoke all on function public.mail_abruf_pruefen(text) from public, anon, authenticated;
grant execute on function public.mail_abruf_pruefen(text) to service_role;

-- Abruf auslösen (Zeitplan)
create or replace function public.mail_abruf_ausloesen()
returns bigint language plpgsql security definer set search_path = public as $$
declare
  geheimnis text;
begin
  select decrypted_secret into geheimnis from vault.decrypted_secrets where name = 'mail_abruf_geheimnis' limit 1;
  if geheimnis is null then raise notice 'Kein Geheimnis im Tresor (mail_abruf_geheimnis).'; return null; end if;
  return net.http_post(
    url     := 'https://skuzrkzexginnldugmpo.supabase.co/functions/v1/mail-abruf',
    body    := '{}'::jsonb,
    -- x-region: Funktion in Frankfurt ausführen (Daten bleiben in der EU)
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-abruf-geheimnis', geheimnis, 'x-region', 'eu-central-1'),
    timeout_milliseconds := 150000);
end $$;
revoke all on function public.mail_abruf_ausloesen() from public, anon, authenticated;

-- „Jetzt abrufen“ in der App (nur freigegebene Benutzer)
create or replace function public.mail_abruf_starten()
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not public.ist_erlaubt() then raise exception 'nicht berechtigt'; end if;
  perform public.mail_abruf_ausloesen();
  return true;
end $$;
revoke all on function public.mail_abruf_starten() from public, anon;
grant execute on function public.mail_abruf_starten() to authenticated;

-- Zeitplan: alle 10 Minuten
select cron.unschedule(jobid) from cron.job where jobname = 'mail-abruf';
select cron.schedule('mail-abruf', '*/10 * * * *', $$select public.mail_abruf_ausloesen()$$);

notify pgrst, 'reload schema';

-- Kontrolle: muss eine Zeile "mail-abruf | */10 * * * * | true" zeigen
select jobname, schedule, active from cron.job where jobname = 'mail-abruf';
