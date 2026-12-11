import * as fs from "node:fs";
import * as path from "node:path";

import { type SimpleGit, simpleGit } from "simple-git";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  BranchCheckedOutElsewhereError,
  checkedOutElsewhereFacts,
  checkoutAndPullBranch,
  checkoutBranch,
  createBranch,
  deleteBranch,
  deleteBranches,
  moveBranch
} from "@ging/core/backend/actions/branch";
import { formatGitError } from "@ging/core/backend/utils/gitError";

import {
  git,
  makeRepo,
  makeTempDir,
  rejection,
  rev,
  rmrf,
  toRepoPath
} from "@ging/core/tests/helpers";

// A branch another worktree has checked out (#507). git refuses to check it
// out, delete it or move it with `branch -f` here, and words the refusal
// differently from one version to the next; the action reads the worktree
// list after the failure and names the worktree. Nothing below compares
// against git's wording: the facts are the worktree path the test created
// and whether the error is the one the classification throws.

let repo: string;
let elsewhereRoot: string;
/** The linked worktree that has `taken` checked out, spelled the way git
 *  prints paths. */
let elsewhere: string;
let base: string;

/** A client on `repo` that records the arguments of every git it spawns. */
function countingGit(): { git: SimpleGit; spawned: string[][] } {
  const spawned: string[][] = [];
  const client = simpleGit(repo);
  client.outputHandler((_command, _stdout, _stderr, args) => spawned.push(args));
  return { git: client, spawned };
}

beforeAll(() => {
  repo = makeRepo();
  base = rev(repo, "HEAD");
  fs.writeFileSync(path.join(repo, "f"), "tip");
  git(["commit", "-am", "tip"], repo);
  git(["branch", "free", base], repo);
  git(["branch", "taken", base], repo);
  elsewhereRoot = makeTempDir("ngg-wt-");
  elsewhere = toRepoPath(path.join(elsewhereRoot, "wt"));
  git(["worktree", "add", elsewhere, "taken"], repo);
});

afterAll(() => {
  rmrf(repo);
  rmrf(elsewhereRoot);
});

/** What the response carries for `error`: the worktree, or null. */
const reported = (error: unknown) => checkedOutElsewhereFacts(error).checkedOutElsewhere;

describe("a checkout, move or delete of a branch another worktree has checked out", () => {
  it("checkout fails naming that worktree", async () => {
    const error = await rejection(
      checkoutBranch(simpleGit(repo), { branchName: "taken", remoteBranch: null, force: false })
    );
    expect(error).toBeInstanceOf(BranchCheckedOutElsewhereError);
    expect(reported(error)).toEqual({ worktreePath: elsewhere });
    expect(rev(repo, "HEAD"), "nothing was checked out").toBe(rev(repo, "main"));
  });

  it("checkout -B (reset to the remote branch) fails naming that worktree", async () => {
    const error = await rejection(
      checkoutBranch(simpleGit(repo), { branchName: "taken", remoteBranch: "free", force: true })
    );
    expect(reported(error)).toEqual({ worktreePath: elsewhere });
  });

  it("checkout and pull fails at the checkout naming that worktree, and pulls nothing", async () => {
    const error = await rejection(
      checkoutAndPullBranch(simpleGit(repo), {
        branchName: "taken",
        remote: "nowhere",
        branchOnRemote: "taken"
      })
    );
    expect(reported(error)).toEqual({ worktreePath: elsewhere });
  });

  it("delete fails naming that worktree, and the branch stays", async () => {
    const error = await rejection(
      deleteBranch(simpleGit(repo), {
        branchName: "taken",
        forceDelete: true,
        deleteOnRemotes: false
      })
    );
    expect(reported(error)).toEqual({ worktreePath: elsewhere });
    expect(rev(repo, "taken")).toBe(base);
  });

  it("move fails naming that worktree, and the branch stays where it was", async () => {
    const error = await rejection(
      moveBranch(simpleGit(repo), { branchName: "taken", commitHash: rev(repo, "main") })
    );
    expect(reported(error)).toEqual({ worktreePath: elsewhere });
    expect(rev(repo, "taken")).toBe(base);
  });

  it("a batch delete fails that branch naming that worktree, and deletes the others", async () => {
    git(["branch", "spare", base], repo);
    const results = await deleteBranches(simpleGit(repo), {
      refs: ["taken", "spare"],
      forceDelete: true,
      deleteOnRemotes: false
    });
    expect(results).toEqual([
      {
        ref: "taken",
        status: expect.any(String),
        notFullyMerged: false,
        checkedOutElsewhere: { worktreePath: elsewhere }
      },
      { ref: "spare", status: null, notFullyMerged: false, checkedOutElsewhere: null }
    ]);
    expect(rev(repo, "taken")).toBe(base);
  });

  it.each([
    ["branch -f", false],
    ["checkout -B", true]
  ])("create with force (%s) fails naming that worktree", async (_how, checkout) => {
    const error = await rejection(
      createBranch(simpleGit(repo), {
        branchName: "taken",
        commitHash: rev(repo, "main"),
        checkout,
        force: true
      })
    );
    expect(reported(error)).toEqual({ worktreePath: elsewhere });
    expect(rev(repo, "taken")).toBe(base);
    expect(rev(repo, "HEAD"), "nothing was checked out").toBe(rev(repo, "main"));
  });

  it("keeps git's own line in the message, so the status shown under it is unchanged", async () => {
    const error = await rejection(
      checkoutBranch(simpleGit(repo), { branchName: "taken", remoteBranch: null, force: false })
    );
    const cause = (error as Error).cause;
    expect(formatGitError(error)).toBe(formatGitError(cause));
  });
});

describe("a checkout, move or delete that fails for any other reason", () => {
  it("checkout of a branch that does not exist fails as git failed it", async () => {
    const direct = await rejection(simpleGit(repo).checkout("missing"));
    const error = await rejection(
      checkoutBranch(simpleGit(repo), { branchName: "missing", remoteBranch: null, force: false })
    );
    expect(error).not.toBeInstanceOf(BranchCheckedOutElsewhereError);
    expect(reported(error)).toBeNull();
    expect(formatGitError(error)).toBe(formatGitError(direct));
  });

  it("delete of a branch that does not exist fails as git failed it", async () => {
    const direct = await rejection(simpleGit(repo).deleteLocalBranch("missing", true));
    const error = await rejection(
      deleteBranch(simpleGit(repo), {
        branchName: "missing",
        forceDelete: true,
        deleteOnRemotes: false
      })
    );
    expect(reported(error)).toBeNull();
    expect(formatGitError(error)).toBe(formatGitError(direct));
  });

  it("move to a commit that does not exist fails as git failed it", async () => {
    const bogus = "0".repeat(40);
    const direct = await rejection(simpleGit(repo).raw(["branch", "-f", "free", bogus]));
    const error = await rejection(
      moveBranch(simpleGit(repo), { branchName: "free", commitHash: bogus })
    );
    expect(reported(error)).toBeNull();
    expect(formatGitError(error)).toBe(formatGitError(direct));
  });

  // `checkout -b` makes a new branch: it fails only because the name is taken,
  // whoever has it checked out — so that is not blamed on the worktree.
  it("never names a worktree when creating a branch whose name another worktree holds", async () => {
    const error = await rejection(
      checkoutBranch(simpleGit(repo), { branchName: "taken", remoteBranch: "free", force: false })
    );
    expect(reported(error)).toBeNull();
  });

  // Without force a create fails only because the name is taken.
  it.each([false, true])(
    "never names a worktree for a create without force (checkout: %s)",
    async (checkout) => {
      const error = await rejection(
        createBranch(simpleGit(repo), {
          branchName: "taken",
          commitHash: rev(repo, "main"),
          checkout,
          force: false
        })
      );
      expect(reported(error)).toBeNull();
    }
  );

  // `branch -f` refuses the branch checked out here; that is not another one.
  it("never names this worktree for a forced create of the branch checked out here", async () => {
    const error = await rejection(
      createBranch(simpleGit(repo), {
        branchName: "main",
        commitHash: base,
        checkout: false,
        force: true
      })
    );
    expect(reported(error)).toBeNull();
  });

  // The branch is this worktree's own: `checkout -b` refuses it as existing.
  // The worktree list holds it too — under this worktree, which is not
  // "another" one.
  it("never names this worktree for a branch checked out here", async () => {
    const error = await rejection(
      checkoutBranch(simpleGit(repo), { branchName: "main", remoteBranch: "free", force: false })
    );
    expect(reported(error)).toBeNull();
  });
});

describe("a checkout, move or delete that goes through", () => {
  it("checkout spawns only the checkout", async () => {
    const { git: client, spawned } = countingGit();
    await checkoutBranch(client, { branchName: "free", remoteBranch: null, force: false });
    try {
      expect(spawned).toHaveLength(1);
      expect(spawned[0]).toContain("checkout");
    } finally {
      git(["checkout", "main"], repo);
    }
  });

  it("move spawns only the HEAD read and the move", async () => {
    const { git: client, spawned } = countingGit();
    await moveBranch(client, { branchName: "free", commitHash: rev(repo, "main") });
    expect(spawned).toHaveLength(2);
    expect(rev(repo, "free")).toBe(rev(repo, "main"));
  });

  it("delete spawns only the delete", async () => {
    git(["branch", "doomed", base], repo);
    const { git: client, spawned } = countingGit();
    await deleteBranch(client, { branchName: "doomed", forceDelete: true, deleteOnRemotes: false });
    expect(spawned).toHaveLength(1);
    expect(reported(null)).toBeNull();
  });
});
