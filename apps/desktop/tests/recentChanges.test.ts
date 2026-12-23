import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  type WorktreeActivity,
  worktreeActivity
} from "@ging/core/backend/queries/worktreeActivity";
import { identifyRepository, loadWorktreeActivity } from "@ging/core/extension/repoWorktrees";
import { createRecentChanges, openIfListed } from "@ging/desktop/recentChanges";
import type { WorktreeEntry } from "@ging/shared/backend/types";
import type { RecentChangeEntry, RecentRepoEntry } from "@ging/webview/desktop/welcome/protocol";

import { git, makeRepo, makeTempDir, out, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// The recent changes (#763): the worktrees of the repositories on the
// recently opened list, by when each last changed.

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
    identify: async (folder) =>
      worktrees[folder] === undefined ? null : { worktrees: worktrees[folder] },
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

/** Have HEAD last moved at `at` (epoch ms) in the worktree `folder`, by its
 *  reflog. */
function moved(folder: string, at: number) {
  const reflog = path.join(out(folder, "rev-parse", "--absolute-git-dir"), "logs", "HEAD");
  fs.utimesSync(reflog, at / 1000, at / 1000);
}

/** Let whatever can go on without anything more do so. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 10));

const paths = (list: RecentChangeEntry[] | null) => list?.map((entry) => entry.path);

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
      folder === "/r/app" ? { worktrees: [worktree("/r/app")] } : null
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
    const identify = vi.fn<Deps["identify"]>(async (folder) => ({ worktrees: [worktree(folder)] }));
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
          slowly({
            worktrees: [worktree(folder), worktree(`${folder}-a`), worktree(`${folder}-b`)]
          }),
        activity: () => slowly({ changedAt: 1, dirty: false })
      }
    );

    expect(await checked()).toHaveLength(60);
    expect(most).toBe(4);
  });

  it("leaves out a worktree whose folder does not answer, and lists the others (#764)", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { changes, onChange } = setUp(
      [listed("/r/app")],
      { "/r/app": [worktree("/r/dead-share"), worktree("/r/app")] },
      {},
      {
        isUsable: (folder) =>
          folder === "/r/dead-share" ? new Promise(() => {}) : Promise.resolve(true)
      }
    );
    changes.check();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(paths(changes.list())).toEqual(["/r/app"]);
  });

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

  it("lists a linked worktree the app never opened, first once a file changes in it (real git)", async () => {
    const main = toRepoPath(makeRepo());
    const linked = `${main}-feature`;
    git(["worktree", "add", linked, "-b", "feature"], main);
    git(["worktree", "add", "--detach", `${main}-look`], main);
    git(["worktree", "add", `${main}-gone`], main);
    rmrf(`${main}-gone`);
    const sameTime = Date.UTC(2020, 0, 1);
    for (const at of [main, linked, `${main}-look`]) moved(at, sameTime);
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
    moved(main, Date.UTC(2020, 0, 1));
    moved(linked, Date.UTC(2020, 0, 2));
    const { checked } = setUp(
      [listed(main)],
      {},
      {},
      {
        identify: (folder) => identifyRepository(folder, "git"),
        activity: (folder) => loadWorktreeActivity(folder, "git")
      }
    );
    expect(paths(await checked())).toEqual([linked, main]);

    git(["commit", "--allow-empty", "-m", "news"], origin);
    git(["fetch"], main);
    expect(paths(await checked())).toEqual([linked, main]);

    git(["checkout", "other"], main);
    expect(paths(await checked())).toEqual([main, linked]);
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
      moved(stuck, Date.now() + 60_000);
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
    const open = vi.fn<(worktree: string) => void>();
    const log = vi.fn<(message: string) => void>();
    openIfListed(sent, folder, open, { log });
    return { opened: open.mock.calls, logged: log.mock.calls };
  };

  it("opens a worktree of the list the page was sent", () => {
    expect(ask([entry("/r/app"), entry("/r/app-fix")], "/r/app-fix").opened).toEqual([
      ["/r/app-fix"]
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
