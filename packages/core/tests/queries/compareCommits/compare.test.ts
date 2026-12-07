import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { type SimpleGit, simpleGit } from "simple-git";
import { afterEach, describe, expect, it } from "vitest";

import { compareCommits } from "@ging/core/backend/queries/compareCommits";

import { git, makeRepo, makeTempDir, out, rawOut, rev, rmrf } from "@ging/core/tests/helpers";

// The diff of a selection of commits (#553, ADR-0037). Outer commits `L` and
// `T` are read off ancestry; the diff starts at `L^` (the empty tree for a root
// `L`). A selection that is exactly `L^..T` is diffed with `diff-tree`; one
// with holes applies each selected commit onto `L^` with `merge-tree`.

const dirs: string[] = [];

function newRepo(): string {
  const r = makeRepo(); // root commit "init" adds "f" = "x"
  dirs.push(r);
  return r;
}

/** Write `files` (null deletes), commit them as `message` and return the hash. */
function commit(repo: string, message: string, files: Record<string, string | null>): string {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(repo, name);
    if (content === null) fs.rmSync(file);
    else fs.writeFileSync(file, content);
  }
  git(["add", "-A"], repo);
  git(["commit", "-m", message], repo);
  return rev(repo, "HEAD");
}

/** Nine numbered lines, with `changes` replacing some of them (1-based). */
function nine(changes: Record<number, string> = {}): string {
  return Array.from({ length: 9 }, (_, i) => changes[i + 1] ?? String(i + 1)).join("\n") + "\n";
}

/** Thirty numbered lines, with `changes` replacing some of them (1-based):
 *  enough for git to see a renamed copy as a rename. */
function thirty(changes: Record<number, string>): string {
  return (
    Array.from({ length: 30 }, (_, i) => changes[i + 1] ?? "line " + (i + 1)).join("\n") + "\n"
  );
}

/** A SimpleGit over `repo` that records every `raw` call's arguments. */
function recording(repo: string): { git: SimpleGit; calls: string[][] } {
  const real = simpleGit(repo);
  const calls: string[][] = [];
  const recorded = {
    raw: (args: string[]) => {
      calls.push(args);
      return real.raw(args);
    }
  } as unknown as SimpleGit;
  return { git: recorded, calls };
}

/** What `git diff-tree -r --numstat` and `--name-status` say about `from` →
 *  `to`, in the shape the query answers with: git's own listing, read here line
 *  by line, as the independent source to compare against. No renames in the
 *  fixtures that use it, so one path stands for both. */
function diffTreeListing(repo: string, from: string, to: string) {
  const rows = (...args: string[]) =>
    rawOut(repo, "diff-tree", "-r", ...args, from, to)
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => l.split("\t"));
  const status = new Map(rows("--name-status").map(([type, file]) => [file, type]));
  return rows("--numstat").map(([add, del, file]) => ({
    oldFilePath: file,
    newFilePath: file,
    type: status.get(file),
    additions: Number(add),
    deletions: Number(del)
  }));
}

/** `count` commits on main after `from`, each rewriting f to its number, made
 *  in one fast-import; their hashes, oldest first. */
function chain(repo: string, count: number, from: string): string[] {
  let stream = "";
  for (let i = 1; i <= count; i++) {
    const content = i + "\n";
    stream +=
      "commit refs/heads/main\n" +
      "committer T <t@t.com> " +
      (1700000000 + i) +
      " +0000\n" +
      "data " +
      content.length +
      "\n" +
      content +
      (i === 1 ? "from " + from + "\n" : "") +
      "M 100644 inline f\n" +
      "data " +
      content.length +
      "\n" +
      content +
      "\n";
  }
  cp.execFileSync("git", ["fast-import", "--quiet"], { cwd: repo, input: stream });
  return out(repo, "rev-list", "--reverse", "-n", String(count), "main").split("\n");
}

/** Everything a read must leave alone: refs, HEAD, the index, the working tree. */
function repoSnapshot(repo: string) {
  return {
    refs: rawOut(repo, "for-each-ref"),
    head: rev(repo, "HEAD"),
    index: rawOut(repo, "ls-files", "--stage"),
    status: rawOut(repo, "status", "--porcelain", "--untracked-files=all"),
    files: Object.fromEntries(
      fs
        .readdirSync(repo)
        .filter((n) => n !== ".git")
        .map((n) => [n, fs.readFileSync(path.join(repo, n), "utf8")])
    )
  };
}

const byPath = <T extends { newFilePath: string }>(changes: T[]) =>
  changes.toSorted((a, b) => (a.newFilePath < b.newFilePath ? -1 : 1));

afterEach(() => {
  for (const d of dirs.splice(0)) rmrf(d);
});

describe("compareCommits: a selection that is a whole range", () => {
  it("diffs L^ to T, given every commit of L^..T in any order, with diff-tree alone", async () => {
    const r = newRepo();
    const p = commit(r, "P", { "a.txt": "a\n", f: nine() });
    const b = commit(r, "B", { f: nine({ 2: "B2" }) });
    const c = commit(r, "C", { "c.txt": "c1\nc2\n", "a.txt": null });
    const d = commit(r, "D", { f: nine({ 2: "B2", 8: "D8" }), "c.txt": "c1\n" });

    const { git: recorded, calls } = recording(r);
    const { result } = await compareCommits(recorded, { hashes: [d, b, c] });

    expect(result).toMatchObject({ kind: "range", base: p, tip: d });
    if (result?.kind !== "range") throw new Error("not a range");
    expect(byPath(result.fileChanges)).toEqual(byPath(diffTreeListing(r, p, d)));
    // The same, as a known-good literal.
    expect(byPath(result.fileChanges)).toEqual([
      { oldFilePath: "a.txt", newFilePath: "a.txt", type: "D", additions: 0, deletions: 1 },
      { oldFilePath: "c.txt", newFilePath: "c.txt", type: "A", additions: 1, deletions: 0 },
      { oldFilePath: "f", newFilePath: "f", type: "M", additions: 2, deletions: 2 }
    ]);
    expect(calls.some((args) => args.includes("merge-tree"))).toBe(false);
  });

  it("starts at the empty tree when L is the root commit", async () => {
    const r = newRepo();
    const root = rev(r, "HEAD");
    const a = commit(r, "A", { "a.txt": "a\n" });
    const b = commit(r, "B", { f: "x\ny\n" });

    const { result } = await compareCommits(simpleGit(r), { hashes: [a, b, root] });

    expect(result).toMatchObject({
      kind: "range",
      base: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
      tip: b
    });
    if (result?.kind !== "range") throw new Error("not a range");
    // The root's own file is added, as everything is from an empty tree.
    expect(byPath(result.fileChanges)).toEqual([
      { oldFilePath: "a.txt", newFilePath: "a.txt", type: "A", additions: 1, deletions: 0 },
      { oldFilePath: "f", newFilePath: "f", type: "A", additions: 2, deletions: 0 }
    ]);
  });

  it("starts at L's first parent when L is a merge commit", async () => {
    const r = newRepo();
    const p = rev(r, "HEAD");
    git(["checkout", "-q", "-b", "side"], r);
    const side = commit(r, "S", { "s.txt": "s\n" });
    git(["checkout", "-q", "main"], r);
    commit(r, "Q", { "q.txt": "q\n" });
    git(["merge", "-q", "--no-ff", "-m", "Q2", "side"], r);
    const q2 = rev(r, "HEAD");
    // L: a merge whose second parent its first already reaches, so `L^..T`
    // is exactly {L, T} — and from the second parent it is not.
    fs.writeFileSync(path.join(r, "l.txt"), "l\n");
    git(["add", "l.txt"], r);
    const tree = out(r, "write-tree");
    const l = out(r, "commit-tree", tree, "-p", q2, "-p", side, "-m", "L");
    git(["reset", "-q", "--hard", l], r);
    const t = commit(r, "T", { "t.txt": "t\n" });
    expect(p).not.toBe(q2);

    const { result } = await compareCommits(simpleGit(r), { hashes: [t, l] });

    expect(result).toMatchObject({ kind: "range", base: q2, tip: t });
    if (result?.kind !== "range") throw new Error("not a range");
    expect(byPath(result.fileChanges)).toEqual([
      { oldFilePath: "l.txt", newFilePath: "l.txt", type: "A", additions: 1, deletions: 0 },
      { oldFilePath: "t.txt", newFilePath: "t.txt", type: "A", additions: 1, deletions: 0 }
    ]);
  });

  it("puts no more than a Windows command line's worth of hashes on any git command", async () => {
    const r = newRepo();
    const init = rev(r, "HEAD");
    const count = 1000;
    const hashes = chain(r, count, init).toReversed(); // newest first
    // Windows refuses a command line over 32767 characters; this git does too.
    const real = simpleGit(r);
    const windowsLike = {
      raw: (args: string[]) =>
        ["git", ...args].join(" ").length > 32767
          ? Promise.reject(new Error("spawn ENAMETOOLONG"))
          : real.raw(args)
    } as unknown as SimpleGit;

    const { result } = await compareCommits(windowsLike, { hashes: hashes.toReversed() });

    expect(result).toMatchObject({ kind: "range", base: init, tip: hashes[0] });
    if (result?.kind !== "range") throw new Error("not a range");
    expect(result.fileChanges).toEqual([
      { oldFilePath: "f", newFilePath: "f", type: "M", additions: 1, deletions: 1 }
    ]);
  });

  it("returns non-ASCII paths unescaped", async () => {
    const r = newRepo();
    const fileName = "файл-測試-ä.txt";
    const a = commit(r, "A", { [fileName]: "content" });
    const b = commit(r, "B", { f: "y" });

    const { result } = await compareCommits(simpleGit(r), { hashes: [a, b] });
    if (result?.kind !== "range") throw new Error("not a range");
    expect(result.fileChanges.some((c) => c.newFilePath === fileName)).toBe(true);
  });

  it("answers null for a hash git does not know", async () => {
    const r = newRepo();
    const { result } = await compareCommits(simpleGit(r), {
      hashes: [rev(r, "HEAD"), "deadbeef1234"]
    });
    expect(result).toBeNull();
  });
});

describe("compareCommits: a selection with holes", () => {
  it("leaves out what a skipped commit changed elsewhere in the same file", async () => {
    const r = newRepo();
    commit(r, "P", { f: nine() });
    const a = commit(r, "A", { f: nine({ 1: "A1" }) });
    commit(r, "B", { f: nine({ 1: "A1", 5: "B5" }) });
    const c = commit(r, "C", { f: nine({ 1: "A1", 5: "B5", 9: "C9" }) });

    const { result } = await compareCommits(simpleGit(r), { hashes: [c, a] });

    expect(result).toMatchObject({ kind: "holes", conflicts: [] });
    if (result?.kind !== "holes") throw new Error("no holes");
    // A's line 1 and C's line 9; B's line 5 is not in it.
    expect(result.fileChanges).toEqual([
      { oldFilePath: "f", newFilePath: "f", type: "M", additions: 2, deletions: 2 }
    ]);
    expect(out(r, "show", result.tip + ":f") + "\n").toBe(nine({ 1: "A1", 9: "C9" }));
  });

  it("leaves out a file a skipped commit added, and touches no ref, HEAD, index or working tree", async () => {
    const r = newRepo();
    const a = commit(r, "A", { "a.txt": "a\n" });
    commit(r, "B", { "b.txt": "b\n" });
    const c = commit(r, "C", { "c.txt": "c1\nc2\n" });
    // Something staged and something untracked, so an index or working tree
    // the query wrote to would show.
    fs.writeFileSync(path.join(r, "f"), "staged");
    git(["add", "f"], r);
    fs.writeFileSync(path.join(r, "untracked.txt"), "u");
    const before = repoSnapshot(r);

    const { result } = await compareCommits(simpleGit(r), { hashes: [a, c] });

    expect(repoSnapshot(r)).toEqual(before);
    expect(result).toMatchObject({ kind: "holes", conflicts: [] });
    if (result?.kind !== "holes") throw new Error("no holes");
    expect(byPath(result.fileChanges)).toEqual([
      { oldFilePath: "a.txt", newFilePath: "a.txt", type: "A", additions: 1, deletions: 0 },
      { oldFilePath: "c.txt", newFilePath: "c.txt", type: "A", additions: 2, deletions: 0 }
    ]);
  });

  it("works for a user with no git identity", async () => {
    const r = newRepo();
    const a = commit(r, "A", { "a.txt": "a\n" });
    commit(r, "B", { "b.txt": "b\n" });
    const c = commit(r, "C", { "c.txt": "c\n" });
    git(["config", "--unset", "user.name"], r);
    git(["config", "--unset", "user.email"], r);
    // No identity from anywhere: no global or system config, and no guessing
    // one from the machine's user and host names.
    git(["config", "user.useConfigOnly", "true"], r);
    const home = makeTempDir("ngg-home-");
    dirs.push(home);
    const emptyConfig = path.join(home, "gitconfig");
    fs.writeFileSync(emptyConfig, "");
    // A bare environment: simple-git refuses to pass on some variables (a
    // pager, say), and English, so the refusal below can be told apart.
    const env: Record<string, string> = {
      LC_ALL: "C",
      GIT_CONFIG_GLOBAL: emptyConfig,
      GIT_CONFIG_NOSYSTEM: "1",
      HOME: home
    };
    for (const name of ["PATH", "SYSTEMROOT"]) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    const noIdentity = simpleGit(r, { unsafe: { allowUnsafeConfigPaths: true } }).env(env);
    // The fixture really has no identity: a plain commit-tree is refused.
    await expect(noIdentity.raw(["commit-tree", "-m", "m", "HEAD^{tree}"])).rejects.toThrow(
      /auto-detection is disabled|identity unknown/
    );

    const { result } = await compareCommits(noIdentity, { hashes: [a, c] });

    expect(result).toMatchObject({ kind: "holes", conflicts: [] });
    if (result?.kind !== "holes") throw new Error("no holes");
    expect(byPath(result.fileChanges).map((f) => f.newFilePath)).toEqual(["a.txt", "c.txt"]);
  });

  it("reports a file a selected commit changed on top of a skipped one as a conflict", async () => {
    const r = newRepo();
    commit(r, "P", { f: nine(), g: "g\n" });
    const a = commit(r, "A", { f: nine({ 1: "A1" }), g: "gA\n" });
    commit(r, "B", { f: nine({ 1: "A1", 5: "B5" }) });
    // C changes the very line B just changed.
    const c = commit(r, "C", { f: nine({ 1: "A1", 5: "C5" }), "h.txt": "h1\nh2\n" });

    const { result } = await compareCommits(simpleGit(r), { hashes: [c, a] });

    expect(result).toMatchObject({ kind: "holes" });
    if (result?.kind !== "holes") throw new Error("no holes");
    // Both selected commits changed f, listed parent before child.
    expect(
      result.conflicts.map((x) => ({ path: x.path, commits: x.commits.map((y) => y.hash) }))
    ).toEqual([{ path: "f", commits: [a, c] }]);
    expect(result.conflicts[0].commits[1]).toEqual({
      hash: c,
      oldFilePath: "f",
      newFilePath: "f",
      type: "M"
    });
    // Every other file keeps its net diff.
    expect(byPath(result.fileChanges)).toEqual([
      { oldFilePath: "g", newFilePath: "g", type: "M", additions: 1, deletions: 1 },
      { oldFilePath: "h.txt", newFilePath: "h.txt", type: "A", additions: 2, deletions: 0 }
    ]);
  });
});

describe("compareCommits: conflicts in a selection with holes", () => {
  it("keeps a conflicting file out of the net diff under the name a later selected commit renamed it to", async () => {
    const r = newRepo();
    commit(r, "P", { f: thirty({}) });
    const a = commit(r, "A", { f: thirty({ 1: "A1" }) });
    commit(r, "B", { f: thirty({ 1: "A1", 15: "B15" }) });
    const c = commit(r, "C", { f: thirty({ 1: "A1", 15: "C15" }) });
    const d = commit(r, "D", { f: null, g: thirty({ 1: "A1", 15: "C15" }) });

    const { result } = await compareCommits(simpleGit(r), { hashes: [d, a, c] });

    expect(result).toMatchObject({ kind: "holes" });
    if (result?.kind !== "holes") throw new Error("no holes");
    expect(result.fileChanges).toEqual([]);
    expect(result.conflicts).toEqual([
      {
        path: "f",
        commits: [
          { hash: a, oldFilePath: "f", newFilePath: "f", type: "M" },
          { hash: c, oldFilePath: "f", newFilePath: "f", type: "M" },
          { hash: d, oldFilePath: "f", newFilePath: "g", type: "R" }
        ]
      }
    ]);
  });

  it("lists a root L among the commits that changed a conflicting file", async () => {
    const r = newRepo(); // root adds f = "x"
    const root = rev(r, "HEAD");
    commit(r, "B", { f: "B\n" });
    const c = commit(r, "C", { f: "C\n" });

    const { result } = await compareCommits(simpleGit(r), { hashes: [c, root] });

    expect(result).toMatchObject({
      kind: "holes",
      base: "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
    });
    if (result?.kind !== "holes") throw new Error("no holes");
    expect(result.conflicts.map((x) => [x.path, x.commits.map((y) => y.hash)])).toEqual([
      ["f", [root, c]]
    ]);
    expect(result.conflicts[0].commits[0]).toEqual({
      hash: root,
      oldFilePath: "f",
      newFilePath: "f",
      type: "A"
    });
  });
});

describe("compareCommits: a selection with no diff to show", () => {
  it("has no single outer commit for commits on two unrelated branches", async () => {
    const r = newRepo();
    const main = commit(r, "M", { f: "m" });
    git(["checkout", "--orphan", "other"], r);
    const other = commit(r, "O", { o: "o" });

    const { result } = await compareCommits(simpleGit(r), { hashes: [main, other] });

    expect(result).toEqual({ kind: "noOuter" });
  });

  it("has no single outer commit for the tips of two branches that fork", async () => {
    const r = newRepo();
    const fork = commit(r, "F", { f: "fork" });
    const left = commit(r, "L", { l: "l" });
    git(["checkout", "-b", "right", fork], r);
    const right = commit(r, "R", { r: "r" });

    const { result } = await compareCommits(simpleGit(r), { hashes: [fork, left, right] });

    expect(result).toEqual({ kind: "noOuter" });
  });

  it("has no single outer commit when the selection's common ancestor is not selected", async () => {
    const r = newRepo();
    commit(r, "X", { x: "x" }); // not selected: A and B fork from it
    const a = commit(r, "A", { a: "a" });
    git(["checkout", "-q", "-b", "other", "HEAD~1"], r);
    const b = commit(r, "B", { b: "b" });
    git(["checkout", "-q", "main"], r);
    git(["merge", "-q", "--no-ff", "-m", "M", "other"], r);
    const m = rev(r, "HEAD");

    const { result } = await compareCommits(simpleGit(r), { hashes: [a, b, m] });

    expect(result).toEqual({ kind: "noOuter" });
  });

  it("has no single outer commit for a long selection with one commit off its line", async () => {
    const r = newRepo();
    const line = chain(r, 100, rev(r, "HEAD"));
    git(["checkout", "-q", "--orphan", "other"], r);
    const off = commit(r, "O", { o: "o" });

    // More than one git call's worth, the stray commit first.
    const { result } = await compareCommits(simpleGit(r), { hashes: [off, ...line] });

    expect(result).toEqual({ kind: "noOuter" });
  });

  it("needs git 2.40 for holes when merge-tree --merge-base fails, and not for a whole range", async () => {
    const r = newRepo();
    const a = commit(r, "A", { "a.txt": "a\n" });
    const b = commit(r, "B", { "b.txt": "b\n" });
    const c = commit(r, "C", { "c.txt": "c\n" });
    const real = simpleGit(r);
    const old = {
      raw: (args: string[]) =>
        args.some((x) => x.startsWith("--merge-base"))
          ? Promise.reject(new Error("error: unknown option `merge-base'"))
          : real.raw(args)
    } as unknown as SimpleGit;

    expect((await compareCommits(old, { hashes: [a, c] })).result).toEqual({
      kind: "unsupported"
    });
    expect((await compareCommits(old, { hashes: [a, b, c] })).result).toMatchObject({
      kind: "range",
      tip: c
    });
  });
});
