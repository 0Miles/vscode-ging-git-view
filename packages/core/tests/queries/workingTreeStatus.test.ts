import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterEach, describe, expect, it } from "vitest";

import {
  parseWorkingTreeStatus,
  workingTreeStatus
} from "@ging/core/backend/queries/workingTreeStatus";

import {
  git,
  makeChildRebaseRepo,
  makeMergeConflict,
  makeRepo,
  rmrf,
  startChildRebase
} from "@ging/core/tests/helpers";

let repo: string;

afterEach(() => {
  if (repo) rmrf(repo);
});

const write = (name: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  fs.writeFileSync(path.join(repo, name), content);
};

describe("workingTreeStatus", () => {
  it("reads a clean working tree on its branch", async () => {
    repo = makeRepo();

    expect(await workingTreeStatus(simpleGit(repo))).toEqual({
      branch: "main",
      staged: [],
      unstaged: [],
      conflicted: []
    });
  });

  it("splits staged from unstaged changes, a file changed on both sides in each", async () => {
    repo = makeRepo();
    write("f", "staged");
    git(["add", "f"], repo);
    write("f", "staged, then changed again");
    write("new.txt", "staged new");
    git(["add", "new.txt"], repo);
    write("dir/untracked one.txt", "untracked, in a folder, with a space");

    const status = await workingTreeStatus(simpleGit(repo));

    expect(status.staged).toEqual([
      { path: "f", change: "modified" },
      { path: "new.txt", change: "added" }
    ]);
    expect(status.unstaged).toEqual([
      { path: "f", change: "modified" },
      // Each untracked file on its own, not its folder.
      { path: "dir/untracked one.txt", change: "untracked" }
    ]);
  });

  it("reads deletions and a staged rename with where it came from", async () => {
    repo = makeRepo();
    write("g", "g");
    git(["add", "g"], repo);
    git(["commit", "-m", "g"], repo);
    git(["mv", "f", "moved"], repo);
    fs.rmSync(path.join(repo, "g"));

    const status = await workingTreeStatus(simpleGit(repo));

    expect(status.staged).toEqual([{ path: "moved", oldPath: "f", change: "renamed" }]);
    expect(status.unstaged).toEqual([{ path: "g", change: "deleted" }]);
  });

  it("lists unmerged paths apart from both lists", async () => {
    repo = makeMergeConflict(["f"]);

    const status = await workingTreeStatus(simpleGit(repo));

    expect(status.conflicted).toEqual([{ path: "f", change: "conflicted" }]);
    expect(status.staged).toEqual([]);
    expect(status.unstaged).toEqual([]);
    // The merge in progress, to continue or abort (#410).
    expect(status.operation).toBe("merge");
  });

  it("names the merge of a linked worktree there, and not in the main one", async () => {
    let linked = "";
    // Its MERGE_HEAD is in .git/worktrees/linked, not in .git.
    repo = makeMergeConflict(["f"], {
      mergeIn: (r) => {
        linked = path.join(r, "linked");
        git(["worktree", "add", "-q", "-b", "other", linked], r);
        return linked;
      }
    });

    expect((await workingTreeStatus(simpleGit(linked))).operation).toBe("merge");
    expect((await workingTreeStatus(simpleGit(repo))).operation).toBeUndefined();
  });

  // The desktop operation bar's half of #702: the same progress the graph's
  // conflict banner is given.
  it("says how far a rebase moving child branches along has got", async () => {
    const made = makeChildRebaseRepo();
    repo = made.repo;
    startChildRebase(repo, made.todo);

    const status = await workingTreeStatus(simpleGit(repo));
    expect(status.operation).toBe("rebase");
    expect(status.childRebase).toEqual({ branch: "feature-a", remaining: 1 });
  });

  it("says nothing of child branches for a merge", async () => {
    repo = makeMergeConflict(["f"]);

    expect("childRebase" in (await workingTreeStatus(simpleGit(repo)))).toBe(false);
  });

  it("says no branch with HEAD detached", async () => {
    repo = makeRepo();
    git(["checkout", "-q", "--detach"], repo);

    expect((await workingTreeStatus(simpleGit(repo))).branch).toBeNull();
  });

  it("does not write the index while it reads", async () => {
    repo = makeRepo();
    // An index git would refresh — the file's stat no longer matches — were
    // the read allowed to take its optional lock.
    const index = path.join(repo, ".git", "index");
    const touched = new Date(Date.now() + 5_000);
    fs.utimesSync(path.join(repo, "f"), touched, touched);
    const before = fs.statSync(index).mtimeMs;

    await workingTreeStatus(simpleGit(repo));

    expect(fs.statSync(index).mtimeMs).toBe(before);
    // The control: a plain `git status` does write it.
    git(["status"], repo);
    expect(fs.statSync(index).mtimeMs).not.toBe(before);
  });
});

describe("parseWorkingTreeStatus", () => {
  it("keeps the spaces of a path, and a rename's original path from the next record", () => {
    const out = [
      "# branch.oid 0123",
      "# branch.head feature/x",
      "1 .M N... 100644 100644 100644 aaa aaa a file with spaces.txt",
      "2 R. N... 100644 100644 100644 aaa aaa R100 new name.txt",
      "old name.txt",
      "? untracked file.txt",
      ""
    ].join("\0");

    expect(parseWorkingTreeStatus(out)).toEqual({
      branch: "feature/x",
      staged: [{ path: "new name.txt", oldPath: "old name.txt", change: "renamed" }],
      unstaged: [
        { path: "a file with spaces.txt", change: "modified" },
        { path: "untracked file.txt", change: "untracked" }
      ],
      conflicted: []
    });
  });

  it("marks a submodule, changed inside or moved to another commit", () => {
    const out = [
      "# branch.head main",
      "1 .M S.M. 160000 160000 160000 aaa aaa vendor/lib",
      "1 M. SC.. 160000 160000 160000 aaa bbb vendor/other",
      ""
    ].join("\0");

    expect(parseWorkingTreeStatus(out)).toMatchObject({
      staged: [{ path: "vendor/other", change: "modified", submodule: true }],
      unstaged: [{ path: "vendor/lib", change: "modified", submodule: true }]
    });
  });
});
