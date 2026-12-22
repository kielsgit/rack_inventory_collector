// Dates are whole UTC days (days since 1970-01-01) so the plan maths has no time zones or daylight saving in it.
const DAY_MS = 86_400_000;

/** "2026-12-16" to a day number, or null when it is not a real date. */
export function toDay(s: unknown): number | null {
  if (typeof s !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  if (new Date(t).getUTCMonth() !== +m[2] - 1) return null;
  return Math.round(t / DAY_MS);
}

export function fromDay(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}
