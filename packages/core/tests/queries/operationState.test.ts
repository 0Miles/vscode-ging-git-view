import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { childRebaseProgress, operationState } from "@ging/core/backend/queries/operationState";

import {
  git,
  makeChildRebaseRepo,
  makeRepo,
  resolveAndContinue,
  rmrf,
  startChildRebase
} from "@ging/core/tests/helpers";

// Run a git command that is expected to conflict (and so exit non-zero),
// leaving the operation in progress.
function gitExpectConflict(args: string[], cwd: string): void {
  try {
    cp.execFileSync("git", args, { cwd, stdio: "pipe" });
  } catch {
    /* expected: the command conflicted */
  }
}

let cleanRepo: string;
let mergeRepo: string;
let rebaseRepo: string;
let cherryPickRepo: string;
let revertRepo: string;

// A repo where `main` and `feature` both change shared.txt's only line, so any
// of merge/rebase/cherry-pick between them conflicts.
function makeDivergedRepo(): string {
  const repo = makeRepo();
  fs.writeFileSync(path.join(repo, "shared.txt"), "base\n");
  git(["add", "."], repo);
  git(["commit", "-m", "base"], repo);
  git(["checkout", "-b", "feature"], repo);
  fs.writeFileSync(path.join(repo, "shared.txt"), "feature\n");
  git(["commit", "-am", "feature"], repo);
  git(["checkout", "main"], repo);
  fs.writeFileSync(path.join(repo, "shared.txt"), "main\n");
  git(["commit", "-am", "main change"], repo);
  return repo;
}

beforeAll(() => {
  cleanRepo = makeRepo();

  mergeRepo = makeDivergedRepo();
  gitExpectConflict(["merge", "feature"], mergeRepo); // on main

  rebaseRepo = makeDivergedRepo();
  git(["checkout", "feature"], rebaseRepo);
  gitExpectConflict(["rebase", "main"], rebaseRepo);

  cherryPickRepo = makeDivergedRepo();
  gitExpectConflict(["cherry-pick", "feature"], cherryPickRepo); // on main

  // Revert: c1 adds the file, c2 modifies it; reverting c1 conflicts with c2.
  revertRepo = makeRepo();
  fs.writeFileSync(path.join(revertRepo, "r.txt"), "v1\n");
  git(["add", "."], revertRepo);
  git(["commit", "-m", "c1 add"], revertRepo);
  const c1 = cp.execFileSync("git", ["rev-parse", "HEAD"], { cwd: revertRepo }).toString().trim();
  fs.writeFileSync(path.join(revertRepo, "r.txt"), "v2\n");
  git(["commit", "-am", "c2 modify"], revertRepo);
  gitExpectConflict(["revert", "--no-edit", c1], revertRepo);
});

afterAll(() => {
  for (const dir of [cleanRepo, mergeRepo, rebaseRepo, cherryPickRepo, revertRepo]) {
    rmrf(dir);
  }
});

describe("operationState (real git)", () => {
  it("reports no operation in a clean repo", async () => {
    const s = await operationState(simpleGit(cleanRepo));
    expect(s.operation).toBeNull();
    expect(s.conflictedFiles).toEqual([]);
  });

  it("detects an in-progress merge and its conflicted files", async () => {
    const s = await operationState(simpleGit(mergeRepo));
    expect(s.operation).toBe("merge");
    expect(s.conflictedFiles).toContain("shared.txt");
  });

  it("detects an in-progress rebase", async () => {
    const s = await operationState(simpleGit(rebaseRepo));
    expect(s.operation).toBe("rebase");
    expect(s.conflictedFiles).toContain("shared.txt");
  });

  // #702: a rebase with no `update-ref` in its todo answers exactly as before,
  // with no child-branch progress at all.
  it("answers a plain rebase with the operation and its conflicts alone", async () => {
    expect(await operationState(simpleGit(rebaseRepo))).toEqual({
      operation: "rebase",
      conflictedFiles: ["shared.txt"]
    });
  });

  it("detects an in-progress cherry-pick", async () => {
    const s = await operationState(simpleGit(cherryPickRepo));
    expect(s.operation).toBe("cherrypick");
    expect(s.conflictedFiles).toContain("shared.txt");
  });

  it("detects an in-progress revert", async () => {
    const s = await operationState(simpleGit(revertRepo));
    expect(s.operation).toBe("revert");
    expect(s.conflictedFiles).toContain("r.txt");
  });
});

// #702: a rebase moving a child branch along with `update-ref` says which
// branch's commit it stopped on and how many branches the todo still moves.
describe("operationState of a rebase moving child branches (real git)", () => {
  let repo: string;
  beforeAll(() => {
    const made = makeChildRebaseRepo();
    repo = made.repo;
    startChildRebase(repo, made.todo);
  });
  afterAll(() => rmrf(repo));

  it("names the rebased branch while it is stopped on the parent's commit", async () => {
    expect(await operationState(simpleGit(repo))).toEqual({
      operation: "rebase",
      conflictedFiles: ["f"],
      childRebase: { branch: "feature-a", remaining: 1 }
    });
  });

  it("names the child branch once it is stopped on the child's commit", async () => {
    resolveAndContinue(repo); // past A2, on to the conflict on B2
    expect(await operationState(simpleGit(repo))).toEqual({
      operation: "rebase",
      conflictedFiles: ["f"],
      childRebase: { branch: "feature-b", remaining: 1 }
    });
  });
});

/** Lines of a todo file, as git writes one. */
const done = (...lines: string[]) => lines.join("\n") + "\n";

describe("childRebaseProgress", () => {
  it("is null for a todo with no update-ref", () => {
    expect(
      childRebaseProgress("refs/heads/topic", done("pick 1111 one"), done("pick 2222 two"))
    ).toBeNull();
  });

  it("names the rebased branch before the todo has left it", () => {
    expect(
      childRebaseProgress(
        "refs/heads/topic",
        done("pick 1111 one", "label fork", "pick 2222 two"),
        done("reset fork", "pick 3333 c", "update-ref refs/heads/child", "reset tip")
      )
    ).toEqual({ branch: "topic", remaining: 1 });
  });

  it("names the child whose segment the stopped commit is in", () => {
    expect(
      childRebaseProgress(
        "refs/heads/topic",
        done("pick 1111 one", "label fork", "reset fork", "pick 3333 c"),
        done(
          "pick 4444 c2",
          "update-ref refs/heads/child",
          "reset fork",
          "pick 5555 d",
          "update-ref refs/heads/other"
        )
      )
    ).toEqual({ branch: "child", remaining: 2 });
  });

  // A ← B ← C: C grows from B's tip, so its commits follow B's update-ref
  // with no reset between them.
  it("names a nested child stopped on past its parent child's update-ref", () => {
    expect(
      childRebaseProgress(
        "refs/heads/a",
        done(
          "pick 1111 a1",
          "label fork",
          "reset fork",
          "pick 2222 b1",
          "update-ref refs/heads/b",
          "pick 3333 c1"
        ),
        done("update-ref refs/heads/c", "reset tip")
      )
    ).toEqual({ branch: "c", remaining: 1 });
  });

  it("names the rebased branch again once a reset has brought the todo back to it", () => {
    expect(
      childRebaseProgress(
        "refs/heads/topic",
        done(
          "label fork",
          "reset fork",
          "pick 3333 c",
          "update-ref refs/heads/child",
          "reset fork",
          "pick 6666 two"
        ),
        done("pick 7777 three")
      )
    ).toEqual({ branch: "topic", remaining: 0 });
  });

  it("reads git's one-letter commands and skips comments and blank lines", () => {
    expect(
      childRebaseProgress(
        "refs/heads/topic",
        done("# a comment", "p 1111 one", "l fork", "", "t fork", "p 3333 c"),
        done("u refs/heads/child", "# done")
      )
    ).toEqual({ branch: "child", remaining: 1 });
  });

  it("has no branch for the rebased commits of a detached HEAD", () => {
    expect(
      childRebaseProgress(
        "detached HEAD",
        done("pick 1111 one"),
        done("update-ref refs/heads/child")
      )
    ).toEqual({ branch: null, remaining: 1 });
  });

  it("names a ref outside refs/heads in full", () => {
    expect(
      childRebaseProgress(
        "refs/heads/topic",
        done("reset fork", "pick 3333 c"),
        done("update-ref refs/remotes/origin/x")
      )
    ).toEqual({ branch: "refs/remotes/origin/x", remaining: 1 });
  });
});
