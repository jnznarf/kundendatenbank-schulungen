-- =====================================================================
-- Erweiterung 06: Hotelbuchungen, Einstellungen, verstärkter Zugriffsschutz
-- Im Supabase SQL Editor (oben rechts "Database", nicht "Logs") einfügen
-- und "Run". Vorhandene Daten bleiben erhalten.
-- Am Ende zeigt Supabase die Liste der freigegebenen Benutzer – Ihre
-- E-Mail-Adresse muss darin stehen.
-- =====================================================================

-- ---------- Hotelbuchungen ----------
create table if not exists public.hotelbuchungen (
  id            uuid primary key default gen_random_uuid(),
  termin_id     uuid not null references public.termine(id) on delete cascade,
  hotel         text not null default '',
  adresse       text not null default '',
  telefon       text not null default '',
  anreise       date,
  abreise       date,
  buchungsnr    text not null default '',
  preis         numeric(12,2),
  status        text not null default 'offen'
                check (status in ('offen','angefragt','gebucht','storniert')),
  notizen       text not null default '',
  erstellt_am   timestamptz not null default now(),
  geaendert_am  timestamptz not null default now()
);
create index if not exists hotelbuchungen_termin_idx on public.hotelbuchungen(termin_id);

drop trigger if exists hotelbuchungen_geaendert on public.hotelbuchungen;
create trigger hotelbuchungen_geaendert before update on public.hotelbuchungen
  for each row execute function public.set_geaendert_am();

-- Termin: Hotelübernachtung erforderlich
alter table public.termine
  add column if not exists hotel_noetig boolean not null default false;

-- ---------- Einstellungen (z. B. Link zur Numbers-Tabelle) ----------
create table if not exists public.einstellungen (
  schluessel    text primary key,
  wert          text not null default '',
  geaendert_am  timestamptz not null default now()
);

-- ---------- Zugriffsschutz: nur freigegebene Benutzer ----------
-- Zusätzlich zur Anmeldung muss die E-Mail-Adresse in dieser Liste stehen.
-- Neue Mitarbeiter: in Supabase anlegen UND hier eintragen:
--   insert into public.erlaubte_benutzer(email) values ('name@firma.de');
create table if not exists public.erlaubte_benutzer (
  email        text primary key check (email = lower(email)),
  erstellt_am  timestamptz not null default now()
);
-- Alle bisher angelegten Benutzer freigeben
insert into public.erlaubte_benutzer(email)
  select lower(email) from auth.users where email is not null
  on conflict do nothing;

create or replace function public.ist_erlaubt()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.erlaubte_benutzer
    where email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;
revoke all on function public.ist_erlaubt() from public, anon;
grant execute on function public.ist_erlaubt() to authenticated;

alter table public.erlaubte_benutzer enable row level security;
drop policy if exists "Eigener Eintrag sichtbar" on public.erlaubte_benutzer;
create policy "Eigener Eintrag sichtbar" on public.erlaubte_benutzer
  for select to authenticated using (email = lower(coalesce(auth.jwt() ->> 'email', '')));
revoke all on public.erlaubte_benutzer from anon, authenticated;
grant select on public.erlaubte_benutzer to authenticated;

-- Regeln für alle Datentabellen: angemeldet UND freigegeben
alter table public.kunden          enable row level security;
alter table public.termine         enable row level security;
alter table public.hotelbuchungen  enable row level security;
alter table public.einstellungen   enable row level security;

drop policy if exists "Angemeldete Benutzer – Kunden"  on public.kunden;
drop policy if exists "Angemeldete Benutzer – Termine" on public.termine;
drop policy if exists "Freigegebene Benutzer" on public.kunden;
drop policy if exists "Freigegebene Benutzer" on public.termine;
drop policy if exists "Freigegebene Benutzer" on public.hotelbuchungen;
drop policy if exists "Freigegebene Benutzer" on public.einstellungen;

create policy "Freigegebene Benutzer" on public.kunden
  for all to authenticated using (public.ist_erlaubt()) with check (public.ist_erlaubt());
create policy "Freigegebene Benutzer" on public.termine
  for all to authenticated using (public.ist_erlaubt()) with check (public.ist_erlaubt());
create policy "Freigegebene Benutzer" on public.hotelbuchungen
  for all to authenticated using (public.ist_erlaubt()) with check (public.ist_erlaubt());
create policy "Freigegebene Benutzer" on public.einstellungen
  for all to authenticated using (public.ist_erlaubt()) with check (public.ist_erlaubt());

revoke all on public.kunden, public.termine, public.hotelbuchungen, public.einstellungen from anon;
grant select, insert, update, delete on public.kunden, public.termine, public.hotelbuchungen, public.einstellungen to authenticated;

-- ---------- Echtzeit-Synchronisation für die neuen Tabellen ----------
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'hotelbuchungen') then
    alter publication supabase_realtime add table public.hotelbuchungen;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'einstellungen') then
    alter publication supabase_realtime add table public.einstellungen;
  end if;
end $$;

notify pgrst, 'reload schema';

-- Kontrolle: Diese E-Mail-Adressen haben Zugriff
select email as freigegebene_benutzer from public.erlaubte_benutzer order by email;
