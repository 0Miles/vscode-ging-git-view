import * as fs from "node:fs";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { findGitDirs, type WatchPath } from "@ging/core/backend/queries/gitDirs";
import { findWatchPathsOutside } from "@ging/core/extension/gitDirsOutside";
import { createDesktopWatcher } from "@ging/desktop/ports/watcher";

import { describeWatcherContract } from "@ging/core/tests/contracts/watcher";
import { git, makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

/** The paths `fs.statSync` is made to fail for, each look at one recorded:
 *  the watcher must not look at a folder on the main thread (#523 review),
 *  where a network share that does not answer freezes every window. */
const syncLooks = vi.hoisted(() => ({ refused: new Set<string>(), at: [] as string[] }));
/** A watch the test drives itself, the folders it was asked for, while
 *  `fake` is set: what a platform sends when a watched folder is deleted
 *  cannot be had from every platform's own watch (#515). */
const fakeWatches = vi.hoisted(() => ({
  fake: false,
  made: [] as {
    folder: string;
    send: (event: string, file: string | null) => void;
    closed: () => number;
  }[]
}));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const { EventEmitter: Emitter } = await import("node:events");
  const statSync = ((p: fs.PathLike, ...rest: unknown[]) => {
    if (syncLooks.refused.has(String(p))) {
      syncLooks.at.push(String(p));
      throw new Error(`statSync of ${String(p)}: the main thread must not wait on it`);
    }
    return (actual.statSync as (...args: unknown[]) => unknown)(p, ...rest);
  }) as typeof actual.statSync;
  const watch = ((folder: fs.PathLike, ...rest: unknown[]) => {
    if (!fakeWatches.fake)
      return (actual.watch as (...args: unknown[]) => unknown)(folder, ...rest);
    const listener = rest.at(-1) as (event: string, file: string | null) => void;
    let closes = 0;
    const watcher = Object.assign(new Emitter(), {
      close: () => {
        closes++;
      }
    });
    fakeWatches.made.push({
      folder: String(folder),
      send: (event, file) => listener(event, file),
      closed: () => closes
    });
    return watcher;
  }) as typeof actual.watch;
  return { ...actual, statSync, watch, default: { ...actual, statSync, watch } };
});

// The real watcher on real folders, with its two delays shortened so the
// suite does not wait out the production ones.
const DEBOUNCE_MS = 50;
const RESUME_GRACE_MS = 300;
/** Long enough for the file system's events to have arrived, and for whatever
 *  they started to have finished. */
const SETTLED_MS = RESUME_GRACE_MS + DEBOUNCE_MS + 300;

function subject() {
  let refreshes = 0;
  const errors: string[] = [];
  const watcher = createDesktopWatcher(() => refreshes++, {
    debounceMs: DEBOUNCE_MS,
    resumeGraceMs: RESUME_GRACE_MS,
    onError: (message) => errors.push(message)
  });
  const folders = new Map<string, string>();
  onTestFinished(() => {
    watcher.stop();
    folders.forEach(rmrf);
  });
  let written = 0;
  return {
    watcher,
    errors,
    repo: (name: string) => {
      if (!folders.has(name)) folders.set(name, toRepoPath(makeTempDir(`ging-watch-${name}-`)));
      return folders.get(name)!;
    },
    /** Write `relativePath` in `repo`, a while after whatever came before it:
     *  something outside GING does not act the instant the watch starts. */
    write: async (repo: string, relativePath: string) => {
      await wait(100);
      const file = path.join(repo, relativePath);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, String(++written));
    },
    settle: () => wait(SETTLED_MS),
    refreshes: () => refreshes
  };
}

describeWatcherContract("the desktop Watcher", () => {
  const s = subject();
  return { ...s, change: (repo) => s.write(repo, "f") };
});

describe("the desktop Watcher", () => {
  it("refreshes once for a burst of changes", async () => {
    const s = subject();
    const repo = s.repo("a");
    s.watcher.start(repo);
    await s.write(repo, "a");
    fs.writeFileSync(path.join(repo, "b"), "b");
    fs.writeFileSync(path.join(repo, "c"), "c");
    await s.settle();
    expect(s.refreshes()).toBe(1);
  });

  it("ignores what git writes that changes nothing the graph shows", async () => {
    const s = subject();
    const repo = s.repo("a");
    fs.mkdirSync(path.join(repo, ".git", "objects", "ab"), { recursive: true });
    s.watcher.start(repo);
    await s.write(repo, ".git/objects/ab/cdef");
    await s.settle();
    expect(s.refreshes()).toBe(0);

    await s.write(repo, ".git/HEAD");
    await s.settle();
    expect(s.refreshes()).toBe(1);
  });

  it("refreshes nothing once stopped, not even for a change already pending", async () => {
    const s = subject();
    const repo = s.repo("a");
    s.watcher.start(repo);
    await s.write(repo, "f");
    await wait(20);
    s.watcher.stop();
    await s.settle();
    expect(s.refreshes()).toBe(0);
  });

  it("says so, and watches nothing, when the repository cannot be watched", async () => {
    const s = subject();
    s.watcher.start(`${s.repo("a")}/no-such-folder`);
    expect(s.errors).toEqual([expect.stringContaining("no-such-folder")]);
    expect(await s.watcher.isWatching(`${s.repo("a")}/no-such-folder`)).toBe(false);
  });

  it("watches nothing once stopped", async () => {
    const s = subject();
    const repo = s.repo("a");
    s.watcher.start(repo);
    s.watcher.stop();
    expect(await s.watcher.isWatching(repo)).toBe(false);
  });

  it("watches its folder no longer once it went away, nor once it came back (#523)", async () => {
    const s = subject();
    const repo = s.repo("a");
    syncLooks.refused.add(repo);
    onTestFinished(() => {
      syncLooks.refused.clear();
      syncLooks.at.length = 0;
    });
    s.watcher.start(repo);
    expect(await s.watcher.isWatching(repo)).toBe(true);
    // The folder away — a disk taken out — and another back at its path: the
    // disk mounted again.
    const away = `${repo}-away`;
    fs.renameSync(repo, away);
    onTestFinished(() => rmrf(away));
    expect(await s.watcher.isWatching(repo)).toBe(false);
    fs.cpSync(away, repo, { recursive: true });
    expect(await s.watcher.isWatching(repo)).toBe(false);
    await s.settle();

    // Started again, it watches the folder there now.
    const before = s.refreshes();
    s.watcher.start(repo);
    expect(await s.watcher.isWatching(repo)).toBe(true);
    // Never once looked at on the main thread.
    expect(syncLooks.at).toEqual([]);
    await s.write(repo, "f");
    await s.settle();
    expect(s.refreshes()).toBeGreaterThan(before);
  });
});

/** A watcher whose look for the git dirs can be waited on: what it watches
 *  outside the folder is watched once that look has landed. */
function outsideSubject() {
  let refreshes = 0;
  const errors: string[] = [];
  let looked: Promise<WatchPath[]> = Promise.resolve([]);
  const look = findWatchPathsOutside({ gitPath: () => "git" });
  const watcher = createDesktopWatcher(() => refreshes++, {
    debounceMs: DEBOUNCE_MS,
    resumeGraceMs: RESUME_GRACE_MS,
    onError: (message) => errors.push(message),
    outside: (repo) => (looked = look(repo))
  });
  const made: string[] = [];
  // Stopped before its folders go: a folder watched on Windows is not let go.
  onTestFinished(() => {
    watcher.stop();
    made.forEach(rmrf);
  });
  return {
    watcher,
    errors,
    refreshes: () => refreshes,
    settle: () => wait(SETTLED_MS),
    /** A repository with a linked worktree beside it, and where git keeps
     *  each one's metadata. The worktree's `.git` is a file: its HEAD and
     *  reflog are in `<commonDir>/worktrees/<name>`, its branches in the
     *  common dir — none of it in the worktree's folder (#514). */
    linkedWorktree: async (name = "linked") => {
      const main = makeRepo();
      const beside = makeTempDir("ging-watch-wt-");
      made.push(main, beside);
      const worktree = toRepoPath(path.join(beside, name));
      git(["worktree", "add", "-q", "-b", name, worktree], main);
      const dirs = (await findGitDirs({ gitPath: "git", repoPath: worktree }))!;
      return { main, worktree, beside, ...dirs };
    },
    /** Started on `repo`, its git dirs found and watched. */
    start: async (repo: string) => {
      watcher.start(repo);
      await looked;
      await wait(100);
    },
    /** Write `file`, a while after whatever came before it. */
    put: async (file: string, text = String(Date.now())) => {
      await wait(100);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
  };
}

describe("the desktop Watcher on a linked worktree (#514)", () => {
  it("refreshes once when the worktree's own HEAD and reflog change, its files untouched", async () => {
    const s = outsideSubject();
    const wt = await s.linkedWorktree();
    await s.start(wt.worktree);

    // A checkout made outside GING, as git writes it: HEAD, then its reflog.
    await s.put(path.join(wt.gitDir, "HEAD"), "ref: refs/heads/main\n");
    fs.appendFileSync(path.join(wt.gitDir, "logs", "HEAD"), "checkout: moving to main\n");
    await s.settle();
    expect(s.refreshes()).toBe(1);

    // The reflog alone: a commit on a detached HEAD whose HEAD write was missed.
    fs.appendFileSync(path.join(wt.gitDir, "logs", "HEAD"), "commit: x\n");
    await s.settle();
    expect(s.refreshes()).toBe(2);
  });

  it("refreshes for a checkout and a commit made by git in the worktree", async () => {
    const s = outsideSubject();
    const wt = await s.linkedWorktree();
    await s.start(wt.worktree);

    await wait(100);
    git(["checkout", "-q", "--detach"], wt.worktree);
    await s.settle();
    expect(s.refreshes()).toBeGreaterThan(0);

    const before = s.refreshes();
    git(["commit", "-q", "--allow-empty", "-m", "outside"], wt.worktree);
    await s.settle();
    expect(s.refreshes()).toBeGreaterThan(before);
  });

  it("refreshes when another worktree moves a branch, loose or packed", async () => {
    const s = outsideSubject();
    const wt = await s.linkedWorktree();
    await s.start(wt.worktree);

    // In the main worktree, outside GING: refs/heads/main moves.
    await wait(100);
    git(["commit", "-q", "--allow-empty", "-m", "elsewhere"], wt.main);
    await s.settle();
    expect(s.refreshes()).toBeGreaterThan(0);

    let before = s.refreshes();
    await s.put(path.join(wt.commonDir, "refs", "heads", "topic", "deep"), "0".repeat(40));
    await s.settle();
    expect(s.refreshes()).toBe(before + 1);

    before = s.refreshes();
    await s.put(path.join(wt.commonDir, "packed-refs"), "# pack-refs with: peeled\n");
    await s.settle();
    expect(s.refreshes()).toBe(before + 1);
  });

  it("refreshes when a worktree is added or removed outside GING", async () => {
    const s = outsideSubject();
    const wt = await s.linkedWorktree();
    await s.start(wt.worktree);
    const other = toRepoPath(path.join(wt.beside, "other"));

    await wait(100);
    git(["worktree", "add", "-q", "-b", "other", other], wt.main);
    await s.settle();
    expect(s.refreshes()).toBeGreaterThan(0);

    const before = s.refreshes();
    git(["worktree", "remove", other], wt.main);
    await s.settle();
    expect(s.refreshes()).toBeGreaterThan(before);
  });

  it("ignores what git writes beside the files it watches there", async () => {
    const s = outsideSubject();
    const wt = await s.linkedWorktree();
    await s.start(wt.worktree);

    await s.put(path.join(wt.commonDir, "FETCH_HEAD"));
    await s.put(path.join(wt.gitDir, "logs", "ORIG_HEAD"));
    await s.put(path.join(wt.commonDir, "objects", "ab", "cdef"));
    await s.settle();
    expect(s.refreshes()).toBe(0);
  });

  it("watches the git dirs of the worktree it switched to, and no longer the one it left", async () => {
    const s = outsideSubject();
    const left = await s.linkedWorktree("left");
    const to = await s.linkedWorktree("to");
    await s.start(left.worktree);
    await s.start(to.worktree);

    await s.put(path.join(left.gitDir, "HEAD"), "ref: refs/heads/main\n");
    await s.put(path.join(left.commonDir, "refs", "heads", "left"), "0".repeat(40));
    await s.settle();
    expect(s.refreshes()).toBe(0);

    await s.put(path.join(to.gitDir, "HEAD"), "ref: refs/heads/main\n");
    await s.settle();
    expect(s.refreshes()).toBe(1);
  });

  it("watches nothing there once stopped, nor while muted", async () => {
    const s = outsideSubject();
    const wt = await s.linkedWorktree();
    await s.start(wt.worktree);

    s.watcher.mute();
    await s.put(path.join(wt.gitDir, "HEAD"), "ref: refs/heads/main\n");
    await s.settle();
    expect(s.refreshes()).toBe(0);
    s.watcher.unmute();
    await s.settle();

    s.watcher.stop();
    await s.put(path.join(wt.gitDir, "HEAD"), "ref: refs/heads/linked\n");
    await s.settle();
    expect(s.refreshes()).toBe(0);
  });
});

describe("the desktop Watcher when its folder is deleted (#515)", () => {
  /** The watcher on a real folder, its watch one the test drives. */
  function faked() {
    fakeWatches.fake = true;
    fakeWatches.made.length = 0;
    onTestFinished(() => {
      fakeWatches.fake = false;
      fakeWatches.made.length = 0;
    });
    const s = subject();
    const repo = s.repo("gone");
    s.watcher.start(repo);
    const [watch] = fakeWatches.made;
    expect(watch.folder).toBe(repo);
    return { ...s, repo, watch };
  }

  it("stops at the first event naming the folder itself once it is gone, and says so once", async () => {
    const s = faked();
    rmrf(s.repo);
    // As Windows sends it: rename events without end, named by the folder's
    // own absolute path.
    for (let i = 0; i < 1000; i++) s.watch.send("rename", s.repo.replace(/\//g, path.sep));
    await vi.waitFor(() => expect(s.watch.closed()).toBe(1));
    expect(s.errors).toEqual([expect.stringMatching(/the folder is not there/)]);
    expect(s.errors[0]).toContain(s.repo);
    expect(await s.watcher.isWatching(s.repo)).toBe(false);
    await s.settle();
    // Told once, so the Tab looks again and finds its folder gone (#454).
    expect(s.refreshes()).toBe(1);

    for (let i = 0; i < 1000; i++) s.watch.send("rename", s.repo);
    await s.settle();
    expect(s.errors).toHaveLength(1);
    expect(s.refreshes()).toBe(1);
    expect(s.watch.closed()).toBe(1);
  });

  it("stops at the first event of any kind once its folder is gone", async () => {
    const s = faked();
    rmrf(s.repo);
    s.watch.send("change", "f");
    await vi.waitFor(() => expect(s.watch.closed()).toBe(1));
    expect(s.errors).toEqual([expect.stringContaining(s.repo)]);
    s.watch.send("change", "f");
    s.watch.send("rename", null);
    await s.settle();
    expect(s.errors).toHaveLength(1);
    expect(s.refreshes()).toBe(1);
  });

  it("keeps watching while its folder is there, whatever names it", async () => {
    const s = faked();
    // An attribute of the folder itself changed, and files in it.
    s.watch.send("rename", s.repo);
    s.watch.send("change", path.basename(s.repo));
    s.watch.send("change", "f");
    s.watch.send("rename", "g");
    await s.settle();
    expect(s.watch.closed()).toBe(0);
    expect(s.errors).toEqual([]);
    expect(s.refreshes()).toBe(1);
    expect(await s.watcher.isWatching(s.repo)).toBe(true);
  });

  it("refreshes nothing when its folder goes while muted: GING's own command took it", async () => {
    const s = faked();
    s.watcher.mute();
    rmrf(s.repo);
    s.watch.send("rename", s.repo);
    await vi.waitFor(() => expect(s.watch.closed()).toBe(1));
    await s.settle();
    expect(s.errors).toHaveLength(1);
    expect(s.refreshes()).toBe(0);
  });
});

describe("the desktop Watcher when its folder is deleted, on this platform's own watch (#515)", () => {
  it("stops, and says so once", async () => {
    const s = subject();
    const repo = s.repo("deleted");
    fs.mkdirSync(path.join(repo, "sub"));
    fs.writeFileSync(path.join(repo, "sub", "a"), "a");
    s.watcher.start(repo);
    await wait(100);
    rmrf(repo);
    await vi.waitFor(() => expect(s.errors).toHaveLength(1), { timeout: 3000 });
    expect(s.errors[0]).toContain(repo);
    await s.settle();
    expect(s.errors).toHaveLength(1);
    expect(await s.watcher.isWatching(repo)).toBe(false);
  });
});
