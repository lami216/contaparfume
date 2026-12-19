/** Wall time on the shop computer. Only the reporting date is shifted.
 * Never change the instant used for recording, permissions or expiry. */
export const MIDNIGHT = "00:00";
export function validDayCutoff(value: unknown): value is string {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function beforeShopCutoff(date: Date, cutoff: unknown) {
  return validDayCutoff(cutoff) && date.getHours() * 60 + date.getMinutes() <
    Number(cutoff.slice(0, 2)) * 60 + Number(cutoff.slice(3));
}

export function shopDayAt(date: Date, dayCutoff: string = MIDNIGHT): string {
  if (!Number.isFinite(date.valueOf())) throw new RangeError("Invalid recording date");
  // Subtract a calendar day, not 24 hours, across DST and month/year boundaries.
  const offset = beforeShopCutoff(date, dayCutoff) ? 1 : 0;
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate() - offset)).toISOString().slice(0, 10);
}

/** Persist the rule with the entry so editing the setting never reorders past days. */
export function cutoffFields(dayCutoff: unknown): { dayCutoff?: string } {
  return validDayCutoff(dayCutoff) && dayCutoff !== MIDNIGHT ? { dayCutoff } : {};
}
