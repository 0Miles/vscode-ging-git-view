import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  copyRepo,
  makeMergeConflict,
  makeRepo,
  out,
  rawOut,
  rmrf,
  toRepoPath
} from "@ging/core/tests/helpers";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) };
});

/** Read a key from the repo's own `.git/config`. `--local` skips the GIT_CONFIG_*
 *  overrides from setup.ts, so the answer cannot come from them. */
function localConfig(repo: string, key: string): string {
  return cp
    .execFileSync("git", ["config", "--local", "--get", key], { cwd: repo, stdio: "pipe" })
    .toString()
    .trim();
}

describe("makeRepo", () => {
  let repo: string | undefined;

  afterEach(() => {
    if (repo) rmrf(repo);
    repo = undefined;
  });

  it("pins identity, signing and line endings in the repo's own config", () => {
    repo = makeRepo();
    expect(localConfig(repo, "user.email")).toBe("t@t.com");
    expect(localConfig(repo, "user.name")).toBe("T");
    expect(localConfig(repo, "commit.gpgsign")).toBe("false");
    expect(localConfig(repo, "tag.gpgsign")).toBe("false");
    expect(localConfig(repo, "core.autocrlf")).toBe("false");
    expect(localConfig(repo, "core.eol")).toBe("lf");
  });

  it("leaves one commit on main with the file f", () => {
    repo = makeRepo();
    const log = cp
      .execFileSync("git", ["log", "--format=%s", "main"], { cwd: repo, stdio: "pipe" })
      .toString()
      .trim();
    expect(log).toBe("init");
    const files = cp
      .execFileSync("git", ["ls-files"], { cwd: repo, stdio: "pipe" })
      .toString()
      .trim();
    expect(files).toBe("f");
  });

  // The spawn budget is what keeps the extension tests' setup hooks under Mocha's
  // 2000ms; see makeRepo's doc comment (#116).
  it("spawns git exactly three times", () => {
    vi.mocked(cp.execFileSync).mockClear();
    repo = makeRepo();
    expect(vi.mocked(cp.execFileSync).mock.calls.length).toBe(3);
  });
});

describe("copyRepo", () => {
  let seed: string;
  let repo: string | undefined;

  beforeAll(() => {
    seed = makeRepo();
  });

  afterAll(() => {
    rmrf(seed);
  });

  afterEach(() => {
    if (repo) rmrf(repo);
    repo = undefined;
  });

  const run = (args: string[], cwd: string) =>
    cp.execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

  it("hands back a repo of its own, at the seed's commit", () => {
    repo = copyRepo(seed);
    expect(repo).not.toBe(seed);
    expect(run(["rev-parse", "--show-toplevel"], repo)).toBe(toRepoPath(repo));
    expect(run(["rev-parse", "HEAD"], repo)).toBe(run(["rev-parse", "HEAD"], seed));
    expect(localConfig(repo, "user.email")).toBe("t@t.com");
  });

  // A copied file has a new mtime, so the copied index's stat data no longer
  // matches it. `git status` refreshes the index and would not notice; plumbing
  // like `git diff-files` does not refresh, and reads the file as modified.
  it("is clean even to plumbing that does not refresh the index", () => {
    repo = copyRepo(seed);
    expect(run(["diff-files"], repo)).toBe("");
  });

  it("leaves the seed alone when the copy is changed", () => {
    const before = run(["rev-parse", "HEAD"], seed);
    repo = copyRepo(seed);
    run(["commit", "--allow-empty", "-m", "only in the copy"], repo);
    expect(run(["rev-parse", "HEAD"], seed)).toBe(before);
  });

  // What the copy buys: the extension tests call it from a `setup` hook with
  // Mocha's 2000ms budget (#283).
  it("spawns git exactly once", () => {
    vi.mocked(cp.execFileSync).mockClear();
    repo = copyRepo(seed);
    expect(vi.mocked(cp.execFileSync).mock.calls.length).toBe(1);
  });
});

describe("out and rawOut", () => {
  let repo: string | undefined;

  afterEach(() => {
    if (repo) rmrf(repo);
    repo = undefined;
  });

  it("print what git printed in the repo given, trimmed by out and exactly by rawOut", () => {
    repo = makeRepo();
    fs.writeFileSync(path.join(repo, "f"), "changed");
    // A tracked file changed and not staged: " M f", the leading space git's.
    expect(rawOut(repo, "status", "--porcelain")).toBe(" M f\n");
    expect(out(repo, "status", "--porcelain")).toBe("M f");
    expect(out(repo, "branch", "--show-current")).toBe("main");
  });
});

describe("makeMergeConflict", () => {
  let repo: string | undefined;

  afterEach(() => {
    if (repo) rmrf(repo);
    repo = undefined;
  });

  it("leaves a merge in progress with every name given unmerged at stages 1, 2 and 3", () => {
    repo = makeMergeConflict(["a.txt", "b.txt"]);
    expect(fs.existsSync(path.join(repo, ".git", "MERGE_HEAD"))).toBe(true);
    const stages = rawOut(repo, "ls-files", "-u")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => line.split(/\s+/).slice(2).join(" "));
    expect(stages).toEqual(["1 a.txt", "2 a.txt", "3 a.txt", "1 b.txt", "2 b.txt", "3 b.txt"]);
  });

  it("commits each side's other changes with it, a deletion included, and merges them", () => {
    repo = makeMergeConflict(["f"], {
      base: { h: "h", d: "d" },
      side: { g: "from side", d: null },
      main: { d: "changed on main" }
    });
    expect(rawOut(repo, "show", "main~1:h")).toBe("h");
    expect(rawOut(repo, "show", "side:g")).toBe("from side");
    expect(rawOut(repo, "show", "main:d")).toBe("changed on main");
    expect(rawOut(repo, "status", "--short").trimEnd()).toBe(["UD d", "UU f", "A  g"].join("\n"));
  });

  it("makes main's commit and the merge where mergeIn says, and nowhere else", () => {
    let linked = "";
    repo = makeMergeConflict(["f"], {
      mergeIn: (r) => {
        linked = path.join(r, "linked");
        cp.execFileSync("git", ["worktree", "add", "-q", "-b", "other", linked], { cwd: r });
        return linked;
      }
    });
    expect(out(linked, "status", "--short", "--", "f")).toBe("UU f");
    expect(fs.existsSync(path.join(repo, ".git", "worktrees", "linked", "MERGE_HEAD"))).toBe(true);
    expect(fs.existsSync(path.join(repo, ".git", "MERGE_HEAD"))).toBe(false);
    expect(out(repo, "branch", "--show-current")).toBe("main");
    expect(rawOut(repo, "show", "main:f")).toBe("base\n");
  });
});
