import * as path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { findGitDirs, type WatchPath } from "@ging/core/backend/queries/gitDirs";
import { findWatchPathsOutside } from "@ging/core/extension/gitDirsOutside";
import { RepoFileWatcher } from "@ging/vscode/repoFileWatcher";

import { git, makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

type Handler = (uri: { fsPath: string }) => void;

/** The watchers VS Code was asked for: the repository's own (a glob string),
 *  and those of folders outside it (a `RelativePattern`), each with what it
 *  was told to call. */
const fsWatcher = vi.hoisted(() => ({
  handlers: {} as Record<string, Handler>,
  disposed: false,
  outside: [] as {
    base: string;
    glob: string;
    handlers: Record<string, Handler>;
    disposed: boolean;
  }[]
}));

vi.mock("vscode", () => {
  class RelativePattern {
    constructor(
      public baseUri: { fsPath: string },
      public pattern: string
    ) {}
  }
  return {
    RelativePattern,
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    Disposable: {
      from: (...all: { dispose(): void }[]) => ({ dispose: () => all.forEach((d) => d.dispose()) })
    },
    workspace: {
      createFileSystemWatcher: (pattern: string | RelativePattern) => {
        const handlers: Record<string, Handler> = {};
        const outside =
          typeof pattern === "string"
            ? null
            : { base: pattern.baseUri.fsPath, glob: pattern.pattern, handlers, disposed: false };
        if (outside === null) fsWatcher.handlers = handlers;
        else fsWatcher.outside.push(outside);
        const on = (kind: string) => (h: Handler) => {
          handlers[kind] = h;
          return { dispose: () => {} };
        };
        return {
          onDidCreate: on("create"),
          onDidChange: on("change"),
          onDidDelete: on("delete"),
          dispose: () => {
            if (outside === null) fsWatcher.disposed = true;
            else outside.disposed = true;
          }
        };
      }
    }
  };
});

/** Whether a `RelativePattern`'s glob names `file`, relative to its base:
 *  `**` anything under it, otherwise name by name, `*` any one name. */
function inGlob(glob: string, file: string): boolean {
  if (glob === "**") return true;
  const want = glob.split("/");
  const got = file.split(path.sep);
  return want.length === got.length && want.every((name, i) => name === "*" || name === got[i]);
}

/** VS Code reporting a change to `file`, outside the repository's folder, to
 *  every live watcher whose pattern names it. */
function changeOutside(file: string) {
  for (const w of fsWatcher.outside) {
    const relative = path.relative(w.base, file);
    if (w.disposed || relative.startsWith("..") || path.isAbsolute(relative)) continue;
    if (inGlob(w.glob, relative)) w.handlers.change({ fsPath: file });
  }
}

const made: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  fsWatcher.outside.length = 0;
  made.splice(0).forEach(rmrf);
});

describe("RepoFileWatcher", () => {
  it("debounces a change into one repoChangeCallback", () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    const watcher = new RepoFileWatcher(callback);
    watcher.start("/repo");
    fsWatcher.handlers.change({ fsPath: "/repo/src/a.ts" });
    fsWatcher.handlers.change({ fsPath: "/repo/src/b.ts" });
    vi.advanceTimersByTime(1000);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("stop() cancels the pending debounced refresh", () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    const watcher = new RepoFileWatcher(callback);
    watcher.start("/repo");
    fsWatcher.handlers.change({ fsPath: "/repo/src/a.ts" });
    // The owning panel disposes the watcher before the 750ms debounce fires;
    // the callback must not reach the now-disposed webview.
    watcher.stop();
    vi.advanceTimersByTime(1000);
    expect(callback).not.toHaveBeenCalled();
    expect(fsWatcher.disposed).toBe(true);
  });

  it("says since when it watches the repo it was started on, until stopped (#625)", () => {
    const watcher = new RepoFileWatcher(vi.fn());
    expect(watcher.watchedSince("/repo")).toBeNull();
    const before = performance.now();
    watcher.start("/repo");
    const since = watcher.watchedSince("/repo")!;
    expect(since).toBeGreaterThanOrEqual(before);
    expect(since).toBeLessThanOrEqual(performance.now());
    expect(watcher.watchedSince("/other")).toBeNull();
    watcher.stop();
    expect(watcher.watchedSince("/repo")).toBeNull();
  });

  it("says it watches the repo it was started on, until stopped (#523)", async () => {
    const watcher = new RepoFileWatcher(vi.fn());
    expect(await watcher.isWatching("/repo")).toBe(false);
    watcher.start("/repo");
    expect(await watcher.isWatching("/repo")).toBe(true);
    expect(await watcher.isWatching("/other")).toBe(false);
    watcher.stop();
    expect(await watcher.isWatching("/repo")).toBe(false);
  });
});

describe("RepoFileWatcher on a linked worktree (#625)", () => {
  /** A repository with a branch `side`, a linked worktree `linked` beside it
   *  — the one opened — and another one, `other`; and where git keeps their
   *  metadata, none of it in the opened worktree's folder. */
  async function linkedWorktrees() {
    const main = makeRepo();
    const beside = makeTempDir("ging-vscode-wt-");
    made.push(main, beside);
    git(["branch", "side"], main);
    const linked = toRepoPath(path.join(beside, "linked"));
    const other = toRepoPath(path.join(beside, "other"));
    git(["worktree", "add", "-q", "-b", "linked", linked], main);
    git(["worktree", "add", "-q", "-b", "other", other], main);
    const dirs = (await findGitDirs({ gitPath: "git", repoPath: linked }))!;
    return { linked, other, commonDir: dirs.commonDir };
  }

  /** Started on `repo`, with its git dirs outside its folder found and
   *  watched. */
  async function started(callback: () => void, repo: string) {
    let looked: Promise<WatchPath[]> = Promise.resolve([]);
    const look = findWatchPathsOutside({ gitPath: () => "git" });
    const watcher = new RepoFileWatcher(callback, { outside: (r) => (looked = look(r)) });
    watcher.start(repo);
    await looked;
    await new Promise((resolve) => setImmediate(resolve));
    return watcher;
  }

  it("refreshes when another worktree switches branch, and not for its index or reflog", async () => {
    const wt = await linkedWorktrees();
    const callback = vi.fn();
    const watcher = await started(callback, wt.linked);
    vi.useFakeTimers();

    // In the other worktree, outside GING: git writes only that worktree's
    // HEAD, reflog and index, in the common dir's `worktrees/other`.
    git(["switch", "-q", "side"], wt.other);
    const otherGitDir = path.join(wt.commonDir, "worktrees", "other");
    changeOutside(path.join(otherGitDir, "HEAD"));
    vi.advanceTimersByTime(1000);
    expect(callback).toHaveBeenCalledTimes(1);

    changeOutside(path.join(otherGitDir, "index"));
    changeOutside(path.join(otherGitDir, "logs", "HEAD"));
    vi.advanceTimersByTime(1000);
    expect(callback).toHaveBeenCalledTimes(1);
    watcher.stop();
  });

  it("refreshes when a worktree comes or goes", async () => {
    const wt = await linkedWorktrees();
    const callback = vi.fn();
    const watcher = await started(callback, wt.linked);
    vi.useFakeTimers();

    changeOutside(path.join(wt.commonDir, "worktrees", "another"));
    vi.advanceTimersByTime(1000);
    expect(callback).toHaveBeenCalledTimes(1);
    watcher.stop();
  });

  it("watches nothing outside once stopped, nor while muted", async () => {
    const wt = await linkedWorktrees();
    const callback = vi.fn();
    const watcher = await started(callback, wt.linked);
    vi.useFakeTimers();
    const otherHead = path.join(wt.commonDir, "worktrees", "other", "HEAD");

    watcher.mute();
    changeOutside(otherHead);
    vi.advanceTimersByTime(1000);
    expect(callback).not.toHaveBeenCalled();
    watcher.unmute();
    vi.advanceTimersByTime(2000);

    watcher.stop();
    changeOutside(otherHead);
    vi.advanceTimersByTime(1000);
    expect(callback).not.toHaveBeenCalled();
  });

  it("watches nothing of a worktree it left before git said where its git dirs are", async () => {
    const wt = await linkedWorktrees();
    const callback = vi.fn();
    let answer!: (paths: WatchPath[]) => void;
    const watcher = new RepoFileWatcher(callback, {
      outside: () => new Promise<WatchPath[]>((resolve) => (answer = resolve))
    });
    watcher.start(wt.linked);
    watcher.stop();
    answer(await findWatchPathsOutside({ gitPath: () => "git" })(wt.linked));
    await new Promise((resolve) => setImmediate(resolve));
    expect(fsWatcher.outside).toEqual([]);
  });
});
