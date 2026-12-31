const SECONDS_PER_DAY = 86_400;

/** The whole days since `lastActivitySec`, as every "idle for N days" counts
 *  them. A date in the future, from a clock that was off, is none. */
export function idleDays(lastActivitySec: number, nowSec: number): number {
  return Math.floor(Math.max(0, nowSec - lastActivitySec) / SECONDS_PER_DAY);
}
