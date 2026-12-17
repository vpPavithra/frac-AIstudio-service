// Days and months on the report clock (REPORT_UTC_OFFSET_MINUTES, IST by default). Pure. Used by the cost report and by
// the monthly AI limit, so both agree on when a month starts.
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** "2026-12-17": the day an instant falls on, on the report clock. */
export const dayOf = (at: string | Date, offsetMinutes: number): string =>
  new Date(new Date(at).getTime() + offsetMinutes * MINUTE_MS).toISOString().slice(0, 10);

/** The instant a report-clock day ("2026-12-17") starts. */
export const startOfDay = (day: string, offsetMinutes: number): Date => new Date(Date.parse(`${day}T00:00:00Z`) - offsetMinutes * MINUTE_MS);

/** The instant the day after `day` starts, i.e. the exclusive end of that day. */
export const endOfDay = (day: string, offsetMinutes: number): Date => new Date(startOfDay(day, offsetMinutes).getTime() + DAY_MS);

/** The instant the month containing `now` starts; `add` = 1 gives the next month. */
export function startOfMonth(now: Date, offsetMinutes: number, add = 0): Date {
  const local = new Date(now.getTime() + offsetMinutes * MINUTE_MS);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + add, 1) - offsetMinutes * MINUTE_MS);
}
