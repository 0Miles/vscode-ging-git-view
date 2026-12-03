import { describe, expect, it } from "vitest";

import { isWatchedRepoPath } from "@ging/core/backend/utils/repoWatchPaths";

describe("isWatchedRepoPath", () => {
  it("watches in-progress operation markers (so the conflict banner appears/clears)", () => {
    for (const p of [
      ".git/MERGE_HEAD",
      ".git/REVERT_HEAD",
      ".git/CHERRY_PICK_HEAD",
      ".git/REBASE_HEAD",
      ".git/rebase-merge/done",
      ".git/rebase-apply/0001",
      // When a rebase finishes, VS Code's watcher may report only the deletion
      // of the directory itself — that event must clear the banner too.
      ".git/rebase-merge",
      ".git/rebase-apply"
    ]) {
      expect(isWatchedRepoPath(p)).toBe(true);
    }
  });

  it("still watches refs / HEAD / config / stash, working-tree files, and root .git* files", () => {
    for (const p of [
      ".git/HEAD",
      ".git/config",
      ".git/index",
      ".git/refs/heads/main",
      ".git/refs/remotes/origin/main",
      ".git/refs/stash",
      "src/foo.ts",
      ".gitignore"
    ]) {
      expect(isWatchedRepoPath(p)).toBe(true);
    }
  });

  // Another worktree switching branch writes only its own HEAD under
  // .git/worktrees/<name>, and adding or removing one creates or deletes that
  // directory: what the branch facts read as "checked out elsewhere" (#507).
  it("watches other worktrees' HEADs and their coming and going", () => {
    for (const p of [".git/worktrees/wt/HEAD", ".git/worktrees/wt", ".git/worktrees"]) {
      expect(isWatchedRepoPath(p), p).toBe(true);
    }
  });

  it("ignores the rest of another worktree's internals", () => {
    for (const p of [
      ".git/worktrees/wt/index",
      ".git/worktrees/wt/logs/HEAD",
      ".git/worktrees/wt/ORIG_HEAD"
    ]) {
      expect(isWatchedRepoPath(p), p).toBe(false);
    }
  });

  it("ignores unrelated internal .git files", () => {
    expect(isWatchedRepoPath(".git/COMMIT_EDITMSG")).toBe(false);
    expect(isWatchedRepoPath(".git/logs/HEAD")).toBe(false);
  });
});
