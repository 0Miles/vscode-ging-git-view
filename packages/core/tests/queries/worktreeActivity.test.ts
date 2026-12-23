import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { worktreeActivity } from "@ging/core/backend/queries/worktreeActivity";

import {
  dateLastReflogEntry,
  git,
  makeMergeConflict,
  makeRepo,
  makeTempDir,
  out,
  rmrf
} from "@ging/core/tests/helpers";

// When a worktree last changed (#763), read from real repositories: HEAD's
// last reflog entry (#764) and the commits dated by hand, the files' mtimes set
// with `utimes`.

/** When HEAD last moved, by its reflog. */
const MOVED = Date.UTC(2026, 0, 10, 12, 0, 0);
/** What the HEAD commit is dated, which a reflog overrules. */
const COMMITTED = Date.UTC(2026, 0, 7, 12, 0, 0);
const BEFORE = Date.UTC(2026, 0, 5, 8, 0, 0);
const AFTER = Date.UTC(2026, 0, 20, 9, 30, 0);
const LATER = Date.UTC(2026, 0, 25, 9, 30, 0);

/** A repository whose one commit, holding `f`, is dated `COMMITTED`, and
 *  whose HEAD last moved at `MOVED`. */
function datedRepo(): string {
  const repo = makeRepo();
  onTestFinished(() => rmrf(repo));
  amendDated(repo, COMMITTED);
  moved(repo, MOVED);
  return repo;
}

/** HEAD's reflog in the worktree `repo`. */
const reflog = (repo: string) =>
  path.resolve(repo, out(repo, "rev-parse", "--git-dir"), "logs", "HEAD");

/** Have HEAD last moved at `at` in the worktree `repo`, by the last entry of
 *  its reflog. */
const moved = (repo: string, at: number) => dateLastReflogEntry(repo, at);

/** Date `repo`'s HEAD commit: committed at `at`, authored long before. */
function amendDated(repo: string, at: number) {
  const env = "GIT_COMMITTER_DATE";
  const had = process.env[env];
  process.env[env] = `${at / 1000} +0000`;
  try {
    git(["commit", "--amend", "--no-edit", "--date=2020-01-01T00:00:00Z"], repo);
  } finally {
    if (had === undefined) delete process.env[env];
    else process.env[env] = had;
  }
}

/** Write `file` in `repo`, last modified at `at`. */
function write(repo: string, file: string, at: number, content = "changed") {
  const full = path.join(repo, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  fs.utimesSync(full, at / 1000, at / 1000);
}

const activity = (repo: string) => worktreeActivity({ gitPath: "git", repoPath: repo });

describe("worktreeActivity (real git)", () => {
  it("is when HEAD last moved in a clean worktree, whatever its commit is dated and whenever its files were written", async () => {
    const repo = datedRepo();
    write(repo, "f", AFTER, "x");

    expect(await activity(repo)).toEqual({ changedAt: MOVED, dirty: false });
  });

  it("is a changed file's mtime when that is later than HEAD's last move", async () => {
    const repo = datedRepo();
    write(repo, "f", AFTER);

    expect(await activity(repo)).toEqual({ changedAt: AFTER, dirty: true });
  });

  it("stays when HEAD last moved when every changed file is older, and is dirty all the same", async () => {
    const repo = datedRepo();
    write(repo, "f", BEFORE);

    expect(await activity(repo)).toEqual({ changedAt: MOVED, dirty: true });
  });

  it("takes the latest of the changed files, staged, untracked in a folder of its own, or oddly named", async () => {
    const repo = datedRepo();
    write(repo, "staged", BEFORE);
    git(["add", "staged"], repo);
    write(repo, "f", BEFORE);
    write(repo, "new folder/deep/é 檔案.txt", LATER);
    // The folder's own time says nothing of the file in it.
    fs.utimesSync(path.join(repo, "new folder"), BEFORE / 1000, BEFORE / 1000);

    expect(await activity(repo)).toEqual({ changedAt: LATER, dirty: true });
  });

  it("counts a file in conflict, in a worktree stopped in a merge", async () => {
    const repo = makeMergeConflict(["f"]);
    onTestFinished(() => rmrf(repo));
    // Later than the merge's commits, which are made now.
    const later = (Math.floor(Date.now() / 1000) + 3600) * 1000;
    fs.utimesSync(path.join(repo, "f"), later / 1000, later / 1000);

    expect(await activity(repo)).toEqual({ changedAt: later, dirty: true });
  });

  it("sees untracked files whatever status.showUntrackedFiles says", async () => {
    const repo = datedRepo();
    git(["config", "status.showUntrackedFiles", "no"], repo);
    write(repo, "untracked", AFTER);

    expect(await activity(repo)).toEqual({ changedAt: AFTER, dirty: true });
  });

  it("passes over a deleted file, which has no mtime, for the others", async () => {
    const repo = datedRepo();
    fs.rmSync(path.join(repo, "f"));
    expect(await activity(repo)).toEqual({ changedAt: MOVED, dirty: true });

    write(repo, "untracked", AFTER);
    expect(await activity(repo)).toEqual({ changedAt: AFTER, dirty: true });
  });

  it("reads the renamed file, not the name it had", async () => {
    const repo = datedRepo();
    git(["mv", "f", "g"], repo);
    fs.utimesSync(path.join(repo, "g"), AFTER / 1000, AFTER / 1000);

    expect(await activity(repo)).toEqual({ changedAt: AFTER, dirty: true });
  });

  it.skipIf(process.platform === "win32")(
    "reads a symbolic link's own mtime, not what it points to",
    async () => {
      const repo = datedRepo();
      const target = path.join(makeTempDir("ging-target-"), "t");
      onTestFinished(() => rmrf(path.dirname(target)));
      fs.writeFileSync(target, "t");
      fs.utimesSync(target, LATER / 1000, LATER / 1000);
      fs.symlinkSync(target, path.join(repo, "link"));
      fs.lutimesSync(path.join(repo, "link"), AFTER / 1000, AFTER / 1000);

      expect(await activity(repo)).toEqual({ changedAt: AFTER, dirty: true });
    }
  );

  it("goes by the changed files alone in a repository with no commit yet, and by nothing with none", async () => {
    const repo = makeTempDir("ging-unborn-");
    onTestFinished(() => rmrf(repo));
    git(["init", "--template=", "-b", "main"], repo);
    expect(await activity(repo)).toEqual({ changedAt: null, dirty: false });

    write(repo, "first", BEFORE);
    expect(await activity(repo)).toEqual({ changedAt: BEFORE, dirty: true });
  });

  it("reads a linked worktree's own HEAD and files, not its main worktree's", async () => {
    const repo = datedRepo();
    const linked = `${repo}-linked`;
    onTestFinished(() => rmrf(linked));
    git(["worktree", "add", linked, "-b", "linked"], repo);
    write(repo, "f", LATER);
    moved(repo, LATER);
    moved(linked, BEFORE);

    expect(await activity(linked)).toEqual({ changedAt: BEFORE, dirty: false });
    write(linked, "f", AFTER);
    expect(await activity(linked)).toEqual({ changedAt: AFTER, dirty: true });
  });

  it("looks at no more than its limit of files, the tracked ones first", async () => {
    const repo = datedRepo();
    write(repo, "f", AFTER);
    write(repo, "a-untracked", LATER);

    const run = { gitPath: "git", repoPath: repo };
    expect(await worktreeActivity(run, 1)).toEqual({ changedAt: AFTER, dirty: true });
    expect(await worktreeActivity(run, 2)).toEqual({ changedAt: LATER, dirty: true });
  });

  it("knows nothing of a folder git cannot read", async () => {
    const folder = makeTempDir("ging-plain-");
    onTestFinished(() => rmrf(folder));
    expect(await activity(folder)).toEqual({ changedAt: null, dirty: null });
    expect(await activity(path.join(folder, "gone"))).toEqual({ changedAt: null, dirty: null });
  });

  it("moves with a checkout that makes no commit and changes no file", async () => {
    const repo = datedRepo();
    git(["branch", "other"], repo);
    const before = Date.now();
    git(["checkout", "other"], repo);

    const { changedAt, dirty } = await activity(repo);
    expect(changedAt).toBeGreaterThan(before - 5_000);
    expect(dirty).toBe(false);
  });

  it("does not move with a fetch, though it brings commits", async () => {
    const origin = datedRepo();
    const repo = `${origin}-clone`;
    onTestFinished(() => rmrf(repo));
    git(["clone", origin, repo], path.dirname(origin));
    moved(repo, MOVED);
    git(["commit", "--allow-empty", "-m", "news"], origin);
    git(["fetch"], repo);

    expect(out(repo, "rev-parse", "origin/main")).toBe(out(origin, "rev-parse", "main"));
    expect(await activity(repo)).toEqual({ changedAt: MOVED, dirty: false });
  });

  it("does not move when git rewrites the reflog to expire its old entries, as the gc a fetch may start does", async () => {
    const repo = datedRepo();
    const hourAgo = Math.floor(Date.now() / 1000) * 1000 - 3_600_000;
    moved(repo, hourAgo);
    git(["reflog", "expire", "--all"], repo);

    expect(fs.statSync(reflog(repo)).mtimeMs).toBeGreaterThan(hourAgo + 1_800_000);
    expect(await activity(repo)).toEqual({ changedAt: hourAgo, dirty: false });
  });

  it("reads the reflog's time whatever log.date says", async () => {
    const repo = datedRepo();
    git(["config", "log.date", "iso"], repo);

    expect(await activity(repo)).toEqual({ changedAt: MOVED, dirty: false });
  });

  it("keeps when HEAD last moved on a branch with no commit yet, in a linked worktree too", async () => {
    const repo = datedRepo();
    const linked = `${repo}-linked`;
    onTestFinished(() => rmrf(linked));
    // What a last entry's name or message may hold beside its time.
    git(["config", "user.name", "A 1 +0000 b"], repo);
    git(["worktree", "add", linked, "-b", "linked"], repo);
    git(["commit", "--allow-empty", "-m", "x> 12 +0000"], linked);
    moved(linked, LATER);
    for (const at of [repo, linked]) git(["switch", "--orphan", `none-${path.basename(at)}`], at);

    expect(await activity(repo)).toEqual({ changedAt: MOVED, dirty: false });
    expect(await activity(linked)).toEqual({ changedAt: LATER, dirty: false });
    write(repo, "first", AFTER);
    expect(await activity(repo)).toEqual({ changedAt: AFTER, dirty: true });
  });

  it("falls back on the HEAD commit's committer date where HEAD's reflog has no entry left", async () => {
    const repo = datedRepo();
    git(["reflog", "expire", "--expire=now", "--all"], repo);

    expect(await activity(repo)).toEqual({ changedAt: COMMITTED, dirty: false });
  });

  it("falls back on the HEAD commit's committer date where HEAD has no reflog", async () => {
    const repo = datedRepo();
    git(["config", "core.logAllRefUpdates", "false"], repo);
    fs.rmSync(reflog(repo));
    expect(await activity(repo)).toEqual({ changedAt: COMMITTED, dirty: false });

    write(repo, "f", AFTER);
    expect(await activity(repo)).toEqual({ changedAt: AFTER, dirty: true });
  });
});

// Stands in for git with a shell script, which Windows cannot run as one.
describe.skipIf(process.platform === "win32")("worktreeActivity, git slow", () => {
  /** A git that runs `body` first, its arguments in `$*`. */
  function gitThat(body: string): string {
    const dir = makeTempDir("ging-slow-git-");
    onTestFinished(() => rmrf(dir));
    const file = path.join(dir, "git");
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return file;
  }

  it("goes by the reflog alone when the status does not end by the deadline, its changes unknown", async () => {
    const repo = datedRepo();
    write(repo, "f", AFTER);
    const gitPath = gitThat('case " $* " in *" status "*) exec sleep 60 ;; esac\nexec git "$@"');

    const started = Date.now();
    expect(await worktreeActivity({ gitPath, repoPath: repo, deadline: started + 1_500 })).toEqual({
      changedAt: MOVED,
      dirty: null
    });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("runs one git at a time, with a reflog or without", async () => {
    const repo = datedRepo();
    const log = path.join(makeTempDir("ging-git-log-"), "log");
    onTestFinished(() => rmrf(path.dirname(log)));
    const gitPath = gitThat(
      `echo start >> "${log}"\nsleep 0.05\ngit "$@"\ncode=$?\necho end >> "${log}"\nexit $code`
    );
    await worktreeActivity({ gitPath, repoPath: repo });
    fs.rmSync(reflog(repo));
    await worktreeActivity({ gitPath, repoPath: repo });

    const lines = fs.readFileSync(log, "utf8").trim().split("\n");
    expect(lines.length).toBeGreaterThan(4);
    expect(lines).toEqual(lines.map((_, i) => (i % 2 === 0 ? "start" : "end")));
  });
});
