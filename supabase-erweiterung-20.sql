-- =====================================================================
-- Kundendatenbank – Erweiterung 20: Kosten der Hotelbuchungen
--   • Frühstück (Betrag gesamt) und „Frühstück im Preis enthalten“
--   • Parken (Betrag gesamt)
--   • Herkunft der Angaben (aus welcher Reservierungsdatei übernommen)
-- „preis“ bleibt der Zimmerpreis für den ganzen Aufenthalt.
-- Im Supabase SQL Editor einfügen und „Run“ tippen. Mehrfaches Ausführen schadet nicht.
-- =====================================================================

alter table public.hotelbuchungen add column if not exists fruehstueck      numeric(12,2);
alter table public.hotelbuchungen add column if not exists fruehstueck_inkl boolean not null default false;
alter table public.hotelbuchungen add column if not exists parken           numeric(12,2);
alter table public.hotelbuchungen add column if not exists quelle           text not null default '';

notify pgrst, 'reload schema';

-- Kontrolle: muss viermal „ok“ zeigen
select c as spalte, case when exists (select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'hotelbuchungen' and column_name = c) then 'ok' else 'FEHLT' end as stand
from unnest(array['fruehstueck','fruehstueck_inkl','parken','quelle']) as c;
