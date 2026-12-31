import { describe, expect, it } from "vitest";

import {
  detachedHeadsToJudge,
  resolveWorktreeCleanupCandidates,
  type WorktreeCleanupInput
} from "@ging/core/extension/worktreeCleanup";
import type { WorktreeEntry } from "@ging/shared/backend/types";

// #757: the worktrees the worktree cleanup dialog proposes removing, and why.

const DAY = 86_400;
const NOW = 1_800_000_000;
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);
const SHA_D = "d".repeat(40);

function classified(matched: string[]) {
  return { matched: new Set(matched), hidable: new Set(matched) };
}

const nothing = classified([]);

/** A linked worktree on `branch`, or detached at `head` when `branch` is null. */
function linked(
  path: string,
  branch: string | null,
  over: Partial<WorktreeEntry> = {}
): WorktreeEntry {
  return {
    path,
    branch,
    head: over.head ?? SHA_A,
    detached: branch === null,
    bare: false,
    locked: false,
    lockedReason: null,
    prunable: false,
    prunableReason: null,
    ...over
  };
}

const main = linked("/repo", "main");

function input(over: Partial<WorktreeCleanupInput>): WorktreeCleanupInput {
  return {
    worktrees: [main],
    defaultBranch: "main",
    merged: nothing,
    inactive: nothing,
    dates: {},
    detached: { merged: new Set(), dates: {} },
    detachedFrom: new Map(),
    nowSec: NOW,
    inactiveThresholdDays: 30,
    patterns: [],
    ...over
  };
}

function rows(result: ReturnType<typeof resolveWorktreeCleanupCandidates>) {
  return result.candidates.map((c) => [c.path, c.facts]);
}

describe("resolveWorktreeCleanupCandidates: the facts", () => {
  it("marks a worktree merged when its branch is in the merged fact set, hidden or not", () => {
    // The fact set, never the hidable subset: a branch the filter selects is
    // exempt from hiding, and is exactly as merged as any other.
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [main, linked("/wt/done", "done"), linked("/wt/wip", "wip", { head: SHA_B })],
        merged: { matched: new Set(["done"]), hidable: new Set() }
      })
    );
    expect(rows(result)).toEqual([
      ["/wt/done", { merged: true, redundant: false, inactive: false }]
    ]);
  });

  it("marks a worktree redundant when its branch was judged redundant", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [main, linked("/wt/squashed", "squashed")],
        redundant: new Set(["squashed"])
      })
    );
    expect(rows(result)).toEqual([
      ["/wt/squashed", { merged: false, redundant: true, inactive: false }]
    ]);
  });

  it("marks a worktree inactive when its branch is in the inactive fact set", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [main, linked("/wt/old", "old")],
        inactive: { matched: new Set(["old"]), hidable: new Set() }
      })
    );
    expect(rows(result)).toEqual([
      ["/wt/old", { merged: false, redundant: false, inactive: true }]
    ]);
  });

  it("marks a detached worktree merged when its HEAD is an ancestor of the default branch", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [main, linked("/wt/at-a", null), linked("/wt/at-b", null, { head: SHA_B })],
        detached: { merged: new Set([SHA_A]), dates: {} }
      })
    );
    expect(rows(result)).toEqual([
      ["/wt/at-a", { merged: true, redundant: false, inactive: false }]
    ]);
    expect(result.candidates[0]).toMatchObject({ branch: null, head: SHA_A });
  });

  it("marks a detached worktree redundant when its HEAD was judged redundant", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [main, linked("/wt/at-a", null)],
        redundant: new Set([SHA_A])
      })
    );
    expect(rows(result)).toEqual([
      ["/wt/at-a", { merged: false, redundant: true, inactive: false }]
    ]);
  });

  it("marks a detached worktree inactive by its commit date, on the same threshold", () => {
    // Threshold 30 days: 31 days old is inactive, 29 days old is not.
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [
          main,
          linked("/wt/old", null, { head: SHA_A }),
          linked("/wt/new", null, { head: SHA_B }),
          linked("/wt/undated", null, { head: SHA_C })
        ],
        detached: { merged: new Set(), dates: { [SHA_A]: NOW - 31 * DAY, [SHA_B]: NOW - 29 * DAY } }
      })
    );
    expect(rows(result)).toEqual([
      ["/wt/old", { merged: false, redundant: false, inactive: true }]
    ]);
    expect(result.candidates[0].lastActivitySec).toBe(NOW - 31 * DAY);
  });

  it("marks no detached worktree inactive while the inactive rule is off", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [main, linked("/wt/old", null)],
        detached: { merged: new Set(), dates: { [SHA_A]: NOW - 400 * DAY } },
        inactiveThresholdDays: 0
      })
    );
    expect(result.candidates).toEqual([]);
  });

  it("lists every fact that holds when several do", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [main, linked("/wt/both", "both"), linked("/wt/all", null, { head: SHA_B })],
        merged: classified(["both"]),
        inactive: classified(["both"]),
        redundant: new Set([SHA_B]),
        detached: { merged: new Set(), dates: { [SHA_B]: NOW - 90 * DAY } }
      })
    );
    expect(rows(result)).toEqual([
      ["/wt/both", { merged: true, redundant: false, inactive: true }],
      ["/wt/all", { merged: false, redundant: true, inactive: true }]
    ]);
  });

  it("proposes nothing for a worktree no fact holds for", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({ worktrees: [main, linked("/wt/wip", "wip")] })
    );
    expect(result.candidates).toEqual([]);
  });

  it("carries the branch, the HEAD and the last activity on each row", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [main, linked("/wt/done", "done", { head: SHA_D })],
        merged: classified(["done"]),
        dates: { done: 1_700_000_000 }
      })
    );
    expect(result.candidates).toEqual([
      {
        path: "/wt/done",
        branch: "done",
        head: SHA_D,
        facts: { merged: true, redundant: false, inactive: false },
        prunable: false,
        branchExempt: false,
        lastActivitySec: 1_700_000_000
      }
    ]);
  });

  it("dates a row by its own entry only, whatever the branch is named", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [main, linked("/wt/c", "constructor")],
        merged: classified(["constructor"])
      })
    );
    expect(result.candidates[0]).not.toHaveProperty("lastActivitySec");
  });

  it("keeps the order the worktrees were listed in", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [main, linked("/wt/z", "z"), linked("/wt/a", "a"), linked("/wt/m", "m")],
        merged: classified(["a", "m", "z"])
      })
    );
    expect(result.candidates.map((c) => c.path)).toEqual(["/wt/z", "/wt/a", "/wt/m"]);
  });
});

describe("resolveWorktreeCleanupCandidates: the exemptions", () => {
  // Every fact holds for every worktree below, so only an exemption can keep
  // one off the list.
  const everything = {
    merged: classified(["main", "done", "keep/x", "feature"]),
    inactive: classified(["main", "done", "keep/x", "feature"]),
    redundant: new Set(["main", "done", "keep/x", "feature", SHA_A]),
    detached: { merged: new Set([SHA_A]), dates: { [SHA_A]: 1 } }
  };

  it("never proposes the main worktree, even detached", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({ ...everything, worktrees: [linked("/repo", null), linked("/wt/done", "done")] })
    );
    expect(result.candidates.map((c) => c.path)).toEqual(["/wt/done"]);
  });

  it("never proposes a locked worktree", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        ...everything,
        worktrees: [main, linked("/wt/done", "done", { locked: true }), linked("/wt/at", null)]
      })
    );
    expect(result.candidates.map((c) => c.path)).toEqual(["/wt/at"]);
  });

  it("proposes a prunable worktree with no fact, or on an exempt branch, which then has none; a locked one never", () => {
    const none = { merged: false, redundant: false, inactive: false };
    const gone = { prunable: true };
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [
          main,
          linked("/wt/wip", "wip", gone),
          linked("/wt/done", "done", gone),
          linked("/wt/main", "main", gone),
          linked("/wt/keep", "keep/x", gone),
          linked("/wt/at", null, { ...gone, head: SHA_B }),
          linked("/wt/locked", "locked", { locked: true })
        ],
        merged: classified(["done", "main", "keep/x"]),
        inactive: classified(["main", "keep/x"]),
        redundant: new Set(["main", "keep/x"]),
        patterns: ["keep/*"]
      })
    );
    expect(rows(result)).toEqual([
      ["/wt/wip", none],
      ["/wt/done", { ...none, merged: true }],
      ["/wt/main", none],
      ["/wt/keep", none],
      ["/wt/at", none]
    ]);
    expect(result.candidates.every((c) => c.prunable)).toBe(true);
    // Its branch may turn out squash merged; an exempt one is not asked about.
    expect(result.scannable).toEqual(["wip", SHA_B]);
  });

  it("never proposes a worktree on the default branch or its local twin", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        ...everything,
        defaultBranch: "remotes/origin/main",
        worktrees: [
          linked("/repo", "feature"),
          linked("/wt/main", "main"),
          linked("/wt/done", "done")
        ]
      })
    );
    expect(result.candidates.map((c) => c.path)).toEqual(["/wt/done"]);
  });

  it("never proposes a worktree whose branch matches an always-show pattern", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        ...everything,
        patterns: ["keep/*"],
        worktrees: [main, linked("/wt/keep", "keep/x"), linked("/wt/done", "done")]
      })
    );
    expect(result.candidates.map((c) => c.path)).toEqual(["/wt/done"]);
  });

  it("never proposes a worktree whose HEAD a rebase or bisect took off such a branch (#779)", () => {
    const worktrees = [
      main,
      linked("/wt/keep", null),
      linked("/wt/main", null),
      linked("/wt/other", null)
    ];
    const detachedFrom = new Map([
      ["/wt/keep", "keep/x"],
      ["/wt/main", "main"],
      ["/wt/other", "other"]
    ]);
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees,
        detachedFrom,
        detached: { merged: new Set([SHA_A]), dates: {} },
        patterns: ["keep/*"]
      })
    );
    expect(result.candidates.map((c) => [c.path, c.branch])).toEqual([["/wt/other", null]]);
    const unmerged = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [
          main,
          linked("/wt/keep", null, { head: SHA_B }),
          linked("/wt/main", null, { head: SHA_C }),
          linked("/wt/other", null, { head: SHA_D })
        ],
        detachedFrom,
        patterns: ["keep/*"]
      })
    );
    expect(unmerged.scannable).toEqual([SHA_D]);
  });

  it("leaves exempt worktrees out of the deep check too", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [
          linked("/repo", null),
          linked("/wt/locked", "a", { locked: true }),
          linked("/wt/main", "main"),
          linked("/wt/keep", "keep/x"),
          linked("/wt/feature", "feature")
        ],
        patterns: ["keep/*"]
      })
    );
    expect(result.scannable).toEqual(["feature"]);
  });
});

describe("resolveWorktreeCleanupCandidates: the others", () => {
  it("answers apart every other worktree that can be removed, exempt branches marked; never the main or a locked one", () => {
    const worktrees = [
      main,
      linked("/wt/done", "done"),
      linked("/wt/wip", "wip"),
      linked("/wt/main", "main"),
      linked("/wt/keep", "keep/x"),
      linked("/wt/at", null, { head: SHA_B }),
      linked("/wt/locked", "locked", { locked: true })
    ];
    const over = {
      worktrees,
      merged: classified(["done", "main", "keep/x"]),
      patterns: ["keep/*"]
    };
    const result = resolveWorktreeCleanupCandidates(input(over));
    expect(result.candidates.map((c) => c.path)).toEqual(["/wt/done"]);
    expect(result.others.map((c) => [c.path, c.branchExempt])).toEqual([
      ["/wt/wip", false],
      ["/wt/main", true],
      ["/wt/keep", true],
      ["/wt/at", false]
    ]);
    expect(result.others.flatMap((c) => Object.values(c.facts))).not.toContain(true);

    // Found squash merged since: suggested, and no longer among the others.
    const after = resolveWorktreeCleanupCandidates(input({ ...over, redundant: new Set(["wip"]) }));
    expect(after.candidates.map((c) => c.path)).toEqual(["/wt/done", "/wt/wip"]);
    expect(after.others.map((c) => c.path)).toEqual(["/wt/main", "/wt/keep", "/wt/at"]);
  });
});

describe("resolveWorktreeCleanupCandidates: the deep check", () => {
  it("scans every non-exempt worktree not already known merged, by branch or by HEAD", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        worktrees: [
          main,
          linked("/wt/done", "done"),
          linked("/wt/wip", "wip"),
          linked("/wt/at-a", null, { head: SHA_A }),
          linked("/wt/at-b", null, { head: SHA_B }),
          linked("/wt/at-b-too", null, { head: SHA_B })
        ],
        merged: classified(["done"]),
        detached: { merged: new Set([SHA_A]), dates: {} }
      })
    );
    // Two worktrees detached at one commit ask git one question.
    expect(result.scannable).toEqual(["wip", SHA_B]);
  });

  it("disables merged and redundant, and the deep check, with no default branch", () => {
    const result = resolveWorktreeCleanupCandidates(
      input({
        defaultBranch: null,
        worktrees: [
          main,
          linked("/wt/done", "done"),
          linked("/wt/at-a", null, { head: SHA_A }),
          linked("/wt/old", "old")
        ],
        // Whatever the inputs claim, there is nothing to have merged into.
        merged: classified(["done"]),
        redundant: new Set(["done", SHA_A]),
        detached: { merged: new Set([SHA_A]), dates: { [SHA_A]: NOW - 90 * DAY } },
        inactive: classified(["old"])
      })
    );
    expect(result.defaultBranch).toBeNull();
    expect(result.scannable).toEqual([]);
    expect(rows(result)).toEqual([
      ["/wt/at-a", { merged: false, redundant: false, inactive: true }],
      ["/wt/old", { merged: false, redundant: false, inactive: true }]
    ]);
  });
});

describe("detachedHeadsToJudge", () => {
  it("names the HEADs of the detached worktrees that are not exempt, once each", () => {
    expect(
      detachedHeadsToJudge([
        linked("/repo", null, { head: SHA_D }),
        linked("/wt/a", null, { head: SHA_A }),
        linked("/wt/a-too", null, { head: SHA_A }),
        linked("/wt/locked", null, { head: SHA_B, locked: true }),
        linked("/wt/prunable", null, { head: SHA_C, prunable: true }),
        linked("/wt/branch", "x", { head: SHA_C })
      ])
    ).toEqual([SHA_A, SHA_C]);
  });
});
