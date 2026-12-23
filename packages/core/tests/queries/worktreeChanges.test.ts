import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit, type SimpleGit } from "simple-git";
import { afterEach, describe, expect, it } from "vitest";

import { changesIn } from "@ging/core/backend/queries/worktreeChanges";

import {
  addNestedSubmodule,
  addSubmodule,
  git,
  initSubmodules,
  makeRepo,
  out,
  rmrf,
  startUnborn,
  withOthersFolders
} from "@ging/core/tests/helpers";

// What a working tree has to lose, its submodules' changes included (#783),
// read from real repositories.

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmrf(dir);
});

/** A repository with a submodule `sub`, initialised. */
function repoWithSubmodule(): string {
  const repo = makeRepo();
  made.push(repo, addSubmodule(repo));
  return repo;
}

/** A repository with a submodule `sub`, and `sub/nested` in it, initialised. */
function repoWithNestedSubmodule(): string {
  const repo = makeRepo();
  made.push(repo, ...addNestedSubmodule(repo));
  initSubmodules(repo);
  return repo;
}

/** A client of `repo`'s whose `git <command>` fails without a word, which
 *  simple-git takes for success. */
function failingAt(repo: string, command: string): SimpleGit {
  const client = simpleGit(repo);
  const raw = client.raw.bind(client) as (args: string[]) => Promise<string>;
  (client as unknown as { raw: typeof raw }).raw = (args) =>
    args.includes(command) ? Promise.resolve("") : raw(args);
  return client;
}

/** The paths `changesIn` names, each entry's in turn. */
const pathsIn = async (client: SimpleGit, folder: string) =>
  (await changesIn(client, folder))?.flatMap((entry) => entry.paths) ?? null;

describe("changesIn", () => {
  it("names what changed in each submodule, however deep, by its path", async () => {
    const repo = repoWithNestedSubmodule();
    expect(await pathsIn(simpleGit(repo), repo)).toEqual([]);

    fs.writeFileSync(path.join(repo, "f"), "changed");
    fs.writeFileSync(path.join(repo, "sub", "new"), "x");
    fs.writeFileSync(path.join(repo, "sub", "nested", "f"), "changed");

    expect(await pathsIn(simpleGit(repo), repo)).toEqual(["f", "sub/new", "sub/nested/f"]);
  });

  it("names a submodule with another commit checked out, whatever its `ignore`", async () => {
    const repo = repoWithSubmodule();
    git(["config", "submodule.sub.ignore", "all"], repo);
    const identity = ["-c", "user.name=T", "-c", "user.email=t@t.com"];
    git([...identity, "commit", "-q", "--allow-empty", "-m", "own"], path.join(repo, "sub"));

    expect(await pathsIn(simpleGit(repo), repo)).toEqual(["sub"]);
  });

  it("cannot say of a submodule whose `.git` git cannot use, rather than read the one above", async () => {
    const repo = repoWithSubmodule();
    fs.rmSync(path.join(repo, "sub", ".git"));
    fs.mkdirSync(path.join(repo, "sub", ".git"));

    expect(await pathsIn(simpleGit(repo), repo)).toBeNull();
  });

  it.each(["status", "ls-files", "rev-parse"])(
    "cannot say when `git %s` fails without a word",
    async (command) => {
      const repo = repoWithSubmodule();
      expect(await pathsIn(failingAt(repo, command), repo)).toBeNull();
    }
  );

  it.each([
    ["the working tree", "", makeRepo],
    ["a submodule", "sub", repoWithSubmodule],
    ["a submodule's submodule", "sub/nested", repoWithNestedSubmodule]
  ])(
    "says a branch with no commit yet and no file has nothing to lose, in %s",
    async (_, at, make) => {
      const repo = make();
      made.push(repo);
      startUnborn(path.join(repo, at));
      expect(await pathsIn(simpleGit(repo), repo)).toEqual([]);

      fs.writeFileSync(path.join(repo, at, "new"), "x");
      expect(await pathsIn(simpleGit(repo), repo)).toEqual([path.posix.join(at, "new")]);
    }
  );

  it("reads a submodule in a folder of another user's, which `safe.directory` does not name", async () => {
    const repo = repoWithNestedSubmodule();
    const read = () => withOthersFolders([repo], () => pathsIn(simpleGit(repo), repo));
    expect(await read()).toEqual([]);

    fs.writeFileSync(path.join(repo, "sub", "nested", "f"), "changed");
    expect(await read()).toEqual(["sub/nested/f"]);
  });

  it("says a working tree with no file committed has nothing to lose", async () => {
    const repo = makeRepo();
    made.push(repo);
    git(["rm", "-q", "f"], repo);
    git(["commit", "-qm", "empty"], repo);

    expect(await pathsIn(simpleGit(repo), repo)).toEqual([]);
  });

  it("says a submodule whose commit holds empty folders only has nothing to lose", async () => {
    const repo = repoWithSubmodule();
    const sub = path.join(repo, "sub");
    startUnborn(sub);
    // git writes no such tree by itself; other tools do.
    const tree = (entries: string) =>
      cp.execFileSync("git", ["mktree"], { cwd: sub, input: entries }).toString().trim();
    const folders = tree(`040000 tree ${tree("")}\tempty\n`);
    const commit = ["-c", "user.name=T", "-c", "user.email=t@t.com", "commit-tree", "-m", "x"];
    git(["reset", "-q", "--hard", out(sub, ...commit, folders)], sub);
    git(["commit", "-qam", "move the submodule"], repo);

    expect(await pathsIn(simpleGit(repo), repo)).toEqual([]);
  });
});
