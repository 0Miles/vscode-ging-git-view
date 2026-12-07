import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import type { GitSpawnOptions, GitSpawnResult } from "@ging/core/backend/gitSpawn";
import { ExtensionState } from "@ging/core/extensionState";
import { createDesktopRepoSource } from "@ging/desktop/ports/repoSource";
import { openDesktopStorage } from "@ging/desktop/ports/storage";
import type { GitRepoSet } from "@ging/shared/types";

import { describeRepoSourceContract, type KnownRepos } from "@ging/core/tests/contracts/repoSource";
import { git, makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

/** Git paths that answer as set here instead of running a git: one that
 *  cannot start, or one that ran and failed (#523). Every other git path runs
 *  git. */
const fakedGits = vi.hoisted(() => new Map<string, GitSpawnResult | { rejects: unknown }>());
vi.mock("@ging/core/backend/gitSpawn", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ging/core/backend/gitSpawn")>();
  return {
    ...actual,
    spawnGit: (options: GitSpawnOptions) => {
      const faked = fakedGits.get(options.gitPath);
      if (faked === undefined) return actual.spawnGit(options);
      return "rejects" in faked ? Promise.reject(faked.rejects) : Promise.resolve(faked);
    }
  };
});

/** A git path that runs through a file, which `spawn` itself throws for
 *  (ENOTDIR on POSIX): the file goes when the test finishes. */
function gitPathThroughFile(): string {
  const dir = makeTempDir("ngg-git-through-file-");
  onTestFinished(() => rmrf(dir));
  fs.writeFileSync(path.join(dir, "file"), "");
  return toRepoPath(path.join(dir, "file", "git"));
}

/** A desktop repo source over the desktop's own storage, with `known` set up
 *  as real repositories; everything goes when the test finishes. Its git is
 *  `gitPath`'s, as it is when asked. */
function subject(known: KnownRepos, gitPath: () => string = () => "git") {
  const userData = makeTempDir("ging-desktop-repos-");
  const paths = new Map(Object.keys(known).map((name) => [name, toRepoPath(makeRepo())]));
  onTestFinished(() => [userData, ...paths.values()].forEach(rmrf));

  const extensionState = new ExtensionState(openDesktopStorage(userData));
  extensionState.saveRepos(
    Object.fromEntries(Object.entries(known).map(([name, state]) => [paths.get(name)!, state]))
  );
  const logged: string[] = [];
  const source = createDesktopRepoSource(extensionState, {
    gitPath,
    log: (line) => logged.push(line)
  });
  const broadcasts: GitRepoSet[] = [];
  source.onDidChangeRepos((repos) => broadcasts.push(repos));
  return {
    source,
    extensionState,
    logged,
    path: (name: string) => paths.get(name)!,
    // Its Git folder deleted, its folder left: a folder not there is kept on
    // the desktop, which cannot tell it from one on a disk not mounted (#523).
    remove: (name: string) => rmrf(path.join(paths.get(name)!, ".git")),
    broadcasts: () => broadcasts
  };
}

describeRepoSourceContract("the desktop RepoSource", subject);

describe("the desktop RepoSource", () => {
  it("keeps the set where the next session reads it", async () => {
    const s = subject({ a: { columnWidths: null } });
    s.source.setRepoState(s.path("a"), { columnWidths: [3] });
    expect(s.extensionState.getRepos()).toEqual({ [s.path("a")]: { columnWidths: [3] } });
  });

  it("boots on the current repository when it is a known one", () => {
    const s = subject({ a: { columnWidths: null }, b: { columnWidths: null } });
    s.extensionState.setLastActiveRepo(s.path("b"));
    expect(s.source.getBootRepo()).toBe(s.path("b"));
  });

  it("adds an opened repository, applying the team's shared settings, and broadcasts", () => {
    const s = subject({});
    const repo = toRepoPath(makeRepo());
    onTestFinished(() => rmrf(repo));
    fs.mkdirSync(path.join(repo, ".vscode"));
    fs.writeFileSync(
      path.join(repo, ".vscode", "ging-git-view.json"),
      JSON.stringify({ hiddenRemotes: ["upstream"] })
    );

    s.source.addRepo(repo);

    expect(s.source.getRepos()).toEqual({
      [repo]: { columnWidths: null, hiddenRemotes: ["upstream"] }
    });
    expect(s.broadcasts()).toEqual([s.source.getRepos()]);
  });

  it("leaves a repository it already knows as it is when it is opened again", () => {
    const s = subject({ a: { columnWidths: [7], customName: "Alpha" } });
    s.source.addRepo(s.path("a"));
    expect(s.source.getRepos()[s.path("a")]).toEqual({ columnWidths: [7], customName: "Alpha" });
    expect(s.broadcasts()).toEqual([]);
  });

  it("stops telling a listener once it has let go", () => {
    const s = subject({ a: { columnWidths: null }, b: { columnWidths: null } });
    const heard: GitRepoSet[] = [];
    s.source.onDidChangeRepos((repos) => heard.push(repos)).dispose();
    s.source.dropRepo(s.path("a"));
    expect(heard).toEqual([]);
  });

  describe("keeps every repository git could not say is none (#523)", () => {
    const plain = { columnWidths: null };
    /** A git path set up in `fakedGits` to answer `result`, until the test
     *  ends. */
    const fakeGit = (result: GitSpawnResult | { rejects: unknown }) => {
      const gitPath = `/fake/git-${fakedGits.size}`;
      fakedGits.set(gitPath, result);
      onTestFinished(() => void fakedGits.delete(gitPath));
      return gitPath;
    };

    it.each([
      ["a git path naming no git", () => "/no/such/folder/git"],
      // The real spawnGit, which rejects here: Node's spawn throws.
      ["a git path running through a file (ENOTDIR)", gitPathThroughFile],
      [
        "git failing to start with no pipes, as for EMFILE",
        () => fakeGit({ rejects: new TypeError("Cannot read properties of undefined") })
      ],
      [
        "git failing to start: EBUSY",
        () =>
          fakeGit({
            kind: "error",
            error: Object.assign(new Error("spawn EBUSY"), { code: "EBUSY" })
          })
      ],
      [
        "git failing to start: EMFILE",
        () =>
          fakeGit({
            kind: "error",
            error: Object.assign(new Error("spawn EMFILE"), { code: "EMFILE" })
          })
      ],
      [
        "git refusing them for their owner (dubious ownership)",
        () =>
          fakeGit({
            kind: "ok",
            exitCode: 128,
            stdout: Buffer.from(""),
            stderr: "fatal: detected dubious ownership in repository at '/x'\n"
          })
      ]
    ])("with %s", async (_case, gitPath) => {
      const failing = gitPath();
      const s = subject({ a: plain, b: plain }, () => failing);
      const before = s.source.getRepos();

      await expect(s.source.checkReposExist()).resolves.toBe(false);

      expect(s.source.getRepos()).toEqual(before);
      expect(s.extensionState.getRepos()).toEqual(before);
      expect(s.broadcasts()).toEqual([]);
      // One line for each, in whichever order git answered.
      expect(s.logged).toHaveLength(2);
      for (const name of ["a", "b"]) {
        expect(s.logged).toContainEqual(
          expect.stringMatching(new RegExp(`^repos: .*${s.path(name)}.*, kept in the known set$`))
        );
      }
    });

    it("with its folder not there now, dropping the ones git says are none", async () => {
      const s = subject({ a: plain, b: plain, c: plain });
      rmrf(s.path("a"));
      s.remove("b");

      await expect(s.source.checkReposExist()).resolves.toBe(true);

      expect(Object.keys(s.source.getRepos()).toSorted()).toEqual(
        [s.path("a"), s.path("c")].toSorted()
      );
      expect(s.logged).toEqual([
        `repos: ${s.path("a")}'s folder is not there now, kept in the known set`
      ]);
    });

    it("with a linked worktree whose main repository cannot be reached now", async () => {
      const s = subject({ main: plain });
      const main = s.path("main");
      const root = makeTempDir("ngg-wt-");
      const linked = toRepoPath(path.join(root, "wt"));
      git(["worktree", "add", "-q", "-b", "wt", linked], main);
      onTestFinished(() => rmrf(root));
      s.source.addRepo(linked);
      fs.renameSync(main, `${main}-unmounted`);
      onTestFinished(() => fs.renameSync(`${main}-unmounted`, main));

      await s.source.checkReposExist();

      expect(Object.keys(s.source.getRepos())).toContain(linked);
      expect(s.logged).toContain(
        `repos: ${linked}'s Git folder ${main}/.git/worktrees/wt cannot be reached now, kept in the known set`
      );
    });
  });
});
