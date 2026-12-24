import * as cp from "node:child_process";
import * as os from "node:os";

import { type SimpleGit, simpleGit } from "simple-git";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";

import { gitClientFactory } from "@ging/core/backend/gitClient";
import { loadBranches } from "@ging/core/backend/queries/loadBranches";

import {
  commondirGone,
  failingReads,
  git,
  invalidPath,
  makeRepo,
  rmrf,
  toRepoPath
} from "@ging/core/tests/helpers";

let simpleRepo: string;
let detachedRepo: string;
let repoWithRemote: string;
let originalLang: string | undefined;

beforeAll(() => {
  originalLang = process.env["LANG"];
  process.env["LANG"] = "en_US.UTF-8";
  simpleRepo = makeRepo();
  git(["branch", "feature/foo"], simpleRepo);

  detachedRepo = makeRepo();
  const hash = cp
    .execFileSync("git", ["rev-parse", "HEAD"], { cwd: detachedRepo })
    .toString()
    .trim();
  git(["checkout", "--detach", hash], detachedRepo);

  const remoteRepo = makeRepo();
  repoWithRemote = makeRepo();
  git(["remote", "add", "origin", remoteRepo], repoWithRemote);
  git(["fetch", "origin"], repoWithRemote);
});

afterAll(() => {
  if (originalLang === undefined) {
    delete process.env["LANG"];
  } else {
    process.env["LANG"] = originalLang;
  }
  rmrf(simpleRepo);
  rmrf(detachedRepo);
  rmrf(repoWithRemote);
});

describe("loadBranches", () => {
  it("head branch is first in the returned array", async () => {
    const result = await loadBranches(simpleGit(simpleRepo), {
      showRemoteBranches: false,
      hard: false,
      currentRepo: simpleRepo,
      gitPath: "git"
    });
    expect(result).toEqual({
      branches: expect.any(Array),
      head: "main",
      hard: false,
      isRepo: true
    });
    expect(result.branches[0]).toBe("main");
  });

  it("non-head branches are present", async () => {
    const result = await loadBranches(simpleGit(simpleRepo), {
      showRemoteBranches: false,
      hard: false,
      currentRepo: simpleRepo,
      gitPath: "git"
    });
    expect(result.branches).toContain("feature/foo");
  });

  it("detached HEAD yields head: null with branches still listed", async () => {
    const result = await loadBranches(simpleGit(detachedRepo), {
      showRemoteBranches: false,
      hard: false,
      currentRepo: detachedRepo,
      gitPath: "git"
    });
    expect(result).toEqual({
      branches: expect.any(Array),
      head: null,
      hard: false,
      isRepo: true
    });
    expect(result.branches.length).toBeGreaterThan(0);
  });

  it("excludes remote-tracking branches when showRemoteBranches is false", async () => {
    const result = await loadBranches(simpleGit(repoWithRemote), {
      showRemoteBranches: false,
      hard: false,
      currentRepo: repoWithRemote,
      gitPath: "git"
    });
    expect(result).toEqual({
      branches: expect.any(Array),
      head: expect.any(String),
      hard: false,
      isRepo: true
    });
    expect(result.branches.some((b) => b.startsWith("remotes/"))).toBe(false);
  });

  it("includes remote-tracking branches when showRemoteBranches is true", async () => {
    const result = await loadBranches(simpleGit(repoWithRemote), {
      showRemoteBranches: true,
      hard: false,
      currentRepo: repoWithRemote,
      gitPath: "git"
    });
    expect(result).toEqual({
      branches: expect.any(Array),
      head: expect.any(String),
      hard: false,
      isRepo: true
    });
    expect(result.branches.some((b) => b.startsWith("remotes/origin/"))).toBe(true);
  });

  it("returns isRepo: false for a non-git directory", async () => {
    const result = await loadBranches(simpleGit(os.tmpdir()), {
      showRemoteBranches: false,
      hard: false,
      currentRepo: os.tmpdir(),
      gitPath: "git"
    });
    expect(result).toEqual({
      branches: [],
      head: null,
      hard: false,
      isRepo: false
    });
  });

  it("does not include shell colour codes when color.branch is always", async () => {
    const r = makeRepo();
    try {
      cp.execFileSync("git", ["config", "color.branch", "always"], { cwd: r });
      cp.execFileSync("git", ["branch", "feature"], { cwd: r });
      // The gitClient disables colour, so branch names must be free of ANSI escapes.
      const client = gitClientFactory(r, "git");
      const result = await loadBranches(client.getInstance(), {
        showRemoteBranches: false,
        hard: false,
        currentRepo: r,
        gitPath: "git"
      });
      // eslint-disable-next-line no-control-regex
      expect(result.branches.every((b) => !/\x1b\[/.test(b))).toBe(true);
      expect(result.branches).toContain("feature");
    } finally {
      rmrf(r);
    }
  });

  it("passes hard flag through to the result", async () => {
    const result = await loadBranches(simpleGit(simpleRepo), {
      showRemoteBranches: false,
      hard: true,
      currentRepo: simpleRepo,
      gitPath: "git"
    });
    expect(result).toEqual({
      branches: expect.any(Array),
      head: expect.any(String),
      hard: true,
      isRepo: true
    });
  });

  it("omits branchDates unless includeDates is requested", async () => {
    const result = await loadBranches(simpleGit(simpleRepo), {
      showRemoteBranches: false,
      hard: false,
      currentRepo: simpleRepo,
      gitPath: "git"
    });
    expect(result.branchDates).toBeUndefined();
  });

  it("returns a last-commit time for every branch when includeDates is set", async () => {
    const result = await loadBranches(simpleGit(simpleRepo), {
      showRemoteBranches: false,
      hard: false,
      currentRepo: simpleRepo,
      gitPath: "git",
      includeDates: true
    });
    expect(result.branchDates).toBeDefined();
    for (const branch of result.branches) {
      expect(typeof result.branchDates![branch]).toBe("number");
      expect(Number.isFinite(result.branchDates![branch])).toBe(true);
    }
  });

  it("keys remote branch dates to match the remotes/ branch-list format", async () => {
    const result = await loadBranches(simpleGit(repoWithRemote), {
      showRemoteBranches: true,
      hard: false,
      currentRepo: repoWithRemote,
      gitPath: "git",
      includeDates: true
    });
    const remote = result.branches.find((b) => b.startsWith("remotes/origin/"))!;
    expect(typeof result.branchDates![remote]).toBe("number");
  });
});

// `git worktree remove` running meanwhile makes git's own reads of the
// worktrees fail, `git branch` among them.
describe("loadBranches, a worktree removed while git reads (#800)", () => {
  const load = (client: SimpleGit, showRemoteBranches: boolean) =>
    loadBranches(client, {
      showRemoteBranches,
      hard: false,
      currentRepo: repoWithRemote,
      gitPath: "git"
    });

  it("reads the worktree list again: the branches, and none held by the one removed", async () => {
    const r = toRepoPath(makeRepo());
    const [gone, kept] = [`${r}-wt-gone`, `${r}-wt-kept`];
    onTestFinished(() => [gone, kept, r].forEach(rmrf));
    git(["worktree", "add", gone, "-b", "was-held"], r);
    git(["worktree", "add", kept, "-b", "held"], r);
    git(["worktree", "remove", gone], r);
    const { client, reads } = failingReads(r, "worktree list", [
      invalidPath(`${r}/.git/worktrees`)
    ]);

    const result = await loadBranches(client, {
      showRemoteBranches: false,
      hard: false,
      currentRepo: r,
      gitPath: "git",
      includeWorktrees: true
    });

    expect(result).toMatchObject({ head: "main", isRepo: true });
    expect(result.branches).toEqual(["main", "held", "was-held"]);
    expect(result.checkedOutElsewhere).toEqual({ held: kept });
    expect(reads()).toBe(2);
  });

  describe.each([
    ["local branches", false, ["main"]],
    ["remote branches too", true, ["main", "remotes/origin/main"]]
  ])("%s", (_, showRemoteBranches, branches) => {
    it.each([
      ["the last one", invalidPath("/r/.git/worktrees")],
      ["not the last one", invalidPath("C:/r/.git/worktrees/gone")],
      ["commondir", commondirGone(".git/worktrees/gone")]
    ])("reads the branches again rather than answer none (%s)", async (_name, error) => {
      const { client, reads } = failingReads(repoWithRemote, "branch", [error]);

      expect(await load(client, showRemoteBranches)).toEqual({
        branches,
        head: "main",
        hard: false,
        isRepo: true
      });
      expect(reads()).toBe(2);
    });

    it.each([
      ["another error, not read again", [new Error("fatal: bad object HEAD")], 1],
      [
        "failing again, not read a third time",
        [invalidPath("/r/.git/worktrees"), invalidPath("/r/.git/worktrees")],
        2
      ]
    ])("answers none as before (%s)", async (_name, errors, times) => {
      const { client, reads } = failingReads(repoWithRemote, "branch", errors);

      expect(await load(client, showRemoteBranches)).toEqual({
        branches: [],
        head: null,
        hard: false,
        isRepo: true
      });
      expect(reads()).toBe(times);
    });
  });
});
