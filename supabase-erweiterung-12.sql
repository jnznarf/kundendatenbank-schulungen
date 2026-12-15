-- =====================================================================
-- Erweiterung 12: Jahresberichte der Gb-Kunden
--   - eigene Kunden als Gb-Kunde kennzeichnen
--   - je Kunde und Jahr: Zuarbeit Daten, Bericht erstellt/verschickt,
--     Honorar (in der Pauschale enthalten oder Bürotag), UNIVELOP
-- Im Supabase SQL Editor (oben rechts "Database", nicht "Logs") einfügen
-- und "Run". Vorhandene Daten bleiben erhalten.
-- =====================================================================

alter table public.kunden
  add column if not exists gb_kunde boolean not null default false;

create table if not exists public.jahresberichte (
  id              uuid primary key default gen_random_uuid(),
  kunde_id        uuid not null references public.kunden(id) on delete cascade,
  jahr            integer not null check (jahr between 2000 and 2100),
  zuarbeit_datum  date,
  erstellt_datum  date,
  versandt_datum  date,
  abrechnung      text not null default '' check (abrechnung in ('','pauschale','buerotag')),
  honorar         numeric(12,2),
  univelop_datum  date,
  notizen         text not null default '',
  erstellt_am     timestamptz not null default now(),
  geaendert_am    timestamptz not null default now(),
  unique (kunde_id, jahr)
);
create index if not exists jahresberichte_jahr_idx on public.jahresberichte(jahr);

drop trigger if exists jahresberichte_geaendert on public.jahresberichte;
create trigger jahresberichte_geaendert before update on public.jahresberichte
  for each row execute function public.set_geaendert_am();

-- Zugriff wie bei allen Datentabellen: angemeldet UND freigegeben
alter table public.jahresberichte enable row level security;
drop policy if exists "Freigegebene Benutzer" on public.jahresberichte;
create policy "Freigegebene Benutzer" on public.jahresberichte
  for all to authenticated using (public.ist_erlaubt()) with check (public.ist_erlaubt());
revoke all on public.jahresberichte from anon;
grant select, insert, update, delete on public.jahresberichte to authenticated;

-- Echtzeit-Abgleich zwischen den Geräten
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'jahresberichte') then
    alter publication supabase_realtime add table public.jahresberichte;
  end if;
end $$;

notify pgrst, 'reload schema';

-- Kontrolle: muss "jahresberichte" und "gb_kunde" zeigen
select table_name, column_name from information_schema.columns
where table_schema = 'public' and ((table_name = 'jahresberichte' and column_name = 'abrechnung') or column_name = 'gb_kunde');
