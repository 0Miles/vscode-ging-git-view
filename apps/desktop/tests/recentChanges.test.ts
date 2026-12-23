import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import type { WorktreeActivity } from "@ging/core/backend/queries/worktreeActivity";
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
  const changes = createRecentChanges({
    recent: { list: () => repos },
    identify: async (folder) =>
      worktrees[folder] === undefined ? null : { worktrees: worktrees[folder] },
    activity: async (folder) => ({ changedAt: changedAt[folder] ?? null, dirty: false }),
    isUsable: async () => true,
    onChange,
    ...more
  });
  onTestFinished(() => changes.dispose());
  /** Work the list out, and wait until it is told. */
  const checked = async () => {
    const told = onChange.mock.calls.length;
    changes.check();
    await expect.poll(() => onChange.mock.calls.length).toBeGreaterThan(told);
    return changes.list();
  };
  return { changes, checked, onChange };
}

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

  it("works it out one at a time, once more after for what was asked meanwhile", async () => {
    const answers: ((activity: WorktreeActivity) => void)[] = [];
    const activity = vi.fn<Deps["activity"]>(
      () => new Promise((resolve) => void answers.push(resolve))
    );
    const { changes, onChange } = setUp(
      [listed("/r/app")],
      { "/r/app": [worktree("/r/app")] },
      {},
      { activity }
    );
    changes.check();
    await expect.poll(() => activity.mock.calls.length).toBe(1);
    changes.check();
    changes.check();
    changes.check();

    answers[0]({ changedAt: 1, dirty: false });
    await expect.poll(() => activity.mock.calls.length).toBe(2);
    expect(changes.list()).toEqual([expect.objectContaining({ changedAt: 1 })]);
    answers[1]({ changedAt: 2, dirty: false });
    await expect.poll(() => onChange.mock.calls.length).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(changes.list()).toEqual([expect.objectContaining({ changedAt: 2 })]);
    expect(activity).toHaveBeenCalledTimes(2);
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
    const { changes, onChange } = setUp(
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

    // Asked again, it is worked out again — at once, no second look started
    // at the folder whose first has not ended: each holds a thread every read
    // of the disk needs.
    times["/r/app"] = 3;
    changes.check();
    await vi.advanceTimersByTimeAsync(0);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(paths(changes.list())).toEqual(["/r/app", "/r/lib"]);
    expect(isUsable.mock.calls.filter(([folder]) => folder === "/r/net")).toHaveLength(1);

    // That look ended at last, the folder is looked at anew, and listed.
    answer(true);
    await vi.advanceTimersByTimeAsync(0);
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
