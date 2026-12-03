import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterEach, describe, expect, it } from "vitest";

import {
  createWorktreeCommands,
  defaultWorktreePath,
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

function harness(repoDir: string) {
  const { ports, calls, answers } = fakePorts();
  const deps: WorktreeCommandsDeps = {
    prompts: ports.prompts,
    l10n: ports.l10n,
    gitClientFor: (r) => simpleGit(r ?? repoDir),
    runRepoMutation: recordingRunRepoMutation(calls),
    logger: ports.logger
  };
  return {
    commands: createWorktreeCommands(deps),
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

    expect(await h.commands.add(r, "feat")).toBe(toRepoPath(target));
    expect(h.picks()).toEqual([]);
    expect(out(["symbolic-ref", "--short", "HEAD"], target)).toBe("feat");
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

      expect(await h.commands.add(r, start)).toBeNull();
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
      await h.commands.add(r, "feat");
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
      expect(await h.commands.add(r, "feat")).toBeNull();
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
      expect(await h.commands.add(r, "feat")).toBe(toRepoPath(empty));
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

        expect(await h.commands.add(r, "feat")).toBeNull();
        const [message] = h.errors();
        expect(message).toMatch(/^worktree\.add\.failed: \S/);
        expect(String(message).split("\n")).toHaveLength(1);
        expect(message).not.toContain("dialog.branchCheckedOutElsewhere");
      });
    });

    it("says which worktree has the branch, as #507 says it", async () => {
      const r = repo();
      git(["branch", "held"], r);
      const other = path.join(place(), "other");
      git(["worktree", "add", other, "held"], r);
      const target = path.join(place(), "again");
      const h = harness(r);
      h.answer(target);

      expect(await h.commands.add(r, "held")).toBeNull();
      expect(h.errors()).toEqual([
        `worktree.add.failed: dialog.branchCheckedOutElsewhere|${toRepoPath(other)}`
      ]);
      expect(worktreePaths(r)).not.toContain(toRepoPath(target));
    });
  });

  it("starts nothing while one is under way", async () => {
    const r = repo();
    git(["branch", "feat"], r);
    const target = path.join(place(), "feat");
    const h = harness(r);
    h.answer(target);

    const first = h.commands.add(r, "feat");
    expect(h.commands.busy()).toBe(true);
    expect(await h.commands.add(r, "feat")).toBeNull();
    expect(await first).toBe(toRepoPath(target));
    expect(h.commands.busy()).toBe(false);
    // One question asked, by the first.
    expect(h.inputs()).toHaveLength(1);
  });
});
