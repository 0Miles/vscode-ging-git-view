import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterEach, describe, expect, it } from "vitest";

import { listWorktrees } from "@ging/core/backend/queries/listWorktrees";
import { GitAbortedError } from "@ging/core/backend/utils/gitError";
import {
  createWorktreeCommands,
  defaultWorktreePath,
  type WorktreeCommands,
  type WorktreeCommandsDeps
} from "@ging/core/extension/worktreeCommands";
import type { Prompts } from "@ging/core/host/ports";

type InputOptions = Parameters<Prompts["input"]>[0];

import {
  fakePorts,
  git,
  makeRepo,
  makeTempDir,
  type PromptReply,
  recordingRunRepoMutation,
  rmrf,
  toRepoPath
} from "@ging/core/tests/helpers";

// Adding a worktree (#509) against real git: the user's answers come from a
// script, and whether a worktree or a branch was made is read off the
// repository afterwards, as the command itself reads it.

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmrf(dir);
});

/** A repository with one commit on `main`, removed after the test. */
function repo(): string {
  const dir = makeRepo();
  made.push(dir);
  return dir;
}

/** A folder to put worktrees in, removed after the test. */
function place(): string {
  const dir = makeTempDir("ngg-wt-");
  made.push(dir);
  return dir;
}

/** A git client for `repoDir` whose `git worktree list` reads throw what
 *  `fails` answers — told how many were read before, this one included, and
 *  whether a `git worktree` change ran before it — and run otherwise. */
function listingFails(
  repoDir: string,
  fails: (read: number, changed: boolean) => Error | null
): WorktreeCommandsDeps["gitClientFor"] {
  let read = 0;
  let changed = false;
  return (dir) => {
    const client = simpleGit(dir ?? repoDir);
    const raw = client.raw.bind(client) as (args: string[]) => Promise<string>;
    client.raw = ((args: string[]) => {
      if (args[0] === "worktree" && args[1] === "list") {
        read += 1;
        const error = fails(read, changed);
        if (error !== null) return Promise.reject(error);
      } else if (args[0] === "worktree") {
        changed = true;
      }
      return raw(args);
    }) as typeof client.raw;
    return client;
  };
}

/** A ref argument as a file system that does not tell case apart opens it,
 *  holding the loose ref `refs/heads/feature`. */
const asOnDisk = (arg: string) =>
  arg.toLowerCase() === "refs/heads/feature" ? "refs/heads/feature" : arg;

/** What a `git worktree list` that failed throws. */
const listFailed = () => new Error("fatal: cannot list the worktrees");

/** What a `git worktree list` stopped by its abort signal (#450) throws. */
const listAborted = () => new GitAbortedError("git worktree list");

function harness(repoDir: string, gitClientFor?: WorktreeCommandsDeps["gitClientFor"]) {
  const { ports, calls, answers } = fakePorts();
  const deps: WorktreeCommandsDeps = {
    prompts: ports.prompts,
    l10n: ports.l10n,
    gitClientFor: gitClientFor ?? ((r) => simpleGit(r ?? repoDir)),
    runRepoMutation: recordingRunRepoMutation(calls),
    logger: ports.logger
  };
  return {
    commands: createWorktreeCommands(deps),
    /** The prompts the commands ask through, for another set of deps. */
    prompts: ports.prompts,
    calls,
    /** Queue the user's answers, in the order the questions come. */
    answer: (...replies: PromptReply[]) => answers.replies.push(...replies),
    /** The options of each input asked, in order. */
    inputs: () =>
      calls.filter(([name]) => name === "input").map(([, options]) => options as InputOptions),
    /** The rows of each pick shown, in order. */
    picks: () =>
      calls
        .filter(([name]) => name === "pick")
        .map(([, rows]) => rows as { label: string; separatorAbove?: string }[]),
    errors: () => calls.filter(([name]) => name === "showError").map(([, message]) => message),
    /** The lines logged, in order. */
    logs: () => calls.filter(([name]) => name === "log").map(([, line]) => line),
    /** Whether anything ran inside the host's mutation hook. */
    mutated: () => calls.some(([name]) => name === "runRepoMutation")
  };
}

/** What `git <args>` prints in `cwd`, trimmed. */
function out(args: string[], cwd: string): string {
  return cp.execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
}

/** The worktree paths git lists for `repoDir`. */
function worktreePaths(repoDir: string): string[] {
  return out(["worktree", "list", "--porcelain"], repoDir)
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

/** Whether `repoDir` has a local branch `name`. */
function hasBranch(repoDir: string, name: string): boolean {
  return out(["branch", "--list", name], repoDir) !== "";
}

describe("defaultWorktreePath", () => {
  it.each([
    ["/work/app", "feature", "/work/app-feature"],
    ["/work/app/", "feature", "/work/app-feature"],
    ["/work/app.git", "fix", "/work/app-fix"],
    ["/work/app", "user/topic", "/work/app-user-topic"],
    ["/work/app", 'a|b<c>d:e"f?g*h\\i', "/work/app-a-b-c-d-e-f-g-h-i"],
    ["C:\\work\\app", "user/topic", "C:/work/app-user-topic"]
  ])("puts %s's worktree on %s at %s", (main, branch, expected) => {
    expect(defaultWorktreePath(main, branch)).toBe(expected);
  });
});

describe("add", () => {
  it("adds a worktree on a local branch no worktree has, picked, and answers its path", async () => {
    const r = repo();
    git(["branch", "feat"], r);
    const target = path.join(place(), "feat");
    const h = harness(r);
    h.answer("feat", target);

    const added = await h.commands.add(r);

    expect(added).toBe(toRepoPath(target));
    expect(worktreePaths(r)).toContain(toRepoPath(target));
    expect(out(["symbolic-ref", "--short", "HEAD"], target)).toBe("feat");
    // `main` is checked out here, so it is not offered.
    expect(h.picks()[0]).toEqual([
      { label: "worktree.add.newBranch" },
      { label: "feat", separatorAbove: "worktree.add.localBranches" }
    ]);
    // Offered beside the main worktree, named after it and the branch.
    expect(h.inputs()[0]).toMatchObject({
      prompt: "worktree.add.pathPrompt|feat",
      value: `${toRepoPath(r)}-feat`
    });
    expect(h.errors()).toEqual([]);
  });

  it("adds a worktree on a branch the page named, without asking which", async () => {
    const r = repo();
    git(["branch", "feat"], r);
    const target = path.join(place(), "feat");
    const h = harness(r);
    h.answer(target);

    expect(await h.commands.addNamed(r, "feat")).toBe(toRepoPath(target));
    expect(h.picks()).toEqual([]);
    expect(out(["symbolic-ref", "--short", "HEAD"], target)).toBe("feat");
  });

  // What the page names is read against the local branches git has now
  // (#616): one listed there is local, whatever its name begins with.
  describe("on a local branch named remotes/x", () => {
    it.each([
      ["named by the page", (c: WorktreeCommands, r: string) => c.addNamed(r, "remotes/x")],
      ["as a local Checkout", (c: WorktreeCommands, r: string) => c.add(r, { local: "remotes/x" })]
    ])("checks that branch out, %s, asking no new name", async (_how, add) => {
      const r = repo();
      git(["branch", "remotes/x"], r);
      const target = path.join(place(), "rx");
      const h = harness(r);
      h.answer(target);

      expect(await add(h.commands, r)).toBe(toRepoPath(target));
      // Asked only where: no local name, as for a remote branch.
      expect(h.inputs().map((options) => options.prompt)).toEqual([
        "worktree.add.pathPrompt|remotes/x"
      ]);
      expect(out(["symbolic-ref", "HEAD"], target)).toBe("refs/heads/remotes/x");
      expect(out(["for-each-ref", "--format=%(refname)", "refs/heads"], r).split("\n")).toEqual([
        "refs/heads/main",
        "refs/heads/remotes/x"
      ]);
    });
  });

  it("makes a local branch from a remote one given as a remote Checkout", async () => {
    const r = repo();
    git(["update-ref", "refs/remotes/origin/feature", "HEAD"], r);
    const target = path.join(place(), "feature");
    const h = harness(r);
    h.answer("feature", target);

    expect(await h.commands.add(r, { remote: "origin/feature" })).toBe(toRepoPath(target));
    expect(h.inputs()[0]).toMatchObject({
      prompt: "worktree.add.localNamePrompt|feature",
      value: "feature"
    });
    expect(out(["symbolic-ref", "--short", "HEAD"], target)).toBe("feature");
    expect(out(["rev-parse", "feature"], r)).toBe(out(["rev-parse", "origin/feature"], r));
  });

  // A named branch is checked before anything is asked or run (#616): git
  // checks a branch out in one worktree at a time.
  describe("on a local branch no worktree can be added on", () => {
    it("refuses the branch checked out here, asking nothing and running nothing", async () => {
      const r = repo();
      const h = harness(r);

      expect(await h.commands.add(r, { local: "main" })).toBeNull();
      expect(h.errors()).toEqual(["worktree.add.failed: worktree.add.branchCheckedOutHere|main"]);
      expect(h.inputs()).toEqual([]);
      expect(h.mutated()).toBe(false);
      expect(worktreePaths(r)).toHaveLength(1);
    });

    it("refuses one another worktree has, naming it, asking nothing and running nothing", async () => {
      const r = repo();
      git(["branch", "held"], r);
      const other = path.join(place(), "other");
      git(["worktree", "add", other, "held"], r);
      const h = harness(r);

      expect(await h.commands.addNamed(r, "held")).toBeNull();
      expect(h.errors()).toEqual([
        `worktree.add.failed: dialog.branchCheckedOutElsewhere|${toRepoPath(other)}`
      ]);
      expect(h.inputs()).toEqual([]);
      expect(h.mutated()).toBe(false);
      expect(worktreePaths(r)).toEqual([toRepoPath(r), toRepoPath(other)]);
    });
  });

  it("makes a new branch from the start point given, HEAD's branch offered", async () => {
    const r = repo();
    git(["commit", "--allow-empty", "-m", "second"], r);
    const target = path.join(place(), "nb");
    const h = harness(r);
    h.answer("worktree.add.newBranch", " nb ", "main~1", target);

    expect(await h.commands.add(r)).toBe(toRepoPath(target));
    expect(h.inputs()[1]).toMatchObject({
      prompt: "worktree.add.startPointPrompt|nb",
      value: "main"
    });
    expect(out(["symbolic-ref", "--short", "HEAD"], target)).toBe("nb");
    expect(out(["rev-parse", "nb"], r)).toBe(out(["rev-parse", "main~1"], r));
  });

  it("makes a local branch from a remote one, its short name offered", async () => {
    const r = repo();
    git(["update-ref", "refs/remotes/origin/feature", "HEAD"], r);
    const target = path.join(place(), "feature");
    const h = harness(r);
    h.answer("origin/feature", "feature", target);

    expect(await h.commands.add(r)).toBe(toRepoPath(target));
    expect(h.picks()[0]).toContainEqual({
      label: "origin/feature",
      separatorAbove: "worktree.add.remoteBranches"
    });
    expect(h.inputs()[0]).toMatchObject({
      prompt: "worktree.add.localNamePrompt|feature",
      value: "feature"
    });
    expect(out(["symbolic-ref", "--short", "HEAD"], target)).toBe("feature");
  });

  describe("from a remote branch whose name a local branch has already", () => {
    it.each([
      ["picked", null, ["origin/feature"]],
      ["named by the page", "remotes/origin/feature", []]
    ])("refuses the name and makes nothing, %s", async (_how, start, picked) => {
      const r = repo();
      git(["branch", "feature"], r);
      git(["update-ref", "refs/remotes/origin/feature", "HEAD"], r);
      const before = out(["for-each-ref"], r);
      const h = harness(r);
      // Even answered with the name refused, as no host would, nothing is made.
      h.answer(...picked, "feature", path.join(place(), "feature"));

      expect(await h.commands.addNamed(r, start)).toBeNull();
      const asked = h.inputs()[0];
      expect(asked?.value).toBe("feature");
      // Why, said where the name is typed.
      expect(asked?.validate?.("feature")).toBe("worktree.add.branchExists|feature");
      expect(asked?.validate?.("feature-2")).toBeUndefined();
      expect(h.mutated()).toBe(false);
      expect(worktreePaths(r)).toHaveLength(1);
      expect(out(["for-each-ref"], r)).toBe(before);
    });
  });

  it("refuses a new branch name git would not take", async () => {
    const r = repo();
    const h = harness(r);
    h.answer("worktree.add.newBranch", undefined);
    await h.commands.add(r);
    const validate = h.inputs()[0]?.validate;
    expect(validate?.("a..b")).toBe("worktree.add.invalidName|a..b");
    expect(validate?.("main")).toBe("worktree.add.branchExists|main");
    expect(validate?.("topic/x")).toBeUndefined();
  });

  describe("the path", () => {
    it("is refused when relative, or a folder with something in it", async () => {
      const r = repo();
      git(["branch", "feat"], r);
      const dir = place();
      const full = path.join(dir, "full");
      fs.mkdirSync(full);
      fs.writeFileSync(path.join(full, "x"), "x");
      const file = path.join(dir, "file");
      fs.writeFileSync(file, "x");
      const empty = path.join(dir, "empty");
      fs.mkdirSync(empty);
      const h = harness(r);
      h.answer(undefined);
      await h.commands.add(r, { local: "feat" });
      const validate = h.inputs()[0]?.validate;

      expect(validate?.("relative/feat")).toBe("worktree.add.pathNotAbsolute");
      expect(validate?.("")).toBe("worktree.add.pathNotAbsolute");
      expect(validate?.(full)).toBe(`worktree.add.pathNotEmpty|${full}`);
      expect(validate?.(file)).toBe(`worktree.add.pathNotEmpty|${file}`);
      expect(validate?.(empty)).toBeUndefined();
      expect(validate?.(path.join(dir, "not-yet"))).toBeUndefined();
    });

    it.each([
      ["relative", () => "relative/feat"],
      [
        "a folder with something in it",
        () => {
          const full = path.join(place(), "full");
          fs.mkdirSync(full);
          fs.writeFileSync(path.join(full, "x"), "x");
          return full;
        }
      ]
    ])("makes nothing when answered %s, as no host would", async (_how, folder) => {
      const r = repo();
      git(["branch", "feat"], r);
      const h = harness(r);
      h.answer(folder());
      expect(await h.commands.add(r, { local: "feat" })).toBeNull();
      expect(h.mutated()).toBe(false);
      expect(worktreePaths(r)).toHaveLength(1);
    });

    it("takes an empty folder", async () => {
      const r = repo();
      git(["branch", "feat"], r);
      const empty = path.join(place(), "empty");
      fs.mkdirSync(empty);
      const h = harness(r);
      h.answer(empty);
      expect(await h.commands.add(r, { local: "feat" })).toBe(toRepoPath(empty));
    });
  });

  describe("when it fails", () => {
    it("says the new branch was made though the worktree was not", async () => {
      const r = repo();
      // Where git keeps its worktrees is a file: `worktree add -b` makes the
      // branch, then cannot make the worktree.
      fs.writeFileSync(path.join(r, ".git", "worktrees"), "");
      const target = path.join(place(), "nb");
      const h = harness(r);
      h.answer("worktree.add.newBranch", "nb", "main", target);

      expect(await h.commands.add(r)).toBeNull();
      expect(hasBranch(r, "nb")).toBe(true);
      const [message] = h.errors();
      expect(message).toMatch(/^worktree\.add\.failed: worktree\.add\.branchLeft\|nb\n\S/);
    });

    it("does not say a branch was made when none was", async () => {
      const r = repo();
      const target = path.join(place(), "nb");
      const h = harness(r);
      h.answer("worktree.add.newBranch", "nb", "no-such-start", target);

      expect(await h.commands.add(r)).toBeNull();
      expect(hasBranch(r, "nb")).toBe(false);
      const [message] = h.errors();
      // Git's own line, alone.
      expect(message).toMatch(/^worktree\.add\.failed: .*no-such-start/);
      expect(message).not.toContain("branchLeft");
      expect(String(message).split("\n")).toHaveLength(1);
    });

    describe("at a path git has registered already, its folder gone and an empty one there now", () => {
      /** A repository with a worktree registered at a folder since removed,
       *  an empty one made in its place: git refuses to add another there. */
      function staleRegistered() {
        const r = repo();
        git(["branch", "old"], r);
        const stale = path.join(place(), "stale");
        git(["worktree", "add", stale, "old"], r);
        fs.rmSync(stale, { recursive: true, force: true });
        fs.mkdirSync(stale);
        return { r, stale };
      }

      it("says the new branch was made though the worktree was not, and answers none", async () => {
        const { r, stale } = staleRegistered();
        const h = harness(r);
        h.answer("worktree.add.newBranch", "newb", "main", stale);

        expect(await h.commands.add(r)).toBeNull();
        expect(hasBranch(r, "newb")).toBe(true);
        const [message] = h.errors();
        expect(message).toMatch(/^worktree\.add\.failed: worktree\.add\.branchLeft\|newb\n\S/);
      });

      it("shows git's line for a branch checked out, and answers none", async () => {
        const { r, stale } = staleRegistered();
        git(["branch", "feat"], r);
        const h = harness(r);
        h.answer(stale);

        expect(await h.commands.add(r, { local: "feat" })).toBeNull();
        const [message] = h.errors();
        expect(message).toMatch(/^worktree\.add\.failed: \S/);
        expect(String(message).split("\n")).toHaveLength(1);
        expect(message).not.toContain("dialog.branchCheckedOutElsewhere");
      });

      it("takes git's refusal at its word when the worktrees could not be read before it", async () => {
        const { r, stale } = staleRegistered();
        git(["branch", "feat"], r);
        // The branches are read; the worktrees read again before `worktree
        // add` are not, so the one registered at `stale` is not known to be old.
        const h = harness(
          r,
          listingFails(r, (read, changed) => (read > 1 && !changed ? listFailed() : null))
        );
        h.answer(stale);

        expect(await h.commands.add(r, { local: "feat" })).toBeNull();
        const [message] = h.errors();
        // Git's own line.
        expect(message).toMatch(/^worktree\.add\.failed: \S/);
        expect(String(message).split("\n")).toHaveLength(1);
        expect(message).not.toContain("cannot list the worktrees");
        expect(worktreePaths(r)).toEqual([toRepoPath(r), toRepoPath(stale)]);
      });
    });

    it("says which worktree has the branch, as #507 says it, when one took it meanwhile", async () => {
      const r = repo();
      git(["branch", "held"], r);
      const other = path.join(place(), "other");
      const target = path.join(place(), "again");
      // Checked out by another worktree after the check, just before git runs.
      const h = harness(r, (dir) => {
        const client = simpleGit(dir ?? r);
        const raw = client.raw.bind(client) as (args: string[]) => Promise<string>;
        client.raw = ((args: string[]) => {
          if (args[0] === "worktree" && args[1] === "add" && !fs.existsSync(other)) {
            git(["worktree", "add", other, "held"], r);
          }
          return raw(args);
        }) as typeof client.raw;
        return client;
      });
      h.answer(target);

      expect(await h.commands.add(r, { local: "held" })).toBeNull();
      expect(h.errors()).toEqual([
        `worktree.add.failed: dialog.branchCheckedOutElsewhere|${toRepoPath(other)}`
      ]);
      expect(worktreePaths(r)).not.toContain(toRepoPath(target));
    });
  });

  describe("on a Tab whose repository folder is not there now (#615)", () => {
    it.each([
      ["add", (c: ReturnType<typeof createWorktreeCommands>, r: string) => c.add(r)],
      [
        "addAtCommit",
        (c: ReturnType<typeof createWorktreeCommands>, r: string) =>
          c.addAtCommit(r, "0".repeat(40))
      ]
    ])("%s says why and answers none, asking nothing", async (_command, run) => {
      const r = repo();
      // Deleted under the Tab: no git client can be made for it.
      rmrf(r);
      const h = harness(r);

      expect(await run(h.commands, r)).toBeNull();
      // Said once, with why.
      expect(h.errors()).toEqual([expect.stringMatching(/^worktree\.add\.failed: \S/)]);
      expect(h.inputs()).toEqual([]);
      expect(h.commands.busy()).toBe(false);
    });
  });

  it("says git's own line, not that the branch was made, for a new branch whose name another has but for case (#615)", async () => {
    const r = repo();
    git(["branch", "feature"], r);
    // As git on a file system that does not tell case apart answers: the
    // loose ref `feature` is what `refs/heads/Feature` opens, so a ref read
    // through the file system finds it, and `worktree add -b Feature` is
    // refused as a branch there already.
    const caseBlind: WorktreeCommandsDeps["gitClientFor"] = (dir) => {
      const client = simpleGit(dir ?? r);
      const raw = client.raw.bind(client) as (args: string[]) => Promise<string>;
      client.raw = ((args: string[]) => {
        if (args[0] === "worktree" && args[1] === "add" && args[3] === "Feature") {
          return Promise.reject(new Error("fatal: a branch named 'Feature' already exists"));
        }
        return raw(args[0] === "rev-parse" ? args.map(asOnDisk) : args);
      }) as typeof client.raw;
      return client;
    };
    const target = path.join(place(), "Feature");
    const h = harness(r, caseBlind);
    h.answer("worktree.add.newBranch", "Feature", "main", target);

    expect(await h.commands.add(r)).toBeNull();
    expect(h.errors()).toEqual(["worktree.add.failed: a branch named 'Feature' already exists"]);
  });

  it("says the new branch was made when git stored it under a ref folder named but for case (#615)", async () => {
    const r = repo();
    git(["branch", "Foo/y"], r);
    // As git on a file system that does not tell case apart makes `foo/x`
    // beside `Foo/y`: in the folder `refs/heads/Foo` already there, so it is
    // listed as `Foo/x`. Then the worktree itself cannot be made.
    const caseBlind: WorktreeCommandsDeps["gitClientFor"] = (dir) => {
      const client = simpleGit(dir ?? r);
      const raw = client.raw.bind(client) as (args: string[]) => Promise<string>;
      client.raw = ((args: string[]) => {
        if (args[0] === "worktree" && args[1] === "add" && args[3] === "foo/x") {
          git(["branch", "Foo/x", args[5]], r);
          return Promise.reject(new Error("fatal: could not create directory"));
        }
        return raw(args);
      }) as typeof client.raw;
      return client;
    };
    const h = harness(r, caseBlind);
    h.answer("worktree.add.newBranch", "foo/x", "main", path.join(place(), "x"));

    expect(await h.commands.add(r)).toBeNull();
    const [message] = h.errors();
    expect(message).toMatch(/^worktree\.add\.failed: worktree\.add\.branchLeft\|foo\/x\n\S/);
  });

  it("offers a submodule's worktree beside the submodule's folder, not in the superproject's .git (#615)", async () => {
    const sub = repo();
    const superproject = repo();
    git(["-c", "protocol.file.allow=always", "submodule", "add", sub, "inner"], superproject);
    const inner = toRepoPath(path.join(superproject, "inner"));
    git(["branch", "feat"], inner);
    const h = harness(inner);
    // Dismissed once the folder is offered.
    h.answer(undefined);

    expect(await h.commands.add(inner, { local: "feat" })).toBeNull();
    expect(h.inputs()[0]).toMatchObject({
      prompt: "worktree.add.pathPrompt|feat",
      value: `${toRepoPath(superproject)}/inner-feat`
    });
  });

  it("starts nothing while one is under way", async () => {
    const r = repo();
    git(["branch", "feat"], r);
    const target = path.join(place(), "feat");
    const h = harness(r);
    h.answer(target);

    const first = h.commands.add(r, { local: "feat" });
    expect(h.commands.busy()).toBe(true);
    expect(await h.commands.add(r, { local: "feat" })).toBeNull();
    expect(await first).toBe(toRepoPath(target));
    expect(h.commands.busy()).toBe(false);
    // One question asked, by the first.
    expect(h.inputs()).toHaveLength(1);
  });
});

// Adding a worktree from a commit (#513): the graph's commit menu's, on a new
// branch made at that commit unless the start point asked is changed.

describe("addAtCommit", () => {
  it("makes a new branch at the commit, offered as the start point, without asking which branch", async () => {
    const r = repo();
    const first = out(["rev-parse", "HEAD"], r);
    git(["commit", "--allow-empty", "-m", "second"], r);
    const target = path.join(place(), "from-first");
    const h = harness(r);
    // The start point's answer is what it offered.
    h.answer("from-first", first, target);

    expect(await h.commands.addAtCommit(r, first)).toBe(toRepoPath(target));
    expect(h.picks()).toEqual([]);
    expect(h.inputs().map(({ prompt, value }) => [prompt, value])).toEqual([
      ["worktree.add.newBranchPrompt", undefined],
      ["worktree.add.startPointPrompt|from-first", first],
      ["worktree.add.pathPrompt|from-first", expect.stringMatching(/-from-first$/)]
    ]);
    expect(out(["symbolic-ref", "--short", "HEAD"], target)).toBe("from-first");
    expect(out(["rev-parse", "from-first"], r)).toBe(first);
    expect(out(["rev-parse", "HEAD"], r)).not.toBe(first);
  });

  it("makes it where the start point was changed to", async () => {
    const r = repo();
    const first = out(["rev-parse", "HEAD"], r);
    git(["commit", "--allow-empty", "-m", "second"], r);
    const target = path.join(place(), "moved");
    const h = harness(r);
    h.answer("moved", "main", target);

    expect(await h.commands.addAtCommit(r, first)).toBe(toRepoPath(target));
    expect(out(["rev-parse", "moved"], r)).toBe(out(["rev-parse", "main"], r));
  });

  it("refuses a branch name taken, never resetting it", async () => {
    const r = repo();
    const first = out(["rev-parse", "HEAD"], r);
    const h = harness(r);
    h.answer("main");

    expect(await h.commands.addAtCommit(r, first)).toBeNull();
    expect(h.inputs()[0].validate?.("main")).toBe("worktree.add.branchExists|main");
    expect(worktreePaths(r)).toHaveLength(1);
    expect(h.mutated()).toBe(false);
  });

  it("starts nothing while another worktree command is under way", async () => {
    const r = repo();
    git(["branch", "feat"], r);
    const first = out(["rev-parse", "HEAD"], r);
    const h = harness(r);
    h.answer(path.join(place(), "feat"));

    const running = h.commands.add(r, { local: "feat" });
    expect(await h.commands.addAtCommit(r, first)).toBeNull();
    await running;
    expect(h.inputs()).toHaveLength(1);
  });
});

// Lock, Unlock and Prune (#511), against real git as Add is: whether each went
// through is read off `git worktree list --porcelain` here, as the command
// itself reads it (ADR-0030).

/** The attribute lines git lists for the worktree at `folder` of `repoDir`. */
function attributesOf(repoDir: string, folder: string): string[] {
  const block = out(["worktree", "list", "--porcelain"], repoDir)
    .split(/\n\n/)
    .find((record) => record.split("\n")[0] === `worktree ${toRepoPath(folder)}`);
  return block === undefined ? [] : block.split("\n").slice(1);
}

/** A linked worktree of `repoDir` on a new branch `name`, at its path. */
function linked(repoDir: string, name: string): string {
  const folder = path.join(place(), name);
  git(["worktree", "add", "-b", name, folder], repoDir);
  return toRepoPath(folder);
}

/** `h`'s questions of each kind: the dialogs and line prompts asked. */
const asked = (h: ReturnType<typeof harness>) =>
  h.calls.filter(([name]) => name === "choose" || name === "input");

describe("lock", () => {
  it("locks a linked worktree with the reason typed", async () => {
    const r = repo();
    const wt = linked(r, "feat");
    const h = harness(r);
    h.answer("on a USB disk");

    expect(await h.commands.lock(r, wt)).toBe(true);

    expect(attributesOf(r, wt)).toContain("locked on a USB disk");
    expect(h.inputs()[0].prompt).toBe(`worktree.lock.reasonPrompt|${wt}`);
    expect(h.mutated()).toBe(true);
    expect(h.errors()).toEqual([]);
  });

  it.each([
    ["non-ASCII", "放在外接磁碟上"],
    ["a quote and a backslash", 'say "hi" \\ there']
  ])("locks with a reason holding %s, and lists it as typed", async (_case, reason) => {
    const r = repo();
    const wt = linked(r, "feat");
    const h = harness(r);
    h.answer(reason);

    expect(await h.commands.lock(r, wt)).toBe(true);

    const entry = (await listWorktrees(simpleGit(r))).find((w) => w.path === wt);
    expect(entry).toMatchObject({ locked: true, lockedReason: reason });
  });

  it("locks with no reason when none is typed", async () => {
    const r = repo();
    const wt = linked(r, "feat");
    const h = harness(r);
    h.answer("  ");

    expect(await h.commands.lock(r, wt)).toBe(true);

    expect(attributesOf(r, wt)).toContain("locked");
    expect(attributesOf(r, wt).filter((line) => line.startsWith("locked"))).toEqual(["locked"]);
  });

  it("takes a reason of one line only", async () => {
    const r = repo();
    const wt = linked(r, "feat");
    const h = harness(r);
    h.answer("two\nlines");

    // A host answers only what `validate` lets through; one that did not is
    // still not taken at its word.
    expect(await h.commands.lock(r, wt)).toBe(false);

    const { validate } = h.inputs()[0];
    expect(validate?.("one line")).toBeUndefined();
    expect(validate?.("two\nlines")).toBe("worktree.lock.reasonOneLine");
    expect(validate?.("two\r\nlines")).toBe("worktree.lock.reasonOneLine");
    expect(attributesOf(r, wt).some((line) => line.startsWith("locked"))).toBe(false);
    expect(h.mutated()).toBe(false);
  });

  it("locks the worktree the command is run from", async () => {
    const r = repo();
    const wt = linked(r, "feat");
    const h = harness(wt);
    h.answer("in use");

    expect(await h.commands.lock(wt, wt)).toBe(true);
    expect(attributesOf(r, wt)).toContain("locked in use");
  });

  it("locks a worktree whose folder is not there, which then is not prunable", async () => {
    const r = repo();
    const wt = linked(r, "feat");
    rmrf(wt);
    expect(attributesOf(r, wt).some((line) => line.startsWith("prunable"))).toBe(true);
    const h = harness(r);
    h.answer("disk unplugged");

    expect(await h.commands.lock(r, wt)).toBe(true);

    expect(attributesOf(r, wt)).toContain("locked disk unplugged");
    expect(attributesOf(r, wt).some((line) => line.startsWith("prunable"))).toBe(false);
  });

  it("does nothing to the main worktree, asking nothing", async () => {
    const r = repo();
    linked(r, "feat");
    const h = harness(r);

    expect(await h.commands.lock(r, toRepoPath(r))).toBe(false);

    expect(asked(h)).toEqual([]);
    expect(h.mutated()).toBe(false);
    expect(attributesOf(r, r).some((line) => line.startsWith("locked"))).toBe(false);
  });

  it("does nothing when dismissed", async () => {
    const r = repo();
    const wt = linked(r, "feat");
    const h = harness(r);
    h.answer(undefined);

    expect(await h.commands.lock(r, wt)).toBe(false);
    expect(h.mutated()).toBe(false);
    expect(attributesOf(r, wt).some((line) => line.startsWith("locked"))).toBe(false);
  });

  it("does nothing to a path git does not list", async () => {
    const r = repo();
    const h = harness(r);

    expect(await h.commands.lock(r, toRepoPath(path.join(place(), "nowhere")))).toBe(false);
    expect(asked(h)).toEqual([]);
    expect(h.mutated()).toBe(false);
  });

  it("says it failed when the worktree is not locked afterwards, whatever git said", async () => {
    const r = repo();
    const wt = linked(r, "feat");
    const h = harness(r);
    // A hook that runs nothing: git never locks it.
    const commands = createWorktreeCommands({
      prompts: h.prompts,
      l10n: { t: (key, ...args) => [key, ...args].join("|") },
      gitClientFor: (dir) => simpleGit(dir ?? r),
      runRepoMutation: async () => {}
    });
    h.answer("why");

    expect(await commands.lock(r, wt)).toBe(false);
    expect(h.errors()).toEqual(["worktree.lock.failed"]);
  });
});

describe("unlock", () => {
  it("unlocks a locked worktree, asking nothing", async () => {
    const r = repo();
    const wt = linked(r, "feat");
    git(["worktree", "lock", "--reason", "kept", wt], r);
    const h = harness(r);

    expect(await h.commands.unlock(r, wt)).toBe(true);

    expect(attributesOf(r, wt).some((line) => line.startsWith("locked"))).toBe(false);
    expect(asked(h)).toEqual([]);
    expect(h.mutated()).toBe(true);
    expect(h.errors()).toEqual([]);
  });

  it("does nothing to the main worktree, nor to one not locked", async () => {
    const r = repo();
    const wt = linked(r, "feat");
    const h = harness(r);

    expect(await h.commands.unlock(r, toRepoPath(r))).toBe(false);
    expect(await h.commands.unlock(r, wt)).toBe(false);
    expect(h.mutated()).toBe(false);
  });
});

describe("prune", () => {
  /** A repository with a worktree whose folder is gone, one locked whose
   *  folder is gone too, and one that is there. */
  function scene() {
    const r = repo();
    const gone = linked(r, "gone");
    const kept = linked(r, "kept");
    const here = linked(r, "here");
    git(["worktree", "lock", "--reason", "on a disk", kept], r);
    rmrf(gone);
    rmrf(kept);
    return { r, gone, kept, here };
  }

  it("prunes the prunable worktrees, once told what that means; a locked one stays", async () => {
    const { r, gone, kept, here } = scene();
    const h = harness(r);
    h.answer("worktree.prune.confirmYes");

    expect(await h.commands.prune(r)).toBe(true);

    // Linked worktrees in whatever order git reads them back.
    expect(worktreePaths(r).toSorted()).toEqual([toRepoPath(r), kept, here].toSorted());
    const dialogs = h.calls.filter(([name]) => name === "choose");
    expect(dialogs).toEqual([
      [
        "choose",
        "worktree.prune.confirm",
        {
          detail: [
            gone,
            "",
            "worktree.prune.folderNotThere",
            "worktree.prune.notComingBack",
            "worktree.prune.lockedStay"
          ].join("\n"),
          actions: ["worktree.prune.confirmYes"]
        }
      ]
    ]);
    expect(h.mutated()).toBe(true);
    expect(h.errors()).toEqual([]);
  });

  it("prunes nothing when declined", async () => {
    const { r, gone } = scene();
    const h = harness(r);
    h.answer(undefined);

    expect(await h.commands.prune(r)).toBe(false);
    expect(worktreePaths(r)).toContain(gone);
    expect(h.mutated()).toBe(false);
  });

  it("asks nothing when no worktree is prunable", async () => {
    const r = repo();
    const kept = linked(r, "kept");
    git(["worktree", "lock", kept], r);
    rmrf(kept);
    linked(r, "here");
    const h = harness(r);

    expect(await h.commands.prune(r)).toBe(false);
    expect(asked(h)).toEqual([]);
    expect(h.mutated()).toBe(false);
  });

  it("says it failed when a prunable worktree is still listed afterwards", async () => {
    const { r, gone } = scene();
    const h = harness(r);
    const commands = createWorktreeCommands({
      prompts: h.prompts,
      l10n: { t: (key, ...args) => [key, ...args].join("|") },
      gitClientFor: (dir) => simpleGit(dir ?? r),
      runRepoMutation: async () => {}
    });
    h.answer("worktree.prune.confirmYes");

    expect(await commands.prune(r)).toBe(false);
    expect(h.errors()).toEqual([`worktree.prune.failed: worktree.prune.left|${gone}`]);
  });
});

describe("lock, unlock and prune on a Tab whose repository folder is not there now (#677)", () => {
  it.each([
    [
      "lock",
      (c: ReturnType<typeof createWorktreeCommands>, r: string) =>
        c.lock(r, path.join(r, "..", "feat"))
    ],
    [
      "unlock",
      (c: ReturnType<typeof createWorktreeCommands>, r: string) =>
        c.unlock(r, path.join(r, "..", "feat"))
    ],
    ["prune", (c: ReturnType<typeof createWorktreeCommands>, r: string) => c.prune(r)]
  ])("%s says why and answers false, asking nothing", async (command, run) => {
    const r = repo();
    // Deleted under the Tab: no git client can be made for it.
    rmrf(r);
    const h = harness(r);

    expect(await run(h.commands, r)).toBe(false);
    // Said once, with why, under the command's own key.
    expect(h.errors()).toEqual([
      expect.stringMatching(new RegExp(`^worktree\\.${command}\\.failed: \\S`))
    ]);
    expect(asked(h)).toEqual([]);
    expect(h.mutated()).toBe(false);
    expect(h.commands.busy()).toBe(false);
  });
});

describe("one worktree command at a time", () => {
  it("starts no lock, unlock or prune while an add waits for its answer", async () => {
    const r = repo();
    const wt = linked(r, "feat");
    git(["branch", "other"], r);
    const h = harness(r);
    h.answer(undefined);

    const adding = h.commands.add(r, { local: "other" });
    expect(await h.commands.lock(r, wt)).toBe(false);
    expect(await h.commands.unlock(r, wt)).toBe(false);
    expect(await h.commands.prune(r)).toBe(false);
    await adding;
    // The one question asked was the add's.
    expect(asked(h)).toHaveLength(1);
  });
});

// When the worktrees cannot be listed again after git ran (ADR-0030, its #507
// addendum): what git did is taken at its word, and a read stopped by its
// abort signal (#450) is logged, never shown.

describe("after git ran, the worktrees not read again", () => {
  /** A harness for `r` whose worktree reads after a change throw `error`. */
  const failingAfter = (r: string, error: () => Error) =>
    harness(
      r,
      listingFails(r, (_read, changed) => (changed ? error() : null))
    );

  it("add answers the folder given when git added it", async () => {
    const r = repo();
    git(["branch", "feat"], r);
    const target = path.join(place(), "feat");
    const h = failingAfter(r, listFailed);
    h.answer(target);

    expect(await h.commands.add(r, { local: "feat" })).toBe(target);
    expect(h.errors()).toEqual([]);
    expect(worktreePaths(r)).toContain(toRepoPath(target));
  });

  it("add says git's line when git refused", async () => {
    const r = repo();
    const h = failingAfter(r, listFailed);
    h.answer(path.join(place(), "again"));

    // No such branch: git refuses it.
    expect(await h.commands.add(r, { local: "nope" })).toBeNull();
    const [message] = h.errors();
    expect(message).toMatch(/^worktree\.add\.failed: \S/);
    expect(message).not.toContain("cannot list the worktrees");
  });

  it("lock answers true when git locked it", async () => {
    const r = repo();
    const wt = linked(r, "feat");
    const h = failingAfter(r, listFailed);
    h.answer("why");

    expect(await h.commands.lock(r, wt)).toBe(true);
    expect(h.errors()).toEqual([]);
    expect(attributesOf(r, wt)).toContain("locked why");
  });

  it("lock says git's line when git refused", async () => {
    const r = repo();
    const wt = linked(r, "feat");
    // Locked by someone else between the question and git: git refuses.
    const { ports, calls, answers } = fakePorts();
    const commands = createWorktreeCommands({
      prompts: ports.prompts,
      l10n: ports.l10n,
      gitClientFor: listingFails(r, (_read, changed) => (changed ? listFailed() : null)),
      runRepoMutation: async (_repo, work) => {
        git(["worktree", "lock", "--reason", "theirs", wt], r);
        await work();
      }
    });
    answers.replies.push("mine");

    expect(await commands.lock(r, wt)).toBe(false);
    const errors = calls.filter(([name]) => name === "showError").map(([, m]) => m);
    expect(errors).toEqual([expect.stringMatching(/^worktree\.lock\.failed: \S/)]);
    expect(errors[0]).not.toContain("cannot list the worktrees");
  });

  it("unlock answers true when git unlocked it", async () => {
    const r = repo();
    const wt = linked(r, "feat");
    git(["worktree", "lock", wt], r);
    const h = failingAfter(r, listFailed);

    expect(await h.commands.unlock(r, wt)).toBe(true);
    expect(h.errors()).toEqual([]);
    expect(attributesOf(r, wt).some((line) => line.startsWith("locked"))).toBe(false);
  });

  it("prune answers true when git pruned, saying nothing is still listed", async () => {
    const r = repo();
    const gone = linked(r, "gone");
    rmrf(gone);
    const h = failingAfter(r, listFailed);
    h.answer("worktree.prune.confirmYes");

    expect(await h.commands.prune(r)).toBe(true);
    expect(h.errors()).toEqual([]);
    expect(worktreePaths(r)).toEqual([toRepoPath(r)]);
  });

  describe("the read stopped by its abort signal (#450)", () => {
    it.each([
      [
        "add",
        (r: string) => {
          git(["branch", "feat"], r);
          return {
            answers: [path.join(place(), "feat")],
            run: (c: ReturnType<typeof createWorktreeCommands>) => c.add(r, { local: "feat" }),
            idle: null
          };
        }
      ],
      [
        "lock",
        (r: string) => {
          const wt = linked(r, "feat");
          return {
            answers: ["why"],
            run: (c: ReturnType<typeof createWorktreeCommands>) => c.lock(r, wt),
            idle: false
          };
        }
      ],
      [
        "unlock",
        (r: string) => {
          const wt = linked(r, "feat");
          git(["worktree", "lock", wt], r);
          return {
            answers: [],
            run: (c: ReturnType<typeof createWorktreeCommands>) => c.unlock(r, wt),
            idle: false
          };
        }
      ],
      [
        "prune",
        (r: string) => {
          rmrf(linked(r, "gone"));
          return {
            answers: ["worktree.prune.confirmYes"],
            run: (c: ReturnType<typeof createWorktreeCommands>) => c.prune(r),
            idle: false
          };
        }
      ]
    ])("%s shows nothing and logs one line", async (_command, scene) => {
      const r = repo();
      const { answers, run, idle } = scene(r);
      const h = failingAfter(r, listAborted);
      h.answer(...answers);

      expect(await run(h.commands)).toBe(idle);
      expect(h.errors()).toEqual([]);
      expect(h.logs()).toEqual([expect.stringContaining("git worktree list: aborted")]);
    });
  });
});
