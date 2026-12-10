import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";

import {
  identifyRepository,
  loadWorktrees,
  worktreeUnusable
} from "@ging/core/extension/repoWorktrees";
import type { WorktreeEntry } from "@ging/shared/backend/types";

import { bareGit, git, makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// A repository's identity and worktrees, as the desktop host's Tabs ask for
// them (#506), against real git.

let repo: string;
let linked: string;
let link: string;
let bare: string;
let bareLinked: string;
let plain: string;

beforeAll(() => {
  repo = toRepoPath(makeRepo());
  linked = `${repo}-wt-linked`;
  git(["worktree", "add", linked, "-b", "linked"], repo);
  link = `${repo}-link`;
  fs.symlinkSync(linked, link, "junction");
  bare = toRepoPath(makeTempDir("ging-bare-")) + "/project.git";
  git(["clone", "--bare", repo, bare], repo);
  bareLinked = `${bare}-wt`;
  bareGit(["worktree", "add", bareLinked, "main"], bare);
  plain = toRepoPath(makeTempDir("ging-not-a-repo-"));
});

/** The working tree of a submodule of `repo`'s, in a superproject of its
 *  own, gone once the test is. */
function submodule(): string {
  const superproject = toRepoPath(makeRepo());
  onTestFinished(() => rmrf(superproject));
  git(["-c", "protocol.file.allow=always", "submodule", "add", repo, "sub"], superproject);
  return `${superproject}/sub`;
}

afterAll(() => {
  fs.unlinkSync(link);
  for (const dir of [linked, repo, bareLinked, bare, plain]) rmrf(dir);
});

describe("identifyRepository", () => {
  it("answers the same repository for its main worktree and a linked one, whatever the spelling", async () => {
    const fromMain = await identifyRepository(repo, "git");
    const fromLinked = await identifyRepository(linked, "git");
    const fromLink = await identifyRepository(link, "git");

    expect(fromMain).not.toBeNull();
    expect(fromLinked!.key).toBe(fromMain!.key);
    expect(fromLink!.key).toBe(fromMain!.key);
    expect(fromLinked!.main).toBe(repo);
    expect(fromLinked!.worktrees.map((w) => w.path)).toEqual([repo, linked]);
  });

  it("has no main worktree for a bare repository's linked one", async () => {
    const identity = await identifyRepository(bareLinked, "git");

    expect(identity!.main).toBeNull();
    expect(identity!.worktrees[0]).toMatchObject({ bare: true });
  });

  it("has no main worktree for a submodule, whose git dir git lists in its place", async () => {
    const sub = submodule();
    const identity = await identifyRepository(sub, "git");

    expect(identity).not.toBeNull();
    expect(identity!.main).toBeNull();
  });

  it("lists a submodule's own working tree first, not the git dir git lists in its place (#612)", async () => {
    const sub = submodule();
    const identity = await identifyRepository(sub, "git");

    expect(identity!.worktrees.map((w) => w.path)).toEqual([sub]);
  });

  // A main folder on a disk gone away: git's check of it never answers. The
  // fake git stands for that, and is the real one for every other run.
  it.skipIf(process.platform === "win32")(
    "answers within its deadline when the main folder's check never does, the main kept as listed (#612)",
    async () => {
      const dir = toRepoPath(makeTempDir("ging-hanging-git-"));
      onTestFinished(() => rmrf(dir));
      const hanging = path.join(dir, "git");
      fs.writeFileSync(
        hanging,
        `#!/bin/sh\ncase "$*" in\n  *--is-inside-work-tree*) exec sleep 600 ;;\nesac\nexec git "$@"\n`,
        { mode: 0o755 }
      );
      const started = Date.now();

      const identity = await identifyRepository(linked, hanging, 2000);

      expect(Date.now() - started).toBeLessThan(4000);
      expect(identity).not.toBeNull();
      expect(identity!.main).toBe(repo);
      expect(identity!.worktrees.map((w) => w.path)).toEqual([repo, linked]);
    },
    15_000
  );

  it("answers null for a folder in no repository", async () => {
    expect(await identifyRepository(plain, "git")).toBeNull();
  });
});

describe("loadWorktrees", () => {
  it("lists a submodule's own working tree first, not the git dir git lists in its place (#612)", async () => {
    const sub = submodule();

    const listed = await loadWorktrees(simpleGit(sub));

    expect(listed.map((w) => w.path)).toEqual([sub]);
    expect(listed[0]).toMatchObject({ bare: false, branch: "main" });
  });

  it("lists a repository's worktrees as git does, the main one first", async () => {
    expect((await loadWorktrees(simpleGit(linked))).map((w) => w.path)).toEqual([repo, linked]);
  });
});

/** A worktree as listed, with nothing more said of it. */
const entry = (folder: string, flags: Partial<WorktreeEntry> = {}): WorktreeEntry => ({
  path: folder,
  head: null,
  branch: null,
  detached: false,
  bare: false,
  locked: false,
  lockedReason: null,
  prunable: false,
  prunableReason: null,
  ...flags
});

describe("worktreeUnusable", () => {
  it("lets a working tree be switched to", async () => {
    expect(await worktreeUnusable(entry(linked), repo, "git")).toBeNull();
  });

  it("refuses a bare one and a prunable one without looking", async () => {
    expect(await worktreeUnusable(entry(bare, { bare: true }), repo, "git")).toBe("bare");
    expect(await worktreeUnusable(entry(linked, { prunable: true }), repo, "git")).toBe("prunable");
  });

  it("says a folder that is not there is missing, and one that is no working tree's top is not one", async () => {
    expect(await worktreeUnusable(entry(`${plain}/gone`), repo, "git")).toBe("missing");
    expect(await worktreeUnusable(entry(plain), repo, "git")).toBe("notWorkingTree");
  });

  it("refuses a listed folder that is now another repository's working tree", async () => {
    // A worktree's folder replaced since it was listed: here, another
    // repository altogether, at the top of its own working tree.
    const other = toRepoPath(makeRepo());
    try {
      expect(await worktreeUnusable(entry(other), repo, "git")).toBe("otherRepository");
      // From a linked worktree of the same repository, its main one is its own.
      expect(await worktreeUnusable(entry(repo), linked, "git")).toBeNull();
    } finally {
      rmrf(other);
    }
  });
});
