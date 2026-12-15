// AT Fitness v173 — reminder schedule maths (timezone-aware). Shared by the Edge Function and tests.
export type Rule = { rep: "once" | "daily" | "days"; time: string; date?: string | null; days?: number[] | null };

function parts(ms: number, tz: string) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(ms))) if (p.type !== "literal") o[p.type] = Number(p.value);
  return { y: o.year, mo: o.month, d: o.day, h: o.hour === 24 ? 0 : o.hour, mi: o.minute, s: o.second };
}
function offset(ms: number, tz: string) {
  const p = parts(ms, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}
/** UTC ms of a wall-clock time in tz (DST gaps roll forward; in the autumn overlap the later instant is used). */
export function localToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const o1 = offset(guess, tz);
  let t = guess - o1;
  const o2 = offset(t, tz);
  if (o2 !== o1) { const t2 = guess - o2; t = offset(t2, tz) === o2 ? t2 : guess - Math.min(o1, o2); }
  return t;
}
export function validTz(tz: string | null | undefined): string {
  try { if (tz) { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } } catch (_) { /* fall through */ }
  return "UTC";
}
/** Next fire time strictly after fromMs, or null (a past one-off or no weekdays). days: 0=Sun..6=Sat */
export function nextFire(r: Rule, tz: string, fromMs: number): number | null {
  tz = validTz(tz);
  const m = /^(\d{1,2}):(\d{2})$/.exec(r.time || "");
  if (!m) return null;
  const h = +m[1], mi = +m[2];
  if (r.rep === "once") {
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(r.date || "");
    if (!dm) return null;
    const t = localToUtc(+dm[1], +dm[2], +dm[3], h, mi, tz);
    return t > fromMs ? t : null;
  }
  const days = r.rep === "daily" ? [0, 1, 2, 3, 4, 5, 6] : (r.days || []);
  if (!days.length) return null;
  const p = parts(fromMs, tz);
  for (let i = 0; i < 9; i++) {
    const c = new Date(Date.UTC(p.y, p.mo - 1, p.d + i));
    if (days.indexOf(c.getUTCDay()) < 0) continue;
    const t = localToUtc(c.getUTCFullYear(), c.getUTCMonth() + 1, c.getUTCDate(), h, mi, tz);
    if (t > fromMs) return t;
  }
  return null;
}
