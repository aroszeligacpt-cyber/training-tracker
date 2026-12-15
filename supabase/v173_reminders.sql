-- AT Fitness v173 — Custom reminders + Web Push.
-- Run once in Supabase → SQL Editor. Safe to run more than once (no drops of data, no destructive changes).
-- Model: each browser/home-screen install has a random device_id + device secret (kept in localStorage).
-- Works WITHOUT an account: the app writes only through the security-definer RPCs below, which check the
-- device secret (stored as a SHA-256 hash). Signed-in users are also linked via owner = auth.uid() and can
-- read their own rows directly (RLS). Nobody can read/write other devices' rows; the anon/authenticated
-- roles have no direct insert/update/delete on these tables. The send-reminders Edge Function uses the service role.

create table if not exists public.push_subscriptions (
  device_id   uuid primary key,
  secret_hash text not null,
  owner       uuid references auth.users(id) on delete set null,
  endpoint    text,
  p256dh      text,
  auth        text,
  tz          text not null default 'UTC',
  user_agent  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists push_subscriptions_owner_idx on public.push_subscriptions (owner);

create table if not exists public.reminders (
  id            uuid primary key,
  device_id     uuid not null,
  owner         uuid references auth.users(id) on delete cascade,
  message       text not null check (char_length(message) between 1 and 200),
  rep           text not null check (rep in ('once','daily','days')),
  time          text not null check (time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  on_date       date,
  days          smallint[],
  tz            text not null default 'UTC',
  enabled       boolean not null default true,
  next_fire_at  timestamptz,
  last_fired_at timestamptz,
  updated_at    timestamptz not null default now()
);
create index if not exists reminders_due_idx on public.reminders (next_fire_at) where enabled;
create index if not exists reminders_device_idx on public.reminders (device_id);
create index if not exists reminders_owner_idx on public.reminders (owner);

alter table public.push_subscriptions enable row level security;
alter table public.reminders enable row level security;
revoke all on public.push_subscriptions from anon, public, authenticated;
revoke all on public.reminders from anon, public, authenticated;
grant select (device_id, owner, tz, created_at, updated_at) on public.push_subscriptions to authenticated;
grant select on public.reminders to authenticated;
drop policy if exists push_subscriptions_own on public.push_subscriptions;
drop policy if exists reminders_own on public.reminders;
create policy push_subscriptions_own on public.push_subscriptions for select to authenticated using (owner = auth.uid());
create policy reminders_own on public.reminders for select to authenticated using (owner = auth.uid());

-- Internal: verify (or first-time register) a device. Raises if the secret does not match.
create or replace function public.atf_dev_check(p_device uuid, p_secret text, p_tz text)
returns void language plpgsql security definer set search_path = public as $$
declare h text := encode(sha256(convert_to(coalesce(p_secret,''),'UTF8')),'hex'); cur text;
begin
  if p_device is null or char_length(coalesce(p_secret,'')) < 32 then raise exception 'bad device' using errcode = '22023'; end if;
  select secret_hash into cur from push_subscriptions where device_id = p_device for update;
  if not found then
    insert into push_subscriptions(device_id, secret_hash, owner, tz) values (p_device, h, auth.uid(), coalesce(nullif(p_tz,''),'UTC'));
  elsif cur <> h then
    raise exception 'device secret mismatch' using errcode = '42501';
  else
    update push_subscriptions set tz = coalesce(nullif(p_tz,''), tz), owner = coalesce(auth.uid(), owner), updated_at = now() where device_id = p_device;
  end if;
end $$;
revoke all on function public.atf_dev_check(uuid,text,text) from public, anon, authenticated;

-- Save this device's push subscription (p_sub = PushSubscription.toJSON()) or clear it (p_sub = null).
create or replace function public.atf_push_set(p_device uuid, p_secret text, p_tz text, p_sub jsonb, p_ua text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform atf_dev_check(p_device, p_secret, p_tz);
  if p_sub is null or coalesce(p_sub->>'endpoint','') = '' then
    update push_subscriptions set endpoint = null, p256dh = null, auth = null, updated_at = now() where device_id = p_device;
  else
    if left(p_sub->>'endpoint', 8) <> 'https://' or char_length(p_sub->>'endpoint') > 1000 then raise exception 'bad endpoint' using errcode = '22023'; end if;
    update push_subscriptions set endpoint = p_sub->>'endpoint', p256dh = p_sub->'keys'->>'p256dh', auth = p_sub->'keys'->>'auth',
      user_agent = left(p_ua, 300), updated_at = now() where device_id = p_device;
  end if;
end $$;

-- Replace this device's reminders with the given list (max 50). Each item:
-- {id, message, rep:'once'|'daily'|'days', time:'HH:MM', date:'YYYY-MM-DD'|null, days:[0..6]|null, enabled, next_fire_at:ISO|null}
create or replace function public.atf_rem_sync(p_device uuid, p_secret text, p_tz text, p_reminders jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare n int; tz text := coalesce(nullif(p_tz,''),'UTC');
begin
  perform atf_dev_check(p_device, p_secret, p_tz);
  if jsonb_typeof(coalesce(p_reminders,'[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_reminders,'[]'::jsonb)) > 50 then
    raise exception 'too many reminders' using errcode = '22023'; end if;
  delete from reminders where device_id = p_device
    and id not in (select (x->>'id')::uuid from jsonb_array_elements(coalesce(p_reminders,'[]'::jsonb)) x);
  insert into reminders as r (id, device_id, owner, message, rep, time, on_date, days, tz, enabled, next_fire_at, updated_at)
  select (x->>'id')::uuid, p_device, auth.uid(), left(x->>'message', 200), x->>'rep', x->>'time',
         nullif(x->>'date','')::date,
         case when jsonb_typeof(x->'days') = 'array' then array(select jsonb_array_elements_text(x->'days')::smallint) end,
         tz, coalesce((x->>'enabled')::boolean, true), nullif(x->>'next_fire_at','')::timestamptz, now()
  from jsonb_array_elements(coalesce(p_reminders,'[]'::jsonb)) x
  on conflict (id) do update set message = excluded.message, rep = excluded.rep, time = excluded.time, on_date = excluded.on_date,
    days = excluded.days, tz = excluded.tz, enabled = excluded.enabled, next_fire_at = excluded.next_fire_at,
    owner = coalesce(excluded.owner, r.owner), updated_at = now()
  where r.device_id = p_device;
  select count(*) into n from reminders where device_id = p_device;
  return n;
end $$;

grant execute on function public.atf_push_set(uuid,text,text,jsonb,text) to anon, authenticated;
grant execute on function public.atf_rem_sync(uuid,text,text,jsonb) to anon, authenticated;
