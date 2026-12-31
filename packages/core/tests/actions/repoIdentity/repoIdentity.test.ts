import * as fs from "node:fs";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";
import { simpleGit } from "simple-git";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setRepoIdentity } from "@ging/core/backend/actions/repoIdentity";
import { repoIdentity } from "@ging/core/backend/queries/repoIdentity";

import { git as run, makeRepo, rmrf } from "@ging/core/tests/helpers";

// Against real git, with a global config of the test's own: who ends up in a
// commit is git's precedence between `user.*`, `author.*` and `committer.*`.

const NOBODY = { name: "", email: "" };
const GLOBAL = { name: "Global", email: "global@example.com" };
const WORK = { name: "Work", email: "work@example.com" };
const BOT = { name: "Bot", email: "bot@example.com" };

let repo: string;
let globalConfig: string;
let git: SimpleGit;

function setGlobal(...lines: string[]) {
  fs.writeFileSync(globalConfig, lines.join("\n") + "\n");
}

/** Who git records in a commit made now. */
async function committed() {
  await git.raw(["commit", "--allow-empty", "-m", "who"]);
  const [author, committer] = (await git.raw(["log", "-1", "--format=%an <%ae>%n%cn <%ce>"]))
    .trim()
    .split("\n");
  return { author, committer };
}

beforeEach(() => {
  repo = makeRepo();
  for (const key of ["user.name", "user.email"]) run(["config", "--local", "--unset", key], repo);
  globalConfig = path.join(repo, ".git", "test-global-config");
  setGlobal("[user]", "name = Global", "email = global@example.com");
  git = simpleGit(repo, { unsafe: { allowUnsafeConfigPaths: true } }).env({
    PATH: process.env.PATH,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: "1"
  });
});

afterEach(() => rmrf(repo));

describe("the repository's identity", () => {
  it("is the global one until the repository overrides it", async () => {
    expect(await repoIdentity(git)).toEqual({
      own: { author: NOBODY, committer: NOBODY },
      inherited: { author: GLOBAL, committer: GLOBAL },
      committerFollowsAuthor: { name: true, email: true }
    });
  });

  it("is empty when nothing sets it", async () => {
    setGlobal("");
    expect((await repoIdentity(git)).inherited).toEqual({ author: NOBODY, committer: NOBODY });
  });

  it("overrides the author, whom the committer follows", async () => {
    await setRepoIdentity(git, { author: WORK, committer: NOBODY });
    expect((await repoIdentity(git)).own).toEqual({ author: WORK, committer: NOBODY });
    expect(await committed()).toEqual({
      author: "Work <work@example.com>",
      committer: "Work <work@example.com>"
    });
  });

  it("overrides one field alone, and the committer apart from the author", async () => {
    await setRepoIdentity(git, { author: { ...NOBODY, email: WORK.email }, committer: BOT });
    expect(await committed()).toEqual({
      author: "Global <work@example.com>",
      committer: "Bot <bot@example.com>"
    });
  });

  it("goes back to the global one, leaving nothing behind and the global config alone", async () => {
    const before = fs.readFileSync(globalConfig, "utf8");
    await setRepoIdentity(git, { author: WORK, committer: BOT });
    await setRepoIdentity(git, { author: NOBODY, committer: NOBODY });
    expect((await repoIdentity(git)).own).toEqual({ author: NOBODY, committer: NOBODY });
    expect(fs.readFileSync(path.join(repo, ".git", "config"), "utf8")).not.toMatch(/work@|bot@/);
    expect(fs.readFileSync(globalConfig, "utf8")).toBe(before);
    expect((await committed()).author).toBe("Global <global@example.com>");
  });

  it("overrides a global author.* and committer.*, which user.* would not", async () => {
    setGlobal(
      "[author]",
      "name = GA",
      "email = ga@example.com",
      "[committer]",
      "name = GC",
      "email = gc@example.com"
    );
    expect(await repoIdentity(git)).toMatchObject({
      inherited: { author: { name: "GA" }, committer: { name: "GC" } },
      committerFollowsAuthor: { name: false, email: false }
    });
    await setRepoIdentity(git, { author: WORK, committer: NOBODY });
    expect((await repoIdentity(git)).own.author).toEqual(WORK);
    expect(await committed()).toEqual({
      author: "Work <work@example.com>",
      committer: "GC <gc@example.com>"
    });
  });

  it("replaces a value set more than once, and trims what is typed", async () => {
    await git.raw(["config", "--local", "--add", "user.name", "One"]);
    await git.raw(["config", "--local", "--add", "user.name", "Two"]);
    await setRepoIdentity(git, { author: { name: "  Work ", email: "" }, committer: NOBODY });
    expect((await repoIdentity(git)).own.author.name).toBe("Work");
    await setRepoIdentity(git, { author: NOBODY, committer: NOBODY });
    expect((await repoIdentity(git)).own.author.name).toBe("");
  });

  it("changes and clears a worktree's own config where that is the one in force", async () => {
    await git.raw(["config", "extensions.worktreeConfig", "true"]);
    await git.raw(["config", "--worktree", "user.name", "Tree"]);
    await setRepoIdentity(git, { author: WORK, committer: NOBODY });
    expect((await committed()).author).toBe("Work <work@example.com>");
    await setRepoIdentity(git, { author: NOBODY, committer: NOBODY });
    expect((await committed()).author).toBe("Global <global@example.com>");
  });
});
