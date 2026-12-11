begin;

alter table public.payments alter column provider set default 'geniuspay';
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

create table if not exists public.geniuspay_webhook_events (
  event_key text primary key,
  event_name text not null,
  transaction_id text not null,
  received_at timestamptz not null default now(),
  payment_id uuid references public.payments(id) on delete cascade
);
alter table public.geniuspay_webhook_events enable row level security;
revoke all on public.geniuspay_webhook_events from public, anon, authenticated, service_role;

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

update public.payments payment_row
set manual_review_required = true
where payment_row.provider = 'geniuspay'
  and exists (
    select 1
    from public.geniuspay_payment_reviews review_row
    where review_row.payment_id = payment_row.id
      and review_row.review_status = 'open'
  );

drop policy if exists payments_read_owner on public.payments;
create policy payments_read_owner on public.payments
  for select to authenticated
  using (owner_id = auth.uid() and provider in ('saspay', 'geniuspay'));

create or replace function public.begin_geniuspay_payment(p_owner_id uuid, p_plan_code text)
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
    select 1 from public.geniuspay_payment_reviews reviews
    where reviews.owner_id = v_owner_id and reviews.review_status = 'open'
  ) or exists (
    select 1 from public.saspay_payment_reviews reviews
    where reviews.owner_id = v_owner_id and reviews.review_status = 'open'
  ) then
    raise exception 'STOKMO_PAYMENT_REVIEW_REQUIRED: Un paiement doit être vérifié avant de lancer un nouvel achat.';
  end if;

  update public.payments
  set status = 'cancelled',
      provider_status = 'NOT_CONFIRMED_15_MIN',
      failed_at = now(),
      updated_at = now()
  where owner_id = v_owner_id
    and provider in ('saspay', 'geniuspay')
    and status = 'pending'
    and created_at <= now() - interval '15 minutes';

  if exists (
    select 1 from public.payments
    where owner_id = v_owner_id and provider = 'saspay' and status = 'pending'
  ) then
    raise exception 'Un paiement est déjà en cours. Attendez son expiration avant de réessayer.';
  end if;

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
  from public.payments
  where owner_id = v_owner_id and provider = 'geniuspay' and status = 'pending'
  for update;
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
  if v_payment.created_at <= now() - interval '15 minutes' and v_payment.status = 'pending' then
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
  where owner_id = v_owner_id and provider = 'geniuspay' and status = 'pending'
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
  if v_payment.provider_checkout_session_id is not null
     and v_payment.provider_checkout_session_id <> p_transaction_id then
    raise exception 'La transaction GeniusPay ne correspond pas à la session enregistrée.';
  end if;
  if p_event_name = 'transaction.completed'
     and exists (
       select 1 from public.payments other_payment
       where other_payment.provider_tx_id = p_transaction_id and other_payment.id <> v_payment.id
     ) then
    raise exception 'La transaction GeniusPay est déjà associée à un autre paiement.';
  end if;
  if p_event_name = 'transaction.completed'
     and v_payment.provider_tx_id is not null
     and v_payment.provider_tx_id <> p_transaction_id then
    raise exception 'Le paiement est déjà associé à une autre transaction GeniusPay.';
  end if;

  insert into public.geniuspay_webhook_events (event_key, event_name, transaction_id, payment_id)
  values (p_event_key, p_event_name, p_transaction_id, v_payment.id)
  on conflict (event_key) do nothing;
  if not found then return false; end if;
  if v_payment.status = 'paid' then return false; end if;

  if v_payment.created_at <= now() - interval '15 minutes' then
    update public.payments
    set status = 'cancelled',
        provider_tx_id = case when p_event_name = 'transaction.completed' then p_transaction_id else provider_tx_id end,
        provider_status = case when p_event_name = 'transaction.completed'
          then 'LATE_VERIFIED_SUCCESS_REVIEW' else 'NOT_CONFIRMED_15_MIN' end,
        manual_review_required = case when p_event_name = 'transaction.completed'
          then true else manual_review_required end,
        failed_at = coalesce(failed_at, now()),
        updated_at = now()
    where id = v_payment.id;
    if p_event_name = 'transaction.completed' then
      insert into public.geniuspay_payment_reviews (
        payment_id, owner_id, provider_transaction_id, event_key, amount_xof
      ) values (v_payment.id, v_payment.owner_id, p_transaction_id, p_event_key, p_amount_xof)
      on conflict (payment_id) do nothing;
    end if;
    return false;
  end if;

  if p_event_name = 'transaction.completed' then
    if v_payment.status not in ('pending', 'failed', 'cancelled') then return false; end if;
    perform pg_advisory_xact_lock(hashtextextended('stokmo-owner:' || v_payment.owner_id::text, 0));
    update public.payments
    set status = 'paid',
        provider_tx_id = p_transaction_id,
        provider_status = left(coalesce(p_provider_status, 'completed'), 100),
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
          coalesce(subscriptions.current_period_ends_at, subscriptions.trial_ends_at, now()), now()
        ) + interval '30 days'
    from public.subscription_plans plans
    where subscriptions.owner_id = v_payment.owner_id and plans.code = v_payment.plan;
    if not found then
      insert into public.owner_subscriptions (owner_id, plan_id, status, started_at, current_period_ends_at)
      select v_payment.owner_id, plans.id, 'active', now(), now() + interval '30 days'
      from public.subscription_plans plans
      where plans.code = v_payment.plan and plans.active
      on conflict (owner_id) do nothing;
      if not found then raise exception 'La souscription du compte n’a pas pu être activée.'; end if;
    end if;
  else
    if v_payment.status <> 'pending' then return false; end if;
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
  where id = p_payment_id and provider = 'geniuspay' and status = 'cancelled'
    and provider_status = 'LATE_VERIFIED_SUCCESS_REVIEW'
  for update;
  if not found then raise exception 'Aucun paiement tardif à vérifier ne correspond à cette demande.'; end if;

  perform pg_advisory_xact_lock(hashtextextended('stokmo-owner:' || v_payment.owner_id::text, 0));
  select * into v_review from public.geniuspay_payment_reviews
  where payment_id = p_payment_id and review_status = 'open' for update;
  if not found then raise exception 'La vérification de ce paiement est déjà terminée.'; end if;
  if v_review.provider_transaction_id is distinct from v_payment.provider_tx_id
     or v_review.amount_xof <> v_payment.amount_xof then
    raise exception 'Les informations du paiement à vérifier ne correspondent plus.';
  end if;

  if p_resolution = 'activated' then
    update public.payments set status = 'paid',
      provider_status = 'LATE_VERIFIED_SUCCESS_ACTIVATED',
      manual_review_required = false, paid_at = now(), failed_at = null, updated_at = now()
    where id = p_payment_id;
    update public.owner_subscriptions subscriptions
    set plan_id = plans.id, status = 'active', started_at = now(),
      trial_started_at = null, trial_ends_at = null,
      current_period_ends_at = greatest(
        coalesce(subscriptions.current_period_ends_at, subscriptions.trial_ends_at, now()), now()
      ) + interval '30 days'
    from public.subscription_plans plans
    where subscriptions.owner_id = v_payment.owner_id and plans.code = v_payment.plan;
    if not found then
      insert into public.owner_subscriptions (owner_id, plan_id, status, started_at, current_period_ends_at)
      select v_payment.owner_id, plans.id, 'active', now(), now() + interval '30 days'
      from public.subscription_plans plans where plans.code = v_payment.plan and plans.active
      on conflict (owner_id) do nothing;
      if not found then raise exception 'La souscription du compte n’a pas pu être activée.'; end if;
    end if;
  else
    update public.payments set provider_status = 'LATE_VERIFIED_SUCCESS_REFUNDED',
      manual_review_required = false, updated_at = now()
    where id = p_payment_id;
  end if;

  update public.geniuspay_payment_reviews
  set review_status = 'resolved', resolution = p_resolution, reviewed_at = now()
  where id = v_review.id;
end;
$$;

revoke all on public.geniuspay_payment_reviews from public, anon, authenticated, service_role;
revoke all on public.geniuspay_webhook_events from public, anon, authenticated, service_role;
revoke all on function public.begin_geniuspay_payment(uuid, text) from public, anon, authenticated;
revoke all on function public.geniuspay_payment_exists(uuid) from public, anon, authenticated;
revoke all on function public.set_geniuspay_checkout_session(uuid, text, text) from public, anon, authenticated;
revoke all on function public.fail_geniuspay_checkout(uuid, text) from public, anon, authenticated;
revoke all on function public.expire_owner_pending_geniuspay_payments() from public, anon;
revoke all on function public.process_geniuspay_webhook(uuid, text, text, text, bigint, text, text) from public, anon, authenticated;
revoke all on function public.resolve_late_geniuspay_payment(uuid, text) from public, anon, authenticated;
revoke all on function public.begin_saspay_payment(uuid, text) from service_role;
grant execute on function public.begin_geniuspay_payment(uuid, text) to service_role;
grant execute on function public.geniuspay_payment_exists(uuid) to service_role;
grant execute on function public.set_geniuspay_checkout_session(uuid, text, text) to service_role;
grant execute on function public.fail_geniuspay_checkout(uuid, text) to service_role;
grant execute on function public.expire_owner_pending_geniuspay_payments() to authenticated;
grant execute on function public.process_geniuspay_webhook(uuid, text, text, text, bigint, text, text) to service_role;
grant execute on function public.resolve_late_geniuspay_payment(uuid, text) to service_role;

commit;
