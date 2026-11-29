-- =====================================================================
-- Erweiterung 02: Kilometer/Strecke, UNIVELOP-Abschluss, Bericht-Zuschlag
--                 sowie Standard-Honorarsätze
-- Im Supabase SQL Editor (oben rechts "Database", nicht "Logs") einfügen
-- und "Run". Vorhandene Daten bleiben erhalten.
-- =====================================================================

-- ---------- Neue Felder ----------
alter table public.kunden
  add column if not exists hon_bericht_prozent numeric(5,2);

alter table public.termine
  add column if not exists km               numeric(10,1),
  add column if not exists strecke          text not null default '',
  add column if not exists univelop_status  text not null default 'offen',
  add column if not exists univelop_datum   date;

alter table public.termine drop constraint if exists termine_univelop_status_check;
alter table public.termine add constraint termine_univelop_status_check
  check (univelop_status in ('offen','erledigt','entfaellt'));

alter table public.termine drop constraint if exists termine_km_check;
alter table public.termine add constraint termine_km_check
  check (km is null or km >= 0);

-- ---------- Honorarsätze ----------
-- Strober und Partner: Kilometersatz 0,65 €
update public.kunden set hon_km = 0.65
where auftraggeber = 'strober';

-- Strober Gb-Kunden: Tagessatz 700 € + 25 % Bericht-Zuschlag (= 875 € gesamt)
update public.kunden set hon_tagessatz = 700, hon_bericht_prozent = 25
where auftraggeber = 'strober' and strober_art = 'gb';

-- Strober Schulungskunden: Tagessatz 800 €
update public.kunden set hon_tagessatz = 800, hon_bericht_prozent = null
where auftraggeber = 'strober' and strober_art = 'schulung';

-- Eigene Kunden: Kilometersatz 0,70 €
update public.kunden set hon_km = 0.70
where auftraggeber = 'eigen';

-- ---------- UNIVELOP bei importierten Altterminen ----------
-- Termine, die beim Import als erledigt übernommen wurden, gelten auch in
-- UNIVELOP als abgeschlossen (sonst stünden sie alle als ToDo da).
update public.termine set univelop_status = 'erledigt'
where univelop_status = 'offen'
  and notizen like '%Import: Bericht, Bescheinigungen und Rechnung als erledigt übernommen.%';

-- Schnittstelle sofort über die neuen Spalten informieren
notify pgrst, 'reload schema';

-- Ergebnis zur Kontrolle
select case when auftraggeber = 'strober' then 'Strober / ' || strober_art else 'Eigene Kunden' end as gruppe,
       count(*) as kunden, min(hon_tagessatz) as tagessatz, min(hon_bericht_prozent) as bericht_prozent, min(hon_km) as km_satz
from public.kunden group by 1 order by 1;
