-- Stokmo schema and safe additive migrations for Supabase. Re-run after schema changes.
-- Owner accounts use Supabase Auth; shop passwords are stored only as bcrypt hashes.

create extension if not exists pgcrypto with schema extensions;

do $$ begin
  create type public.shop_role as enum ('owner', 'seller');
exception when duplicate_object then null;
end $$;

do $$ begin
  create type public.payment_method as enum (
    'cash', 'mtn_momo', 'moov_money', 'celtiis', 'card', 'customer_credit'
  );
exception when duplicate_object then null;
end $$;

alter type public.payment_method add value if not exists 'celtiis';

do $$ begin
  create type public.register_status as enum ('open', 'closed');
exception when duplicate_object then null;
end $$;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (id) do update
    set full_name = excluded.full_name;
  return new;
end;
$$;

do $$
begin
  if not exists (
    select 1
    from pg_trigger
    where tgname = 'on_auth_user_created'
      and tgrelid = 'auth.users'::regclass
      and not tgisinternal
  ) then
    execute 'create trigger on_auth_user_created
      after insert on auth.users
      for each row execute function public.handle_new_auth_user()';
  end if;
end;
$$;

create table if not exists public.shops (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete restrict,
  name text not null check (length(trim(name)) between 1 and 120),
  sector text not null default 'Autre commerce',
  location text not null default '',
  phone text not null default '',
  created_at timestamptz not null default now()
);

alter table public.shops
  add column if not exists location text not null default '';
alter table public.shops
  add column if not exists phone text not null default '';

create table if not exists public.shop_members (
  shop_id uuid not null references public.shops(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.shop_role not null,
  added_at timestamptz not null default now(),
  primary key (shop_id, user_id)
);

create index if not exists shop_members_user_idx
  on public.shop_members (user_id, shop_id);

create table if not exists public.shop_employee_credentials (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  username text not null unique check (
    username = lower(trim(username))
    and username ~ '^[a-z0-9][a-z0-9._-]{2,31}$'
  ),
  password_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists shop_employee_credentials_shop_idx
  on public.shop_employee_credentials (shop_id, created_at desc);

create table if not exists public.shop_employee_sessions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  employee_access_id uuid not null references public.shop_employee_credentials(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists shop_employee_sessions_access_idx
  on public.shop_employee_sessions (employee_access_id, user_id);

create table if not exists public.shop_employee_login_attempts (
  username text primary key check (username = lower(trim(username))),
  attempts integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

do $$
begin
  if to_regclass('public.shop_access_credentials') is not null then
    execute $migration$
      insert into public.shop_employee_credentials (shop_id, username, password_hash, created_at, updated_at)
      select shop_id, lower(trim(username)), password_hash, now(), updated_at
      from public.shop_access_credentials
      on conflict (username) do nothing
    $migration$;
  end if;
end;
$$;

create table if not exists public.shop_imports (
  shop_id uuid primary key references public.shops(id) on delete cascade,
  imported_by uuid not null references auth.users(id),
  imported_at timestamptz not null default now()
);

create or replace function public.is_shop_member(p_shop_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.shop_members
    where shop_id = p_shop_id and user_id = auth.uid()
  );
$$;

create or replace function public.is_shop_owner(p_shop_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.shop_members
    where shop_id = p_shop_id
      and user_id = auth.uid()
      and role = 'owner'
  );
$$;

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  code text not null,
  name text not null check (length(trim(name)) > 0),
  category text not null default '',
  price bigint not null check (price >= 0),
  stock integer not null default 0 check (stock >= 0),
  alert_threshold integer not null default 3 check (alert_threshold >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (shop_id, code),
  unique (id, shop_id)
);

alter table public.products
  add column if not exists is_active boolean not null default true;

create index if not exists products_active_shop_idx
  on public.products (shop_id, is_active);

-- Purchase prices are in a separate owner-only table, not on products.
create table if not exists public.product_costs (
  product_id uuid primary key,
  shop_id uuid not null,
  unit_cost bigint not null default 0 check (unit_cost >= 0),
  updated_at timestamptz not null default now(),
  foreign key (product_id, shop_id)
    references public.products(id, shop_id) on delete cascade
);

create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  phone text not null default '',
  created_at timestamptz not null default now(),
  unique (id, shop_id)
);

create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  phone text not null default '',
  created_at timestamptz not null default now(),
  unique (shop_id, name),
  unique (id, shop_id)
);

create table if not exists public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  supplier_id uuid not null,
  created_by uuid not null references auth.users(id),
  received_at timestamptz not null default now(),
  unique (id, shop_id),
  foreign key (supplier_id, shop_id)
    references public.suppliers(id, shop_id)
);

create table if not exists public.purchase_items (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null,
  purchase_id uuid not null,
  product_id uuid not null,
  product_code text not null,
  product_name text not null,
  quantity integer not null check (quantity > 0),
  unit_cost bigint not null check (unit_cost >= 0),
  foreign key (purchase_id, shop_id)
    references public.purchase_orders(id, shop_id) on delete cascade,
  foreign key (product_id, shop_id)
    references public.products(id, shop_id)
);

create table if not exists public.shop_receipt_counters (
  shop_id uuid not null references public.shops(id) on delete cascade,
  receipt_year integer not null,
  last_number integer not null check (last_number > 0),
  primary key (shop_id, receipt_year)
);

create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  receipt_number text not null,
  seller_id uuid not null references auth.users(id),
  seller_name text not null default '',
  customer_id uuid,
  customer_name text not null default 'Client comptoir',
  payment_method public.payment_method not null,
  subtotal bigint not null check (subtotal >= 0),
  discount bigint not null default 0 check (discount >= 0),
  total bigint not null check (total >= 0),
  amount_received bigint not null default 0 check (amount_received >= 0),
  change_given bigint not null default 0 check (change_given >= 0),
  created_at timestamptz not null default now(),
  unique (shop_id, receipt_number),
  unique (id, shop_id),
  foreign key (customer_id, shop_id)
    references public.customers(id, shop_id)
);

alter table public.sales
  add column if not exists seller_name text not null default '';
alter table public.sales
  add column if not exists idempotency_key uuid;

create unique index if not exists sales_shop_idempotency_key_idx
  on public.sales (shop_id, idempotency_key)
  where idempotency_key is not null;

update public.sales s
set seller_name = coalesce(
  (
    select credentials.username
    from public.shop_employee_sessions employee_sessions
    join public.shop_employee_credentials credentials
      on credentials.id = employee_sessions.employee_access_id
    where employee_sessions.user_id = s.seller_id
      and employee_sessions.shop_id = s.shop_id
  ),
  (select nullif(profiles.full_name, '') from public.profiles where profiles.id = s.seller_id),
  (select case when shops.owner_id = s.seller_id then 'Patron' else 'Employé' end
   from public.shops where shops.id = s.shop_id)
)
where s.seller_name = '';

create table if not exists public.sale_items (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  sale_id uuid not null,
  product_id uuid references public.products(id) on delete set null,
  product_code text not null,
  product_name text not null,
  quantity integer not null check (quantity > 0),
  unit_price bigint not null check (unit_price >= 0),
  foreign key (sale_id, shop_id)
    references public.sales(id, shop_id) on delete cascade
);

-- Cost snapshots are owner-only. Sellers can read ticket items, never margins.
create table if not exists public.sale_item_costs (
  sale_item_id uuid primary key references public.sale_items(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete cascade,
  unit_cost bigint not null default 0 check (unit_cost >= 0)
);

create table if not exists public.cash_registers (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  opened_by uuid not null references auth.users(id),
  opened_by_name text not null default '',
  opened_at timestamptz not null default now(),
  closed_by uuid references auth.users(id),
  closed_by_name text not null default '',
  closed_at timestamptz,
  opening_amount bigint not null check (opening_amount >= 0),
  counted_amount bigint check (counted_amount >= 0),
  expected_cash bigint check (expected_cash >= 0),
  difference_amount bigint,
  status public.register_status not null default 'open',
  updated_at timestamptz not null default now(),
  check (
    (status = 'open' and closed_at is null)
    or (status = 'closed' and closed_at is not null)
  )
);

alter table public.cash_registers
  add column if not exists opened_by_name text not null default '',
  add column if not exists closed_by uuid references auth.users(id),
  add column if not exists closed_by_name text not null default '',
  add column if not exists updated_at timestamptz not null default now();

create table if not exists public.cash_register_sync_state (
  shop_id uuid primary key references public.shops(id) on delete cascade,
  revision bigint not null default 0,
  updated_at timestamptz not null default now()
);

create or replace function public.bump_cash_register_sync_state()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_shop_id uuid;
begin
  if tg_op = 'DELETE' then v_shop_id := old.shop_id;
  else v_shop_id := new.shop_id;
  end if;
  insert into public.cash_register_sync_state (shop_id, revision, updated_at)
  values (v_shop_id, 1, now())
  on conflict (shop_id) do update
    set revision = cash_register_sync_state.revision + 1,
        updated_at = now();
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

drop trigger if exists cash_register_sync_state_changed on public.cash_registers;
create trigger cash_register_sync_state_changed
  after insert or update or delete on public.cash_registers
  for each row execute function public.bump_cash_register_sync_state();

create table if not exists public.subscription_plans (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  monthly_price_fcfa bigint not null default 0 check (monthly_price_fcfa >= 0),
  max_shops integer,
  max_employees_per_shop integer,
  features jsonb not null default '[]'::jsonb,
  active boolean not null default true
);

alter table public.subscription_plans
  drop constraint if exists subscription_plans_max_shops_check;
alter table public.subscription_plans
  add constraint subscription_plans_max_shops_check
  check (max_shops is null or max_shops > 0);
alter table public.subscription_plans
  alter column max_shops drop not null;
alter table public.subscription_plans
  add column if not exists max_employees_per_shop integer;
alter table public.subscription_plans
  drop constraint if exists subscription_plans_max_employees_per_shop_check;
alter table public.subscription_plans
  add constraint subscription_plans_max_employees_per_shop_check
  check (max_employees_per_shop is null or max_employees_per_shop > 0);
alter table public.subscription_plans
  drop constraint if exists subscription_plans_monthly_price_fcfa_check;
alter table public.subscription_plans
  add constraint subscription_plans_monthly_price_fcfa_check
  check (monthly_price_fcfa >= 0);

update public.subscription_plans set code = 'solo' where code = 'caisse';
update public.subscription_plans set code = 'croissance' where code = 'boutique';

insert into public.subscription_plans (
  code, name, monthly_price_fcfa, max_shops, max_employees_per_shop, features
)
values
  ('solo', 'Solo', 5000, 1, 2, '["1 boutique maximum", "Jusqu’à 2 codes employés par boutique", "Toutes les fonctionnalités Stokmo"]'::jsonb),
  ('croissance', 'Croissance', 10000, 5, null, '["Jusqu’à 5 boutiques", "Codes employés illimités par boutique", "Toutes les fonctionnalités Stokmo"]'::jsonb),
  ('reseau', 'Réseau', 20000, 10, null, '["Jusqu’à 10 boutiques", "Codes employés illimités par boutique", "Toutes les fonctionnalités Stokmo"]'::jsonb)
on conflict (code) do update
  set name = excluded.name,
      monthly_price_fcfa = excluded.monthly_price_fcfa,
      max_shops = excluded.max_shops,
      max_employees_per_shop = excluded.max_employees_per_shop,
      features = excluded.features,
      active = true;

create table if not exists public.owner_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references auth.users(id) on delete cascade,
  plan_id uuid not null references public.subscription_plans(id),
  status text not null default 'active',
  started_at timestamptz not null default now(),
  trial_started_at timestamptz,
  trial_ends_at timestamptz,
  current_period_ends_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.owner_subscriptions
  add column if not exists current_period_ends_at timestamptz;
alter table public.owner_subscriptions
  alter column status set default 'active';
alter table public.owner_subscriptions
  drop constraint if exists owner_subscriptions_status_check;
alter table public.owner_subscriptions
  add constraint owner_subscriptions_status_check
  check (status in ('trialing', 'active', 'expired', 'cancelled'));
alter table public.owner_subscriptions
  drop constraint if exists owner_subscriptions_trial_period_check;
alter table public.owner_subscriptions
  add constraint owner_subscriptions_trial_period_check
  check (
    (trial_started_at is null and trial_ends_at is null)
    or (trial_started_at is not null and trial_ends_at > trial_started_at)
  );

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  plan text not null check (plan in ('solo', 'croissance', 'reseau')),
  amount_xof bigint not null check (amount_xof > 0),
  currency text not null default 'XOF' check (currency = 'XOF'),
  provider text not null default 'geniuspay',
  provider_checkout_session_id text,
  checkout_url text,
  provider_tx_id text unique,
  provider_status text,
  manual_review_required boolean not null default false,
  status text not null default 'pending'
    check (status in ('pending', 'paid', 'failed', 'expired', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  paid_at timestamptz,
  failed_at timestamptz
);

alter table public.payments
  add column if not exists failed_at timestamptz;
alter table public.payments
  add column if not exists currency text not null default 'XOF';
alter table public.payments
  add column if not exists provider text;
alter table public.payments
  add column if not exists provider_checkout_session_id text;
alter table public.payments
  add column if not exists checkout_url text;
alter table public.payments
  add column if not exists provider_status text;
alter table public.payments
  add column if not exists manual_review_required boolean not null default false;
alter table public.payments
  add column if not exists updated_at timestamptz not null default now();

update public.payments set provider = 'legacy' where provider is null;
alter table public.payments alter column provider set default 'geniuspay';
alter table public.payments alter column provider set not null;

alter table public.payments
  drop constraint if exists payments_status_check;
alter table public.payments
  add constraint payments_status_check
  check (status in ('pending', 'paid', 'failed', 'expired', 'cancelled'));

alter table public.payments
  drop constraint if exists payments_currency_check;
alter table public.payments
  add constraint payments_currency_check check (currency = 'XOF');

update public.payments
set failed_at = created_at
where status in ('failed', 'expired') and failed_at is null;

alter table public.payments enable row level security;
revoke all on public.payments from public, anon, authenticated, service_role;

create index if not exists payments_owner_created_at_idx
  on public.payments (owner_id, created_at desc);
create unique index if not exists payments_geniuspay_checkout_session_id_idx
  on public.payments (provider_checkout_session_id)
  where provider_checkout_session_id is not null;

update public.payments
set status = 'expired',
    provider_status = coalesce(provider_status, 'LEGACY_PENDING'),
    failed_at = coalesce(failed_at, now()),
    updated_at = now()
where provider = 'legacy' and status = 'pending';

create unique index if not exists payments_one_pending_geniuspay_per_owner_idx
  on public.payments (owner_id)
  where provider = 'geniuspay' and status = 'pending';

create table if not exists public.geniuspay_payment_reviews (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.payments(id) on delete cascade unique,
  owner_id uuid not null references auth.users(id) on delete cascade,
  provider_transaction_id text not null unique,
  event_key text not null unique,
  amount_xof bigint not null check (amount_xof > 0),
  review_status text not null default 'open' check (review_status in ('open', 'resolved')),
  resolution text check (resolution in ('activated', 'refunded')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);
alter table public.geniuspay_payment_reviews enable row level security;
revoke all on public.geniuspay_payment_reviews from public, anon, authenticated, service_role;
update public.payments payment_row
set manual_review_required = true
where exists (
  select 1
  from public.geniuspay_payment_reviews review_row
  where review_row.payment_id = payment_row.id
    and review_row.review_status = 'open'
);

create table if not exists public.geniuspay_webhook_events (
  event_key text primary key,
  event_name text not null,
  transaction_id text not null,
  received_at timestamptz not null default now(),
  payment_id uuid references public.payments(id) on delete cascade
);
alter table public.geniuspay_webhook_events
  drop constraint if exists geniuspay_webhook_events_payment_id_fkey;
alter table public.geniuspay_webhook_events
  add constraint geniuspay_webhook_events_payment_id_fkey
  foreign key (payment_id) references public.payments(id) on delete cascade;
alter table public.geniuspay_webhook_events enable row level security;
revoke all on public.geniuspay_webhook_events from public, anon, authenticated, service_role;

do $$
begin
  if to_regclass('public.shop_subscriptions') is not null then
    execute 'alter table public.shop_subscriptions add column if not exists trial_started_at timestamptz';
    execute 'alter table public.shop_subscriptions add column if not exists trial_ends_at timestamptz';
    execute $migration$
      with owner_shop_counts as (
        select owner_id, count(*)::integer as shop_count, min(created_at) as first_shop_at
        from public.shops
        group by owner_id
      ),
      legacy_summary as (
        select
          shops.owner_id,
          (array_agg(
            legacy.plan_id
            order by legacy.started_at asc
          ))[1] as legacy_plan_id,
          min(coalesce(legacy.started_at, shops.created_at)) as started_at
        from public.shops shops
        join public.shop_subscriptions legacy on legacy.shop_id = shops.id
        group by shops.owner_id
      ),
      migrated as (
        select
          counts.owner_id,
          coalesce(
            legacy.legacy_plan_id,
            (select plans.id from public.subscription_plans plans where plans.code = 'reseau' and plans.active)
          ) as plan_id,
          'active' as status,
          coalesce(legacy.started_at, counts.first_shop_at) as started_at,
          null::timestamptz as trial_started_at,
          null::timestamptz as trial_ends_at
        from owner_shop_counts counts
        left join legacy_summary legacy on legacy.owner_id = counts.owner_id
      )
      insert into public.owner_subscriptions (
        owner_id, plan_id, status, started_at, trial_started_at, trial_ends_at
      )
      select owner_id, plan_id, status, started_at, trial_started_at, trial_ends_at
      from migrated
      where plan_id is not null
      on conflict (owner_id) do nothing
    $migration$;
    if to_regclass('public.legacy_shop_subscriptions') is null then
      execute 'alter table public.shop_subscriptions rename to legacy_shop_subscriptions';
      execute 'revoke all on public.legacy_shop_subscriptions from anon, authenticated';
    else
      raise exception 'La migration des abonnements est bloquée : shop_subscriptions et legacy_shop_subscriptions existent toutes les deux.';
    end if;
  end if;
end;
$$;

with owner_shop_counts as (
  select owner_id, min(created_at) as first_shop_at
  from public.shops
  group by owner_id
)
insert into public.owner_subscriptions (
  owner_id, plan_id, status, started_at, trial_started_at, trial_ends_at
)
select
  counts.owner_id,
  plans.id,
  'active',
  counts.first_shop_at,
  null,
  null
from owner_shop_counts counts
join public.subscription_plans plans
  on plans.code = 'croissance'
where not exists (
  select 1 from public.owner_subscriptions subscriptions
  where subscriptions.owner_id = counts.owner_id
)
on conflict (owner_id) do nothing;

update public.subscription_plans
set monthly_price_fcfa = case code
      when 'solo' then 5000
      when 'croissance' then 10000
      when 'reseau' then 20000
      else monthly_price_fcfa
    end,
    max_shops = case code
      when 'solo' then 1
      when 'croissance' then 5
      when 'reseau' then 10
      else max_shops
    end,
    max_employees_per_shop = case code
      when 'solo' then 2
      when 'croissance' then null
      when 'reseau' then null
      else max_employees_per_shop
    end,
    features = case code
      when 'solo' then '["1 boutique maximum", "Jusqu’à 2 codes employés par boutique", "Toutes les fonctionnalités Stokmo"]'::jsonb
      when 'croissance' then '["Jusqu’à 5 boutiques", "Codes employés illimités par boutique", "Toutes les fonctionnalités Stokmo"]'::jsonb
      when 'reseau' then '["Jusqu’à 10 boutiques", "Codes employés illimités par boutique", "Toutes les fonctionnalités Stokmo"]'::jsonb
      else features
    end,
    active = true;

with first_owner_shop as (
  select owner_id, min(created_at) as first_shop_at
  from public.shops
  group by owner_id
)
update public.owner_subscriptions subscriptions
set trial_started_at = first_owner_shop.first_shop_at,
    trial_ends_at = first_owner_shop.first_shop_at + interval '30 days',
    status = case
      when first_owner_shop.first_shop_at + interval '30 days' > now() then 'trialing'
      else 'expired'
    end,
    current_period_ends_at = null
from first_owner_shop
where subscriptions.owner_id = first_owner_shop.owner_id
  and subscriptions.status in ('active', 'expired')
  and subscriptions.trial_started_at is null
  and subscriptions.current_period_ends_at is null;

create or replace function public.can_read_sale(p_sale_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.sales s
    where s.id = p_sale_id
      and public.is_shop_member(s.shop_id)
  );
$$;

create index if not exists products_shop_idx on public.products(shop_id);
create index if not exists sales_shop_date_idx on public.sales(shop_id, created_at desc);
create index if not exists sale_items_sale_idx on public.sale_items(sale_id);
create index if not exists purchases_shop_date_idx
  on public.purchase_orders(shop_id, received_at desc);
create unique index if not exists one_open_register_per_shop
  on public.cash_registers(shop_id) where status = 'open';

alter table public.products replica identity full;

alter table public.profiles enable row level security;
alter table public.shops enable row level security;
alter table public.shop_members enable row level security;
alter table public.shop_employee_credentials enable row level security;
alter table public.shop_employee_sessions enable row level security;
alter table public.shop_employee_login_attempts enable row level security;
alter table public.shop_imports enable row level security;
alter table public.products enable row level security;
alter table public.product_costs enable row level security;
alter table public.customers enable row level security;
alter table public.suppliers enable row level security;
alter table public.purchase_orders enable row level security;
alter table public.purchase_items enable row level security;
alter table public.shop_receipt_counters enable row level security;
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
alter table public.sale_item_costs enable row level security;
alter table public.cash_registers enable row level security;
alter table public.cash_register_sync_state enable row level security;
alter table public.subscription_plans enable row level security;
alter table public.owner_subscriptions enable row level security;

drop policy if exists "profile_read_self" on public.profiles;
create policy "profile_read_self" on public.profiles
  for select to authenticated using (id = auth.uid());
drop policy if exists "profile_update_self" on public.profiles;
create policy "profile_update_self" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "shops_read_member" on public.shops;
create policy "shops_read_member" on public.shops
  for select to authenticated using (public.is_shop_member(id));
drop policy if exists "shops_update_owner" on public.shops;
create policy "shops_update_owner" on public.shops
  for update to authenticated using (public.is_shop_owner(id))
  with check (public.is_shop_owner(id));

drop policy if exists "members_read_self_or_owner" on public.shop_members;
create policy "members_read_self_or_owner" on public.shop_members
  for select to authenticated
  using (user_id = auth.uid() or public.is_shop_owner(shop_id));
drop policy if exists "owners_add_sellers" on public.shop_members;
drop policy if exists "owners_remove_sellers" on public.shop_members;

delete from public.shop_members members
where members.role = 'seller'
  and not exists (
    select 1
    from public.shop_employee_sessions employee_sessions
    where employee_sessions.user_id = members.user_id
      and employee_sessions.shop_id = members.shop_id
  );

do $$
begin
  if to_regclass('public.shop_invitations') is not null then
    execute 'drop policy if exists "owners_read_shop_invitations" on public.shop_invitations';
    execute 'drop policy if exists "owners_delete_shop_invitations" on public.shop_invitations';
  end if;
end;
$$;

drop policy if exists "products_read_member" on public.products;
create policy "products_read_member" on public.products
  for select to authenticated using (public.is_shop_member(shop_id));
drop policy if exists "products_insert_owner" on public.products;
create policy "products_insert_owner" on public.products
  for insert to authenticated with check (public.is_shop_owner(shop_id));
drop policy if exists "products_update_owner" on public.products;
create policy "products_update_owner" on public.products
  for update to authenticated using (public.is_shop_owner(shop_id))
  with check (public.is_shop_owner(shop_id));
drop policy if exists "products_delete_owner" on public.products;

drop policy if exists "product_costs_owner_only" on public.product_costs;
create policy "product_costs_owner_only" on public.product_costs
  for all to authenticated
  using (public.is_shop_owner(shop_id))
  with check (public.is_shop_owner(shop_id));

drop policy if exists "customers_read_member" on public.customers;
create policy "customers_read_member" on public.customers
  for select to authenticated using (public.is_shop_member(shop_id));
drop policy if exists "customers_add_member" on public.customers;
create policy "customers_add_member" on public.customers
  for insert to authenticated with check (public.is_shop_member(shop_id));
drop policy if exists "customers_update_member" on public.customers;
create policy "customers_update_member" on public.customers
  for update to authenticated using (public.is_shop_member(shop_id))
  with check (public.is_shop_member(shop_id));

drop policy if exists "suppliers_owner_only" on public.suppliers;
create policy "suppliers_owner_only" on public.suppliers
  for all to authenticated
  using (public.is_shop_owner(shop_id))
  with check (public.is_shop_owner(shop_id));
drop policy if exists "purchase_orders_owner_only" on public.purchase_orders;
create policy "purchase_orders_owner_only" on public.purchase_orders
  for all to authenticated
  using (public.is_shop_owner(shop_id))
  with check (public.is_shop_owner(shop_id));
drop policy if exists "purchase_items_owner_only" on public.purchase_items;
create policy "purchase_items_owner_only" on public.purchase_items
  for all to authenticated
  using (public.is_shop_owner(shop_id))
  with check (public.is_shop_owner(shop_id));

drop policy if exists "sales_read_owner_or_seller" on public.sales;
drop policy if exists "sales_read_member" on public.sales;
create policy "sales_read_member" on public.sales
  for select to authenticated
  using (public.is_shop_member(shop_id));
drop policy if exists "sale_items_read_owner_or_seller" on public.sale_items;
create policy "sale_items_read_owner_or_seller" on public.sale_items
  for select to authenticated using (public.can_read_sale(sale_id));
drop policy if exists "sale_item_costs_owner_only" on public.sale_item_costs;
create policy "sale_item_costs_owner_only" on public.sale_item_costs
  for select to authenticated using (public.is_shop_owner(shop_id));

drop policy if exists "cash_registers_owner_only" on public.cash_registers;
drop policy if exists "cash_registers_read_owner_or_open_member" on public.cash_registers;
create policy "cash_registers_read_owner_or_open_member" on public.cash_registers
  for select to authenticated
  using (
    public.is_shop_owner(shop_id)
    or (status = 'open' and public.is_shop_member(shop_id))
  );
drop policy if exists "cash_register_sync_state_read_member" on public.cash_register_sync_state;
create policy "cash_register_sync_state_read_member" on public.cash_register_sync_state
  for select to authenticated using (public.is_shop_member(shop_id));
drop policy if exists "subscription_plans_read_active" on public.subscription_plans;
create policy "subscription_plans_read_active" on public.subscription_plans
  for select to authenticated using (active);
drop policy if exists "subscriptions_read_owner" on public.owner_subscriptions;
drop policy if exists "owner_subscriptions_read_owner" on public.owner_subscriptions;
create policy "owner_subscriptions_read_owner" on public.owner_subscriptions
  for select to authenticated using (owner_id = auth.uid());
drop policy if exists "payments_read_owner" on public.payments;
create policy "payments_read_owner" on public.payments
  for select to authenticated using (owner_id = auth.uid() and provider in ('saspay', 'geniuspay'));

drop function if exists public.get_owner_subscription();
create or replace function public.owner_subscription_is_current(p_owner_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.owner_subscriptions subscriptions
    where subscriptions.owner_id = p_owner_id
      and (
        (subscriptions.status = 'trialing' and subscriptions.trial_ends_at > now())
        or (subscriptions.status = 'active' and subscriptions.current_period_ends_at > now())
      )
  );
$$;

create or replace function public.enforce_current_owner_subscription()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_new jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  v_old jsonb := case when tg_op = 'INSERT' then '{}'::jsonb else to_jsonb(old) end;
  v_shop_id uuid;
  v_owner_id uuid;
begin
  if tg_table_name = 'shops' then
    v_owner_id := coalesce(nullif(v_new ->> 'owner_id', '')::uuid, nullif(v_old ->> 'owner_id', '')::uuid);
  else
    v_shop_id := coalesce(nullif(v_new ->> 'shop_id', '')::uuid, nullif(v_old ->> 'shop_id', '')::uuid);
    select shops.owner_id into v_owner_id
    from public.shops
    where shops.id = v_shop_id;
  end if;

  if v_owner_id is not null and not public.owner_subscription_is_current(v_owner_id) then
    raise exception 'Votre période d’essai ou votre abonnement est terminé. Votre espace est en lecture seule. Choisissez une formule pour rétablir les modifications.';
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'shops', 'products', 'product_costs', 'customers', 'suppliers',
    'purchase_orders', 'purchase_items', 'shop_receipt_counters', 'sales',
    'sale_items', 'sale_item_costs', 'cash_registers',
    'cash_register_sync_state', 'shop_employee_credentials', 'shop_imports'
  ]
  loop
    if to_regclass(format('public.%I', v_table)) is not null then
      execute format('drop trigger if exists require_current_subscription on public.%I', v_table);
      execute format(
        'create trigger require_current_subscription before insert or update or delete on public.%I for each row execute function public.enforce_current_owner_subscription()',
        v_table
      );
    end if;
  end loop;
end;
$$;

drop function if exists public.begin_geniuspay_payment(uuid, text);
create or replace function public.geniuspay_payment_exists(p_payment_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.payments
    where id = p_payment_id and provider = 'geniuspay'
  );
$$;

create function public.begin_geniuspay_payment(p_owner_id uuid, p_plan_code text)
returns table (
  payment_id uuid,
  amount_xof bigint,
  currency text,
  status text,
  checkout_url text,
  plan_code text,
  checkout_needed boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid := p_owner_id;
  v_plan public.subscription_plans%rowtype;
  v_payment public.payments%rowtype;
  v_period_end timestamptz;
begin
  if v_owner_id is null then
    raise exception 'Le compte patron est invalide.';
  end if;
  if p_plan_code not in ('solo', 'croissance', 'reseau') then
    raise exception 'La formule sélectionnée n’est pas valide.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('stokmo-owner:' || v_owner_id::text, 0));
  select * into v_plan
  from public.subscription_plans
  where code = p_plan_code and active;
  if not found then
    raise exception 'Cette formule n’est pas disponible.';
  end if;
  if exists (
    select 1
    from public.geniuspay_payment_reviews reviews
    where reviews.owner_id = v_owner_id
      and reviews.review_status = 'open'
  ) then
    raise exception 'STOKMO_PAYMENT_REVIEW_REQUIRED: Un paiement doit être vérifié avant de lancer un nouvel achat.';
  end if;

  update public.payments as payment_row
  set status = 'cancelled',
      provider_status = 'NOT_CONFIRMED_15_MIN',
      failed_at = now(),
      updated_at = now()
  where payment_row.owner_id = v_owner_id
    and payment_row.provider = 'geniuspay'
    and payment_row.status = 'pending'
    and payment_row.created_at <= now() - interval '15 minutes';

  select case
           when subscriptions.status = 'trialing' then subscriptions.trial_ends_at
           when subscriptions.status = 'active' then subscriptions.current_period_ends_at
         end
    into v_period_end
  from public.owner_subscriptions subscriptions
  where subscriptions.owner_id = v_owner_id
    and (
      (subscriptions.status = 'trialing' and subscriptions.trial_ends_at > now())
      or (subscriptions.status = 'active' and subscriptions.current_period_ends_at > now())
    )
  for update;

  if v_period_end > now() + interval '7 days' then
    raise exception 'STOKMO_RENEWAL_TOO_EARLY: Le renouvellement sera disponible dans les 7 derniers jours de votre période.';
  end if;

  select * into v_payment
  from public.payments as payment_row
  where payment_row.owner_id = v_owner_id
    and payment_row.provider = 'geniuspay'
    and payment_row.status = 'pending'
  for update of payment_row;
  if found then
    if v_payment.plan <> p_plan_code then
      raise exception 'Un paiement est déjà en cours. Reprenez-le ou attendez sa confirmation avant de choisir une autre formule.';
    end if;
    return query select v_payment.id, v_payment.amount_xof, v_payment.currency,
                        v_payment.status, v_payment.checkout_url, v_payment.plan,
                        v_payment.checkout_url is null;
    return;
  end if;

  insert into public.payments (owner_id, plan, amount_xof, currency, provider)
  values (v_owner_id, v_plan.code, v_plan.monthly_price_fcfa, 'XOF', 'geniuspay')
  returning * into v_payment;

  return query select v_payment.id, v_payment.amount_xof, v_payment.currency,
                      v_payment.status, v_payment.checkout_url, v_payment.plan, true;
end;
$$;

create or replace function public.set_geniuspay_checkout_session(
  p_payment_id uuid,
  p_session_id text,
  p_checkout_url text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment public.payments%rowtype;
begin
  if p_session_id is null or length(trim(p_session_id)) not between 1 and 200
     or p_checkout_url is null or p_checkout_url !~ '^https://[^[:space:]]+$' then
    raise exception 'La réponse de paiement GeniusPay est invalide.';
  end if;
  select * into v_payment
  from public.payments
  where id = p_payment_id and provider = 'geniuspay'
  for update;
  if not found or v_payment.status not in ('pending', 'paid') then
    raise exception 'Ce paiement n’est plus en attente.';
  end if;
  if v_payment.status = 'paid' and v_payment.provider_tx_id is distinct from p_session_id then
    raise exception 'La transaction GeniusPay ne correspond pas au paiement confirmé.';
  end if;
  if v_payment.created_at <= now() - interval '15 minutes' then
    update public.payments
    set status = 'cancelled',
        provider_status = 'NOT_CONFIRMED_15_MIN',
        failed_at = now(),
        updated_at = now()
    where id = p_payment_id;
    return false;
  end if;
  if v_payment.provider_checkout_session_id is not null then
    if v_payment.provider_checkout_session_id <> p_session_id or v_payment.checkout_url <> p_checkout_url then
      raise exception 'Une session de paiement existe déjà pour cette demande.';
    end if;
    return true;
  end if;
  update public.payments
  set provider_checkout_session_id = p_session_id,
      checkout_url = p_checkout_url,
      updated_at = now()
  where id = p_payment_id;
  return true;
end;
$$;

create or replace function public.fail_geniuspay_checkout(
  p_payment_id uuid,
  p_provider_status text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.payments
  set status = 'failed',
      provider_status = left(coalesce(p_provider_status, 'CHECKOUT_REJECTED'), 100),
      failed_at = now(),
      updated_at = now()
  where id = p_payment_id and provider = 'geniuspay' and status = 'pending';
end;
$$;

create or replace function public.expire_owner_pending_geniuspay_payments()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid := auth.uid();
begin
  if v_owner_id is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Connectez-vous avec un compte gérant pour actualiser vos paiements.';
  end if;

  update public.payments
  set status = 'cancelled',
      provider_status = 'NOT_CONFIRMED_15_MIN',
      failed_at = now(),
      updated_at = now()
  where owner_id = v_owner_id
    and provider = 'geniuspay'
    and status = 'pending'
    and created_at <= now() - interval '15 minutes';
end;
$$;

create or replace function public.process_geniuspay_webhook(
  p_payment_id uuid,
  p_event_key text,
  p_event_name text,
  p_transaction_id text,
  p_amount_xof bigint,
  p_currency text,
  p_provider_status text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment public.payments%rowtype;
begin
  if p_payment_id is null
     or p_event_key is null or length(p_event_key) not between 1 and 250
     or p_transaction_id is null or length(p_transaction_id) not between 1 and 200
     or p_event_name is null
     or p_event_name not in ('transaction.completed', 'transaction.failed', 'transaction.cancelled')
     or p_currency is distinct from 'XOF' or p_amount_xof is null or p_amount_xof <= 0 then
    raise exception 'Les informations de paiement GeniusPay sont invalides.';
  end if;

  select * into v_payment
  from public.payments
  where id = p_payment_id and provider = 'geniuspay'
  for update;
  if not found then
    raise exception 'Aucun paiement Stokmo ne correspond à cette transaction GeniusPay.';
  end if;
  if v_payment.amount_xof <> p_amount_xof or v_payment.currency <> p_currency then
    raise exception 'Le montant ou la devise de la transaction GeniusPay ne correspond pas au paiement attendu.';
  end if;
  if v_payment.provider_checkout_session_id is not null
     and v_payment.provider_checkout_session_id <> p_transaction_id then
    raise exception 'La transaction GeniusPay ne correspond pas à la session enregistrée.';
  end if;
  if v_payment.plan not in ('solo', 'croissance', 'reseau')
     or v_payment.amount_xof <> (
       case v_payment.plan
         when 'solo' then 5000
         when 'croissance' then 10000
         when 'reseau' then 20000
       end
     ) then
    raise exception 'Le montant enregistré ne correspond pas au tarif de la formule Stokmo.';
  end if;
  if p_event_name = 'transaction.completed'
     and exists (
       select 1
       from public.payments other_payment
       where other_payment.provider_tx_id = p_transaction_id
         and other_payment.id <> v_payment.id
     ) then
    raise exception 'La transaction GeniusPay est déjà associée à un autre paiement.';
  end if;
  if p_event_name = 'transaction.completed'
     and v_payment.provider_tx_id is not null
     and v_payment.provider_tx_id <> p_transaction_id then
    raise exception 'Le paiement est déjà associé à une autre transaction GeniusPay.';
  end if;

  insert into public.geniuspay_webhook_events (
    event_key, event_name, transaction_id, payment_id
  )
  values (p_event_key, p_event_name, p_transaction_id, v_payment.id)
  on conflict (event_key) do nothing;
  if not found then
    return false;
  end if;

  if v_payment.status = 'paid' then
    return false;
  end if;

  if v_payment.created_at <= now() - interval '15 minutes' then
    update public.payments
    set status = 'cancelled',
        provider_tx_id = case when p_event_name = 'transaction.completed' then p_transaction_id else provider_tx_id end,
        provider_status = case
          when p_event_name = 'transaction.completed' then 'LATE_VERIFIED_SUCCESS_REVIEW'
          else 'NOT_CONFIRMED_15_MIN'
        end,
        manual_review_required = case
          when p_event_name = 'transaction.completed' then true
          else manual_review_required
        end,
        failed_at = coalesce(failed_at, now()),
        updated_at = now()
    where id = v_payment.id;
    if p_event_name = 'transaction.completed' then
      insert into public.geniuspay_payment_reviews (
        payment_id, owner_id, provider_transaction_id, event_key, amount_xof
      )
      values (
        v_payment.id, v_payment.owner_id, p_transaction_id, p_event_key, p_amount_xof
      )
      on conflict (payment_id) do nothing;
    end if;
    return false;
  end if;

  if p_event_name = 'transaction.completed' then
    if v_payment.status not in ('pending', 'failed', 'cancelled') then
      return false;
    end if;
    perform pg_advisory_xact_lock(hashtextextended('stokmo-owner:' || v_payment.owner_id::text, 0));

    update public.payments
    set status = 'paid',
        provider_tx_id = p_transaction_id,
        provider_status = left(coalesce(p_provider_status, 'SUCCESS'), 100),
        paid_at = now(),
        failed_at = null,
        updated_at = now()
    where id = v_payment.id;

    update public.owner_subscriptions subscriptions
    set plan_id = plans.id,
        status = 'active',
        started_at = now(),
        trial_started_at = null,
        trial_ends_at = null,
        current_period_ends_at = greatest(
          coalesce(subscriptions.current_period_ends_at, subscriptions.trial_ends_at, now()),
          now()
        ) + interval '30 days'
    from public.subscription_plans plans
    where subscriptions.owner_id = v_payment.owner_id
      and plans.code = v_payment.plan;

    if not found then
      insert into public.owner_subscriptions (
        owner_id, plan_id, status, started_at, current_period_ends_at
      )
      select v_payment.owner_id, plans.id, 'active', now(), now() + interval '30 days'
      from public.subscription_plans plans
      where plans.code = v_payment.plan and plans.active
      on conflict (owner_id) do nothing;
      if not found then
        raise exception 'La souscription du compte n’a pas pu être activée.';
      end if;
    end if;
  else
    if v_payment.status <> 'pending' then
      return false;
    end if;
    update public.payments
    set status = case when p_event_name = 'transaction.cancelled' then 'cancelled' else 'failed' end,
        provider_status = left(coalesce(p_provider_status, p_event_name), 100),
        failed_at = now(),
        updated_at = now()
    where id = v_payment.id;
  end if;
  return true;
end;
$$;

create or replace function public.resolve_late_geniuspay_payment(
  p_payment_id uuid,
  p_resolution text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment public.payments%rowtype;
  v_review public.geniuspay_payment_reviews%rowtype;
begin
  if p_payment_id is null or p_resolution is null or p_resolution not in ('activated', 'refunded') then
    raise exception 'La résolution du paiement est invalide.';
  end if;

  select * into v_payment
  from public.payments
  where id = p_payment_id
    and provider = 'geniuspay'
    and status = 'cancelled'
    and provider_status = 'LATE_VERIFIED_SUCCESS_REVIEW'
  for update;
  if not found then
    raise exception 'Aucun paiement tardif à vérifier ne correspond à cette demande.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('stokmo-owner:' || v_payment.owner_id::text, 0));
  select * into v_review
  from public.geniuspay_payment_reviews
  where payment_id = p_payment_id and review_status = 'open'
  for update;
  if not found then
    raise exception 'La vérification de ce paiement est déjà terminée.';
  end if;
  if v_review.provider_transaction_id is distinct from v_payment.provider_tx_id
     or v_review.amount_xof <> v_payment.amount_xof then
    raise exception 'Les informations du paiement à vérifier ne correspondent plus.';
  end if;

  if p_resolution = 'activated' then
    update public.payments
    set status = 'paid',
        provider_status = 'LATE_VERIFIED_SUCCESS_ACTIVATED',
        manual_review_required = false,
        paid_at = now(),
        failed_at = null,
        updated_at = now()
    where id = p_payment_id;

    update public.owner_subscriptions subscriptions
    set plan_id = plans.id,
        status = 'active',
        started_at = now(),
        trial_started_at = null,
        trial_ends_at = null,
        current_period_ends_at = greatest(
          coalesce(subscriptions.current_period_ends_at, subscriptions.trial_ends_at, now()),
          now()
        ) + interval '30 days'
    from public.subscription_plans plans
    where subscriptions.owner_id = v_payment.owner_id
      and plans.code = v_payment.plan;

    if not found then
      insert into public.owner_subscriptions (
        owner_id, plan_id, status, started_at, current_period_ends_at
      )
      select v_payment.owner_id, plans.id, 'active', now(), now() + interval '30 days'
      from public.subscription_plans plans
      where plans.code = v_payment.plan and plans.active
      on conflict (owner_id) do nothing;
      if not found then
        raise exception 'La souscription du compte n’a pas pu être activée.';
      end if;
    end if;
  else
    update public.payments
    set provider_status = 'LATE_VERIFIED_SUCCESS_REFUNDED',
        manual_review_required = false,
        updated_at = now()
    where id = p_payment_id;
  end if;

  update public.geniuspay_payment_reviews
  set review_status = 'resolved',
      resolution = p_resolution,
      reviewed_at = now()
  where id = v_review.id;
end;
$$;

create or replace function public.get_owner_subscription()
returns table (
  plan_code text,
  plan_name text,
  monthly_price_xof bigint,
  status text,
  trial_started_at timestamptz,
  trial_ends_at timestamptz,
  current_period_ends_at timestamptz,
  days_remaining integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Connectez-vous avec un compte patron pour consulter la formule.';
  end if;

  return query
  select plans.code,
         plans.name,
         plans.monthly_price_fcfa,
         case
           when subscriptions.status = 'trialing' and (subscriptions.trial_ends_at is null or subscriptions.trial_ends_at <= now()) then 'expired'
           when subscriptions.status = 'active' and (subscriptions.current_period_ends_at is null or subscriptions.current_period_ends_at <= now()) then 'expired'
           else subscriptions.status
         end,
         subscriptions.trial_started_at,
         subscriptions.trial_ends_at,
         subscriptions.current_period_ends_at,
         case
           when subscriptions.status = 'trialing' then greatest(0, coalesce(ceil(extract(epoch from (subscriptions.trial_ends_at - now())) / 86400)::integer, 0))
           when subscriptions.status = 'active' then greatest(0, coalesce(ceil(extract(epoch from (subscriptions.current_period_ends_at - now())) / 86400)::integer, 0))
           else 0
         end
  from public.owner_subscriptions subscriptions
  join public.subscription_plans plans on plans.id = subscriptions.plan_id
  where subscriptions.owner_id = v_user_id;
end;
$$;

drop function if exists public.create_shop(text, text, text, text, text);
drop function if exists public.create_shop(text, text, text);
drop function if exists public.create_shop(text, text, text, text);

create or replace function public.create_shop(
  p_name text,
  p_sector text,
  p_plan_code text default 'croissance',
  p_location text default '',
  p_phone text default ''
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_shop_id uuid;
  v_plan_id uuid;
  v_first_shop_at timestamptz;
  v_max_shops integer;
  v_shop_count integer;
begin
  if v_user_id is null then
    raise exception 'Connectez-vous avant de créer une boutique.';
  end if;
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Seul le patron peut créer une boutique.';
  end if;
  if exists (
    select 1 from public.shop_members
    where user_id = v_user_id and role = 'seller'
  ) and not exists (
    select 1 from public.shops where owner_id = v_user_id
  ) then
    raise exception 'Un compte employé ne peut pas créer de boutique.';
  end if;
  if p_name is null or length(trim(p_name)) not between 1 and 120 then
    raise exception 'Le nom de la boutique doit contenir entre 1 et 120 caractères.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('stokmo-owner:' || v_user_id::text, 0));

  select subscriptions.plan_id
    into v_plan_id
    from public.owner_subscriptions subscriptions
    where subscriptions.owner_id = v_user_id
    for update;

  if not found then
    select id into v_plan_id
      from public.subscription_plans
      where code = coalesce(nullif(trim(p_plan_code), ''), 'croissance')
        and active;
    if not found then
      raise exception 'La formule sélectionnée n’est pas disponible.';
    end if;
    select min(created_at) into v_first_shop_at
    from public.shops
    where owner_id = v_user_id;
    insert into public.owner_subscriptions (
      owner_id, plan_id, status, started_at, trial_started_at, trial_ends_at
    )
    values (
      v_user_id,
      v_plan_id,
      case when v_first_shop_at is null or v_first_shop_at + interval '30 days' > now() then 'trialing' else 'expired' end,
      coalesce(v_first_shop_at, clock_timestamp()),
      coalesce(v_first_shop_at, clock_timestamp()),
      coalesce(v_first_shop_at, clock_timestamp()) + interval '30 days'
    );
  elsif not public.owner_subscription_is_current(v_user_id) then
    raise exception 'STOKMO_SUBSCRIPTION_EXPIRED: Votre abonnement est terminé. Choisissez une formule pour rétablir la création de boutiques.';
  end if;

  select max_shops into v_max_shops
  from public.subscription_plans
  where id = v_plan_id;

  select count(*) into v_shop_count
  from public.shops
  where owner_id = v_user_id;
  if v_max_shops is not null and v_shop_count >= v_max_shops then
    raise exception 'STOKMO_QUOTA_SHOPS_EXCEEDED: La formule actuelle permet au maximum % boutique(s).', v_max_shops;
  end if;

  insert into public.shops (owner_id, name, sector, location, phone)
  values (
    v_user_id,
    trim(p_name),
    coalesce(nullif(trim(p_sector), ''), 'Autre commerce'),
    coalesce(nullif(trim(p_location), ''), ''),
    coalesce(nullif(trim(p_phone), ''), '')
  )
  returning id into v_shop_id;

  insert into public.shop_members (shop_id, user_id, role)
  values (v_shop_id, v_user_id, 'owner');

  return v_shop_id;
end;
$$;

drop function if exists public.create_shop_invitation(uuid, text, text);
drop function if exists public.accept_shop_invitation(text);
drop function if exists public.set_shop_employee_credentials(uuid, text, text);
drop function if exists public.get_shop_employee_username(uuid);
drop function if exists public.authenticate_shop_employee(text, text);
drop table if exists public.shop_invitations;
drop table if exists public.shop_access_credentials;
drop table if exists public.shop_access_login_attempts;

create or replace function public.create_shop_employee_access(
  p_shop_id uuid,
  p_username text,
  p_password text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_username text;
  v_access_id uuid;
  v_owner_id uuid;
  v_max_employees integer;
  v_employee_count integer;
begin
  if auth.uid() is null or not public.is_shop_owner(p_shop_id) then
    raise exception 'Seul le patron peut gérer les accès de cette boutique.';
  end if;
  select owner_id into v_owner_id from public.shops where id = p_shop_id;
  if not found then
    raise exception 'Cette boutique n’existe plus.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('stokmo-owner:' || v_owner_id::text, 0));

  v_username := lower(trim(coalesce(p_username, '')));
  if v_username !~ '^[a-z0-9][a-z0-9._-]{2,31}$' then
    raise exception 'L’identifiant doit contenir 3 à 32 lettres, chiffres, points, tirets ou tirets bas.';
  end if;
  if p_password is null or char_length(p_password) < 10 or char_length(p_password) > 128 then
    raise exception 'Le mot de passe doit contenir entre 10 et 128 caractères.';
  end if;

  select plans.max_employees_per_shop into v_max_employees
  from public.owner_subscriptions subscriptions
  join public.subscription_plans plans on plans.id = subscriptions.plan_id
  where subscriptions.owner_id = v_owner_id;
  if not found then
    raise exception 'La formule de cette boutique n’a pas pu être déterminée. Contactez l’assistance.';
  end if;

  if v_max_employees is not null then
    select count(*) into v_employee_count
    from public.shop_employee_credentials
    where shop_id = p_shop_id;
    if v_employee_count >= v_max_employees then
      raise exception 'STOKMO_QUOTA_STAFF_EXCEEDED: La limite de % codes employés par boutique est atteinte.', v_max_employees;
    end if;
  end if;

  begin
    insert into public.shop_employee_credentials (shop_id, username, password_hash)
    values (
      p_shop_id,
      v_username,
      extensions.crypt(encode(extensions.digest(p_password, 'sha256'), 'hex'), extensions.gen_salt('bf', 12))
    )
    returning id into v_access_id;
  exception when unique_violation then
    raise exception 'Cet identifiant est déjà utilisé par une autre boutique.';
  end;

  return v_access_id;
end;
$$;

create or replace function public.list_shop_employee_accesses(p_shop_id uuid)
returns table (
  id uuid,
  shop_id uuid,
  username text,
  shop_name text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_shop_owner(p_shop_id) then
    raise exception 'Seul le patron peut consulter les accès de cette boutique.';
  end if;
  return query
    select credentials.id, credentials.shop_id, credentials.username,
           shops.name, credentials.created_at
    from public.shop_employee_credentials credentials
    join public.shops shops on shops.id = credentials.shop_id
    where credentials.shop_id = p_shop_id
    order by credentials.created_at desc, credentials.username;
end;
$$;

create or replace function public.get_current_shop_employee_username()
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) is not true then
    raise exception 'Cette information est réservée à l’accès employé.';
  end if;
  return (
    select credentials.username
    from public.shop_employee_sessions employee_sessions
    join public.shop_employee_credentials credentials
      on credentials.id = employee_sessions.employee_access_id
    where employee_sessions.user_id = auth.uid()
  );
end;
$$;

create or replace function public.revoke_shop_employee_access(p_access_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_shop_id uuid;
  v_username text;
begin
  select shop_id, username into v_shop_id, v_username
    from public.shop_employee_credentials
    where id = p_access_id
    for update;
  if not found then
    raise exception 'Cet accès employé n’existe plus.';
  end if;
  if auth.uid() is null or not public.is_shop_owner(v_shop_id) then
    raise exception 'Seul le patron peut révoquer cet accès.';
  end if;

  delete from public.shop_members members
    using public.shop_employee_sessions employee_sessions
    where employee_sessions.employee_access_id = p_access_id
      and employee_sessions.user_id = members.user_id
      and members.shop_id = v_shop_id
      and members.role = 'seller';
  delete from public.shop_employee_credentials where id = p_access_id;
  delete from public.shop_employee_login_attempts where username = v_username;
end;
$$;

create or replace function public.reset_shop_employee_password(
  p_access_id uuid,
  p_password text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_shop_id uuid;
  v_username text;
begin
  if auth.uid() is null then
    raise exception 'Seul le patron peut modifier un mot de passe employé.';
  end if;
  if p_password is null or char_length(p_password) < 10 or char_length(p_password) > 128 then
    raise exception 'Le mot de passe doit contenir entre 10 et 128 caractères.';
  end if;

  select credentials.shop_id, credentials.username
    into v_shop_id, v_username
    from public.shop_employee_credentials credentials
    where credentials.id = p_access_id
    for update;
  if not found then
    raise exception 'Cet accès employé n’existe plus.';
  end if;
  if not public.is_shop_owner(v_shop_id) then
    raise exception 'Seul le patron de cette boutique peut modifier ce mot de passe.';
  end if;

  update public.shop_employee_credentials
    set password_hash = extensions.crypt(
          encode(extensions.digest(p_password, 'sha256'), 'hex'),
          extensions.gen_salt('bf', 12)
        ),
        updated_at = now()
    where id = p_access_id;

  delete from public.shop_members members
    using public.shop_employee_sessions employee_sessions
    where employee_sessions.employee_access_id = p_access_id
      and employee_sessions.user_id = members.user_id
      and members.shop_id = v_shop_id
      and members.role = 'seller';
  delete from public.shop_employee_sessions
    where employee_access_id = p_access_id;
  delete from public.shop_employee_login_attempts
    where username = v_username;
end;
$$;

create or replace function public.authenticate_shop_employee(
  p_username text,
  p_password text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_username text;
  v_attempts integer;
  v_access_id uuid;
  v_shop_id uuid;
  v_locked_until timestamptz;
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) is not true then
    raise exception 'Utilisez le formulaire Accès employé pour vous connecter.';
  end if;
  if p_username is null or p_password is null then
    raise exception 'Identifiant ou mot de passe invalide.';
  end if;

  v_username := lower(trim(p_username));
  if v_username !~ '^[a-z0-9][a-z0-9._-]{2,31}$' then
    return null;
  end if;

  insert into public.shop_employee_login_attempts (username, attempts)
  values (v_username, 0)
  on conflict (username) do nothing;
  select attempts, locked_until into v_attempts, v_locked_until
    from public.shop_employee_login_attempts
    where username = v_username
    for update;
  if v_locked_until is not null and v_locked_until > now() then
    return null;
  end if;
  if v_locked_until is not null and v_locked_until <= now() then
    v_attempts := 0;
  end if;

  select credentials.id, credentials.shop_id
    into v_access_id, v_shop_id
    from public.shop_employee_credentials credentials
    where credentials.username = v_username
      and credentials.password_hash = extensions.crypt(
        encode(extensions.digest(p_password, 'sha256'), 'hex'),
        credentials.password_hash
      )
    for update;
  if v_access_id is null then
    update public.shop_employee_login_attempts
      set attempts = v_attempts + 1,
          locked_until = case
            when v_attempts + 1 >= 5 then now() + interval '15 minutes'
            else null
          end,
          updated_at = now()
      where username = v_username;
    return null;
  end if;

  delete from public.shop_employee_login_attempts where username = v_username;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 0));
  delete from public.shop_members
    where user_id = auth.uid() and role = 'seller';
  insert into public.shop_employee_sessions (user_id, employee_access_id, shop_id)
  values (auth.uid(), v_access_id, v_shop_id)
  on conflict (user_id) do update
    set employee_access_id = excluded.employee_access_id,
        shop_id = excluded.shop_id,
        created_at = now();
  insert into public.shop_members (shop_id, user_id, role)
  values (v_shop_id, auth.uid(), 'seller')
  on conflict (shop_id, user_id) do update set role = 'seller';

  return v_shop_id;
end;
$$;

create or replace function public.add_shop_product(
  p_shop_id uuid,
  p_code text,
  p_name text,
  p_category text,
  p_price bigint,
  p_unit_cost bigint,
  p_stock integer,
  p_alert_threshold integer
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_product_id uuid;
begin
  if auth.uid() is null or not public.is_shop_owner(p_shop_id) then
    raise exception 'Seul le patron peut ajouter un produit.';
  end if;
  if p_code is null or length(trim(p_code)) = 0
     or p_name is null or length(trim(p_name)) = 0 then
    raise exception 'Saisissez un code et un nom de produit.';
  end if;
  if p_price is null or p_price < 0 or p_unit_cost is null or p_unit_cost < 0
     or p_stock is null or p_stock < 0
     or p_alert_threshold is null or p_alert_threshold < 0 then
    raise exception 'Vérifiez les prix, le stock et le seuil d’alerte.';
  end if;

  insert into public.products (
    shop_id, code, name, category, price, stock, alert_threshold
  )
  values (
    p_shop_id, upper(trim(p_code)), trim(p_name), coalesce(trim(p_category), ''),
    p_price, p_stock, p_alert_threshold
  )
  returning id into v_product_id;

  insert into public.product_costs (product_id, shop_id, unit_cost)
  values (v_product_id, p_shop_id, p_unit_cost);
  return v_product_id;
end;
$$;

create or replace function public.update_shop_product(
  p_shop_id uuid,
  p_product_id uuid,
  p_code text,
  p_name text,
  p_category text,
  p_price bigint,
  p_unit_cost bigint,
  p_alert_threshold integer
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_shop_owner(p_shop_id) then
    raise exception 'Seul le patron peut modifier un produit.';
  end if;
  if p_code is null or length(trim(p_code)) = 0
     or p_name is null or length(trim(p_name)) = 0 then
    raise exception 'Saisissez un code et un nom de produit.';
  end if;
  if p_price is null or p_price < 0
     or p_unit_cost is null or p_unit_cost < 0
     or p_alert_threshold is null or p_alert_threshold < 0 then
    raise exception 'Vérifiez les prix et le seuil d’alerte.';
  end if;

  perform 1
    from public.products
    where id = p_product_id and shop_id = p_shop_id
    for update;
  if not found then
    raise exception 'Ce produit ne fait pas partie de cette boutique.';
  end if;

  update public.products
    set code = upper(trim(p_code)),
        name = trim(p_name),
        category = coalesce(trim(p_category), ''),
        price = p_price,
        alert_threshold = p_alert_threshold,
        updated_at = now()
    where id = p_product_id and shop_id = p_shop_id;

  insert into public.product_costs (product_id, shop_id, unit_cost)
  values (p_product_id, p_shop_id, p_unit_cost)
  on conflict (product_id) do update
    set unit_cost = excluded.unit_cost,
        updated_at = now();
end;
$$;

create or replace function public.set_shop_product_active(
  p_shop_id uuid,
  p_product_id uuid,
  p_is_active boolean
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_shop_owner(p_shop_id) then
    raise exception 'Seul le patron peut archiver ou réactiver un produit.';
  end if;
  if p_is_active is null then
    raise exception 'L’état du produit est invalide.';
  end if;

  update public.products
    set is_active = p_is_active,
        updated_at = now()
    where id = p_product_id and shop_id = p_shop_id;
  if not found then
    raise exception 'Ce produit ne fait pas partie de cette boutique.';
  end if;
end;
$$;

create or replace function public.import_shop_snapshot(
  p_shop_id uuid,
  p_snapshot jsonb
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_entry jsonb;
  v_item jsonb;
  v_product_id uuid;
  v_customer_id uuid;
  v_supplier_id uuid;
  v_sale_id uuid;
  v_sale_item_id uuid;
  v_purchase_id uuid;
  v_register jsonb;
  v_sale jsonb;
  v_count integer := 0;
  v_code text;
  v_name text;
  v_payment_method public.payment_method;
  v_opened_at timestamptz;
  v_closed_at timestamptz;
  v_latest_open timestamptz;
  v_status public.register_status;
  v_expected bigint;
begin
  if v_user_id is null or not public.is_shop_owner(p_shop_id) then
    raise exception 'Seul le patron peut importer les données.';
  end if;
  if p_snapshot is null or jsonb_typeof(p_snapshot) <> 'object' then
    raise exception 'Les données à importer sont invalides.';
  end if;

  perform 1 from public.shops where id = p_shop_id for update;
  if exists (select 1 from public.shop_imports where shop_id = p_shop_id) then
    raise exception 'Les données locales ont déjà été importées dans cette boutique.';
  end if;
  if exists (select 1 from public.products where shop_id = p_shop_id)
     or exists (select 1 from public.sales where shop_id = p_shop_id)
     or exists (select 1 from public.customers where shop_id = p_shop_id)
     or exists (select 1 from public.suppliers where shop_id = p_shop_id)
     or exists (select 1 from public.purchase_orders where shop_id = p_shop_id)
     or exists (select 1 from public.cash_registers where shop_id = p_shop_id) then
    raise exception 'L’import initial est réservé à une boutique vide.';
  end if;

  insert into public.shop_imports (shop_id, imported_by)
  values (p_shop_id, v_user_id);

  for v_entry in select value from jsonb_array_elements(coalesce(p_snapshot->'products', '[]'::jsonb)) loop
    v_code := upper(trim(coalesce(v_entry->>'code', '')));
    v_name := trim(coalesce(v_entry->>'name', ''));
    if v_code = '' or v_name = '' then
      raise exception 'Un produit importé n’a pas de code ou de nom.';
    end if;
    insert into public.products (
      shop_id, code, name, category, price, stock, alert_threshold
    )
    values (
      p_shop_id, v_code, v_name, coalesce(v_entry->>'category', ''),
      greatest(coalesce((v_entry->>'price')::bigint, 0), 0),
      greatest(coalesce((v_entry->>'stock')::integer, 0), 0),
      greatest(coalesce((v_entry->>'threshold')::integer, 0), 0)
    )
    returning id into v_product_id;
    insert into public.product_costs (product_id, shop_id, unit_cost)
    values (v_product_id, p_shop_id, greatest(coalesce((v_entry->>'cost')::bigint, 0), 0));
    v_count := v_count + 1;
  end loop;

  for v_entry in select value from jsonb_array_elements(coalesce(p_snapshot->'customers', '[]'::jsonb)) loop
    v_name := trim(coalesce(v_entry->>'name', ''));
    if v_name = '' then continue; end if;
    insert into public.customers (shop_id, name, phone)
    values (p_shop_id, v_name, coalesce(v_entry->>'phone', ''));
    v_count := v_count + 1;
  end loop;

  for v_entry in select value from jsonb_array_elements(coalesce(p_snapshot->'suppliers', '[]'::jsonb)) loop
    v_name := trim(coalesce(v_entry->>'name', ''));
    if v_name = '' then continue; end if;
    insert into public.suppliers (shop_id, name, phone)
    values (p_shop_id, v_name, coalesce(v_entry->>'phone', ''))
    on conflict (shop_id, name) do update set phone = excluded.phone;
  end loop;

  for v_sale in select value from jsonb_array_elements(coalesce(p_snapshot->'sales', '[]'::jsonb)) loop
    v_payment_method := case coalesce(v_sale->>'payment', '')
      when 'Espèces / Cash' then 'cash'::public.payment_method
      when 'MTN MoMo' then 'mtn_momo'::public.payment_method
      when 'Moov Money' then 'moov_money'::public.payment_method
      when 'Celtiis' then 'celtiis'::public.payment_method
      when 'Carte' then 'card'::public.payment_method
      when 'Crédit client' then 'customer_credit'::public.payment_method
      else null
    end;
    if v_payment_method is null then
      raise exception 'Un mode de paiement importé est invalide.';
    end if;
    v_name := coalesce(nullif(trim(v_sale->>'customerName'), ''), 'Client comptoir');
    v_customer_id := null;
    if coalesce(v_sale->>'customerId', '') <> '' then
      select id into v_customer_id from public.customers
      where shop_id = p_shop_id and name = v_name
        and (coalesce(v_sale->>'customerPhone', '') = '' or phone = v_sale->>'customerPhone')
      order by created_at limit 1;
    end if;
    insert into public.sales (
      shop_id, receipt_number, seller_id, seller_name, customer_id, customer_name,
      payment_method, subtotal, discount, total, amount_received,
      change_given, created_at
    )
    values (
      p_shop_id, coalesce(nullif(trim(v_sale->>'number'), ''), 'IMPORT-' || gen_random_uuid()::text),
      v_user_id, coalesce(nullif(trim(v_sale->>'seller'), ''), 'Données importées'),
      v_customer_id, v_name, v_payment_method,
      greatest(coalesce((v_sale->>'subtotal')::bigint, 0), 0),
      greatest(coalesce((v_sale->>'discount')::bigint, 0), 0),
      greatest(coalesce((v_sale->>'total')::bigint, 0), 0),
      greatest(coalesce((v_sale->>'received')::bigint, 0), 0),
      greatest(coalesce((v_sale->>'change')::bigint, 0), 0),
      coalesce(nullif(v_sale->>'date', '')::timestamptz, now())
    )
    returning id into v_sale_id;
    for v_item in select value from jsonb_array_elements(coalesce(v_sale->'items', '[]'::jsonb)) loop
      v_code := upper(trim(coalesce(v_item->>'code', '')));
      select id into v_product_id from public.products
      where shop_id = p_shop_id and code = v_code;
      insert into public.sale_items (
        shop_id, sale_id, product_id, product_code, product_name, quantity, unit_price
      )
      values (
        p_shop_id, v_sale_id, v_product_id, coalesce(nullif(v_code, ''), 'IMPORT'),
        coalesce(nullif(trim(v_item->>'name'), ''), 'Article importé'),
        greatest(coalesce((v_item->>'qty')::integer, 1), 1),
        greatest(coalesce((v_item->>'price')::bigint, 0), 0)
      )
      returning id into v_sale_item_id;
      insert into public.sale_item_costs (sale_item_id, shop_id, unit_cost)
      values (v_sale_item_id, p_shop_id, greatest(coalesce((v_item->>'cost')::bigint, 0), 0));
    end loop;
    v_count := v_count + 1;
  end loop;

  for v_entry in select value from jsonb_array_elements(coalesce(p_snapshot->'purchases', '[]'::jsonb)) loop
    v_name := trim(coalesce(v_entry->>'supplierName', ''));
    v_code := upper(trim(coalesce(v_entry->>'code', '')));
    if v_name = '' or v_code = '' then continue; end if;
    select id into v_product_id from public.products where shop_id = p_shop_id and code = v_code;
    if v_product_id is null then continue; end if;
    insert into public.suppliers (shop_id, name)
    values (p_shop_id, v_name)
    on conflict (shop_id, name) do update set name = excluded.name
    returning id into v_supplier_id;
    insert into public.purchase_orders (shop_id, supplier_id, created_by, received_at)
    values (p_shop_id, v_supplier_id, v_user_id, coalesce(nullif(v_entry->>'date', '')::timestamptz, now()))
    returning id into v_purchase_id;
    insert into public.purchase_items (
      shop_id, purchase_id, product_id, product_code, product_name, quantity, unit_cost
    )
    values (
      p_shop_id, v_purchase_id, v_product_id, v_code,
      coalesce(nullif(trim(v_entry->>'productName'), ''), v_code),
      greatest(coalesce((v_entry->>'qty')::integer, 1), 1),
      greatest(coalesce((v_entry->>'cost')::bigint, 0), 0)
    );
    v_count := v_count + 1;
  end loop;

  select max(nullif(value->>'openedAt', '')::timestamptz)
    into v_latest_open
    from jsonb_array_elements(coalesce(p_snapshot->'cash_registers', '[]'::jsonb)) as registers(value)
    where value->>'status' = 'open';
  for v_register in select value from jsonb_array_elements(coalesce(p_snapshot->'cash_registers', '[]'::jsonb)) loop
    v_opened_at := coalesce(nullif(v_register->>'openedAt', '')::timestamptz, now());
    v_status := case when v_register->>'status' = 'open' and v_opened_at = v_latest_open
      then 'open'::public.register_status else 'closed'::public.register_status end;
    v_closed_at := case when v_status = 'closed'
      then coalesce(nullif(v_register->>'closedAt', '')::timestamptz, v_latest_open, v_opened_at)
      else null end;
    select greatest(coalesce((v_register->>'opening')::bigint, 0), 0)
        + coalesce(sum(total) filter (where payment_method = 'cash'), 0)
      into v_expected
      from public.sales
      where shop_id = p_shop_id
        and created_at >= v_opened_at
        and created_at <= coalesce(v_closed_at, now());
    insert into public.cash_registers (
      shop_id, opened_by, opened_at, closed_at, opening_amount,
      counted_amount, expected_cash, difference_amount, status
    )
    values (
      p_shop_id, v_user_id, v_opened_at, v_closed_at,
      greatest(coalesce((v_register->>'opening')::bigint, 0), 0),
      case when v_status = 'closed' then greatest(coalesce((v_register->>'counted')::bigint, 0), 0) else null end,
      case when v_status = 'closed' then v_expected else null end,
      case when v_status = 'closed' then coalesce((v_register->>'gap')::bigint, 0) else null end,
      v_status
    );
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

drop function if exists public.record_sale(
  uuid, uuid, public.payment_method, jsonb, bigint, bigint
);

create or replace function public.record_sale(
  p_shop_id uuid,
  p_customer_id uuid,
  p_payment_method public.payment_method,
  p_items jsonb,
  p_idempotency_key uuid,
  p_discount bigint default 0,
  p_amount_received bigint default 0
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_item jsonb;
  v_product public.products%rowtype;
  v_product_id uuid;
  v_quantity integer;
  v_subtotal bigint := 0;
  v_total bigint;
  v_change bigint := 0;
  v_year integer := extract(year from current_date)::integer;
  v_counter integer;
  v_sale_id uuid;
  v_sale_number text;
  v_sale_item_id uuid;
  v_unit_cost bigint;
  v_register_id uuid;
  v_actor_name text;
begin
  if v_user_id is null or not public.is_shop_member(p_shop_id) then
    raise exception 'Vous n’avez pas accès à cette boutique.';
  end if;
  if p_idempotency_key is null then
    raise exception 'L’identifiant de la vente est manquant. Réessayez.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    'stokmo-sale:' || p_shop_id::text || ':' || p_idempotency_key::text, 0
  ));
  select id into v_sale_id
    from public.sales
    where shop_id = p_shop_id and idempotency_key = p_idempotency_key;
  if found then
    return v_sale_id;
  end if;

  select coalesce(
    nullif(credentials.username, ''),
    nullif(profiles.full_name, ''),
    case when public.is_shop_owner(p_shop_id) then 'Patron' else 'Employé' end
  )
  into v_actor_name
  from auth.users users
  left join public.profiles profiles on profiles.id = users.id
  left join public.shop_employee_sessions employee_sessions
    on employee_sessions.user_id = users.id and employee_sessions.shop_id = p_shop_id
  left join public.shop_employee_credentials credentials
    on credentials.id = employee_sessions.employee_access_id
      and credentials.shop_id = p_shop_id
  where users.id = v_user_id;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 then
    raise exception 'Ajoutez au moins un article à la vente.';
  end if;
  if coalesce(p_discount, 0) < 0 or coalesce(p_amount_received, 0) < 0 then
    raise exception 'Les montants ne peuvent pas être négatifs.';
  end if;
  if p_customer_id is not null and not exists (
    select 1 from public.customers
    where id = p_customer_id and shop_id = p_shop_id
  ) then
    raise exception 'Ce client ne fait pas partie de cette boutique.';
  end if;
  if p_payment_method = 'customer_credit' and p_customer_id is null then
    raise exception 'Choisissez le client qui prend les articles à crédit.';
  end if;
  select id into v_register_id
    from public.cash_registers
    where shop_id = p_shop_id and status = 'open'
    for update;
  if not found and p_payment_method = 'cash' then
    raise exception 'Ouvrez la caisse avant d’enregistrer un paiement en espèces.';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    if coalesce(v_item ->> 'quantity', '') !~ '^[1-9][0-9]*$' then
      raise exception 'La quantité doit être un nombre entier positif.';
    end if;
    v_product_id := (v_item ->> 'product_id')::uuid;
    v_quantity := (v_item ->> 'quantity')::integer;
    select * into v_product
      from public.products
      where id = v_product_id and shop_id = p_shop_id and is_active
      for update;
    if not found then
      raise exception 'Un produit de la vente est introuvable ou archivé.';
    end if;
    if v_product.stock < v_quantity then
      raise exception 'Stock insuffisant pour %.', v_product.name;
    end if;
    v_subtotal := v_subtotal + (v_product.price * v_quantity);
  end loop;

  if coalesce(p_discount, 0) > v_subtotal then
    raise exception 'La remise ne peut pas dépasser le sous-total.';
  end if;
  v_total := v_subtotal - coalesce(p_discount, 0);
  if p_payment_method <> 'customer_credit'
     and coalesce(p_amount_received, 0) < v_total then
    raise exception 'Le montant reçu ne couvre pas le total.';
  end if;
  if p_payment_method = 'cash' then
    v_change := greatest(coalesce(p_amount_received, 0) - v_total, 0);
  end if;

  insert into public.shop_receipt_counters (shop_id, receipt_year, last_number)
  values (p_shop_id, v_year, 1)
  on conflict (shop_id, receipt_year)
  do update set last_number = public.shop_receipt_counters.last_number + 1
  returning last_number into v_counter;
  v_sale_number := 'REC-' || v_year::text || '-' || lpad(v_counter::text, 3, '0');

  insert into public.sales (
    shop_id, receipt_number, seller_id, seller_name, customer_id, customer_name,
    payment_method, subtotal, discount, total, amount_received, change_given,
    idempotency_key
  )
  values (
    p_shop_id, v_sale_number, v_user_id, coalesce(v_actor_name, 'Employé'), p_customer_id,
    coalesce((select name from public.customers where id = p_customer_id), 'Client comptoir'),
    p_payment_method, v_subtotal, coalesce(p_discount, 0), v_total,
    case when p_payment_method = 'customer_credit' then 0 else p_amount_received end,
    v_change, p_idempotency_key
  )
  returning id into v_sale_id;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_product_id := (v_item ->> 'product_id')::uuid;
    v_quantity := (v_item ->> 'quantity')::integer;
    select * into v_product
      from public.products
      where id = v_product_id and shop_id = p_shop_id and is_active
      for update;

    update public.products
      set stock = stock - v_quantity, updated_at = now()
      where id = v_product_id and shop_id = p_shop_id and stock >= v_quantity;
    if not found then
      raise exception 'Le stock a changé pendant la vente. Rechargez la caisse.';
    end if;

    insert into public.sale_items (
      shop_id, sale_id, product_id, product_code, product_name, quantity, unit_price
    )
    values (
      p_shop_id, v_sale_id, v_product.id, v_product.code, v_product.name,
      v_quantity, v_product.price
    )
    returning id into v_sale_item_id;

    select coalesce((
      select unit_cost from public.product_costs
      where product_id = v_product_id and shop_id = p_shop_id
    ), 0) into v_unit_cost;

    insert into public.sale_item_costs (sale_item_id, shop_id, unit_cost)
    values (v_sale_item_id, p_shop_id, v_unit_cost);
  end loop;

  if v_register_id is not null then
    update public.cash_registers set updated_at = now() where id = v_register_id;
  end if;

  return v_sale_id;
end;
$$;

create or replace function public.receive_stock(
  p_shop_id uuid,
  p_supplier_name text,
  p_product_id uuid,
  p_quantity integer,
  p_unit_cost bigint,
  p_supplier_phone text default ''
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_supplier_id uuid;
  v_purchase_id uuid;
  v_product public.products%rowtype;
begin
  if v_user_id is null or not public.is_shop_owner(p_shop_id) then
    raise exception 'Seul le patron peut enregistrer un arrivage.';
  end if;
  if p_supplier_name is null or length(trim(p_supplier_name)) = 0 then
    raise exception 'Saisissez le nom du fournisseur.';
  end if;
  if p_quantity is null or p_quantity <= 0 or p_unit_cost is null or p_unit_cost < 0 then
    raise exception 'Vérifiez la quantité et le prix d’achat.';
  end if;

  select * into v_product
    from public.products
    where id = p_product_id and shop_id = p_shop_id and is_active
    for update;
  if not found then
    raise exception 'Ce produit ne fait pas partie de cette boutique.';
  end if;

  insert into public.suppliers as current_supplier (shop_id, name, phone)
  values (p_shop_id, trim(p_supplier_name), coalesce(trim(p_supplier_phone), ''))
  on conflict (shop_id, name) do update
    set phone = case
      when excluded.phone = '' then current_supplier.phone
      else excluded.phone
    end
  returning id into v_supplier_id;

  insert into public.purchase_orders (shop_id, supplier_id, created_by)
  values (p_shop_id, v_supplier_id, v_user_id)
  returning id into v_purchase_id;

  insert into public.purchase_items (
    shop_id, purchase_id, product_id, product_code, product_name, quantity, unit_cost
  )
  values (
    p_shop_id, v_purchase_id, v_product.id, v_product.code, v_product.name,
    p_quantity, p_unit_cost
  );

  update public.products
    set stock = stock + p_quantity, updated_at = now()
    where id = p_product_id and shop_id = p_shop_id;

  insert into public.product_costs (product_id, shop_id, unit_cost)
  values (p_product_id, p_shop_id, p_unit_cost)
  on conflict (product_id) do update
    set unit_cost = excluded.unit_cost, updated_at = now();

  return v_purchase_id;
end;
$$;

create or replace function public.open_cash_register(
  p_shop_id uuid,
  p_opening_amount bigint
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_register_id uuid;
  v_actor_name text;
begin
  if v_user_id is null or not public.is_shop_member(p_shop_id) then
    raise exception 'Vous n’avez pas accès à cette boutique.';
  end if;
  if p_opening_amount is null or p_opening_amount < 0 then
    raise exception 'Le fond de caisse ne peut pas être négatif.';
  end if;

  select coalesce(
      nullif(credentials.username, ''),
      nullif(profiles.full_name, ''),
      case when public.is_shop_owner(p_shop_id) then 'Patron' else 'Employé' end
    )
    into v_actor_name
    from auth.users users
    left join public.profiles profiles on profiles.id = users.id
    left join public.shop_employee_sessions employee_sessions
      on employee_sessions.user_id = users.id and employee_sessions.shop_id = p_shop_id
    left join public.shop_employee_credentials credentials
      on credentials.id = employee_sessions.employee_access_id
        and credentials.shop_id = p_shop_id
    where users.id = v_user_id;

  begin
    insert into public.cash_registers (shop_id, opened_by, opened_by_name, opening_amount)
    values (p_shop_id, v_user_id, coalesce(v_actor_name, 'Employé'), p_opening_amount)
    returning id into v_register_id;
  exception when unique_violation then
    raise exception 'La caisse est déjà ouverte pour cette boutique.';
  end;
  return v_register_id;
end;
$$;

create or replace function public.close_cash_register(
  p_register_id uuid,
  p_counted_amount bigint
)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_register public.cash_registers%rowtype;
  v_expected bigint;
  v_actor_name text;
begin
  if p_counted_amount is null or p_counted_amount < 0 then
    raise exception 'Le montant compté ne peut pas être négatif.';
  end if;
  select * into v_register
    from public.cash_registers
    where id = p_register_id
    for update;
  if not found or not public.is_shop_member(v_register.shop_id) then
    raise exception 'Vous n’avez pas accès à cette caisse.';
  end if;
  if v_register.status <> 'open' then
    raise exception 'Cette caisse est déjà clôturée.';
  end if;

  select v_register.opening_amount + coalesce(sum(total), 0)
    into v_expected
    from public.sales
    where shop_id = v_register.shop_id
      and payment_method = 'cash'
      and created_at >= v_register.opened_at
      and created_at <= now();

  select coalesce(
      nullif(credentials.username, ''),
      nullif(profiles.full_name, ''),
      case when public.is_shop_owner(v_register.shop_id) then 'Patron' else 'Employé' end
    )
    into v_actor_name
    from auth.users users
    left join public.profiles profiles on profiles.id = users.id
    left join public.shop_employee_sessions employee_sessions
      on employee_sessions.user_id = users.id and employee_sessions.shop_id = v_register.shop_id
    left join public.shop_employee_credentials credentials
      on credentials.id = employee_sessions.employee_access_id
        and credentials.shop_id = v_register.shop_id
    where users.id = auth.uid();

  update public.cash_registers
    set counted_amount = p_counted_amount,
        expected_cash = v_expected,
        difference_amount = p_counted_amount - v_expected,
        status = 'closed',
        closed_at = now(),
        closed_by = auth.uid(),
        closed_by_name = coalesce(v_actor_name, 'Employé'),
        updated_at = now()
    where id = p_register_id;

  return p_counted_amount - v_expected;
end;
$$;

create or replace function public.get_open_cash_register_summary(p_shop_id uuid)
returns table (
  id uuid,
  opened_at timestamptz,
  opening_amount bigint,
  expected_cash bigint,
  cash_sales bigint,
  mtn_momo_sales bigint,
  moov_money_sales bigint,
  celtiis_sales bigint,
  card_sales bigint,
  customer_credit_sales bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_shop_member(p_shop_id) then
    raise exception 'Vous n’avez pas accès à la caisse de cette boutique.';
  end if;

  return query
  select
    registers.id,
    registers.opened_at,
    registers.opening_amount,
    registers.opening_amount + payments.cash_sales,
    payments.cash_sales,
    payments.mtn_momo_sales,
    payments.moov_money_sales,
    payments.celtiis_sales,
    payments.card_sales,
    payments.customer_credit_sales
  from public.cash_registers registers
  cross join lateral (
    select
      coalesce(sum(sales.total) filter (where sales.payment_method = 'cash'), 0)::bigint as cash_sales,
      coalesce(sum(sales.total) filter (where sales.payment_method = 'mtn_momo'), 0)::bigint as mtn_momo_sales,
      coalesce(sum(sales.total) filter (where sales.payment_method = 'moov_money'), 0)::bigint as moov_money_sales,
      coalesce(sum(sales.total) filter (where sales.payment_method = 'celtiis'), 0)::bigint as celtiis_sales,
      coalesce(sum(sales.total) filter (where sales.payment_method = 'card'), 0)::bigint as card_sales,
      coalesce(sum(sales.total) filter (where sales.payment_method = 'customer_credit'), 0)::bigint as customer_credit_sales
    from public.sales
    where sales.shop_id = registers.shop_id
      and sales.created_at >= registers.opened_at
      and sales.created_at <= now()
  ) payments
  where registers.shop_id = p_shop_id
    and registers.status = 'open';
end;
$$;

create or replace function public.list_cash_register_history(p_shop_id uuid)
returns table (
  id uuid,
  opened_at timestamptz,
  closed_at timestamptz,
  opening_amount bigint,
  expected_cash bigint,
  counted_amount bigint,
  difference_amount bigint,
  status public.register_status,
  opened_by_name text,
  closed_by_name text,
  cash_sales bigint,
  mtn_momo_sales bigint,
  moov_money_sales bigint,
  celtiis_sales bigint,
  card_sales bigint,
  customer_credit_sales bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_shop_owner(p_shop_id) then
    raise exception 'Vous n’avez pas accès à l’historique de cette boutique.';
  end if;

  return query
  select
    registers.id,
    registers.opened_at,
    registers.closed_at,
    registers.opening_amount,
    coalesce(registers.expected_cash, registers.opening_amount + payments.cash_sales),
    registers.counted_amount,
    registers.difference_amount,
    registers.status,
    coalesce(
      nullif(registers.opened_by_name, ''),
      nullif(opened_profile.full_name, ''),
      case when opened_member.role = 'owner' then 'Patron' else 'Employé' end
    ),
    coalesce(
      nullif(registers.closed_by_name, ''),
      nullif(closed_profile.full_name, ''),
      case when closed_member.role = 'owner' then 'Patron' else null end
    ),
    payments.cash_sales,
    payments.mtn_momo_sales,
    payments.moov_money_sales,
    payments.celtiis_sales,
    payments.card_sales,
    payments.customer_credit_sales
  from public.cash_registers registers
  left join public.shop_members opened_member
    on opened_member.shop_id = registers.shop_id
      and opened_member.user_id = registers.opened_by
  left join public.profiles opened_profile on opened_profile.id = registers.opened_by
  left join public.shop_members closed_member
    on closed_member.shop_id = registers.shop_id
      and closed_member.user_id = registers.closed_by
  left join public.profiles closed_profile on closed_profile.id = registers.closed_by
  cross join lateral (
    select
      coalesce(sum(sales.total) filter (where sales.payment_method = 'cash'), 0)::bigint as cash_sales,
      coalesce(sum(sales.total) filter (where sales.payment_method = 'mtn_momo'), 0)::bigint as mtn_momo_sales,
      coalesce(sum(sales.total) filter (where sales.payment_method = 'moov_money'), 0)::bigint as moov_money_sales,
      coalesce(sum(sales.total) filter (where sales.payment_method = 'celtiis'), 0)::bigint as celtiis_sales,
      coalesce(sum(sales.total) filter (where sales.payment_method = 'card'), 0)::bigint as card_sales,
      coalesce(sum(sales.total) filter (where sales.payment_method = 'customer_credit'), 0)::bigint as customer_credit_sales
    from public.sales
    where sales.shop_id = registers.shop_id
      and sales.created_at >= registers.opened_at
      and sales.created_at <= coalesce(registers.closed_at, now())
  ) payments
  where registers.shop_id = p_shop_id
  order by registers.opened_at desc, registers.id desc;
end;
$$;

grant usage on schema public to authenticated;
revoke all on public.shop_employee_credentials from anon, authenticated;
revoke all on public.shop_employee_sessions from anon, authenticated;
revoke all on public.shop_employee_login_attempts from anon, authenticated;
revoke insert, update, delete on public.cash_register_sync_state from anon, authenticated;
grant select, update on public.profiles to authenticated;
grant select, update on public.shops to authenticated;
revoke insert, update, delete on public.shop_members from anon, authenticated;
grant select on public.shop_members to authenticated;
grant select on public.shop_members to service_role;
revoke delete on public.products from public, anon, authenticated;
grant select, insert, update on public.products to authenticated;
grant select, insert, update, delete on public.product_costs to authenticated;
grant select, insert, update on public.customers to authenticated;
grant select, insert, update, delete on public.suppliers to authenticated;
grant select, insert, update, delete on public.purchase_orders to authenticated;
grant select, insert, update, delete on public.purchase_items to authenticated;
grant select on public.sales to authenticated;
grant select on public.sale_items to authenticated;
grant select on public.sale_item_costs to authenticated;
revoke insert, update, delete on public.cash_registers from anon, authenticated;
grant select on public.cash_registers to authenticated;
grant select on public.cash_register_sync_state to authenticated;
grant select on public.subscription_plans to authenticated;
grant select on public.subscription_plans to service_role;
revoke all on public.owner_subscriptions from anon, authenticated;
grant select on public.owner_subscriptions to authenticated;
revoke all on public.payments from anon, authenticated;
grant select (id, plan, amount_xof, currency, provider, status, checkout_url, created_at, paid_at, manual_review_required)
  on public.payments to authenticated;
revoke all on public.geniuspay_webhook_events from anon, authenticated, service_role;

revoke all on function public.handle_new_auth_user() from public;
revoke all on function public.is_shop_member(uuid) from public;
revoke all on function public.is_shop_owner(uuid) from public;
revoke all on function public.can_read_sale(uuid) from public;
revoke all on function public.bump_cash_register_sync_state() from public;
revoke all on function public.owner_subscription_is_current(uuid) from public;
revoke all on function public.enforce_current_owner_subscription() from public;
revoke all on function public.get_owner_subscription() from public;
revoke all on function public.begin_geniuspay_payment(uuid, text) from public, anon, authenticated;
revoke all on function public.geniuspay_payment_exists(uuid) from public, anon, authenticated;
revoke all on function public.set_geniuspay_checkout_session(uuid, text, text) from public, anon, authenticated;
revoke all on function public.fail_geniuspay_checkout(uuid, text) from public, anon, authenticated;
revoke all on function public.expire_owner_pending_geniuspay_payments() from public, anon;
revoke all on function public.process_geniuspay_webhook(uuid, text, text, text, bigint, text, text) from public, anon, authenticated;
revoke all on function public.resolve_late_geniuspay_payment(uuid, text) from public, anon, authenticated;
revoke all on function public.create_shop(text, text, text, text, text) from public;
revoke all on function public.create_shop_employee_access(uuid, text, text) from public;
revoke all on function public.list_shop_employee_accesses(uuid) from public;
revoke all on function public.get_current_shop_employee_username() from public;
revoke all on function public.revoke_shop_employee_access(uuid) from public;
revoke all on function public.reset_shop_employee_password(uuid, text) from public;
revoke all on function public.authenticate_shop_employee(text, text) from public;
revoke all on function public.add_shop_product(
  uuid, text, text, text, bigint, bigint, integer, integer
) from public;
revoke all on function public.update_shop_product(
  uuid, uuid, text, text, text, bigint, bigint, integer
) from public;
revoke all on function public.set_shop_product_active(uuid, uuid, boolean) from public;
revoke all on function public.import_shop_snapshot(uuid, jsonb) from public;
revoke all on function public.record_sale(
  uuid, uuid, public.payment_method, jsonb, uuid, bigint, bigint
) from public;
revoke all on function public.receive_stock(
  uuid, text, uuid, integer, bigint, text
) from public;
revoke all on function public.open_cash_register(uuid, bigint) from public;
revoke all on function public.close_cash_register(uuid, bigint) from public;
revoke all on function public.get_open_cash_register_summary(uuid) from public;
revoke all on function public.list_cash_register_history(uuid) from public;

grant execute on function public.is_shop_member(uuid) to authenticated;
grant execute on function public.is_shop_owner(uuid) to authenticated;
grant execute on function public.can_read_sale(uuid) to authenticated;
grant execute on function public.get_owner_subscription() to authenticated;
grant execute on function public.begin_geniuspay_payment(uuid, text) to service_role;
grant execute on function public.geniuspay_payment_exists(uuid) to service_role;
grant execute on function public.set_geniuspay_checkout_session(uuid, text, text) to service_role;
grant execute on function public.fail_geniuspay_checkout(uuid, text) to service_role;
grant execute on function public.expire_owner_pending_geniuspay_payments() to authenticated;
grant execute on function public.process_geniuspay_webhook(uuid, text, text, text, bigint, text, text) to service_role;
grant execute on function public.resolve_late_geniuspay_payment(uuid, text) to service_role;
grant execute on function public.create_shop(text, text, text, text, text) to authenticated;
grant execute on function public.create_shop_employee_access(uuid, text, text) to authenticated;
grant execute on function public.list_shop_employee_accesses(uuid) to authenticated;
grant execute on function public.get_current_shop_employee_username() to authenticated;
grant execute on function public.revoke_shop_employee_access(uuid) to authenticated;
grant execute on function public.reset_shop_employee_password(uuid, text) to authenticated;
grant execute on function public.authenticate_shop_employee(text, text) to authenticated;
grant execute on function public.add_shop_product(
  uuid, text, text, text, bigint, bigint, integer, integer
) to authenticated;
grant execute on function public.update_shop_product(
  uuid, uuid, text, text, text, bigint, bigint, integer
) to authenticated;
grant execute on function public.set_shop_product_active(uuid, uuid, boolean) to authenticated;
grant execute on function public.import_shop_snapshot(uuid, jsonb) to authenticated;
grant execute on function public.record_sale(
  uuid, uuid, public.payment_method, jsonb, uuid, bigint, bigint
) to authenticated;
grant execute on function public.receive_stock(
  uuid, text, uuid, integer, bigint, text
) to authenticated;
grant execute on function public.open_cash_register(uuid, bigint) to authenticated;
grant execute on function public.close_cash_register(uuid, bigint) to authenticated;
grant execute on function public.get_open_cash_register_summary(uuid) to authenticated;
grant execute on function public.list_cash_register_history(uuid) to authenticated;

do $$
declare
  v_table text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach v_table in array array['products', 'sales', 'sale_items', 'customers', 'suppliers', 'purchase_orders', 'purchase_items', 'cash_registers', 'cash_register_sync_state']
    loop
      if to_regclass(format('public.%I', v_table)) is not null
         and not exists (
           select 1 from pg_publication_tables
           where pubname = 'supabase_realtime'
             and schemaname = 'public'
             and tablename = v_table
         ) then
        execute format('alter publication supabase_realtime add table public.%I', v_table);
      end if;
    end loop;
  end if;
end;
$$;

-- Example after signing in through Supabase Auth:
-- select public.create_shop('Boutique Aïcha', 'Cosmétiques & mèches', 'croissance', 'Calavi', '+229 01 23 45 67');
-- The returned shop id is also added to shop_members as the owner.

notify pgrst, 'reload schema';

-- Central subscription state used by write guards and owner-facing billing reads.
create or replace function public.get_owner_subscription_state(p_owner_id uuid)
returns table (
  owner_id uuid,
  plan_code text,
  plan_name text,
  monthly_price_xof bigint,
  status text,
  is_current boolean,
  trial_started_at timestamptz,
  trial_ends_at timestamptz,
  current_period_ends_at timestamptz,
  days_remaining integer,
  max_shops integer,
  max_employees_per_shop integer,
  shop_count integer
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if p_owner_id is null then
    return;
  end if;
  if auth.uid() is not null
     and auth.uid() <> p_owner_id
     and coalesce(auth.role(), '') not in ('service_role', 'supabase_admin')
     and not exists (
       select 1
       from public.shops shops
       where shops.owner_id = p_owner_id
         and public.is_shop_member(shops.id)
     ) then
    return;
  end if;

  return query
  select subscriptions.owner_id,
         plans.code,
         plans.name,
         plans.monthly_price_fcfa,
         case
           when subscriptions.status = 'trialing'
             and subscriptions.trial_ends_at <= now() then 'expired'
           when subscriptions.status = 'active'
             and subscriptions.current_period_ends_at <= now() then 'expired'
           else subscriptions.status
         end,
         (
           (subscriptions.status = 'trialing' and subscriptions.trial_ends_at > now())
           or (subscriptions.status = 'active' and subscriptions.current_period_ends_at > now())
         ),
         subscriptions.trial_started_at,
         subscriptions.trial_ends_at,
         subscriptions.current_period_ends_at,
         case
           when subscriptions.status = 'trialing'
             then greatest(0, ceil(extract(epoch from (subscriptions.trial_ends_at - now())) / 86400)::integer)
           when subscriptions.status = 'active'
             then greatest(0, ceil(extract(epoch from (subscriptions.current_period_ends_at - now())) / 86400)::integer)
           else 0
         end,
         case when subscriptions.status = 'trialing' then 1 else plans.max_shops end,
         case when subscriptions.status = 'trialing' then 2 else plans.max_employees_per_shop end,
         (select count(*)::integer from public.shops shops where shops.owner_id = subscriptions.owner_id)
  from public.owner_subscriptions subscriptions
  join public.subscription_plans plans on plans.id = subscriptions.plan_id
  where subscriptions.owner_id = p_owner_id;
end;
$$;

create or replace function public.owner_subscription_is_current(p_owner_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select state.is_current
                   from public.get_owner_subscription_state(p_owner_id) state), false);
$$;

create or replace function public.shop_is_locked_by_subscription(p_shop_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid;
  v_max_shops integer;
  v_shop_rank bigint;
begin
  select shops.owner_id into v_owner_id
  from public.shops
  where shops.id = p_shop_id;
  if not found then return false; end if;

  select state.max_shops into v_max_shops
  from public.get_owner_subscription_state(v_owner_id) state;
  if v_max_shops is null then return false; end if;

  select ranked.shop_rank into v_shop_rank
  from (
    select shops.id, row_number() over (order by shops.created_at, shops.id) as shop_rank
    from public.shops shops
    where shops.owner_id = v_owner_id
  ) ranked
  where ranked.id = p_shop_id;

  return coalesce(v_shop_rank > v_max_shops, false);
end;
$$;

create or replace function public.owner_can_write_shop(p_shop_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.shops shops
    cross join lateral public.get_owner_subscription_state(shops.owner_id) state
    where shops.id = p_shop_id
      and state.is_current
      and not public.shop_is_locked_by_subscription(shops.id)
  );
$$;

create or replace function public.enforce_current_owner_subscription()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_new jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  v_old jsonb := case when tg_op = 'INSERT' then '{}'::jsonb else to_jsonb(old) end;
  v_shop_id uuid;
  v_owner_id uuid;
  v_state record;
  v_employee_count integer;
begin
  if tg_table_name = 'shops' then
    v_shop_id := coalesce(nullif(v_new ->> 'id', '')::uuid, nullif(v_old ->> 'id', '')::uuid);
    v_owner_id := coalesce(nullif(v_new ->> 'owner_id', '')::uuid, nullif(v_old ->> 'owner_id', '')::uuid);
    if tg_op = 'UPDATE' and new.owner_id is distinct from old.owner_id then
      raise exception 'STOKMO_SHOP_OWNER_IMMUTABLE: Le propriétaire de la boutique ne peut pas être modifié.';
    end if;
  else
    v_shop_id := coalesce(nullif(v_new ->> 'shop_id', '')::uuid, nullif(v_old ->> 'shop_id', '')::uuid);
    select shops.owner_id into v_owner_id
    from public.shops
    where shops.id = v_shop_id;
  end if;

  if v_owner_id is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  select * into v_state
  from public.get_owner_subscription_state(v_owner_id);
  if not coalesce(v_state.is_current, false) then
    raise exception 'STOKMO_SUBSCRIPTION_EXPIRED: Votre abonnement a expiré. Les données restent disponibles en lecture seule.';
  end if;

  if tg_table_name = 'shops' then
    if tg_op = 'INSERT' and v_state.max_shops is not null
       and v_state.shop_count >= v_state.max_shops then
      raise exception 'STOKMO_QUOTA_SHOPS_EXCEEDED: La limite de boutiques de votre formule est atteinte.';
    end if;
    if tg_op <> 'INSERT' and public.shop_is_locked_by_subscription(v_shop_id) then
      raise exception 'STOKMO_SHOP_LOCKED_DOWNGRADE: Cette boutique est hors quota et disponible en lecture seule.';
    end if;
  else
    if public.shop_is_locked_by_subscription(v_shop_id) then
      raise exception 'STOKMO_SHOP_LOCKED_DOWNGRADE: Cette boutique est hors quota et disponible en lecture seule.';
    end if;
    if tg_table_name = 'shop_employee_credentials' and tg_op = 'INSERT'
       and v_state.max_employees_per_shop is not null then
      select count(*) into v_employee_count
      from public.shop_employee_credentials credentials
      where credentials.shop_id = v_shop_id;
      if v_employee_count >= v_state.max_employees_per_shop then
        raise exception 'STOKMO_QUOTA_STAFF_EXCEEDED: La limite de codes employés par boutique est atteinte.';
      end if;
    end if;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'shops', 'products', 'product_costs', 'customers', 'suppliers',
    'purchase_orders', 'purchase_items', 'shop_receipt_counters', 'sales',
    'sale_items', 'sale_item_costs', 'cash_registers',
    'cash_register_sync_state', 'shop_employee_credentials', 'shop_imports'
  ]
  loop
    if to_regclass(format('public.%I', v_table)) is not null then
      execute format('drop trigger if exists require_current_subscription on public.%I', v_table);
      execute format(
        'create trigger require_current_subscription before insert or update or delete on public.%I for each row execute function public.enforce_current_owner_subscription()',
        v_table
      );
    end if;
  end loop;
end;
$$;

do $$
declare
  v_table text;
  v_shop_expression text;
begin
  foreach v_table in array array[
    'shops', 'products', 'product_costs', 'customers', 'suppliers',
    'purchase_orders', 'purchase_items', 'shop_receipt_counters', 'sales',
    'sale_items', 'sale_item_costs', 'cash_registers',
    'cash_register_sync_state', 'shop_imports'
  ]
  loop
    if to_regclass(format('public.%I', v_table)) is not null then
      v_shop_expression := case when v_table = 'shops' then 'id' else 'shop_id' end;
      execute format('drop policy if exists subscription_write_gate_insert on public.%I', v_table);
      execute format('drop policy if exists subscription_write_gate_update on public.%I', v_table);
      execute format('drop policy if exists subscription_write_gate_delete on public.%I', v_table);
      execute format(
        'create policy subscription_write_gate_insert on public.%I as restrictive for insert to authenticated with check (public.owner_can_write_shop(%s))',
        v_table, v_shop_expression
      );
      execute format(
        'create policy subscription_write_gate_update on public.%I as restrictive for update to authenticated using (public.owner_can_write_shop(%s)) with check (public.owner_can_write_shop(%s))',
        v_table, v_shop_expression, v_shop_expression
      );
      execute format(
        'create policy subscription_write_gate_delete on public.%I as restrictive for delete to authenticated using (public.owner_can_write_shop(%s))',
        v_table, v_shop_expression
      );
    end if;
  end loop;
end;
$$;

drop policy if exists "shops_update_owner" on public.shops;
create policy "shops_update_owner" on public.shops
  for update to authenticated
  using (public.is_shop_owner(id))
  with check (owner_id = auth.uid() and public.is_shop_owner(id));

-- Billing tables are readable only by the owning account; mutations stay in trusted SQL/Edge code.
do $$
declare
  v_policy record;
begin
  for v_policy in
    select policyname, tablename
    from pg_policies
    where schemaname = 'public'
      and tablename in ('owner_subscriptions', 'payments', 'geniuspay_webhook_events')
  loop
    execute format('drop policy %I on public.%I', v_policy.policyname, v_policy.tablename);
  end loop;
end;
$$;

drop policy if exists owner_subscriptions_read_owner on public.owner_subscriptions;
create policy owner_subscriptions_read_owner on public.owner_subscriptions
  for select to authenticated using (owner_id = auth.uid());
drop policy if exists payments_read_owner on public.payments;
create policy payments_read_owner on public.payments
  for select to authenticated using (owner_id = auth.uid() and provider in ('saspay', 'geniuspay'));

revoke all on public.owner_subscriptions from public, anon, authenticated, service_role;
grant select on public.owner_subscriptions to authenticated;
revoke all on public.payments from public, anon, authenticated, service_role;
grant select (id, plan, amount_xof, currency, provider, status, checkout_url, created_at, paid_at, manual_review_required)
  on public.payments to authenticated;
revoke all on public.geniuspay_webhook_events from public, anon, authenticated, service_role;

drop function if exists public.get_owner_subscription();
create function public.get_owner_subscription()
returns table (
  plan_code text,
  plan_name text,
  monthly_price_xof bigint,
  status text,
  trial_started_at timestamptz,
  trial_ends_at timestamptz,
  current_period_ends_at timestamptz,
  days_remaining integer,
  max_shops integer,
  max_employees_per_shop integer,
  shop_count integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Connectez-vous avec un compte patron pour consulter la formule.';
  end if;
  return query
  select state.plan_code, state.plan_name, state.monthly_price_xof, state.status,
         state.trial_started_at, state.trial_ends_at, state.current_period_ends_at,
         state.days_remaining, state.max_shops, state.max_employees_per_shop, state.shop_count
  from public.get_owner_subscription_state(v_user_id) state;
end;
$$;

create table if not exists public.subscription_notifications_sent (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  period_end timestamptz not null,
  notification_type text not null check (notification_type in ('J_MINUS_7', 'J_MINUS_3', 'J_MINUS_1', 'EXPIRED')),
  channel text not null check (channel in ('email', 'in_app')),
  sent_at timestamptz,
  claimed_until timestamptz,
  attempt_count integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  unique (owner_id, period_end, notification_type, channel)
);

create table if not exists public.subscription_notifications (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  period_end timestamptz not null,
  notification_type text not null check (notification_type in ('J_MINUS_7', 'J_MINUS_3', 'J_MINUS_1', 'EXPIRED')),
  title text not null,
  message text not null,
  created_at timestamptz not null default now(),
  unique (owner_id, period_end, notification_type)
);

alter table public.subscription_notifications_sent enable row level security;
alter table public.subscription_notifications enable row level security;
revoke all on public.subscription_notifications_sent from public, anon, authenticated, service_role;
revoke all on public.subscription_notifications from public, anon, authenticated, service_role;
drop policy if exists subscription_notifications_read_owner on public.subscription_notifications;
create policy subscription_notifications_read_owner on public.subscription_notifications
  for select to authenticated using (owner_id = auth.uid());
grant select on public.subscription_notifications to authenticated;

create or replace function public.collect_due_subscription_reminders(p_include_email boolean default false)
returns table (
  owner_id uuid,
  owner_email text,
  owner_name text,
  plan_name text,
  period_end timestamptz,
  notification_type text,
  days_remaining integer,
  title text,
  message text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_due record;
begin
  for v_due in
    select subscriptions.owner_id,
           users.email::text as owner_email,
           coalesce(nullif(profiles.full_name, ''), 'Gérant Stokmo') as owner_name,
           plans.name as plan_name,
           coalesce(subscriptions.trial_ends_at, subscriptions.current_period_ends_at) as period_end,
           case
             when coalesce(subscriptions.trial_ends_at, subscriptions.current_period_ends_at) <= now() then 'EXPIRED'
             when coalesce(subscriptions.trial_ends_at, subscriptions.current_period_ends_at) <= now() + interval '1 day' then 'J_MINUS_1'
             when coalesce(subscriptions.trial_ends_at, subscriptions.current_period_ends_at) <= now() + interval '3 days' then 'J_MINUS_3'
             else 'J_MINUS_7'
           end as notification_type,
           greatest(0, ceil(extract(epoch from (
             coalesce(subscriptions.trial_ends_at, subscriptions.current_period_ends_at) - now()
           )) / 86400)::integer) as days_remaining
    from public.owner_subscriptions subscriptions
    join public.subscription_plans plans on plans.id = subscriptions.plan_id
    join auth.users users on users.id = subscriptions.owner_id
    left join public.profiles profiles on profiles.id = subscriptions.owner_id
    where subscriptions.status in ('trialing', 'active')
      and coalesce(subscriptions.trial_ends_at, subscriptions.current_period_ends_at) <= now() + interval '7 days'
  loop
    insert into public.subscription_notifications_sent (
      owner_id, period_end, notification_type, channel, sent_at
    )
    values (v_due.owner_id, v_due.period_end, v_due.notification_type, 'in_app', now())
    on conflict (owner_id, period_end, notification_type, channel) do nothing;

    if found then
      insert into public.subscription_notifications (
        owner_id, period_end, notification_type, title, message
      )
      values (
        v_due.owner_id,
        v_due.period_end,
        v_due.notification_type,
        case when v_due.notification_type = 'EXPIRED' then 'Abonnement expiré' else 'Échéance de formule' end,
        case
          when v_due.notification_type = 'EXPIRED'
            then format('Votre abonnement a expiré le %s. Vos données restent accessibles en lecture seule.', to_char(v_due.period_end, 'DD/MM/YYYY'))
          else format('Votre formule %s arrive à échéance le %s (%s jour(s) restant(s)).', v_due.plan_name, to_char(v_due.period_end, 'DD/MM/YYYY'), v_due.days_remaining)
        end
      )
      on conflict (owner_id, period_end, notification_type) do nothing;
    end if;

    if p_include_email and coalesce(v_due.owner_email, '') <> '' then
      insert into public.subscription_notifications_sent (
        owner_id, period_end, notification_type, channel
      )
      values (v_due.owner_id, v_due.period_end, v_due.notification_type, 'email')
      on conflict (owner_id, period_end, notification_type, channel) do nothing;
    end if;
  end loop;

  if not p_include_email then return; end if;

  return query
  with claimable as (
    select reminders.id
    from public.subscription_notifications_sent reminders
    where reminders.channel = 'email'
      and reminders.sent_at is null
      and (reminders.claimed_until is null or reminders.claimed_until <= now())
    order by reminders.created_at
    for update skip locked
    limit 100
  ),
  claimed as (
    update public.subscription_notifications_sent reminders
    set claimed_until = now() + interval '10 minutes',
        attempt_count = reminders.attempt_count + 1,
        last_error = null
    from claimable
    where reminders.id = claimable.id
    returning reminders.owner_id, reminders.period_end, reminders.notification_type
  )
  select claimed.owner_id,
         users.email::text,
         coalesce(nullif(profiles.full_name, ''), 'Gérant Stokmo'),
         plans.name,
         claimed.period_end,
         claimed.notification_type,
         greatest(0, ceil(extract(epoch from (claimed.period_end - now())) / 86400)::integer),
         case when claimed.notification_type = 'EXPIRED' then 'Votre abonnement Stokmo a expiré' else 'Votre formule Stokmo arrive à échéance' end,
         case
           when claimed.notification_type = 'EXPIRED'
             then format('Votre abonnement a expiré le %s. Vos données restent accessibles en lecture seule. Réactivez votre formule pour reprendre les modifications.', to_char(claimed.period_end, 'DD/MM/YYYY'))
           else format('Votre formule %s arrive à échéance le %s (%s jour(s) restant(s)). Renouvelez-la pour éviter toute interruption.', plans.name, to_char(claimed.period_end, 'DD/MM/YYYY'), greatest(0, ceil(extract(epoch from (claimed.period_end - now())) / 86400)::integer))
         end
  from claimed
  join auth.users users on users.id = claimed.owner_id
  join public.owner_subscriptions subscriptions on subscriptions.owner_id = claimed.owner_id
  join public.subscription_plans plans on plans.id = subscriptions.plan_id
  left join public.profiles profiles on profiles.id = claimed.owner_id
  where coalesce(users.email, '') <> ''
    and coalesce(subscriptions.trial_ends_at, subscriptions.current_period_ends_at) = claimed.period_end;
end;
$$;

create or replace function public.mark_subscription_reminder_email(
  p_owner_id uuid,
  p_period_end timestamptz,
  p_notification_type text,
  p_sent boolean,
  p_error text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_notification_type not in ('J_MINUS_7', 'J_MINUS_3', 'J_MINUS_1', 'EXPIRED') then
    raise exception 'Type de rappel invalide.';
  end if;
  update public.subscription_notifications_sent
  set sent_at = case when p_sent then now() else null end,
      claimed_until = null,
      last_error = case when p_sent then null else left(coalesce(p_error, 'Échec de livraison'), 500) end
  where owner_id = p_owner_id
    and period_end = p_period_end
    and notification_type = p_notification_type
    and channel = 'email'
    and sent_at is null;
  if not found then
    raise exception 'Aucun rappel e-mail en attente ne correspond à cette demande.';
  end if;
end;
$$;

-- Re-run-safe privileges: no browser or service key can write billing records directly.
revoke all on function public.get_owner_subscription_state(uuid) from public, anon;
revoke all on function public.shop_is_locked_by_subscription(uuid) from public, anon;
revoke all on function public.owner_can_write_shop(uuid) from public, anon;
revoke all on function public.collect_due_subscription_reminders(boolean) from public, anon, authenticated;
revoke all on function public.mark_subscription_reminder_email(uuid, timestamptz, text, boolean, text) from public, anon, authenticated;
revoke all on function public.get_owner_subscription() from public, anon;
grant execute on function public.get_owner_subscription_state(uuid) to authenticated, service_role;
grant execute on function public.shop_is_locked_by_subscription(uuid) to authenticated, service_role;
grant execute on function public.owner_can_write_shop(uuid) to authenticated, service_role;
grant execute on function public.collect_due_subscription_reminders(boolean) to service_role;
grant execute on function public.mark_subscription_reminder_email(uuid, timestamptz, text, boolean, text) to service_role;
grant execute on function public.get_owner_subscription() to authenticated;

notify pgrst, 'reload schema';
