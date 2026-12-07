import * as fs from "node:fs";
import * as path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { GitSpawnOptions, GitSpawnResult } from "@ging/core/backend/gitSpawn";
import { repoPresence } from "@ging/core/backend/utils/repoPresence";

import { git, makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// The real git, except for a git path named in `faked`: that one answers as
// set there, the way a git that cannot start, or one that ran and failed,
// would — what no real git on the test machine can be made to do on cue.
const faked = vi.hoisted(() => new Map<string, GitSpawnResult | { rejects: unknown }>());
vi.mock("@ging/core/backend/gitSpawn", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ging/core/backend/gitSpawn")>();
  return {
    ...actual,
    spawnGit: (options: GitSpawnOptions) => {
      const answer = faked.get(options.gitPath);
      if (answer === undefined) return actual.spawnGit(options);
      return "rejects" in answer ? Promise.reject(answer.rejects) : Promise.resolve(answer);
    }
  };
});

const made: string[] = [];
afterEach(() => {
  made.splice(0).forEach(rmrf);
  faked.clear();
});
const repo = () => {
  const dir = toRepoPath(makeRepo());
  made.push(dir);
  return dir;
};
const folder = (prefix: string) => {
  const dir = toRepoPath(makeTempDir(prefix));
  made.push(dir);
  return dir;
};

/** A git path that cannot start, failing as Node reports `code`. */
function spawnFails(code: string): string {
  const gitPath = `/fake/git-${code}`;
  const error = Object.assign(new Error(`spawn ${gitPath} ${code}`), { code });
  faked.set(gitPath, { kind: "error", error });
  return gitPath;
}

/** A git path that runs and ends with `exitCode`, having said `stderr`. */
function gitEnds(exitCode: number, stderr: string): string {
  const gitPath = `/fake/git-exit-${faked.size}`;
  faked.set(gitPath, { kind: "ok", exitCode, stdout: Buffer.from(""), stderr });
  return gitPath;
}

/** A linked worktree of a fresh repository, and that repository. */
function linkedWorktree() {
  const main = repo();
  const root = folder("ngg-presence-wt-");
  const linked = toRepoPath(path.join(root, "wt"));
  git(["worktree", "add", "-q", "-b", "wt", linked], main);
  return { main, linked };
}

describe("repoPresence", () => {
  it("is a repository where git finds one", async () => {
    expect(await repoPresence(repo(), "git")).toEqual({ kind: "repo" });
  });

  it("is no repository only where git ran and said it is not a git repository", async () => {
    expect(await repoPresence(folder("ngg-presence-plain-"), "git")).toEqual({ kind: "notRepo" });
  });

  it("is no repository on git's exit 128 saying so", async () => {
    const gitPath = gitEnds(
      128,
      "fatal: not a git repository (or any of the parent directories): .git\n"
    );
    expect(await repoPresence(repo(), gitPath)).toEqual({ kind: "notRepo" });
  });

  it("is unknown when its folder is not there now", async () => {
    const gone = toRepoPath(path.join(folder("ngg-presence-gone-"), "repo"));
    expect(await repoPresence(gone, "git")).toEqual({
      kind: "unknown",
      why: `${gone}'s folder is not there now`
    });
  });

  it("is unknown when the git path names no git", async () => {
    const dir = repo();
    const gitPath = toRepoPath(path.join(folder("ngg-presence-nogit-"), "no-such-git"));
    expect(await repoPresence(dir, gitPath)).toEqual({
      kind: "unknown",
      why: expect.stringMatching(new RegExp(`^git could not be run for ${dir}: .*ENOENT`))
    });
  });

  it.each(["ENOENT", "EBUSY", "EMFILE"])("is unknown when git cannot start: %s", async (code) => {
    const dir = repo();
    expect(await repoPresence(dir, spawnFails(code))).toEqual({
      kind: "unknown",
      why: expect.stringMatching(new RegExp(`^git could not be run for ${dir}: .*${code}`))
    });
  });

  it("is unknown when the real spawnGit rejects: a git path under a file (ENOTDIR)", async () => {
    const dir = repo();
    // `f` is a file of the repository: Node's spawn throws, and spawnGit
    // rejects, where a path into it is spawned (ENOTDIR on POSIX).
    const gitPath = `${dir}/f/git`;
    expect(await repoPresence(dir, gitPath)).toEqual({
      kind: "unknown",
      why: expect.stringMatching(new RegExp(`^git could not be run for ${dir}: `))
    });
  });

  it("is unknown when spawnGit rejects as it does for EMFILE, a child with no pipes", async () => {
    const dir = repo();
    const error = new TypeError("Cannot read properties of undefined (reading 'on')");
    faked.set("/fake/git-no-pipes", { rejects: error });
    expect(await repoPresence(dir, "/fake/git-no-pipes")).toEqual({
      kind: "unknown",
      why: `git could not be run for ${dir}: ${String(error)}`
    });
  });

  it("is unknown when git refuses the repository for its owner (dubious ownership)", async () => {
    const dir = repo();
    const gitPath = gitEnds(
      128,
      `fatal: detected dubious ownership in repository at '${dir}'\n` +
        "To add an exception for this directory, call:\n"
    );
    expect(await repoPresence(dir, gitPath)).toEqual({
      kind: "unknown",
      why: `git could not say whether ${dir} is a repository (exit 128): fatal: detected dubious ownership in repository at '${dir}'`
    });
  });

  it("is unknown when git refuses an unsafe repository, even said with not a git repository", async () => {
    const dir = repo();
    const gitPath = gitEnds(
      128,
      `fatal: unsafe repository ('${dir}' is owned by someone else)\nfatal: not a git repository\n`
    );
    expect(await repoPresence(dir, gitPath)).toMatchObject({ kind: "unknown" });
  });

  it.each([
    [128, "fatal: cannot change to 'x': Input/output error\n"],
    [1, "fatal: not a git repository\n"],
    [129, "usage: git rev-parse\n"]
  ])("is unknown on any other end of git: exit %i", async (exitCode, stderr) => {
    const dir = repo();
    expect(await repoPresence(dir, gitEnds(exitCode, stderr))).toEqual({
      kind: "unknown",
      why: `git could not say whether ${dir} is a repository (exit ${exitCode}): ${stderr.trim()}`
    });
  });

  it("is unknown when git ran past its time", async () => {
    const dir = repo();
    faked.set("/fake/git-slow", { kind: "timeout" });
    expect(await repoPresence(dir, "/fake/git-slow")).toEqual({
      kind: "unknown",
      why: `git could not say whether ${dir} is a repository: it did not answer in time`
    });
  });

  it("is a repository for a linked worktree whose main repository is there", async () => {
    const { linked } = linkedWorktree();
    expect(await repoPresence(linked, "git")).toEqual({ kind: "repo" });
  });

  it("is unknown for a linked worktree whose main repository cannot be reached now", async () => {
    const { main, linked } = linkedWorktree();
    // The main repository's disk not mounted: its folder not there, as git
    // itself would then say "not a git repository" of the worktree.
    fs.renameSync(main, `${main}-unmounted`);
    made.push(`${main}-unmounted`);
    const gitDir = `${main}/.git/worktrees/wt`;

    expect(await repoPresence(linked, "git")).toEqual({
      kind: "unknown",
      why: `${linked}'s Git folder ${gitDir} cannot be reached now`
    });
  });

  it("is unknown for a linked worktree whose common dir alone cannot be reached now", async () => {
    const { linked } = linkedWorktree();
    // Its own Git folder there, the common dir it names elsewhere and gone.
    const gitDir = fs
      .readFileSync(path.join(linked, ".git"), "utf8")
      .replace(/^gitdir: /, "")
      .trim();
    const away = toRepoPath(path.join(folder("ngg-presence-common-"), "gone"));
    fs.writeFileSync(path.join(gitDir, "commondir"), `${away}\n`);

    expect(await repoPresence(linked, "git")).toEqual({
      kind: "unknown",
      why: `${linked}'s main repository ${away} cannot be reached now`
    });
  });

  it("follows a relative gitdir from the worktree's own folder", async () => {
    const { main, linked } = linkedWorktree();
    const gitDir = toRepoPath(path.join(main, ".git", "worktrees", "wt"));
    // Replaced, not written over: Git for Windows hides a worktree's `.git`
    // file (core.hideDotFiles), and Windows refuses to open a hidden file for
    // a write that would make it anew (EPERM).
    const dotGit = path.join(linked, ".git");
    fs.rmSync(dotGit);
    fs.writeFileSync(dotGit, `gitdir: ${toRepoPath(path.relative(linked, gitDir))}\n`);
    expect(await repoPresence(linked, "git")).toEqual({ kind: "repo" });

    fs.renameSync(main, `${main}-unmounted`);
    made.push(`${main}-unmounted`);
    expect(await repoPresence(linked, "git")).toMatchObject({ kind: "unknown" });
  });
});
