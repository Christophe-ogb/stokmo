begin;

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
  if p_password is null or char_length(p_password) < 8 or char_length(p_password) > 128 then
    raise exception 'Le mot de passe doit contenir entre 8 et 128 caractères.';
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
  if p_password is null or char_length(p_password) < 8 or char_length(p_password) > 128 then
    raise exception 'Le mot de passe doit contenir entre 8 et 128 caractères.';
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

commit;
