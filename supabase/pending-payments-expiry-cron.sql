-- Run after enabling pg_cron in Supabase. Re-running replaces the same job.
do $$
declare
  v_job_id bigint;
begin
  for v_job_id in
    select jobid
    from cron.job
    where jobname in ('expire-unconfirmed-saspay-payments', 'expire-unconfirmed-payments')
  loop
    perform cron.unschedule(v_job_id);
  end loop;

  perform cron.schedule(
    'expire-unconfirmed-payments',
    '* * * * *',
    $job$
      update public.payments
      set status = 'cancelled',
          provider_status = 'NOT_CONFIRMED_15_MIN',
          failed_at = now(),
          updated_at = now()
      where provider in ('saspay', 'geniuspay')
        and status = 'pending'
        and created_at <= now() - interval '15 minutes';
    $job$
  );
end;
$$;
