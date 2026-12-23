import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterEach, describe, expect, it } from "vitest";

import {
  detachedFromIn,
  inProgressIn,
  linkedGitDirs
} from "@ging/core/backend/queries/worktreeInProgress";

import {
  git,
  gitMayFail,
  hasReftable,
  makeMergeAutostash,
  makeRepo,
  makeTempDir,
  rebaseWithTodo,
  type RefFormat,
  rmrf,
  toRepoPath
} from "@ging/core/tests/helpers";

// What a linked worktree has in progress (#779), read against real git: the
// operation, whether changes were set aside for it, and the branch it took
// HEAD off.

const made: string[] = [];
/** The ways to keep refs that the git here knows. */
const refFormats: RefFormat[] = hasReftable() ? ["files", "reftable"] : ["files"];
afterEach(() => {
  for (const dir of made.splice(0)) rmrf(dir);
});

/** A repository whose `main` and `side` each rewrite `f`, and a worktree on
 *  `side`, `g` changed in it and not committed when `change`. */
function conflicting(change: boolean): { main: string; linked: string } {
  const main = makeRepo();
  const trees = makeTempDir("ngg-wip-");
  made.push(main, trees);
  const commitAll = (dir: string, message: string) => {
    git(["add", "."], dir);
    git(["commit", "-qm", message], dir);
  };
  fs.writeFileSync(path.join(main, "g"), "g\n");
  commitAll(main, "g");
  const linked = toRepoPath(path.join(trees, "linked"));
  git(["worktree", "add", "-q", "-b", "side", linked], main);
  fs.writeFileSync(path.join(linked, "f"), "side\n");
  commitAll(linked, "side");
  fs.writeFileSync(path.join(main, "f"), "main\n");
  commitAll(main, "main");
  if (change) fs.writeFileSync(path.join(linked, "g"), "changed\n");
  return { main, linked };
}

async function read(repo: string, linked: string) {
  const gitDirOf = await linkedGitDirs(simpleGit(repo));
  const gitDir = await gitDirOf(linked);
  if (gitDir === null) throw new Error(`no git dir for ${linked}`);
  return {
    inProgress: await inProgressIn(simpleGit(repo), gitDir),
    from: await detachedFromIn(gitDir)
  };
}

describe("what a linked worktree has in progress", () => {
  it("is nothing on a branch as it stands", async () => {
    const { main, linked } = conflicting(true);
    expect(await read(main, linked)).toEqual({ inProgress: null, from: null });
  });

  it.each([
    ["the merge backend", "--merge"],
    ["the apply backend", "--apply"]
  ])("is a rebase stopped by a conflict, its autostash told, by %s", async (_, backend) => {
    const { main, linked } = conflicting(true);
    gitMayFail(["rebase", backend, "--autostash", "main"], linked);
    expect(await read(main, linked)).toEqual({
      inProgress: { operation: "rebase", autostash: true },
      from: "side"
    });
  });

  it("is a merge stopped by a conflict, its autostash told", async () => {
    const { main, linked } = conflicting(true);
    gitMayFail(["merge", "--autostash", "main"], linked);
    expect(await read(main, linked)).toEqual({
      inProgress: { operation: "merge", autostash: true },
      from: null
    });
  });

  describe.each([
    ["a merge", false],
    ["a squash merge, which leaves no MERGE_HEAD,", true]
  ])("%s that set changes aside", (_, squash) => {
    it.each(refFormats)(
      "is a merge with an autostash, the refs kept in %s, the folder there or not",
      async (refFormat) => {
        const { main, trees, linked } = makeMergeAutostash({ squash, refFormat });
        made.push(main, trees);
        const merging = { inProgress: { operation: "merge", autostash: true }, from: null };
        expect(await read(main, linked)).toEqual(merging);
        rmrf(linked);
        expect(await read(main, linked)).toEqual(merging);
      }
    );
  });

  it("is told by the autostash's file when git cannot read the git dir", async () => {
    const { main, trees, linked } = makeMergeAutostash({ squash: true });
    made.push(main, trees);
    fs.writeFileSync(path.join(main, ".git", "worktrees", "linked", "HEAD"), "broken");
    expect((await read(main, linked)).inProgress).toEqual({ operation: "merge", autostash: true });
  });

  it("is a bisect, on the branch it started from; none when that was detached", async () => {
    const { main, linked } = conflicting(false);
    git(["bisect", "start", "HEAD", "main~1"], linked);
    const bisect = { operation: "bisect", autostash: false };
    expect(await read(main, linked)).toEqual({ inProgress: bisect, from: "side" });
    git(["bisect", "reset"], linked);
    git(["checkout", "-q", "--detach"], linked);
    git(["bisect", "start"], linked);
    expect(await read(main, linked)).toEqual({ inProgress: bisect, from: null });
  });

  it("is a rebase of no branch when HEAD was detached before it", async () => {
    const { main, linked } = conflicting(false);
    git(["checkout", "-q", "--detach"], linked);
    rebaseWithTodo(linked, "break\n", ["main"]);
    expect(await read(main, linked)).toEqual({
      inProgress: { operation: "rebase", autostash: false },
      from: null
    });
  });
});

describe("linkedGitDirs", () => {
  it("finds a worktree's git dir from any worktree, its folder there or not", async () => {
    const { main, linked } = conflicting(true);
    gitMayFail(["rebase", "--autostash", "main"], linked);
    const inProgress = { operation: "rebase", autostash: true };
    expect((await read(linked, linked)).inProgress).toEqual(inProgress);
    rmrf(linked);
    expect((await read(main, linked)).inProgress).toEqual(inProgress);
  });

  it("finds it where git keeps the worktree's place relative to the git dir", async () => {
    const { main, linked } = conflicting(false);
    const gitDir = path.join(fs.realpathSync.native(main), ".git", "worktrees", "linked");
    const place = path.join(fs.realpathSync.native(linked), ".git");
    fs.writeFileSync(path.join(gitDir, "gitdir"), `${path.relative(gitDir, place)}\n`);
    const gitDirOf = await linkedGitDirs(simpleGit(main));
    expect(await gitDirOf(linked)).toBe(gitDir);
  });

  it("knows none for a folder that is no linked worktree", async () => {
    const { main } = conflicting(false);
    const gitDirOf = await linkedGitDirs(simpleGit(main));
    expect(await gitDirOf(main)).toBeNull();
  });

  it("knows none in a repository with no linked worktree", async () => {
    const repo = makeRepo();
    made.push(repo);
    const gitDirOf = await linkedGitDirs(simpleGit(repo));
    expect(await gitDirOf(repo)).toBeNull();
  });
});
