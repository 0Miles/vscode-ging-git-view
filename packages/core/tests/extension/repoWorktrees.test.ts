import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  identifyRepository,
  listedWorktreeUnusable,
  loadWorktrees,
  storedWorktreeUnusable,
  worktreeUnusable,
  worktreeUnusableIn
} from "@ging/core/extension/repoWorktrees";
import type { WorktreeEntry } from "@ging/shared/backend/types";

import {
  bareGit,
  commondirGone,
  git,
  invalidPath,
  makeRepo,
  makeTempDir,
  rmrf,
  toRepoPath
} from "@ging/core/tests/helpers";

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

/** A repository whose git dir is apart from its working tree `work`, as `git
 *  init --separate-git-dir` makes it, with a linked worktree. */
function separateGitDir() {
  const base = toRepoPath(makeTempDir("ging-separate-"));
  onTestFinished(() => rmrf(base));
  const [gitDir, work, linkedWork] = [`${base}/sep.git`, `${base}/work`, `${base}/beside`];
  git(["init", "--template=", "-b", "main", `--separate-git-dir=${gitDir}`, work], base);
  const as = ["-c", "user.email=t@t.com", "-c", "user.name=T"];
  git([...as, "commit", "--no-gpg-sign", "--allow-empty", "-m", "init"], work);
  git(["worktree", "add", linkedWork, "-b", "beside"], work);
  return { gitDir, work, linked: linkedWork };
}

/** How one read of the worktree list goes (`gitListing`). */
type Listing = Error | { after: number; error: Error } | "hangs";

/** A git whose reads of the worktree list go as `reads` says, one each — fail
 *  with an error's message, at once or `after` so many seconds, or never end —
 *  before the rest, like every other run, reach the real one; and how many of
 *  them there were. A shell script, so not for Windows. */
function gitListing(...reads: Listing[]): { gitPath: string; reads: () => number } {
  const dir = toRepoPath(makeTempDir("ging-listing-git-"));
  onTestFinished(() => rmrf(dir));
  reads.forEach((read, i) => {
    if (read === "hangs") fs.writeFileSync(`${dir}/hangs-${i + 1}`, "");
    else {
      const { after, error } = read instanceof Error ? { after: 0, error: read } : read;
      fs.writeFileSync(`${dir}/after-${i + 1}`, String(after));
      fs.writeFileSync(`${dir}/fails-${i + 1}`, error.message);
    }
  });
  fs.writeFileSync(`${dir}/reads`, "");
  const gitPath = `${dir}/git`;
  fs.writeFileSync(
    gitPath,
    `#!/bin/sh
case "$*" in
  *"worktree list"*)
    echo read >> "${dir}/reads"
    n=$(($(wc -l < "${dir}/reads")))
    if [ -f "${dir}/hangs-$n" ]; then exec sleep 600; fi
    if [ -f "${dir}/fails-$n" ]; then
      sleep "$(cat "${dir}/after-$n")"
      cat "${dir}/fails-$n" >&2
      exit 128
    fi ;;
esac
exec git "$@"
`,
    { mode: 0o755 }
  );
  return {
    gitPath,
    reads: () => fs.readFileSync(`${dir}/reads`, "utf8").split("\n").length - 1
  };
}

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

  it("lists the working tree of a repository whose git dir is apart from it first, not that git dir, and has no main one (#763)", async () => {
    const { gitDir, work, linked: beside } = separateGitDir();

    const identity = await identifyRepository(work, "git");
    expect(identity!.worktrees.map((w) => [w.path, w.branch])).toEqual([
      [work, "main"],
      [beside, "beside"]
    ]);
    expect(identity!.main).toBeNull();
    // A folder inside it says the same.
    fs.mkdirSync(path.join(work, "inside"));
    const fromInside = await identifyRepository(path.join(work, "inside"), "git");
    expect(fromInside!.worktrees[0].path).toBe(work);

    // Nothing there tells where that working tree is: the git dir is still
    // no worktree.
    for (const folder of [beside, gitDir]) {
      const other = await identifyRepository(folder, "git"); // eslint-disable-line no-await-in-loop -- two reads, one after the other
      expect(other!.worktrees.map((w) => w.path)).toEqual([beside]);
      expect(other!.main).toBeNull();
    }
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

  describe.skipIf(process.platform === "win32")("a worktree removed meanwhile (#800)", () => {
    it.each([
      ["the last one", invalidPath("/r/.git/worktrees")],
      ["not the last one", invalidPath("/r/.git/worktrees/gone")],
      ["commondir", commondirGone(".git/worktrees/gone")]
    ])("lists the worktrees again (%s)", async (_, error) => {
      const { gitPath, reads } = gitListing(error);

      const identity = await identifyRepository(repo, gitPath);

      expect(identity).toEqual(await identifyRepository(repo, "git"));
      expect(identity!.worktrees.map((w) => w.path)).toEqual([repo, linked]);
      expect(reads()).toBe(2);
    });

    it.each([
      ["another error, not read again", [new Error("fatal: bad object HEAD")], 1],
      [
        "failing again, not read a third time",
        [invalidPath("/r/.git/worktrees"), invalidPath("/r/.git/worktrees")],
        2
      ]
    ])("answers null as before (%s)", async (_, errors, times) => {
      const { gitPath, reads } = gitListing(...errors);

      expect(await identifyRepository(repo, gitPath)).toBeNull();
      expect(reads()).toBe(times);
    });

    // The first read takes half of the deadline: a second one given a deadline
    // of its own would end at 6 s.
    it.each<[string, Listing[], number]>([
      ["the first read", ["hangs"], 1],
      ["the second", [{ after: 2, error: invalidPath("/r/.git/worktrees") }, "hangs"], 2]
    ])(
      "answers null within its one deadline when %s never ends",
      async (_, listing, times) => {
        const { gitPath, reads } = gitListing(...listing);
        const started = Date.now();

        expect(await identifyRepository(repo, gitPath, 4000)).toBeNull();
        expect(Date.now() - started).toBeLessThan(5000);
        expect(reads()).toBe(times);
      },
      15_000
    );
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

/** The key `identifyRepository` answers for the repository at `folder`. */
const keyOf = async (folder: string): Promise<string> =>
  (await identifyRepository(folder, "git"))!.key;

describe("listedWorktreeUnusable", () => {
  it("lets a listed worktree be offered unless it is bare or prunable", () => {
    expect(listedWorktreeUnusable(entry(linked))).toBeNull();
    expect(listedWorktreeUnusable(entry(linked, { locked: true }))).toBeNull();
    expect(listedWorktreeUnusable(entry(bare, { bare: true }))).toBe("bare");
    expect(listedWorktreeUnusable(entry(linked, { prunable: true }))).toBe("prunable");
  });
});

describe("worktreeUnusable", () => {
  it("lets a working tree be switched to", async () => {
    expect(await worktreeUnusable(entry(linked), await keyOf(repo), "git")).toBeNull();
  });

  it("refuses a bare one and a prunable one without looking", async () => {
    const key = await keyOf(repo);
    expect(await worktreeUnusable(entry(bare, { bare: true }), key, "git")).toBe("bare");
    expect(await worktreeUnusable(entry(linked, { prunable: true }), key, "git")).toBe("prunable");
  });

  it("says a folder that is not there is missing, and one that is no working tree's top is not one", async () => {
    const key = await keyOf(repo);
    expect(await worktreeUnusable(entry(`${plain}/gone`), key, "git")).toBe("missing");
    expect(await worktreeUnusable(entry(plain), key, "git")).toBe("notWorkingTree");
  });

  it("refuses a listed folder that is now another repository's working tree", async () => {
    // A worktree's folder replaced since it was listed: here, another
    // repository altogether, at the top of its own working tree.
    const other = toRepoPath(makeRepo());
    try {
      expect(await worktreeUnusable(entry(other), await keyOf(repo), "git")).toBe(
        "otherRepository"
      );
      // Told from a linked worktree of the same repository, its main one is its own.
      expect(await worktreeUnusable(entry(repo), await keyOf(linked), "git")).toBeNull();
    } finally {
      rmrf(other);
    }
  });
});

// The checks before a Tab shows a worktree (#610): told by the repository's
// key, its worktrees listed from there.
describe("worktreeUnusableIn", () => {
  /** A repository of its own with two linked worktrees, gone with the test. */
  const twoLinked = () => {
    const main = toRepoPath(makeRepo());
    const [one, two] = [`${main}-one`, `${main}-two`];
    git(["worktree", "add", "-q", one, "-b", "one"], main);
    git(["worktree", "add", "-q", two, "-b", "two"], main);
    onTestFinished(() => [one, two, main].forEach(rmrf));
    return { main, one, two };
  };

  it("lets another worktree be switched to once the one shown was deleted, not another repository's", async () => {
    const { main, one, two } = twoLinked();
    // The key the Tab on `one` was opened with.
    const key = await keyOf(one);
    rmrf(one);

    expect(await worktreeUnusableIn(two, key, "git")).toBeNull();
    expect(await worktreeUnusableIn(main, key, "git")).toBeNull();
    // The one deleted: git would prune it.
    expect(await worktreeUnusableIn(one, key, "git")).toBe("prunable");
  });

  it("lets a listed worktree named through a link be switched to", async () => {
    expect(await worktreeUnusableIn(link, await keyOf(repo), "git")).toBeNull();
  });

  it("lets a listed worktree named through a link be switched to where the OS cannot resolve it, by Node's own resolution", async () => {
    const key = await keyOf(repo);
    // As on some network drives and RAM disks: the OS's realpath fails.
    const native = vi
      .spyOn(fs.promises, "realpath")
      .mockRejectedValue(Object.assign(new Error("EISDIR"), { code: "EISDIR" }));
    onTestFinished(() => native.mockRestore());

    expect(await worktreeUnusableIn(link, key, "git")).toBeNull();
    expect(native).toHaveBeenCalled();
  });

  it("refuses the bare repository a linked worktree of it is listed with, named through a link too", async () => {
    const key = await keyOf(bareLinked);
    const bareLink = `${bare}-link`;
    fs.symlinkSync(bare, bareLink, "junction");
    onTestFinished(() => fs.unlinkSync(bareLink));

    expect(await worktreeUnusableIn(bare, key, "git")).toBe("bare");
    expect(await worktreeUnusableIn(bareLink, key, "git")).toBe("bare");
    expect(await worktreeUnusableIn(bareLinked, key, "git")).toBeNull();
  });

  it("refuses a working tree of the repository moved or copied by hand, which git does not list", async () => {
    const { main, one, two } = twoLinked();
    const [moved, copied] = [`${main}-moved`, `${main}-copied`];
    onTestFinished(() => [moved, copied].forEach(rmrf));
    const key = await keyOf(main);
    fs.renameSync(one, moved);
    fs.cpSync(two, copied, { recursive: true });

    expect(await worktreeUnusableIn(moved, key, "git")).toBe("notListed");
    expect(await worktreeUnusableIn(copied, key, "git")).toBe("notListed");
    // Listed where it was, and gone from there: git would prune it.
    expect(await worktreeUnusableIn(one, key, "git")).toBe("prunable");
  });

  it("refuses a listed worktree replaced since: by another repository, by a plain folder, or by nothing", async () => {
    const { main, one, two } = twoLinked();
    const third = `${main}-three`;
    git(["worktree", "add", "-q", third, "-b", "three"], main);
    onTestFinished(() => rmrf(third));
    const key = await keyOf(main);
    // Another repository's working tree in its place: git still lists it.
    rmrf(one);
    git(["init", "-q", one], main);
    // Locked, git never marks it prunable: a plain folder in its place, and none.
    git(["worktree", "lock", two], main);
    rmrf(two);
    fs.mkdirSync(two);
    git(["worktree", "lock", third], main);
    rmrf(third);

    expect(await worktreeUnusableIn(one, key, "git")).toBe("otherRepository");
    expect(await worktreeUnusableIn(two, key, "git")).toBe("notWorkingTree");
    expect(await worktreeUnusableIn(third, key, "git")).toBe("missing");
  });

  it("refuses a folder git does not list as the repository's", async () => {
    const other = toRepoPath(makeRepo());
    onTestFinished(() => rmrf(other));
    const key = await keyOf(repo);

    expect(await worktreeUnusableIn(other, key, "git")).toBe("otherRepository");
    expect(await worktreeUnusableIn(plain, key, "git")).toBe("notWorkingTree");
    expect(await worktreeUnusableIn(`${plain}/gone`, key, "git")).toBe("missing");
  });

  describe.skipIf(process.platform === "win32")("a worktree removed meanwhile (#800)", () => {
    /** A repository's key, and a copy made by hand of a worktree of it: only
     *  the list tells that it is `notListed`. */
    const copiedByHand = async () => {
      const { main, one } = twoLinked();
      const copied = `${main}-copied`;
      onTestFinished(() => rmrf(copied));
      fs.cpSync(one, copied, { recursive: true });
      return { copied, key: await keyOf(main) };
    };

    // Asked from the common dir, git names the folder relative to it.
    it.each([
      ["the last one", invalidPath("/r/.git/worktrees")],
      ["not the last one", invalidPath("/r/.git/worktrees/gone")],
      ["commondir", commondirGone("worktrees/gone")]
    ])("lists the worktrees again (%s)", async (_, error) => {
      const { copied, key } = await copiedByHand();
      const { gitPath, reads } = gitListing(error);

      expect(await worktreeUnusableIn(copied, key, gitPath)).toBe("notListed");
      expect(reads()).toBe(2);
    });

    // Its deadline is 5 s: a second read given one of its own would end at 7.5.
    it.each<[string, Listing[], number]>([
      ["another error, not read again", [new Error("fatal: bad object HEAD")], 1],
      [
        "failing again, not read a third time",
        [invalidPath("/r/.git/worktrees"), invalidPath("/r/.git/worktrees")],
        2
      ],
      ["never ending, not read again", ["hangs"], 1],
      [
        "never ending the second time, within the one deadline",
        [{ after: 2.5, error: invalidPath("/r/.git/worktrees") }, "hangs"],
        2
      ]
    ])(
      "leaves the disk and the common dir to tell, as before (%s)",
      async (_, listing, times) => {
        const { copied, key } = await copiedByHand();
        const { gitPath, reads } = gitListing(...listing);
        const started = Date.now();

        expect(await worktreeUnusableIn(copied, key, gitPath)).toBeNull();
        expect(Date.now() - started).toBeLessThan(6500);
        expect(reads()).toBe(times);
      },
      15_000
    );
  });
});

describe("storedWorktreeUnusable", () => {
  it("says a stored folder that is no working tree's top is not one, its repository gone or not (#610)", async () => {
    const inside = `${repo}/inside`;
    fs.mkdirSync(inside, { recursive: true });
    onTestFinished(() => rmrf(inside));

    expect(await storedWorktreeUnusable(entry(inside), repo, "git")).toBe("notWorkingTree");
    expect(await storedWorktreeUnusable(entry(inside), `${plain}/gone`, "git")).toBe(
      "notWorkingTree"
    );
    // A working tree's top, its repository not to be told: another's.
    expect(await storedWorktreeUnusable(entry(linked), `${plain}/gone`, "git")).toBe(
      "otherRepository"
    );
    expect(await storedWorktreeUnusable(entry(linked), repo, "git")).toBeNull();
  });
});
