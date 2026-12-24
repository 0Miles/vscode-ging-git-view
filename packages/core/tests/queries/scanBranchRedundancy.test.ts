import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { scanBranchRedundancy } from "@ging/core/backend/queries/scanBranchRedundancy";

import { git, makeRepo, out, rmrf } from "@ging/core/tests/helpers";

let repo: string;

/** Add `file` and commit it on the current branch. */
function commitFile(file: string, message: string) {
  fs.writeFileSync(path.join(repo, file), file + "\n");
  git(["add", "."], repo);
  git(["commit", "-m", message], repo);
}

beforeAll(() => {
  repo = makeRepo();

  // Squash merge: two commits collapsed into one on main. Ancestry can't see
  // it, so the always-on merged classification calls this branch unmerged —
  // this scan is the half that finds it.
  git(["checkout", "-b", "squashed"], repo);
  commitFile("sq1.txt", "squashed: sq1");
  commitFile("sq2.txt", "squashed: sq2");
  git(["checkout", "main"], repo);
  git(["merge", "--squash", "squashed"], repo);
  git(["commit", "-m", "squash merge"], repo);

  // Genuinely unfinished work: a commit main does not carry in any form.
  git(["checkout", "-b", "wip"], repo);
  commitFile("wip.txt", "wip");
  git(["checkout", "main"], repo);
});

afterAll(() => rmrf(repo));

describe("scanBranchRedundancy", () => {
  it("reports the squash-merged branch and not the one with real work left", async () => {
    const result = await scanBranchRedundancy(simpleGit(repo), {
      branches: ["squashed", "wip"]
    });
    expect(result.redundant).toEqual(["squashed"]);
    expect(result.defaultBranch).toBe("main");
    expect(result.cancelled).toBe(false);
  });

  it("stops early when cancelled, keeping the verdicts already reached", async () => {
    // A scan costs one full in-memory merge per branch, so a large repo has to
    // be interruptible. Stopping is not undoing: what was judged still stands.
    let judged = 0;
    const result = await scanBranchRedundancy(simpleGit(repo), {
      branches: ["squashed", "wip"],
      onProgress: () => judged++,
      isCancelled: () => judged > 0
    });
    expect(result.redundant).toEqual(["squashed"]);
    expect(result.cancelled).toBe(true);
    expect(judged).toBe(1);
  });

  it("reports no basis when the default branch cannot be resolved", async () => {
    // No remote and no branch named like a mainline, so the whole detection
    // chain comes up empty. Merged and redundant alike are then unanswerable —
    // the caller turns that into a stated reason, not a silently short list.
    const empty = makeRepo();
    try {
      git(["branch", "-m", "main", "wip"], empty);
      const result = await scanBranchRedundancy(simpleGit(empty), { branches: ["wip"] });
      expect(result.defaultBranch).toBeNull();
      expect(result.redundant).toEqual([]);
    } finally {
      rmrf(empty);
    }
  });

  it("resolves the basis once for the whole scan, not once per branch", async () => {
    // The reason the scan is affordable enough to offer at all. The
    // single-branch path re-detects the default branch and re-reads its tree
    // every call; across N branches that is 2N extra spawns before any merge
    // starts. Only the merge itself may scale with N.
    const real = simpleGit(repo);
    const calls: string[][] = [];
    const counting = {
      raw: (args: string[]) => {
        calls.push(args);
        return real.raw(args);
      }
    } as unknown as Parameters<typeof scanBranchRedundancy>[0];

    await scanBranchRedundancy(counting, { branches: ["squashed", "wip", "main"] });

    const of = (name: string) => calls.filter((args) => args[0] === name).length;
    expect(of("for-each-ref")).toBe(1);
    expect(
      calls.filter((args) => args[0] === "rev-parse" && args[1].endsWith("^{tree}"))
    ).toHaveLength(1);
    expect(of("merge-tree")).toBe(3);
  });
});

// #781: git prefers a tag over a branch of the same name, so a branch handed
// to it by its short name was judged by the tag's content.
describe("scanBranchRedundancy, when a tag shares a branch's name", () => {
  let tagged: string;

  /** A branch off main with one commit of its own, back on main afterwards. */
  function branchWith(name: string) {
    git(["checkout", "-q", "-b", name, "refs/heads/main"], tagged);
    fs.writeFileSync(path.join(tagged, name + ".txt"), name);
    git(["add", "."], tagged);
    git(["commit", "-qm", name], tagged);
    git(["checkout", "-q", "main"], tagged);
  }

  const scan = (...branches: string[]) => scanBranchRedundancy(simpleGit(tagged), { branches });

  beforeEach(() => {
    tagged = makeRepo();
    branchWith("work");
    branchWith("squashed");
    git(["merge", "-q", "--squash", "squashed"], tagged);
    git(["commit", "-qm", "squash merge"], tagged);
  });

  afterEach(() => rmrf(tagged));

  it("judges a local branch by its own content, whichever way the tag would answer", async () => {
    git(["tag", "work", "main"], tagged);
    git(["tag", "squashed", "refs/heads/work"], tagged);

    expect(await scan("work", "squashed")).toEqual({
      defaultBranch: "main",
      redundant: ["squashed"],
      cancelled: false
    });
  });

  it("judges a remote branch by its own content too", async () => {
    git(["update-ref", "refs/remotes/origin/main", "refs/heads/main"], tagged);
    for (const name of ["work", "squashed"]) {
      git(["update-ref", "refs/remotes/origin/" + name, "refs/heads/" + name], tagged);
    }
    for (const prefix of ["origin/", "remotes/origin/"]) {
      git(["tag", prefix + "work", "refs/heads/main"], tagged);
      git(["tag", prefix + "squashed", "refs/heads/work"], tagged);
    }

    expect(await scan("remotes/origin/work", "remotes/origin/squashed")).toEqual({
      defaultBranch: "remotes/origin/main",
      redundant: ["remotes/origin/squashed"],
      cancelled: false
    });
  });

  it("measures against the default branch, not a tag named like it", async () => {
    // The tag has `work` in it, the branch does not.
    git(["tag", "main", "refs/heads/work"], tagged);

    expect(await scan("work", "squashed")).toEqual({
      defaultBranch: "main",
      redundant: ["squashed"],
      cancelled: false
    });
  });

  it("measures against the remote's own default branch when a tag is named like it", async () => {
    // origin's default is `develop`, which has `work` merged; its `main` lacks
    // it. Losing track of `develop` would fall back to `main`.
    git(["update-ref", "refs/remotes/origin/main", "refs/heads/main"], tagged);
    git(["update-ref", "refs/remotes/origin/develop", "refs/heads/work"], tagged);
    git(["update-ref", "refs/remotes/origin/work", "refs/heads/work"], tagged);
    git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop"], tagged);
    git(["tag", "origin/develop", "refs/heads/main"], tagged);

    expect(await scan("remotes/origin/work", "remotes/origin/main")).toEqual({
      defaultBranch: "remotes/origin/develop",
      redundant: ["remotes/origin/work"],
      cancelled: false
    });
  });

  // A local branch may itself be called `remotes/x`, the spelling a remote one
  // is named by; git finds it by that name when no remote branch has it.
  it.each([["without a tag"], ["with a tag of that name"]])(
    "judges a local branch named like a remote one, %s",
    async (tag) => {
      git(["branch", "-m", "squashed", "remotes/x"], tagged);
      if (tag !== "without a tag") git(["tag", "remotes/x", "refs/heads/work"], tagged);
      git(["branch", "plain", "main"], tagged);

      expect((await scan("remotes/x", "plain")).redundant).toEqual(["remotes/x", "plain"]);
    }
  );

  it("does not take a tag for a local branch named like a remote one", async () => {
    git(["branch", "-m", "work", "remotes/x"], tagged);
    git(["tag", "remotes/x", "refs/heads/main"], tagged);

    expect((await scan("remotes/x")).redundant).toEqual([]);
  });

  it("judges the remote branch when a local one is named like it", async () => {
    git(["update-ref", "refs/remotes/origin/main", "refs/heads/main"], tagged);
    git(["update-ref", "refs/remotes/origin/work", "refs/heads/work"], tagged);
    git(["branch", "remotes/origin/work", "refs/heads/main"], tagged);

    expect((await scan("remotes/origin/work")).redundant).toEqual([]);
  });

  it("measures against a local default branch named like a remote one", async () => {
    git(["branch", "-m", "main", "remotes/foo/main"], tagged);
    git(["tag", "remotes/foo/main", "refs/heads/work"], tagged);

    expect(await scan("work", "squashed")).toEqual({
      defaultBranch: "remotes/foo/main",
      redundant: ["squashed"],
      cancelled: false
    });
  });

  it("judges a detached HEAD, given as its full hash, by that commit", async () => {
    const work = out(tagged, "rev-parse", "refs/heads/work");
    const squashed = out(tagged, "rev-parse", "refs/heads/squashed");
    git(["tag", work, "refs/heads/main"], tagged);
    git(["tag", squashed, "refs/heads/work"], tagged);

    expect(await scan(work, squashed)).toEqual({
      defaultBranch: "main",
      redundant: [squashed],
      cancelled: false
    });
  });
});
