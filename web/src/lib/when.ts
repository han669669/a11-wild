/** A time on the reader's own clock, with the time zone named, so that no one has to guess it. */
const WHEN = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });
const ZONE = new Intl.DateTimeFormat("en-GB", { timeZoneName: "short" });

export function when(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const zone = ZONE.formatToParts(date).find((part) => part.type === "timeZoneName")?.value;
  return zone ? `${WHEN.format(date)} ${zone}` : WHEN.format(date);
}

const MONEY_2 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MONEY_3 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
export const usd = (amount: number): string => `US$${(amount !== 0 && Math.abs(amount) < 0.01 ? MONEY_3 : MONEY_2).format(amount)}`;

const DAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** A day given as YYYY-MM-DD, in words. */
export function dayName(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : DAY.format(date);
}
