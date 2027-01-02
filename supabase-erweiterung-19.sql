-- =====================================================================
-- Erweiterung 19: Hotelliste, Hotelpräferenz, Ablage für Hotelreservierungen
--   - Tabelle „hotelliste“: Hotels mit Buchungsweg (Direktbuchung oder Portal)
--   - Kunden:        hotel_id, hotel_buchungsweg  (Hotelpräferenz des Kunden)
--   - Termine:       hotel_id, hotel_buchungsweg  (Vorgabe aus dem Kunden, änderbar)
--   - Hotelbuchungen: hotel_id, buchungsweg
--   - Speicher „hotel-dokumente“: Reservierungen als PDF, E-Mail, Word, iCal
-- Im Supabase SQL Editor einfügen und "Run". Vorhandene Daten bleiben erhalten.
-- =====================================================================

-- ---------- 1. Hotelliste ----------
create table if not exists public.hotelliste (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  ort          text not null default '',
  adresse      text not null default '',
  telefon      text not null default '',
  email        text not null default '',
  buchungsweg  text not null default '',
  link         text not null default '',
  notizen      text not null default '',
  erstellt_am  timestamptz not null default now(),
  geaendert_am timestamptz not null default now()
);

drop trigger if exists hotelliste_geaendert on public.hotelliste;
create trigger hotelliste_geaendert before update on public.hotelliste
  for each row execute function public.set_geaendert_am();

alter table public.hotelliste enable row level security;
drop policy if exists "Freigegebene Benutzer" on public.hotelliste;
create policy "Freigegebene Benutzer" on public.hotelliste
  for all to authenticated using (public.ist_erlaubt()) with check (public.ist_erlaubt());
revoke all on public.hotelliste from anon;
grant select, insert, update, delete on public.hotelliste to authenticated;
grant select on public.hotelliste to service_role;   -- für die automatische Sicherung

-- ---------- 2. Hotelpräferenz beim Kunden, Auswahl im Termin und in der Buchung ----------
alter table public.kunden  add column if not exists hotel_id uuid references public.hotelliste(id) on delete set null;
alter table public.kunden  add column if not exists hotel_buchungsweg text not null default '';
alter table public.termine add column if not exists hotel_id uuid references public.hotelliste(id) on delete set null;
alter table public.termine add column if not exists hotel_buchungsweg text not null default '';
alter table public.hotelbuchungen add column if not exists hotel_id uuid references public.hotelliste(id) on delete set null;
alter table public.hotelbuchungen add column if not exists buchungsweg text not null default '';

-- ---------- 3. Ablage für Hotelreservierungen (nicht öffentlich, höchstens 20 MB je Datei) ----------
insert into storage.buckets (id, name, public, file_size_limit)
values ('hotel-dokumente', 'hotel-dokumente', false, 20971520)
on conflict (id) do update set public = false, file_size_limit = 20971520;

drop policy if exists "Hotel-Dokumente lesen"    on storage.objects;
drop policy if exists "Hotel-Dokumente ablegen"  on storage.objects;
drop policy if exists "Hotel-Dokumente ändern"   on storage.objects;
drop policy if exists "Hotel-Dokumente löschen"  on storage.objects;
create policy "Hotel-Dokumente lesen" on storage.objects
  for select to authenticated using (bucket_id = 'hotel-dokumente' and public.ist_erlaubt());
create policy "Hotel-Dokumente ablegen" on storage.objects
  for insert to authenticated with check (bucket_id = 'hotel-dokumente' and public.ist_erlaubt());
create policy "Hotel-Dokumente ändern" on storage.objects
  for update to authenticated using (bucket_id = 'hotel-dokumente' and public.ist_erlaubt());
create policy "Hotel-Dokumente löschen" on storage.objects
  for delete to authenticated using (bucket_id = 'hotel-dokumente' and public.ist_erlaubt());

-- ---------- 4. Echtzeit-Synchronisation ----------
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'hotelliste') then
    alter publication supabase_realtime add table public.hotelliste;
  end if;
end $$;

notify pgrst, 'reload schema';

-- Kontrolle: muss vier Zeilen mit „ok“ zeigen
select 'Hotelliste' as teil, case when to_regclass('public.hotelliste') is not null then 'ok' else 'FEHLT' end as stand
union all
select 'Spalten Kunden/Termine/Buchungen', case when (select count(*) from information_schema.columns where table_schema = 'public'
  and ((table_name in ('kunden','termine') and column_name in ('hotel_id','hotel_buchungsweg'))
    or (table_name = 'hotelbuchungen' and column_name in ('hotel_id','buchungsweg')))) = 6 then 'ok' else 'FEHLT' end
union all
select 'Ablage hotel-dokumente', case when exists (select 1 from storage.buckets where id = 'hotel-dokumente') then 'ok' else 'FEHLT' end
union all
select 'Zugriffsregeln Ablage', case when (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'Hotel-Dokumente%') = 4 then 'ok' else 'FEHLT' end;
