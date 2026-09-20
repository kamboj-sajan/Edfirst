/**
 * Timezone-aware day handling.
 *
 * Streaks and the daily check-in are defined in the *profile* timezone, not
 * the server's and not the browser's, so the same rule applies wherever the
 * student happens to be.
 */

/** `YYYY-MM-DD` for an instant, resolved in the given IANA timezone. */
export function localDate(at: Date | string, timezone: string): string {
  const d = typeof at === 'string' ? new Date(at) : at;
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    });
    return fmt.format(d);
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(d);
  }
}

/** Whole days between two `YYYY-MM-DD` strings (b - a). */
export function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  const au = Date.UTC(ay!, (am ?? 1) - 1, ad ?? 1);
  const bu = Date.UTC(by!, (bm ?? 1) - 1, bd ?? 1);
  return Math.round((bu - au) / 86_400_000);
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const u = new Date(Date.UTC(y!, (m ?? 1) - 1, (d ?? 1) + days));
  return u.toISOString().slice(0, 10);
}

/** Instant of the next local midnight, used to schedule streak reminders. */
export function nextLocalMidnight(at: Date, timezone: string): Date {
  const today = localDate(at, timezone);
  const tomorrow = addDays(today, 1);
  // Find the UTC instant whose local date first equals `tomorrow`.
  let lo = at.getTime();
  let hi = lo + 48 * 3600_000;
  for (let i = 0; i < 48; i++) {
    const mid = Math.floor((lo + hi) / 2);
    if (localDate(new Date(mid), timezone) >= tomorrow) hi = mid; else lo = mid;
  }
  return new Date(hi);
}

/** Monday 00:00 UTC of the ISO week containing `at`. Leaderboard periods. */
export function weekStart(at: Date = new Date()): string {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString();
}

export const nowIso = (): string => new Date().toISOString();

export function formatTimestamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${m}:${String(r).padStart(2, '0')}`;
}
