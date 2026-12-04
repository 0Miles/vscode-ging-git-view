import { simpleGit } from "simple-git";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { listWorktrees, parseWorktreeList } from "@ging/core/backend/queries/listWorktrees";

import { git, makeRepo, makeTempDir, rev, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// `makeTempDir` (behind `makeRepo` too) spells the temp paths the way git reports them;
// `toRepoPath` covers the separators, since git reports "/" even on Windows.
let repo: string;
let featureWt: string;
let detachedWt: string;
let soloRepo: string;
let notARepo: string;

beforeAll(() => {
  repo = toRepoPath(makeRepo());
  featureWt = `${repo}-wt-feature`;
  detachedWt = `${repo}-wt-detached`;
  git(["worktree", "add", featureWt, "-b", "feature/x"], repo);
  git(["worktree", "add", "--detach", detachedWt], repo);
  soloRepo = toRepoPath(makeRepo());
  notARepo = toRepoPath(makeTempDir("ngg-not-a-repo-"));
});

afterAll(() => {
  for (const dir of [featureWt, detachedWt, repo, soloRepo, notARepo]) {
    rmrf(dir);
  }
});

describe("listWorktrees (real git)", () => {
  it("returns the main worktree first, with the linked worktrees following", async () => {
    const entries = await listWorktrees(simpleGit(repo));

    // The main worktree is always first; git orders the linked worktrees itself, so compare as a set.
    expect(entries[0]).toMatchObject({ path: repo, branch: "main", detached: false });
    expect(new Set(entries.map((e) => e.path))).toEqual(new Set([repo, featureWt, detachedWt]));
  });

  it("captures branch names and detached state per worktree", async () => {
    const entries = await listWorktrees(simpleGit(repo));
    const byPath = new Map(entries.map((e) => [e.path, e]));

    expect(byPath.get(featureWt)).toMatchObject({ branch: "feature/x", detached: false });
    expect(byPath.get(detachedWt)).toMatchObject({ branch: null, detached: true });
  });

  it("returns a single entry for a repo with no linked worktrees", async () => {
    const entries = await listWorktrees(simpleGit(soloRepo));

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ path: soloRepo, branch: "main" });
  });

  it("throws when the command fails (directory is not a git repo), for the caller to catch", async () => {
    await expect(listWorktrees(simpleGit(notARepo))).rejects.toThrow();
  });

  it("reads a lock's reason, and a worktree whose folder has gone as prunable", async () => {
    const lockedWt = `${repo}-wt-locked`;
    const goneWt = `${repo}-wt-gone`;
    git(["worktree", "add", "--detach", lockedWt], repo);
    git(["worktree", "lock", "--reason", "on a USB disk", lockedWt], repo);
    git(["worktree", "add", "--detach", goneWt], repo);
    rmrf(goneWt);
    try {
      const byPath = new Map((await listWorktrees(simpleGit(repo))).map((e) => [e.path, e]));

      expect(byPath.get(lockedWt)).toMatchObject({
        locked: true,
        lockedReason: "on a USB disk",
        prunable: false
      });
      expect(byPath.get(goneWt)).toMatchObject({
        prunable: true,
        prunableReason: expect.any(String)
      });
      expect(byPath.get(repo)!.head).toBe(rev(repo, "HEAD"));
    } finally {
      git(["worktree", "unlock", lockedWt], repo);
      git(["worktree", "remove", "--force", lockedWt], repo);
      git(["worktree", "prune"], repo);
    }
  });
});

/** An entry as `parseWorktreeList` reads one with nothing more said of it. */
const plain = {
  branch: null,
  detached: false,
  bare: false,
  locked: false,
  lockedReason: null,
  prunable: false,
  prunableReason: null
};

describe("parseWorktreeList", () => {
  it("parses branch, HEAD, detached, bare and locked flags", () => {
    const stdout =
      "worktree /repo\nHEAD aaa\nbranch refs/heads/main\n\n" +
      "worktree /repo-detached\nHEAD bbb\ndetached\n\n" +
      "worktree /repo-locked\nHEAD ccc\nbranch refs/heads/feat/y\nlocked on removable media\n\n" +
      "worktree /bare-repo\nbare\n\n";

    expect(parseWorktreeList(stdout)).toEqual([
      { ...plain, path: "/repo", head: "aaa", branch: "main" },
      { ...plain, path: "/repo-detached", head: "bbb", detached: true },
      {
        ...plain,
        path: "/repo-locked",
        head: "ccc",
        branch: "feat/y",
        locked: true,
        lockedReason: "on removable media"
      },
      { ...plain, path: "/bare-repo", head: null, bare: true }
    ]);
  });

  it("reads locked and prunable with and without a reason", () => {
    const stdout =
      "worktree /repo\nHEAD aaa\nbranch refs/heads/main\n\n" +
      "worktree /locked-bare\nHEAD bbb\nbranch refs/heads/a\nlocked\n\n" +
      "worktree /locked-why\nHEAD ccc\nbranch refs/heads/b\nlocked reason why is locked\n\n" +
      "worktree /prunable-bare\nHEAD ddd\ndetached\nprunable\n\n" +
      "worktree /prunable-why\nHEAD eee\ndetached\nprunable gitdir file points to non-existent location\n\n";

    expect(parseWorktreeList(stdout).slice(1)).toEqual([
      { ...plain, path: "/locked-bare", head: "bbb", branch: "a", locked: true },
      {
        ...plain,
        path: "/locked-why",
        head: "ccc",
        branch: "b",
        locked: true,
        lockedReason: "reason why is locked"
      },
      { ...plain, path: "/prunable-bare", head: "ddd", detached: true, prunable: true },
      {
        ...plain,
        path: "/prunable-why",
        head: "eee",
        detached: true,
        prunable: true,
        prunableReason: "gitdir file points to non-existent location"
      }
    ]);
  });

  it("reads a reason git C-quoted: its escapes undone, its octal bytes read as UTF-8 (#511)", () => {
    // As git 2.51 prints them (`quote_c_style`): a reason with non-ASCII
    // bytes, a double quote or a backslash comes quoted.
    const stdout =
      "worktree /repo\nHEAD aaa\nbranch refs/heads/main\n\n" +
      'worktree /zh\nHEAD bbb\nbranch refs/heads/zh\nlocked "\\346\\224\\276\\345\\234\\250\\345\\244\\226\\346\\216\\245\\347\\243\\201\\347\\242\\237\\344\\270\\212"\n\n' +
      'worktree /q\nHEAD ccc\nbranch refs/heads/q\nlocked "say \\"hi\\" \\\\ there\\tnow"\n\n' +
      'worktree /gone\nHEAD ddd\ndetached\nprunable "gitdir file points to \\"x\\""\n\n';

    expect(
      parseWorktreeList(stdout)
        .slice(1)
        .map((e) => [e.path, e.lockedReason, e.prunableReason])
    ).toEqual([
      ["/zh", "放在外接磁碟上", null],
      ["/q", 'say "hi" \\ there\tnow', null],
      ["/gone", null, 'gitdir file points to "x"']
    ]);
  });

  it("reads a bare main worktree followed by its linked worktrees", () => {
    const stdout =
      "worktree /srv/project.git\nbare\n\n" +
      "worktree /work/feature\nHEAD 1234567890abcdef1234567890abcdef12345678\nbranch refs/heads/feature\n\n" +
      "worktree /work/detached\nHEAD fedcba0987654321fedcba0987654321fedcba09\ndetached\n\n";

    expect(parseWorktreeList(stdout)).toEqual([
      { ...plain, path: "/srv/project.git", head: null, bare: true },
      {
        ...plain,
        path: "/work/feature",
        head: "1234567890abcdef1234567890abcdef12345678",
        branch: "feature"
      },
      {
        ...plain,
        path: "/work/detached",
        head: "fedcba0987654321fedcba0987654321fedcba09",
        detached: true
      }
    ]);
  });

  it("reads CRLF output as LF output", () => {
    expect(parseWorktreeList("worktree C:/repo\r\nHEAD aaa\r\nlocked\r\n\r\n")).toEqual([
      { ...plain, path: "C:/repo", head: "aaa", locked: true }
    ]);
  });

  it("returns [] for empty output", () => {
    expect(parseWorktreeList("")).toEqual([]);
    expect(parseWorktreeList("\n\n")).toEqual([]);
  });
});
