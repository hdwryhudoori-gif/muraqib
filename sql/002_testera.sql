-- =====================================================================
-- TESTERA | تيستيرا — iPhone inspection, purchase, repair & pricing
-- Migration 002 — runs on top of 001 (schema.sql). Deletes nothing.
-- No AI anywhere. Every result carries its source.
-- =====================================================================
create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------- shops (extend existing)
alter table public.shops add column if not exists address    text;
alter table public.shops add column if not exists cr_number  text;
alter table public.shops add column if not exists vat_number text;
alter table public.shops add column if not exists join_code  text default upper(substr(encode(gen_random_bytes(6),'hex'),1,8));
alter table public.shops add column if not exists agent_key  text default encode(gen_random_bytes(16),'hex');
alter table public.shops add column if not exists order_seq  int  not null default 0;
alter table public.shops add column if not exists settings   jsonb not null default '{}'::jsonb;

create or replace function public.tx_default_settings() returns jsonb language sql immutable as $$
select '{
  "battery": {"excellent":95,"very_good":90,"good":85,"weak":80},
  "vat_rate": 15,
  "market_days": 30,
  "pricing": {"expenses":50,"margin":300,"risk":100,"conservative_extra_margin":100},
  "external": {"b_minor_count":3},
  "weights": {"device":1,"battery":2,"screen":3,"camera":2,"audio":1,"sensors":2,"connectivity":1,"buttons":1,"parts":2},
  "final": {"external_weight":0.4,"technical_weight":0.6},
  "require_photos": true
}'::jsonb $$;

-- ---------------------------------------------------------------- people
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  shop_id    uuid not null references public.shops(id) on delete cascade,
  full_name  text not null,
  role       text not null default 'employee' check (role in ('manager','employee','technician')),
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create or replace function public.tx_shop() returns uuid language sql stable security definer set search_path=public as $$
  select shop_id from public.profiles where id = auth.uid() and active $$;
create or replace function public.tx_role() returns text language sql stable security definer set search_path=public as $$
  select role from public.profiles where id = auth.uid() and active $$;

create table if not exists public.customers (
  id          uuid primary key default gen_random_uuid(),
  shop_id     uuid not null references public.shops(id) on delete cascade default public.tx_shop(),
  name        text not null,
  phone       text not null,
  national_id text,
  created_at  timestamptz not null default now()
);
create index if not exists customers_phone_idx on public.customers(shop_id, phone);

create table if not exists public.devices (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null references public.shops(id) on delete cascade default public.tx_shop(),
  imei         text,
  serial       text,
  product_type text,
  model_name   text,
  model_number text,
  storage_gb   int,
  color        text,
  ios_version  text,
  in_stock     boolean not null default false,
  created_at   timestamptz not null default now()
);
create unique index if not exists devices_imei_uniq   on public.devices(shop_id, imei)   where imei   is not null and imei   <> '';
create unique index if not exists devices_serial_uniq on public.devices(shop_id, serial) where serial is not null and serial <> '';

-- ---------------------------------------------------------------- orders
create table if not exists public.orders (
  id                uuid primary key default gen_random_uuid(),
  shop_id           uuid not null references public.shops(id) on delete cascade default public.tx_shop(),
  order_no          text,
  flow              text not null check (flow in ('purchase','presale','repair','certificate','quick','recheck')),
  status            text not null default 'received' check (status in
                     ('received','inspecting','awaiting_approval','in_repair','awaiting_parts','ready',
                      'delivered','closed','cancelled','purchased','rejected')),
  customer_id       uuid references public.customers(id),
  device_id         uuid references public.devices(id),
  parent_order_id   uuid references public.orders(id),
  employee_id       uuid references public.profiles(id) default auth.uid(),
  technician_id     uuid references public.profiles(id),
  received_at       timestamptz not null default now(),
  received_condition text,
  customer_notes    text,
  powers_on         boolean,
  testable          boolean,
  check_token       text not null default encode(gen_random_bytes(12),'hex'),
  agent_pending     boolean not null default false,
  agent_data        jsonb,
  external_grade    text,
  technical_grade   text,
  final_grade       text,
  grade_detail      jsonb,
  quote             jsonb,       -- repair quote / purchase calc snapshot
  customer_decision text check (customer_decision in ('accepted','rejected')),
  decision_reason   text,
  actual_price      numeric(10,2),
  approved_by       uuid references public.profiles(id),
  approved_at       timestamptz,
  report_code       text unique,
  report_issued_at  timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create unique index if not exists orders_no_uniq on public.orders(shop_id, order_no);
create index if not exists orders_status_idx on public.orders(shop_id, status);

create or replace function public.tx_orders_before() returns trigger language plpgsql security definer set search_path=public as $$
declare n int;
begin
  if tg_op = 'INSERT' then
    update public.shops set order_seq = order_seq + 1 where id = new.shop_id returning order_seq into n;
    new.order_no := 'TS-' || to_char(now() at time zone 'Asia/Riyadh','YYMM') || '-' || lpad(n::text, 5, '0');
  else
    new.updated_at := now();
    -- approvals and purchase price are manager-only
    if (new.approved_by is distinct from old.approved_by or new.actual_price is distinct from old.actual_price
        or (new.status = 'purchased' and old.status <> 'purchased'))
       and coalesce(public.tx_role(),'') <> 'manager' and auth.uid() is not null then
      raise exception 'اعتماد الشراء وسعره للمدير فقط';
    end if;
    if new.approved_by is distinct from old.approved_by and new.approved_by is not null then
      new.approved_at := now();
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_orders_before on public.orders;
create trigger trg_orders_before before insert or update on public.orders
  for each row execute function public.tx_orders_before();

create table if not exists public.status_log (
  id         bigserial primary key,
  order_id   uuid not null references public.orders(id) on delete cascade,
  from_status text, to_status text not null,
  by_user    uuid default auth.uid(),
  note       text,
  at         timestamptz not null default now()
);
create or replace function public.tx_orders_status_log() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.status_log(order_id, from_status, to_status)
    values (new.id, case when tg_op='UPDATE' then old.status end, new.status);
  end if;
  return null;
end $$;
drop trigger if exists trg_orders_status on public.orders;
create trigger trg_orders_status after insert or update of status on public.orders
  for each row execute function public.tx_orders_status_log();

-- ---------------------------------------------------------------- test catalogue & results
create table if not exists public.test_catalog (
  code        text primary key,
  section     text not null check (section in ('device','battery','screen','camera','audio','sensors','connectivity','buttons')),
  name_ar     text not null,
  desc_ar     text not null,
  how_ar      text not null,
  method      text not null check (method in ('auto','interactive','manual')),
  critical    boolean not null default false,
  part        text,
  min_product text,   -- e.g. Action Button: only iPhone16,1 and newer (compared by family number)
  sort        int not null default 0
);

create table if not exists public.test_results (
  id          uuid primary key default gen_random_uuid(),
  order_id    uuid not null references public.orders(id) on delete cascade,
  test_code   text not null references public.test_catalog(code),
  status      text not null check (status in ('pass','fail','review','not_run','unavailable')),
  source      text not null check (source in ('auto','interactive','manual')),
  value       jsonb,
  notes       text,
  repair_cost numeric(10,2),
  tested_by   uuid default auth.uid(),
  tested_at   timestamptz not null default now(),
  unique (order_id, test_code)
);

create table if not exists public.part_history (
  id       uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  part     text not null check (part in ('screen','battery','rear_camera','front_camera','other')),
  state    text not null check (state in ('genuine','replaced_verified','unknown_part_msg','unknown','unverifiable')),
  source   text not null default 'manual' check (source in ('auto','manual')),
  notes    text,
  by_user  uuid default auth.uid(),
  at       timestamptz not null default now(),
  unique (order_id, part)
);

-- ---------------------------------------------------------------- photos & defects
create table if not exists public.photos (
  id         uuid primary key default gen_random_uuid(),
  order_id   uuid not null references public.orders(id) on delete cascade,
  slot       text not null,
  phase      text not null default 'before' check (phase in ('before','after')),
  path       text not null,
  taken_by   uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists photos_order_idx on public.photos(order_id);

create table if not exists public.photo_overrides (
  id          uuid primary key default gen_random_uuid(),
  order_id    uuid not null references public.orders(id) on delete cascade,
  slot        text not null,
  phase       text not null default 'before',
  reason      text not null,
  approved_by uuid not null default auth.uid(),
  at          timestamptz not null default now(),
  unique (order_id, slot, phase)
);

create table if not exists public.defects (
  id            uuid primary key default gen_random_uuid(),
  order_id      uuid not null references public.orders(id) on delete cascade,
  photo_id      uuid references public.photos(id) on delete set null,
  shapes        jsonb not null default '[]'::jsonb,
  location      text,
  type          text not null check (type in ('screen_crack','screen_scratch','screen_spots','back_crack','back_scratch',
                   'frame_dent','frame_bend','lens_scratch','drop_marks','liquid_signs','port_damage','wear','other')),
  severity      text not null check (severity in ('minor','moderate','severe')),
  description   text,
  repair_cost   numeric(10,2),
  affects_value boolean not null default true,
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------- parts, suppliers, repair lines
create table if not exists public.suppliers (
  id      uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade default public.tx_shop(),
  name    text not null,
  phone   text,
  notes   text
);

create table if not exists public.parts_catalog (
  id            uuid primary key default gen_random_uuid(),
  shop_id       uuid not null references public.shops(id) on delete cascade default public.tx_shop(),
  name          text not null,
  part_key      text not null,
  product_type  text,
  quality       text not null check (quality in ('genuine','high','economy','used','unavailable')),
  supplier_id   uuid references public.suppliers(id) on delete set null,
  cost_price    numeric(10,2) not null,
  sell_price    numeric(10,2) not null,
  install_fee   numeric(10,2) not null default 0,
  warranty_days int not null default 0,
  qty           int not null default 0,
  updated_at    timestamptz not null default now()
);

create table if not exists public.part_price_history (
  id         bigserial primary key,
  part_id    uuid not null references public.parts_catalog(id) on delete cascade,
  cost_price numeric(10,2), sell_price numeric(10,2),
  changed_by uuid default auth.uid(),
  changed_at timestamptz not null default now()
);
create or replace function public.tx_part_price_hist() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if tg_op = 'INSERT' or new.cost_price is distinct from old.cost_price or new.sell_price is distinct from old.sell_price then
    insert into public.part_price_history(part_id, cost_price, sell_price) values (new.id, new.cost_price, new.sell_price);
  end if;
  return null;
end $$;
drop trigger if exists trg_part_price on public.parts_catalog;
create trigger trg_part_price after insert or update on public.parts_catalog
  for each row execute function public.tx_part_price_hist();
create or replace function public.tx_touch_updated() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists trg_part_touch on public.parts_catalog;
create trigger trg_part_touch before update on public.parts_catalog for each row execute function public.tx_touch_updated();

create table if not exists public.repair_lines (
  id          uuid primary key default gen_random_uuid(),
  order_id    uuid not null references public.orders(id) on delete cascade,
  kind        text not null check (kind in ('part','labor','other','discount')),
  part_id     uuid references public.parts_catalog(id) on delete set null,
  description text not null,
  qty         numeric(10,2) not null default 1,
  unit_cost   numeric(10,2) not null default 0,   -- what it costs the shop
  unit_price  numeric(10,2) not null default 0,   -- what the customer pays
  used        boolean not null default false,     -- technician recorded as actually installed
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------- market prices (sourced)
create table if not exists public.market_listings (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null references public.shops(id) on delete cascade default public.tx_shop(),
  product_type text not null,
  storage_gb   int not null,
  color        text,
  condition    text not null check (condition in ('new','excellent','good','fair','damaged')),
  price        numeric(10,2) not null check (price > 0),
  source_name  text not null,
  source_url   text,
  collected_at date not null,
  reliability  text not null check (reliability in ('high','medium','low')),
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now()
);
create index if not exists market_listings_idx on public.market_listings(shop_id, product_type, storage_gb, collected_at desc);

create or replace function public.tx_market(p_product text, p_storage int, p_condition text default null)
returns jsonb language sql stable security definer set search_path=public as $$
  with s as (select coalesce((settings->>'market_days')::int, 30) d from public.shops where id = public.tx_shop()),
  l as (
    select * from public.market_listings, s
     where shop_id = public.tx_shop() and product_type = p_product and storage_gb = p_storage
       and reliability in ('high','medium')
       and collected_at >= current_date - s.d
       and (p_condition is null or condition = p_condition))
  select jsonb_build_object(
    'count', count(*),
    'min', min(price), 'avg', round(avg(price)), 'max', max(price),
    'last_update', max(collected_at),
    'days', (select d from s),
    'sources', coalesce(jsonb_agg(jsonb_build_object('source',source_name,'url',source_url,'price',price,
                 'date',collected_at,'condition',condition,'reliability',reliability) order by collected_at desc)
                 filter (where id is not null), '[]'::jsonb))
  from l $$;

-- ---------------------------------------------------------------- audit log
create table if not exists public.audit_log (
  id         bigserial primary key,
  shop_id    uuid,
  actor      uuid default auth.uid(),
  table_name text not null,
  row_id     text,
  action     text not null,
  old_data   jsonb,
  new_data   jsonb,
  at         timestamptz not null default now()
);
create or replace function public.tx_audit() returns trigger language plpgsql security definer set search_path=public as $$
declare r jsonb; o jsonb; sid uuid;
begin
  r := case when tg_op = 'DELETE' then null else to_jsonb(new) end;
  o := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
  sid := coalesce((coalesce(r,o)->>'shop_id')::uuid,
                  (select shop_id from public.orders where id = (coalesce(r,o)->>'order_id')::uuid),
                  public.tx_shop());
  insert into public.audit_log(shop_id, table_name, row_id, action, old_data, new_data)
  values (sid, tg_table_name, coalesce(r,o)->>'id', tg_op, o, r);
  return null;
end $$;
do $$ declare t text; begin
  foreach t in array array['orders','test_results','part_history','defects','repair_lines','parts_catalog',
                           'suppliers','market_listings','profiles','photo_overrides','customers','devices'] loop
    execute format('drop trigger if exists trg_audit on public.%I', t);
    execute format('create trigger trg_audit after insert or update or delete on public.%I for each row execute function public.tx_audit()', t);
  end loop;
end $$;
create or replace function public.tx_audit_shops() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.settings is distinct from old.settings or new.name is distinct from old.name then
    insert into public.audit_log(shop_id, table_name, row_id, action, old_data, new_data)
    values (new.id, 'shops', new.id::text, 'UPDATE',
            jsonb_build_object('name',old.name,'settings',old.settings), jsonb_build_object('name',new.name,'settings',new.settings));
  end if;
  return null;
end $$;
drop trigger if exists trg_audit_shops on public.shops;
create trigger trg_audit_shops after update on public.shops for each row execute function public.tx_audit_shops();

-- ---------------------------------------------------------------- onboarding
create or replace function public.tx_bootstrap(p_shop_name text, p_full_name text)
returns uuid language plpgsql security definer set search_path=public as $$
declare sid uuid;
begin
  if auth.uid() is null then raise exception 'سجّل الدخول أولاً'; end if;
  if exists (select 1 from public.profiles where id = auth.uid()) then
    return (select shop_id from public.profiles where id = auth.uid());
  end if;
  insert into public.shops(name, settings) values (p_shop_name, public.tx_default_settings()) returning id into sid;
  insert into public.profiles(id, shop_id, full_name, role) values (auth.uid(), sid, p_full_name, 'manager');
  return sid;
end $$;

create or replace function public.tx_join(p_code text, p_full_name text)
returns uuid language plpgsql security definer set search_path=public as $$
declare sid uuid;
begin
  if auth.uid() is null then raise exception 'سجّل الدخول أولاً'; end if;
  if exists (select 1 from public.profiles where id = auth.uid()) then raise exception 'الحساب مرتبط بمحل مسبقاً'; end if;
  select id into sid from public.shops where join_code = upper(trim(p_code));
  if sid is null then raise exception 'رمز المحل غير صحيح'; end if;
  insert into public.profiles(id, shop_id, full_name, role) values (auth.uid(), sid, p_full_name, 'employee');
  return sid;
end $$;

-- ---------------------------------------------------------------- battery classification
create or replace function public.tx_battery_class(p_health numeric, p_service boolean, p_rules jsonb)
returns text language sql immutable as $$
  select case
    when coalesce(p_service,false) then 'replace'
    when p_health is null then 'unverifiable'
    when p_health >= (p_rules->>'excellent')::numeric then 'excellent'
    when p_health >= (p_rules->>'very_good')::numeric then 'very_good'
    when p_health >= (p_rules->>'good')::numeric then 'good'
    when p_health >= (p_rules->>'weak')::numeric then 'weak'
    else 'replace' end $$;

-- ---------------------------------------------------------------- grading
create or replace function public.tx_grade(p_order uuid) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  o public.orders; st jsonb; sec record; w jsonb;
  sections jsonb := '{}'::jsonb; reasons jsonb := '[]'::jsonb; critical jsonb := '[]'::jsonb;
  tw numeric := 0; ts numeric := 0; any_fail boolean := false; any_crit boolean := false;
  ext text; tech text; fin text; e_score int; t_score int; f numeric;
  n_sev int; n_mod int; n_min int; n_photos int; bclass text; parts_state text;
begin
  select * into o from public.orders where id = p_order;
  if o.id is null then raise exception 'order not found'; end if;
  if auth.uid() is not null and o.shop_id is distinct from public.tx_shop() then raise exception 'not allowed'; end if;
  st := (select public.tx_default_settings() || settings from public.shops where id = o.shop_id);
  w  := st->'weights';

  -- per-section status from real results only
  for sec in
    select c.section,
           count(*) filter (where r.status='fail')                    fails,
           count(*) filter (where r.status='fail' and c.critical)     crit_fails,
           count(*) filter (where r.status='review')                  reviews,
           count(*) filter (where r.status='pass')                    passes,
           count(*) filter (where r.status in ('not_run','unavailable') or r.id is null) untested,
           count(*)                                                   total,
           jsonb_agg(c.name_ar) filter (where r.status='fail')        fail_names,
           jsonb_agg(c.name_ar) filter (where r.status='fail' and c.critical) crit_names
      from public.test_catalog c
      left join public.test_results r on r.test_code = c.code and r.order_id = p_order
     group by c.section
  loop
    sections := sections || jsonb_build_object(sec.section, jsonb_build_object(
      'status', case when sec.fails>0 then 'fail' when sec.reviews>0 then 'review'
                     when sec.passes>0 and sec.untested=0 then 'pass'
                     when sec.passes>0 then 'partial' else 'not_tested' end,
      'pass', sec.passes, 'fail', sec.fails, 'review', sec.reviews, 'untested', sec.untested, 'total', sec.total));
    if sec.crit_fails > 0 then any_crit := true; critical := critical || sec.crit_names; end if;
    if sec.fails > 0 then any_fail := true; reasons := reasons || sec.fail_names; end if;
  end loop;

  -- battery class from the real reading
  select public.tx_battery_class((r.value->>'pct')::numeric,
           exists(select 1 from public.test_results x where x.order_id=p_order and x.test_code='bat_service' and x.status='fail'),
           st->'battery')
    into bclass
    from public.test_results r where r.order_id = p_order and r.test_code = 'bat_health';
  bclass := coalesce(bclass, 'unverifiable');
  if bclass = 'replace' then
    sections := jsonb_set(sections, '{battery,status}', '"fail"'); any_fail := true;
    reasons := reasons || '["البطارية تحتاج استبدالاً"]'::jsonb;
  elsif bclass = 'weak' and sections->'battery'->>'status' not in ('fail') then
    sections := jsonb_set(sections, '{battery,status}', '"review"');
  end if;

  -- replaced / unknown parts
  select case when bool_or(state='unknown_part_msg') then 'unknown_part_msg'
              when bool_or(state='replaced_verified') then 'replaced'
              when count(*) > 0 and bool_and(state='genuine') then 'genuine'
              when count(*) > 0 then 'partial' else 'not_checked' end
    into parts_state from public.part_history where order_id = p_order;
  sections := sections || jsonb_build_object('parts', jsonb_build_object('status',
     case parts_state when 'unknown_part_msg' then 'review' when 'replaced' then 'review'
                      when 'genuine' then 'pass' when 'partial' then 'partial' else 'not_tested' end, 'state', parts_state));
  if parts_state = 'unknown_part_msg' then
    critical := critical || '["رسالة قطعة غير معروفة على الجهاز"]'::jsonb;
  end if;

  -- iCloud / activation are always surfaced
  if exists (select 1 from public.test_results where order_id=p_order and test_code in ('dev_activation','dev_findmy') and status='fail') then
    critical := critical || '["الجهاز مرتبط بحساب iCloud أو غير مفعّل"]'::jsonb;
  end if;

  -- technical grade
  for sec in select key, value from jsonb_each(sections) loop
    tw := tw + coalesce((w->>sec.key)::numeric, 1);
    ts := ts + coalesce((w->>sec.key)::numeric, 1) * case sec.value->>'status'
            when 'pass' then 1 when 'partial' then 0.6 when 'review' then 0.5 else 0 end;
  end loop;
  f := case when tw > 0 then ts / tw else 0 end;
  tech := case when any_crit then 'unfit' when any_fail then 'needs_repair'
               when f >= 0.95 then 'excellent' when f >= 0.85 then 'very_good'
               when f >= 0.5 then 'good' else null end;   -- null = not enough tests to grade

  -- external grade from defects marked by staff
  select count(*) filter (where severity='severe'), count(*) filter (where severity='moderate'),
         count(*) filter (where severity='minor')
    into n_sev, n_mod, n_min from public.defects where order_id = p_order and affects_value;
  select count(*) into n_photos from public.photos where order_id = p_order and phase='before';
  ext := case when n_photos = 0 and n_sev+n_mod+n_min = 0 then null
              when n_sev > 0 then 'D' when n_mod > 0 then 'C'
              when n_min >= coalesce((st->'external'->>'b_minor_count')::int,3) then 'B'
              when n_min > 0 then 'A' else 'A+' end;

  -- final
  e_score := case ext when 'A+' then 5 when 'A' then 4 when 'B' then 3 when 'C' then 2 when 'D' then 1 end;
  t_score := case tech when 'excellent' then 5 when 'very_good' then 4 when 'good' then 3 when 'needs_repair' then 2 when 'unfit' then 1 end;
  if e_score is null or t_score is null then fin := null;
  else
    f := e_score * (st->'final'->>'external_weight')::numeric + t_score * (st->'final'->>'technical_weight')::numeric;
    -- a failed test always caps the final grade: the overall result never hides a fault
    fin := case when any_crit then 'unfit' when any_fail then 'needs_repair' when f >= 4.5 then 'excellent' when f >= 3.6 then 'very_good'
                when f >= 2.8 then 'good' else 'needs_repair' end;
  end if;

  update public.orders set external_grade = ext, technical_grade = tech, final_grade = fin,
         grade_detail = jsonb_build_object('sections', sections, 'battery_class', bclass, 'reasons', reasons,
                          'critical', critical, 'tech_score', round(case when tw>0 then ts/tw else 0 end,3),
                          'defects', jsonb_build_object('severe',n_sev,'moderate',n_mod,'minor',n_min),
                          'computed_at', now())
   where id = p_order;
  return (select grade_detail || jsonb_build_object('external',ext,'technical',tech,'final',fin) from public.orders where id=p_order);
end $$;

-- ---------------------------------------------------------------- on-phone interactive tests (no login, token only)
create or replace function public.tx_check_info(p_token text) returns jsonb
language sql stable security definer set search_path=public as $$
  select jsonb_build_object(
    'order_no', o.order_no, 'shop', s.name, 'model', coalesce(d.model_name, d.product_type),
    'open', o.status not in ('closed','cancelled','delivered'),
    'tests', (select jsonb_agg(jsonb_build_object('code',c.code,'name',c.name_ar,'how',c.how_ar,
                       'status', r.status) order by c.sort)
                from public.test_catalog c
                left join public.test_results r on r.order_id=o.id and r.test_code=c.code
               where c.method='interactive'))
  from public.orders o join public.shops s on s.id=o.shop_id left join public.devices d on d.id=o.device_id
  where o.check_token = p_token $$;

create or replace function public.tx_check_submit(p_token text, p_code text, p_status text, p_value jsonb)
returns boolean language plpgsql security definer set search_path=public as $$
declare oid uuid;
begin
  select id into oid from public.orders where check_token = p_token and status not in ('closed','cancelled','delivered');
  if oid is null then raise exception 'رابط الفحص غير صالح أو منتهي'; end if;
  if not exists (select 1 from public.test_catalog where code=p_code and method='interactive') then
    raise exception 'هذا الاختبار ليس تفاعلياً'; end if;
  if p_status not in ('pass','fail','review','unavailable') then raise exception 'حالة غير صحيحة'; end if;
  insert into public.test_results(order_id, test_code, status, source, value, tested_by)
  values (oid, p_code, p_status, 'interactive', p_value, null)
  on conflict (order_id, test_code) do update set status=excluded.status, source='interactive',
        value=excluded.value, tested_at=now(), tested_by=null;
  return true;
end $$;

-- ---------------------------------------------------------------- USB agent (shop agent key, no login)
create or replace function public.tx_agent_next(p_key text) returns jsonb
language sql stable security definer set search_path=public as $$
  select jsonb_build_object('id', o.id, 'order_no', o.order_no)
    from public.orders o join public.shops s on s.id=o.shop_id
   where s.agent_key = p_key and o.agent_pending
   order by o.updated_at desc limit 1 $$;

create or replace function public.tx_agent_submit(p_key text, p_order uuid, d jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare o public.orders; did uuid; b jsonb := d->'battery'; p jsonb := d->'panics'; st jsonb;
  bc text;
  procedure_upsert text;
begin
  select o2.* into o from public.orders o2 join public.shops s on s.id=o2.shop_id
   where o2.id = p_order and s.agent_key = p_key;
  if o.id is null then raise exception 'مفتاح الوكيل أو الطلب غير صحيح'; end if;
  st := (select public.tx_default_settings() || settings from public.shops where id=o.shop_id);

  -- device record: match by IMEI or serial, else update the order's device, else create
  select id into did from public.devices where shop_id=o.shop_id and
     ((d->>'imei' is not null and imei = d->>'imei') or (d->>'serial' is not null and serial = d->>'serial')) limit 1;
  if did is null then did := o.device_id; end if;
  if did is null then
    insert into public.devices(shop_id) values (o.shop_id) returning id into did;
  end if;
  update public.devices set
     imei = coalesce(d->>'imei', imei), serial = coalesce(d->>'serial', serial),
     product_type = coalesce(d->>'product_type', product_type),
     model_name = coalesce((select marketing_name from public.iphone_models where product_type=d->>'product_type'), model_name),
     model_number = coalesce(d->>'model_number', model_number),
     storage_gb = coalesce((d->>'storage_gb')::int, storage_gb), color = coalesce(nullif(d->>'color',''), color),
     ios_version = coalesce(d->>'ios_version', ios_version)
   where id = did;
  update public.orders set device_id = did, agent_pending = false, agent_data = d,
         status = case when status='received' then 'inspecting' else status end where id = o.id;

  -- auto results: a value that could not be read becomes 'unavailable', never 'pass'
  perform public.tx_put_auto(o.id, 'dev_model',  case when d->>'product_type' is null then 'unavailable' else 'pass' end,
                             jsonb_build_object('product_type',d->>'product_type','model_number',d->>'model_number'));
  perform public.tx_put_auto(o.id, 'dev_storage', case when d->>'storage_gb' is null then 'unavailable' else 'pass' end, jsonb_build_object('gb',d->'storage_gb'));
  perform public.tx_put_auto(o.id, 'dev_imei',   case when d->>'imei' is null then 'unavailable' else 'pass' end, jsonb_build_object('imei',d->>'imei'));
  perform public.tx_put_auto(o.id, 'dev_serial', case when d->>'serial' is null then 'unavailable' else 'pass' end, jsonb_build_object('serial',d->>'serial'));
  perform public.tx_put_auto(o.id, 'dev_ios',    case when d->>'ios_version' is null then 'unavailable' else 'pass' end, jsonb_build_object('ios',d->>'ios_version'));
  perform public.tx_put_auto(o.id, 'dev_activation',
     case when d->>'activation_state' is null then 'unavailable' when d->>'activation_state'='Activated' then 'pass' else 'fail' end,
     jsonb_build_object('state', d->>'activation_state'));
  perform public.tx_put_auto(o.id, 'dev_findmy',
     case when d->'find_my' is null or jsonb_typeof(d->'find_my')<>'boolean' then 'unavailable'
          when (d->>'find_my')::boolean then 'fail' else 'pass' end,
     jsonb_build_object('enabled', d->'find_my'));
  perform public.tx_put_auto(o.id, 'dev_panics',
     case when p->>'count' is null then 'unavailable' when (p->>'count')::int >= 3 then 'fail'
          when (p->>'count')::int > 0 then 'review' else 'pass' end, p);
  bc := public.tx_battery_class((b->>'health_pct')::numeric, (b->>'service_flag')::boolean, st->'battery');
  perform public.tx_put_auto(o.id, 'bat_health',
     case bc when 'unverifiable' then 'unavailable' when 'replace' then 'fail' when 'weak' then 'review' else 'pass' end,
     jsonb_build_object('pct', b->'health_pct', 'max_mah', b->'max_mah', 'design_mah', b->'design_mah', 'class', bc));
  perform public.tx_put_auto(o.id, 'bat_cycles', case when b->>'cycle_count' is null then 'unavailable' else 'pass' end,
     jsonb_build_object('cycles', b->'cycle_count'));
  perform public.tx_put_auto(o.id, 'bat_temp', case when b->>'temperature_c' is null then 'unavailable'
          when (b->>'temperature_c')::numeric > 40 then 'review' else 'pass' end, jsonb_build_object('c', b->'temperature_c'));
  perform public.tx_put_auto(o.id, 'bat_service', case when b->>'service_flag' is null then 'unavailable'
          when (b->>'service_flag')::boolean then 'fail' else 'pass' end, jsonb_build_object('flag', b->'service_flag'));
  return jsonb_build_object('ok', true, 'device_id', did, 'battery_class', bc);
end $$;

create or replace function public.tx_put_auto(p_order uuid, p_code text, p_status text, p_value jsonb)
returns void language sql security definer set search_path=public as $$
  insert into public.test_results(order_id, test_code, status, source, value, tested_by)
  values (p_order, p_code, p_status, 'auto', p_value, null)
  on conflict (order_id, test_code) do update set status=excluded.status, source='auto', value=excluded.value,
     tested_at=now(), tested_by=null $$;

-- ---------------------------------------------------------------- report verification (public, QR)
create or replace function public.tx_issue_report(p_order uuid) returns text
language plpgsql security definer set search_path=public as $$
declare c text;
begin
  if not exists (select 1 from public.orders where id=p_order and shop_id=public.tx_shop()) then raise exception 'not allowed'; end if;
  perform public.tx_grade(p_order);
  update public.orders set report_code = coalesce(report_code, upper(encode(gen_random_bytes(5),'hex'))),
                           report_issued_at = now()
   where id = p_order returning report_code into c;
  return c;
end $$;

create or replace function public.tx_verify(p_code text) returns jsonb
language sql stable security definer set search_path=public as $$
  select jsonb_build_object('order_no',o.order_no,'issued_at',o.report_issued_at,'shop',s.name,
     'model',coalesce(d.model_name,d.product_type),'storage_gb',d.storage_gb,
     'imei_tail', right(d.imei,4),'serial_tail', right(d.serial,4),
     'external',o.external_grade,'technical',o.technical_grade,'final',o.final_grade,
     'battery_class', o.grade_detail->>'battery_class', 'critical', o.grade_detail->'critical',
     'counts', (select jsonb_object_agg(status, n) from (select status, count(*) n from public.test_results
                 where order_id=o.id group by status) x))
  from public.orders o join public.shops s on s.id=o.shop_id left join public.devices d on d.id=o.device_id
  where o.report_code = upper(trim(p_code)) $$;

-- ---------------------------------------------------------------- dashboard
create or replace function public.tx_dashboard(p_from date default current_date - 30, p_to date default current_date)
returns jsonb language sql stable security definer set search_path=public as $$
  with o as (select * from public.orders where shop_id = public.tx_shop()
              and (received_at at time zone 'Asia/Riyadh')::date between p_from and p_to)
  select jsonb_build_object(
   'total', (select count(*) from o),
   'healthy', (select count(*) from o where technical_grade in ('excellent','very_good','good')),
   'with_defects', (select count(*) from o where technical_grade in ('needs_repair','unfit') or external_grade in ('C','D')),
   'needs_repair', (select count(*) from o where technical_grade in ('needs_repair','unfit')),
   'purchase_rejected', (select count(*) from o where flow='purchase' and (status='rejected' or customer_decision='rejected')),
   'purchased', (select count(*) from o where status='purchased'),
   'purchase_total', (select coalesce(sum(actual_price),0) from o where status='purchased'),
   'avg_repair_cost', (select round(avg(t)) from (select sum(qty*unit_price) t from public.repair_lines rl join o on o.id=rl.order_id
                        where rl.kind in ('part','labor','other') group by rl.order_id) x),
   'expected_profit', (select coalesce(sum((quote->>'expected_sale')::numeric - actual_price
                        - coalesce((quote->>'parts')::numeric,0) - coalesce((quote->>'labor')::numeric,0)
                        - coalesce((quote->>'expenses')::numeric,0)),0)
                        from o where status='purchased' and quote ? 'expected_sale'),
   'open_repairs', (select count(*) from public.orders where shop_id=public.tx_shop() and flow in ('repair','recheck')
                    and status not in ('delivered','closed','cancelled')),
   'by_status', (select jsonb_object_agg(status, n) from (select status, count(*) n from public.orders
                  where shop_id=public.tx_shop() and status not in ('closed','cancelled') group by status) x),
   'top_faults', (select coalesce(jsonb_agg(jsonb_build_object('name',name_ar,'n',n) order by n desc),'[]'::jsonb) from
                  (select c.name_ar, count(*) n from public.test_results r join o on o.id=r.order_id
                    join public.test_catalog c on c.code=r.test_code where r.status='fail' group by c.name_ar
                    order by count(*) desc limit 8) x),
   'staff', (select coalesce(jsonb_agg(jsonb_build_object('name',p.full_name,'role',p.role,'orders',n) order by n desc),'[]'::jsonb) from
              (select employee_id, count(*) n from o group by employee_id) x join public.profiles p on p.id=x.employee_id),
   'daily', (select coalesce(jsonb_agg(jsonb_build_object('d',d,'n',n) order by d),'[]'::jsonb) from
              (select (received_at at time zone 'Asia/Riyadh')::date d, count(*) n from o group by 1) x)
  ) $$;

-- ---------------------------------------------------------------- row level security
do $$ declare t text; begin
  foreach t in array array['profiles','customers','devices','orders','status_log','test_catalog','test_results',
     'part_history','photos','photo_overrides','defects','suppliers','parts_catalog','part_price_history',
     'repair_lines','market_listings','audit_log'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

create or replace function public.tx_order_in_shop(p_order uuid) returns boolean
language sql stable security definer set search_path=public as $$
  select exists (select 1 from public.orders where id=p_order and shop_id=public.tx_shop()) $$;

-- shops now hold join codes and agent keys: replace the old read-all pilot policy with own-shop only
drop policy if exists "read shops" on public.shops;
do $$ begin
  create policy tx_shops_sel on public.shops for select using (id = public.tx_shop());
  create policy tx_shops_update on public.shops for update using (id = public.tx_shop() and public.tx_role()='manager');

  create policy tx_profiles_sel on public.profiles for select using (shop_id = public.tx_shop());
  create policy tx_profiles_upd on public.profiles for update using (shop_id = public.tx_shop() and public.tx_role()='manager');

  create policy tx_customers_all on public.customers for all using (shop_id = public.tx_shop()) with check (shop_id = public.tx_shop());
  create policy tx_devices_all   on public.devices   for all using (shop_id = public.tx_shop()) with check (shop_id = public.tx_shop());
  create policy tx_orders_sel on public.orders for select using (shop_id = public.tx_shop());
  create policy tx_orders_ins on public.orders for insert with check (shop_id = public.tx_shop());
  create policy tx_orders_upd on public.orders for update using (shop_id = public.tx_shop()) with check (shop_id = public.tx_shop());
  create policy tx_status_sel on public.status_log for select using (public.tx_order_in_shop(order_id));
  create policy tx_status_ins on public.status_log for insert with check (public.tx_order_in_shop(order_id));

  create policy tx_catalog_sel on public.test_catalog for select using (true);

  create policy tx_results_all on public.test_results for all using (public.tx_order_in_shop(order_id)) with check (public.tx_order_in_shop(order_id));
  create policy tx_parth_all   on public.part_history for all using (public.tx_order_in_shop(order_id)) with check (public.tx_order_in_shop(order_id));
  create policy tx_photos_all  on public.photos       for all using (public.tx_order_in_shop(order_id)) with check (public.tx_order_in_shop(order_id));
  create policy tx_defects_all on public.defects      for all using (public.tx_order_in_shop(order_id)) with check (public.tx_order_in_shop(order_id));
  create policy tx_lines_all   on public.repair_lines for all using (public.tx_order_in_shop(order_id)) with check (public.tx_order_in_shop(order_id));
  create policy tx_ovr_sel on public.photo_overrides for select using (public.tx_order_in_shop(order_id));
  create policy tx_ovr_ins on public.photo_overrides for insert with check (public.tx_order_in_shop(order_id) and public.tx_role()='manager');

  create policy tx_sup_sel on public.suppliers for select using (shop_id = public.tx_shop());
  create policy tx_sup_mgr on public.suppliers for all using (shop_id = public.tx_shop() and public.tx_role()='manager')
                                               with check (shop_id = public.tx_shop() and public.tx_role()='manager');
  create policy tx_parts_sel on public.parts_catalog for select using (shop_id = public.tx_shop());
  create policy tx_parts_mgr on public.parts_catalog for all using (shop_id = public.tx_shop() and public.tx_role()='manager')
                                                 with check (shop_id = public.tx_shop() and public.tx_role()='manager');
  create policy tx_pph_sel on public.part_price_history for select using
     (exists (select 1 from public.parts_catalog p where p.id=part_id and p.shop_id=public.tx_shop()));
  create policy tx_market_sel on public.market_listings for select using (shop_id = public.tx_shop());
  create policy tx_market_mgr on public.market_listings for all using (shop_id = public.tx_shop() and public.tx_role()='manager')
                                                   with check (shop_id = public.tx_shop() and public.tx_role()='manager');
  create policy tx_audit_sel on public.audit_log for select using (shop_id = public.tx_shop() and public.tx_role()='manager');
exception when duplicate_object then null; end $$;

-- the older pilot policies on shops: keep reading open only for the old Fahes screen
-- (shops holds join_code / agent_key now, so restrict column exposure through a view)
revoke select on public.shops from anon;
create or replace view public.my_shop with (security_invoker = true) as
  select id, name, phone, location, address, cr_number, vat_number, settings,
         case when public.tx_role()='manager' then join_code end as join_code,
         case when public.tx_role()='manager' then agent_key end as agent_key
    from public.shops where id = public.tx_shop();

-- ---------------------------------------------------------------- storage for photos
insert into storage.buckets (id, name, public) values ('testera-photos','testera-photos', false)
on conflict (id) do nothing;
do $$ begin
  create policy tx_photos_read  on storage.objects for select using
    (bucket_id='testera-photos' and (storage.foldername(name))[1] = public.tx_shop()::text);
  create policy tx_photos_write on storage.objects for insert with check
    (bucket_id='testera-photos' and (storage.foldername(name))[1] = public.tx_shop()::text);
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------- function grants
revoke execute on function public.tx_agent_submit(text,uuid,jsonb) from public;
grant  execute on function public.tx_agent_submit(text,uuid,jsonb) to anon, authenticated;
revoke execute on function public.tx_put_auto(uuid,text,text,jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------- test catalogue (method = how the result is obtained)
insert into public.test_catalog(code, section, name_ar, desc_ar, how_ar, method, critical, part, min_product, sort) values
 ('dev_model','device','الموديل','طراز الجهاز ورقم الموديل','يُقرأ آلياً عبر وصلة USB','auto',false,null,null,10),
 ('dev_storage','device','السعة','سعة التخزين','يُقرأ آلياً عبر USB','auto',false,null,null,11),
 ('dev_imei','device','IMEI','رقم الهوية الدولي للجهاز','يُقرأ آلياً عبر USB، أو *#06# يدوياً','auto',false,null,null,12),
 ('dev_serial','device','الرقم التسلسلي','الرقم التسلسلي من Apple','يُقرأ آلياً عبر USB','auto',false,null,null,13),
 ('dev_ios','device','إصدار iOS','إصدار نظام التشغيل','يُقرأ آلياً عبر USB','auto',false,null,null,14),
 ('dev_activation','device','حالة التفعيل','هل الجهاز مفعّل','يُقرأ آلياً عبر USB (ActivationState)','auto',true,null,null,15),
 ('dev_findmy','device','قفل التفعيل (تحديد الموقع)','هل «تحديد الموقع» مفعّل ويعني وجود Activation Lock','يُقرأ آلياً عبر USB، ويُتحقق يدوياً من الإعدادات > الاسم > تحديد الموقع','auto',true,null,null,16),
 ('dev_carrier','device','قفل الشبكة','هل الجهاز مقفل على شركة اتصالات','الإعدادات > عام > حول > قفل شركة الاتصالات','manual',false,null,null,17),
 ('dev_warranty','device','الضمان','حالة الضمان من Apple','checkcoverage.apple.com برقم التسلسل','manual',false,null,null,18),
 ('dev_panics','device','إعادة التشغيل المفاجئ','عدد تقارير panic خلال 30 يوماً','يُقرأ آلياً من سجلات الأعطال عبر USB','auto',false,'board_repair',null,19),
 ('bat_health','battery','صحة البطارية','السعة القصوى مقارنة بالسعة الأصلية','يُقرأ آلياً عبر USB، أو من الإعدادات > البطارية','auto',false,'battery',null,20),
 ('bat_cycles','battery','دورات الشحن','عدد دورات الشحن','يُقرأ آلياً عبر USB','auto',false,'battery',null,21),
 ('bat_temp','battery','حرارة البطارية','درجة الحرارة أثناء الفحص','يُقرأ آلياً عبر USB','auto',false,'battery',null,22),
 ('bat_service','battery','تحذير الخدمة','هل يطلب النظام صيانة البطارية','يُقرأ آلياً عبر USB','auto',false,'battery',null,23),
 ('bat_charging','battery','الشحن','هل يبدأ الشحن عند التوصيل','وصّل الشاحن وتأكد من ظهور رمز الشحن','manual',false,'charging_port',null,24),
 ('bat_stability','battery','استقرار الشحن','هل الشحن مستقر بدون انقطاع','راقب الشحن دقيقتين','manual',false,'battery',null,25),
 ('bat_warnings','battery','رسائل البطارية','رسائل «صيانة» أو «قطعة غير معروفة»','الإعدادات > البطارية > حالة البطارية','manual',false,'battery',null,26),
 ('scr_touch','screen','اللمس الكامل','استجابة جميع مناطق الشاشة','مرّر الإصبع على شبكة تغطي الشاشة','interactive',true,'screen',null,30),
 ('scr_multitouch','screen','اللمس المتعدد','استجابة عدة أصابع معاً','ضع 3 أصابع أو أكثر على الشاشة','interactive',false,'screen',null,31),
 ('scr_colors','screen','الألوان والبكسلات','الألوان الأساسية والأبيض والأسود والبكسلات الميتة والبقع والاحتراق','شاشات ألوان كاملة يقيّمها الموظف','interactive',false,'screen',null,32),
 ('scr_brightness','screen','السطوع','عمل السطوع بكامل مداه','مركز التحكم > السطوع من الأدنى للأعلى','manual',false,'screen',null,33),
 ('cam_front','camera','الكاميرا الأمامية','عمل الكاميرا الأمامية ووضوحها','معاينة مباشرة في صفحة الفحص','interactive',false,'front_camera',null,40),
 ('cam_rear','camera','الكاميرا الخلفية الرئيسية','عمل الكاميرا الخلفية ووضوحها','معاينة مباشرة في صفحة الفحص','interactive',false,'rear_camera',null,41),
 ('cam_extra','camera','العدسات الإضافية','العريضة جداً والمقرّبة حسب الموديل','تطبيق الكاميرا: 0.5x و 2x/3x/5x','manual',false,'rear_camera',null,42),
 ('cam_focus','camera','التركيز التلقائي','التركيز على الأجسام القريبة والبعيدة','تطبيق الكاميرا: المس للتركيز','manual',false,'rear_camera',null,43),
 ('cam_video','camera','تصوير الفيديو','تسجيل فيديو وتشغيله','تطبيق الكاميرا: سجّل 5 ثوانٍ وشغّلها','manual',false,'rear_camera',null,44),
 ('cam_flash','camera','الفلاش','عمل الفلاش والكشاف','مركز التحكم > الكشاف','manual',false,'rear_camera',null,45),
 ('cam_quality','camera','جودة الصورة','الضباب والاهتزاز والتشويش','صوّر صورة وكبّرها','manual',false,'rear_camera',null,46),
 ('aud_earpiece','audio','سماعة المكالمات','وضوح السماعة العلوية','اتصل وأنصت للسماعة العلوية','manual',false,'speaker',null,50),
 ('aud_speaker','audio','السماعة الخارجية','وضوح السماعة السفلية','صفحة الفحص تشغّل نغمة','interactive',false,'speaker',null,51),
 ('aud_mic','audio','الميكروفون','التسجيل والتشغيل','صفحة الفحص تسجّل 3 ثوانٍ وتعيد تشغيلها','interactive',false,'microphone',null,52),
 ('aud_mic_other','audio','الميكروفونات الأخرى','الميكروفون الأمامي والخلفي','سجّل فيديو بالكاميرا الأمامية ثم الخلفية واستمع','manual',false,'microphone',null,53),
 ('aud_noise','audio','التشويش والتقطيع','وجود تشويش أو تقطيع بالصوت','استمع أثناء التشغيل والتسجيل','manual',false,'speaker',null,54),
 ('sen_faceid','sensors','Face ID','عمل بصمة الوجه','الإعدادات > Face ID ورمز الدخول > إعداد مظهر بديل','manual',false,'face_id',null,60),
 ('sen_proximity','sensors','حساس القرب','انطفاء الشاشة عند تقريبها من الأذن','أثناء مكالمة غطِّ أعلى الشاشة','manual',false,'screen',null,61),
 ('sen_light','sensors','حساس الإضاءة','تغيّر السطوع التلقائي','غطِّ أعلى الشاشة مع تفعيل السطوع التلقائي','manual',false,'screen',null,62),
 ('sen_gyro','sensors','الجيروسكوب','قراءات الدوران','صفحة الفحص تقرأ الحساس عند تدوير الجهاز','interactive',false,'board_repair',null,63),
 ('sen_accel','sensors','حساس التسارع','قراءات الحركة','صفحة الفحص تقرأ الحساس عند هز الجهاز','interactive',false,'board_repair',null,64),
 ('sen_compass','sensors','البوصلة','اتجاه الشمال','صفحة الفحص تقرأ اتجاه البوصلة','interactive',false,'board_repair',null,65),
 ('sen_vibration','sensors','الهزاز','عمل محرك الاهتزاز','بدّل زر الصامت أو استقبل اتصالاً','manual',false,'other',null,66),
 ('sen_haptic','sensors','الاستجابة اللمسية','الاهتزاز الخفيف عند اللمس','الإعدادات > الأصوات واللمسيات','manual',false,'other',null,67),
 ('con_wifi','connectivity','Wi-Fi','الاتصال بشبكة لاسلكية','اتصل بشبكة المحل وافتح صفحة','manual',false,'board_repair',null,70),
 ('con_bt','connectivity','Bluetooth','البحث عن أجهزة واقتران','الإعدادات > Bluetooth','manual',false,'board_repair',null,71),
 ('con_cell','connectivity','الشبكة الخلوية','ظهور الشبكة والإشارة','ركّب شريحة وتحقق من الإشارة','manual',false,'board_repair',null,72),
 ('con_sim','connectivity','قارئ الشريحة / eSIM','قراءة الشريحة','ركّب شريحة أو تحقق من eSIM','manual',false,'other',null,73),
 ('con_call','connectivity','المكالمات','إجراء واستقبال مكالمة','اتصل برقم واستقبل اتصالاً','manual',false,'board_repair',null,74),
 ('con_gps','connectivity','GPS','تحديد الموقع','صفحة الفحص تطلب الموقع الحالي','interactive',false,'board_repair',null,75),
 ('con_nfc','connectivity','NFC','قراءة بطاقة أو الدفع','قرّب بطاقة NFC أو جرّب Wallet','manual',false,'board_repair',null,76),
 ('btn_power','buttons','زر التشغيل','قفل وتشغيل الشاشة','اضغط الزر الجانبي','manual',false,'buttons',null,80),
 ('btn_volup','buttons','رفع الصوت','رفع مستوى الصوت','اضغط زر رفع الصوت','manual',false,'buttons',null,81),
 ('btn_voldown','buttons','خفض الصوت','خفض مستوى الصوت','اضغط زر خفض الصوت','manual',false,'buttons',null,82),
 ('btn_mute','buttons','زر الصامت','التبديل بين الصامت والرنين','حرّك زر الصامت (للموديلات التي فيها)','manual',false,'buttons',null,83),
 ('btn_action','buttons','زر الإجراءات','Action Button','اضغط مطولاً (iPhone 15 Pro وأحدث)','manual',false,'buttons','iPhone16',84),
 ('port_charge','buttons','منفذ الشحن','سلامة المنفذ ونظافته','افحص المنفذ بالإضاءة ووصّل الكيبل','manual',false,'charging_port',null,85),
 ('chg_wired','buttons','الشحن السلكي','الشحن عبر الكيبل','وصّل كيبل أصلي','manual',false,'charging_port',null,86),
 ('chg_wireless','buttons','الشحن اللاسلكي','الشحن على قاعدة لاسلكية','ضع الجهاز على شاحن لاسلكي','manual',false,'other',null,87)
on conflict (code) do update set section=excluded.section, name_ar=excluded.name_ar, desc_ar=excluded.desc_ar,
  how_ar=excluded.how_ar, method=excluded.method, critical=excluded.critical, part=excluded.part,
  min_product=excluded.min_product, sort=excluded.sort;
