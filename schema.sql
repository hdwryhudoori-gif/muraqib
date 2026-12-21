-- ============================================================
-- فاحص | Fahes — iPhone diagnostic system
-- Supabase schema (run once in SQL editor)
-- ============================================================

create extension if not exists "pgcrypto";

-- ---------- Shops (each repair shop in the mall) ----------
create table if not exists public.shops (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  phone        text,
  location     text,
  created_at   timestamptz not null default now()
);

-- ---------- iPhone models catalogue ----------
create table if not exists public.iphone_models (
  product_type   text primary key,          -- e.g. iPhone15,2  (from lockdown ProductType)
  marketing_name text not null,             -- e.g. iPhone 14 Pro
  release_year   int,
  design_capacity_mah int                   -- battery design capacity
);

-- ---------- Market prices for used devices (buy / sell) ----------
-- price for a device in GOOD condition, battery >= 85%, no replaced parts
create table if not exists public.market_prices (
  id             uuid primary key default gen_random_uuid(),
  product_type   text not null references public.iphone_models(product_type) on delete cascade,
  storage_gb     int  not null,
  buy_price_sar  numeric(10,2) not null,   -- what a shop/buyer pays the seller
  sell_price_sar numeric(10,2) not null,   -- what a customer pays to buy it
  updated_at     timestamptz not null default now(),
  unique (product_type, storage_gb)
);

-- ---------- Repair parts prices ----------
create table if not exists public.parts_prices (
  id             uuid primary key default gen_random_uuid(),
  product_type   text not null references public.iphone_models(product_type) on delete cascade,
  part           text not null check (part in
                   ('battery','screen','back_glass','rear_camera','front_camera',
                    'charging_port','speaker','microphone','face_id','board_repair')),
  min_price_sar  numeric(10,2) not null,
  max_price_sar  numeric(10,2) not null,
  labor_sar      numeric(10,2) not null default 0,
  shop_id        uuid references public.shops(id) on delete cascade, -- null = market default
  updated_at     timestamptz not null default now()
);
create unique index if not exists parts_prices_uniq
  on public.parts_prices (product_type, part, coalesce(shop_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- ---------- Price deductions (rules for buy/sell valuation) ----------
create table if not exists public.deduction_rules (
  code        text primary key,
  label_ar    text not null,
  percent     numeric(5,2) not null default 0,   -- % deducted from market price
  fixed_sar   numeric(10,2) not null default 0
);

-- ---------- Scans (one row per inspection) ----------
create table if not exists public.scans (
  id               uuid primary key default gen_random_uuid(),
  shop_id          uuid references public.shops(id) on delete set null,
  mode             text not null check (mode in ('repair','buy','sell')),
  status           text not null default 'pending' check (status in ('pending','scanning','done','failed')),
  -- device identity
  udid             text,
  serial_number    text,
  imei             text,
  product_type     text,
  model_name       text,
  storage_gb       int,
  color            text,
  ios_version      text,
  -- security
  activation_state text,          -- Activated / Unactivated
  find_my_enabled  boolean,
  passcode_set     boolean,
  -- battery
  battery_health_pct   numeric(5,2),
  battery_cycle_count  int,
  battery_design_mah   int,
  battery_max_mah      int,
  battery_temperature_c numeric(5,2),
  battery_service_flag boolean,
  -- crash / panic logs
  panic_count_30d  int,
  panic_signatures text[],
  -- raw data from agent
  raw              jsonb,
  -- computed results
  issues           jsonb not null default '[]'::jsonb,   -- [{code, severity, label_ar, part}]
  estimate         jsonb,                                -- pricing result
  agent_version    text,
  created_at       timestamptz not null default now(),
  finished_at      timestamptz
);
create index if not exists scans_created_idx on public.scans (created_at desc);
create index if not exists scans_imei_idx    on public.scans (imei);

-- ============================================================
-- Analysis: turn raw readings into issues
-- ============================================================
create or replace function public.fahes_detect_issues(s public.scans)
returns jsonb language plpgsql stable as $$
declare
  out jsonb := '[]'::jsonb;
begin
  if s.activation_state is not null and s.activation_state <> 'Activated' then
    out := out || jsonb_build_object('code','not_activated','severity','high','part',null,
             'label_ar','الجهاز غير مفعّل — تأكد من فك قفل iCloud قبل أي شراء');
  end if;
  if coalesce(s.find_my_enabled,false) then
    out := out || jsonb_build_object('code','find_my_on','severity','high','part',null,
             'label_ar','خدمة "تحديد الموقع" مفعّلة — يجب على المالك تسجيل الخروج من iCloud');
  end if;
  if s.battery_health_pct is not null and s.battery_health_pct < 80 then
    out := out || jsonb_build_object('code','battery_weak','severity','high','part','battery',
             'label_ar', format('صحة البطارية %s%% — تحتاج تغيير', round(s.battery_health_pct)));
  elsif s.battery_health_pct is not null and s.battery_health_pct < 85 then
    out := out || jsonb_build_object('code','battery_aging','severity','medium','part','battery',
             'label_ar', format('صحة البطارية %s%% — بدأت تضعف', round(s.battery_health_pct)));
  end if;
  if s.battery_cycle_count is not null and s.battery_cycle_count > 800 then
    out := out || jsonb_build_object('code','battery_cycles','severity','medium','part','battery',
             'label_ar', format('عدد دورات الشحن مرتفع (%s)', s.battery_cycle_count));
  end if;
  if coalesce(s.battery_service_flag,false) then
    out := out || jsonb_build_object('code','battery_service','severity','high','part','battery',
             'label_ar','النظام يطلب صيانة البطارية');
  end if;
  if coalesce(s.panic_count_30d,0) >= 3 then
    out := out || jsonb_build_object('code','kernel_panics','severity','high','part','board_repair',
             'label_ar', format('%s إعادة تشغيل مفاجئة خلال 30 يوم — يحتمل عطل لوحة أو قطعة', s.panic_count_30d));
  elsif coalesce(s.panic_count_30d,0) between 1 and 2 then
    out := out || jsonb_build_object('code','kernel_panic_few','severity','low','part',null,
             'label_ar', format('%s إعادة تشغيل مفاجئة خلال 30 يوم — يحتاج متابعة', s.panic_count_30d));
  end if;
  -- parts flagged by the agent / technician checklist (raw->'parts_flags')
  if s.raw ? 'parts_flags' then
    select out || coalesce(jsonb_agg(f), '[]'::jsonb) into out
    from jsonb_array_elements(s.raw->'parts_flags') f;
  end if;
  return out;
end $$;

-- ============================================================
-- Pricing: repair / buy / sell
-- ============================================================
create or replace function public.fahes_estimate(p_scan_id uuid)
returns jsonb language plpgsql as $$
declare
  s      public.scans;
  iss    jsonb;
  mp     public.market_prices;
  result jsonb;
  repair_items jsonb := '[]'::jsonb;
  repair_min numeric := 0; repair_max numeric := 0;
  deduct_pct numeric := 0; deduct_fixed numeric := 0;
  deductions jsonb := '[]'::jsonb;
  r record;
  base numeric;
  blocked boolean := false;
begin
  select * into s from public.scans where id = p_scan_id;
  if not found then raise exception 'scan % not found', p_scan_id; end if;

  iss := public.fahes_detect_issues(s);

  -- repair cost for every part that has an issue (distinct parts)
  for r in
    select distinct i->>'part' as part
    from jsonb_array_elements(iss) i
    where i->>'part' is not null
  loop
    declare pp public.parts_prices;
    begin
      select * into pp from public.parts_prices
       where product_type = s.product_type and part = r.part
         and (shop_id = s.shop_id or shop_id is null)
       order by shop_id nulls last limit 1;
      if found then
        repair_items := repair_items || jsonb_build_object(
          'part', r.part,
          'min', pp.min_price_sar + pp.labor_sar,
          'max', pp.max_price_sar + pp.labor_sar);
        repair_min := repair_min + pp.min_price_sar + pp.labor_sar;
        repair_max := repair_max + pp.max_price_sar + pp.labor_sar;
      else
        repair_items := repair_items || jsonb_build_object('part', r.part, 'min', null, 'max', null,
                         'note','لا يوجد سعر مسجّل لهذه القطعة');
      end if;
    end;
  end loop;

  -- valuation deductions
  for r in select d.* from public.deduction_rules d
           join jsonb_array_elements(iss) i on i->>'code' = d.code
  loop
    deduct_pct   := deduct_pct + r.percent;
    deduct_fixed := deduct_fixed + r.fixed_sar;
    deductions   := deductions || jsonb_build_object('code', r.code, 'label_ar', r.label_ar,
                                                     'percent', r.percent, 'fixed', r.fixed_sar);
  end loop;

  blocked := exists (select 1 from jsonb_array_elements(iss) i
                     where i->>'code' in ('not_activated','find_my_on'));

  select * into mp from public.market_prices
   where product_type = s.product_type and storage_gb = s.storage_gb;

  if s.mode = 'repair' then
    result := jsonb_build_object(
      'mode','repair',
      'items', repair_items,
      'total_min', repair_min, 'total_max', repair_max);
  else
    if mp.id is null then
      result := jsonb_build_object('mode', s.mode, 'error','لا يوجد سعر سوق لهذا الموديل والسعة');
    else
      base := case when s.mode = 'buy' then mp.sell_price_sar else mp.buy_price_sar end;
      result := jsonb_build_object(
        'mode', s.mode,
        'market_price', base,
        'deductions', deductions,
        'deduct_percent', deduct_pct,
        'deduct_fixed', deduct_fixed,
        'repair_needed_min', repair_min,
        'repair_needed_max', repair_max,
        'fair_price', greatest(0, round(base * (1 - deduct_pct/100) - deduct_fixed)),
        'blocked', blocked,
        'blocked_reason', case when blocked then 'الجهاز مربوط بحساب iCloud — لا يُنصح بالشراء أو البيع حتى يُفك' end);
    end if;
  end if;

  update public.scans
     set issues = iss, estimate = result, status = 'done', finished_at = now()
   where id = p_scan_id;

  return result;
end $$;

-- Auto-run analysis when the agent marks a scan as uploaded
create or replace function public.fahes_on_scan_uploaded()
returns trigger language plpgsql as $$
begin
  if new.status = 'scanning' and new.raw is not null then
    perform public.fahes_estimate(new.id);
  end if;
  return null;
end $$;

drop trigger if exists trg_scan_uploaded on public.scans;
create trigger trg_scan_uploaded
  after insert or update of raw on public.scans
  for each row when (new.status = 'scanning')
  execute function public.fahes_on_scan_uploaded();

-- ============================================================
-- Row Level Security
-- (pilot setup: anon key can read prices and create/read scans.
--  tighten per-shop with auth before wide rollout)
-- ============================================================
alter table public.shops           enable row level security;
alter table public.iphone_models   enable row level security;
alter table public.market_prices   enable row level security;
alter table public.parts_prices    enable row level security;
alter table public.deduction_rules enable row level security;
alter table public.scans           enable row level security;

do $$ begin
  create policy "read shops"      on public.shops           for select using (true);
  create policy "read models"     on public.iphone_models   for select using (true);
  create policy "read market"     on public.market_prices   for select using (true);
  create policy "read parts"      on public.parts_prices    for select using (true);
  create policy "read deductions" on public.deduction_rules for select using (true);
  create policy "read scans"      on public.scans           for select using (true);
  create policy "insert scans"    on public.scans           for insert with check (true);
  create policy "update scans"    on public.scans           for update using (true) with check (true);
exception when duplicate_object then null; end $$;

-- Realtime so the iPad screen updates the moment a scan finishes
do $$ begin
  alter publication supabase_realtime add table public.scans;
exception when others then null; end $$;

-- ============================================================
-- Seed data (EXAMPLE prices in SAR — shop owners must update)
-- ============================================================
insert into public.deduction_rules (code, label_ar, percent, fixed_sar) values
 ('battery_weak',     'بطارية أقل من 80%',               8, 0),
 ('battery_aging',    'بطارية بين 80 و85%',              4, 0),
 ('battery_service',  'البطارية تحتاج صيانة',            8, 0),
 ('battery_cycles',   'دورات شحن مرتفعة',                3, 0),
 ('kernel_panics',    'إعادة تشغيل متكررة',              25, 0),
 ('kernel_panic_few', 'إعادة تشغيل عرضية',               3, 0),
 ('screen_replaced',  'شاشة غير أصلية',                  15, 0),
 ('battery_replaced', 'بطارية غير أصلية',                5, 0),
 ('camera_replaced',  'كاميرا غير أصلية',                8, 0),
 ('screen_damaged',   'كسر أو خدوش في الشاشة',           12, 0),
 ('back_damaged',     'كسر في الظهر',                    8, 0),
 ('face_id_fail',     'بصمة الوجه لا تعمل',              20, 0),
 ('speaker_fail',     'السماعة لا تعمل',                 5, 0),
 ('mic_fail',         'المايك لا يعمل',                  5, 0),
 ('charging_fail',    'منفذ الشحن به مشكلة',             5, 0),
 ('camera_fail',      'الكاميرا الخلفية لا تعمل',        10, 0),
 ('front_camera_fail','الكاميرا الأمامية لا تعمل',       5, 0)
on conflict (code) do nothing;

insert into public.iphone_models (product_type, marketing_name, release_year, design_capacity_mah) values
 ('iPhone12,1','iPhone 11',2019,3110),
 ('iPhone12,3','iPhone 11 Pro',2019,3046),
 ('iPhone12,5','iPhone 11 Pro Max',2019,3969),
 ('iPhone13,2','iPhone 12',2020,2815),
 ('iPhone13,3','iPhone 12 Pro',2020,2815),
 ('iPhone13,4','iPhone 12 Pro Max',2020,3687),
 ('iPhone14,5','iPhone 13',2021,3227),
 ('iPhone14,2','iPhone 13 Pro',2021,3095),
 ('iPhone14,3','iPhone 13 Pro Max',2021,4352),
 ('iPhone14,7','iPhone 14',2022,3279),
 ('iPhone14,8','iPhone 14 Plus',2022,4325),
 ('iPhone15,2','iPhone 14 Pro',2022,3200),
 ('iPhone15,3','iPhone 14 Pro Max',2022,4323),
 ('iPhone15,4','iPhone 15',2023,3349),
 ('iPhone15,5','iPhone 15 Plus',2023,4383),
 ('iPhone16,1','iPhone 15 Pro',2023,3274),
 ('iPhone16,2','iPhone 15 Pro Max',2023,4422),
 ('iPhone17,3','iPhone 16',2024,3561),
 ('iPhone17,4','iPhone 16 Plus',2024,4674),
 ('iPhone17,1','iPhone 16 Pro',2024,3582),
 ('iPhone17,2','iPhone 16 Pro Max',2024,4685)
on conflict (product_type) do nothing;

-- example parts prices (market defaults, shop_id null)
insert into public.parts_prices (product_type, part, min_price_sar, max_price_sar, labor_sar)
select m.product_type, p.part,
       round(p.base * (1 + (m.release_year - 2019) * 0.18)),
       round(p.base * (1 + (m.release_year - 2019) * 0.18) * 1.5),
       p.labor
from public.iphone_models m
cross join (values
  ('battery',       120, 30),
  ('screen',        350, 50),
  ('back_glass',    200, 80),
  ('rear_camera',   250, 50),
  ('front_camera',  150, 50),
  ('charging_port', 100, 50),
  ('speaker',        80, 30),
  ('microphone',     80, 30),
  ('face_id',       400, 100),
  ('board_repair',  300, 150)
) as p(part, base, labor)
on conflict do nothing;
