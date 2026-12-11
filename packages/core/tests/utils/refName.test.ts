import { describe, expect, it } from "vitest";

import * as refName from "@ging/shared/backend/utils/refName";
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

describe("the rule's one entry point (#616)", () => {
  // The page's dialogs and the host's prompts ask the same question —
  // "empty, or not a ref name" — so the module answers only that: no pattern
  // of its own for a caller to test half of.
  it("is all the module offers", () => {
    expect(Object.keys(refName)).toEqual(["isRefNameInvalid"]);
  });

  it("refuses the empty name and an invalid one alike, asked in any order", () => {
    expect([isRefNameInvalid(""), isRefNameInvalid("a b"), isRefNameInvalid("ok")]).toEqual([
      true,
      true,
      false
    ]);
    expect([isRefNameInvalid("ok"), isRefNameInvalid(""), isRefNameInvalid("a b")]).toEqual([
      false,
      true,
      true
    ]);
  });
});
