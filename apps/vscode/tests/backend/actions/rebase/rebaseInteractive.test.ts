import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { continueOperation } from "@ging/core/backend/actions/operation";
import {
  ChildrenRefusedError,
  rebaseInteractive,
  rebaseWithChildren,
  type RebaseTodoStager
} from "@ging/core/backend/actions/rebase";
import { resetUncommittedChanges } from "@ging/core/backend/actions/workingTree";
import { gitClientFactory } from "@ging/core/backend/gitClient";
import { operationState } from "@ging/core/backend/queries/operationState";
import { rebaseChildren } from "@ging/core/backend/queries/rebaseChildren";
import { shellCommandPath } from "@ging/core/backend/utils/shellPath";
import type { ActionPayload } from "@ging/shared/backend/types";
import { rebaseTodo } from "@ging/shared/backend/utils/rebasePlan";

import { git, makeRepo, makeTempDir, rmrf, toRepoPath } from "@ging/core/tests/helpers";

// Drives the real helper git runs as GIT_SEQUENCE_EDITOR — the shell script and
// the node bundle, not a stand-in. The mechanism is the part of this feature
// most likely to break silently (a todo that never reaches git keeps every
// commit and still exits 0), so it is tested end to end against git.
//
// Both actions that stage a todo are here, in one file, because the build in
// `beforeAll` writes the shared out/ folder: two files building it at once, in
// parallel workers, trip over each other.

const REPO_ROOT = path.resolve(__dirname, "../../../..");
const OUT = path.join(REPO_ROOT, "out");

/**
 * Run the project's own build so the helper exists.
 *
 * CI runs `pnpm run test` on a fresh checkout with nothing built before it, so
 * reading out/ directly made these fail for a reason unrelated to the code they
 * cover. Building here rather than reusing whatever is lying in out/ also keeps
 * the test honest about the source, and makes it notice if the helper ever
 * stops being built at all.
 */
beforeAll(() => {
  cp.execFileSync(process.execPath, ["esbuild.js"], { cwd: REPO_ROOT, stdio: "pipe" });
  // The build copies the script without an executable bit, and git runs the
  // sequence editor through a shell that will not run a file it cannot execute.
  // At runtime SequenceEditorManager chmods it on construction (as the askpass
  // manager does for its own scripts); this test reaches the file directly, so
  // it has to do the same. Invisible on Windows, where there is no such bit.
  fs.chmodSync(path.join(OUT, "sequenceEditor.sh"), 0o755);
}, 120_000);

let repo: string;
let todoPath: string;

/** The manager's contract, backed by the same file the shipped helper reads. */
function stager(): RebaseTodoStager {
  return {
    stage: (todo) => fs.writeFileSync(todoPath, todo, "utf8"),
    wasApplied: () => !fs.existsSync(todoPath),
    discard: () => {
      try {
        fs.unlinkSync(todoPath);
      } catch {
        /* nothing staged */
      }
    }
  };
}

/** The shipped client, carrying the same sequence-editor environment the
 *  extension hands it — including the stripping of inherited GIT_CONFIG_*. */
function client() {
  return gitClientFactory(repo, "git", undefined, {
    GIT_SEQUENCE_EDITOR: shellCommandPath(path.join(OUT, "sequenceEditor.sh")),
    GING_SEQUENCE_EDITOR_NODE: process.execPath,
    GING_SEQUENCE_EDITOR_MAIN: path.join(OUT, "sequenceEditorMain.js"),
    GING_REBASE_TODO: todoPath
  }).getInstance();
}

describe("rebaseInteractive", () => {
  function commit(name: string) {
    fs.writeFileSync(path.join(repo, name + ".txt"), name);
    git(["add", "."], repo);
    git(["commit", "-m", name], repo);
    return cp.execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo }).toString().trim();
  }

  function subjects(ref: string): string[] {
    return cp
      .execFileSync("git", ["log", "--format=%s", ref], { cwd: repo })
      .toString()
      .trim()
      .split("\n");
  }

  // base ← keep ← c1 ← c2 ← c3 on "topic"; "target" sits on main.
  let keep: string, c1: string, c2: string, c3: string, target: string;

  beforeEach(() => {
    repo = makeRepo();
    todoPath = path.join(
      os.tmpdir(),
      `ging-test-todo-${Math.abs(Date.now() % 1e9)}-${repo.length}`
    );
    commit("base");
    git(["checkout", "-b", "topic"], repo);
    keep = commit("keep");
    c1 = commit("c1");
    c2 = commit("c2");
    c3 = commit("c3");
    git(["checkout", "main"], repo);
    target = commit("target");
    git(["checkout", "topic"], repo);
  });

  afterEach(() => {
    rmrf(repo);
    try {
      fs.unlinkSync(todoPath);
    } catch {
      /* already consumed */
    }
  });

  it("drops a commit from the middle and still moves the branch", async () => {
    const todo = rebaseTodo([
      { hash: c1, message: "c1", keep: true },
      { hash: c2, message: "c2", keep: false },
      { hash: c3, message: "c3", keep: true }
    ]);

    await rebaseInteractive(
      client(),
      { newBase: target, upstream: keep, tip: "topic", todo },
      { stager: stager() }
    );

    // c2 is gone, the rest replayed onto target, and topic is what moved.
    expect(subjects("topic")).toEqual(["c3", "c1", "target", "base", "init"]);
    expect(
      cp.execFileSync("git", ["symbolic-ref", "--short", "HEAD"], { cwd: repo }).toString().trim()
    ).toBe("topic");
  });

  it("drops the newest commits — the case a plain range cannot express", async () => {
    const todo = rebaseTodo([
      { hash: c1, message: "c1", keep: true },
      { hash: c2, message: "c2", keep: false },
      { hash: c3, message: "c3", keep: false }
    ]);

    await rebaseInteractive(
      client(),
      { newBase: target, upstream: keep, tip: "topic", todo },
      { stager: stager() }
    );

    expect(subjects("topic")).toEqual(["c1", "target", "base", "init"]);
  });

  it("consumes the staged todo, so a survivor means the editor never ran", async () => {
    const s = stager();
    await rebaseInteractive(
      client(),
      {
        newBase: target,
        upstream: keep,
        tip: "topic",
        todo: rebaseTodo([{ hash: c1, message: "c1", keep: true }])
      },
      { stager: s }
    );
    expect(s.wasApplied()).toBe(true);
  });

  it("fails loudly when the todo never reaches git rather than keeping everything", async () => {
    // A client without the sequence-editor environment: git falls back to
    // GIT_EDITOR=true, keeps its own todo, and would replay every commit.
    const plain = gitClientFactory(repo, "git").getInstance();

    await expect(
      rebaseInteractive(
        plain,
        {
          newBase: target,
          upstream: keep,
          tip: "topic",
          todo: rebaseTodo([{ hash: c1, message: "c1", keep: false }])
        },
        { stager: stager() }
      )
    ).rejects.toThrow(/never reached git/);
  });
});

// --- Carrying 子分支 along (#705, ADR-0038) ---
//
// The child branches are found by the real 子分支 query, as the extension
// wires it.

describe("rebaseWithChildren", () => {
  function sh(...args: string[]): string {
    return cp.execFileSync("git", args, { cwd: repo, stdio: "pipe" }).toString().trim();
  }

  /** Commit `file` with `content` (default: the commit's own name). */
  function commit(name: string, file = name + ".txt", content = name): string {
    fs.writeFileSync(path.join(repo, file), content + "\n");
    git(["add", "."], repo);
    git(["commit", "-q", "-m", name], repo);
    return sh("rev-parse", "HEAD");
  }

  function subjects(ref: string): string[] {
    return sh("log", "--format=%s", ref).split("\n");
  }

  /** Every ref and where it points: what "nothing changed" is measured against. */
  function refs(): string {
    return sh("for-each-ref", "--format=%(refname) %(objectname)");
  }

  function rebaseInProgress(): boolean {
    return fs.existsSync(path.join(repo, ".git", "rebase-merge"));
  }

  // init ← base ← target                                main
  //          └ a1 ← a2 ← a3                              topic (rebased: base..topic)
  //              │    │    └ d1                          feat-d (grows from the tip)
  //              │    └ b1                               feat-b (from the middle)
  //              │        └ c1                           feat-c (nested: from feat-b)
  //              └ x1                                    feat-x (never chosen)
  //
  // `target` and `a2` both write shared.txt, so onto `target` the parent chain
  // conflicts once, at a2. Onto `quiet` (beside target, touching nothing else)
  // it does not conflict at all.
  let tip0: Record<string, string>;
  /** The commit `base`: the rebased range is `base..topic`. */
  let base: string;

  beforeEach(() => {
    repo = makeRepo();
    todoPath = path.join(os.tmpdir(), `ging-test-todo-${process.pid}-${Date.now() % 1e9}`);
    fs.writeFileSync(path.join(repo, "shared.txt"), "original\n");
    base = commit("base", "shared.txt", "original");
    git(["checkout", "-q", "-b", "topic"], repo);
    commit("a1");
    commit("a2", "shared.txt", "from a2");
    commit("a3");
    git(["checkout", "-q", "-b", "feat-d"], repo);
    commit("d1");
    git(["checkout", "-q", "-b", "feat-b", "topic~1"], repo);
    commit("b1");
    git(["checkout", "-q", "-b", "feat-c"], repo);
    commit("c1");
    git(["checkout", "-q", "-b", "feat-x", "topic~2"], repo);
    commit("x1");
    git(["checkout", "-q", "main"], repo);
    commit("target", "shared.txt", "from target");
    git(["checkout", "-q", "-b", "quiet", "main~1"], repo);
    commit("quiet");
    git(["checkout", "-q", "topic"], repo);
    tip0 = Object.fromEntries(
      ["topic", "feat-b", "feat-c", "feat-d", "feat-x"].map((b) => [b, sh("rev-parse", b)])
    );
  });

  afterEach(() => {
    rmrf(repo);
    try {
      fs.unlinkSync(todoPath);
    } catch {
      /* already consumed */
    }
  });

  /** The parent chain as the dialog would send it, every commit ticked. */
  function picks(): ActionPayload<"rebaseWithChildren">["picks"] {
    return sh("log", "--reverse", "--format=%H %s", `${base}..topic`)
      .split("\n")
      .map((line) => {
        const [hash, message] = line.split(" ");
        return { hash, message, keep: true };
      });
  }

  function move(newBase: string, children: string[], expected = tip0) {
    return rebaseWithChildren(
      client(),
      {
        newBase,
        upstream: base,
        tip: "topic",
        picks: picks(),
        children: children.map((name) => ({ name, expectedTip: expected[name] }))
      },
      {
        stager: stager(),
        findChildren: (g, range) => rebaseChildren(g, range)
      }
    );
  }

  /** Finish a stopped rebase the way a user at a terminal would — plain git, no
   *  GING, no sequence editor — resolving each stop by taking the rebased side's
   *  file. Returns how many times it stopped on a conflict. */
  function continueFromTerminal(): number {
    let stops = 0;
    while (rebaseInProgress()) {
      stops++;
      fs.writeFileSync(path.join(repo, "shared.txt"), "resolved\n");
      git(["add", "shared.txt"], repo);
      cp.spawnSync("git", ["rebase", "--continue"], {
        cwd: repo,
        stdio: "pipe",
        env: { ...process.env, GIT_EDITOR: "true" }
      });
      if (stops > 10) throw new Error("rebase never finished");
    }
    return stops;
  }

  it("moves each chosen child with only its own commits onto the new parent chain", async () => {
    await move("quiet", ["feat-b", "feat-c", "feat-d"]);

    expect(subjects("topic")).toEqual(["a3", "a2", "a1", "quiet", "base", "init"]);
    // Each child replays only its own commits, on the new copy of its fork point.
    expect(subjects("feat-b")).toEqual(["b1", "a2", "a1", "quiet", "base", "init"]);
    expect(subjects("feat-c")).toEqual(["c1", "b1", "a2", "a1", "quiet", "base", "init"]);
    expect(subjects("feat-d")).toEqual(["d1", "a3", "a2", "a1", "quiet", "base", "init"]);
    expect(sh("rev-parse", "feat-b~1")).toBe(sh("rev-parse", "topic~1"));
    expect(sh("rev-parse", "feat-c~1")).toBe(sh("rev-parse", "feat-b"));
    expect(sh("rev-parse", "feat-d~1")).toBe(sh("rev-parse", "topic"));
    // The unchosen child stays exactly where it was; the parent is still checked out.
    expect(sh("rev-parse", "feat-x")).toBe(tip0["feat-x"]);
    expect(sh("symbolic-ref", "--short", "HEAD")).toBe("topic");
    expect(rebaseInProgress()).toBe(false);
  });

  it("drops an unticked fork point from the children too", async () => {
    await rebaseWithChildren(
      client(),
      {
        newBase: "quiet",
        upstream: base,
        tip: "topic",
        picks: picks().map(({ hash, message }) => ({ hash, message, keep: message !== "a2" })),
        children: [{ name: "feat-b", expectedTip: tip0["feat-b"] }]
      },
      { stager: stager(), findChildren: (g, range) => rebaseChildren(g, range) }
    );

    expect(subjects("topic")).toEqual(["a3", "a1", "quiet", "base", "init"]);
    expect(subjects("feat-b")).toEqual(["b1", "a1", "quiet", "base", "init"]);
  });

  it("stops on the parent chain's conflict once, and children do not repeat it", async () => {
    await expect(move("main", ["feat-b", "feat-c", "feat-d"])).rejects.toThrow();
    expect(rebaseInProgress()).toBe(true);

    expect(continueFromTerminal()).toBe(1);
    expect(subjects("feat-b")).toEqual(["b1", "a2", "a1", "target", "base", "init"]);
    expect(subjects("feat-c")).toEqual(["c1", "b1", "a2", "a1", "target", "base", "init"]);
    expect(sh("rev-parse", "feat-b~1")).toBe(sh("rev-parse", "topic~1"));
  });

  it("puts every branch back with a plain git rebase --abort", async () => {
    const before = refs();
    await expect(move("main", ["feat-b", "feat-c", "feat-d"])).rejects.toThrow();
    expect(rebaseInProgress()).toBe(true);

    git(["rebase", "--abort"], repo);

    expect(refs()).toBe(before);
    expect(sh("symbolic-ref", "--short", "HEAD")).toBe("topic");
    expect(rebaseInProgress()).toBe(false);
  });

  it("finishes moving the children when the conflict is continued from a terminal", async () => {
    await expect(move("main", ["feat-b", "feat-d"])).rejects.toThrow();

    continueFromTerminal();

    expect(subjects("topic")).toEqual(["a3", "a2", "a1", "target", "base", "init"]);
    expect(sh("rev-parse", "feat-b~1")).toBe(sh("rev-parse", "topic~1"));
    expect(sh("rev-parse", "feat-d~1")).toBe(sh("rev-parse", "topic"));
    // feat-c was not chosen: it stays on the old b1, which stays where it was.
    expect(sh("rev-parse", "feat-c")).toBe(tip0["feat-c"]);
    expect(sh("rev-parse", "feat-c~1")).toBe(tip0["feat-b"]);
    expect(sh("symbolic-ref", "--short", "HEAD")).toBe("topic");
  });

  // #702: the children a rebase GING started moved are named by whichever of
  // GING's actions finishes it, and a stop says which branch it is on.
  it("names the children it moved when it finishes without stopping", async () => {
    expect(await move("quiet", ["feat-b", "feat-c", "feat-d"])).toEqual([
      "feat-b",
      "feat-c",
      "feat-d"
    ]);
  });

  it("names the children it moved through the Continue that finishes it", async () => {
    await expect(move("main", ["feat-b", "feat-d"])).rejects.toThrow();
    // Stopped on the parent's a2, with both children's update-refs still to run.
    expect(await operationState(client())).toEqual({
      operation: "rebase",
      conflictedFiles: ["shared.txt"],
      childRebase: { branch: "topic", remaining: 2 }
    });
    fs.writeFileSync(path.join(repo, "shared.txt"), "resolved\n");
    git(["add", "shared.txt"], repo);

    expect(await continueOperation(client())).toEqual(["feat-b", "feat-d"]);
    expect(rebaseInProgress()).toBe(false);
  });

  // Review F2: a second move git refuses while one is paused leaves the
  // paused one's record alone, so its Continue still names its children.
  it("still names the paused move's children after git refused a second one", async () => {
    await expect(move("main", ["feat-b", "feat-d"])).rejects.toThrow();
    await expect(move("quiet", ["feat-d"])).rejects.toThrow();
    fs.writeFileSync(path.join(repo, "shared.txt"), "resolved\n");
    git(["add", "shared.txt"], repo);

    expect(await continueOperation(client())).toEqual(["feat-b", "feat-d"]);
  });

  // Review F3: GING's Reset Uncommitted Changes during the pause rewrites
  // ORIG_HEAD; the Continue still names the children.
  it("names the children after Reset Uncommitted Changes during the pause", async () => {
    await expect(move("main", ["feat-b", "feat-d"])).rejects.toThrow();
    await resetUncommittedChanges(client());
    fs.writeFileSync(path.join(repo, "shared.txt"), "resolved\n");
    git(["add", "shared.txt"], repo);

    expect(await continueOperation(client())).toEqual(["feat-b", "feat-d"]);
  });

  // Review F4: a merge resolved to ours but not yet concluded leaves
  // MERGE_HEAD behind, which does not stop git from rebasing; the move is
  // recorded all the same, and its children named.
  function mergeResolvedToOurs() {
    git(["checkout", "-q", "-b", "clash", base], repo);
    commit("clash", "shared.txt", "from clash");
    git(["checkout", "-q", "topic"], repo);
    expect(cp.spawnSync("git", ["merge", "clash"], { cwd: repo, stdio: "pipe" }).status).not.toBe(
      0
    );
    git(["checkout", "--ours", "shared.txt"], repo);
    git(["add", "shared.txt"], repo);
    expect(fs.existsSync(path.join(repo, ".git", "MERGE_HEAD"))).toBe(true);
  }

  it("names the children it moved with a resolved merge still unconcluded", async () => {
    mergeResolvedToOurs();

    expect(await move("quiet", ["feat-b", "feat-d"])).toEqual(["feat-b", "feat-d"]);
  });

  it("names them through the Continue too, with a resolved merge still unconcluded", async () => {
    mergeResolvedToOurs();
    await expect(move("main", ["feat-b", "feat-d"])).rejects.toThrow();
    fs.writeFileSync(path.join(repo, "shared.txt"), "resolved\n");
    git(["add", "shared.txt"], repo);

    expect(await continueOperation(client())).toEqual(["feat-b", "feat-d"]);
  });

  it("says which child it stopped in, and how many branches are left, on a child's conflict", async () => {
    // b2 adds quiet.txt, which `quiet` adds too: onto it, only feat-b's own
    // section conflicts.
    git(["checkout", "-q", "feat-b"], repo);
    commit("b2", "quiet.txt", "from b2");
    git(["checkout", "-q", "topic"], repo);

    await expect(
      move("quiet", ["feat-b"], { ...tip0, "feat-b": sh("rev-parse", "feat-b") })
    ).rejects.toThrow();

    expect(await operationState(client())).toEqual({
      operation: "rebase",
      conflictedFiles: ["quiet.txt"],
      childRebase: { branch: "feat-b", remaining: 1 }
    });
  });

  it("refuses, changing no ref, when a chosen child moved after the dialog opened", async () => {
    const seen = { ...tip0 };
    git(["checkout", "-q", "feat-b"], repo);
    commit("b2");
    git(["checkout", "-q", "topic"], repo);
    const before = refs();

    await expect(move("quiet", ["feat-b", "feat-d"], seen)).rejects.toBeInstanceOf(
      ChildrenRefusedError
    );

    expect(refs()).toBe(before);
    expect(rebaseInProgress()).toBe(false);
    expect(fs.existsSync(todoPath)).toBe(false);
  });

  it("refuses, changing no ref, when a chosen child became one the query skips", async () => {
    const root = makeTempDir("ngg-wt-");
    const linked = toRepoPath(path.join(root, "wt"));
    try {
      git(["worktree", "add", "-q", linked, "feat-b"], repo);
      const before = refs();

      await expect(move("quiet", ["feat-b"])).rejects.toThrow(/checkedOutElsewhere/);

      expect(refs()).toBe(before);
      expect(rebaseInProgress()).toBe(false);
    } finally {
      git(["worktree", "remove", "--force", linked], repo);
      rmrf(root);
    }
  });
});
