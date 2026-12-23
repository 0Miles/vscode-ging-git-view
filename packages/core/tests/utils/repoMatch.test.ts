import * as fs from "node:fs";
import * as path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  blameLocation,
  createRepoLocator,
  REALPATH_RETRY_MS,
  realpathInBackground,
  rememberingFailures,
  repoContainingPath,
  reposNotYetKnown,
  resolveToKnownRepo
} from "@ging/core/backend/utils/repoMatch";

import { makeTempDir, rmrf, shortPathOf, toRepoPath } from "@ging/core/tests/helpers";

describe("realpathInBackground", () => {
  it("asks the disk once for a path it has not answered yet, and again once it has", async () => {
    // A mount that answers nothing keeps a thread of Node's pool per ask: a
    // few would leave none for any other read (#778).
    const answers: ((real: string) => void)[] = [];
    const disk = vi
      .spyOn(fs.promises, "realpath")
      .mockImplementation(
        (() =>
          new Promise((resolve) => answers.push(resolve))) as unknown as typeof fs.promises.realpath
      );
    try {
      const first = realpathInBackground("/mount/repo");
      const second = realpathInBackground("/mount/repo");
      expect(disk).toHaveBeenCalledTimes(1);

      answers[0]("/real/repo");
      expect(await Promise.all([first, second])).toEqual(["/real/repo", "/real/repo"]);

      const later = realpathInBackground("/mount/repo");
      expect(disk).toHaveBeenCalledTimes(2);
      answers[1]("/moved/repo");
      expect(await later).toBe("/moved/repo");
    } finally {
      disk.mockRestore();
    }
  });
});

describe("repoContainingPath", () => {
  it("returns the repo whose root contains the file", () => {
    expect(repoContainingPath("/work/app/src/index.ts", ["/work/app", "/other"])).toBe("/work/app");
  });

  it("chooses the deepest repo when repos are nested", () => {
    expect(repoContainingPath("/work/app/sub/lib/x.ts", ["/work/app", "/work/app/sub"])).toBe(
      "/work/app/sub"
    );
  });

  it("matches the repo root path itself", () => {
    expect(repoContainingPath("/work/app", ["/work/app"])).toBe("/work/app");
  });

  it("does not match a sibling repo with a shared name prefix", () => {
    expect(repoContainingPath("/work/app2/x.ts", ["/work/app"])).toBeNull();
  });

  it("returns null when no repo contains the file", () => {
    expect(repoContainingPath("/elsewhere/x.ts", ["/work/app"])).toBeNull();
  });

  it("returns null for no repos", () => {
    expect(repoContainingPath("/work/app/x.ts", [])).toBeNull();
  });
});

// Fake realpath: /link/repo and /real/repo are the same repository.
const fakeRealpath = (p: string): string | null =>
  ({ "/link/repo": "/real/repo", "/real/repo": "/real/repo" })[p] ?? p;
const failingRealpath = (): string | null => null;

describe("resolveToKnownRepo", () => {
  it("returns the path unchanged when it is already a known repo", () => {
    expect(resolveToKnownRepo("/real/repo", ["/real/repo", "/other"], fakeRealpath)).toBe(
      "/real/repo"
    );
  });

  it("maps a symlinked path to the known repo with the same real path", () => {
    expect(resolveToKnownRepo("/link/repo", ["/real/repo"], fakeRealpath)).toBe("/real/repo");
  });

  it("returns null when no known repo shares the real path", () => {
    expect(resolveToKnownRepo("/link/repo", ["/unrelated"], fakeRealpath)).toBeNull();
  });

  it("returns null when the path cannot be resolved", () => {
    expect(resolveToKnownRepo("/missing", ["/real/repo"], failingRealpath)).toBeNull();
  });
});

// The real file system, through the default realpath: the spellings one
// directory can go by that only the OS can tell are the same (#413).
describe("resolveToKnownRepo (real file system)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    for (const d of dirs.splice(0)) rmrf(d);
  });

  /** A repository folder under a parent whose name is too long for 8.3, so
   *  the parent has a short name wherever the volume generates them. */
  function makeLongNamedRepo(): { parent: string; repo: string } {
    const parent = makeTempDir("ging repo match long name ");
    dirs.push(parent);
    const repo = path.join(parent, "repo");
    fs.mkdirSync(repo);
    return { parent, repo };
  }

  it("maps a Windows 8.3 short path to the known repo spelled with long names", (ctx) => {
    if (process.platform !== "win32") ctx.skip("8.3 short names exist only on Windows");
    const { parent, repo } = makeLongNamedRepo();
    const shortParent = shortPathOf(parent);
    if (shortParent.toLowerCase() === parent.toLowerCase()) {
      ctx.skip("this volume generates no 8.3 short names");
    }
    const known = toRepoPath(repo);

    expect(resolveToKnownRepo(toRepoPath(path.join(shortParent, "repo")), [known])).toBe(known);
  });

  it("maps a path spelled in another letter case to the known repo, on Windows", (ctx) => {
    if (process.platform !== "win32") ctx.skip("paths differing in case are different paths");
    const { repo } = makeLongNamedRepo();
    const known = toRepoPath(repo);

    expect(resolveToKnownRepo(known.toUpperCase(), [known])).toBe(known);
  });

  it("still follows a link when the native realpath fails, as on some network drives", () => {
    const { parent, repo } = makeLongNamedRepo();
    const link = path.join(parent, "link");
    fs.symlinkSync(repo, link, "junction");
    const native = vi.spyOn(fs.realpathSync, "native").mockImplementation(() => {
      throw new Error("EISDIR: illegal operation on a directory, realpath");
    });
    const known = toRepoPath(repo);

    expect(resolveToKnownRepo(toRepoPath(link), [known])).toBe(known);
    expect(native).toHaveBeenCalled();
  });

  it("resolves an off-line known repo once per retry time, by default (#622)", () => {
    // Source Control's mapping and opening the graph at a target both ask.
    const { parent, repo } = makeLongNamedRepo();
    const offline = toRepoPath(path.join(parent, "offline"));
    const original = fs.realpathSync.native;
    const native = vi
      .spyOn(fs.realpathSync, "native")
      .mockImplementation(((p: fs.PathLike) => original(p)) as typeof original);

    expect(resolveToKnownRepo(toRepoPath(repo), [offline])).toBeNull();
    expect(resolveToKnownRepo(toRepoPath(repo), [offline])).toBeNull();

    expect(native.mock.calls.filter(([p]) => p === offline)).toHaveLength(1);
  });

  it("matches nothing for a path that does not exist", () => {
    const { parent, repo } = makeLongNamedRepo();

    expect(
      resolveToKnownRepo(toRepoPath(path.join(parent, "gone")), [toRepoPath(repo)])
    ).toBeNull();
  });
});

// Inline blame follows the editor: the file is blamed in the known repository
// that holds it, never in whichever repository the graph shows.
describe("blameLocation", () => {
  it("blames a file in the known repository that contains it, by its repo-relative path", () => {
    expect(blameLocation("/work/app/src/index.ts", ["/other", "/work/app"])).toEqual({
      repo: "/work/app",
      filePath: "src/index.ts"
    });
  });

  it("blames a submodule or worktree file in its own repository, not the one around it", () => {
    expect(
      blameLocation("/work/app/.claude/worktrees/wt/a.ts", [
        "/work/app",
        "/work/app/.claude/worktrees/wt"
      ])
    ).toEqual({ repo: "/work/app/.claude/worktrees/wt", filePath: "a.ts" });
  });

  it("accepts a repo root written with a trailing slash", () => {
    expect(blameLocation("/work/app/a.ts", ["/work/app/"])).toEqual({
      repo: "/work/app/",
      filePath: "a.ts"
    });
  });

  it("has nothing to blame outside every known repository", () => {
    expect(blameLocation("/elsewhere/a.ts", ["/work/app"])).toBeNull();
  });

  it("has nothing to blame at a repository's root itself", () => {
    expect(blameLocation("/work/app", ["/work/app"])).toBeNull();
  });
});

/** A fake realpath that records its calls. `/link/app` is a second spelling
 *  of `/real/app`; anything under `/real` or `/work` is its own real path, and
 *  nothing else exists. */
function recordingRealpath() {
  const calls: string[] = [];
  const realpath = (p: string): string | null => {
    calls.push(p);
    if (p === "/link/app" || p.startsWith("/link/app/")) return "/real/app" + p.slice(9);
    if (p.startsWith("/real/") || p.startsWith("/work/")) return p;
    return null;
  };
  return { realpath, calls };
}

/** A fake realpath that knows exactly the paths in `table`. */
function realpathFrom(table: Record<string, string>): (p: string) => string | null {
  return (p) => table[p] ?? null;
}

/** A realpath under which only /work exists, each path its own real path. */
const workOnly = (p: string): string | null => (p.startsWith("/work/") ? p : null);

/** Lets the locator's background resolutions finish. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

// Every spelling of a file finds the known repository holding it: what inline
// blame and "open to the repo of the active editor" both look up (#435).
describe("createRepoLocator", () => {
  it("finds the known repo through another spelling of it, either way round", () => {
    const locate = createRepoLocator(recordingRealpath().realpath);

    expect(locate("/real/app/src/a.ts", ["/link/app"])).toEqual({
      repo: "/link/app",
      filePath: "src/a.ts"
    });
    expect(locate("/link/app/src/a.ts", ["/real/app"])).toEqual({
      repo: "/real/app",
      filePath: "src/a.ts"
    });
  });

  it("takes the path inside the repo from the real path, spelled as git spells it", () => {
    const realpath = realpathFrom({
      "/SHORT~1/SRC/A.TS": "/real/app/src/a.ts",
      "/link/app": "/real/app"
    });

    expect(createRepoLocator(realpath)("/SHORT~1/SRC/A.TS", ["/link/app"])).toEqual({
      repo: "/link/app",
      filePath: "src/a.ts"
    });
  });

  it("resolves nothing when the path already starts with a known repo", () => {
    const { realpath, calls } = recordingRealpath();
    const locate = createRepoLocator(realpath);

    expect(locate("/work/app/src/a.ts", ["/work/app"])).toEqual({
      repo: "/work/app",
      filePath: "src/a.ts"
    });
    expect(locate("/work/app", ["/work/app"])).toBeNull();
    expect(calls).toEqual([]);
  });

  it("resolves a file only on its first lookup while the known repos stay the same", () => {
    const { realpath, calls } = recordingRealpath();
    const locate = createRepoLocator(realpath);
    const known = ["/link/app", "/work/other"];

    expect(locate("/real/app/src/a.ts", known)).toEqual({
      repo: "/link/app",
      filePath: "src/a.ts"
    });
    const firstLookupCalls = calls.length;
    for (let i = 0; i < 5; i++) {
      expect(locate("/real/app/src/a.ts", [...known])).toEqual({
        repo: "/link/app",
        filePath: "src/a.ts"
      });
    }

    expect(firstLookupCalls).toBeGreaterThan(0);
    expect(calls).toHaveLength(firstLookupCalls);
  });

  it("resolves a missed file only once too", () => {
    const { realpath, calls } = recordingRealpath();
    const locate = createRepoLocator(realpath);

    expect(locate("/real/elsewhere/a.ts", ["/link/app"])).toBeNull();
    const firstLookupCalls = calls.length;
    expect(locate("/real/elsewhere/a.ts", ["/link/app"])).toBeNull();

    expect(calls).toHaveLength(firstLookupCalls);
  });

  it("finds a repo added after the file was looked up and missed", () => {
    const locate = createRepoLocator(recordingRealpath().realpath);

    expect(locate("/real/app/src/a.ts", ["/work/other"])).toBeNull();
    expect(locate("/real/app/src/a.ts", ["/work/other", "/link/app"])).toEqual({
      repo: "/link/app",
      filePath: "src/a.ts"
    });
  });

  it("stops finding a repo once it is removed", () => {
    const locate = createRepoLocator(recordingRealpath().realpath);

    expect(locate("/real/app/src/a.ts", ["/link/app", "/work/other"])).not.toBeNull();
    expect(locate("/real/app/src/a.ts", ["/work/other"])).toBeNull();
  });

  it("chooses the deepest repo when nested repos are known by another spelling", () => {
    const locate = createRepoLocator(recordingRealpath().realpath);

    expect(locate("/real/app/sub/x.ts", ["/link/app", "/link/app/sub"])).toEqual({
      repo: "/link/app/sub",
      filePath: "x.ts"
    });
  });

  it("has nothing at another spelling of a repo's root itself", () => {
    expect(createRepoLocator(recordingRealpath().realpath)("/real/app", ["/link/app"])).toBeNull();
  });

  it("has nothing for a file outside every known repo, or one that cannot be resolved", () => {
    const locate = createRepoLocator(recordingRealpath().realpath);

    expect(locate("/real/elsewhere/a.ts", ["/link/app"])).toBeNull();
    expect(locate("/nowhere/a.ts", ["/link/app"])).toBeNull();
    expect(createRepoLocator(failingRealpath)("/real/app/a.ts", ["/link/app"])).toBeNull();
  });

  it("resolves a file that no longer exists through its nearest existing folder", () => {
    const realpath = realpathFrom({ "/link/app/src": "/real/app/src", "/real/app": "/real/app" });

    expect(createRepoLocator(realpath)("/link/app/src/gone.ts", ["/real/app"])).toEqual({
      repo: "/real/app",
      filePath: "src/gone.ts"
    });
  });

  it("passes over a known repo that cannot be resolved and finds the one that can", () => {
    const locate = createRepoLocator(recordingRealpath().realpath);

    expect(locate("/real/app/src/a.ts", ["/gone/repo", "/link/app"])).toEqual({
      repo: "/link/app",
      filePath: "src/a.ts"
    });
  });

  it("stops walking up a missing file at its drive, not at the drive's current folder", () => {
    // A bare "C:" names the drive's current folder, which here is a known repo.
    const realpath = realpathFrom({ "C:": "C:/work/repo", "C:/work/repo": "C:/work/repo" });

    expect(createRepoLocator(realpath)("C:/missing/a.ts", ["C:/work/repo"])).toBeNull();
  });

  it("resolves each known repo once for as long as the locator lives", () => {
    const calls: string[] = [];
    const table = realpathFrom({
      "/link/app": "/real/app",
      "/real/app": "/real/app",
      "/link/app/src": "/real/app/src"
    });
    const locate = createRepoLocator((p) => {
      calls.push(p);
      return table(p);
    });

    expect(locate("/link/app/src/a.ts", ["/real/app"])).toEqual({
      repo: "/real/app",
      filePath: "src/a.ts"
    });
    expect(locate("/link/app/src/b.ts", ["/real/app"])).toEqual({
      repo: "/real/app",
      filePath: "src/b.ts"
    });

    expect(calls.filter((c) => c === "/real/app")).toHaveLength(1);
  });
});

/** A locator over `realpath`, resolving repositories in the background
 *  through it too. */
function locatorOver(realpath: (p: string) => string | null) {
  return createRepoLocator(realpath, { repoRealpathInBackground: async (p) => realpath(p) });
}

// A nested worktree or clone the outer repository's spelling reaches, but that
// is known only by another spelling (git's, say): the file still goes to the
// innermost repository (#521), once the known repositories' real paths are in
// from the background (#622).
describe("createRepoLocator with a nested repo known by another spelling", () => {
  it("finds the nested repo, not the outer one the path starts with", async () => {
    const locate = locatorOver(recordingRealpath().realpath);
    locate("/link/app/wt/src/x.ts", ["/link/app", "/real/app/wt"]);
    await settled();

    expect(locate("/link/app/wt/src/x.ts", ["/link/app", "/real/app/wt"])).toEqual({
      repo: "/real/app/wt",
      filePath: "src/x.ts"
    });
  });

  it("answers from the strings until the real paths are in, without resolving on the call", () => {
    const { realpath, calls } = recordingRealpath();
    const locate = createRepoLocator(realpath, { repoRealpathInBackground: async () => null });

    expect(locate("/link/app/wt/src/x.ts", ["/link/app", "/real/app/wt"])).toEqual({
      repo: "/link/app",
      filePath: "wt/src/x.ts"
    });
    expect(calls).toEqual([]);
  });

  it("has nothing at the nested repo's root itself", async () => {
    const locate = locatorOver(recordingRealpath().realpath);
    locate("/link/app/wt", ["/link/app", "/real/app/wt"]);
    await settled();

    expect(locate("/link/app/wt", ["/link/app", "/real/app/wt"])).toBeNull();
  });

  it("keeps the outer repo for a file outside the nested one", async () => {
    const locate = locatorOver(recordingRealpath().realpath);
    locate("/link/app/src/a.ts", ["/link/app", "/real/app/wt"]);
    await settled();

    expect(locate("/link/app/src/a.ts", ["/link/app", "/real/app/wt"])).toEqual({
      repo: "/link/app",
      filePath: "src/a.ts"
    });
  });

  it("does not resolve the file when no known repo lies inside the outer one on disk", async () => {
    const { realpath, calls } = recordingRealpath();
    const locate = locatorOver(realpath);
    locate("/link/app/src/b.ts", ["/link/app", "/work/other"]);
    await settled();

    expect(locate("/link/app/src/a.ts", ["/link/app", "/work/other"])).toEqual({
      repo: "/link/app",
      filePath: "src/a.ts"
    });
    expect(calls).not.toContain("/link/app/src/a.ts");
  });

  it("does not resolve the file for a nested repo spelled the same way as the outer one", async () => {
    const { realpath, calls } = recordingRealpath();
    const locate = locatorOver(realpath);
    locate("/work/app/src/b.ts", ["/work/app", "/work/app/sub"]);
    await settled();

    expect(locate("/work/app/src/a.ts", ["/work/app", "/work/app/sub"])).toEqual({
      repo: "/work/app",
      filePath: "src/a.ts"
    });
    expect(calls).not.toContain("/work/app/src/a.ts");
  });
});

/** Nothing under //host resolves; the root and the drive resolve to C:'s
 *  root, as on Windows, and C:/host is a known repo there. */
function offlineShare() {
  const calls: string[] = [];
  const table: Record<string, string> = {
    "/": "C:/",
    "\\": "C:/",
    "C:": "C:/",
    "C:/": "C:/",
    "C:/host": "C:/host"
  };
  const realpath = (p: string): string | null => {
    calls.push(p);
    return table[p] ?? null;
  };
  return { realpath, calls };
}

// A UNC path on a share that cannot be reached: the walk up a missing file stops
// at the share, never resolving the server alone or the root, which Windows
// takes for the current drive's root (#522).
describe("createRepoLocator on a UNC path", () => {
  const neverResolved = ["/", "\\", "//", "//host", "\\\\", "\\\\host", "C:", "C:/", "C:\\"];

  it("finds nothing for a file on an unreachable share, stopping at the share", () => {
    const { realpath, calls } = offlineShare();

    expect(createRepoLocator(realpath)("//host/share/a.ts", ["C:/host"])).toBeNull();
    for (const p of neverResolved) expect(calls).not.toContain(p);
    expect(calls).toContain("//host/share/a.ts");
  });

  it("stops at the share for the backslash spelling too", () => {
    const { realpath, calls } = offlineShare();

    expect(createRepoLocator(realpath)("\\\\host\\share\\a.ts", ["C:/host"])).toBeNull();
    for (const p of neverResolved) expect(calls).not.toContain(p);
  });

  it("still resolves a missing file on a reachable share through its nearest folder", () => {
    const realpath = realpathFrom({
      "//host/share/repo": "//host/share/repo",
      "Z:/repo": "//host/share/repo"
    });

    expect(createRepoLocator(realpath)("//host/share/repo/gone.ts", ["Z:/repo"])).toEqual({
      repo: "Z:/repo",
      filePath: "gone.ts"
    });
  });
});

describe("rememberingFailures", () => {
  it("answers a failed path from memory until the retry time has passed", () => {
    const clock = { now: 0 };
    const calls: string[] = [];
    const realpath = rememberingFailures(
      (p) => {
        calls.push(p);
        return null;
      },
      () => clock.now
    );

    expect(realpath("/gone")).toBeNull();
    clock.now = 29_999;
    expect(realpath("/gone")).toBeNull();
    expect(calls).toEqual(["/gone"]);
    clock.now = 30_000;
    expect(realpath("/gone")).toBeNull();
    expect(calls).toEqual(["/gone", "/gone"]);
  });

  it("waits 30 seconds before trying a failed path again", () => {
    expect(REALPATH_RETRY_MS).toBe(30_000);
  });

  it("answers a failed path by its last real path while the failure is remembered (#624)", () => {
    const clock = { now: 0 };
    const state = { mounted: true };
    // S1 and S2 are two spellings of R; S1 is on a share that goes off line.
    const realpath = rememberingFailures(
      (p) => (p === "/S1" ? (state.mounted ? "/R" : null) : p === "/S2" ? "/R" : null),
      () => clock.now
    );
    expect(reposNotYetKnown(["/S1"], [], realpath)).toEqual(["/S1"]);
    state.mounted = false;
    clock.now = 1_000;
    expect(realpath("/S1")).toBe("/R");
    clock.now = 20_000;

    expect(reposNotYetKnown(["/S2"], ["/S1"], realpath)).toEqual([]);
  });

  it("still matches nothing for a known repo that never resolved", () => {
    const realpath = rememberingFailures((p) => (p === "/S2" ? "/R" : null));

    expect(reposNotYetKnown(["/S2"], ["/S1"], realpath)).toEqual(["/S2"]);
  });

  it("does not remember a path that resolved", () => {
    const calls: string[] = [];
    const realpath = rememberingFailures((p) => {
      calls.push(p);
      return p;
    });

    expect(realpath("/here")).toBe("/here");
    expect(realpath("/here")).toBe("/here");
    expect(calls).toEqual(["/here", "/here"]);
  });
});

/** "//nas/repo" resolves only while `mounted`, to /real/app; anything under
 *  /real is its own real path. Counts the calls for the share. */
function nasRealpath() {
  const state = { mounted: false, nasCalls: 0 };
  const realpath = (p: string): string | null => {
    if (p === "//nas/repo") {
      state.nasCalls++;
      return state.mounted ? "/real/app" : null;
    }
    return p.startsWith("/real/") ? p : null;
  };
  return { realpath, state };
}

// A known repository on a share that is off line: resolving it blocks the
// extension host for about 21 seconds a time, so a failure is not retried for
// every new file, nor by every mirror pass (#522).
describe("createRepoLocator with a known repo off line", () => {
  it("tries an off-line repo once per retry time, across new files and the mirror", () => {
    const { realpath, state } = nasRealpath();
    const clock = { now: 0 };
    const now = () => clock.now;
    const repoRealpath = rememberingFailures(realpath, now);
    const locate = createRepoLocator(realpath, { now, repoRealpath });
    const known = ["//nas/repo"];

    expect(locate("/real/elsewhere/a.ts", known)).toBeNull();
    expect(state.nasCalls).toBe(1);
    clock.now = 10_000;
    expect(locate("/real/elsewhere/b.ts", known)).toBeNull();
    expect(locate("/real/elsewhere/c.ts", known)).toBeNull();
    expect(reposNotYetKnown(["/real/new"], known, repoRealpath)).toEqual(["/real/new"]);
    expect(state.nasCalls).toBe(1);

    clock.now = 30_000;
    expect(locate("/real/elsewhere/d.ts", known)).toBeNull();
    expect(state.nasCalls).toBe(2);
  });

  it("finds the repo once its share is back, with the known repos unchanged", () => {
    const { realpath, state } = nasRealpath();
    const clock = { now: 0 };
    const locate = createRepoLocator(realpath, { now: () => clock.now });
    const known = ["//nas/repo"];

    expect(locate("/real/app/src/a.ts", known)).toBeNull();
    state.mounted = true;
    clock.now = REALPATH_RETRY_MS;

    expect(locate("/real/app/src/a.ts", known)).toEqual({
      repo: "//nas/repo",
      filePath: "src/a.ts"
    });
  });

  it("finds a file again once a repo that failed resolves, with the known repos unchanged (#624)", () => {
    // //nas/sub is a repo nested in /real/app on disk, its share off line at
    // first; the file is spelled through a link, so it is resolved on disk.
    const state = { mounted: false };
    const clock = { now: 0 };
    const locate = createRepoLocator(
      (p) =>
        ({
          "/link/app/sub/x.ts": "/real/app/sub/x.ts",
          "/real/app": "/real/app",
          "//nas/sub": state.mounted ? "/real/app/sub" : undefined
        })[p] ?? null,
      { now: () => clock.now }
    );
    const known = ["/real/app", "//nas/sub"];

    expect(locate("/link/app/sub/x.ts", known)).toEqual({
      repo: "/real/app",
      filePath: "sub/x.ts"
    });
    state.mounted = true;
    clock.now = REALPATH_RETRY_MS - 1;
    expect(locate("/link/app/sub/x.ts", known)).toEqual({
      repo: "/real/app",
      filePath: "sub/x.ts"
    });
    clock.now = REALPATH_RETRY_MS;

    expect(locate("/link/app/sub/x.ts", known)).toEqual({ repo: "//nas/sub", filePath: "x.ts" });
  });

  it("never resolves an off-line repo on the calling thread for a file its string places in a local one (#622)", async () => {
    // L is local; O is off line, whether asked directly or in the background.
    const L = "/work/app";
    const O = "//nas/repo";
    const syncCalls: string[] = [];
    const backgroundCalls: string[] = [];
    const clock = { now: 0 };
    const locate = createRepoLocator(
      (p) => {
        syncCalls.push(p);
        return workOnly(p);
      },
      {
        now: () => clock.now,
        repoRealpathInBackground: async (p) => {
          backgroundCalls.push(p);
          return workOnly(p);
        }
      }
    );

    for (let t = 0; t <= 60_000; t += 1_000) {
      clock.now = t;
      const file = `${L}/src/f${t % 7_000}.ts`;
      expect(locate(file, [L, O])).toEqual({ repo: L, filePath: file.slice(L.length + 1) });
      await settled(); // eslint-disable-line no-await-in-loop -- each query after the background caught up, as over time
    }

    expect(syncCalls.filter((p) => p === O)).toEqual([]);
    expect(backgroundCalls).toContain(O);
  });

  it("keeps a miss no failure led to for as long as the known repos stay the same", () => {
    const { realpath, state } = nasRealpath();
    state.mounted = true;
    const clock = { now: 0 };
    const calls: string[] = [];
    const locate = createRepoLocator(
      (p) => {
        calls.push(p);
        return realpath(p);
      },
      { now: () => clock.now }
    );

    expect(locate("/real/elsewhere/a.ts", ["//nas/repo"])).toBeNull();
    const firstLookupCalls = calls.length;
    clock.now = 10 * REALPATH_RETRY_MS;
    expect(locate("/real/elsewhere/a.ts", ["//nas/repo"])).toBeNull();

    expect(calls).toHaveLength(firstLookupCalls);
  });
});

// The built-in git extension can report a repository that the workspace search
// already added under another spelling; it is not added a second time (#435).
describe("reposNotYetKnown", () => {
  it("leaves out a path that is another spelling of a known repo", () => {
    expect(reposNotYetKnown(["/link/repo"], ["/real/repo"], fakeRealpath)).toEqual([]);
  });

  it("leaves out a path known as spelled, without resolving it", () => {
    expect(reposNotYetKnown(["/real/repo"], ["/real/repo"], failingRealpath)).toEqual([]);
  });

  it("keeps a path no known repo corresponds to, even one that cannot be resolved", () => {
    expect(reposNotYetKnown(["/other", "/real/repo"], ["/real/repo"], fakeRealpath)).toEqual([
      "/other"
    ]);
    expect(reposNotYetKnown(["/missing"], [], failingRealpath)).toEqual(["/missing"]);
  });

  it("keeps only the first of two spellings of one new repo", () => {
    expect(reposNotYetKnown(["/real/repo", "/link/repo"], [], fakeRealpath)).toEqual([
      "/real/repo"
    ]);
  });
});

describe("reposNotYetKnown (real file system)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmrf(d);
  });

  function makeRepoDir(): { parent: string; repo: string } {
    const parent = makeTempDir("ging repo mirror ");
    dirs.push(parent);
    const repo = path.join(parent, "repo");
    fs.mkdirSync(repo);
    return { parent, repo };
  }

  it("does not add the git spelling of a repo known through a junction or symlink", () => {
    const { parent, repo } = makeRepoDir();
    const link = path.join(parent, "link");
    fs.symlinkSync(repo, link, "junction");

    expect(reposNotYetKnown([toRepoPath(repo)], [toRepoPath(link)])).toEqual([]);
  });

  it("does not add the git spelling of a repo known in another letter case, on Windows", (ctx) => {
    if (process.platform !== "win32") ctx.skip("paths differing in case are different paths");
    const { repo } = makeRepoDir();

    expect(reposNotYetKnown([toRepoPath(repo)], [toRepoPath(repo).toUpperCase()])).toEqual([]);
  });

  it("adds a repo that is not known under any spelling", () => {
    const { parent, repo } = makeRepoDir();
    const other = path.join(parent, "other");
    fs.mkdirSync(other);

    expect(reposNotYetKnown([toRepoPath(other)], [toRepoPath(repo)])).toEqual([toRepoPath(other)]);
  });
});
