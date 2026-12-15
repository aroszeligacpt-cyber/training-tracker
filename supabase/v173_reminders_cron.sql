-- AT Fitness v173 — run the send-reminders Edge Function every minute (pg_cron + pg_net).
-- Run in Supabase SQL Editor AFTER v173_reminders.sql and AFTER deploying the function.
-- 1) Replace PASTE_THE_SAME_CRON_SECRET with the value you set as the function secret CRON_SECRET.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select vault.create_secret('PASTE_THE_SAME_CRON_SECRET', 'atf_cron_secret', 'AT Fitness send-reminders cron secret')
where not exists (select 1 from vault.secrets where name = 'atf_cron_secret');
-- 2) Schedule (re-running replaces the job of the same name).
select cron.schedule('atf-send-reminders', '* * * * *', $job$
  select net.http_post(
    url := 'https://zqmorfrtnmcpfgeqligp.supabase.co/functions/v1/send-reminders',
    headers := jsonb_build_object('Content-Type','application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'atf_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000);
$job$);
-- Check:  select * from cron.job_run_details order by start_time desc limit 5;
--         select id, status_code, content from net._http_response order by id desc limit 5;
-- Stop:   select cron.unschedule('atf-send-reminders');
