import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  type WorktreeActivity,
  worktreeActivity
} from "@ging/core/backend/queries/worktreeActivity";
import { identifyRepository, loadWorktreeActivity } from "@ging/core/extension/repoWorktrees";
import { createRecentChanges, openIfListed } from "@ging/desktop/recentChanges";
import { createScanDirectories, searchScanDirectory } from "@ging/desktop/scanDirectories";
import type { WorktreeEntry } from "@ging/shared/backend/types";
import type { RecentChangeEntry, RecentRepoEntry } from "@ging/webview/desktop/welcome/protocol";

import {
  dateLastReflogEntry,
  git,
  makeRepo,
  makeTempDir,
  out,
  rmrf,
  toRepoPath
} from "@ging/core/tests/helpers";

// The recent changes (#763): the worktrees of the repositories on the
// recently opened list, and of those in the scan directories (#765), by when
// each last changed.

type Deps = Parameters<typeof createRecentChanges>[0];

const listed = (
  folder: string,
  more: Partial<Omit<RecentRepoEntry, "path">> = {}
): RecentRepoEntry => ({
  path: folder,
  name: path.posix.basename(folder),
  missing: false,
  ...more
});

const worktree = (folder: string, more: Partial<WorktreeEntry> = {}): WorktreeEntry => ({
  path: folder,
  head: "0123456789abcdef0123456789abcdef01234567",
  branch: path.posix.basename(folder),
  detached: false,
  bare: false,
  locked: false,
  lockedReason: null,
  prunable: false,
  prunableReason: null,
  ...more
});

/** What git says of a repository with these worktrees, the main one first. */
const identified = (worktrees: WorktreeEntry[]) => ({
  key: `${worktrees[0]?.path}/.git`,
  main: worktrees[0]?.path ?? null,
  worktrees
});

/** Recent changes over `repos` (the list, which a test may change), each
 *  repository's worktrees and each worktree's time as given. */
function setUp(
  repos: RecentRepoEntry[],
  worktrees: Record<string, WorktreeEntry[]>,
  changedAt: Record<string, number | null> = {},
  more: Partial<Deps> = {}
) {
  const onChange = vi.fn<() => void>();
  /** The time it is, moved on by hand. */
  const clock = { now: 1_000_000 };
  const changes = createRecentChanges({
    recent: { list: () => repos },
    scanned: { list: () => [], repos: () => [], pending: () => false, answers: () => true },
    identify: async (folder) =>
      worktrees[folder] === undefined ? null : identified(worktrees[folder]),
    activity: async (folder) => ({ changedAt: changedAt[folder] ?? null, dirty: false }),
    isUsable: async () => true,
    now: () => clock.now,
    onChange,
    ...more
  });
  onTestFinished(() => changes.dispose());
  /** Work the whole list out, long after the last time, and wait until it is
   *  told. */
  const checked = async () => {
    const told = onChange.mock.calls.length;
    clock.now += 60_000;
    changes.check();
    await expect.poll(() => onChange.mock.calls.length).toBeGreaterThan(told);
    return changes.list();
  };
  return { changes, checked, clock, onChange };
}

const hoursAgo = (hours: number) => Date.now() - hours * 3_600_000;

/** Let whatever can go on without anything more do so. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 10));

/** Move the timers by hand till the test ends; `turns` is `settled` then. */
function fakeTimers(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
}
const { setImmediate: soon } = globalThis;
const turns = async (left = 20): Promise<void> => {
  if (left === 0) return;
  await new Promise((resolve) => soon(resolve));
  await turns(left - 1);
};

const paths = (list: RecentChangeEntry[] | null) => list?.map((entry) => entry.path);

const named = (list: RecentChangeEntry[] | null) =>
  list?.map((entry) => [entry.path, entry.repo, entry.name]);

describe("createRecentChanges", () => {
  it("lists every worktree of every repository, the one changed last first", async () => {
    const { checked } = setUp(
      [listed("/r/app", { name: "My App" }), listed("/r/lib")],
      {
        "/r/app": [worktree("/r/app", { branch: "main" }), worktree("/r/app-fix")],
        "/r/lib": [worktree("/r/lib", { branch: "trunk" })]
      },
      { "/r/app": 100, "/r/app-fix": 300, "/r/lib": 200 }
    );

    expect(await checked()).toEqual([
      {
        path: "/r/app-fix",
        repo: "/r/app",
        name: "My App",
        branch: "app-fix",
        changedAt: 300,
        dirty: false
      },
      {
        path: "/r/lib",
        repo: "/r/lib",
        name: "lib",
        branch: "trunk",
        changedAt: 200,
        dirty: false
      },
      {
        path: "/r/app",
        repo: "/r/app",
        name: "My App",
        branch: "main",
        changedAt: 100,
        dirty: false
      }
    ]);
  });

  it("puts a worktree nothing tells of last, and keeps the recent list's order, then git's, between equals", async () => {
    const { checked } = setUp(
      [listed("/r/z"), listed("/r/a")],
      {
        "/r/z": [worktree("/r/z"), worktree("/r/z-new"), worktree("/r/z-2")],
        "/r/a": [worktree("/r/a"), worktree("/r/a-new"), worktree("/r/a-1970")]
      },
      {
        "/r/z": 100,
        "/r/z-new": null,
        "/r/z-2": 100,
        "/r/a": 100,
        "/r/a-new": null,
        "/r/a-1970": 0
      }
    );

    expect(paths(await checked())).toEqual([
      "/r/z",
      "/r/z-2",
      "/r/a",
      "/r/a-1970",
      "/r/z-new",
      "/r/a-new"
    ]);
  });

  it("names a detached HEAD by its short hash, and says which have changes", async () => {
    const { checked } = setUp(
      [listed("/r/app")],
      { "/r/app": [worktree("/r/app", { branch: null, detached: true })] },
      {},
      { activity: async () => ({ changedAt: 5, dirty: true }) }
    );

    expect(await checked()).toEqual([
      expect.objectContaining({ branch: "01234567", dirty: true, changedAt: 5 })
    ]);
  });

  it("leaves out a bare or prunable worktree, and one whose folder is not there", async () => {
    const { checked } = setUp(
      [listed("/r/app")],
      {
        "/r/app": [
          worktree("/r/app.git", { bare: true, branch: null, head: null }),
          worktree("/r/pruned", { prunable: true }),
          worktree("/r/unmounted", { locked: true }),
          worktree("/r/app")
        ]
      },
      {},
      { isUsable: async (folder) => folder !== "/r/unmounted" }
    );

    expect(paths(await checked())).toEqual(["/r/app"]);
  });

  it("leaves out a repository whose folder is not there, without asking git, and one git cannot say anything of", async () => {
    const identify = vi.fn<Deps["identify"]>(async (folder) =>
      folder === "/r/app" ? identified([worktree("/r/app")]) : null
    );
    const { checked } = setUp(
      [listed("/r/gone", { missing: true }), listed("/r/broken"), listed("/r/app")],
      {},
      {},
      { identify }
    );

    expect(paths(await checked())).toEqual(["/r/app"]);
    expect(identify.mock.calls).toEqual([["/r/broken"], ["/r/app"]]);
  });

  it("lists a worktree once, though two entries of the recent list have it", async () => {
    const both = [worktree("/r/a"), worktree("/r/b")];
    const { checked } = setUp([listed("/r/a"), listed("/r/b")], { "/r/a": both, "/r/b": both });

    expect((await checked())?.map(({ path: at, repo }) => [at, repo])).toEqual([
      ["/r/a", "/r/a"],
      ["/r/b", "/r/a"]
    ]);
  });

  it("is still working it out until it has been once, then keeps the last while it works it out again", async () => {
    const times: Record<string, number> = { "/r/app": 1, "/r/app-fix": 2 };
    const { changes, checked } = setUp(
      [listed("/r/app")],
      { "/r/app": [worktree("/r/app"), worktree("/r/app-fix")] },
      times
    );
    expect(changes.list()).toBeNull();
    expect(paths(await checked())).toEqual(["/r/app-fix", "/r/app"]);

    times["/r/app"] = 3;
    changes.check();
    expect(paths(changes.list())).toEqual(["/r/app-fix", "/r/app"]);
    expect(paths(await checked())).toEqual(["/r/app", "/r/app-fix"]);
  });

  it("keeps a repository's worktrees as they were while they are worked out again (#764)", async () => {
    const answers: ((activity: WorktreeActivity) => void)[] = [];
    const { changes, clock, onChange } = setUp(
      [listed("/r/app")],
      { "/r/app": [worktree("/r/app")] },
      {},
      { activity: () => new Promise((resolve) => void answers.push(resolve)) }
    );
    changes.check();
    await expect.poll(() => answers.length).toBe(1);
    answers[0]({ changedAt: 1, dirty: false });
    await expect.poll(() => onChange.mock.calls.length).toBe(1);

    clock.now += 60_000;
    changes.check();
    await expect.poll(() => answers.length).toBe(2);
    expect(changes.list()).toEqual([expect.objectContaining({ path: "/r/app", changedAt: 1 })]);

    answers[1]({ changedAt: 2, dirty: true });
    await expect.poll(() => onChange.mock.calls.length).toBe(2);
    expect(changes.list()).toEqual([expect.objectContaining({ changedAt: 2, dirty: true })]);
  });

  it("drops a repository taken off the recent list, or found gone, before it is worked out again", async () => {
    const repos = [listed("/r/app"), listed("/r/lib"), listed("/r/doc")];
    const { changes, checked } = setUp(repos, {
      "/r/app": [worktree("/r/app")],
      "/r/lib": [worktree("/r/lib")],
      "/r/doc": [worktree("/r/doc")]
    });
    await checked();

    repos.splice(0, 2, listed("/r/lib", { missing: true }));
    expect(paths(changes.list())).toEqual(["/r/doc"]);
  });

  it("names a repository as the recent list does now, renamed since it was worked out", async () => {
    const repos = [listed("/r/app")];
    const { changes, checked } = setUp(repos, { "/r/app": [worktree("/r/app")] });
    await checked();

    repos[0] = listed("/r/app", { name: "My App" });
    expect(changes.list()).toEqual([expect.objectContaining({ name: "My App" })]);
  });

  it("works nothing out again within 30 seconds of the last time, and does after (#764)", async () => {
    const activity = vi.fn<Deps["activity"]>(async () => ({ changedAt: 1, dirty: false }));
    const { changes, checked, clock, onChange } = setUp(
      [listed("/r/app")],
      { "/r/app": [worktree("/r/app")] },
      {},
      { activity }
    );
    await checked();
    expect(activity).toHaveBeenCalledTimes(1);

    changes.check();
    await settled();
    clock.now += 29_999;
    changes.check();
    changes.check();
    await settled();
    expect(activity).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);

    clock.now += 1;
    changes.check();
    await expect.poll(() => onChange.mock.calls.length).toBe(2);
    expect(activity).toHaveBeenCalledTimes(2);
  });

  it("works a repository new on the list out at once, and it alone (#764)", async () => {
    const repos = [listed("/r/app")];
    const identify = vi.fn<Deps["identify"]>(async (folder) => identified([worktree(folder)]));
    const { changes, checked, onChange } = setUp(
      repos,
      {},
      { "/r/app": 1, "/r/new": 2 },
      { identify }
    );
    await checked();

    repos.unshift(listed("/r/new"));
    changes.check();
    await expect.poll(() => onChange.mock.calls.length).toBe(2);
    expect(paths(changes.list())).toEqual(["/r/new", "/r/app"]);
    expect(identify.mock.calls).toEqual([["/r/app"], ["/r/new"]]);
  });

  it("calls a repository what the recent list calls it now, without working it out again (#764)", async () => {
    const repos = [listed("/r/app")];
    const { changes, checked } = setUp(repos, { "/r/app": [worktree("/r/app")] });
    await checked();

    repos[0] = listed("/r/app", { name: "Renamed" });
    expect(changes.list()?.[0].name).toBe("Renamed");
  });

  it("works it out one at a time, then what came on the list meanwhile", async () => {
    const answers: ((activity: WorktreeActivity) => void)[] = [];
    const activity = vi.fn<Deps["activity"]>(
      () => new Promise((resolve) => void answers.push(resolve))
    );
    const repos = [listed("/r/app")];
    const { changes, onChange } = setUp(
      repos,
      { "/r/app": [worktree("/r/app")], "/r/new": [worktree("/r/new")] },
      {},
      { activity }
    );
    changes.check();
    await expect.poll(() => activity.mock.calls.length).toBe(1);
    repos.push(listed("/r/new"));
    changes.check();
    changes.check();
    await settled();
    expect(activity).toHaveBeenCalledTimes(1);

    answers[0]({ changedAt: 1, dirty: false });
    await expect.poll(() => activity.mock.calls.length).toBe(2);
    expect(paths(changes.list())).toEqual(["/r/app"]);
    answers[1]({ changedAt: 2, dirty: false });
    await expect.poll(() => onChange.mock.calls.length).toBe(2);
    await settled();

    expect(paths(changes.list())).toEqual(["/r/new", "/r/app"]);
    expect(activity.mock.calls).toEqual([["/r/app"], ["/r/new"]]);
  });

  it("asks of no more than four repositories or worktrees at once (#764)", async () => {
    let running = 0;
    let most = 0;
    const slowly = async <T>(answer: T): Promise<T> => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running--;
      return answer;
    };
    const { checked } = setUp(
      Array.from({ length: 20 }, (_, i) => listed(`/r/${i}`)),
      {},
      {},
      {
        identify: (folder) =>
          slowly(identified([worktree(folder), worktree(`${folder}-a`), worktree(`${folder}-b`)])),
        activity: () => slowly({ changedAt: 1, dirty: false })
      }
    );

    expect(await checked()).toHaveLength(60);
    expect(most).toBe(4);
  });

  it("leaves out a worktree whose folder does not answer, and lists the others (#764)", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const share = { back: false };
    let answer!: (usable: boolean) => void;
    const isUsable = vi.fn<NonNullable<Deps["isUsable"]>>((folder) =>
      folder === "/r/share" && !share.back
        ? new Promise((resolve) => (answer = resolve))
        : Promise.resolve(true)
    );
    const { changes, clock, onChange } = setUp(
      [listed("/r/app")],
      { "/r/app": [worktree("/r/share"), worktree("/r/app")] },
      {},
      { isUsable }
    );
    const run = async () => {
      clock.now += 60_000;
      changes.check();
      await vi.advanceTimersByTimeAsync(10_000);
    };
    const looksAtShare = () => isUsable.mock.calls.filter(([folder]) => folder === "/r/share");
    await run();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(paths(changes.list())).toEqual(["/r/app"]);

    // Each look not answered holds a thread every read of the disk needs: no
    // other is started for the folder until that one has ended.
    await run();
    await run();
    await run();
    await run();
    expect(onChange).toHaveBeenCalledTimes(5);
    expect(looksAtShare()).toHaveLength(1);
    expect(paths(changes.list())).toEqual(["/r/app"]);

    // The share is back, that look ended: looked at anew, and listed.
    share.back = true;
    answer(true);
    await run();
    expect(looksAtShare()).toHaveLength(2);
    expect(paths(changes.list())).toEqual(["/r/share", "/r/app"]);
  });

  /** Recent changes over the recent list and the scanned repositories, both
   *  of which a test may change. */
  function setUpScanned(
    recent: RecentRepoEntry[],
    scanned: string[],
    worktrees: Record<string, WorktreeEntry[]>,
    changedAt: Record<string, number | null> = {},
    more: Partial<Deps> = {}
  ) {
    return setUp(recent, worktrees, changedAt, {
      scanned: { list: () => [], repos: () => scanned, pending: () => false, answers: () => true },
      ...more
    });
  }

  it("lists every worktree of the scanned repositories too, by their folders' names or those the app has for them (#765)", async () => {
    const { checked } = setUpScanned(
      [listed("/r/app", { name: "My App" })],
      ["/code/lib", "/code/doc"],
      {
        "/r/app": [worktree("/r/app")],
        "/code/lib": [worktree("/code/lib"), worktree("/code/lib-fix")],
        "/code/doc": [worktree("/code/doc")]
      },
      { "/r/app": 200, "/code/lib": 100, "/code/lib-fix": 300, "/code/doc": 50 },
      { nameOf: (repo) => (repo === "/code/doc" ? "Manual" : path.posix.basename(repo)) }
    );

    expect(named(await checked())).toEqual([
      ["/code/lib-fix", "/code/lib", "lib"],
      ["/r/app", "/r/app", "My App"],
      ["/code/lib", "/code/lib", "lib"],
      ["/code/doc", "/code/doc", "Manual"]
    ]);
  });

  it("lists a repository found by several of its worktrees once, as the recent list has it, or by its main one (#765)", async () => {
    const app = [worktree("/r/app"), worktree("/code/app-fix")];
    const lib = [worktree("/code/z-lib"), worktree("/code/lib-fix")];
    const recent = [listed("/r/app", { name: "My App" })];
    const { changes, checked } = setUpScanned(
      recent,
      ["/code/app-fix", "/link/app", "/r/app", "/code/lib-fix", "/code/z-lib"],
      {
        "/r/app": app,
        "/code/app-fix": app,
        "/link/app": app,
        "/code/lib-fix": lib,
        "/code/z-lib": lib
      }
    );
    expect(named(await checked())).toEqual([
      ["/r/app", "/r/app", "My App"],
      ["/code/app-fix", "/r/app", "My App"],
      ["/code/z-lib", "/code/z-lib", "z-lib"],
      ["/code/lib-fix", "/code/z-lib", "z-lib"]
    ]);

    // Taken off the recent list, it is still one the scan found.
    recent.pop();
    expect(named(changes.list())?.slice(0, 2)).toEqual([
      ["/r/app", "/r/app", "app"],
      ["/code/app-fix", "/r/app", "app"]
    ]);
  });

  it("has every worktree any of its folders tells of, of a repository with no main one git can name (#765)", async () => {
    // A git dir apart from its working tree: only that working tree tells
    // where it is (#763).
    const linked = { key: "/r/sep.git", main: null, worktrees: [worktree("/r/linked")] };
    const { checked } = setUpScanned(
      [listed("/r/linked", { name: "Mine" })],
      ["/r/work"],
      {},
      {},
      {
        identify: async (folder) =>
          folder === "/r/linked"
            ? linked
            : { ...linked, worktrees: [worktree("/r/work"), ...linked.worktrees] }
      }
    );
    expect(named(await checked())).toEqual([
      ["/r/linked", "/r/linked", "Mine"],
      ["/r/work", "/r/linked", "Mine"]
    ]);
  });

  it("drops at once what only a scan directory taken off had, and keeps what was opened too (#765)", async () => {
    const scanned = ["/code/a", "/code/b"];
    const { changes, checked } = setUpScanned([listed("/code/b")], scanned, {
      "/code/a": [worktree("/code/a")],
      "/code/b": [worktree("/code/b")]
    });
    expect(paths(await checked())).toEqual(["/code/b", "/code/a"]);

    scanned.length = 0;
    expect(paths(changes.list())).toEqual(["/code/b"]);
  });

  it("lists a scanned repository though the recent list last found it gone (#765)", async () => {
    const { checked } = setUpScanned([listed("/code/a", { missing: true })], ["/code/a"], {
      "/code/a": [worktree("/code/a")]
    });
    expect(paths(await checked())).toEqual(["/code/a"]);
  });

  it("is still working it out, not empty, until each folder has been scanned and what it holds worked out (#765)", async () => {
    const scanned: string[] = [];
    const scan = { pending: true };
    const { changes, checked } = setUp(
      [],
      { "/code/a": [worktree("/code/a")] },
      {},
      {
        scanned: {
          list: () => [],
          repos: () => scanned,
          pending: () => scan.pending,
          answers: () => true
        }
      }
    );
    expect(await checked()).toBeNull();
    scan.pending = false;
    expect(changes.list()).toEqual([]);
    scanned.push("/code/a");
    expect(changes.list()).toBeNull();
    expect(paths(await checked())).toEqual(["/code/a"]);
    // With something to list, it is listed.
    scan.pending = true;
    expect(paths(changes.list())).toEqual(["/code/a"]);
  });

  it("works everything out again when asked anew, however lately it was, and once more after a run under way (#765)", async () => {
    const answers: (() => void)[] = [];
    const gits = { hold: false };
    const identify = vi.fn<Deps["identify"]>(async (folder) => {
      if (gits.hold) await new Promise<void>((resolve) => answers.push(resolve));
      return identified([worktree(folder)]);
    });
    const { changes, checked, onChange } = setUpScanned(
      [listed("/r/app")],
      ["/code/a"],
      {},
      {},
      { identify }
    );
    await checked();
    identify.mockClear();
    changes.check();
    await settled();
    expect(identify).not.toHaveBeenCalled();

    gits.hold = true;
    changes.check(true);
    await settled();
    expect(identify.mock.calls).toEqual([["/r/app"], ["/code/a"]]);
    changes.check(true);
    changes.check();
    onChange.mockClear();
    gits.hold = false;
    for (const answer of answers) answer();
    await settled();
    expect(identify).toHaveBeenCalledTimes(4);
    expect(onChange).toHaveBeenCalledTimes(2);

    // That was asked for once.
    changes.check();
    await settled();
    expect(identify).toHaveBeenCalledTimes(4);
  });

  it("lists once a repository opened by its own path and found in a scan directory through a link (#765, real git)", async () => {
    const dir = toRepoPath(makeTempDir("ging-scanned-"));
    const main = toRepoPath(makeRepo());
    onTestFinished(() => [dir, main, `${main}-fix`].forEach(rmrf));
    git(["worktree", "add", `${main}-fix`, "-b", "fix"], main);
    fs.symlinkSync(main, `${dir}/linked`, "junction");
    const found = await searchScanDirectory(dir, "git");
    expect(found).toEqual([`${dir}/linked`]);

    const { checked } = setUpScanned(
      [listed(main)],
      [...found, `${main}-fix`],
      {},
      {},
      {
        identify: (folder) => identifyRepository(folder, "git"),
        activity: (folder) => loadWorktreeActivity(folder, "git"),
        isUsable: undefined
      }
    );
    const rows = await checked();
    expect(paths(rows)?.toSorted()).toEqual([main, `${main}-fix`].toSorted());
    expect(rows?.map((entry) => entry.repo)).toEqual([main, main]);
  });

  it.each([{ key: "core.fsmonitor" }, { key: "filter.x.clean" }, { key: "filter.x.process" }])(
    "runs no program a scanned repository's own config names as $key, and lists it all the same, its changes known (#765, real git)",
    async ({ key }) => {
      const dir = toRepoPath(makeTempDir("ging-untrusted-"));
      const repo = toRepoPath(makeRepo());
      onTestFinished(() => [dir, repo].forEach(rmrf));
      // As a folder unpacked from an archive brings its `.git/config` along.
      const [script, marker] = [`${dir}/named.sh`, `${dir}/ran`];
      fs.writeFileSync(script, `#!/bin/sh\necho ran > '${marker}'\n`);
      fs.chmodSync(script, 0o755);
      git(["config", key, script], repo);
      git(["config", "filter.x.required", "true"], repo);
      fs.mkdirSync(path.join(repo, ".git", "info"), { recursive: true });
      fs.writeFileSync(path.join(repo, ".git", "info", "attributes"), "* filter=x\n");
      // As long as what is committed: git reads no other to know it has changed.
      fs.writeFileSync(path.join(repo, "f"), "y");
      fs.utimesSync(path.join(repo, "f"), 1_900_000_000, 1_900_000_000);
      const { checked } = setUpScanned(
        [],
        [repo],
        {},
        {},
        {
          identify: (folder) => identifyRepository(folder, "git"),
          activity: (folder) => loadWorktreeActivity(folder, "git"),
          isUsable: undefined
        }
      );

      expect((await checked())?.map(({ path: at, dirty }) => [at, dirty])).toEqual([[repo, true]]);
      expect(fs.existsSync(marker)).toBe(false);
    }
  );

  it("tells nothing once disposed of", async () => {
    let answer!: (activity: WorktreeActivity) => void;
    const activity = vi.fn<Deps["activity"]>(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    );
    const { changes, onChange } = setUp(
      [listed("/r/app")],
      { "/r/app": [worktree("/r/app")] },
      {},
      { activity }
    );
    changes.check();
    await expect.poll(() => activity.mock.calls.length).toBe(1);
    changes.dispose();
    answer({ changedAt: 1, dirty: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    changes.check();

    expect(onChange).not.toHaveBeenCalled();
    expect(activity).toHaveBeenCalledTimes(1);
  });

  it("leaves out a worktree whose folder does not answer, lists the others, and works the list out again when asked", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    let answer!: (usable: boolean) => void;
    const isUsable = vi.fn<NonNullable<Deps["isUsable"]>>((folder) =>
      folder === "/r/net"
        ? new Promise((resolve) => {
            answer = resolve;
          })
        : Promise.resolve(true)
    );
    const times: Record<string, number> = { "/r/app": 1, "/r/lib": 2, "/r/net": 9 };
    const { changes, clock, onChange } = setUp(
      [listed("/r/app"), listed("/r/lib")],
      {
        "/r/app": [worktree("/r/app"), worktree("/r/net", { locked: true })],
        "/r/lib": [worktree("/r/lib")]
      },
      times,
      { isUsable }
    );

    changes.check();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(changes.list()).toBeNull();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(paths(changes.list())).toEqual(["/r/lib", "/r/app"]);

    // Asked again once the last no longer stands (#764), it is worked out
    // again — at once, no second look started at the folder whose first has
    // not ended: each holds a thread every read of the disk needs.
    times["/r/app"] = 3;
    clock.now += 60_000;
    changes.check();
    await vi.advanceTimersByTimeAsync(0);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(paths(changes.list())).toEqual(["/r/app", "/r/lib"]);
    expect(isUsable.mock.calls.filter(([folder]) => folder === "/r/net")).toHaveLength(1);

    // That look ended at last, the folder is looked at anew, and listed.
    answer(true);
    await vi.advanceTimersByTimeAsync(0);
    clock.now += 60_000;
    changes.check();
    await vi.advanceTimersByTimeAsync(0);
    answer(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(paths(changes.list())).toEqual(["/r/net", "/r/app", "/r/lib"]);
  });

  it("lists the working tree of a repository whose git dir is apart from it, first once a file changes in it, and no row for the git dir (real git)", async () => {
    const base = toRepoPath(makeTempDir("ging-separate-"));
    const other = toRepoPath(makeRepo());
    onTestFinished(() => [base, other].forEach(rmrf));
    const work = `${base}/work`;
    git(["init", "--template=", "-b", "main", `--separate-git-dir=${base}/sep.git`, work], base);
    fs.writeFileSync(path.join(work, "f"), "new");
    const later = Date.now() / 1000 + 60;
    fs.utimesSync(path.join(work, "f"), later, later);
    const { checked } = setUp(
      [listed(other), listed(work)],
      {},
      {},
      {
        identify: (folder) => identifyRepository(folder, "git"),
        activity: (folder) => loadWorktreeActivity(folder, "git"),
        isUsable: undefined
      }
    );

    expect((await checked())?.map(({ path: at, dirty }) => [at, dirty])).toEqual([
      [work, true],
      [other, false]
    ]);
  });

  it("lists a linked worktree the app never opened, first once a file changes in it (real git)", async () => {
    const main = toRepoPath(makeRepo());
    const linked = `${main}-feature`;
    git(["worktree", "add", linked, "-b", "feature"], main);
    git(["worktree", "add", "--detach", `${main}-look`], main);
    git(["worktree", "add", `${main}-gone`], main);
    rmrf(`${main}-gone`);
    const sameTime = Date.UTC(2020, 0, 1);
    for (const at of [main, linked, `${main}-look`]) dateLastReflogEntry(at, sameTime);
    onTestFinished(() => [linked, `${main}-look`, main].forEach(rmrf));
    const { checked } = setUp(
      [listed(main), listed(`${main}-no-such`)],
      {},
      {},
      {
        identify: (folder) => identifyRepository(folder, "git"),
        activity: (folder) => loadWorktreeActivity(folder, "git"),
        isUsable: undefined
      }
    );
    expect((await checked())?.map(({ path: at, branch, dirty }) => [at, branch, dirty])).toEqual([
      [main, "main", false],
      [linked, "feature", false],
      [`${main}-look`, out(main, "rev-parse", "--short=8", "HEAD"), false]
    ]);

    fs.writeFileSync(path.join(linked, "f"), "changed");
    const later = Date.now() / 1000 + 60;
    fs.utimesSync(path.join(linked, "f"), later, later);
    expect((await checked())?.[0]).toMatchObject({ path: linked, repo: main, dirty: true });
  });

  it("puts a worktree first once another branch is checked out in it, and leaves the order after a fetch (#764, real git)", async () => {
    const origin = toRepoPath(makeRepo());
    const main = `${origin}-clone`;
    const linked = `${origin}-linked`;
    onTestFinished(() => [linked, main, origin].forEach(rmrf));
    git(["clone", origin, main], path.dirname(origin));
    git(["worktree", "add", linked, "-b", "feature"], main);
    git(["branch", "other"], main);
    // Not so long ago that git would expire them.
    dateLastReflogEntry(main, Date.now() - 3_600_000);
    dateLastReflogEntry(linked, Date.now() - 2 * 3_600_000);
    const { checked } = setUp(
      [listed(main)],
      {},
      {},
      {
        identify: (folder) => identifyRepository(folder, "git"),
        activity: (folder) => loadWorktreeActivity(folder, "git")
      }
    );
    expect(paths(await checked())).toEqual([main, linked]);

    git(["commit", "--allow-empty", "-m", "news"], origin);
    git(["fetch"], main);
    expect(paths(await checked())).toEqual([main, linked]);
    // What the gc a fetch may start does: every worktree's reflog rewritten.
    git(["reflog", "expire", "--all"], main);
    expect(paths(await checked())).toEqual([main, linked]);

    git(["checkout", "other"], linked);
    expect(paths(await checked())).toEqual([linked, main]);
  });

  it("leaves a worktree in its place once it is on a branch with no commit yet, after a fetch and a gc too (#764, real git)", async () => {
    const origin = toRepoPath(makeRepo());
    const [main, linked, other] = ["clone", "linked", "other"].map((name) => `${origin}-${name}`);
    onTestFinished(() => [linked, other, main, origin].forEach(rmrf));
    git(["clone", origin, main], path.dirname(origin));
    git(["worktree", "add", linked, "-b", "feature"], main);
    git(["worktree", "add", other, "-b", "other"], main);
    dateLastReflogEntry(other, hoursAgo(20));
    dateLastReflogEntry(linked, hoursAgo(30));
    dateLastReflogEntry(main, hoursAgo(40));
    const { checked } = setUp(
      [listed(main)],
      {},
      {},
      {
        identify: (folder) => identifyRepository(folder, "git"),
        activity: (folder) => loadWorktreeActivity(folder, "git")
      }
    );
    const order = [other, linked, main];
    expect(paths(await checked())).toEqual(order);

    git(["switch", "--orphan", "pages"], linked);
    expect(paths(await checked())).toEqual(order);
    git(["commit", "--allow-empty", "-m", "news"], origin);
    git(["fetch"], main);
    git(["reflog", "expire", "--all"], main);
    expect(paths(await checked())).toEqual(order);
  });

  // Stands in for git with a shell script, which Windows cannot run as one.
  it.skipIf(process.platform === "win32")(
    "lists a worktree whose status hangs once its time is up, by its reflog, with never more than four gits running (#764)",
    async () => {
      const main = toRepoPath(makeRepo());
      const linked = Array.from({ length: 7 }, (_, i) => `${main}-${i}`);
      const scratch = makeTempDir("ging-fake-git-");
      onTestFinished(() => [...linked, main, scratch].forEach(rmrf));
      for (const at of linked) git(["worktree", "add", "--detach", at], main);
      const stuck = linked[2];
      dateLastReflogEntry(stuck, Date.now() + 60_000);
      const gitPath = path.join(scratch, "git");
      const log = path.join(scratch, "log");
      fs.writeFileSync(
        gitPath,
        `#!/bin/sh
echo + >> "${log}"
sleep 0.05
case "$PWD $* " in *"${path.basename(stuck)} "*" status "*) exec sleep 60 ;; esac
git "$@"
code=$?
echo - >> "${log}"
exit $code
`,
        { mode: 0o755 }
      );
      const { checked } = setUp(
        [listed(main)],
        {},
        {},
        {
          identify: (folder) => identifyRepository(folder, gitPath),
          activity: (folder) =>
            worktreeActivity({ gitPath, repoPath: folder, deadline: Date.now() + 2_000 })
        }
      );
      const started = Date.now();
      const told = (await checked())!;

      expect(Date.now() - started).toBeLessThan(8_000);
      expect(told).toHaveLength(8);
      expect(told[0]).toMatchObject({ path: stuck, dirty: null });
      expect(told.slice(1).every(({ dirty }) => dirty === false)).toBe(true);
      let running = 0;
      const each = fs
        .readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => (running += line === "+" ? 1 : -1));
      expect(Math.max(...each)).toBeGreaterThan(1);
      expect(Math.max(...each)).toBeLessThanOrEqual(4);
    },
    15_000
  );
});

describe("findNew (#766)", () => {
  /** Scan directories, and what the scans of them find, for a test to
   *  change. Each worktree last changed at the length of its path. */
  const setUpScans = (
    worktrees: Record<string, WorktreeEntry[]>,
    { recent = [], ...more }: Partial<Omit<Deps, "recent">> & { recent?: RecentRepoEntry[] } = {}
  ) => {
    const scan = { repos: [] as string[], dirs: ["/r", "/s"], silent: [] as string[] };
    /** The folders there are no more. */
    const deleted = new Set<string>();
    const activity = vi.fn<Deps["activity"]>(async (folder) => ({
      changedAt: folder.length,
      dirty: true
    }));
    const set = setUp(
      recent,
      worktrees,
      {},
      {
        scanned: {
          list: () => scan.dirs.map((dir) => ({ path: dir, name: dir, unreadable: false })),
          repos: () => scan.repos,
          pending: () => false,
          answers: (dir) => !scan.silent.includes(dir)
        },
        isUsable: async (folder) => !deleted.has(folder),
        activity,
        ...more
      }
    );
    /** The scans now find `repos`; wait until it is worked out. */
    const finds = async (...repos: string[]) => {
      scan.repos = repos;
      set.changes.findNew();
      await settled();
    };
    const rows = () =>
      set.changes.list()?.map((one) => [one.path, one.changedAt, one.dirty] as const);
    return { ...set, scan, deleted, activity, finds, rows };
  };

  const app = [worktree("/r/app"), worktree("/r/app-fix")];

  it("lists what the scans found while no page showed, without looking at when it changed", async () => {
    const isUsable = vi.fn<NonNullable<Deps["isUsable"]>>(async () => true);
    const log = vi.fn<(message: string) => void>();
    const { changes, finds, activity } = setUpScans(
      { "/r/app": app },
      // Not looked at for it: its disk may not answer.
      { recent: [listed("/net/opened")], isUsable, logger: { log } }
    );
    await finds("/r/app");

    // The worktree found; the others once a page shows.
    expect(changes.list()).toEqual([
      {
        path: "/r/app",
        repo: "/r/app",
        name: "app",
        branch: "app",
        changedAt: null,
        dirty: null
      }
    ]);
    expect(activity).not.toHaveBeenCalled();
    expect(isUsable).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledExactlyOnceWith("recent changes: found: /r/app");

    changes.check();
    await settled();
    expect(paths(changes.list())).toEqual(["/r/app-fix", "/r/app"]);
  });

  it("asks nothing and tells nothing with nothing new, and does not take that for a list worked out", async () => {
    const identify = vi.fn<Deps["identify"]>(async () => identified(app));
    const { changes, checked, finds, onChange } = setUpScans({}, { identify });
    await finds();
    expect(changes.list()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();

    await finds("/r/app");
    await checked();
    identify.mockClear();
    onChange.mockClear();
    await finds("/r/app");
    expect(identify).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not take a check asked for meanwhile for one of its own", async () => {
    const { changes, scan, rows, onChange } = setUpScans({ "/r/app": app });
    scan.repos = ["/r/app"];
    changes.findNew();
    changes.check();
    changes.findNew();
    await settled();

    expect(rows()).toEqual([
      ["/r/app-fix", 10, true],
      ["/r/app", 6, true]
    ]);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("keeps the time, mark and place of a repository listed when a worktree of it is found before it", async () => {
    const { checked, finds, rows } = setUpScans({
      "/s/app": [worktree("/s/app"), worktree("/r/a-fix")],
      "/r/a-fix": [worktree("/s/app"), worktree("/r/a-fix")],
      "/s/li": [worktree("/s/li")]
    });
    await finds("/s/app", "/s/li");
    await checked();
    await finds("/r/a-fix", "/s/app", "/s/li");
    // One the check had listed already.
    expect(rows()).toEqual([
      ["/r/a-fix", 8, true],
      ["/s/app", 6, true],
      ["/s/li", 5, true]
    ]);
  });

  it("leaves only the worktree added since without a time", async () => {
    const worktrees = { "/r/app": [worktree("/r/app")], "/r/li": [worktree("/r/li")] };
    const { checked, finds, rows } = setUpScans(worktrees);
    await finds("/r/app", "/r/li");
    await checked();

    const both = [worktree("/r/app"), worktree("/r/a-fix")];
    Object.assign(worktrees, { "/r/app": both, "/r/a-fix": both });
    await finds("/r/a-fix", "/r/app", "/r/li");
    expect(rows()).toEqual([
      ["/r/app", 6, true],
      ["/r/li", 5, true],
      ["/r/a-fix", null, null]
    ]);
  });

  it.each([
    { what: "a linked worktree", from: ["/r/app", "/r/app-fix"], to: ["/r/app"], recent: false },
    { what: "a main worktree", from: ["/r/app", "/r/app-fix"], to: ["/r/app-fix"], recent: false },
    { what: "a repository opened", from: ["/r/app"], to: [], recent: true }
  ])("lists $what no more once it is deleted", async ({ from, to, recent }) => {
    const worktrees = recent ? [worktree("/r/app")] : app;
    const { checked, finds, onChange, rows, deleted } = setUpScans(
      { "/r/app": worktrees, "/r/app-fix": worktrees },
      { recent: recent ? [listed("/r/app")] : [] }
    );
    const listedNow = () =>
      rows()
        ?.map(([folder]) => folder)
        .toSorted();
    await finds(...from);
    expect(paths(await checked())?.toSorted()).toEqual(from);
    onChange.mockClear();

    for (const folder of from) if (!to.includes(folder)) deleted.add(folder);
    await finds(...to);
    expect(listedNow()).toEqual(to);
    expect(onChange).toHaveBeenCalled();
    expect(paths(await checked())).toEqual(to);
  });

  /** An opened repository with a worktree in it, and another repository, both
   *  found and worked out. */
  const withNested = async (more: Parameters<typeof setUpScans>[1] = {}) => {
    const nested = "/r/app/.worktrees/x";
    const set = setUpScans(
      { "/r/app": [worktree("/r/app"), worktree(nested)], "/r/li": [worktree("/r/li")] },
      { recent: [listed("/r/app")], ...more }
    );
    await set.finds("/r/app", "/r/li");
    await set.checked();
    const listedNow = () =>
      set
        .rows()
        ?.map(([folder]) => folder)
        .toSorted();
    return { ...set, nested, listedNow };
  };

  it("lists a worktree in a deleted repository no more, and once the repository is back only if it is there too", async () => {
    const { finds, deleted, nested, listedNow, onChange } = await withNested();
    expect(listedNow()).toEqual(["/r/app", nested, "/r/li"]);

    for (const folder of ["/r/app", nested]) deleted.add(folder);
    await finds("/r/li");
    expect(listedNow()).toEqual(["/r/li"]);

    deleted.delete("/r/app");
    await finds("/r/app", "/r/li");
    expect(listedNow()).toEqual(["/r/app", "/r/li"]);

    deleted.add("/r/app");
    await finds("/r/li");
    deleted.clear();
    onChange.mockClear();
    await finds("/r/app", "/r/li");
    expect(listedNow()).toEqual(["/r/app", nested, "/r/li"]);
    // The one, then the other once it was looked at.
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it.each([
    { what: "known before", known: true },
    { what: "that check is the first to see", known: false }
  ])(
    "keeps a repository deleted while a page's check is under way off the list, with a worktree in it $what",
    async ({ known }) => {
      let answer!: () => void;
      const activity = vi.fn<Deps["activity"]>(async () => ({ changedAt: 1, dirty: false }));
      const worktrees = {
        "/r/app": [worktree("/r/app")],
        "/r/li": [worktree("/r/li")]
      };
      const { changes, checked, clock, finds, deleted, rows } = setUpScans(worktrees, {
        recent: [listed("/r/app")],
        activity
      });
      const nested = worktree("/r/app/.worktrees/x");
      if (known) worktrees["/r/app"].push(nested);
      await finds("/r/app", "/r/li");
      await checked();
      if (!known) worktrees["/r/app"].push(nested);

      activity.mockImplementation((folder) =>
        folder === "/r/li"
          ? new Promise((resolve) => (answer = () => resolve({ changedAt: 1, dirty: false })))
          : Promise.resolve({ changedAt: 1, dirty: false })
      );
      clock.now += 60_000;
      changes.check();
      await settled();
      for (const folder of ["/r/app", nested.path]) deleted.add(folder);
      await finds("/r/li");
      expect(rows()?.map(([folder]) => folder)).toEqual(["/r/li"]);

      answer();
      await settled();
      expect(rows()?.map(([folder]) => folder)).toEqual(["/r/li"]);
    }
  );

  it("tells it when a folder found gone is back, though it has nothing to work out", async () => {
    const { checked, finds, onChange, rows, deleted } = setUpScans(
      { "/r/app": [worktree("/r/app")] },
      { recent: [listed("/r/app")] }
    );
    await finds("/r/app");
    await checked();
    deleted.add("/r/app");
    await finds();
    expect(rows()).toEqual([]);

    deleted.clear();
    onChange.mockClear();
    await finds("/r/app");
    expect(rows()?.map(([folder]) => folder)).toEqual(["/r/app"]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  // It is only out of the scans' way: `git init` in the folder it is in, a
  // scan directory further down taken off, the link the scan came through
  // deleted.
  it.each([
    { what: "in a folder that became a repository", at: "/r/group/app", to: ["/r/group"] },
    { what: "too deep for the scan directory left", at: "/r/work/x/app", to: ["/r/li"] },
    { what: "that a scan came to through a link deleted since", at: "/s/link", to: ["/r/li"] }
  ])("goes on listing an opened repository still there, $what", async ({ at, to }) => {
    const real = at === "/s/link" ? "/elsewhere/app" : at;
    const { checked, finds, rows, deleted } = setUpScans(
      {
        [at]: [worktree(real)],
        [real]: [worktree(real)],
        [to[0]]: [worktree(to[0])]
      },
      {
        recent: [listed(real)],
        realpath: async (folder) => (folder === at ? real : folder)
      }
    );
    await finds(at);
    await checked();
    if (at !== real) deleted.add(at);
    await finds(...to);
    expect(rows()).toContainEqual([real, real.length, true]);
    expect(paths(await checked())).toContain(real);
  });

  it("goes on listing what is in a scan directory that does not answer, looks at none of it, and drops what was deleted once it does", async () => {
    const isUsable = vi.fn<NonNullable<Deps["isUsable"]>>(async () => true);
    const { checked, finds, scan, rows } = setUpScans(
      { "/r/app": [worktree("/r/app")] },
      { recent: [listed("/r/app")], isUsable }
    );
    await finds("/r/app");
    await checked();
    isUsable.mockClear();
    scan.silent = ["/r"];
    await finds();
    expect(isUsable).not.toHaveBeenCalled();
    expect(rows()?.map(([folder]) => folder)).toEqual(["/r/app"]);

    isUsable.mockResolvedValue(false);
    scan.silent = [];
    await finds();
    expect(rows()).toEqual([]);
  });

  it("looks at one folder at a time, and at no other while it does not answer", async () => {
    const repos = ["/r/a", "/r/b", "/r/c"];
    let answer!: (there: boolean) => void;
    const isUsable = vi.fn<NonNullable<Deps["isUsable"]>>(async () => true);
    const { checked, finds, rows } = setUpScans(
      Object.fromEntries(repos.map((repo) => [repo, [worktree(repo)]])),
      { recent: repos.map((repo) => listed(repo)), isUsable }
    );
    await finds(...repos);
    await checked();
    isUsable.mockClear();
    isUsable
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockResolvedValue(false);
    await finds("/r/c");
    await finds();
    expect(isUsable.mock.calls).toEqual([["/r/a"]]);
    expect(rows()).toHaveLength(3);

    answer(false);
    await settled();
    expect(rows()).toEqual([]);
  });

  it("goes on listing a repository a scan found again before the look at it said it was gone", async () => {
    let answer!: (there: boolean) => void;
    const isUsable = vi.fn<NonNullable<Deps["isUsable"]>>(async () => true);
    const { checked, finds, rows } = setUpScans(
      { "/r/app": [worktree("/r/app")], "/r/li": [worktree("/r/li")] },
      { recent: [listed("/r/app")], isUsable }
    );
    await finds("/r/app", "/r/li");
    await checked();
    isUsable.mockClear();
    isUsable.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await finds("/r/li");
    expect(isUsable.mock.calls).toEqual([["/r/app"]]);
    await finds("/r/app", "/r/li");

    answer(false);
    await settled();
    expect(
      rows()
        ?.map(([folder]) => folder)
        .toSorted()
    ).toEqual(["/r/app", "/r/li"]);
  });

  /** The scans of `/r`, which find `found`, and the recent changes, wired as
   *  the app has them, a new tab's page `shown` or none: with what it is sent. */
  const asWired = async (found: string[], shown: boolean) => {
    fakeTimers();
    const isReadable = vi.fn<(directory: string) => Promise<boolean>>(async () => true);
    const deleted = new Set<string>();
    const page: { sent?: string[] } = {};
    const send = () => (page.sent = paths(changes.list()));
    const scans = createScanDirectories({
      store: { get: (_key, initial) => initial, update: async () => {} },
      isReadable,
      search: async () => found,
      onChange: () => {
        send();
        if (shown) changes.check();
        changes.findNew();
      },
      onScanned: () => {}
    });
    onTestFinished(() => scans.dispose());
    const { changes } = setUp(
      [listed("/r/app")],
      { "/r/app": [worktree("/r/app")], "/r/li": [worktree("/r/li")] },
      {},
      {
        scanned: scans,
        onChange: () => void send(),
        isUsable: async (folder) => !deleted.has(folder)
      }
    );
    scans.add(["/r"]);
    await turns();
    /** Scan `/r` again, which does not answer for 5 seconds: what has it do
     *  so. */
    const slowly = async () => {
      let answer!: (there: boolean) => void;
      isReadable.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      void scans.rescan();
      vi.advanceTimersByTime(5000);
      await turns();
      return async (there: boolean) => {
        answer(there);
        await turns();
      };
    };
    return { page, deleted, slowly };
  };

  it("sends every row again once a slow scan directory has answered, as the app wires them", async () => {
    const { page, slowly } = await asWired(["/r/app", "/r/li"], true);
    expect(page.sent).toEqual(["/r/app", "/r/li"]);

    const answer = await slowly();
    // What was opened is not the scan directory's to hide.
    expect(page.sent).toEqual(["/r/app"]);
    await answer(true);
    expect(page.sent).toEqual(["/r/app", "/r/li"]);
  });

  it("drops what was in a deleted scan directory that is slow to say it is gone, no page showing, as the app wires them", async () => {
    const { page, deleted, slowly } = await asWired(["/r/app"], false);
    expect(page.sent).toEqual(["/r/app"]);

    deleted.add("/r/app");
    const answer = await slowly();
    expect(page.sent).toEqual(["/r/app"]);
    await answer(false);
    expect(page.sent).toEqual([]);
  });

  it("drops a deleted worktree that a page's look at was slow to find gone", async () => {
    const worktrees = { "/r/app": app, "/r/app-fix": app };
    const isUsable = vi.fn<NonNullable<Deps["isUsable"]>>(async () => true);
    const { changes, checked, clock, finds, scan, rows } = setUpScans(worktrees, { isUsable });
    await finds("/r/app");
    await checked();
    await finds("/r/app", "/r/app-fix");

    // Only the one found since is worked out: `/r/app` still lists it too.
    clock.now += 1000;
    let answer!: (there: boolean) => void;
    isUsable.mockImplementation((folder) =>
      folder === "/r/app-fix" ? new Promise((resolve) => (answer = resolve)) : Promise.resolve(true)
    );
    changes.check();
    await settled();
    scan.repos = ["/r/app"];
    changes.findNew();
    await settled();
    expect(rows()?.map(([folder]) => folder)).toContain("/r/app-fix");

    answer(false);
    await settled();
    expect(rows()?.map(([folder]) => folder)).toEqual(["/r/app"]);
    expect(isUsable.mock.calls.filter(([folder]) => folder === "/r/app-fix")).toHaveLength(2);
  });

  it("lists a repository found through a link once the OS says where it leads, however late, and asks it once", async () => {
    fakeTimers();
    let answer!: (real: string) => void;
    const realpath = vi.fn<NonNullable<Deps["realpath"]>>(
      () => new Promise((resolve) => (answer = resolve))
    );
    const { changes, scan, rows } = setUpScans(
      { "/s/link": [worktree("/r/app")], "/s/li": [worktree("/s/li")] },
      { realpath }
    );
    scan.repos = ["/s/link"];
    changes.findNew();
    await turns();
    vi.advanceTimersByTime(5000);
    await turns();
    // Not known to be none.
    expect(changes.list()).toBeNull();
    // Not asked again beside the look that holds a thread.
    scan.repos = ["/s/link", "/s/li"];
    changes.findNew();
    await turns();
    expect(rows()).toEqual([["/s/li", null, null]]);

    answer("/r/app");
    await turns();
    expect(rows()?.map(([folder]) => folder)).toEqual(["/r/app", "/s/li"]);
    expect(realpath).toHaveBeenCalledTimes(1);
  });

  it("goes on listing an opened repository when the scan directory it is in is taken off the list", async () => {
    const { checked, finds, scan, rows } = setUpScans(
      { "/r/app": [worktree("/r/app")] },
      { recent: [listed("/r/app")] }
    );
    await finds("/r/app");
    await checked();
    scan.dirs = ["/s"];
    await finds();
    expect(rows()?.map(([folder]) => folder)).toEqual(["/r/app"]);
  });

  it("tells a repository a scan came to through a link by the path git gives it", async () => {
    const { checked, finds, rows, deleted } = setUpScans(
      { "/s/link/app": [worktree("/r/app")], "/r/app": [worktree("/r/app")] },
      {
        recent: [listed("/r/app")],
        realpath: async (folder) => folder.replace("/s/link", "/r")
      }
    );
    await finds("/s/link/app");
    expect(rows()?.map(([folder]) => folder)).toEqual(["/r/app"]);
    await checked();
    deleted.add("/r/app");
    await finds();
    expect(rows()).toEqual([]);
  });
});

/** A worktree of the list a page was sent. */
const entry = (folder: string): RecentChangeEntry => ({
  path: folder,
  repo: "/r/app",
  name: "app",
  branch: "main",
  changedAt: 1,
  dirty: false
});

describe("openIfListed", () => {
  const ask = (sent: RecentChangeEntry[] | null, folder: string) => {
    const open = vi.fn<(entry: RecentChangeEntry) => void>();
    const log = vi.fn<(message: string) => void>();
    openIfListed(sent, folder, open, { log });
    return { opened: open.mock.calls, logged: log.mock.calls };
  };

  it("opens a worktree of the list the page was sent", () => {
    expect(ask([entry("/r/app"), entry("/r/app-fix")], "/r/app-fix").opened).toEqual([
      [entry("/r/app-fix")]
    ]);
  });

  it("opens nothing the list does not have, or before there is one, and says so in the log", () => {
    for (const sent of [[entry("/r/app")], [], null]) {
      for (const folder of ["/etc", "/r/app/", "/r"]) {
        const { opened, logged } = ask(sent, folder);
        expect(opened).toEqual([]);
        expect(logged).toEqual([[expect.stringContaining(folder)]]);
      }
    }
  });
});
