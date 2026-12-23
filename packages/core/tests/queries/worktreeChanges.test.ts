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
  rmrf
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

/** A client of `repo`'s whose `git <command>` fails without a word, which
 *  simple-git takes for success. */
function failingAt(repo: string, command: string): SimpleGit {
  const client = simpleGit(repo);
  const raw = client.raw.bind(client) as (args: string[]) => Promise<string>;
  (client as unknown as { raw: typeof raw }).raw = (args) =>
    args.includes(command) ? Promise.resolve("") : raw(args);
  return client;
}

describe("changesIn", () => {
  it("names what changed in each submodule, however deep, by its path", async () => {
    const repo = makeRepo();
    made.push(repo, ...addNestedSubmodule(repo));
    initSubmodules(repo);
    expect(await changesIn(simpleGit(repo), repo)).toEqual([]);

    fs.writeFileSync(path.join(repo, "f"), "changed");
    fs.writeFileSync(path.join(repo, "sub", "new"), "x");
    fs.writeFileSync(path.join(repo, "sub", "nested", "f"), "changed");

    expect(await changesIn(simpleGit(repo), repo)).toEqual(["f", "sub/new", "sub/nested/f"]);
  });

  it("names a submodule with another commit checked out, whatever its `ignore`", async () => {
    const repo = repoWithSubmodule();
    git(["config", "submodule.sub.ignore", "all"], repo);
    const identity = ["-c", "user.name=T", "-c", "user.email=t@t.com"];
    git([...identity, "commit", "-q", "--allow-empty", "-m", "own"], path.join(repo, "sub"));

    expect(await changesIn(simpleGit(repo), repo)).toEqual(["sub"]);
  });

  it("cannot say of a submodule whose `.git` git cannot use, rather than read the one above", async () => {
    const repo = repoWithSubmodule();
    fs.rmSync(path.join(repo, "sub", ".git"));
    fs.mkdirSync(path.join(repo, "sub", ".git"));

    expect(await changesIn(simpleGit(repo), repo)).toBeNull();
  });

  it.each(["status", "ls-files", "rev-parse"])(
    "cannot say when `git %s` fails without a word",
    async (command) => {
      const repo = repoWithSubmodule();
      expect(await changesIn(failingAt(repo, command), repo)).toBeNull();
    }
  );

  it("says a working tree with no file committed has nothing to lose", async () => {
    const repo = makeRepo();
    made.push(repo);
    git(["rm", "-q", "f"], repo);
    git(["commit", "-qm", "empty"], repo);

    expect(await changesIn(simpleGit(repo), repo)).toEqual([]);
  });
});
