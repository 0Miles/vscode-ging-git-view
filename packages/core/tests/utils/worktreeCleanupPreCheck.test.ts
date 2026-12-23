import { describe, expect, it } from "vitest";

import type { WorktreeInProgress } from "@ging/shared/backend/types";
import { isWorktreePreChecked } from "@ging/shared/backend/utils/worktreeCleanup";
import type { WorktreeChanges, WorktreeCleanupCandidate } from "@ging/shared/types";

// Which rows of the worktree cleanup dialog open pre-checked (#757): the ones
// whose content is already on the default branch, and that have nothing a
// removal would lose.

function row(
  facts: Partial<WorktreeCleanupCandidate["facts"]>,
  changes: WorktreeChanges,
  inProgress: WorktreeInProgress | null = null,
  submodules = false
): WorktreeCleanupCandidate {
  return {
    path: "/wt/x",
    branch: "x",
    head: "a".repeat(40),
    facts: { merged: false, redundant: false, inactive: false, ...facts },
    changes,
    inProgress,
    submodules
  };
}

describe("isWorktreePreChecked", () => {
  it("checks a clean merged worktree", () => {
    expect(isWorktreePreChecked(row({ merged: true }, "clean"))).toBe(true);
  });

  it("checks a clean redundant worktree", () => {
    expect(isWorktreePreChecked(row({ redundant: true }, "clean"))).toBe(true);
  });

  it("never checks a worktree that is inactive only, clean or not", () => {
    expect(isWorktreePreChecked(row({ inactive: true }, "clean"))).toBe(false);
  });

  it("never checks a dirty worktree, merged or redundant", () => {
    expect(isWorktreePreChecked(row({ merged: true, inactive: true }, "dirty"))).toBe(false);
    expect(isWorktreePreChecked(row({ redundant: true }, "dirty"))).toBe(false);
  });

  it("never checks a worktree whose changes could not be read", () => {
    expect(isWorktreePreChecked(row({ merged: true, redundant: true }, "unknown"))).toBe(false);
  });

  it("never checks a worktree with an operation in progress, merged or redundant (#779)", () => {
    const rebase = { operation: "rebase", autostash: false } as const;
    const bisect = { operation: "bisect", autostash: false } as const;
    expect(isWorktreePreChecked(row({ merged: true }, "clean", rebase))).toBe(false);
    expect(isWorktreePreChecked(row({ redundant: true }, "clean", bisect))).toBe(false);
  });

  it("never checks a worktree with submodules initialised, merged or redundant (#783)", () => {
    expect(isWorktreePreChecked(row({ merged: true }, "clean", null, true))).toBe(false);
    expect(isWorktreePreChecked(row({ redundant: true }, "clean", null, true))).toBe(false);
  });
});
