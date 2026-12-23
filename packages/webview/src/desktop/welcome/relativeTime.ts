/** The units a time is said in, the largest first, and how long each is. */
const UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ["year", 365 * 86_400_000],
  ["month", 30 * 86_400_000],
  ["week", 7 * 86_400_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000]
];

/** How long before `now` the time `at` was (both epoch ms), said in `locale`
 *  in the largest unit it fills: "3 hours ago", "yesterday". Less than a
 *  minute, or a time still to come (a file dated ahead, a clock set back), is
 *  "now". */
export function relativeTime(at: number, now: number, locale: string): string {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const passed = now - at;
  const [unit, length] = UNITS.find(([, ms]) => passed >= ms) ?? ["second", Infinity];
  return format.format(-Math.floor(Math.max(0, passed) / length), unit);
}
