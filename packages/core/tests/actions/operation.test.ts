import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  abortOperation,
  continueOperation,
  markResolved
} from "@ging/core/backend/actions/operation";
import { detectOperation } from "@ging/core/backend/queries/operationState";

import {
  git,
  gitMayFail,
  makeMergeConflict,
  makeRepo,
  rawOut,
  rmrf
} from "@ging/core/tests/helpers";

const repos: string[] = [];
afterEach(() => {
  for (const dir of repos.splice(0)) rmrf(dir);
});

// Mirror the extension's gitClient: GIT_EDITOR=true (so --continue never opens
// an editor) needs unsafe.allowUnsafeEditor.
const client = (repo: string) =>
  simpleGit({ baseDir: repo, unsafe: { allowUnsafeEditor: true } }).env("GIT_EDITOR", "true");

// main and feature both change f's only line, so rebasing one onto the other
// conflicts and pauses (leaving .git/rebase-merge).
function makeRebaseConflict(): string {
  const repo = makeRepo();
  repos.push(repo);
  fs.writeFileSync(path.join(repo, "f"), "base\n");
  git(["commit", "-am", "base"], repo);
  git(["checkout", "-b", "feature"], repo);
  fs.writeFileSync(path.join(repo, "f"), "feature\n");
  git(["commit", "-am", "feature"], repo);
  git(["checkout", "main"], repo);
  fs.writeFileSync(path.join(repo, "f"), "main\n");
  git(["commit", "-am", "main"], repo);
  git(["checkout", "feature"], repo);
  gitMayFail(["rebase", "main"], repo);
  return repo;
}

describe("rebase operation actions (real git)", () => {
  it("abortOperation aborts an in-progress rebase", async () => {
    const repo = makeRebaseConflict();
    expect(await detectOperation(simpleGit(repo))).toBe("rebase");
    await abortOperation(client(repo));
    expect(await detectOperation(simpleGit(repo))).toBeNull(); // rebase-merge gone
    expect(fs.existsSync(path.join(repo, ".git", "rebase-merge"))).toBe(false);
    // Back on feature with its content restored.
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("feature\n");
  });

  it("continueOperation finishes a rebase once conflicts are resolved", async () => {
    const repo = makeRebaseConflict();
    fs.writeFileSync(path.join(repo, "f"), "resolved\n");
    git(["add", "f"], repo);
    await continueOperation(client(repo));
    expect(await detectOperation(simpleGit(repo))).toBeNull(); // rebase completed
  });
});

/** A merge conflicting on every name in `names`, removed after the test. */
function conflictedMerge(names: string[]): string {
  const repo = makeMergeConflict(names);
  repos.push(repo);
  return repo;
}

/** The path of every entry `git ls-files -u` lists (one per stage). */
const unmergedEntries = (repo: string): string[] =>
  rawOut(repo, "ls-files", "-u", "-z")
    .split("\0")
    .filter((line) => line !== "")
    .map((line) => line.slice(line.indexOf("\t") + 1));

describe("markResolved (real git)", () => {
  it("takes a file name with pathspec magic as written (#468)", async () => {
    const repo = conflictedMerge(["[ab].txt", "a.txt"]);
    expect(unmergedEntries(repo).toSorted()).toEqual(
      ["[ab].txt", "[ab].txt", "[ab].txt", "a.txt", "a.txt", "a.txt"].toSorted()
    );
    fs.writeFileSync(path.join(repo, "b.txt"), "untracked\n");
    fs.writeFileSync(path.join(repo, "[ab].txt"), "resolved\n");

    await markResolved(client(repo), { filePath: "[ab].txt" });

    // Only [ab].txt is resolved; a.txt keeps all three stages.
    expect(unmergedEntries(repo)).toEqual(["a.txt", "a.txt", "a.txt"]);
    // The untracked b.txt is not staged.
    expect(rawOut(repo, "status", "--porcelain").split("\n")).toContain("?? b.txt");
    // [ab].txt sits at stage 0 with exactly the working tree's content.
    expect(rawOut(repo, "ls-files", "-s", "--", ":(literal)[ab].txt")).toMatch(
      / 0\t\[ab\]\.txt\n$/
    );
    expect(rawOut(repo, "diff", "--", ":(literal)[ab].txt")).toBe("");
  });

  it("names the file on the command line, which git before 2.25 takes too", async () => {
    // `--pathspec-from-file` is git 2.25+; the banner's mark worked on any git.
    const repo = conflictedMerge(["[ab].txt", "a.txt"]);
    fs.writeFileSync(path.join(repo, "[ab].txt"), "resolved\n");
    const g = client(repo);
    const raw = vi.spyOn(g, "raw");

    await markResolved(g, { filePath: "[ab].txt" });

    const argv = raw.mock.calls.flat(2).map(String);
    expect(argv.filter((a) => a.startsWith("--pathspec-"))).toEqual([]);
    expect(unmergedEntries(repo)).toEqual(["a.txt", "a.txt", "a.txt"]);
  });
});
