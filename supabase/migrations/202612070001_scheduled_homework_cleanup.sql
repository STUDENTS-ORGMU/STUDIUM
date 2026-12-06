-- Server-side homework cleanup; independent of the client app.
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
select vault.create_secret(encode(gen_random_bytes(32), 'hex'), 'studium_homework_cleanup_secret')
where not exists (select 1 from vault.decrypted_secrets where name = 'studium_homework_cleanup_secret');
create or replace function public.studium_verify_homework_cleanup_secret(p_secret text)
returns boolean language sql security definer set search_path = public, vault as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'studium_homework_cleanup_secret' and decrypted_secret = p_secret);
$$;
revoke all on function public.studium_verify_homework_cleanup_secret(text) from public, anon, authenticated;
grant execute on function public.studium_verify_homework_cleanup_secret(text) to service_role;
select cron.unschedule(jobid) from cron.job where jobname = 'studium-expired-homework-cleanup';
select cron.schedule('studium-expired-homework-cleanup', '*/15 * * * *', $job$
  select net.http_post(
    url := 'https://ayqqjmnmostfyvgdjidf.supabase.co/functions/v1/cleanup-expired-homework',
    headers := jsonb_build_object('Content-Type','application/json','x-studium-cron-secret',
      (select decrypted_secret from vault.decrypted_secrets where name='studium_homework_cleanup_secret' limit 1)),
    body := '{}'::jsonb
  );
$job$);
