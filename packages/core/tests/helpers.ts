import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import { type SimpleGit, simpleGit } from "simple-git";

import { shellCommandPath } from "@ging/core/backend/utils/shellPath";

export {
  fakeGit,
  fakePorts,
  fakeStorage,
  fakeWebview,
  type PromptReply,
  recordingRunRepoMutation
} from "./fakeHost";

/** A git server on this machine that never answers: every request is left
 *  hanging, so a fetch from it keeps its connection open until something stops
 *  the git holding it (#450). Its `url` is a remote to add; `close` waits for
 *  every connection to go, so a git left running hangs the test rather than
 *  pass it. */
export async function hangingGitServer() {
  const connections = new Set<Socket>();
  const server = http.createServer(() => {
    /* never answered */
  });
  server.on("connection", (socket) => {
    connections.add(socket);
    socket.on("close", () => connections.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/repo.git`,
    /** How many connections git still has open to it. */
    openConnections: () => connections.size,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

/** What git says of a worktree removed while it reads the worktrees (#800):
 *  `at` is the worktree's folder in the git dir, or `worktrees` itself when
 *  it was the last linked one. */
export const invalidPath = (at: string) =>
  new Error(`fatal: Invalid path '${at}': No such file or directory\n`);

/** The same, of a worktree whose folder in the git dir is only partly gone. */
export const commondirGone = (at: string) =>
  new Error(`fatal: failed to read ${at}/commondir: No such file or directory\n`);

/** A client of `dir` whose reads of the worktree list, or of the branches,
 *  fail with `errors`, one each, before the rest reach git; and how many of
 *  them there were. */
export function failingReads(
  dir: string,
  what: "worktree list" | "branch",
  errors: readonly Error[]
): { client: SimpleGit; reads: () => number } {
  const client = simpleGit(dir);
  let reads = 0;
  const failing =
    <A extends unknown[], R>(run: (...args: A) => R, counted: (...args: A) => boolean) =>
    (...args: A): R | Promise<never> => {
      if (!counted(...args)) return run(...args);
      const error = errors[reads++];
      return error === undefined ? run(...args) : Promise.reject(error);
    };
  if (what === "branch") {
    client.branch = failing(client.branch.bind(client), () => true) as typeof client.branch;
    client.branchLocal = failing(
      client.branchLocal.bind(client),
      () => true
    ) as typeof client.branchLocal;
  } else {
    client.raw = failing(
      client.raw.bind(client) as (args: string[]) => Promise<string>,
      (args) => args[0] === "worktree" && args[1] === "list"
    ) as typeof client.raw;
  }
  return { client, reads: () => reads };
}

export function git(args: string[], cwd: string) {
  cp.execFileSync("git", args, { cwd, stdio: "pipe" });
}

/** Run git in `cwd` and return what it printed, trimmed. For output whose
 *  leading or trailing whitespace is part of what is asserted, `rawOut`. */
export function out(cwd: string, ...args: string[]): string {
  return rawOut(cwd, ...args).trim();
}

/** Run git in `cwd` and return what it printed, exactly. */
export function rawOut(cwd: string, ...args: string[]): string {
  return cp.execFileSync("git", args, { cwd, stdio: "pipe" }).toString();
}

/** Run git in `cwd` where it is expected to fail — a merge or rebase stopped
 *  by a conflict — and carry on either way. */
export function gitMayFail(args: string[], cwd: string): void {
  try {
    cp.execFileSync("git", args, { cwd, stdio: "pipe" });
  } catch {
    /* expected: the conflict is what the caller wanted */
  }
}

/** Date the last entry of HEAD's reflog in the worktree `repo` at `at` (epoch
 *  ms, whole seconds), as had HEAD last moved then. The file's own mtime is
 *  now's. */
export function dateLastReflogEntry(repo: string, at: number): void {
  const file = path.join(out(repo, "rev-parse", "--absolute-git-dir"), "logs", "HEAD");
  const dated = fs
    .readFileSync(file, "utf8")
    .replace(/> \d+( [+-]\d{4}(?:\t[^\n]*)?\n)$/, `> ${Math.floor(at / 1000)}$1`);
  fs.writeFileSync(file, dated);
}

/** What `git rev-parse <revision>` prints in `repo`, trimmed. */
export function rev(repo: string, revision: string): string {
  return out(repo, "rev-parse", revision);
}

/** Run git against a bare repo (which has no working tree) and capture stdout.
 *  Uses an explicit `--git-dir` rather than `{ cwd: <bareRepo> }`, which git
 *  refuses when the user has `safe.bareRepository = explicit` configured. */
export function bareGit(args: string[], gitDir: string): string {
  return cp.execFileSync("git", [`--git-dir=${gitDir}`, ...args], { stdio: "pipe" }).toString();
}

/** Block the thread for `ms`. Only used to space out cleanup retries, where the
 *  test has already finished and there is nothing else to yield to. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Drop the read-only bit from every file under `dir`.
 *
 * Git writes loose objects and packfiles with mode 444, which on Windows sets
 * `FILE_ATTRIBUTE_READONLY`, and `DeleteFile` refuses to unlink such a file.
 * Some Node builds clear the attribute for you inside recursive `rm` (Node
 * 24.10 does); the one shipped in VS Code's extension host (Node 24.18) does
 * not, and fails with `EPERM` on `.git/objects/**` every single time. Waiting
 * cannot fix that, so clear the bit before retrying.
 */
function makeWritable(dir: string): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return; // already gone, or unreadable — the caller reports the failure
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue; // chmod would follow it out of the tree
    if (entry.isDirectory()) {
      makeWritable(full);
    } else {
      try {
        fs.chmodSync(full, 0o666);
      } catch {
        // best effort — the retry reports if the directory still will not go
      }
    }
  }
}

/**
 * Remove a temp repo created by a test.
 *
 * Two things break a plain `rmSync` on Windows, and both are handled here:
 *
 * - Read-only git objects, which fail deterministically. See `makeWritable`.
 * - A git child process still holding the directory open for a short while
 *   after its promise resolves, which fails intermittently with `EPERM`/
 *   `EBUSY`. `rmSync`'s own `maxRetries` does not cover this: the error comes
 *   from the initial stat, ahead of Node's retry loop, so it gives up after
 *   0ms. Hence the explicit backoff.
 *
 * A cleanup that never succeeds must not fail the test — the leftovers sit in
 * the OS temp directory.
 */
export function rmrf(dir: string): void {
  // Wait between attempts, then `null` for the final attempt, which reports instead.
  for (const delay of [25, 50, 100, 200, 400, null]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      if (delay === null) {
        process.emitWarning(`could not remove test dir ${dir}: ${String(err)}`);
        return;
      }
      makeWritable(dir);
      sleepSync(delay);
    }
  }
}

/** The error `op` rejects with, failing the test when it resolves instead. */
export async function rejection(op: Promise<unknown>): Promise<unknown> {
  try {
    await op;
  } catch (e: unknown) {
    return e;
  }
  throw new Error("expected the operation to fail");
}

/** Repo paths handed to the backend always use "/" separators (see
 *  `getPathFromUri`), and git reports them that way too. `path.join` yields "\"
 *  on Windows, so normalise before comparing against either. */
export function toRepoPath(p: string): string {
  return p.replace(/\\/g, "/");
}

/** `dir` spelled with its Windows 8.3 short names, as `cmd` expands `%~sI`;
 *  `dir` itself where the volume generates none. Windows only. */
export function shortPathOf(dir: string): string {
  return cp.execSync(`for %I in ("${dir}") do @echo %~sI`, { shell: "cmd.exe" }).toString().trim();
}

/**
 * A fresh temp directory, spelled the way git reports it. `os.tmpdir()` can be
 * an 8.3 short name on Windows (C:/Users/RUNNER~1) and a symlink on macOS
 * (/var -> /private/var), while git prints the long, resolved path. Only
 * `realpathSync.native` expands the short name.
 */
export function makeTempDir(prefix: string): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/**
 * Settings every test repo carries in its own `.git/config`.
 *
 * Git for Windows defaults `core.autocrlf` to true, which rewrites LF to CRLF on
 * checkout and breaks working-tree assertions. Pin it per repo rather than relying
 * only on the GIT_CONFIG_* override in setup.ts: simple-git's `.env(name, value)`
 * spawns git with *only* those variables, so process.env does not reach it.
 */
const REPO_CONFIG = `[user]
\temail = t@t.com
\tname = T
[commit]
\tgpgsign = false
[tag]
\tgpgsign = false
[core]
\tautocrlf = false
\teol = lf
`;

/**
 * Create a temp repo with one commit on `main`.
 *
 * Keep the git spawns to a minimum. Inside the VS Code extension host on Windows
 * each one costs 100–250ms, and the extension tests called this from a `setup`
 * hook with Mocha's 2000ms budget. The nine spawns this used to take went over
 * that under load (#116). The three it takes now can still go over it (#283),
 * so those suites make one seed in `suiteSetup` and `copyRepo` it per test.
 *
 * The config is appended to `.git/config` directly instead of one `git config`
 * per key, and `--template=` skips copying the sample hooks, which also keeps
 * the `fs.cpSync` copies small.
 *
 * `init -b` needs git 2.28; setup.ts already relies on GIT_CONFIG_COUNT (2.31).
 * `refFormat` needs a git `hasReftable` says yes of; unsaid, it is git's own.
 */
export function makeRepo(refFormat?: RefFormat): string {
  const dir = makeTempDir("ngg-test-");
  const format = refFormat === undefined ? [] : [`--ref-format=${refFormat}`];
  git(["init", "--template=", "-b", "main", ...format], dir);
  fs.appendFileSync(path.join(dir, ".git", "config"), REPO_CONFIG);
  fs.writeFileSync(path.join(dir, "f"), "x");
  git(["add", "."], dir);
  git(["commit", "-m", "init"], dir);
  return dir;
}

/** How a repository keeps its refs. */
export type RefFormat = "files" | "reftable";

/** Whether the git here can make a repository that keeps its refs in a
 *  reftable (git 2.45). */
export function hasReftable(): boolean {
  const dir = makeTempDir("ngg-reftable-");
  try {
    git(["init", "--template=", "--ref-format=reftable"], dir);
    return true;
  } catch {
    return false;
  } finally {
    rmrf(dir);
  }
}

/**
 * A worktree `linked`, on a branch merged into `main`, where a merge —
 * a squash one when `squash`, which leaves no `MERGE_HEAD` — stopped on a
 * conflict in `f` with a change to `g` set aside (`--autostash`), and `f` was
 * then put back as it was: clean, the change in the autostash alone. The
 * caller removes `main` and `trees`.
 */
export function makeMergeAutostash(options: { squash: boolean; refFormat?: RefFormat }): {
  main: string;
  trees: string;
  linked: string;
} {
  const main = toRepoPath(makeRepo(options.refFormat));
  const trees = makeTempDir("ngg-autostash-");
  const linked = toRepoPath(path.join(trees, "linked"));
  const commit = (file: string, content: string) => {
    fs.writeFileSync(path.join(main, file), content);
    git(["add", file], main);
    git(["commit", "-qm", content], main);
  };
  commit("g", "g");
  git(["checkout", "-q", "-b", "other"], main);
  commit("f", "other");
  git(["checkout", "-q", "main"], main);
  commit("f", "mine");
  git(["worktree", "add", "-q", "-b", "linked", linked], main);
  fs.writeFileSync(path.join(linked, "g"), "set aside");
  gitMayFail(["merge", ...(options.squash ? ["--squash"] : []), "--autostash", "other"], linked);
  git(["checkout", "HEAD", "--", "f"], linked);
  return { main, trees, linked };
}

/** Commit a submodule `sub` to `repo`, of a repository of its own, whose folder
 *  is returned for the caller to remove. A worktree added later has it not
 *  initialised, as git leaves it: `initSubmodules`. */
export function addSubmodule(repo: string): string {
  const library = makeRepo();
  git(["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", library, "sub"], repo);
  git(["commit", "-qm", "add a submodule"], repo);
  return library;
}

/** `addSubmodule`, `sub` with a submodule of its own, `sub/nested`, which its
 *  `.gitmodules` sets to `ignore = all`; the folders for the caller to remove. */
export function addNestedSubmodule(repo: string): string[] {
  const add = ["-c", "protocol.file.allow=always", "submodule", "--quiet", "add"];
  const [library, inner] = [makeRepo(), makeRepo()];
  git([...add, inner, "nested"], library);
  git(["config", "-f", ".gitmodules", "submodule.nested.ignore", "all"], library);
  git(["add", ".gitmodules"], library);
  git(["commit", "-qm", "add a submodule"], library);
  git([...add, library, "sub"], repo);
  git(["commit", "-qm", "add a submodule"], repo);
  return [library, inner];
}

/** Put `repo` on a new branch with no commit yet, and no file. */
export const startUnborn = (repo: string): void => git(["switch", "-q", "--orphan", "fresh"], repo);

/** Run `run` with every folder another user's to git, which looks for a
 *  repository only in those `safe.directory` names: `named` alone. */
export async function withOthersFolders<T>(named: string[], run: () => Promise<T>): Promise<T> {
  const before = { ...process.env };
  const at = Number(process.env.GIT_CONFIG_COUNT ?? 0);
  named.forEach((folder, i) => {
    process.env[`GIT_CONFIG_KEY_${at + i}`] = "safe.directory";
    process.env[`GIT_CONFIG_VALUE_${at + i}`] = folder;
  });
  process.env.GIT_CONFIG_COUNT = String(at + named.length);
  process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = "1";
  try {
    return await run();
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
  }
}

/** Initialise the submodules of `worktree`, and theirs. */
export function initSubmodules(worktree: string): void {
  const update = ["submodule", "--quiet", "update", "--init", "--recursive"];
  git(["-c", "protocol.file.allow=always", ...update], worktree);
}

/**
 * Push two stashes onto `repo` (a `makeRepo()`), changing its file "f" for
 * each, and return their SHAs. `older` is what a caller would have read as
 * `stash@{0}` before `newer` was pushed on top of it and took its number. The
 * working tree is left clean: "f" is "x" again.
 */
export function pushTwoStashes(repo: string): { older: string; newer: string } {
  fs.writeFileSync(path.join(repo, "f"), "older");
  git(["stash", "push", "-m", "older"], repo);
  const older = rev(repo, "stash@{0}");
  fs.writeFileSync(path.join(repo, "f"), "newer");
  git(["stash", "push", "-m", "newer"], repo);
  return { older, newer: rev(repo, "stash@{0}") };
}

/** Files one commit of `makeMergeConflict` changes besides its names: each
 *  name's new content, or `null` to delete it. */
export type FileChanges = Readonly<Record<string, string | null>>;

/**
 * A `makeRepo()` in the middle of a merge that conflicts on every name in
 * `names`: main and side both change each of them from "base", so merging side
 * into main leaves each one unmerged at stages 1, 2 and 3. The caller removes
 * it, as it would a `makeRepo()`.
 *
 * `more` shapes the merge further: `base`, `side` and `main` are other changes
 * each of those commits makes with the names' own (a file side deletes and main
 * changes is a modify/delete conflict); `mergeIn` gets the repository once side
 * is committed and main checked out, and returns where main's commit and the
 * merge are made instead — a linked worktree it added, on a branch of its own
 * from main.
 */
export function makeMergeConflict(
  names: readonly string[],
  more: {
    base?: FileChanges;
    side?: FileChanges;
    main?: FileChanges;
    mergeIn?: (repo: string) => string;
  } = {}
): string {
  const repo = makeRepo();
  const commit = (at: string, text: string, changes: FileChanges = {}) => {
    for (const name of names) fs.writeFileSync(path.join(at, name), `${text}\n`);
    for (const [name, content] of Object.entries(changes)) {
      if (content === null) fs.rmSync(path.join(at, name));
      else fs.writeFileSync(path.join(at, name), content);
    }
    git(["add", "-A"], at);
    git(["commit", "-m", text], at);
  };
  commit(repo, "base", more.base);
  git(["checkout", "-b", "side"], repo);
  commit(repo, "side", more.side);
  git(["checkout", "main"], repo);
  const at = more.mergeIn?.(repo) ?? repo;
  commit(at, "main", more.main);
  gitMayFail(["merge", "side"], at);
  return repo;
}

/**
 * A temp repo copied from `seed` (a `makeRepo()` made once per suite), for hooks
 * whose budget is too tight for three spawns under load. One spawn instead,
 * about a quarter of `makeRepo()`'s time (#283).
 *
 * The copy keeps the seed's commit, so every copy has the same SHA. That is
 * already true of two `makeRepo()`s made in the same second: the commit object
 * holds nothing but a fixed tree, identity and message plus a whole-second
 * timestamp. It is still kept to the extension suites, which only need a
 * directory that is a repo. The backend suites have 30s budgets and nothing to
 * gain, and a seed shared across a vitest worker's files would outlive the suite
 * that made it, with only a process-exit hook left to remove it.
 *
 * The refresh is the one spawn that cannot go. The copied file has a new mtime,
 * so the copied index no longer matches it: `git status` refreshes and never
 * notices, but plumbing that reads the index as is, like `git diff-files`,
 * reports the file modified.
 */
export function copyRepo(seed: string): string {
  const dir = makeTempDir("ngg-test-");
  fs.cpSync(seed, dir, { recursive: true });
  git(["update-index", "-q", "--refresh"], dir);
  return dir;
}

/** Mocha budget for the `suiteSetup` that makes an extension suite's seed: one
 *  `makeRepo()`, which has run to 2.4s on a loaded machine against Mocha's
 *  default 2000ms (#283). Paid once per suite rather than once per test. */
export const SEED_TIMEOUT_MS = 10_000;

/**
 * Run `git rebase --interactive <args>` in `repo` with `todo` as the todo
 * list, as GING's sequence editor hands git one, and carry on whether or not
 * it stops on a conflict. The editor is a node script copying the todo in:
 * `cp` is not a program git's shell finds on every platform.
 */
export function rebaseWithTodo(repo: string, todo: string, args: string[]): void {
  const dir = makeTempDir("ngg-todo-");
  try {
    const todoFile = path.join(dir, "todo");
    const editor = path.join(dir, "editor.js");
    fs.writeFileSync(todoFile, todo);
    fs.writeFileSync(
      editor,
      `require("fs").copyFileSync(${JSON.stringify(todoFile)}, process.argv[2]);\n`
    );
    try {
      cp.execFileSync("git", ["rebase", "--interactive", ...args], {
        cwd: repo,
        stdio: "pipe",
        env: {
          ...process.env,
          GIT_SEQUENCE_EDITOR: `${shellCommandPath(process.execPath)} ${shellCommandPath(editor)}`
        }
      });
    } catch {
      /* stopped on a conflict, which is what the caller may want */
    }
  } finally {
    rmrf(dir);
  }
}

/** `git rebase --continue` in `repo`, with no editor for the message, carrying
 *  on whether or not it stops on the next conflict. */
export function continueRebase(repo: string): void {
  try {
    cp.execFileSync("git", ["rebase", "--continue"], {
      cwd: repo,
      stdio: "pipe",
      env: { ...process.env, GIT_EDITOR: "true" }
    });
  } catch {
    /* stopped on the next conflict */
  }
}

/**
 * A repository set up to rebase `feature-a` onto `main` and move its child
 * `feature-b` along (#194): `feature-a` is A1 then A2 on `init`, `feature-b`
 * branches off at A1 with B1 then B2, and `main` has M. A2, B2 and M each
 * rewrite `f`, so the rebase the returned `todo` spells stops twice: on
 * A2 (the parent's), then on B2 (the child's). `side` is `init` and a commit
 * touching nothing else, so onto it the same rebase goes through at once.
 * `feature-a` is checked out.
 */
export function makeChildRebaseRepo(): {
  repo: string;
  todo: string;
  tips: { featureA: string; featureB: string };
} {
  const repo = makeRepo();
  const commit = (file: string, content: string, message: string) => {
    fs.writeFileSync(path.join(repo, file), content);
    git(["add", "."], repo);
    git(["commit", "-m", message], repo);
  };
  git(["checkout", "-b", "feature-a"], repo);
  commit("a.txt", "a1", "A1");
  commit("f", "a2", "A2");
  git(["checkout", "-b", "feature-b", "feature-a~1"], repo);
  commit("b.txt", "b1", "B1");
  commit("f", "b2", "B2");
  git(["checkout", "-b", "side", "main"], repo);
  commit("s.txt", "s", "S");
  git(["checkout", "main"], repo);
  commit("f", "m", "M");
  git(["checkout", "feature-a"], repo);
  const todo = [
    `pick ${rev(repo, "feature-a~1")} A1`,
    "label fork",
    `pick ${rev(repo, "feature-a")} A2`,
    "label tip",
    "reset fork",
    `pick ${rev(repo, "feature-b~1")} B1`,
    `pick ${rev(repo, "feature-b")} B2`,
    "update-ref refs/heads/feature-b",
    "reset tip",
    ""
  ].join("\n");
  return {
    repo,
    todo,
    tips: { featureA: rev(repo, "feature-a"), featureB: rev(repo, "feature-b") }
  };
}

/** Start {@link makeChildRebaseRepo}'s rebase onto `main`, which stops on
 *  A2 — or onto `side`, which does not stop. */
export function startChildRebase(repo: string, todo: string, onto = "main"): void {
  rebaseWithTodo(repo, todo, ["--onto", onto, "main", "feature-a"]);
}

/** Resolve the conflict on `f` and go on with the rebase. */
export function resolveAndContinue(repo: string): void {
  fs.writeFileSync(path.join(repo, "f"), "resolved");
  git(["add", "f"], repo);
  continueRebase(repo);
}
