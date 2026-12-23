import { describe, expect, it } from "vitest";

import { relativeTime } from "@ging/webview/desktop/welcome/relativeTime";

// How the Home page's recent changes say when each worktree changed (#763).

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("relativeTime", () => {
  it.each([
    [0, "now"],
    [59_999, "now"],
    [MINUTE, "1 minute ago"],
    [59 * MINUTE + 59_999, "59 minutes ago"],
    [HOUR, "1 hour ago"],
    [23 * HOUR, "23 hours ago"],
    [DAY, "yesterday"],
    [6 * DAY, "6 days ago"],
    [7 * DAY, "last week"],
    [29 * DAY, "4 weeks ago"],
    [30 * DAY, "last month"],
    [364 * DAY, "12 months ago"],
    [365 * DAY, "last year"],
    [800 * DAY, "2 years ago"]
  ])("says %i ms ago as %s", (passed, said) => {
    expect(relativeTime(NOW - passed, NOW, "en")).toBe(said);
  });

  it("says a time still to come as now", () => {
    expect(relativeTime(NOW + 3 * DAY, NOW, "en")).toBe("now");
  });

  it("speaks the language given, as the host names it", () => {
    expect(relativeTime(NOW - 5 * MINUTE, NOW, "zh-tw")).toBe("5 分鐘前");
    expect(relativeTime(NOW - 5 * MINUTE, NOW, "zh-cn")).toBe("5分钟前");
  });
});
