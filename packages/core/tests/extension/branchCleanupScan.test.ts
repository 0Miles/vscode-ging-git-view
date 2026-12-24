import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createBranchCleanup } from "@ging/core/extension/branchCleanupService";
import {
  type BranchFactsDeps,
  createBranchFacts,
  createGitSnapshotReader
} from "@ging/core/extension/branchFacts";

import { git, makeRepo, rmrf } from "@ging/core/tests/helpers";

// The deep check (#475): one read of the branch facts serves the payload
// before the scan and the one after it. Read again, they came from git a second
// time whenever the scan outlasted the facts' coalescing window (1s), which it
// does on any repository with a few branches.

let repo: string;

beforeAll(() => {
  repo = makeRepo();
  for (const branch of ["wip", "other"]) {
    git(["checkout", "-q", "-b", branch, "main"], repo);
    fs.writeFileSync(path.join(repo, branch), branch);
    git(["add", branch], repo);
    git(["commit", "-qm", branch], repo);
  }
  git(["checkout", "-q", "main"], repo);
});

afterAll(() => rmrf(repo));

/** The payload of a deep check of `r`, showing its remote branches or not. */
async function scanned(r: string, showRemote: boolean) {
  const gitClientFor = (at: string) => simpleGit(at);
  const cleanup = createBranchCleanup({
    branchFacts: createBranchFacts({
      readSnapshot: createGitSnapshotReader({ gitClientFor, gitPath: () => "git" }),
      filterStore: { has: () => false, get: () => [], set: () => true },
      resolveShowRemote: () => showRemote,
      resolveExemptPatterns: () => [],
      resolveInactiveThresholdDays: () => 0,
      resolveShowSpecificBranches: () => [],
      resolveShowCurrentBranchByDefault: () => false,
      nowMs: () => Date.now()
    }),
    gitClientFor,
    resolveShowRemote: () => showRemote,
    resolveExemptPatterns: () => [],
    dateType: () => "Author Date"
  });
  const { payload } = await cleanup.scan(r, { isCancelled: () => false, onProgress: () => {} });
  return payload;
}

describe("the branch cleanup scan", () => {
  it("reads the branch facts once, however long the scan takes", async () => {
    const reader = createGitSnapshotReader({
      gitClientFor: (r: string) => simpleGit(r),
      gitPath: () => "git"
    });
    let reads = 0;
    // Every look at the clock is ten seconds on: past the window each time.
    let now = 0;
    const deps: BranchFactsDeps = {
      readSnapshot: (r, showRemote) => {
        reads++;
        return reader(r, showRemote);
      },
      filterStore: { has: () => false, get: () => [], set: () => true },
      resolveShowRemote: () => false,
      resolveExemptPatterns: () => [],
      resolveInactiveThresholdDays: () => 0,
      resolveShowSpecificBranches: () => [],
      resolveShowCurrentBranchByDefault: () => false,
      nowMs: () => (now += 10_000)
    };
    const cleanup = createBranchCleanup({
      branchFacts: createBranchFacts(deps),
      gitClientFor: (r) => simpleGit(r),
      resolveShowRemote: () => false,
      resolveExemptPatterns: () => [],
      dateType: () => "Author Date"
    });

    const { payload, cancelled } = await cleanup.scan(repo, {
      isCancelled: () => false,
      onProgress: () => {}
    });

    expect(cancelled).toBe(false);
    expect(payload.defaultBranch).toBe("main");
    expect(payload.scannable).toBeGreaterThan(0);
    expect(reads).toBe(1);
  });

  // #781: git prefers a tag over a branch of the same name, and both of these
  // put a branch with unmerged work on the list, pre-ticked.
  it.each([
    ["the branch", "wip", "refs/heads/main"],
    ["the default branch", "main", "refs/heads/wip"]
  ])("does not propose unmerged work when a tag is named like %s", async (_which, tag, at) => {
    git(["tag", tag, at], repo);
    try {
      const payload = await scanned(repo, false);

      expect(payload.defaultBranch).toBe("main");
      expect(payload.candidates).toEqual([]);
      expect(payload.scannable).toBe(2);
    } finally {
      git(["tag", "-d", tag], repo);
    }
  });

  it("does not propose the remote's default branch when its HEAD names a local one", async () => {
    const r = makeRepo();
    try {
      git(["update-ref", "refs/remotes/origin/main", "refs/heads/main"], r);
      git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/heads/main"], r);
      const payload = await scanned(r, true);
      expect(payload.defaultBranch).toBe("remotes/origin/main");
      expect(payload.candidates).toEqual([]);
    } finally {
      rmrf(r);
    }
  });
});
