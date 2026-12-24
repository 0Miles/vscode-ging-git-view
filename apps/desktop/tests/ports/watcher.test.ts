import * as cp from "node:child_process";
import { EventEmitter, once } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { findGitDirs, type WatchPath } from "@ging/core/backend/queries/gitDirs";
import { findWatchPathsOutside } from "@ging/core/extension/gitDirsOutside";
import {
  createDesktopWatcher,
  type DesktopWatcherOptions,
  type WatcherDisk
} from "@ging/desktop/ports/watcher";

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
  }[],
  /** Every folder a watch was asked for, faked or not. */
  asked: [] as string[]
}));
/** While `hold` is set, every `fs.promises.stat` answers what it found only
 *  once `hold` settles: a look the watcher began before a folder went away,
 *  answered after (#515 review F1). */
const statHold = vi.hoisted(() => ({ hold: null as Promise<void> | null }));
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
    fakeWatches.asked.push(String(folder));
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
  const promises = {
    ...actual.promises,
    stat: (async (...args: unknown[]) => {
      const found = (actual.promises.stat as (...a: unknown[]) => Promise<unknown>)(...args).then(
        (stat) => ({ stat }),
        (error: unknown) => ({ error })
      );
      const hold = statHold.hold;
      if (hold !== null) await hold;
      const answer = await found;
      if ("error" in answer) throw answer.error;
      return answer.stat;
    }) as typeof actual.promises.stat
  };
  return {
    ...actual,
    statSync,
    watch,
    promises,
    default: { ...actual, statSync, watch, promises }
  };
});

// The real watcher on real folders, with its two delays shortened so the
// suite does not wait out the production ones.
const DEBOUNCE_MS = 50;
const RESUME_GRACE_MS = 300;
/** Long enough for the file system's events to have arrived, and for whatever
 *  they started to have finished. */
const SETTLED_MS = RESUME_GRACE_MS + DEBOUNCE_MS + 300;

/** Run in a child of its own by `quiet`: watch the folder it is given, write
 *  a new file in it until one is heard, then one more, and wait to hear that
 *  one. The files stay: removing one is an event too. */
const QUIET_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const dir = process.argv[1];
let n = 0;
const write = (name) => fs.writeFileSync(path.join(dir, name), "");
const writing = setInterval(() => write(".ging-quiet-" + ++n), 20);
const done = () => { watcher.close(); clearInterval(writing); process.exit(0); };
const watcher = fs.watch(dir, (_event, f) => {
  if (f === ".ging-quiet-end") return done();
  if (n === -1 || !String(f).startsWith(".ging-quiet-")) return;
  clearInterval(writing);
  n = -1;
  write(".ging-quiet-end");
});
write(".ging-quiet-" + ++n);
setTimeout(done, 5000);
`;

/**
 * Wait until the file system has reported, to anyone, everything done in
 * `folder` so far (#602). On macOS `fs.watch` is FSEvents, which can hand a
 * watch started just now the events of a folder made just before it: the
 * folder's own making turned into a refresh no change had caused. A watch
 * started after this hears none of them: FSEvents reports in order, and a
 * watch starts after the last event reported. Elsewhere a watch hears only
 * what comes after it, and this does nothing.
 */
function quiet(folder: string): void {
  if (process.platform !== "darwin") return;
  cp.spawnSync(process.execPath, ["-e", QUIET_SCRIPT, folder], { timeout: 10_000 });
}

/** Hold the watcher's timers for the rest of the test: they run only as the
 *  test advances them. */
function holdTimers(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

/**
 * Wait until every change made so far has been heard, and the debounce after
 * it is over. A test that counts the refreshes exactly calls `holdTimers`
 * first, and the debounce then begins only once everything has been heard: a
 * platform may hand over one burst in parts, and the time between them is not
 * the watcher's to decide. On macOS libuv asks FSEvents for a latency of
 * 50 ms, so the rest of a burst, even the second event of one written file,
 * can come 50 ms after its first: as long as `DEBOUNCE_MS`, whose timer ran
 * out just before it, or just after (#792).
 */
async function settle(): Promise<void> {
  await wait(SETTLED_MS);
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
}

function subject(more: Pick<DesktopWatcherOptions, "disk"> = {}) {
  let refreshes = 0;
  const errors: string[] = [];
  const watcher = createDesktopWatcher(() => refreshes++, {
    debounceMs: DEBOUNCE_MS,
    resumeGraceMs: RESUME_GRACE_MS,
    onError: (message) => errors.push(message),
    ...more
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
      if (!folders.has(name)) {
        const folder = toRepoPath(makeTempDir(`ging-watch-${name}-`));
        quiet(folder);
        folders.set(name, folder);
      }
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
    settle,
    refreshes: () => refreshes
  };
}

describeWatcherContract("the desktop Watcher", () => {
  const s = subject();
  return { ...s, change: (repo) => s.write(repo, "f") };
});

describe("the desktop Watcher", () => {
  it("refreshes once for a burst of changes", async () => {
    holdTimers();
    const s = subject();
    const repo = s.repo("a");
    s.watcher.start(repo);
    await s.write(repo, "a");
    fs.writeFileSync(path.join(repo, "b"), "b");
    fs.writeFileSync(path.join(repo, "c"), "c");
    await s.settle();
    expect(s.refreshes()).toBe(1);
  });

  it("refreshes only once its files have been quiet for the whole debounce", async () => {
    fakeWatches.fake = true;
    fakeWatches.made.length = 0;
    onTestFinished(() => {
      fakeWatches.fake = false;
      fakeWatches.made.length = 0;
    });
    const s = subject();
    s.watcher.start(s.repo("a"));
    await vi.waitFor(() => expect(fakeWatches.made).toHaveLength(1));
    const [watch] = fakeWatches.made;
    holdTimers();

    watch.send("change", "a");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
    watch.send("change", "b");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
    expect(s.refreshes()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.refreshes()).toBe(1);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(s.refreshes()).toBe(1);
  });

  it("ignores what git writes that changes nothing the graph shows", async () => {
    holdTimers();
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
    expect(await s.watcher.isWatching(`${s.repo("a")}/no-such-folder`)).toBe(false);
    expect(s.errors).toEqual([expect.stringContaining("no-such-folder")]);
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
  /** The repository its git dirs were last asked for. */
  let lookedFor: string | null = null;
  const look = findWatchPathsOutside({ gitPath: () => "git" });
  const watcher = createDesktopWatcher(() => refreshes++, {
    debounceMs: DEBOUNCE_MS,
    resumeGraceMs: RESUME_GRACE_MS,
    onError: (message) => errors.push(message),
    outside: (repo) => {
      lookedFor = repo;
      return (looked = look(repo));
    }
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
    settle,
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
    /** Started on `repo`, its git dirs found and watched: asked for once
     *  its folder has been looked at and watched (#621). */
    start: async (repo: string) => {
      watcher.start(repo);
      await vi.waitFor(() => expect(lookedFor).toBe(repo));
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
    holdTimers();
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
    holdTimers();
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

  it("refreshes when another worktree switches branch, and not for that worktree's index or reflog (#625)", async () => {
    const s = outsideSubject();
    const wt = await s.linkedWorktree();
    git(["branch", "side"], wt.main);
    const other = toRepoPath(path.join(wt.beside, "other"));
    git(["worktree", "add", "-q", "-b", "other", other], wt.main);
    await s.start(wt.worktree);

    // In the other worktree, outside GING: it writes only its own HEAD,
    // reflog and index, in `<commonDir>/worktrees/other`.
    await wait(100);
    git(["switch", "-q", "side"], other);
    await s.settle();
    expect(s.refreshes()).toBeGreaterThan(0);

    const before = s.refreshes();
    const otherGitDir = path.join(wt.commonDir, "worktrees", "other");
    await s.put(path.join(otherGitDir, "index"));
    await s.put(path.join(otherGitDir, "logs", "HEAD"));
    await s.settle();
    expect(s.refreshes()).toBe(before);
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
    holdTimers();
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

  it.each(["stop", "start another"] as const)(
    "watches nothing of a worktree it was left by %s before git said where its git dirs are (review F3)",
    async (leave) => {
      let refreshes = 0;
      const asks: { repo: string; answer: (paths: WatchPath[]) => void }[] = [];
      const watcher = createDesktopWatcher(() => refreshes++, {
        debounceMs: DEBOUNCE_MS,
        resumeGraceMs: RESUME_GRACE_MS,
        outside: (repo) => new Promise<WatchPath[]>((answer) => asks.push({ repo, answer }))
      });
      onTestFinished(() => watcher.stop());
      const s = outsideSubject();
      const left = await s.linkedWorktree("left");

      // Its folder looked at and watched first (#621): git asked for its git
      // dirs only then.
      watcher.start(left.worktree);
      await vi.waitFor(() => expect(asks).toHaveLength(1));
      if (leave === "stop") watcher.stop();
      else {
        watcher.start((await s.linkedWorktree("other")).worktree);
        await vi.waitFor(() => expect(asks).toHaveLength(2));
      }
      fakeWatches.asked.length = 0;
      // Git answers for the worktree left only now.
      asks[0].answer(await findWatchPathsOutside({ gitPath: () => "git" })(left.worktree));
      await wait(100);

      // Nothing of it watched: none of its git dirs' folders asked for.
      expect(fakeWatches.asked, leave).toEqual([]);
      await s.put(path.join(left.gitDir, "HEAD"), "ref: refs/heads/main\n");
      await s.settle();
      expect(refreshes, leave).toBe(0);
    }
  );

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
  /** The watcher on a real folder, its watch one the test drives, once its
   *  folder has been looked at and the watch made (#621). */
  async function faked() {
    fakeWatches.fake = true;
    fakeWatches.made.length = 0;
    onTestFinished(() => {
      fakeWatches.fake = false;
      fakeWatches.made.length = 0;
    });
    const s = subject();
    const repo = s.repo("gone");
    s.watcher.start(repo);
    await vi.waitFor(() => expect(fakeWatches.made).toHaveLength(1));
    const [watch] = fakeWatches.made;
    expect(watch.folder).toBe(repo);
    return { ...s, repo, watch };
  }

  it("stops when its folder's own event comes while a look begun for an earlier one is under way (review F1)", async () => {
    const s = await faked();
    const gate = new EventEmitter();
    statHold.hold = once(gate, "open").then(() => {});
    onTestFinished(() => {
      statHold.hold = null;
    });
    // A file in it changed: a look begins, and finds the folder there...
    s.watch.send("change", "f");
    await wait(50);
    // ...but answers only after the folder went, its own event come meanwhile,
    // as Linux sends an `rm -rf` of it.
    rmrf(s.repo);
    s.watch.send("rename", "");
    statHold.hold = null;
    gate.emit("open");
    await vi.waitFor(() => expect(s.watch.closed()).toBe(1));
    expect(s.errors).toEqual([`Stopped watching ${s.repo}: the folder is not there any more`]);
    await s.settle();
    expect(s.errors).toHaveLength(1);
  });

  it("closes a watch outside its folder whose folder is gone, says so once, and keeps the Tab's (review F2)", async () => {
    fakeWatches.fake = true;
    fakeWatches.made.length = 0;
    onTestFinished(() => {
      fakeWatches.fake = false;
      fakeWatches.made.length = 0;
    });
    const s = subject();
    const repo = s.repo("linked");
    // The main clone's branches, elsewhere: the main clone deleted under it.
    const heads = path.join(s.repo("main"), "refs", "heads");
    fs.mkdirSync(heads, { recursive: true });
    let refreshes = 0;
    const errors: string[] = [];
    const watcher = createDesktopWatcher(() => refreshes++, {
      debounceMs: DEBOUNCE_MS,
      resumeGraceMs: RESUME_GRACE_MS,
      onError: (message) => errors.push(message),
      outside: async () => [{ base: heads, glob: "**" }]
    });
    onTestFinished(() => watcher.stop());
    watcher.start(repo);
    await vi.waitFor(() => expect(fakeWatches.made.map((w) => w.folder)).toContain(heads));
    const [root, branches] = fakeWatches.made;

    rmrf(heads);
    for (let i = 0; i < 1000; i++) branches.send("rename", heads);
    await vi.waitFor(() => expect(branches.closed()).toBe(1));
    await vi.waitFor(() =>
      expect(errors).toEqual([`Stopped watching ${heads}: the folder is not there any more`])
    );
    await s.settle();
    const after = refreshes;

    for (let i = 0; i < 1000; i++) branches.send("rename", heads);
    await s.settle();
    expect(refreshes).toBe(after);
    expect(errors).toHaveLength(1);
    expect(branches.closed()).toBe(1);
    // The Tab's own folder is still there, and still watched.
    expect(root.closed()).toBe(0);
    expect(await watcher.isWatching(repo)).toBe(true);
    root.send("change", "f");
    await s.settle();
    expect(refreshes).toBe(after + 1);
  });

  it("says once that the worktrees folder is gone, though two globs are watched in it (#625 review F3)", async () => {
    fakeWatches.fake = true;
    fakeWatches.made.length = 0;
    onTestFinished(() => {
      fakeWatches.fake = false;
      fakeWatches.made.length = 0;
    });
    const s = subject();
    const repo = s.repo("linked");
    // The main clone's worktrees, elsewhere, as core asks for them.
    const worktrees = path.join(s.repo("main"), "worktrees");
    fs.mkdirSync(path.join(worktrees, "other"), { recursive: true });
    const errors: string[] = [];
    const watcher = createDesktopWatcher(() => {}, {
      debounceMs: DEBOUNCE_MS,
      resumeGraceMs: RESUME_GRACE_MS,
      onError: (message) => errors.push(message),
      outside: async () => [
        { base: worktrees, glob: "*" },
        { base: worktrees, glob: "*/HEAD" }
      ]
    });
    onTestFinished(() => watcher.stop());
    watcher.start(repo);
    await vi.waitFor(() => expect(fakeWatches.made.map((w) => w.folder)).toContain(worktrees));
    await wait(50);

    rmrf(worktrees);
    for (const watch of fakeWatches.made.filter((w) => w.folder === worktrees)) {
      watch.send("rename", "other");
    }
    await vi.waitFor(() => expect(errors).toHaveLength(1));
    await s.settle();
    expect(errors).toEqual([`Stopped watching ${worktrees}: the folder is not there any more`]);
  });

  it.each(["heard by the outside watches only", "heard by the Tab's watch last"] as const)(
    "says one line when the Tab's folder goes with the folders outside it, %s (review F4)",
    async (heard) => {
      fakeWatches.fake = true;
      fakeWatches.made.length = 0;
      onTestFinished(() => {
        fakeWatches.fake = false;
        fakeWatches.made.length = 0;
      });
      const s = subject();
      // A linked worktree kept inside its main clone (`main/.wt/x`), the main
      // clone deleted whole: its git dirs and the Tab's folder go together.
      const main = s.repo("main");
      const repo = path.join(main, ".wt", "x");
      const gitDir = path.join(main, ".git", "worktrees", "x");
      const heads = path.join(main, ".git", "refs", "heads");
      for (const folder of [repo, path.join(gitDir, "logs"), heads]) {
        fs.mkdirSync(folder, { recursive: true });
      }
      let refreshes = 0;
      const errors: string[] = [];
      const watcher = createDesktopWatcher(() => refreshes++, {
        debounceMs: DEBOUNCE_MS,
        resumeGraceMs: RESUME_GRACE_MS,
        onError: (message) => errors.push(message),
        outside: async () => [
          { base: gitDir, glob: "HEAD" },
          { base: path.join(gitDir, "logs"), glob: "HEAD" },
          { base: heads, glob: "**" }
        ]
      });
      onTestFinished(() => watcher.stop());
      watcher.start(repo);
      await vi.waitFor(() => expect(fakeWatches.made).toHaveLength(4));
      const [root, ...outsideWatches] = fakeWatches.made;
      await wait(50);

      // The git dirs go first, the Tab's folder after them.
      rmrf(path.join(main, ".git"));
      for (const w of outsideWatches) w.send("rename", "");
      await wait(5);
      rmrf(main);
      if (heard === "heard by the Tab's watch last") root.send("rename", "");
      await s.settle();

      expect(errors).toEqual([`Stopped watching ${repo}: the folder is not there any more`]);
      expect(root.closed()).toBe(1);
      for (const w of outsideWatches) expect(w.closed()).toBe(1);
      expect(await watcher.isWatching(repo)).toBe(false);
      // The Tab is told, to find its folder gone (#454).
      expect(refreshes).toBeGreaterThanOrEqual(1);
    }
  );

  it("stops at the first event naming the folder itself once it is gone, and says so once", async () => {
    const s = await faked();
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
    const s = await faked();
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
    const s = await faked();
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
    const s = await faked();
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

/** The disk as it is until `hang` is called, and from then on a stat that
 *  never answers, as on a hard-mounted share gone away (#621); how many of
 *  those each folder was asked for. */
function hangingDisk() {
  let hanging = false;
  const unanswered = new Map<string, number>();
  const disk: WatcherDisk = {
    stat: (folder, options) => {
      if (!hanging) return fs.promises.stat(folder, options);
      unanswered.set(folder, (unanswered.get(folder) ?? 0) + 1);
      return new Promise(() => {});
    }
  };
  return {
    disk,
    hang: () => {
      hanging = true;
    },
    unanswered: (folder: string) => unanswered.get(folder) ?? 0
  };
}

describe("the desktop Watcher on a folder that does not answer (#621)", () => {
  /** Its watches the test's own, every `fs.watch` asked for recorded in
   *  `fakeWatches.asked`. */
  function onAShare() {
    fakeWatches.fake = true;
    fakeWatches.made.length = 0;
    fakeWatches.asked.length = 0;
    onTestFinished(() => {
      fakeWatches.fake = false;
      fakeWatches.made.length = 0;
      fakeWatches.asked.length = 0;
    });
    const share = hangingDisk();
    const s = subject({ disk: share.disk });
    return { ...s, ...share };
  }

  it("has one look at its folder under way however often it is asked and heard, and says in time it is not watching", async () => {
    const s = onAShare();
    const repo = s.repo("share");
    s.watcher.start(repo);
    await vi.waitFor(() => expect(fakeWatches.made).toHaveLength(1));
    const [watch] = fakeWatches.made;
    holdTimers();
    s.hang();

    const answers: boolean[] = [];
    for (let i = 0; i < 5; i++) {
      void s.watcher.isWatching(repo).then((answer) => answers.push(answer));
      watch.send("change", "f");
      watch.send("rename", repo);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(s.unanswered(repo)).toBe(1);

    await vi.advanceTimersByTimeAsync(14_999);
    expect(answers).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(answers).toEqual([false, false, false, false, false]);

    // Asked and heard again once it has said so: still the one look.
    void s.watcher.isWatching(repo).then((answer) => answers.push(answer));
    watch.send("change", "f");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(answers).toHaveLength(6);
    expect(answers[5]).toBe(false);
    expect(s.unanswered(repo)).toBe(1);
  });

  it("does not watch a folder until a look at it answers, and says so once that look is late", async () => {
    const s = onAShare();
    const repo = s.repo("share");
    holdTimers();
    s.hang();

    s.watcher.start(repo);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fakeWatches.asked).toEqual([]);
    expect(s.errors).toEqual([`Cannot watch ${repo}: its folder did not answer in time`]);

    // Started again, as the graph's next reload does: no watch, no other look.
    s.watcher.start(repo);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fakeWatches.asked).toEqual([]);
    expect(s.unanswered(repo)).toBe(1);
  });

  it("watches anew, on the graph's reload, only a folder that answers", async () => {
    const s = onAShare();
    const repo = s.repo("share");
    s.watcher.start(repo);
    await vi.waitFor(() => expect(fakeWatches.asked).toEqual([repo]));
    holdTimers();
    s.hang();

    // As `selectRepo` does on every reload of the graph (#523).
    const reload = async () => {
      if (!(await s.watcher.isWatching(repo))) s.watcher.start(repo);
    };
    const reloaded = reload();
    await vi.advanceTimersByTimeAsync(15_000);
    await reloaded;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fakeWatches.asked).toEqual([repo]);
    expect(s.unanswered(repo)).toBe(1);
  });
});
