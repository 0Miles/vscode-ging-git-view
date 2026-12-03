import { describe, expect, it } from "vitest";

import { isRefNameInvalid } from "@ging/shared/backend/utils/refName";

// The ref name rule the host and the page share (#509), from git's
// check-ref-format rules.

describe("isRefNameInvalid", () => {
  it("lets a plain or slashed name through, and the same name twice", () => {
    for (const name of ["main", "feature/x", "v1.2", "a-b_c"]) {
      expect(isRefNameInvalid(name), name).toBe(false);
    }
    // A global rule asked twice answers the same: no `lastIndex` kept.
    expect(isRefNameInvalid("feature/x")).toBe(false);
  });

  it("refuses what git refuses", () => {
    for (const name of [
      "",
      "-x",
      "/x",
      "x/",
      "x.",
      "a..b",
      "a//b",
      "a/.b",
      "a b",
      "a~b",
      "a^b",
      "a:b",
      "a?b",
      "a*b",
      "a[b",
      "a\\b",
      "a@{b",
      "x.lock",
      "@"
    ]) {
      expect(isRefNameInvalid(name), name).toBe(true);
    }
  });
});
