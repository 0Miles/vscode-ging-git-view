import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { checkBranchRedundancy } from "@ging/core/backend/queries/branchRedundancy";

import { git, makeRepo, rmrf } from "@ging/core/tests/helpers";

let repo: string;

/** The query under test, with the settings it reads pinned. */
function check(branch: string, target?: string) {
  return checkBranchRedundancy(simpleGit(target ?? repo), {
    branch,
    useMailmap: false,
    dateType: "Author Date"
  });
}

/** Add `file` and commit it on the current branch. */
function commitFile(file: string, message: string) {
  fs.writeFileSync(path.join(repo, file), file + "\n");
  git(["add", "."], repo);
  git(["commit", "-m", message], repo);
}

/** Branch off main with a single commit, then return to main. */
function branchWith(name: string, file: string) {
  git(["checkout", "main"], repo);
  git(["checkout", "-b", name], repo);
  commitFile(file, name);
  git(["checkout", "main"], repo);
}

beforeAll(() => {
  repo = makeRepo();

  // Merged the ordinary way: main fast-forwards onto the branch tip, so the tip
  // becomes an ancestor — the case the always-on badge already covers.
  branchWith("ff-merged", "ff.txt");
  git(["merge", "--ff-only", "ff-merged"], repo);

  // Squash merge: two commits collapsed into one on main. Ancestry can't see
  // it, and neither can per-commit patch-ids.
  git(["checkout", "-b", "squashed"], repo);
  commitFile("sq1.txt", "squashed: sq1");
  commitFile("sq2.txt", "squashed: sq2");
  git(["checkout", "main"], repo);
  git(["merge", "--squash", "squashed"], repo);
  git(["commit", "-m", "squash merge"], repo);

  // Rebase merge, simulated by cherry-picking the branch's only commit. Main
  // must move on first: cherry-picking a commit whose parent is main's own tip
  // reproduces it byte for byte — same tree, message, author and (within the
  // same second) timestamps — so git hands back the identical hash and main
  // simply fast-forwards, turning every case below into a plain ancestry merge.
  branchWith("rebased", "rb.txt");
  commitFile("after-rb.txt", "main moves on");
  git(["cherry-pick", "rebased"], repo);

  // Half landed: two commits, only the first cherry-picked onto main.
  git(["checkout", "-b", "partial"], repo);
  commitFile("pa1.txt", "partial: pa1");
  commitFile("pa2.txt", "partial: pa2");
  git(["checkout", "main"], repo);
  commitFile("after-pa.txt", "main moves on");
  git(["cherry-pick", "partial~1"], repo);

  // Applied to main, then reverted: the patch-id is still in main's history,
  // but merging the branch would bring the change back.
  branchWith("reverted", "rv.txt");
  commitFile("after-rv.txt", "main moves on");
  git(["cherry-pick", "reverted"], repo);
  git(["revert", "--no-edit", "HEAD"], repo);

  // Never seen by main.
  branchWith("fresh", "fr.txt");

  // Merged main back into itself: the merge commit is not the branch's own work,
  // and listing it would both inflate the count and, once expanded, diff against
  // its first parent — i.e. everything main changed since the fork.
  git(["checkout", "-qb", "back-merged"], repo);
  commitFile("bm.txt", "back-merged: bm");
  git(["merge", "--no-ff", "-m", "Merge main into back-merged", "main"], repo);
  git(["checkout", "main"], repo);

  // Unrelated history.
  git(["checkout", "--orphan", "lonely"], repo);
  git(["rm", "-rf", "."], repo);
  commitFile("lonely.txt", "lonely");
  git(["checkout", "main"], repo);
});

afterAll(() => {
  rmrf(repo);
});

describe("checkBranchRedundancy (real git)", () => {
  it("reports a fast-forward-merged branch as redundant", async () => {
    const r = await check("ff-merged");
    expect(r).toMatchObject({ kind: "redundant", defaultBranch: "main" });
    if (r.kind !== "redundant") return;
    expect(r.defaultBranchDate).toBeGreaterThan(0);
  });

  it("reports a squash-merged branch as redundant", async () => {
    const r = await check("squashed");
    expect(r).toMatchObject({ kind: "redundant", defaultBranch: "main" });
    if (r.kind !== "redundant") return;
    expect(r.defaultBranchDate).toBeGreaterThan(0);
  });

  it("reports a rebase-merged branch as redundant", async () => {
    const r = await check("rebased");
    expect(r).toMatchObject({ kind: "redundant", defaultBranch: "main" });
    if (r.kind !== "redundant") return;
    expect(r.defaultBranchDate).toBeGreaterThan(0);
  });

  it("lists the commits still missing, and those already applied", async () => {
    const r = await check("partial");
    expect(r.kind).toBe("unmerged");
    if (r.kind !== "unmerged") return;
    expect(r.defaultBranch).toBe("main");
    // Newest first, as git logs them.
    expect(r.commits.map((c) => [c.subject, c.covered])).toEqual([
      ["partial: pa2", false],
      ["partial: pa1", true]
    ]);
    const [missing] = r.commits;
    expect(missing.hash).toMatch(/^[0-9a-f]{40}$/);
    expect(missing.author).toBe("T");
    expect(missing.date).toBeGreaterThan(0);
  });

  it("lists every commit as missing on a branch main has never seen", async () => {
    const r = await check("fresh");
    expect(r.kind).toBe("unmerged");
    if (r.kind !== "unmerged") return;
    expect(r.commits.map((c) => [c.subject, c.covered])).toEqual([["fresh", false]]);
  });

  it("still reports unmerged when the applied change was reverted", async () => {
    // Patch-ids find the commit on main and mark it covered, but merging would
    // restore the reverted file. The verdict is merge-tree's, so the branch is
    // unmerged even though every one of its commits looks already applied.
    const r = await check("reverted");
    expect(r.kind).toBe("unmerged");
    if (r.kind !== "unmerged") return;
    expect(r.commits.map((c) => [c.subject, c.covered])).toEqual([["reverted", true]]);
  });

  it("answers tautologically on the default branch itself", async () => {
    // Deliberate: the check runs on every branch with no special cases, so the
    // default branch answers "nothing to contribute" about itself (ADR-0006).
    const r = await check("main");
    expect(r).toMatchObject({ kind: "redundant", defaultBranch: "main" });
    if (r.kind !== "redundant") return;
    expect(r.defaultBranchDate).toBeGreaterThan(0);
  });

  it("leaves out merge commits, which are not the branch's own work", async () => {
    const r = await check("back-merged");
    expect(r.kind).toBe("unmerged");
    if (r.kind !== "unmerged") return;
    expect(r.commits.map((c) => c.subject)).toEqual(["back-merged: bm"]);
    expect(r.truncated).toBe(false);
  });

  it("reports no merge base for an unrelated history", async () => {
    const r = await check("lonely");
    expect(r).toEqual({ kind: "unknown", reason: "noMergeBase" });
  });

  it("dates the default branch from its reflog, not from its tip", async () => {
    // The tip is backdated to 2020; the reflog entry for it is from this run.
    // The reflog wins because the date on screen is there to say how current
    // this copy is, not how old the newest commit on it happens to be.
    const dated = makeRepo();
    try {
      git(
        ["commit", "--allow-empty", "--date=2020-01-01T00:00:00", "-m", "chore: backdated"],
        dated
      );
      const r = await check("main", dated);
      expect(r.kind).toBe("redundant");
      if (r.kind !== "redundant") return;
      expect(r.defaultBranchDate).toBeGreaterThan(Date.now() / 1000 - 3600);
    } finally {
      rmrf(dated);
    }
  });

  it("falls back to the tip's date when the ref has no reflog", async () => {
    // What a fresh `git clone` looks like: it writes no reflog for the refs it
    // creates, so there is nothing to read until a fetch moves one.
    const noReflog = makeRepo();
    try {
      git(["config", "core.logAllRefUpdates", "false"], noReflog);
      git(["checkout", "-b", "scratch"], noReflog);
      git(["branch", "-D", "main"], noReflog);
      git(["checkout", "-b", "main"], noReflog); // re-created with no reflog
      git(
        ["commit", "--allow-empty", "--date=2020-01-01T00:00:00", "-m", "chore: backdated"],
        noReflog
      );
      const r = await check("main", noReflog);
      expect(r.kind).toBe("redundant");
      if (r.kind !== "redundant") return;
      expect(r.defaultBranchDate).toBe(
        Math.floor(new Date("2020-01-01T00:00:00").getTime() / 1000)
      );
    } finally {
      rmrf(noReflog);
    }
  });

  it("reports no default branch when none can be detected", async () => {
    const lone = makeRepo();
    try {
      git(["branch", "-m", "main", "topic"], lone);
      const r = await check("topic", lone);
      expect(r).toEqual({ kind: "unknown", reason: "noDefaultBranch" });
    } finally {
      rmrf(lone);
    }
  });
});

// #781: git prefers a tag over a branch of the same name.
describe("checkBranchRedundancy, when a tag shares a branch's name", () => {
  const DAY = 86_400;
  const NOW = 1_700_000_000;
  let tagged: string;

  // `main`, and `work` with a commit main lacks, dated a day later. No
  // reflogs, so a basis is dated by its tip.
  beforeEach(() => {
    tagged = makeRepo();
    git(["config", "core.logAllRefUpdates", "false"], tagged);
    const commitAt = (name: string, date: number) => {
      fs.writeFileSync(path.join(tagged, name), name);
      git(["add", name], tagged);
      git(["commit", "-qm", name, "--date", `@${date} +0000`], tagged);
    };
    commitAt("base", NOW);
    git(["checkout", "-q", "-b", "work"], tagged);
    commitAt("work-file", NOW + DAY);
    git(["checkout", "-q", "main"], tagged);
    fs.rmSync(path.join(tagged, ".git", "logs"), { recursive: true, force: true });
  });

  afterEach(() => rmrf(tagged));

  // A remote branch comes from the page by its display ref.
  it.each(["work", "origin/work"])(
    "judges %s and lists its commits, not the tag's",
    async (ref) => {
      git(["update-ref", "refs/remotes/origin/work", "refs/heads/work"], tagged);
      git(["tag", ref, "main"], tagged);
      const r = await check(ref, tagged);
      expect(r).toMatchObject({ kind: "unmerged", defaultBranch: "main" });
      if (r.kind !== "unmerged") return;
      expect(r.commits.map((c) => c.subject)).toEqual(["work-file"]);
    }
  );

  it("judges the local branch when a remote one is displayed by the same name", async () => {
    git(["branch", "origin/x", "work"], tagged);
    git(["update-ref", "refs/remotes/origin/x", "refs/heads/main"], tagged);
    const r = await check("origin/x", tagged);
    expect(r).toMatchObject({ kind: "unmerged", defaultBranch: "main" });
    if (r.kind !== "unmerged") return;
    expect(r.commits.map((c) => c.subject)).toEqual(["work-file"]);
  });

  // The second is a local branch too, for all its name.
  it.each(["main", "remotes/foo/main"])(
    "measures against %s, and dates that branch",
    async (name) => {
      if (name !== "main") git(["branch", "-m", "main", name], tagged);
      git(["tag", name, "work"], tagged);
      const r = await check("work", tagged);
      expect(r).toMatchObject({
        kind: "unmerged",
        defaultBranch: name,
        defaultBranchDate: NOW
      });
      if (r.kind !== "unmerged") return;
      expect(r.commits.map((c) => c.subject)).toEqual(["work-file"]);
    }
  );
});
