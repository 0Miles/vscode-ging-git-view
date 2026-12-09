import * as fs from "node:fs";
import * as path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { findWatchPathsOutside, watchPathsOutside } from "@ging/core/extension/gitDirsOutside";

import { git, makeRepo, makeTempDir, rmrf } from "@ging/core/tests/helpers";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmrf(d);
});

describe("watchPathsOutside", () => {
  it("is everything git keeps of a linked worktree, none of it in its folder (#514, #625)", () => {
    const repo = path.join("/w", "linked");
    const commonDir = path.join("/r", ".git");
    const gitDir = path.join("/r", ".git", "worktrees", "linked");
    expect(watchPathsOutside(repo, { gitDir, commonDir })).toEqual([
      { base: gitDir, glob: "HEAD" },
      { base: path.join("/r", ".git", "worktrees", "linked", "logs"), glob: "HEAD" },
      { base: path.join("/r", ".git", "refs", "heads"), glob: "**" },
      { base: commonDir, glob: "packed-refs" },
      { base: path.join("/r", ".git", "worktrees"), glob: "*" },
      { base: path.join("/r", ".git", "worktrees"), glob: "*/HEAD" }
    ]);
  });

  it("is nothing for a plain repository: its folder's watch reaches its .git", () => {
    const repo = path.join("/r");
    const dotGit = path.join("/r", ".git");
    expect(watchPathsOutside(repo, { gitDir: dotGit, commonDir: dotGit })).toEqual([]);
  });

  it("keeps all of it for a linked worktree inside its main worktree's folder", () => {
    // The main repository's git dirs are still outside the linked worktree's
    // own folder, however close.
    const repo = path.join("/r", "wt", "linked");
    const commonDir = path.join("/r", ".git");
    const gitDir = path.join(commonDir, "worktrees", "linked");
    expect(watchPathsOutside(repo, { gitDir, commonDir })).toHaveLength(6);
  });
});

describe("findWatchPathsOutside (real git)", () => {
  it("asks git nothing for a plain repository, and finds nothing outside it", async () => {
    const repo = makeRepo();
    dirs.push(repo);
    const asked: string[] = [];
    const find = findWatchPathsOutside({
      gitPath: () => {
        asked.push("git");
        return "git";
      }
    });
    expect(await find(repo)).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("finds a linked worktree's HEAD, reflog, branches and worktrees in the main repository", async () => {
    const main = makeRepo();
    const beside = makeTempDir("ngg-test-wt-");
    dirs.push(main, beside);
    const worktree = path.join(beside, "linked");
    git(["worktree", "add", "-q", "-b", "linked", worktree], main);
    const commonDir = fs.realpathSync.native(path.join(main, ".git"));

    const found = (await findWatchPathsOutside({ gitPath: () => "git" })(worktree)).map(
      ({ base, glob }) => ({ base: fs.realpathSync.native(base), glob })
    );

    const gitDir = path.join(commonDir, "worktrees", "linked");
    expect(found).toEqual([
      { base: gitDir, glob: "HEAD" },
      { base: path.join(gitDir, "logs"), glob: "HEAD" },
      { base: path.join(commonDir, "refs", "heads"), glob: "**" },
      { base: commonDir, glob: "packed-refs" },
      { base: path.join(commonDir, "worktrees"), glob: "*" },
      { base: path.join(commonDir, "worktrees"), glob: "*/HEAD" }
    ]);
  });

  it("finds nothing where git says it is no repository", async () => {
    const plain = makeTempDir("ngg-test-");
    dirs.push(plain);
    fs.writeFileSync(path.join(plain, ".git"), "gitdir: /no/such/place\n");
    expect(await findWatchPathsOutside({ gitPath: () => "git" })(plain)).toEqual([]);
  });
});
