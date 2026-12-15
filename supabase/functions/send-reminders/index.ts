// AT Fitness v173 — send-reminders Edge Function.
// Called every minute by pg_cron (see supabase/v173_reminders_cron.sql). Finds due reminders,
// sends Web Push (VAPID), advances next_fire_at by the repeat rule in the user's timezone,
// and deletes dead subscriptions (404/410).
// Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:...), CRON_SECRET.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided automatically by Supabase.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";
import { nextFire, validTz } from "./schedule.ts";

const STALE_MS = 30 * 60 * 1000; // a reminder more than 30 min late is skipped (advanced, not sent)
const APP_URL = Deno.env.get("APP_URL") ?? "https://aroszeligacpt-cyber.github.io/training-tracker/";

webpush.setVapidDetails(
  Deno.env.get("VAPID_SUBJECT") ?? "mailto:support@atfitnessapp.com",
  Deno.env.get("VAPID_PUBLIC_KEY")!,
  Deno.env.get("VAPID_PRIVATE_KEY")!,
);
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

type Rem = { id: string; device_id: string; message: string; rep: "once" | "daily" | "days"; time: string; on_date: string | null; days: number[] | null; tz: string; next_fire_at: string };
type Sub = { device_id: string; endpoint: string | null; p256dh: string | null; auth: string | null };

Deno.serve(async (req) => {
  const secret = Deno.env.get("CRON_SECRET");
  if (!secret || req.headers.get("x-cron-secret") !== secret) return new Response("forbidden", { status: 403 });
  const now = Date.now();
  const { data: due, error } = await db.from("reminders")
    .select("id,device_id,message,rep,time,on_date,days,tz,next_fire_at")
    .eq("enabled", true).lte("next_fire_at", new Date(now).toISOString())
    .order("next_fire_at").limit(500);
  if (error) return Response.json({ error: error.message }, { status: 500 });
  const rems = (due ?? []) as Rem[];
  const devs = [...new Set(rems.map((r) => r.device_id))];
  const subs = new Map<string, Sub>();
  if (devs.length) {
    const { data } = await db.from("push_subscriptions").select("device_id,endpoint,p256dh,auth").in("device_id", devs).not("endpoint", "is", null);
    for (const s of (data ?? []) as Sub[]) subs.set(s.device_id, s);
  }
  let sent = 0, skipped = 0, dead = 0;
  for (const r of rems) {
    const tz = validTz(r.tz);
    const nx = nextFire({ rep: r.rep, time: r.time, date: r.on_date, days: r.days }, tz, now);
    // Claim the row first (only if nobody else advanced it), so overlapping runs never double-send.
    const { data: claimed } = await db.from("reminders")
      .update({ next_fire_at: nx ? new Date(nx).toISOString() : null, enabled: nx !== null, last_fired_at: new Date(now).toISOString() })
      .eq("id", r.id).eq("next_fire_at", r.next_fire_at).select("id");
    if (!claimed?.length) continue;
    const s = subs.get(r.device_id);
    if (!s || !s.endpoint || !s.p256dh || !s.auth || now - Date.parse(r.next_fire_at) > STALE_MS) { skipped++; continue; }
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title: "AT Fitness", body: r.message, tag: "atf-rem-" + r.id, url: APP_URL }),
        { TTL: 3600, urgency: "high" },
      );
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) {
        await db.from("push_subscriptions").delete().eq("device_id", r.device_id).eq("endpoint", s.endpoint);
        subs.delete(r.device_id); dead++;
      } else console.error("push failed", code, (e as Error).message);
    }
  }
  return Response.json({ due: rems.length, sent, skipped, dead });
});
