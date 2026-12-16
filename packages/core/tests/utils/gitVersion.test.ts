import { describe, expect, it } from "vitest";

import { parseGitVersion, supportsTodoUpdateRef } from "@ging/core/backend/utils/gitVersion";

// The git version reading the backend shares (#701): `git --version`'s line as
// git and its distributions print it, and the 2.38 line the sequencer todo's
// `update-ref` command first shipped in (git's RelNotes/2.38.0.txt).

describe("parseGitVersion", () => {
  it("reads the release from git's own line", () => {
    expect(parseGitVersion("git version 2.51.1\n")).toEqual({ major: 2, minor: 51, patch: 1 });
    expect(parseGitVersion("git version 2.38.0")).toEqual({ major: 2, minor: 38, patch: 0 });
  });

  it("reads past a vendor's suffix", () => {
    expect(parseGitVersion("git version 2.39.3 (Apple Git-146)")).toEqual({
      major: 2,
      minor: 39,
      patch: 3
    });
    expect(parseGitVersion("git version 2.45.1.windows.1")).toEqual({
      major: 2,
      minor: 45,
      patch: 1
    });
  });

  it("reads a release without a patch number as patch 0", () => {
    expect(parseGitVersion("git version 2.40")).toEqual({ major: 2, minor: 40, patch: 0 });
  });

  it("answers null for a line that names no version", () => {
    expect(parseGitVersion("")).toBeNull();
    expect(parseGitVersion("git: unknown")).toBeNull();
    expect(parseGitVersion("git version")).toBeNull();
  });
});

describe("supportsTodoUpdateRef", () => {
  it("refuses every 2.37 release", () => {
    expect(supportsTodoUpdateRef("git version 2.37.0")).toBe(false);
    expect(supportsTodoUpdateRef("git version 2.37.7")).toBe(false);
    expect(supportsTodoUpdateRef("git version 2.37.1 (Apple Git-137.1)")).toBe(false);
  });

  it("accepts 2.38.0 and later", () => {
    expect(supportsTodoUpdateRef("git version 2.38.0")).toBe(true);
    expect(supportsTodoUpdateRef("git version 2.51.1")).toBe(true);
    expect(supportsTodoUpdateRef("git version 2.39.3 (Apple Git-146)")).toBe(true);
    expect(supportsTodoUpdateRef("git version 3.0.0")).toBe(true);
  });

  it("refuses older majors and a line it cannot read", () => {
    expect(supportsTodoUpdateRef("git version 1.9.5")).toBe(false);
    expect(supportsTodoUpdateRef("git: unknown")).toBe(false);
  });
});
