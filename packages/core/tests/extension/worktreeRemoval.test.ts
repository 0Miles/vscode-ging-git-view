import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit, type SimpleGit } from "simple-git";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  createWorktreeRemoval,
  scanFolder,
  type ScanFs,
  nodeWorktreeDisk,
  type WorktreeBatchItem,
  type WorktreeBatchOutcome,
  type WorktreeRemovalDisk,
  type WorktreeRemovalRequest,
  type WorktreeScan
} from "@ging/core/extension/worktreeRemoval";

import {
  addNestedSubmodule,
  addSubmodule,
  fakePorts,
  git,
  hasReftable,
  initSubmodules,
  makeMergeAutostash,
  makeRepo,
  makeTempDir,
  out,
  type PromptReply,
  rebaseWithTodo,
  rmrf,
  startUnborn,
  toRepoPath,
  withOthersFolders
} from "@ging/core/tests/helpers";

// Removing a linked worktree (#510) against real git and a real disk: the
// user's answers come from a script, and whether the worktree went is read
// off git's list and the disk afterwards, as the command itself reads it.

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmrf(dir);
});

/** A folder of its own, removed after the test. */
function place(prefix = "ngg-wtr-"): string {
  const dir = makeTempDir(prefix);
  made.push(dir);
  return dir;
}

/** A repository with one commit, and a linked worktree on a new branch
 *  beside it, as git spells both. */
function repoWithWorktree(): { main: string; linked: string } {
  const main = toRepoPath(makeRepo());
  const linked = toRepoPath(path.join(place(), "linked"));
  made.push(main);
  git(["worktree", "add", linked, "-b", "linked"], main);
  return { main, linked };
}

/** `repoWithWorktree`, with a submodule `sub` committed, which the linked
 *  worktree has initialised unless told otherwise. */
function repoWithSubmodule(initialised = true): { main: string; linked: string } {
  const main = toRepoPath(makeRepo());
  made.push(main, addSubmodule(main));
  const linked = toRepoPath(path.join(place(), "linked"));
  git(["worktree", "add", linked, "-b", "linked"], main);
  if (initialised) initSubmodules(linked);
  return { main, linked };
}

/** `repoWithSubmodule`, `sub` holding a submodule `nested` set to `ignore = all`
 *  there, with a change not committed in it. */
function repoWithNestedChange(): { main: string; linked: string; changed: string } {
  const main = toRepoPath(makeRepo());
  made.push(main, ...addNestedSubmodule(main));
  const linked = toRepoPath(path.join(place(), "linked"));
  git(["worktree", "add", linked, "-b", "linked"], main);
  initSubmodules(linked);
  const changed = path.join(linked, "sub", "nested", "f");
  fs.writeFileSync(changed, "changed");
  return { main, linked, changed };
}

/** `repoWithSubmodule`, the submodule holding a link `shared` to `kept`, which
 *  git does not track there. */
function repoWithLinkInSubmodule(kept: string): { main: string; linked: string } {
  const { main, linked } = repoWithSubmodule();
  linkFolder(kept, path.join(linked, "sub", "shared"));
  return { main, linked };
}

/** `repoWithSubmodule`, content staged in the submodule that no commit has, and
 *  a link to `kept` where its file was; `staged` reads that content. */
function repoWithStagedBehindLink(kept: string) {
  const { main, linked } = repoWithSubmodule();
  const sub = path.join(linked, "sub");
  fs.writeFileSync(path.join(sub, "f"), "staged only");
  git(["add", "f"], sub);
  fs.rmSync(path.join(sub, "f"));
  linkFolder(kept, path.join(sub, "f"));
  const staged = () => cp.execFileSync("git", ["show", ":f"], { cwd: sub }).toString();
  return { main, linked, staged };
}

/** `repoWithSubmodule`, the submodule holding a committed link `shared` to
 *  `kept`. Not on Windows: a junction committed is not checked out as a link. */
function repoWithTrackedLinkInSubmodule(kept: string): { main: string; linked: string } {
  const main = toRepoPath(makeRepo());
  const library = addSubmodule(main);
  made.push(main, library);
  linkFolder(kept, path.join(library, "shared"));
  git(["add", "shared"], library);
  git(["commit", "-qm", "a link"], library);
  git(["-c", "protocol.file.allow=always", "submodule", "--quiet", "update", "--remote"], main);
  git(["commit", "-qam", "move the submodule"], main);
  const linked = toRepoPath(path.join(place(), "linked"));
  git(["worktree", "add", linked, "-b", "linked"], main);
  initSubmodules(linked);
  return { main, linked };
}

/** A disk on which `file` is written as a link is taken out. */
const writingMeanwhile = (file: string): Partial<WorktreeRemovalDisk> => ({
  unlink: async (link) => {
    await nodeWorktreeDisk.unlink(link);
    fs.writeFileSync(file, "meanwhile");
  }
});

/** A link at `link` to the folder `target`: a junction on Windows, which
 *  needs no privilege, a symlink elsewhere. */
function linkFolder(target: string, link: string): void {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
}

/** A folder outside every worktree holding one file: what a link points at,
 *  and what must outlive the removal. */
function sentinel(): string {
  const dir = path.join(place("ngg-sentinel-"), "kept");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "keep.txt"), "still here");
  return dir;
}

/** Git ignores `pattern` in every worktree of `main`. */
function ignore(main: string, pattern: string): void {
  // A test repository is made with no template, so with no `info` folder.
  fs.mkdirSync(path.join(main, ".git", "info"), { recursive: true });
  fs.appendFileSync(path.join(main, ".git", "info", "exclude"), `${pattern}\n`);
}

/** Start a rebase in `linked` that stops before its first commit, its change
 *  not committed set aside: the worktree is clean, and `f` as committed. */
function pauseRebaseWithAutostash(linked: string): void {
  fs.writeFileSync(path.join(linked, "f"), "set aside");
  rebaseWithTodo(linked, "break\n", ["--autostash", "main"]);
}

/** The merges whose autostash is kept where a rebase's is not (#779): a squash
 *  one leaves no `MERGE_HEAD`, and a reftable repository no file for it. */
const MERGE_AUTOSTASHES = [
  { name: "a squash merge", squash: true, refFormat: "files" as const },
  ...(hasReftable()
    ? [
        { name: "a merge, refs in a reftable", squash: false, refFormat: "reftable" as const },
        { name: "a squash merge, refs in a reftable", squash: true, refFormat: "reftable" as const }
      ]
    : [])
];

/** `makeMergeAutostash`, removed after the test. */
function mergeAutostash(options: { squash: boolean; refFormat: "files" | "reftable" }) {
  const { main, trees, linked } = makeMergeAutostash(options);
  made.push(main, trees);
  return { main, linked };
}

/** The worktree paths git lists for `main`. */
function worktreePaths(main: string): string[] {
  return cp
    .execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: main, stdio: "pipe" })
    .toString()
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length).trim());
}

function harness(
  main: string,
  disk: Partial<WorktreeRemovalDisk> = {},
  /** Run as each question is asked, before it is answered. */
  onAsk: (message: string) => void = () => {},
  /** `git status` fails without a word, which simple-git takes for success. */
  statusFails = false
) {
  const { ports, calls, answers } = fakePorts();
  /** What was done, in order: the host's hooks and the gits that change. */
  const events: string[] = [];
  const recorded = (repo: string): SimpleGit => {
    const client = simpleGit(repo);
    const raw = client.raw.bind(client) as (args: string[]) => Promise<string>;
    (client as unknown as { raw: (args: string[]) => Promise<string> }).raw = (args) => {
      // Told without the `-c <config>` before it.
      const at = args.indexOf("worktree");
      if (at !== -1 && ["remove", "prune"].includes(args[at + 1])) {
        events.push(`git ${args.slice(at).join(" ")}`);
      }
      if (statusFails && args.includes("status")) return Promise.resolve("");
      return raw(args);
    };
    return client;
  };
  const removal = createWorktreeRemoval({
    l10n: ports.l10n,
    gitClientFor: recorded,
    logger: ports.logger,
    disk
  });
  const prompts: WorktreeRemovalRequest["prompts"] = {
    choose: (message, options) => {
      onAsk(message);
      return ports.prompts.choose(message, options);
    },
    showError: (message, ...actions) => ports.prompts.showError(message, ...actions)
  };
  const request = (
    worktree: string,
    overrides: Partial<WorktreeRemovalRequest> = {}
  ): WorktreeRemovalRequest => ({
    repo: main,
    worktree,
    prompts,
    leaving: { switchBack: false, closeTab: false },
    signal: new AbortController().signal,
    release: async () => {
      events.push("release");
      return true;
    },
    reopen: () => events.push("reopen"),
    reveal: (folder) => events.push(`reveal ${folder}`),
    refresh: () => events.push("refresh"),
    ...overrides
  });
  return {
    removal,
    request,
    events,
    answers,
    /** Queue the user's answers, in the order the questions come. */
    answer: (...replies: PromptReply[]) => answers.replies.push(...replies),
    /** Each question asked: its message and detail. */
    questions: () =>
      calls
        .filter(([name]) => name === "choose")
        .map(([, message, options]) => ({
          message: message as string,
          detail: (options as { detail?: string }).detail ?? "",
          actions: (options as { actions: string[] }).actions
        })),
    errors: () =>
      calls.filter(([name]) => name === "showError").map(([, ...args]) => args as string[])
  };
}

describe("scanFolder", () => {
  it("finds every link to a folder however deep, in ignored folders too, and follows none", async () => {
    const root = place();
    const outside = sentinel();
    // A link inside what a link points at is not the worktree's.
    linkFolder(place(), path.join(outside, "beyond"));
    linkFolder(outside, path.join(root, "node_modules"));
    linkFolder(outside, path.join(root, "a", "b", "c", "deep"));
    fs.mkdirSync(path.join(root, "plain"));
    fs.writeFileSync(path.join(root, "plain", "file.txt"), "x");
    // A link to a file, and one to nothing: git takes each out as a file.
    if (process.platform !== "win32") {
      fs.symlinkSync(path.join(root, "plain", "file.txt"), path.join(root, "to-file"));
      fs.symlinkSync(path.join(root, "nowhere"), path.join(root, "dangling"));
    }

    const { links } = await scanFolder(root, new AbortController().signal);

    expect(links.map((link) => [toRepoPath(path.relative(root, link.path)), link.target])).toEqual([
      ["a/b/c/deep", expect.stringContaining("kept")],
      ["node_modules", expect.stringContaining("kept")]
    ]);
    for (const link of links) {
      expect(fs.realpathSync.native(link.target)).toBe(fs.realpathSync.native(outside));
    }
  });

  it("finds every folder that holds a `.git`, a folder or a file, but the root and what a link leads to, reading each folder once (#793)", async () => {
    const root = place();
    const outside = sentinel();
    fs.mkdirSync(path.join(outside, ".git"));
    linkFolder(outside, path.join(root, "linked"));
    for (const repo of [".", "ign/clone", "ign/clone/vendor/deep"]) {
      fs.mkdirSync(path.join(root, repo, ".git", "refs"), { recursive: true });
    }
    fs.mkdirSync(path.join(root, "ign", "worktree"));
    fs.writeFileSync(path.join(root, "ign", "worktree", ".git"), "gitdir: /elsewhere\n");
    fs.mkdirSync(path.join(root, "plain", "git"), { recursive: true });
    const read: string[] = [];

    const { links, repos } = await scanFolder(root, new AbortController().signal, {
      readdir: (dir) => {
        read.push(dir);
        return fs.promises.readdir(dir, { withFileTypes: true });
      },
      lstat: (entry) => fs.promises.lstat(entry),
      stat: (entry) => fs.promises.stat(entry),
      readlink: (link) => fs.promises.readlink(link)
    });

    expect(repos.map((repo) => toRepoPath(path.relative(root, repo)))).toEqual([
      "ign/clone",
      "ign/clone/vendor/deep",
      "ign/worktree"
    ]);
    expect(links).toHaveLength(1);
    expect(new Set(read).size).toBe(read.length);
  });

  it("stops once the page that asked is gone", async () => {
    const root = place();
    fs.mkdirSync(path.join(root, "a"));
    const gone = new AbortController();
    gone.abort(new Error("page closed"));

    await expect(scanFolder(root, gone.signal)).rejects.toThrow("page closed");
  });

  it("stops at once when the page that asked is gone, though a folder's read never returns (#618)", async () => {
    const root = path.join(path.sep, "scan");
    const count = { reads: 0 };
    const scanFs: ScanFs = {
      readdir: async (dir) => {
        count.reads++;
        // `hang` is on a mount that answers nothing; the others take a while.
        if (path.basename(dir) === "hang") return new Promise(() => {});
        if (dir !== root) await new Promise((resolve) => setTimeout(resolve, 20));
        return (dir === root ? ["hang", "f1", "f2"] : ["g"]).map((name) => ({
          name,
          isDirectory: () => true,
          isSymbolicLink: () => false
        }));
      },
      lstat: async () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
      stat: async () => ({ isDirectory: () => true }),
      readlink: async () => "/elsewhere"
    };
    const gone = new AbortController();
    setTimeout(() => gone.abort(new Error("page closed")), 5);

    const settled = await Promise.race([
      scanFolder(root, gone.signal, scanFs).then(
        () => "resolved",
        (e: unknown) => `rejected: ${(e as Error).message}`
      ),
      new Promise((resolve) => setTimeout(() => resolve("still pending"), 500))
    ]);
    const readsAtAbort = count.reads;
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(settled).toBe("rejected: page closed");
    // The root and its three folders, read before it was gone; none after.
    expect(readsAtAbort).toBe(4);
    expect(count.reads).toBe(4);
  });

  it("reads no folder once it fails, and settles only once none is read, so a scan after it runs alone (#618)", async () => {
    // A tree on no disk: `bad` holds a link whose target cannot be read; each
    // `a` folder is read a while later, and holds folders of its own.
    const root = path.join(path.sep, "scan");
    const tree = new Map<string, string[] | "link">([
      [root, ["bad", "a1", "a2", "a3", "a4"]],
      [path.join(root, "bad"), ["link"]],
      [path.join(root, "bad", "link"), "link"]
    ]);
    for (const a of ["a1", "a2", "a3", "a4"]) {
      tree.set(path.join(root, a), ["c1", "c2"]);
      tree.set(path.join(root, a, "c1"), []);
      tree.set(path.join(root, a, "c2"), []);
    }
    const isLink = (entry: string) => tree.get(entry) === "link";
    /** A scan's disk: how many folders it read, and reads now. */
    const disk = (readlink: (link: string) => Promise<string>) => {
      const count = { reads: 0, reading: 0 };
      const scanFs: ScanFs = {
        readdir: async (dir) => {
          count.reads++;
          count.reading++;
          if (path.basename(dir).startsWith("a")) {
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          count.reading--;
          const names = tree.get(dir);
          if (!Array.isArray(names)) throw new Error(`no folder ${dir}`);
          return names.map((name) => ({
            name,
            isDirectory: () => !isLink(path.join(dir, name)),
            isSymbolicLink: () => isLink(path.join(dir, name))
          }));
        },
        lstat: async (entry) => ({
          isDirectory: () => !isLink(entry),
          isSymbolicLink: () => isLink(entry)
        }),
        stat: async () => ({ isDirectory: () => true }),
        readlink
      };
      return { count, scanFs };
    };
    const first = disk(() => Promise.reject(new Error("cannot read link")));
    let atReject = { reads: -1, reading: -1 };

    await expect(
      scanFolder(root, new AbortController().signal, first.scanFs).catch((e: unknown) => {
        atReject = { ...first.count };
        throw e;
      })
    ).rejects.toThrow("cannot read link");
    // Tried again at once: the first reads nothing meanwhile, nor after.
    const retry = disk(async () => "/elsewhere");
    const { links } = await scanFolder(root, new AbortController().signal, retry.scanFs);
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(atReject.reading).toBe(0);
    expect(first.count).toEqual({ reads: atReject.reads, reading: 0 });
    // The retry read every folder: the root, `bad`, four `a`s and theirs.
    expect(retry.count.reads).toBe(14);
    expect(links).toEqual([{ path: path.join(root, "bad", "link"), target: "/elsewhere" }]);
  });
});

describe("remove", () => {
  it("removes a clean linked worktree once asked — saying ignored files go too — and says nothing after", async () => {
    const { main, linked } = repoWithWorktree();
    ignore(main, "build/");
    fs.mkdirSync(path.join(linked, "build"));
    fs.writeFileSync(path.join(linked, "build", "out.js"), "x");
    const h = harness(main);
    h.answer("worktree.remove.action");

    const outcome = await h.removal.remove(h.request(linked));

    expect(outcome).toBe("removed");
    expect(worktreePaths(main)).toEqual([main]);
    expect(fs.existsSync(linked)).toBe(false);
    expect(h.questions()).toEqual([
      {
        message: `worktree.remove.confirm|${linked}`,
        detail: "worktree.remove.confirmDetail",
        actions: ["worktree.remove.action"]
      }
    ]);
    expect(h.events).toEqual(["release", `git worktree remove ${linked}`, "refresh"]);
    expect(h.errors()).toEqual([]);
  });

  it("says in the question what letting go of the worktree does, and does it before git runs", async () => {
    const { main, linked } = repoWithWorktree();
    const h = harness(main);
    h.answer("worktree.remove.action");

    await h.removal.remove(h.request(linked, { leaving: { switchBack: true, closeTab: true } }));

    expect(h.questions()[0].detail).toBe(
      [
        "worktree.remove.confirmDetail",
        "worktree.remove.switchBack",
        "worktree.remove.closeTab"
      ].join("\n")
    );
    expect(h.events.indexOf("release")).toBeLessThan(
      h.events.indexOf(`git worktree remove ${linked}`)
    );
  });

  it("leaves what a link in the worktree points at whole, taking the link out first", async () => {
    const { main, linked } = repoWithWorktree();
    const kept = sentinel();
    // The repository's own `node_modules` junction, as it bit this repo.
    linkFolder(kept, path.join(linked, "node_modules"));
    ignore(main, "node_modules");
    const target = fs.readlinkSync(path.join(linked, "node_modules"));
    const h = harness(main);
    h.answer("worktree.remove.action");

    const outcome = await h.removal.remove(h.request(linked));

    expect(outcome).toBe("removed");
    expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
    expect(fs.readFileSync(path.join(kept, "keep.txt"), "utf8")).toBe("still here");
    expect(worktreePaths(main)).toEqual([main]);
    expect(fs.existsSync(linked)).toBe(false);
    // Listed in the question, each with what it points to.
    expect(h.questions()[0].detail).toBe(
      ["worktree.remove.confirmDetail", "worktree.remove.links", `node_modules → ${target}`].join(
        "\n"
      )
    );
    expect(h.errors()).toEqual([]);
  });

  it("leaves the link and the worktree as they were when the user will not lose what is not committed", async () => {
    const { main, linked } = repoWithWorktree();
    const kept = sentinel();
    const link = path.join(linked, "node_modules");
    linkFolder(kept, link);
    ignore(main, "node_modules");
    fs.writeFileSync(path.join(linked, "untracked.txt"), "work");
    const h = harness(main);
    // Remove, then — asked whether to lose the untracked file — dismissed.
    h.answer("worktree.remove.action", undefined);

    const outcome = await h.removal.remove(h.request(linked));

    expect(outcome).toBe("cancelled");
    expect(h.questions()[1]).toEqual({
      message: `worktree.remove.forcePrompt|${linked}`,
      detail: "worktree.remove.forceDetail",
      actions: ["worktree.remove.forceAction"]
    });
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync.native(link)).toBe(fs.realpathSync.native(kept));
    expect(worktreePaths(main)).toEqual([main, linked]);
    expect(fs.existsSync(path.join(linked, "untracked.txt"))).toBe(true);
    // Nothing removed, so the Tab it closed comes back.
    expect(h.events).toEqual(["release", "reopen"]);
    expect(h.errors()).toEqual([]);
  });

  it("removes a worktree with a link and changes once the user will lose them", async () => {
    const { main, linked } = repoWithWorktree();
    const kept = sentinel();
    linkFolder(kept, path.join(linked, "node_modules"));
    ignore(main, "node_modules");
    fs.writeFileSync(path.join(linked, "untracked.txt"), "work");
    const h = harness(main);
    h.answer("worktree.remove.action", "worktree.remove.forceAction");

    const outcome = await h.removal.remove(h.request(linked));

    expect(outcome).toBe("removed");
    expect(h.events).toContain(`git worktree remove --force ${linked}`);
    expect(worktreePaths(main)).toEqual([main]);
    expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
  });

  it("puts a link back where it was, to what it pointed at, when git still refuses once it is out", async () => {
    const { main, linked } = repoWithWorktree();
    const kept = sentinel();
    const link = path.join(linked, "node_modules");
    linkFolder(kept, link);
    ignore(main, "node_modules");
    const before = fs.readlinkSync(link);
    // Locked after the question: git refuses a locked worktree, `--force` or not.
    const h = harness(main, {}, () => git(["worktree", "lock", linked], main));
    h.answer("worktree.remove.action");

    const outcome = await h.removal.remove(h.request(linked));

    expect(outcome).toBe("failed");
    expect(h.events).toEqual(["release", `git worktree remove ${linked}`, "refresh", "reopen"]);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(link)).toBe(before);
    expect(fs.realpathSync.native(link)).toBe(fs.realpathSync.native(kept));
    expect(worktreePaths(main)).toEqual([main, linked]);
    // Said, with git's line; no link listed, each was put back.
    expect(h.errors()).toEqual([
      [expect.stringMatching(`^worktree.remove.failed\\|${linked}: .+`)]
    ]);
    expect(h.errors()[0][0]).not.toContain("worktree.remove.notRelinked");
    // Not offered `--force`: there is nothing to lose.
    expect(h.questions()).toHaveLength(1);
  });

  it("lists each link it could not put back", async () => {
    const { main, linked } = repoWithWorktree();
    const kept = sentinel();
    linkFolder(kept, path.join(linked, "a"));
    linkFolder(kept, path.join(linked, "b"));
    ignore(main, "a");
    ignore(main, "b");
    const target = fs.readlinkSync(path.join(linked, "b"));
    const h = harness(
      main,
      {
        relink: async (link) => {
          if (link.path.endsWith("b")) throw new Error("EPERM");
          fs.symlinkSync(link.target, link.path, process.platform === "win32" ? "junction" : "dir");
        }
      },
      () => git(["worktree", "lock", linked], main)
    );
    h.answer("worktree.remove.action");

    expect(await h.removal.remove(h.request(linked))).toBe("failed");

    const [[said]] = h.errors();
    expect(said.split("\n").slice(1)).toEqual(["worktree.remove.notRelinked", `b → ${target}`]);
    expect(fs.lstatSync(path.join(linked, "a")).isSymbolicLink()).toBe(true);
  });

  describe("links to folders, judged as before they are taken out (#617)", () => {
    // A link git tracks is a symlink git checks out; a junction, which is
    // what Windows gets here, it does not.
    const itTracked = it.skipIf(process.platform === "win32");

    /** A link at `name` in `linked` to `kept`, committed on its branch. */
    const trackedLink = (linked: string, kept: string, name = "shared") => {
      linkFolder(kept, path.join(linked, name));
      git(["add", name], linked);
      git(["commit", "-m", "link"], linked);
      return path.join(linked, name);
    };

    itTracked(
      "removes a clean worktree holding a link git tracks with `--force`, asking nothing about it",
      async () => {
        const { main, linked } = repoWithWorktree();
        const kept = sentinel();
        trackedLink(linked, kept);
        const h = harness(main);
        h.answer("worktree.remove.action");

        const outcome = await h.removal.remove(h.request(linked));

        expect(outcome).toBe("removed");
        expect(h.questions().map((q) => q.message)).toEqual([`worktree.remove.confirm|${linked}`]);
        expect(h.events).toEqual(["release", `git worktree remove --force ${linked}`, "refresh"]);
        expect(worktreePaths(main)).toEqual([main]);
        expect(fs.existsSync(linked)).toBe(false);
        expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
        expect(h.errors()).toEqual([]);
      }
    );

    // On Windows git lists the junction as an untracked folder, `shared/`.
    it("asks nothing about losing a link git neither tracks nor ignores when it is all there is, and removes without `--force`", async () => {
      const { main, linked } = repoWithWorktree();
      const kept = sentinel();
      linkFolder(kept, path.join(linked, "shared"));
      const h = harness(main);
      h.answer("worktree.remove.action");

      const outcome = await h.removal.remove(h.request(linked));

      expect(outcome).toBe("removed");
      expect(h.questions().map((q) => q.message)).toEqual([`worktree.remove.confirm|${linked}`]);
      expect(h.events).toEqual(["release", `git worktree remove ${linked}`, "refresh"]);
      expect(worktreePaths(main)).toEqual([main]);
      expect(fs.existsSync(linked)).toBe(false);
      expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
    });

    it("still asks when something besides the links is not committed", async () => {
      const { main, linked } = repoWithWorktree();
      linkFolder(sentinel(), path.join(linked, "shared"));
      fs.writeFileSync(path.join(linked, "untracked.txt"), "work");
      const h = harness(main);
      h.answer("worktree.remove.action", undefined);

      expect(await h.removal.remove(h.request(linked))).toBe("cancelled");

      expect(h.questions()[1].message).toBe(`worktree.remove.forcePrompt|${linked}`);
      expect(fs.existsSync(path.join(linked, "untracked.txt"))).toBe(true);
      expect(worktreePaths(main)).toEqual([main, linked]);
    });

    /** Takes each link out, then changes the worktree as a program in it
     *  might meanwhile: an untracked file. */
    const unlinkThenDirty = (linked: string): Partial<WorktreeRemovalDisk> => ({
      unlink: async (link) => {
        await nodeWorktreeDisk.unlink(link);
        fs.writeFileSync(path.join(linked, "appeared.txt"), "new");
      }
    });

    it("says git asks to force the removal once the links are out, when the worktree changed meanwhile", async () => {
      const { main, linked } = repoWithWorktree();
      const kept = sentinel();
      const link = path.join(linked, "node_modules");
      linkFolder(kept, link);
      ignore(main, "node_modules");
      const h = harness(main, unlinkThenDirty(linked));
      h.answer("worktree.remove.action");

      expect(await h.removal.remove(h.request(linked))).toBe("failed");

      expect(h.errors()).toEqual([
        [expect.stringMatching(`^worktree.remove.unlinkNeedsForce\\|${linked}(: .+)?$`)]
      ]);
      expect(h.events).toEqual(["release", `git worktree remove ${linked}`, "refresh", "reopen"]);
      expect(worktreePaths(main)).toEqual([main, linked]);
      expect(fs.realpathSync.native(link)).toBe(fs.realpathSync.native(kept));
      expect(h.questions()).toHaveLength(1);
    });

    itTracked(
      "does not force a worktree holding a tracked link when more than the links changed once they are out",
      async () => {
        const { main, linked } = repoWithWorktree();
        const kept = sentinel();
        const link = trackedLink(linked, kept);
        const h = harness(main, unlinkThenDirty(linked));
        h.answer("worktree.remove.action");

        expect(await h.removal.remove(h.request(linked))).toBe("failed");

        expect(h.events).toEqual(["release", `git worktree remove ${linked}`, "refresh", "reopen"]);
        expect(h.errors()).toEqual([
          [expect.stringMatching(`^worktree.remove.unlinkNeedsForce\\|${linked}(: .+)?$`)]
        ]);
        expect(fs.readFileSync(path.join(linked, "appeared.txt"), "utf8")).toBe("new");
        expect(fs.readlinkSync(link)).toBe(kept);
        expect(worktreePaths(main)).toEqual([main, linked]);
      }
    );
  });

  it("asks whether to lose what is not committed only once git refused, and removes it all the same when told to", async () => {
    const { main, linked } = repoWithWorktree();
    fs.writeFileSync(path.join(linked, "f"), "changed");
    const h = harness(main);
    h.answer("worktree.remove.action", "worktree.remove.forceAction");

    const outcome = await h.removal.remove(h.request(linked));

    expect(outcome).toBe("removed");
    expect(h.events).toEqual([
      "release",
      `git worktree remove ${linked}`,
      `git worktree remove --force ${linked}`,
      "refresh"
    ]);
    expect(worktreePaths(main)).toEqual([main]);
    expect(fs.existsSync(linked)).toBe(false);
  });

  it("leaves a worktree git refused as it was when the user will not lose what is not committed", async () => {
    const { main, linked } = repoWithWorktree();
    fs.writeFileSync(path.join(linked, "f"), "changed");
    const h = harness(main);
    h.answer("worktree.remove.action", undefined);

    expect(await h.removal.remove(h.request(linked))).toBe("cancelled");

    expect(worktreePaths(main)).toEqual([main, linked]);
    expect(fs.readFileSync(path.join(linked, "f"), "utf8")).toBe("changed");
    expect(h.events).toEqual(["release", `git worktree remove ${linked}`, "reopen"]);
    expect(h.errors()).toEqual([]);
  });

  describe("changes a rebase in progress set aside, which git removes without a word (#779)", () => {
    it.each([
      ["holding no link", false],
      ["holding a link to a folder", true]
    ])("asks before losing them, and leaves all as it was when dismissed, %s", async (_, links) => {
      const { main, linked } = repoWithWorktree();
      ignore(main, "shared");
      const kept = sentinel();
      const link = path.join(linked, "shared");
      if (links) linkFolder(kept, link);
      pauseRebaseWithAutostash(linked);
      const h = harness(main);
      h.answer("worktree.remove.action", undefined);

      expect(await h.removal.remove(h.request(linked))).toBe("cancelled");

      expect(h.questions().at(-1)).toEqual({
        message: `worktree.remove.autostashPrompt|${linked}`,
        detail: "worktree.remove.autostashDetail",
        actions: ["worktree.remove.forceAction"]
      });
      expect(h.events).toEqual(["release", "reopen"]);
      expect(h.errors()).toEqual([]);
      if (links) expect(fs.realpathSync.native(link)).toBe(fs.realpathSync.native(kept));
      git(["rebase", "--abort"], linked);
      expect(fs.readFileSync(path.join(linked, "f"), "utf8")).toBe("set aside");
    });

    it.each(MERGE_AUTOSTASHES)("asks before losing those of $name", async (merge) => {
      const { main, linked } = mergeAutostash(merge);
      const h = harness(main);
      h.answer("worktree.remove.action", undefined);

      expect(await h.removal.remove(h.request(linked))).toBe("cancelled");

      expect(h.questions().map(({ message }) => message)).toEqual([
        `worktree.remove.confirm|${linked}`,
        `worktree.remove.autostashPrompt|${linked}`
      ]);
      expect(worktreePaths(main)).toEqual([main, linked]);
    });

    it("removes the worktree with them when told to", async () => {
      const { main, linked } = repoWithWorktree();
      pauseRebaseWithAutostash(linked);
      const h = harness(main);
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await h.removal.remove(h.request(linked))).toBe("removed");

      expect(h.questions()).toHaveLength(2);
      expect(worktreePaths(main)).toEqual([main]);
    });

    it("asks of a worktree whose folder is gone too: they are kept outside it", async () => {
      const { main, linked } = repoWithWorktree();
      pauseRebaseWithAutostash(linked);
      rmrf(linked);
      const h = harness(main);
      h.answer("worktree.remove.action", undefined);

      expect(await h.removal.remove(h.request(linked))).toBe("cancelled");

      expect(h.questions()).toHaveLength(2);
      expect(worktreePaths(main)).toEqual([main, linked]);
    });

    it("asks nothing more of a rebase that set nothing aside", async () => {
      const { main, linked } = repoWithWorktree();
      rebaseWithTodo(linked, "break\n", ["--autostash", "main"]);
      const h = harness(main);
      h.answer("worktree.remove.action");

      expect(await h.removal.remove(h.request(linked))).toBe("removed");

      expect(h.questions()).toHaveLength(1);
    });
  });

  describe("submodules it has initialised, which git refuses to remove clean or not (#783)", () => {
    it("asks before deleting them, saying so, and leaves all as it was when dismissed", async () => {
      const { main, linked } = repoWithSubmodule();
      const h = harness(main);
      h.answer("worktree.remove.action", undefined);

      expect(await h.removal.remove(h.request(linked))).toBe("cancelled");

      expect(h.questions().at(-1)).toEqual({
        message: `worktree.remove.submodulesPrompt|${linked}`,
        detail: "worktree.remove.submodulesDetail",
        actions: ["worktree.remove.forceAction"]
      });
      expect(h.events).toEqual(["release", "reopen"]);
      expect(h.errors()).toEqual([]);
      expect(fs.existsSync(path.join(linked, "sub", "f"))).toBe(true);
      expect(worktreePaths(main)).toEqual([main, linked]);
    });

    it("removes a clean worktree with them when told to, asking nothing more", async () => {
      const { main, linked } = repoWithSubmodule();
      const h = harness(main);
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await h.removal.remove(h.request(linked))).toBe("removed");

      expect(h.questions()).toHaveLength(2);
      expect(h.events).toEqual(["release", `git worktree remove --force ${linked}`, "refresh"]);
      expect(worktreePaths(main)).toEqual([main]);
      expect(fs.existsSync(linked)).toBe(false);
    });

    it("asks of changes too: told to delete the submodules is not told to lose those", async () => {
      const { main, linked } = repoWithSubmodule();
      fs.writeFileSync(path.join(linked, "f"), "changed");
      const h = harness(main);
      h.answer("worktree.remove.action", "worktree.remove.forceAction", undefined);

      expect(await h.removal.remove(h.request(linked))).toBe("cancelled");

      expect(h.questions().map(({ message }) => message)).toEqual([
        `worktree.remove.confirm|${linked}`,
        `worktree.remove.submodulesPrompt|${linked}`,
        `worktree.remove.forcePrompt|${linked}`
      ]);
      expect(h.events).toEqual(["release", "reopen"]);
      expect(fs.readFileSync(path.join(linked, "f"), "utf8")).toBe("changed");
    });

    it("asks of one deinitialised, whose commits git still keeps with the worktree", async () => {
      const { main, linked } = repoWithSubmodule();
      git(["submodule", "--quiet", "deinit", "sub"], linked);
      const h = harness(main);
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await h.removal.remove(h.request(linked))).toBe("removed");

      expect(h.questions()).toHaveLength(2);
      expect(worktreePaths(main)).toEqual([main]);
    });

    it("asks of a repository committed as one, with no `.gitmodules`, its git dir in the folder", async () => {
      const { main, linked } = repoWithWorktree();
      git(["init", "-q", "embedded"], linked);
      const embedded = path.join(linked, "embedded");
      git(
        [
          "-c",
          "user.name=T",
          "-c",
          "user.email=t@t.com",
          "commit",
          "-q",
          "--allow-empty",
          "-m",
          "own"
        ],
        embedded
      );
      git(["-c", "advice.addEmbeddedRepo=false", "add", "embedded"], linked);
      git(["commit", "-qm", "embed"], linked);
      const h = harness(main);
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await h.removal.remove(h.request(linked))).toBe("removed");

      expect(h.questions().at(-1)?.message).toBe(`worktree.remove.submodulesPrompt|${linked}`);
      expect(worktreePaths(main)).toEqual([main]);
    });

    it("asks of a worktree whose folder is gone too: their commits are kept outside it", async () => {
      const { main, linked } = repoWithSubmodule();
      rmrf(linked);
      const h = harness(main);
      h.answer("worktree.remove.action", undefined);

      expect(await h.removal.remove(h.request(linked))).toBe("cancelled");

      expect(h.questions()).toHaveLength(2);
      expect(worktreePaths(main)).toEqual([main, linked]);
    });

    // A link git tracks is a symlink git checks out; a junction, on Windows, is not.
    const linksInSubmodule: [string, (kept: string) => { main: string; linked: string }][] = [
      ["not tracked", repoWithLinkInSubmodule]
    ];
    if (process.platform !== "win32") {
      linksInSubmodule.push(["committed", repoWithTrackedLinkInSubmodule]);
    }
    it.each(linksInSubmodule)(
      "removes one holding links, in the worktree and in the submodule, %s there, and leaves what they point to",
      async (_, make) => {
        const kept = sentinel();
        const { main, linked } = make(kept);
        ignore(main, "node_modules");
        linkFolder(kept, path.join(linked, "node_modules"));
        const unlinked: string[] = [];
        const h = harness(main, {
          unlink: async (link) => {
            await nodeWorktreeDisk.unlink(link);
            unlinked.push(toRepoPath(link));
          }
        });
        h.answer("worktree.remove.action", "worktree.remove.forceAction");

        expect(await h.removal.remove(h.request(linked))).toBe("removed");

        expect(unlinked).toEqual([`${linked}/node_modules`, `${linked}/sub/shared`]);
        expect(h.questions()).toHaveLength(2);
        expect(worktreePaths(main)).toEqual([main]);
        expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
      }
    );

    it("removes a clean one whose only link is outside the submodule and ignored", async () => {
      const { main, linked } = repoWithSubmodule();
      const kept = sentinel();
      ignore(main, "node_modules");
      linkFolder(kept, path.join(linked, "node_modules"));
      const h = harness(main);
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await h.removal.remove(h.request(linked))).toBe("removed");

      expect(h.questions()).toHaveLength(2);
      expect(h.events).toEqual(["release", `git worktree remove --force ${linked}`, "refresh"]);
      expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
    });

    it.each([
      ["in the submodule it was taken out of", true],
      ["in a submodule no link was taken out of", false]
    ])("does not force away a change made %s as a link is taken out", async (_, inside) => {
      const kept = sentinel();
      const { main, linked } = inside ? repoWithLinkInSubmodule(kept) : repoWithSubmodule();
      const link = path.join(linked, inside ? "sub/shared" : "node_modules");
      if (!inside) {
        ignore(main, "node_modules");
        linkFolder(kept, link);
      }
      const file = path.join(linked, "sub", "f");
      const h = harness(main, writingMeanwhile(file));
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await h.removal.remove(h.request(linked))).toBe("failed");

      expect(h.errors()).toEqual([
        [expect.stringContaining(`worktree.remove.unlinkNeedsForce|${linked}`)]
      ]);
      expect(h.events).toEqual(["release", `git worktree remove ${linked}`, "refresh", "reopen"]);
      expect(fs.readFileSync(file, "utf8")).toBe("meanwhile");
      expect(fs.realpathSync.native(link)).toBe(fs.realpathSync.native(kept));
    });

    it("asks of content staged in the submodule that a link to a folder stands in for", async () => {
      const kept = sentinel();
      const { main, linked, staged } = repoWithStagedBehindLink(kept);
      const h = harness(main);
      h.answer("worktree.remove.action", "worktree.remove.forceAction", undefined);

      expect(await h.removal.remove(h.request(linked))).toBe("cancelled");

      expect(h.questions().map(({ message }) => message)).toEqual([
        `worktree.remove.confirm|${linked}`,
        `worktree.remove.submodulesPrompt|${linked}`,
        `worktree.remove.forcePrompt|${linked}`
      ]);
      expect(staged()).toBe("staged only");

      h.answer(
        "worktree.remove.action",
        "worktree.remove.forceAction",
        "worktree.remove.forceAction"
      );
      expect(await h.removal.remove(h.request(linked))).toBe("removed");
      expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
    });

    it("asks of a change in a submodule's own submodule, which is set to `ignore = all`", async () => {
      const { main, linked, changed } = repoWithNestedChange();
      const h = harness(main);
      h.answer("worktree.remove.action", "worktree.remove.forceAction", undefined);

      expect(await h.removal.remove(h.request(linked))).toBe("cancelled");

      expect(h.questions().map(({ message }) => message)).toEqual([
        `worktree.remove.confirm|${linked}`,
        `worktree.remove.submodulesPrompt|${linked}`,
        `worktree.remove.forcePrompt|${linked}`
      ]);
      expect(fs.readFileSync(changed, "utf8")).toBe("changed");
    });

    it.each([
      ["holding no link", false],
      ["holding a link to a folder", true]
    ])(
      "removes one whose submodule is on a branch with no commit yet and no file, %s",
      async (_, links) => {
        const { main, linked } = repoWithSubmodule();
        ignore(main, "node_modules");
        if (links) linkFolder(sentinel(), path.join(linked, "node_modules"));
        startUnborn(path.join(linked, "sub"));
        const h = harness(main);
        h.answer("worktree.remove.action", "worktree.remove.forceAction");

        expect(await h.removal.remove(h.request(linked))).toBe("removed");

        expect(h.questions()).toHaveLength(2);
        expect(worktreePaths(main)).toEqual([main]);
      }
    );

    it("does not force one whose changes git cannot say", async () => {
      const { main, linked } = repoWithSubmodule();
      fs.writeFileSync(path.join(linked, "f"), "changed");
      const h = harness(main, {}, undefined, true);
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await h.removal.remove(h.request(linked))).toBe("failed");

      expect(h.events).toEqual(["release", `git worktree remove ${linked}`, "refresh", "reopen"]);
      expect(fs.readFileSync(path.join(linked, "f"), "utf8")).toBe("changed");
    });

    it("asks nothing more of a worktree whose submodule is not initialised, and does not force it", async () => {
      const { main, linked } = repoWithSubmodule(false);
      const h = harness(main);
      h.answer("worktree.remove.action");

      expect(await h.removal.remove(h.request(linked))).toBe("removed");

      expect(h.questions()).toHaveLength(1);
      expect(h.events).toEqual(["release", `git worktree remove ${linked}`, "refresh"]);
    });
  });

  describe("untracked files, where `status.showUntrackedFiles=no` hides them from git (#782)", () => {
    it.each([
      ["holding no link", false],
      ["holding a link to a folder", true]
    ])(
      "asks before losing one in a worktree %s, and leaves it when dismissed",
      async (_, links) => {
        const { main, linked } = repoWithWorktree();
        git(["config", "status.showUntrackedFiles", "no"], main);
        const link = path.join(linked, "shared");
        const kept = sentinel();
        if (links) linkFolder(kept, link);
        fs.writeFileSync(path.join(linked, "untracked.txt"), "work");
        const h = harness(main);
        h.answer("worktree.remove.action", undefined);

        expect(await h.removal.remove(h.request(linked))).toBe("cancelled");

        expect(h.questions().map((q) => q.message)).toEqual([
          `worktree.remove.confirm|${linked}`,
          `worktree.remove.forcePrompt|${linked}`
        ]);
        expect(fs.readFileSync(path.join(linked, "untracked.txt"), "utf8")).toBe("work");
        if (links) expect(fs.realpathSync.native(link)).toBe(fs.realpathSync.native(kept));
        expect(worktreePaths(main)).toEqual([main, linked]);
        expect(h.errors()).toEqual([]);
      }
    );
  });

  it("offers no `--force` when git refused a worktree with nothing to lose, and says why it stayed", async () => {
    const { main, linked } = repoWithWorktree();
    const h = harness(main, {}, () => git(["worktree", "lock", linked], main));
    h.answer("worktree.remove.action");

    expect(await h.removal.remove(h.request(linked))).toBe("failed");

    expect(h.questions()).toHaveLength(1);
    expect(h.errors()).toEqual([
      [expect.stringMatching(`^worktree.remove.failed\\|${linked}: .+`)]
    ]);
    expect(h.events).toEqual(["release", `git worktree remove ${linked}`, "refresh", "reopen"]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  describe("a folder git let go of but could not delete", () => {
    /** Run with something in `linked` git cannot delete; settles once it
     *  can be again. On Windows, a child process whose working directory
     *  is in it, as a terminal's would be; elsewhere — where a working
     *  directory holds nothing — a read-only folder git ignores. */
    const holdOpen = (main: string, linked: string) => {
      const held = path.join(linked, "held");
      fs.mkdirSync(held);
      fs.writeFileSync(path.join(held, "file"), "x");
      ignore(main, "held/");
      if (process.platform === "win32") {
        const child = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
          cwd: held,
          stdio: "ignore"
        });
        return () =>
          new Promise<void>((resolve) => {
            child.once("exit", () => resolve());
            child.kill();
          });
      }
      fs.chmodSync(held, 0o555);
      return async () => fs.chmodSync(held, 0o755);
    };

    it("says the folder could not be deleted and something may hold it, offering to show it", async () => {
      const { main, linked } = repoWithWorktree();
      const let_go = holdOpen(main, linked);
      const h = harness(main);
      h.answer("worktree.remove.action");
      h.answers.showError = "worktree.remove.reveal";

      try {
        expect(await h.removal.remove(h.request(linked))).toBe("folderLeft");
      } finally {
        await let_go();
      }

      expect(worktreePaths(main)).toEqual([main]);
      expect(fs.existsSync(linked)).toBe(true);
      expect(h.errors()).toEqual([
        [`worktree.remove.folderLeft|${linked}`, "worktree.remove.reveal"]
      ]);
      expect(h.events).toEqual([
        "release",
        `git worktree remove ${linked}`,
        "refresh",
        `reveal ${linked}`
      ]);
    });

    it("puts no link back in it", async () => {
      const { main, linked } = repoWithWorktree();
      const kept = sentinel();
      linkFolder(kept, path.join(linked, "node_modules"));
      ignore(main, "node_modules");
      const let_go = holdOpen(main, linked);
      const h = harness(main);
      h.answer("worktree.remove.action");

      try {
        expect(await h.removal.remove(h.request(linked))).toBe("folderLeft");
      } finally {
        await let_go();
      }

      expect(fs.existsSync(path.join(linked, "node_modules"))).toBe(false);
      expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
      expect(h.events).not.toContain("reopen");
    });
  });

  it("removes nothing when the user dismisses the first question, nor lets go of the worktree", async () => {
    const { main, linked } = repoWithWorktree();
    const h = harness(main);
    h.answer(undefined);

    expect(await h.removal.remove(h.request(linked))).toBe("cancelled");

    expect(h.events).toEqual([]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("removes nothing when the worktree could not be let go of", async () => {
    const { main, linked } = repoWithWorktree();
    const h = harness(main);
    h.answer("worktree.remove.action");

    const outcome = await h.removal.remove(h.request(linked, { release: async () => false }));

    expect(outcome).toBe("cancelled");
    expect(h.events).toEqual([]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("asks nothing once the page that asked is gone", async () => {
    const { main, linked } = repoWithWorktree();
    const gone = new AbortController();
    gone.abort(new Error("page closed"));
    const h = harness(main);

    expect(await h.removal.remove(h.request(linked, { signal: gone.signal }))).toBe("cancelled");

    expect(h.questions()).toEqual([]);
    expect(h.errors()).toEqual([]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("says another removal is under way where the second was asked, starting nothing (#618)", async () => {
    const { main, linked } = repoWithWorktree();
    const scan: { resolve: (found: WorktreeScan) => void } = { resolve: () => {} };
    const scanning = new Promise<WorktreeScan>((resolve) => {
      scan.resolve = resolve;
    });
    const h = harness(main, { scan: () => scanning });
    h.answer(undefined);

    const first = h.removal.remove(h.request(linked));
    const second = await h.removal.remove(h.request(linked));
    scan.resolve({ links: [], repos: [] });
    await first;

    expect(second).toBe("busy");
    expect(h.errors()).toEqual([["worktree.remove.busy"]]);
    expect(h.questions()).toHaveLength(1);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  it("says it could not remove a worktree whose folder was deleted while the user was asked, git unable to look in it (#618)", async () => {
    const { main, linked } = repoWithWorktree();
    const kept = sentinel();
    linkFolder(kept, path.join(linked, "node_modules"));
    ignore(main, "node_modules");
    // Deleted from outside once asked: no git client is made for it.
    const h = harness(main, {}, () => fs.rmSync(linked, { recursive: true, force: true }));
    h.answer("worktree.remove.action");

    const outcome = await h.removal.remove(h.request(linked));

    expect(outcome).toBe("failed");
    expect(h.errors()).toEqual([[expect.stringMatching(`^worktree.remove.failed\\|${linked}`)]]);
    expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
    expect(h.removal.busy()).toBe(false);
  });

  it("starts no second removal while one scans", async () => {
    const { main, linked } = repoWithWorktree();
    const scan: { resolve: (found: WorktreeScan) => void } = { resolve: () => {} };
    const scanning = new Promise<WorktreeScan>((resolve) => {
      scan.resolve = resolve;
    });
    const h = harness(main, { scan: () => scanning });
    h.answer(undefined);

    const first = h.removal.remove(h.request(linked));
    expect(h.removal.busy()).toBe(true);
    expect(await h.removal.remove(h.request(linked))).toBe("busy");
    scan.resolve({ links: [], repos: [] });
    expect(await first).toBe("cancelled");
    expect(h.removal.busy()).toBe(false);
    expect(h.questions()).toHaveLength(1);
  });
});

/** Run `items` as one batch in `h`. */
const run = (
  h: ReturnType<typeof harness>,
  items: WorktreeBatchItem[],
  signal = new AbortController().signal,
  onProgress?: (index: number, state: WorktreeBatchOutcome | { kind: "running" }) => void
) => h.removal.removeMany(items, { signal, onProgress });

describe("removeMany", () => {
  // A batch (#758): the rows the user ticked and confirmed at once, each with
  // whether what it would lose goes too; nothing asked, nothing said.

  /** `main`'s linked worktree `name`, beside it, on a new branch. */
  function addWorktree(main: string, name: string): string {
    const linked = toRepoPath(path.join(place(), name));
    git(["worktree", "add", linked, "-b", name], main);
    return linked;
  }

  /** A batch row for `worktree`: let go of at once, each hook recorded in
   *  `events` with the worktree's folder name. */
  function item(
    h: ReturnType<typeof harness>,
    main: string,
    worktree: string,
    overrides: Partial<WorktreeBatchItem> = {}
  ): WorktreeBatchItem {
    const name = path.basename(worktree);
    return {
      repo: main,
      worktree,
      force: false,
      loseAutostash: false,
      loseSubmodules: false,
      prunable: false,
      release: async () => {
        h.events.push(`release ${name}`);
        return null;
      },
      reopen: () => h.events.push(`reopen ${name}`),
      refresh: () => h.events.push(`refresh ${name}`),
      ...overrides
    };
  }

  it("removes three worktrees in turn, one at a time, each gone from git's list and the disk", async () => {
    const { main, linked: a } = repoWithWorktree();
    const b = addWorktree(main, "b");
    const c = addWorktree(main, "c");
    const h = harness(main);
    const progress: string[] = [];

    const outcomes = await run(
      h,
      [item(h, main, a), item(h, main, b), item(h, main, c)],
      undefined,
      (i, state) => progress.push(`${i} ${state.kind}`)
    );

    expect(outcomes).toEqual([{ kind: "removed" }, { kind: "removed" }, { kind: "removed" }]);
    expect(worktreePaths(main)).toEqual([main]);
    expect([a, b, c].map((dir) => fs.existsSync(dir))).toEqual([false, false, false]);
    expect(h.events).toEqual([
      "release linked",
      `git worktree remove ${a}`,
      "refresh linked",
      "release b",
      `git worktree remove ${b}`,
      "refresh b",
      "release c",
      `git worktree remove ${c}`,
      "refresh c"
    ]);
    expect(progress).toEqual([
      "0 running",
      "0 removed",
      "1 running",
      "1 removed",
      "2 running",
      "2 removed"
    ]);
    expect(h.questions()).toEqual([]);
    expect(h.errors()).toEqual([]);
  });

  it("goes on past one git refuses: its links put back and its Tabs opened again, the rows around it removed", async () => {
    const { main, linked: a } = repoWithWorktree();
    const b = addWorktree(main, "b");
    const c = addWorktree(main, "c");
    const kept = sentinel();
    const link = path.join(b, "node_modules");
    linkFolder(kept, link);
    ignore(main, "node_modules");
    const before = fs.readlinkSync(link);
    // Git refuses a locked worktree, `--force` or not.
    git(["worktree", "lock", b], main);
    const h = harness(main);

    const outcomes = await run(h, [item(h, main, a), item(h, main, b), item(h, main, c)]);

    expect(outcomes).toEqual([
      { kind: "removed" },
      { kind: "failed", reason: expect.stringMatching(`^worktree.remove.failed\\|${b}: .+`) },
      { kind: "removed" }
    ]);
    expect(worktreePaths(main)).toEqual([main, b]);
    expect(fs.existsSync(a)).toBe(false);
    expect(fs.existsSync(c)).toBe(false);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(link)).toBe(before);
    expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
    expect(h.events).toEqual([
      "release linked",
      `git worktree remove ${a}`,
      "refresh linked",
      "release b",
      `git worktree remove ${b}`,
      "refresh b",
      "reopen b",
      "release c",
      `git worktree remove ${c}`,
      "refresh c"
    ]);
    expect(h.errors()).toEqual([]);
  });

  it("runs none of the rows left once stopped, the ones done staying done", async () => {
    const { main, linked: a } = repoWithWorktree();
    const b = addWorktree(main, "b");
    const c = addWorktree(main, "c");
    const h = harness(main);
    const stop = new AbortController();

    const outcomes = await run(
      h,
      [item(h, main, a), item(h, main, b), item(h, main, c)],
      stop.signal,
      (index, state) => {
        if (index === 0 && state.kind !== "running") stop.abort(new Error("cancelled"));
      }
    );

    expect(outcomes).toEqual([{ kind: "removed" }, { kind: "notRun" }, { kind: "notRun" }]);
    expect(worktreePaths(main).toSorted()).toEqual([main, b, c].toSorted());
    expect(fs.existsSync(a)).toBe(false);
    expect(h.events).toEqual(["release linked", `git worktree remove ${a}`, "refresh linked"]);
    expect(h.removal.busy()).toBe(false);
  });

  it("tells of the rows left once stopped as not run only, never as running", async () => {
    const { main, linked: a } = repoWithWorktree();
    const b = addWorktree(main, "b");
    const c = addWorktree(main, "c");
    const h = harness(main);
    const stop = new AbortController();
    const progress: string[] = [];

    await run(
      h,
      [item(h, main, a), item(h, main, b), item(h, main, c)],
      stop.signal,
      (index, state) => {
        progress.push(`${index} ${state.kind}`);
        if (index === 0 && state.kind !== "running") stop.abort(new Error("cancelled"));
      }
    );

    expect(progress).toEqual(["0 running", "0 removed", "1 notRun", "2 notRun"]);
  });

  it("does not run a row stopped while its links are scanned, letting go of nothing", async () => {
    const { main, linked } = repoWithWorktree();
    const stop = new AbortController();
    const h = harness(main, {
      scan: async (root, signal) => {
        stop.abort(new Error("cancelled"));
        return nodeWorktreeDisk.scan(root, signal);
      }
    });

    expect(await run(h, [item(h, main, linked)], stop.signal)).toEqual([{ kind: "notRun" }]);

    expect(h.events).toEqual([]);
    expect(worktreePaths(main)).toEqual([main, linked]);
  });

  describe("a worktree whose folder is not there, shown as prunable", () => {
    const gone = { prunable: true };

    it("clears the records of all of them by one prune, leaving what stands in a folder's place", async () => {
      const { main, linked: a } = repoWithWorktree();
      const b = addWorktree(main, "b");
      const c = addWorktree(main, "c");
      rmrf(a);
      // Something wrote there again: git refuses to remove it, but prunes it.
      fs.rmSync(path.join(b, ".git"));
      const left = path.join(b, "left");
      fs.writeFileSync(left, "kept");
      const h = harness(main);

      const outcomes = await run(h, [item(h, main, a, gone), item(h, main, b, gone)]);

      expect(outcomes).toEqual([
        { kind: "removed" },
        { kind: "folderLeft", reason: `worktree.remove.recordCleared|${b}` }
      ]);
      expect(worktreePaths(main).toSorted()).toEqual([main, c].toSorted());
      expect(fs.readFileSync(left, "utf8")).toBe("kept");
      expect(h.events.filter((e) => e.startsWith("git"))).toEqual(["git worktree prune"]);
      expect(h.events).toContain("release linked");
    });

    it("says one is removed that an earlier row's prune cleared, though the batch was stopped since", async () => {
      const { main, linked: a } = repoWithWorktree();
      const b = addWorktree(main, "b");
      const c = addWorktree(main, "c");
      rmrf(a);
      rmrf(b);
      const h = harness(main);
      const stop = new AbortController();

      const outcomes = await run(
        h,
        [item(h, main, a, gone), item(h, main, c), item(h, main, b, gone)],
        stop.signal,
        (index, state) => {
          if (index === 0 && state.kind === "removed") stop.abort();
        }
      );

      expect(outcomes).toEqual([{ kind: "removed" }, { kind: "notRun" }, { kind: "removed" }]);
      expect(worktreePaths(main).toSorted()).toEqual([main, c].toSorted());
    });

    it("clears only the one asked for while another is prunable", async () => {
      const { main, linked: a } = repoWithWorktree();
      const b = addWorktree(main, "b");
      rmrf(a);
      rmrf(b);
      const h = harness(main);

      expect(await run(h, [item(h, main, a, gone)])).toEqual([{ kind: "removed" }]);

      expect(worktreePaths(main).toSorted()).toEqual([main, b].toSorted());
      expect(h.events).toContain(`git worktree remove ${a}`);
    });

    it("skips one whose folder is there again, deleting nothing", async () => {
      const { main, linked } = repoWithWorktree();
      const h = harness(main);

      expect(await run(h, [item(h, main, linked, gone)])).toEqual([
        { kind: "skipped", reason: `worktree.remove.folderBack|${linked}` }
      ]);

      expect(fs.existsSync(linked)).toBe(true);
      expect(worktreePaths(main)).toContain(linked);
      expect(h.events).toEqual(["release linked", "reopen linked"]);
    });

    it("skips one that is not let go of", async () => {
      const { main, linked } = repoWithWorktree();
      rmrf(linked);
      const h = harness(main);
      const kept = item(h, main, linked, { ...gone, release: async () => "locked" });

      expect(await run(h, [kept])).toEqual([{ kind: "skipped", reason: "locked" }]);
      expect(worktreePaths(main)).toContain(linked);
    });
  });

  describe("a worktree with something to lose", () => {
    it("fails, asking nothing, when not told to lose it", async () => {
      const { main, linked } = repoWithWorktree();
      fs.writeFileSync(path.join(linked, "f"), "changed");
      const h = harness(main);

      const outcomes = await run(h, [item(h, main, linked)]);

      expect(outcomes).toEqual([
        {
          kind: "failed",
          reason: `worktree.remove.failed|${linked}: worktree.remove.forcePrompt|${linked}`
        }
      ]);
      expect(h.questions()).toEqual([]);
      expect(h.errors()).toEqual([]);
      expect(fs.readFileSync(path.join(linked, "f"), "utf8")).toBe("changed");
      expect(worktreePaths(main)).toEqual([main, linked]);
      expect(h.events).toEqual([
        "release linked",
        `git worktree remove ${linked}`,
        "reopen linked"
      ]);
    });

    it("fails, asking nothing and leaving its links in, when it holds links and is not told to lose it", async () => {
      const { main, linked } = repoWithWorktree();
      const kept = sentinel();
      const link = path.join(linked, "node_modules");
      linkFolder(kept, link);
      ignore(main, "node_modules");
      fs.writeFileSync(path.join(linked, "untracked.txt"), "work");
      const h = harness(main, {
        unlink: async () => {
          throw new Error("no link is taken out");
        }
      });

      const outcomes = await run(h, [item(h, main, linked)]);

      expect(outcomes).toEqual([
        {
          kind: "failed",
          reason: `worktree.remove.failed|${linked}: worktree.remove.forcePrompt|${linked}`
        }
      ]);
      expect(h.questions()).toEqual([]);
      expect(fs.realpathSync.native(link)).toBe(fs.realpathSync.native(kept));
      expect(fs.existsSync(path.join(linked, "untracked.txt"))).toBe(true);
      expect(worktreePaths(main)).toEqual([main, linked]);
      expect(h.events).toEqual(["release linked", "reopen linked"]);
    });

    it.each([
      ["holding no link", false],
      ["holding a link to a folder", true]
    ])(
      "fails, asking nothing, over an untracked file `status.showUntrackedFiles=no` hides, %s (#782)",
      async (_, links) => {
        const { main, linked } = repoWithWorktree();
        git(["config", "status.showUntrackedFiles", "no"], main);
        const link = path.join(linked, "shared");
        const kept = sentinel();
        if (links) linkFolder(kept, link);
        fs.writeFileSync(path.join(linked, "untracked.txt"), "work");
        const h = harness(main);

        const outcomes = await run(h, [item(h, main, linked)]);

        expect(outcomes).toEqual([
          {
            kind: "failed",
            reason: `worktree.remove.failed|${linked}: worktree.remove.forcePrompt|${linked}`
          }
        ]);
        expect(h.questions()).toEqual([]);
        expect(fs.readFileSync(path.join(linked, "untracked.txt"), "utf8")).toBe("work");
        if (links) expect(fs.realpathSync.native(link)).toBe(fs.realpathSync.native(kept));
        expect(worktreePaths(main)).toEqual([main, linked]);
      }
    );

    it("removes it, asking nothing, when told to lose it", async () => {
      const { main, linked } = repoWithWorktree();
      fs.writeFileSync(path.join(linked, "f"), "changed");
      const b = addWorktree(main, "b");
      const kept = sentinel();
      linkFolder(kept, path.join(b, "node_modules"));
      ignore(main, "node_modules");
      fs.writeFileSync(path.join(b, "untracked.txt"), "work");
      const h = harness(main);

      const outcomes = await run(h, [
        item(h, main, linked, { force: true }),
        item(h, main, b, { force: true })
      ]);

      expect(outcomes).toEqual([{ kind: "removed" }, { kind: "removed" }]);
      expect(h.questions()).toEqual([]);
      expect(h.events).toContain(`git worktree remove --force ${linked}`);
      expect(h.events).toContain(`git worktree remove --force ${b}`);
      expect(worktreePaths(main)).toEqual([main]);
      expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
    });
  });

  describe("a worktree whose rebase set changes aside (#779)", () => {
    it("fails, asking nothing, when not told to lose them, though told to force", async () => {
      const { main, linked } = repoWithWorktree();
      pauseRebaseWithAutostash(linked);
      const h = harness(main);

      const outcomes = await run(h, [item(h, main, linked, { force: true })]);

      expect(outcomes).toEqual([
        {
          kind: "failed",
          reason: `worktree.remove.failed|${linked}: worktree.remove.autostashPrompt|${linked}`
        }
      ]);
      expect(h.questions()).toEqual([]);
      expect(h.events).toEqual(["release linked", "reopen linked"]);
      git(["rebase", "--abort"], linked);
      expect(fs.readFileSync(path.join(linked, "f"), "utf8")).toBe("set aside");
    });

    it.each(MERGE_AUTOSTASHES)("fails for those of $name too", async (merge) => {
      const { main, linked } = mergeAutostash(merge);
      const h = harness(main);

      expect(await run(h, [item(h, main, linked)])).toEqual([
        {
          kind: "failed",
          reason: `worktree.remove.failed|${linked}: worktree.remove.autostashPrompt|${linked}`
        }
      ]);
      expect(fs.existsSync(linked)).toBe(true);
    });

    it("removes it when told to lose them, but not changes it was not told of", async () => {
      const { main, linked: a } = repoWithWorktree();
      pauseRebaseWithAutostash(a);
      const b = addWorktree(main, "b");
      pauseRebaseWithAutostash(b);
      fs.writeFileSync(path.join(b, "untracked.txt"), "work");
      const h = harness(main);

      const outcomes = await run(h, [
        item(h, main, a, { loseAutostash: true }),
        item(h, main, b, { loseAutostash: true })
      ]);

      expect(outcomes).toEqual([
        { kind: "removed" },
        {
          kind: "failed",
          reason: `worktree.remove.failed|${b}: worktree.remove.forcePrompt|${b}`
        }
      ]);
      expect(worktreePaths(main)).toEqual([main, b]);
    });
  });

  describe("a worktree with submodules initialised (#783)", () => {
    it("fails, asking nothing, when not told to delete them, though told to force", async () => {
      const { main, linked } = repoWithSubmodule();
      const h = harness(main);

      expect(await run(h, [item(h, main, linked, { force: true })])).toEqual([
        {
          kind: "failed",
          reason: `worktree.remove.failed|${linked}: worktree.remove.submodulesPrompt|${linked}`
        }
      ]);
      expect(h.questions()).toEqual([]);
      expect(h.events).toEqual(["release linked", "reopen linked"]);
      expect(fs.existsSync(path.join(linked, "sub", "f"))).toBe(true);
    });

    it("removes it when told to delete them, but not changes it was not told of, in them or not", async () => {
      const { main, linked: a } = repoWithSubmodule();
      git(["config", "submodule.sub.ignore", "all"], main);
      const b = addWorktree(main, "b");
      initSubmodules(b);
      fs.writeFileSync(path.join(b, "sub", "untracked.txt"), "work");
      const c = addWorktree(main, "c");
      initSubmodules(c);
      fs.writeFileSync(path.join(c, "sub", "untracked.txt"), "work");
      const h = harness(main);

      const outcomes = await run(h, [
        item(h, main, a, { loseSubmodules: true }),
        item(h, main, b, { loseSubmodules: true }),
        item(h, main, c, { loseSubmodules: true, force: true })
      ]);

      expect(outcomes).toEqual([
        { kind: "removed" },
        { kind: "failed", reason: `worktree.remove.failed|${b}: worktree.remove.forcePrompt|${b}` },
        { kind: "removed" }
      ]);
      expect(worktreePaths(main)).toEqual([main, b]);
      expect(fs.existsSync(path.join(b, "sub", "untracked.txt"))).toBe(true);
    });

    it("removes one whose submodule is on a branch with no commit yet and no file", async () => {
      const { main, linked } = repoWithSubmodule();
      startUnborn(path.join(linked, "sub"));
      const h = harness(main);

      expect(await run(h, [item(h, main, linked, { loseSubmodules: true })])).toEqual([
        { kind: "removed" }
      ]);
    });

    it("removes one whose submodule's folder is another user's, `safe.directory` naming the worktree only", async () => {
      const { main, linked } = repoWithSubmodule();
      const h = harness(main);

      const outcomes = await withOthersFolders([main, linked], () =>
        run(h, [item(h, main, linked, { loseSubmodules: true })])
      );

      expect(outcomes).toEqual([{ kind: "removed" }]);
    });

    it("fails for a change in a submodule's own submodule it was not told of", async () => {
      const { main, linked, changed } = repoWithNestedChange();
      const h = harness(main);

      expect(await run(h, [item(h, main, linked, { loseSubmodules: true })])).toEqual([
        {
          kind: "failed",
          reason: `worktree.remove.failed|${linked}: worktree.remove.forcePrompt|${linked}`
        }
      ]);
      expect(fs.readFileSync(changed, "utf8")).toBe("changed");
    });

    it("fails for content staged in the submodule that a link to a folder stands in for, not told of it", async () => {
      const { main, linked, staged } = repoWithStagedBehindLink(sentinel());
      const h = harness(main);

      expect(await run(h, [item(h, main, linked, { loseSubmodules: true })])).toEqual([
        {
          kind: "failed",
          reason: `worktree.remove.failed|${linked}: worktree.remove.forcePrompt|${linked}`
        }
      ]);
      expect(staged()).toBe("staged only");
    });

    it("removes one whose submodule holds a link to a folder, told of nothing else, and leaves what it points to", async () => {
      const kept = sentinel();
      const { main, linked } = repoWithLinkInSubmodule(kept);
      const h = harness(main);

      expect(await run(h, [item(h, main, linked, { loseSubmodules: true })])).toEqual([
        { kind: "removed" }
      ]);
      expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
    });

    it("does not force away a change made in the submodule as its link is taken out", async () => {
      const { main, linked } = repoWithLinkInSubmodule(sentinel());
      const file = path.join(linked, "sub", "f");
      const h = harness(main, writingMeanwhile(file));

      expect(await run(h, [item(h, main, linked, { loseSubmodules: true })])).toEqual([
        {
          kind: "failed",
          reason: expect.stringContaining(`worktree.remove.unlinkNeedsForce|${linked}`)
        }
      ]);
      expect(fs.readFileSync(file, "utf8")).toBe("meanwhile");
    });

    it("removes one whose submodule is not initialised unforced, told nothing", async () => {
      const { main, linked } = repoWithSubmodule(false);
      const h = harness(main);

      expect(await run(h, [item(h, main, linked)])).toEqual([{ kind: "removed" }]);

      expect(h.events).toContain(`git worktree remove ${linked}`);
    });
  });

  it("skips a row that cannot be let go of by then, with why, removing nothing of it", async () => {
    const { main, linked: a } = repoWithWorktree();
    const b = addWorktree(main, "b");
    const h = harness(main);

    const outcomes = await run(h, [
      item(h, main, a, { release: async () => "desktop.worktree.cannotRemove.locked" }),
      item(h, main, b)
    ]);

    expect(outcomes).toEqual([
      { kind: "skipped", reason: "desktop.worktree.cannotRemove.locked" },
      { kind: "removed" }
    ]);
    expect(worktreePaths(main)).toEqual([main, a]);
    expect(h.events).toEqual(["release b", `git worktree remove ${b}`, "refresh b"]);
  });

  it("says a folder git let go of but could not delete in what it returns, asking nothing", async () => {
    const { main, linked } = repoWithWorktree();
    const h = harness(main, { exists: async () => true });

    const outcomes = await run(h, [item(h, main, linked)]);

    expect(outcomes).toEqual([
      { kind: "folderLeft", reason: `worktree.remove.folderLeft|${linked}` }
    ]);
    expect(h.errors()).toEqual([]);
    expect(worktreePaths(main)).toEqual([main]);
  });

  it("refuses a single removal while a batch runs, and a batch while a single one does (#618)", async () => {
    const { main, linked } = repoWithWorktree();
    const scan: { resolve: (found: WorktreeScan) => void } = { resolve: () => {} };
    const scanning = new Promise<WorktreeScan>((resolve) => {
      scan.resolve = resolve;
    });
    const h = harness(main, { scan: () => scanning });

    const batch = run(h, [item(h, main, linked)]);
    expect(h.removal.busy()).toBe(true);
    expect(await h.removal.remove(h.request(linked))).toBe("busy");
    expect(await run(h, [item(h, main, linked)])).toBe("busy");
    scan.resolve({ links: [], repos: [] });
    expect(await batch).toEqual([{ kind: "removed" }]);
    expect(h.errors()).toEqual([["worktree.remove.busy"]]);
    expect(h.removal.busy()).toBe(false);

    const { main: other, linked: otherLinked } = repoWithWorktree();
    const single = harness(other, { scan: () => scanning.then(() => new Promise(() => {})) });
    void single.removal.remove(single.request(otherLinked));
    expect(
      await single.removal.removeMany([item(single, other, otherLinked)], {
        signal: new AbortController().signal
      })
    ).toBe("busy");
  });

  it("leaves what each worktree's link to a folder outside points at whole", async () => {
    // A junction on Windows, a symlink elsewhere; ignored, and not.
    const { main, linked: a } = repoWithWorktree();
    const b = addWorktree(main, "b");
    const kept = sentinel();
    linkFolder(kept, path.join(a, "node_modules"));
    ignore(main, "node_modules");
    linkFolder(kept, path.join(b, "shared"));
    const h = harness(main);

    const outcomes = await run(h, [item(h, main, a), item(h, main, b)]);

    expect(outcomes).toEqual([{ kind: "removed" }, { kind: "removed" }]);
    expect(worktreePaths(main)).toEqual([main]);
    expect(fs.existsSync(a)).toBe(false);
    expect(fs.existsSync(b)).toBe(false);
    expect(fs.readdirSync(kept)).toEqual(["keep.txt"]);
    expect(fs.readFileSync(path.join(kept, "keep.txt"), "utf8")).toBe("still here");
  });
});

/** `main`'s linked worktree in `outer`'s ignored folder `ign`, holding a
 *  file that is not committed. */
function addInside(main: string, outer: string, name = "inner"): string {
  ignore(main, "ign/");
  const inner = `${outer}/ign/${name}`;
  git(["worktree", "add", inner, "-b", name], main);
  fs.writeFileSync(path.join(inner, "work.txt"), "work");
  return inner;
}

const kept = (outer: string, ...inside: string[]) =>
  `worktree.remove.holdsWorktree|${outer}|${inside.join(", ")}`;

/** Whether the file not committed in `inner` is there. */
const workIn = (inner: string) => fs.existsSync(path.join(inner, "work.txt"));

/** A batch row for `worktree`, let go of at once. */
const row = (
  main: string,
  worktree: string,
  overrides: Partial<WorktreeBatchItem> = {}
): WorktreeBatchItem => ({
  repo: main,
  worktree,
  force: false,
  loseAutostash: false,
  loseSubmodules: false,
  prunable: false,
  release: async () => null,
  reopen: () => {},
  refresh: () => {},
  ...overrides
});

/** A repository with a worktree to remove and one inside it that git lists by
 *  a path outside it — moved into it since, a link left where it was — and
 *  the file not committed in that one, by its place on the disk. */
function insideByLink() {
  const { main, linked } = repoWithWorktree();
  ignore(main, "ign/");
  const shelf = toRepoPath(path.join(place(), "shelf"));
  const inner = `${shelf}/inner`;
  git(["worktree", "add", inner, "-b", "inner"], main);
  fs.writeFileSync(path.join(inner, "work.txt"), "work");
  fs.mkdirSync(path.join(linked, "ign"));
  fs.renameSync(shelf, path.join(linked, "ign", "shelf"));
  linkFolder(path.join(linked, "ign", "shelf"), shelf);
  return { main, linked, inner, work: path.join(linked, "ign", "shelf", "inner", "work.txt") };
}

const unplaced = (outer: string, ...late: string[]) =>
  `worktree.remove.placeUnknown|${outer}|${late.join(", ")}`;

/** A disk that answers with the real path of `folder` only after the wait
 *  `waits` gives for that ask, the last one for every ask after; null for
 *  never. */
function slowFor(folder: string, ...waits: (number | null)[]): Partial<WorktreeRemovalDisk> {
  let asks = 0;
  return {
    realpath: async (asked) => {
      if (asked === folder) {
        const wait = waits[Math.min(asks++, waits.length - 1)];
        await new Promise<void>((resolve) => {
          if (wait !== null) setTimeout(resolve, wait);
        });
      }
      return nodeWorktreeDisk.realpath(asked);
    }
  };
}

/** A repository with a worktree to remove and an unrelated, locked one
 *  whose real path never comes. */
function besideSilent() {
  const { main, linked } = repoWithWorktree();
  const far = toRepoPath(path.join(place(), "far"));
  git(["worktree", "add", far, "-b", "far"], main);
  git(["worktree", "lock", far], main);
  const asked = { far: () => {} };
  /** Settles once the locked one's real path is asked for next. */
  const farAsked = () =>
    new Promise<void>((resolve) => {
      asked.far = resolve;
    });
  const h = harness(main, {
    realpath: (folder) => {
      if (folder !== far) return nodeWorktreeDisk.realpath(folder);
      asked.far();
      return new Promise(() => {});
    }
  });
  return { main, linked, far, farAsked, h };
}

/** What `removal` came to, or "pending" past any wait it may do. */
const settled = <T>(removal: Promise<T>) =>
  Promise.race([
    removal,
    new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 10_000))
  ]);

describe("a worktree inside the one to remove (#778)", () => {
  // `git worktree remove` deletes the whole folder: a worktree in a folder
  // git ignores does not make the outer one dirty, and would go with it.

  describe("removed alone", () => {
    it("removes nothing, asking nothing and letting go of nothing, and says which worktree is in it", async () => {
      const { main, linked } = repoWithWorktree();
      const inner = addInside(main, linked);
      const h = harness(main);
      h.answer("worktree.remove.action");

      expect(await h.removal.remove(h.request(linked))).toBe("failed");

      expect(workIn(inner)).toBe(true);
      expect(worktreePaths(main)).toEqual([main, linked, inner]);
      expect(h.errors()).toEqual([[kept(linked, inner)]]);
      expect(h.questions()).toEqual([]);
      expect(h.events).toEqual([]);
    });

    it("removes nothing when the one inside is locked, its folder not there included", async () => {
      const { main, linked } = repoWithWorktree();
      const inner = addInside(main, linked);
      git(["worktree", "lock", inner], main);
      const h = harness(main);
      h.answer("worktree.remove.action", "worktree.remove.action");

      expect(await h.removal.remove(h.request(linked))).toBe("failed");
      expect(workIn(inner)).toBe(true);

      // As on a disk that is not mounted: what a lock is for.
      rmrf(inner);
      expect(await h.removal.remove(h.request(linked))).toBe("failed");
      expect(worktreePaths(main)).toEqual([main, linked, inner]);
      expect(h.errors()).toEqual([[kept(linked, inner)], [kept(linked, inner)]]);
    });

    it("removes nothing when one is added inside while the user is asked", async () => {
      const { main, linked } = repoWithWorktree();
      let inner = "";
      const h = harness(main, {}, () => {
        inner = addInside(main, linked);
      });
      h.answer("worktree.remove.action");

      expect(await h.removal.remove(h.request(linked))).toBe("failed");

      expect(workIn(inner)).toBe(true);
      expect(h.errors()).toEqual([[kept(linked, inner)]]);
      expect(h.events).toEqual(["release", "reopen"]);
    });

    it.each(["with a link to a folder", "with none"])(
      "removes nothing when one is added inside while asked about what is not committed, %s",
      async (links) => {
        const { main, linked } = repoWithWorktree();
        fs.writeFileSync(path.join(linked, "untracked.txt"), "work");
        const link = path.join(linked, "node_modules");
        const linking = links === "with a link to a folder";
        if (linking) linkFolder(sentinel(), link);
        let inner = "";
        const h = harness(main, {}, (message) => {
          if (message.startsWith("worktree.remove.forcePrompt")) inner = addInside(main, linked);
        });
        h.answer("worktree.remove.action", "worktree.remove.forceAction");

        expect(await h.removal.remove(h.request(linked))).toBe("failed");

        expect(workIn(inner)).toBe(true);
        expect(fs.existsSync(path.join(linked, "untracked.txt"))).toBe(true);
        expect(fs.existsSync(link)).toBe(linking);
        expect(h.errors()).toEqual([[kept(linked, inner)]]);
        expect(h.events.at(-1)).toBe("reopen");
      }
    );

    it("removes nothing when one is added inside while asked about the changes a rebase set aside (#779)", async () => {
      const { main, linked } = repoWithWorktree();
      pauseRebaseWithAutostash(linked);
      let inner = "";
      const h = harness(main, {}, (message) => {
        if (message.startsWith("worktree.remove.autostashPrompt")) inner = addInside(main, linked);
      });
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await h.removal.remove(h.request(linked))).toBe("failed");

      expect(workIn(inner)).toBe(true);
      expect(h.questions()).toHaveLength(2);
      expect(h.errors()).toEqual([[kept(linked, inner)]]);
      expect(h.events).toEqual(["release", "reopen"]);
    });

    it.each([
      ["its submodules", "worktree.remove.submodulesPrompt", false],
      ["its submodules, with a link to a folder", "worktree.remove.submodulesPrompt", true],
      ["what is not committed in them", "worktree.remove.forcePrompt", false],
      [
        "what is not committed in them, with a link to a folder",
        "worktree.remove.forcePrompt",
        true
      ]
    ])(
      "removes nothing when one is added inside while asked about %s (#783)",
      async (_, asking, linking) => {
        const { main, linked } = repoWithSubmodule();
        const file = path.join(linked, "sub", "untracked.txt");
        if (asking === "worktree.remove.forcePrompt") fs.writeFileSync(file, "work");
        if (linking) linkFolder(sentinel(), path.join(linked, "node_modules"));
        ignore(main, "node_modules");
        let inner = "";
        const h = harness(main, {}, (message) => {
          if (message.startsWith(asking)) inner = addInside(main, linked);
        });
        h.answer(
          "worktree.remove.action",
          "worktree.remove.forceAction",
          "worktree.remove.forceAction"
        );

        expect(await h.removal.remove(h.request(linked))).toBe("failed");

        expect(workIn(inner)).toBe(true);
        expect(fs.existsSync(path.join(linked, "sub", "f"))).toBe(true);
        expect(h.errors()).toEqual([[kept(linked, inner)]]);
        expect(h.events).toEqual(["release", "reopen"]);
      }
    );

    it("removes nothing when the one inside is listed by a path outside it", async () => {
      const { main, linked, inner, work } = insideByLink();
      const h = harness(main);
      h.answer("worktree.remove.action");

      expect(await h.removal.remove(h.request(linked))).toBe("failed");

      expect(fs.existsSync(work)).toBe(true);
      expect(h.errors()).toEqual([[kept(linked, inner)]]);
    });

    it("removes nothing when the main worktree is in it", async () => {
      const { main: before, linked } = repoWithWorktree();
      ignore(before, "ign/");
      const main = `${linked}/ign/main`;
      fs.mkdirSync(path.join(linked, "ign"));
      fs.renameSync(before, main);
      git(["worktree", "repair"], main);
      const h = harness(main);
      h.answer("worktree.remove.action");

      expect(await h.removal.remove(h.request(linked))).toBe("failed");

      expect(fs.existsSync(path.join(main, ".git"))).toBe(true);
      expect(h.errors()).toEqual([[kept(linked, main)]]);
    });

    it("removes nothing when git cannot say what is in it", async () => {
      const { main, linked } = repoWithWorktree();
      const h = harness(main);
      h.answer("worktree.remove.action");

      const outcome = await h.removal.remove(h.request(linked, { repo: `${main}-gone` }));

      expect(outcome).toBe("failed");
      expect(fs.existsSync(linked)).toBe(true);
      expect(h.errors()).toEqual([
        [expect.stringMatching(`^worktree.remove.failed\\|${linked}: .+`)]
      ]);
      expect(h.questions()).toEqual([]);
    });

    it("removes it when all that is left of the one inside is git's entry", async () => {
      const { main, linked } = repoWithWorktree();
      rmrf(addInside(main, linked));
      const h = harness(main);
      h.answer("worktree.remove.action");

      expect(await h.removal.remove(h.request(linked))).toBe("removed");

      expect(fs.existsSync(linked)).toBe(false);
      expect(h.errors()).toEqual([]);
    });
  });

  it("removes nothing when the real path of the one inside comes late and its folder is not seen, alone or in a batch", async () => {
    const { main, linked } = repoWithWorktree();
    const inner = addInside(main, linked);
    const unseen = (): Partial<WorktreeRemovalDisk> => ({
      ...slowFor(inner, null),
      exists: async (folder) => folder !== inner && nodeWorktreeDisk.exists(folder)
    });

    const alone = harness(main, unseen());
    alone.answer("worktree.remove.action");
    expect(await alone.removal.remove(alone.request(linked))).toBe("failed");
    expect(alone.errors()).toEqual([[kept(linked, inner)]]);
    expect(await run(harness(main, unseen()), [row(main, linked, { force: true })])).toEqual([
      { kind: "skipped", reason: kept(linked, inner) }
    ]);

    expect(workIn(inner)).toBe(true);
  });

  // On Windows `\` separates folders: no folder has it in its name.
  it.skipIf(process.platform === "win32")(
    "removes one beside another whose name goes on from its own with a backslash, alone or in a batch",
    async () => {
      const { main, linked } = repoWithWorktree();
      const beside = `${linked}\\bar`;
      git(["worktree", "add", beside, "-b", "beside"], main);
      const h = harness(main);
      h.answer("worktree.remove.action");

      expect(await h.removal.remove(h.request(linked))).toBe("removed");
      git(["worktree", "add", linked, "linked"], main);
      expect(await run(h, [row(main, linked)])).toEqual([{ kind: "removed" }]);

      expect(worktreePaths(main)).toEqual([main, beside]);
      expect(h.errors()).toEqual([]);
    }
  );

  describe("beside one whose real path is never read, on a mount that answers nothing", () => {
    // Git lists a locked worktree without looking at its folder, so the list
    // itself comes (#778, review 1).

    it("removes nothing, alone or in a batch, saying which one it cannot place, and is not busy after", async () => {
      const { main, linked, far, h } = besideSilent();
      const other = `${linked}-other`;
      git(["worktree", "add", other, "-b", "other"], main);

      expect(await settled(h.removal.remove(h.request(linked)))).toBe("failed");
      expect(h.removal.busy()).toBe(false);
      expect(await settled(run(h, [row(main, linked), row(main, other)]))).toEqual([
        { kind: "skipped", reason: unplaced(linked, far) },
        { kind: "skipped", reason: unplaced(other, far) }
      ]);
      expect(h.removal.busy()).toBe(false);

      expect(worktreePaths(main).toSorted()).toEqual([main, far, linked, other].toSorted());
      expect(h.errors()).toEqual([[unplaced(linked, far)]]);
      expect(h.questions()).toEqual([]);
      expect(h.events).toEqual([]);
    });

    it("still keeps it for one inside", async () => {
      const { main, linked, h } = besideSilent();
      const inner = addInside(main, linked);

      expect(await settled(h.removal.remove(h.request(linked)))).toBe("failed");

      expect(workIn(inner)).toBe(true);
      expect(h.errors()).toEqual([[kept(linked, inner)]]);
    });

    it("stops at once when told to while it waits, and is not busy after", async () => {
      const { main, linked, farAsked, h } = besideSilent();
      const stopped = async (start: (signal: AbortSignal) => Promise<unknown>) => {
        const stop = new AbortController();
        const waiting = farAsked();
        const started = start(stop.signal);
        await waiting;
        const from = Date.now();
        stop.abort(new Error("cancelled"));
        const outcome = await settled(started);
        expect(Date.now() - from).toBeLessThan(1_000);
        expect(h.removal.busy()).toBe(false);
        return outcome;
      };

      expect(await stopped((signal) => h.removal.remove(h.request(linked, { signal })))).toBe(
        "cancelled"
      );
      expect(await stopped((signal) => run(h, [row(main, linked)], signal))).toEqual([
        { kind: "notRun" }
      ]);

      expect(h.questions()).toEqual([]);
      expect(h.events).toEqual([]);
      expect(fs.existsSync(linked)).toBe(true);
    });
  });

  describe("holding one listed by a path outside it, whose real path comes late", () => {
    it.each([
      ["3 s", [3_000]],
      ["3 s, then 150 ms", [3_000, 150]]
    ])("removes nothing when it takes %s, alone or in a batch", async (_, waits) => {
      const { main, linked, inner, work } = insideByLink();
      git(["worktree", "lock", inner], main);

      const alone = harness(main, slowFor(inner, ...waits));
      alone.answer("worktree.remove.action");
      expect(await alone.removal.remove(alone.request(linked))).toBe("failed");
      expect(alone.errors()).toEqual([[unplaced(linked, inner)]]);

      const batch = harness(main, slowFor(inner, ...waits));
      expect(await run(batch, [row(main, linked, { force: true })])).toEqual([
        { kind: "skipped", reason: unplaced(linked, inner) }
      ]);

      expect(fs.existsSync(work)).toBe(true);
      expect(worktreePaths(main)).toContain(linked);
    });

    it.each(["with a link to a folder", "with none"])(
      "removes nothing when it is late only once the worktree is let go of, %s",
      async (links) => {
        const { main, linked } = repoWithWorktree();
        const link = path.join(linked, "node_modules");
        ignore(main, "node_modules");
        const linking = links === "with a link to a folder";
        if (linking) linkFolder(sentinel(), link);
        const far = toRepoPath(path.join(place(), "far"));
        git(["worktree", "add", far, "-b", "far"], main);

        const alone = harness(main, slowFor(far, 0, null));
        alone.answer("worktree.remove.action");
        expect(await alone.removal.remove(alone.request(linked))).toBe("failed");
        expect(alone.errors()).toEqual([[unplaced(linked, far)]]);
        expect(alone.events).toEqual(["release", "reopen"]);

        const batch = harness(main, slowFor(far, 0, null));
        const reopen = () => batch.events.push("reopen");
        expect(await run(batch, [row(main, linked, { reopen })])).toEqual([
          { kind: "skipped", reason: unplaced(linked, far) }
        ]);
        expect(batch.events).toEqual(["reopen"]);

        expect(fs.existsSync(link)).toBe(linking);
        expect(worktreePaths(main)).toContain(linked);
      }
    );

    it("removes nothing when it is late only once asked about what is not committed", async () => {
      const { main, linked } = repoWithWorktree();
      fs.writeFileSync(path.join(linked, "untracked.txt"), "work");
      const far = toRepoPath(path.join(place(), "far"));
      git(["worktree", "add", far, "-b", "far"], main);
      const h = harness(main, slowFor(far, 0, 0, null));
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await h.removal.remove(h.request(linked))).toBe("failed");

      expect(h.questions()).toHaveLength(2);
      expect(h.errors()).toEqual([[unplaced(linked, far)]]);
      expect(fs.existsSync(path.join(linked, "untracked.txt"))).toBe(true);
    });

    it("removes nothing when the late one is the worktree to remove itself", async () => {
      const { main, linked } = repoWithWorktree();
      const h = harness(main, slowFor(linked, null));

      expect(await h.removal.remove(h.request(linked))).toBe("failed");

      expect(h.errors()).toEqual([[unplaced(linked, linked)]]);
      expect(worktreePaths(main)).toEqual([main, linked]);
    });
  });

  describe("removed in a batch", () => {
    it("removes it when the row inside was removed but its folder left", async () => {
      const { main, linked } = repoWithWorktree();
      const inner = addInside(main, linked);
      const h = harness(main);

      const outcomes = await run(h, [
        row(main, inner, {
          force: true,
          // Git ran: a program that has the folder open writes to it again.
          refresh: () => {
            fs.mkdirSync(inner, { recursive: true });
            fs.writeFileSync(path.join(inner, "held.log"), "x");
          }
        }),
        row(main, linked)
      ]);

      expect(outcomes).toEqual([
        { kind: "folderLeft", reason: `worktree.remove.folderLeft|${inner}` },
        { kind: "removed" }
      ]);
      expect(fs.existsSync(linked)).toBe(false);
    });

    it("skips it, saying why, when the one inside is not among the rows", async () => {
      const { main, linked } = repoWithWorktree();
      const inner = addInside(main, linked);
      const h = harness(main);

      const outcomes = await run(h, [row(main, linked, { force: true })]);

      expect(outcomes).toEqual([{ kind: "skipped", reason: kept(linked, inner) }]);
      expect(workIn(inner)).toBe(true);
      expect(worktreePaths(main)).toEqual([main, linked, inner]);
      expect(h.events).toEqual([]);
    });

    it("skips it when the row inside failed, or was skipped", async () => {
      const { main, linked } = repoWithWorktree();
      const inner = addInside(main, linked);
      const h = harness(main);

      // Not told to lose the file in it.
      expect(await run(h, [row(main, inner), row(main, linked, { force: true })])).toEqual([
        { kind: "failed", reason: expect.any(String) },
        { kind: "skipped", reason: kept(linked, inner) }
      ]);
      expect(
        await run(h, [
          row(main, inner, { force: true, release: async () => "why not" }),
          row(main, linked, { force: true })
        ])
      ).toEqual([
        { kind: "skipped", reason: "why not" },
        { kind: "skipped", reason: kept(linked, inner) }
      ]);

      expect(workIn(inner)).toBe(true);
      expect(worktreePaths(main)).toEqual([main, linked, inner]);
    });

    it("skips it when the row inside was skipped, git no longer listing that one", async () => {
      const { main, linked } = repoWithWorktree();
      const inner = addInside(main, linked);
      const h = harness(main);

      const outcomes = await run(h, [
        row(main, inner, {
          force: true,
          release: async () => {
            rmrf(path.join(main, ".git", "worktrees", "inner"));
            return "not listed";
          }
        }),
        row(main, linked, { force: true })
      ]);

      expect(outcomes).toEqual([
        { kind: "skipped", reason: "not listed" },
        { kind: "skipped", reason: kept(linked, inner) }
      ]);
      expect(workIn(inner)).toBe(true);
    });

    it("skips it when the one inside is locked", async () => {
      const { main, linked } = repoWithWorktree();
      const inner = addInside(main, linked);
      git(["worktree", "lock", inner], main);
      const h = harness(main);

      const outcomes = await run(h, [
        row(main, inner, { force: true }),
        row(main, linked, { force: true })
      ]);

      expect(outcomes).toEqual([
        { kind: "failed", reason: expect.any(String) },
        { kind: "skipped", reason: kept(linked, inner) }
      ]);
      expect(workIn(inner)).toBe(true);
    });

    it("skips two that are each inside the other by one of their paths, and removes the row after them", async () => {
      const { main, linked } = repoWithWorktree();
      const inner = addInside(main, linked);
      const beside = `${linked}-beside`;
      git(["worktree", "add", beside, "-b", "beside"], main);
      // Each moved, a link left where it was: the inner one out of the outer
      // one, then the outer one into it.
      const innerNow = path.join(place(), "inner");
      fs.renameSync(inner, innerNow);
      linkFolder(innerNow, inner);
      const linkedNow = path.join(innerNow, "ign", "linked");
      fs.mkdirSync(path.dirname(linkedNow));
      fs.renameSync(linked, linkedNow);
      linkFolder(linkedNow, linked);
      const h = harness(main);

      const outcomes = await run(h, [
        row(main, linked, { force: true }),
        row(main, inner, { force: true }),
        row(main, beside)
      ]);

      expect(outcomes).toEqual([
        { kind: "skipped", reason: kept(linked, inner) },
        { kind: "skipped", reason: kept(inner, linked) },
        { kind: "removed" }
      ]);
      expect(fs.existsSync(path.join(innerNow, "work.txt"))).toBe(true);
      expect(fs.existsSync(path.join(linkedNow, "f"))).toBe(true);
      expect(fs.existsSync(beside)).toBe(false);
    });

    it("removes the ones inside first, in whatever order the rows come, then it; what came of each in the rows' order", async () => {
      const { main, linked } = repoWithWorktree();
      const inner = addInside(main, linked);
      const innermost = addInside(main, inner, "innermost");
      const beside = `${linked}-beside`;
      git(["worktree", "add", beside, "-b", "beside"], main);
      const h = harness(main);
      const progress: string[] = [];

      const outcomes = await run(
        h,
        [
          row(main, beside),
          row(main, linked),
          row(main, inner, { force: true }),
          row(main, innermost, { force: true })
        ],
        undefined,
        (index, state) => progress.push(`${index} ${state.kind}`)
      );

      expect(outcomes).toEqual(Array.from({ length: 4 }, () => ({ kind: "removed" })));
      expect(progress).toEqual([
        "0 running",
        "0 removed",
        "3 running",
        "3 removed",
        "2 running",
        "2 removed",
        "1 running",
        "1 removed"
      ]);
      expect(worktreePaths(main)).toEqual([main]);
      expect(fs.existsSync(linked)).toBe(false);
    });
  });
});

/** What the single removal is asked of the folders in `outer`, each by its
 *  place there. */
const reposAsked = (outer: string, ...folders: string[]) => ({
  message: `worktree.remove.reposPrompt|${outer}`,
  detail: ["worktree.remove.reposDetail", ...folders].join("\n"),
  actions: ["worktree.remove.forceAction"]
});

/** Why a batch leaves `outer`, and why any removal does with a locked one. */
const holdsRepos = (outer: string, ...inside: string[]) =>
  `worktree.remove.holdsRepos|${outer}|${inside.join(", ")}`;
const holdsLocked = (outer: string, ...inside: string[]) =>
  `worktree.remove.holdsLocked|${outer}|${inside.join(", ")}`;

/** `repoWithSubmodule`, the linked worktree then on a branch without the
 *  submodule, whose folder is still there. */
function leftSubmodule() {
  const { main, linked } = repoWithSubmodule();
  git(["checkout", "-q", "-b", "without"], linked);
  // The index and the commit without it, as such a checkout leaves them.
  git(["rm", "-q", "--cached", "sub"], linked);
  git(["commit", "-qm", "without the submodule"], linked);
  expect(fs.existsSync(path.join(linked, "sub", ".git"))).toBe(true);
  return { main, linked };
}

/** The git dir the `.git` of `folder` names. */
const namedIn = (folder: string): string =>
  fs.readFileSync(path.join(folder, ".git"), "utf8").trim().slice("gitdir: ".length);

/** No read at `folder` or in it is ever answered for the rest of the test, as
 *  on a mount that is gone; settles once one is asked for. */
function silence(folder: string): Promise<void> {
  const ask = { heard: () => {} };
  const asked = new Promise<void>((resolve) => {
    ask.heard = resolve;
  });
  const silent = toRepoPath(folder);
  for (const read of ["realpath", "stat", "lstat", "readFile", "readdir"] as const) {
    const real = fs.promises[read] as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(fs.promises, read) as unknown as {
      mockImplementation(answer: (...args: unknown[]) => Promise<unknown>): void;
      mockRestore(): void;
    };
    spy.mockImplementation((...args) => {
      const at = String(args[0]).replace(/\\/g, "/");
      if (at !== silent && !at.startsWith(`${silent}/`)) return real(...args);
      ask.heard();
      return new Promise(() => {});
    });
    onTestFinished(() => spy.mockRestore());
  }
  return asked;
}

/** Every read `denied` tells of fails for the rest of the test, as for a file
 *  whose permissions do not let it: ones that hold on Windows too, unlike
 *  those `chmod` takes away. */
function deny(denied: (read: string, at: string) => boolean): void {
  for (const read of ["realpath", "stat", "lstat", "readFile", "readdir"] as const) {
    const real = fs.promises[read] as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(fs.promises, read) as unknown as {
      mockImplementation(answer: (...args: unknown[]) => Promise<unknown>): void;
      mockRestore(): void;
    };
    spy.mockImplementation(async (...args) => {
      if (!denied(read, toRepoPath(String(args[0])))) return real(...args);
      throw Object.assign(new Error(`EACCES: permission denied, ${read}`), { code: "EACCES" });
    });
    onTestFinished(() => spy.mockRestore());
  }
}

/** Why a removal leaves `outer` alone when it cannot tell whether one inside
 *  is locked. */
const lockUnknown = (outer: string, ...inside: string[]) =>
  `worktree.remove.lockUnknown|${outer}|${inside.join(", ")}`;

/** The `.git` of `folder`, a file, names `gitDir`. Replaced, not written over:
 *  Git for Windows hides a `.git` it writes (`core.hideDotFiles`), and Windows
 *  refuses to overwrite a hidden file. */
function nameGitDir(folder: string, gitDir: string): void {
  const dotGit = path.join(folder, ".git");
  fs.rmSync(dotGit);
  fs.writeFileSync(dotGit, `gitdir: ${gitDir}\n`);
}

/** `inner` names its git dir by a relative path, as `worktree.useRelativePaths`
 *  has git write it. */
function nameRelatively(inner: string): void {
  nameGitDir(inner, toRepoPath(path.relative(inner, namedIn(inner))));
}

/** Two repositories each in a folder of its own, `a/main` and `b/main`: a
 *  relative path from beside the one leads to the other from beside that. The
 *  worktree `inner` of the first is locked, in `a/outer`, a worktree of
 *  `ofOuter`'s that is then moved to `b/moved`. */
function movedBesideAnother(
  ofOuter: "a" | "b" | "third",
  /** Done in `b/main` before the move. */
  prepare: (b: string, beside: string) => void
) {
  const at = toRepoPath(place());
  const repo = (name: string) => {
    const main = `${at}/${name}/main`;
    fs.mkdirSync(path.dirname(main));
    fs.renameSync(makeRepo(), main);
    return main;
  };
  const repos = { a: repo("a"), b: repo("b"), third: repo("third") };
  const main = repos[ofOuter];
  ignore(main, "ign/");
  const before = `${at}/a/outer`;
  git(["worktree", "add", before, "-b", "outer"], main);
  const inside = `${before}/ign/inner`;
  git(["worktree", "add", inside, "-b", "inner"], repos.a);
  fs.writeFileSync(path.join(inside, "work.txt"), "work");
  git(["worktree", "lock", inside], repos.a);
  nameRelatively(inside);
  prepare(repos.b, `${at}/b`);
  const outer = `${at}/b/moved`;
  git(["worktree", "move", before, outer], main);
  return { main, outer, inner: `${outer}/ign/inner` };
}

/** `outer`, a worktree of `main`'s, moved to a folder deeper: no relative path
 *  out of it leads where it did. */
function moveDeeper(main: string, outer: string): string {
  const moved = toRepoPath(path.join(path.dirname(outer), "deep", "er", "moved"));
  fs.mkdirSync(path.dirname(moved), { recursive: true });
  git(["worktree", "move", outer, moved], main);
  return moved;
}

/** `addInside`, the inner one's relative path to its git dir broken by moving
 *  the outer one; `before` is where git has it. */
function insideBroken(options: { locked?: boolean } = {}) {
  const { main, linked } = repoWithWorktree();
  const before = addInside(main, linked);
  nameRelatively(before);
  if (options.locked) git(["worktree", "lock", before], main);
  const outer = moveDeeper(main, linked);
  return { main, outer, inner: `${outer}/ign/inner`, before };
}

/** `addInside`, the outer worktree then moved: git still has the inner one
 *  where it was, and its `git worktree list` does not say it is in `outer`. */
function insideMoved(options: { locked?: boolean } = {}) {
  const { main, linked } = repoWithWorktree();
  const before = addInside(main, linked);
  if (options.locked) git(["worktree", "lock", before], main);
  const outer = `${linked}-moved`;
  git(["worktree", "move", linked, outer], main);
  // In whatever order: git lists them as the disk does their git dirs.
  expect(worktreePaths(main).toSorted()).toEqual([main, outer, before].toSorted());
  return { main, outer, inner: `${outer}/ign/inner` };
}

/** A worktree of `main`'s with another repository's clone in its ignored
 *  folder, a commit in it that is pushed nowhere. */
function cloneInside() {
  const { main, linked } = repoWithWorktree();
  ignore(main, "ign/");
  const other = makeRepo();
  made.push(other);
  const inner = `${linked}/ign/clone`;
  git(["clone", "-q", other, inner], main);
  fs.writeFileSync(path.join(inner, "work.txt"), "work");
  git(["add", "work.txt"], inner);
  git(["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "work"], inner);
  return { main, linked, inner };
}

/** A worktree of `main`'s with a worktree of another repository in its
 *  ignored folder. */
function otherWorktreeInside(options: { locked?: boolean } = {}) {
  const { main, linked } = repoWithWorktree();
  ignore(main, "ign/");
  const other = makeRepo();
  made.push(other);
  const inner = `${linked}/ign/other`;
  git(["worktree", "add", inner, "-b", "inner"], other);
  fs.writeFileSync(path.join(inner, "work.txt"), "work");
  if (options.locked) git(["worktree", "lock", inner], other);
  return { main, linked, inner, other };
}

describe("a repository inside the one to remove that git does not list there (#793)", () => {
  // `git worktree list` has a worktree whose outer one was moved where it was
  // before, and nothing at all of another repository's.

  const LAYOUTS = [
    {
      name: "a worktree listed where it was before the outer one moved",
      make: () => {
        const { main, outer, inner } = insideMoved();
        return { main, outer, inner };
      }
    },
    {
      name: "a clone",
      make: () => {
        const { main, linked, inner } = cloneInside();
        return { main, outer: linked, inner };
      }
    },
    {
      name: "a worktree of another repository",
      make: () => {
        const { main, linked, inner } = otherWorktreeInside();
        return { main, outer: linked, inner };
      }
    }
  ];

  describe.each(LAYOUTS)("$name", ({ make }) => {
    it("is asked about by itself, naming its folder, and stays with all else when dismissed", async () => {
      const { main, outer, inner } = make();
      const h = harness(main);
      h.answer("worktree.remove.action");

      expect(await h.removal.remove(h.request(outer))).toBe("cancelled");

      expect(workIn(inner)).toBe(true);
      expect(worktreePaths(main)).toContain(outer);
      expect(h.questions().slice(1)).toEqual([reposAsked(outer, inner.slice(outer.length + 1))]);
      expect(h.events).toEqual([]);
      expect(h.errors()).toEqual([]);
    });

    it("goes with the worktree once told to", async () => {
      const { main, outer } = make();
      const h = harness(main);
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await h.removal.remove(h.request(outer))).toBe("removed");

      expect(fs.existsSync(outer)).toBe(false);
      expect(h.questions()).toHaveLength(2);
    });

    it("skips the batch's row, naming its folder, whatever else the row was told to lose", async () => {
      const { main, outer, inner } = make();
      const h = harness(main);

      const outcomes = await run(h, [
        row(main, outer, { force: true, loseAutostash: true, loseSubmodules: true })
      ]);

      expect(outcomes).toEqual([{ kind: "skipped", reason: holdsRepos(outer, inner) }]);
      expect(workIn(inner)).toBe(true);
      expect(worktreePaths(main)).toContain(outer);
      expect(h.questions()).toEqual([]);
      expect(h.events).toEqual([]);
    });
  });

  describe.each([
    {
      name: "listed where it was before the outer one moved",
      make: () => {
        const { main, outer, inner } = insideMoved({ locked: true });
        return { main, outer, inner };
      }
    },
    {
      name: "listed where it was, by a relative path that the move broke",
      make: () => {
        const { main, outer, inner } = insideMoved({ locked: true });
        // As `worktree.useRelativePaths` writes it, from a folder deeper.
        nameGitDir(inner, "../../../../nowhere/repo/.git/worktrees/inner");
        return { main, outer, inner };
      }
    },
    {
      name: "whose relative path the move broke, a clone since where it is listed",
      make: () => {
        const { main, outer, inner, before } = insideBroken({ locked: true });
        git(["clone", "-q", main, before], main);
        return { main, outer, inner };
      }
    },
    {
      name: "whose relative path leads to another repository's of the same name since the move",
      make: () =>
        movedBesideAnother("a", (b, beside) =>
          git(["worktree", "add", `${beside}/inner`, "-b", "inner"], b)
        )
    },
    {
      name: "of another repository",
      make: () => {
        const { main, linked, inner } = otherWorktreeInside({ locked: true });
        return { main, outer: linked, inner };
      }
    }
  ])("a locked worktree $name", ({ make }) => {
    it("keeps the outer one, with no way offered to go on, alone or in a batch", async () => {
      const { main, outer, inner } = make();
      const h = harness(main);
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await h.removal.remove(h.request(outer))).toBe("failed");
      expect(h.questions()).toEqual([]);
      expect(h.errors()).toEqual([[holdsLocked(outer, inner)]]);

      expect(
        await run(h, [row(main, outer, { force: true, loseAutostash: true, loseSubmodules: true })])
      ).toEqual([{ kind: "skipped", reason: holdsLocked(outer, inner) }]);
      expect(workIn(inner)).toBe(true);
      expect(worktreePaths(main)).toContain(outer);
      expect(h.events).toEqual([]);
    });
  });

  describe("one whose git dir is not where it names it", () => {
    it.each([
      {
        name: "locked, of another repository, by a relative path the move broke",
        make: () => {
          const { main, linked, inner } = otherWorktreeInside({ locked: true });
          nameRelatively(inner);
          const outer = moveDeeper(main, linked);
          return { main, outer, inner: `${outer}/ign/other` };
        }
      },
      {
        name: "of another repository that is not there",
        make: () => {
          const { main, linked, inner, other } = otherWorktreeInside({ locked: true });
          const away = path.join(place(), "away");
          fs.renameSync(other, away);
          return { main, outer: linked, inner };
        }
      },
      {
        name: "by a relative path the move broke, one of this repository's by the same name not where it is listed either",
        make: () => {
          const { main, linked, inner } = otherWorktreeInside({ locked: true });
          const same = toRepoPath(path.join(place(), "other"));
          git(["worktree", "add", same, "-b", "other"], main);
          rmrf(same);
          nameRelatively(inner);
          const outer = moveDeeper(main, linked);
          return { main, outer, inner: `${outer}/ign/other` };
        }
      },
      {
        name: "by a relative path the move broke, one of this repository's by the same name listed at the same place in a folder not there",
        make: () => {
          const { main, linked, inner } = otherWorktreeInside({ locked: true });
          const gone = toRepoPath(path.join(place(), "gone"));
          git(["worktree", "add", `${gone}/ign/other`, "-b", "other"], main);
          rmrf(gone);
          nameRelatively(inner);
          const outer = moveDeeper(main, linked);
          return { main, outer, inner: `${outer}/ign/other` };
        }
      },
      {
        name: "of another repository, a clone since where that one was",
        make: () => {
          const { main, linked, inner, other } = otherWorktreeInside({ locked: true });
          fs.renameSync(other, path.join(place(), "away"));
          git(["clone", "-q", main, other], main);
          return { main, outer: linked, inner };
        }
      },
      {
        name: "of another repository, an empty `.git` since where that one's was",
        make: () => {
          const { main, linked, other } = otherWorktreeInside({ locked: true });
          const outer = moveDeeper(main, linked);
          rmrf(path.join(other, ".git"));
          fs.mkdirSync(path.join(other, ".git"));
          return { main, outer, inner: `${outer}/ign/other` };
        }
      },
      {
        name: "by a relative path that leads to one of a third repository since the move",
        make: () =>
          movedBesideAnother("third", (b, beside) =>
            git(["worktree", "add", `${beside}/inner`, "-b", "inner"], b)
          )
      },
      {
        name: "by a relative path that leads to one of a third repository, not where it is listed, since the move",
        make: () =>
          movedBesideAnother("third", (b, beside) => {
            git(["worktree", "add", `${beside}/outer/ign/inner`, "-b", "inner"], b);
            rmrf(`${beside}/outer`);
          })
      },
      {
        name: "by a relative path that leads into the outer one's repository since the move",
        make: () => movedBesideAnother("b", () => {})
      },
      {
        name: "by a relative path that leads since the move to one of the outer one's repository, listed at another place in a folder not there",
        make: () =>
          movedBesideAnother("b", (b, beside) => {
            git(["worktree", "add", `${beside}/gone/other/inner`, "-b", "inner"], b);
            rmrf(`${beside}/gone`);
          })
      },
      {
        name: "locked, its `.git` not to be read",
        make: () => {
          const { main, outer, inner } = insideMoved({ locked: true });
          deny((read, at) => read === "readFile" && at === `${inner}/.git`);
          return { main, outer, inner };
        }
      },
      {
        name: "locked, its git dir not to be read in",
        make: () => {
          const { main, outer, inner } = insideMoved({ locked: true });
          const gitDir = namedIn(inner);
          deny((_, at) => at.startsWith(`${gitDir}/`));
          return { main, outer, inner };
        }
      },
      {
        name: "locked, of another repository, whose git dirs of worktrees are not to be read",
        make: () => {
          const { main, linked, inner } = otherWorktreeInside({ locked: true });
          const gitDirs = path.posix.dirname(namedIn(inner));
          deny((_, at) => at.startsWith(`${gitDirs}/`));
          return { main, outer: linked, inner };
        }
      }
    ])("keeps the outer one, as it may be locked, naming its folder: $name", async ({ make }) => {
      const { main, outer, inner } = make();
      const h = harness(main);
      const yes = "worktree.remove.forceAction";
      h.answer("worktree.remove.action", yes, yes);

      expect(await h.removal.remove(h.request(outer))).toBe("failed");

      expect(h.errors()).toEqual([[lockUnknown(outer, inner)]]);
      expect(h.questions()).toEqual([]);
      expect(await run(h, [row(main, outer, { force: true })])).toEqual([
        { kind: "skipped", reason: holdsRepos(outer, inner) }
      ]);
      expect(workIn(inner)).toBe(true);
      expect(h.events).toEqual([]);
    });

    it.each([
      { name: "this repository's, by a relative path the move broke", make: () => insideBroken() },
      {
        name: "this repository's, which has pruned it since the move",
        make: () => {
          const inside = insideMoved();
          git(["worktree", "prune", "--expire", "now"], inside.main);
          return inside;
        }
      }
    ])("asks about one known not to be locked: $name", async ({ make }) => {
      const { main, outer, inner } = make();
      const h = harness(main);
      h.answer("worktree.remove.action");

      expect(await h.removal.remove(h.request(outer))).toBe("cancelled");

      expect(h.questions().slice(1)).toEqual([reposAsked(outer, "ign/inner")]);
      expect(workIn(inner)).toBe(true);
    });
  });

  describe("a submodule left in the folder by a checkout of a branch without it", () => {
    const told = { force: true, loseSubmodules: true };

    it("is asked about as a submodule only, and goes with a batch's row told so", async () => {
      const { main, linked } = leftSubmodule();
      const h = harness(main);
      h.answer("worktree.remove.action");

      expect(await h.removal.remove(h.request(linked))).toBe("cancelled");
      expect(h.questions().map(({ message }) => message)).toEqual([
        `worktree.remove.confirm|${linked}`,
        `worktree.remove.submodulesPrompt|${linked}`
      ]);

      expect(await run(h, [row(main, linked, told)])).toEqual([{ kind: "removed" }]);
    });

    it("does not stand for a worktree of that submodule, nor for a copy of its folder", async () => {
      const { main, linked } = leftSubmodule();
      const sub = path.join(linked, "sub");
      const tree = `${linked}/tree`;
      git(["worktree", "add", tree, "-b", "tree"], sub);
      const copy = `${linked}/copy`;
      fs.cpSync(sub, copy, { recursive: true });

      expect(await run(harness(main), [row(main, linked, told)])).toEqual([
        { kind: "skipped", reason: holdsRepos(linked, copy, tree) }
      ]);
    });

    it("does not stand for a worktree of that submodule whose own config names its folder", async () => {
      const { main, linked } = leftSubmodule();
      const sub = path.join(linked, "sub");
      const tree = `${linked}/tree`;
      // The submodule's own moved out of the config they share, as git asks for.
      const its = out(sub, "config", "core.worktree");
      git(["config", "extensions.worktreeConfig", "true"], sub);
      git(["config", "--worktree", "core.worktree", its], sub);
      git(["config", "--unset", "core.worktree"], sub);
      git(["worktree", "add", tree, "-b", "tree"], sub);
      git(["config", "--worktree", "core.worktree", tree], tree);

      expect(await run(harness(main), [row(main, linked, told)])).toEqual([
        { kind: "skipped", reason: holdsRepos(linked, tree) }
      ]);
      expect(fs.existsSync(tree)).toBe(true);
    });

    it("is taken for one where another branch has it by another path, checked out there since", async () => {
      const { main, linked } = repoWithSubmodule();
      git(["checkout", "-q", "-b", "elsewhere"], main);
      git(["mv", "sub", "there"], main);
      git(["commit", "-qm", "move the submodule"], main);
      // A checkout leaves the folder of a submodule it does not have.
      git(["checkout", "-q", "--detach", "elsewhere"], linked);
      initSubmodules(linked);
      for (const at of ["sub", "there"]) {
        expect(fs.existsSync(path.join(linked, at, ".git"))).toBe(true);
      }
      const h = harness(main);
      h.answer("worktree.remove.action");

      expect(await h.removal.remove(h.request(linked))).toBe("cancelled");
      expect(h.questions().map(({ message }) => message)).toEqual([
        `worktree.remove.confirm|${linked}`,
        `worktree.remove.submodulesPrompt|${linked}`
      ]);

      expect(await run(h, [row(main, linked, told)])).toEqual([{ kind: "removed" }]);
    });

    it("goes once told to, though its git dir is gone", async () => {
      const { main, linked } = leftSubmodule();
      rmrf(path.join(main, ".git", "worktrees", "linked", "modules"));
      const h = harness(main);
      const yes = "worktree.remove.forceAction";
      h.answer("worktree.remove.action", yes, yes, yes);

      expect(await h.removal.remove(h.request(linked))).toBe("removed");
      expect(h.errors()).toEqual([]);
      expect(fs.existsSync(linked)).toBe(false);
    });
  });

  it("removes it in a batch when the row inside left its own submodule's `.git` too, but not with a clone put there since", async () => {
    const { main, linked } = repoWithSubmodule(false);
    ignore(main, "ign/");
    const inner = `${linked}/ign/inner`;
    git(["worktree", "add", inner, "-b", "inner"], main);
    initSubmodules(inner);
    const files = [".git", "sub/.git"].map((name) => path.join(inner, name));
    const had = files.map((file) => fs.readFileSync(file));
    const clone = `${inner}/clone`;
    const leaving = (more: () => void) =>
      row(main, inner, {
        force: true,
        loseSubmodules: true,
        refresh: () => {
          files.forEach((file, at) => {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, had[at]);
          });
          more();
        }
      });
    const folderLeft = { kind: "folderLeft", reason: `worktree.remove.folderLeft|${inner}` };

    expect(
      await run(harness(main), [
        leaving(() => git(["clone", "-q", main, clone], main)),
        row(main, linked)
      ])
    ).toEqual([folderLeft, { kind: "skipped", reason: holdsRepos(linked, clone) }]);

    rmrf(inner);
    git(["worktree", "add", inner, "inner"], main);
    initSubmodules(inner);
    expect(await run(harness(main), [leaving(() => {}), row(main, linked)])).toEqual([
      folderLeft,
      { kind: "removed" }
    ]);
  });

  it("keeps the outer one when the one inside is locked while the user is asked about it", async () => {
    const { main, linked, inner, other } = otherWorktreeInside();
    const h = harness(main, {}, (message) => {
      if (message.startsWith("worktree.remove.reposPrompt")) {
        git(["worktree", "lock", inner], other);
      }
    });
    h.answer("worktree.remove.action", "worktree.remove.forceAction");

    expect(await h.removal.remove(h.request(linked))).toBe("failed");

    expect(workIn(inner)).toBe(true);
    expect(h.errors()).toEqual([[holdsLocked(linked, inner)]]);
    expect(h.events).toEqual(["release", "reopen"]);
  });

  it("keeps the outer one when the one inside is locked and its repository gone while the user is asked about it", async () => {
    const { main, linked, inner, other } = otherWorktreeInside();
    const h = harness(main, {}, (message) => {
      if (message.startsWith("worktree.remove.reposPrompt")) {
        git(["worktree", "lock", inner], other);
        fs.renameSync(other, path.join(place(), "away"));
      }
    });
    h.answer("worktree.remove.action", "worktree.remove.forceAction");

    expect(await h.removal.remove(h.request(linked))).toBe("failed");

    expect(workIn(inner)).toBe(true);
    expect(h.errors()).toEqual([[lockUnknown(linked, inner)]]);
  });

  it("asks of changes not committed by itself: told of the clone is not told to lose those", async () => {
    const { main, linked, inner } = cloneInside();
    fs.writeFileSync(path.join(linked, "untracked.txt"), "work");
    const h = harness(main);
    h.answer("worktree.remove.action", "worktree.remove.forceAction");

    expect(await h.removal.remove(h.request(linked))).toBe("cancelled");

    expect(h.questions().map(({ message }) => message)).toEqual([
      `worktree.remove.confirm|${linked}`,
      `worktree.remove.reposPrompt|${linked}`,
      `worktree.remove.forcePrompt|${linked}`
    ]);
    expect(workIn(inner)).toBe(true);
  });

  it("walks over the folder once for each worktree removed, alone or in a batch", async () => {
    const scanned: string[] = [];
    const counting: Partial<WorktreeRemovalDisk> = {
      scan: (root, signal) => {
        scanned.push(root);
        return nodeWorktreeDisk.scan(root, signal);
      }
    };
    const { main, linked } = cloneInside();
    linkFolder(sentinel(), path.join(linked, "ign", "shared"));
    fs.writeFileSync(path.join(linked, "untracked.txt"), "work");
    const alone = harness(main, counting);
    const yes = "worktree.remove.forceAction";
    alone.answer("worktree.remove.action", yes, yes);

    expect(await alone.removal.remove(alone.request(linked))).toBe("removed");
    expect(scanned.splice(0)).toEqual([linked]);

    const other = cloneInside();
    const beside = `${other.linked}-beside`;
    git(["worktree", "add", beside, "-b", "beside"], other.main);
    const outcomes = await run(harness(other.main, counting), [
      row(other.main, other.linked),
      row(other.main, beside)
    ]);
    expect(outcomes).toEqual([
      { kind: "skipped", reason: holdsRepos(other.linked, other.inner) },
      { kind: "removed" }
    ]);
    expect(scanned).toEqual([other.linked, beside]);
  });

  describe("a worktree of a repository on a mount that answers nothing", () => {
    /** `otherWorktreeInside`, the git dir of the one inside not answering;
     *  `asked` settles once it is asked for. */
    function silentGitDir() {
      const inside = otherWorktreeInside();
      const gitDir = namedIn(inside.inner);
      return { ...inside, gitDir, asked: silence(gitDir), h: harness(inside.main) };
    }

    it("keeps the outer one, as it may be locked, saying what does not answer", async () => {
      const { main, linked, inner, gitDir, h } = silentGitDir();
      const why = unplaced(linked, gitDir);
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await settled(h.removal.remove(h.request(linked)))).toBe("failed");
      expect(h.errors()).toEqual([[why]]);
      expect(await settled(run(h, [row(main, linked)]))).toEqual([
        { kind: "skipped", reason: why }
      ]);
      expect(workIn(inner)).toBe(true);
    });

    it("stops at once when told to while it waits, and is not busy after", async () => {
      const { main, linked, asked, h } = silentGitDir();
      const stop = new AbortController();

      const batch = run(h, [row(main, linked)], stop.signal);
      await asked;
      const since = Date.now();
      stop.abort(new Error("cancelled"));

      expect(await settled(batch)).toEqual([{ kind: "notRun" }]);
      // The wait for the disk alone is two seconds.
      expect(Date.now() - since).toBeLessThan(1_000);
      expect(h.removal.busy()).toBe(false);
    });

    it("keeps the outer one when it stops answering while the user is asked about the one inside", async () => {
      const { main, linked, inner } = otherWorktreeInside();
      const gitDir = namedIn(inner);
      const h = harness(main, {}, (message) => {
        if (message.startsWith("worktree.remove.reposPrompt")) void silence(gitDir);
      });
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await settled(h.removal.remove(h.request(linked)))).toBe("failed");
      expect(h.errors()).toEqual([[unplaced(linked, gitDir)]]);
      expect(workIn(inner)).toBe(true);
    });

    it("keeps the outer one when it is the one of a worktree standing where a locked one inside is listed", async () => {
      const { main, outer, inner, before } = insideBroken({ locked: true });
      const other = makeRepo();
      made.push(other);
      git(["worktree", "add", before, "-b", "there"], other);
      const gitDir = namedIn(before);
      void silence(gitDir);
      const why = unplaced(outer, gitDir);
      const h = harness(main);
      h.answer("worktree.remove.action", "worktree.remove.forceAction");

      expect(await settled(h.removal.remove(h.request(outer)))).toBe("failed");
      expect(h.errors()).toEqual([[why]]);
      expect(await settled(run(h, [row(main, outer)]))).toEqual([{ kind: "skipped", reason: why }]);
      expect(workIn(inner)).toBe(true);
    });

    it("takes a submodule left in the folder for another repository when its git dir says it is there", async () => {
      const { main, linked } = leftSubmodule();
      const sub = `${linked}/sub`;
      const away = `${toRepoPath(place())}/away`;
      git(["config", "core.worktree", away], sub);
      void silence(away);

      expect(
        await settled(
          run(harness(main), [row(main, linked, { force: true, loseSubmodules: true })])
        )
      ).toEqual([{ kind: "skipped", reason: holdsRepos(linked, sub) }]);
    });
  });

  it("asks nothing of submodules, nor of theirs, but does of a clone in one", async () => {
    const main = toRepoPath(makeRepo());
    made.push(main, ...addNestedSubmodule(main));
    const linked = toRepoPath(path.join(place(), "linked"));
    git(["worktree", "add", linked, "-b", "linked"], main);
    initSubmodules(linked);
    const told = { loseSubmodules: true, force: true };
    const clone = `${linked}/sub/nested/clone`;
    git(["clone", "-q", main, clone], main);

    expect(await run(harness(main), [row(main, linked, told)])).toEqual([
      { kind: "skipped", reason: holdsRepos(linked, clone) }
    ]);
    rmrf(clone);
    expect(await run(harness(main), [row(main, linked, told)])).toEqual([{ kind: "removed" }]);
  });

  it("asks nothing of a submodule whose folder is in another letter case than git has it, on a disk that takes them for one", async (ctx) => {
    const { main, linked } = repoWithSubmodule();
    if (!fs.existsSync(path.join(linked, "SUB"))) ctx.skip();
    fs.renameSync(path.join(linked, "sub"), path.join(linked, "Sub"));

    expect(
      await run(harness(main), [row(main, linked, { force: true, loseSubmodules: true })])
    ).toEqual([{ kind: "removed" }]);
  });

  it("nor of one that keeps its `.git` in its folder, known by the index alone", async (ctx) => {
    const { main, linked } = repoWithSubmodule(false);
    const sub = path.join(linked, "sub");
    rmrf(sub);
    git(["clone", "-q", path.join(main, "sub"), sub], main);
    if (!fs.existsSync(path.join(linked, "SUB"))) ctx.skip();
    fs.renameSync(sub, path.join(linked, "Sub"));
    expect(fs.statSync(path.join(linked, "Sub", ".git")).isDirectory()).toBe(true);

    expect(
      await run(harness(main), [row(main, linked, { force: true, loseSubmodules: true })])
    ).toEqual([{ kind: "removed" }]);
  });

  it.each([true, false])(
    "skips a batch's row, not let go of, for a worktree that may be locked where git has a submodule (told to lose submodules: %s)",
    async (loseSubmodules) => {
      const { main, linked } = repoWithSubmodule(false);
      const other = makeRepo();
      made.push(other);
      const inner = `${linked}/sub`;
      git(["worktree", "add", inner, "-b", "inner"], other);
      fs.writeFileSync(path.join(inner, "work.txt"), "work");
      git(["worktree", "lock", inner], other);
      fs.renameSync(other, path.join(place(), "away"));
      const h = harness(main);
      const release = vi.fn(async () => null);
      const reopen = vi.fn();

      expect(
        await run(h, [row(main, linked, { force: true, loseSubmodules, release, reopen })])
      ).toEqual([{ kind: "skipped", reason: lockUnknown(linked, inner) }]);

      expect(release).not.toHaveBeenCalled();
      expect(reopen).not.toHaveBeenCalled();
      expect(h.events).toEqual([]);
      expect(workIn(inner)).toBe(true);
    }
  );

  it("does not take one whose git dir is gone for a locked one of the same name that is where git lists it", async () => {
    const { main, linked } = repoWithWorktree();
    const elsewhere = toRepoPath(path.join(place(), "inner"));
    git(["worktree", "add", elsewhere, "-b", "inner"], main);
    git(["worktree", "lock", elsewhere], main);
    ignore(main, "ign/");
    const orphan = `${linked}/ign/inner`;
    fs.mkdirSync(orphan, { recursive: true });
    fs.writeFileSync(path.join(orphan, ".git"), "gitdir: /nowhere/.git/worktrees/inner\n");

    expect(await run(harness(main), [row(main, linked)])).toEqual([
      { kind: "skipped", reason: holdsRepos(linked, orphan) }
    ]);
  });

  it("removes it in a batch when all there is of the one inside is what its own row left, its `.git` included", async () => {
    const { main, linked } = repoWithWorktree();
    const inner = addInside(main, linked);
    const dotGit = fs.readFileSync(path.join(inner, ".git"));
    const h = harness(main);

    const outcomes = await run(h, [
      row(main, inner, {
        force: true,
        // Git stopped at a file a program has open, before the `.git`.
        refresh: () => {
          fs.mkdirSync(inner, { recursive: true });
          fs.writeFileSync(path.join(inner, ".git"), dotGit);
        }
      }),
      row(main, linked)
    ]);

    expect(outcomes).toEqual([
      { kind: "folderLeft", reason: `worktree.remove.folderLeft|${inner}` },
      { kind: "removed" }
    ]);
    expect(fs.existsSync(linked)).toBe(false);
  });
});
