-- Local-only billing/quota smoke test.
-- Create stokmo.test@example.com in local Supabase Auth and create its first shop
-- in the app before running this file. All changes are rolled back.
begin;

do $test$
declare
  v_owner_id uuid;
  v_primary_shop_id uuid;
  v_excess_shop_id uuid;
  v_shop_count integer;
  v_employee_count integer;
  v_index integer;
  v_username text;
  v_window_payment_id uuid;
  v_payment_id uuid;
  v_late_payment_id uuid;
  v_webhook_processed boolean;
  v_period_end timestamptz;
  v_state record;
begin
  select users.id into v_owner_id
  from auth.users users
  where lower(users.email) = 'stokmo.test@example.com'
  limit 1;

  if v_owner_id is null then
    raise exception 'Compte local manquant : créez stokmo.test@example.com dans Supabase Auth.';
  end if;

  select shops.id into v_primary_shop_id
  from public.shops shops
  where shops.owner_id = v_owner_id
  order by shops.created_at, shops.id
  limit 1;

  if v_primary_shop_id is null then
    raise exception 'Boutique manquante : connectez-vous à Stokmo et créez la première boutique.';
  end if;

  update public.owner_subscriptions subscriptions
  set plan_id = plans.id,
      status = 'active',
      trial_started_at = null,
      trial_ends_at = null,
      current_period_ends_at = now() + interval '30 days'
  from public.subscription_plans plans
  where subscriptions.owner_id = v_owner_id
    and plans.code = 'croissance';

  if not found then
    raise exception 'Abonnement de test ou formule Croissance introuvable.';
  end if;

  update public.owner_subscriptions
  set status = 'trialing',
      trial_started_at = now(),
      trial_ends_at = now() + interval '30 days',
      current_period_ends_at = null
  where owner_id = v_owner_id;

  begin
    perform result.payment_id
    from public.begin_geniuspay_payment(v_owner_id, 'croissance') result;
    raise exception 'TEST_FAILED: un paiement a été accepté plus de 7 jours avant la fin de l’essai.';
  exception when others then
    if position('STOKMO_RENEWAL_TOO_EARLY' in sqlerrm) = 0 then
      raise;
    end if;
  end;
  raise notice 'OK : le paiement est bloqué plus de 7 jours avant la fin de l’essai.';

  update public.owner_subscriptions
  set status = 'active',
      trial_started_at = null,
      trial_ends_at = null,
      current_period_ends_at = now() + interval '30 days'
  where owner_id = v_owner_id;

  begin
    perform result.payment_id
    from public.begin_geniuspay_payment(v_owner_id, 'croissance') result;
    raise exception 'TEST_FAILED: un renouvellement a été accepté plus de 7 jours avant l’échéance.';
  exception when others then
    if position('STOKMO_RENEWAL_TOO_EARLY' in sqlerrm) = 0 then
      raise;
    end if;
  end;
  raise notice 'OK : le renouvellement est bloqué plus de 7 jours avant l’échéance.';

  update public.owner_subscriptions
  set current_period_ends_at = now() + interval '7 days'
  where owner_id = v_owner_id;

  select result.payment_id into v_window_payment_id
  from public.begin_geniuspay_payment(v_owner_id, 'croissance') result;

  update public.payments
  set status = 'cancelled',
      provider_status = 'LOCAL_TEST',
      failed_at = now(),
      updated_at = now()
  where id = v_window_payment_id and status = 'pending';
  raise notice 'OK : le paiement est autorisé dans les 7 derniers jours.';

  update public.owner_subscriptions
  set current_period_ends_at = now() + interval '30 days'
  where owner_id = v_owner_id;

  select count(*) into v_shop_count
  from public.shops shops
  where shops.owner_id = v_owner_id;

  if v_shop_count = 1 then
    insert into public.shops (owner_id, name, sector)
    values (v_owner_id, 'Boutique test ' || substr(gen_random_uuid()::text, 1, 8), 'Test local')
    returning id into v_excess_shop_id;

    insert into public.shop_members (shop_id, user_id, role)
    values (v_excess_shop_id, v_owner_id, 'owner');
  elsif v_shop_count >= 2 then
    select ranked.id into v_excess_shop_id
    from (
      select shops.id, row_number() over (order by shops.created_at, shops.id) as shop_rank
      from public.shops shops
      where shops.owner_id = v_owner_id
    ) ranked
    where ranked.shop_rank = 2;
  else
    raise exception 'Le compte de test doit avoir au moins une boutique.';
  end if;

  update public.owner_subscriptions
  set status = 'active',
      current_period_ends_at = now() - interval '1 minute'
  where owner_id = v_owner_id;

  begin
    insert into public.customers (shop_id, name)
    values (v_primary_shop_id, 'Test lecture seule');
    raise exception 'TEST_FAILED: une écriture a été acceptée après expiration.';
  exception when others then
    if position('STOKMO_SUBSCRIPTION_EXPIRED' in sqlerrm) = 0 then
      raise;
    end if;
  end;
  raise notice 'OK : les écritures sont bloquées après expiration.';

  update public.owner_subscriptions subscriptions
  set plan_id = plans.id,
      status = 'active',
      current_period_ends_at = now() + interval '30 days'
  from public.subscription_plans plans
  where subscriptions.owner_id = v_owner_id
    and plans.code = 'solo';

  select count(*) into v_shop_count
  from public.shops shops
  where shops.owner_id = v_owner_id;

  begin
    insert into public.shops (owner_id, name, sector)
    values (v_owner_id, 'Boutique quota test ' || substr(gen_random_uuid()::text, 1, 8), 'Test local');
    raise exception 'TEST_FAILED: une boutique hors quota a été créée.';
  exception when others then
    if position('STOKMO_QUOTA_SHOPS_EXCEEDED' in sqlerrm) = 0 then
      raise;
    end if;
  end;
  raise notice 'OK : la limite de boutiques Solo est appliquée.';

  select count(*) into v_employee_count
  from public.shop_employee_credentials credentials
  where credentials.shop_id = v_primary_shop_id;

  if v_employee_count > 2 then
    raise exception 'Le compte de test a déjà plus de deux codes employés; utilisez un compte local neuf.';
  end if;

  for v_index in 1..(2 - v_employee_count) loop
    v_username := 'test-' || substr(gen_random_uuid()::text, 1, 8);
    insert into public.shop_employee_credentials (shop_id, username, password_hash)
    values (v_primary_shop_id, v_username, 'local-test-placeholder');
  end loop;

  begin
    v_username := 'test-' || substr(gen_random_uuid()::text, 1, 8);
    insert into public.shop_employee_credentials (shop_id, username, password_hash)
    values (v_primary_shop_id, v_username, 'local-test-placeholder');
    raise exception 'TEST_FAILED: un code employé au-delà du quota a été créé.';
  exception when others then
    if position('STOKMO_QUOTA_STAFF_EXCEEDED' in sqlerrm) = 0 then
      raise;
    end if;
  end;
  raise notice 'OK : la limite de deux codes employés est appliquée.';

  begin
    insert into public.products (shop_id, code, name, price)
    values (
      v_excess_shop_id,
      'LOCK-' || substr(gen_random_uuid()::text, 1, 8),
      'Test boutique verrouillée',
      0
    );
    raise exception 'TEST_FAILED: une écriture dans une boutique hors quota a été acceptée.';
  exception when others then
    if position('STOKMO_SHOP_LOCKED_DOWNGRADE' in sqlerrm) = 0 then
      raise;
    end if;
  end;
  raise notice 'OK : une boutique excédentaire est en lecture seule sous Solo.';

  insert into public.payments (owner_id, plan, amount_xof, currency, provider)
  values (v_owner_id, 'solo', 5000, 'XOF', 'geniuspay')
  returning id into v_payment_id;

  select public.process_geniuspay_webhook(
    v_payment_id,
    'local-test-failed:' || gen_random_uuid()::text,
    'transaction.failed',
    'local-failed-' || gen_random_uuid()::text,
    5000,
    'XOF',
    'FAILED'
  ) into v_webhook_processed;
  if not coalesce(v_webhook_processed, false) then
    raise exception 'TEST_FAILED: le refus GeniusPay de test n''a pas été enregistré.';
  end if;

  select public.process_geniuspay_webhook(
    v_payment_id,
    'local-test-success:' || gen_random_uuid()::text,
    'transaction.completed',
    'local-success-' || gen_random_uuid()::text,
    5000,
    'XOF',
    'SUCCESS'
  ) into v_webhook_processed;
  if not coalesce(v_webhook_processed, false) then
    raise exception 'TEST_FAILED: le succès valide après un refus n''a pas activé la formule.';
  end if;

  select subscriptions.current_period_ends_at into v_period_end
  from public.owner_subscriptions subscriptions
  where subscriptions.owner_id = v_owner_id;

  select public.process_geniuspay_webhook(
    v_payment_id,
    (
      select events.event_key
      from public.geniuspay_webhook_events events
      where events.payment_id = v_payment_id
        and events.event_name = 'transaction.completed'
    ),
    'transaction.completed',
    (
      select events.transaction_id
      from public.geniuspay_webhook_events events
      where events.payment_id = v_payment_id
        and events.event_name = 'transaction.completed'
    ),
    5000,
    'XOF',
    'SUCCESS'
  ) into v_webhook_processed;
  if coalesce(v_webhook_processed, true) then
    raise exception 'TEST_FAILED: le même événement a été traité plusieurs fois.';
  end if;

  if (select subscriptions.current_period_ends_at
      from public.owner_subscriptions subscriptions
      where subscriptions.owner_id = v_owner_id) is distinct from v_period_end then
    raise exception 'TEST_FAILED: un événement répété a prolongé la formule.';
  end if;
  raise notice 'OK : un succès après un refus est accepté une seule fois.';

  insert into public.payments (owner_id, plan, amount_xof, currency, provider)
  values (v_owner_id, 'solo', 5000, 'XOF', 'geniuspay')
  returning id into v_late_payment_id;
  update public.payments
  set created_at = now() - interval '16 minutes'
  where id = v_late_payment_id;

  select public.process_geniuspay_webhook(
    v_late_payment_id,
    'local-test-late-success:' || gen_random_uuid()::text,
    'transaction.completed',
    'local-late-success-' || gen_random_uuid()::text,
    5000,
    'XOF',
    'SUCCESS'
  ) into v_webhook_processed;
  if coalesce(v_webhook_processed, true)
     or not exists (
       select 1
       from public.payments payments
       join public.geniuspay_payment_reviews reviews on reviews.payment_id = payments.id
       where payments.id = v_late_payment_id
         and payments.status = 'cancelled'
         and payments.provider_status = 'LATE_VERIFIED_SUCCESS_REVIEW'
         and payments.manual_review_required
         and reviews.review_status = 'open'
     ) then
    raise exception 'TEST_FAILED: le succès confirmé tardivement n''a pas été mis en vérification manuelle.';
  end if;
  if has_column_privilege('authenticated', 'public.payments', 'provider_status', 'SELECT')
     or has_column_privilege('authenticated', 'public.payments', 'provider_tx_id', 'SELECT') then
    raise exception 'TEST_FAILED: un compte authentifié peut lire des détails internes du paiement.';
  end if;
  if (select subscriptions.current_period_ends_at
      from public.owner_subscriptions subscriptions
      where subscriptions.owner_id = v_owner_id) is distinct from v_period_end then
    raise exception 'TEST_FAILED: un succès tardif a activé ou prolongé l''abonnement.';
  end if;
  begin
    perform *
    from public.begin_geniuspay_payment(v_owner_id, 'solo');
    raise exception 'TEST_FAILED: un nouveau paiement a été autorisé pendant une vérification manuelle.';
  exception when others then
    if position('STOKMO_PAYMENT_REVIEW_REQUIRED' in sqlerrm) = 0 then
      raise;
    end if;
  end;
  raise notice 'OK : un succès tardif est signalé, non activé et bloque un nouveau paiement.';

  update public.owner_subscriptions subscriptions
  set plan_id = plans.id,
      status = 'active',
      current_period_ends_at = now() + interval '30 days'
  from public.subscription_plans plans
  where subscriptions.owner_id = v_owner_id
    and plans.code = 'croissance';

  select state.* into v_state
  from public.get_owner_subscription_state(v_owner_id) state;

  if not coalesce(v_state.is_current, false)
     or v_state.max_shops <> 5
     or public.shop_is_locked_by_subscription(v_excess_shop_id) then
    raise exception 'TEST_FAILED: le renouvellement simulé n''a pas rétabli l''accès Croissance.';
  end if;
  raise notice 'OK : le renouvellement simulé restaure l''accès Croissance.';
end;
$test$;

rollback;
