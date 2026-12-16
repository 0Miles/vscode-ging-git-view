import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterEach, describe, expect, it } from "vitest";

import { abortOperation, continueOperation } from "@ging/core/backend/actions/operation";
import { rebaseOn } from "@ging/core/backend/actions/rebase";
import {
  beginChildRebase,
  type ChildRebaseStart,
  ChildRebaseRecords,
  runChildRebase
} from "@ging/core/backend/childRebaseRecord";

import {
  git,
  makeChildRebaseRepo,
  resolveAndContinue,
  rev,
  rmrf,
  startChildRebase
} from "@ging/core/tests/helpers";

// #702: a rebase GING started moving child branches along says, when one of
// GING's own actions finishes it, which child branches it moved. GING's
// record of what it set out to move is in memory only: without one — a
// reload, or a rebase started elsewhere — nothing is said and nothing fails.

const repos: string[] = [];
afterEach(() => {
  for (const dir of repos.splice(0)) rmrf(dir);
});

// As the extension's client: no editor stops a `--continue`.
const client = (repo: string) =>
  simpleGit({ baseDir: repo, unsafe: { allowUnsafeEditor: true } }).env("GIT_EDITOR", "true");

function setUp() {
  const made = makeChildRebaseRepo();
  repos.push(made.repo);
  const start: ChildRebaseStart = {
    tip: "feature-a",
    children: [{ name: "feature-b", expectedTip: made.tips.featureB }]
  };
  return { ...made, start, git: client(made.repo), records: new ChildRebaseRecords() };
}

/** Settle the conflict on `f` the way the user does, before a Continue. */
function resolve(repo: string) {
  fs.writeFileSync(path.join(repo, "f"), "resolved");
  git(["add", "f"], repo);
}

describe("the child branches a rebase GING finished moved (real git)", () => {
  it("are named by the Continue that finishes a rebase GING started", async () => {
    const { repo, todo, tips, start, git: g, records } = setUp();
    await beginChildRebase(g, start, records);
    startChildRebase(repo, todo); // stops on A2

    resolve(repo);
    // On to the conflict on B2: not finished, so nothing to name yet.
    await expect(continueOperation(g, records)).rejects.toThrow();
    resolve(repo);

    expect(await continueOperation(g, records)).toEqual(["feature-b"]);
    expect(rev(repo, "feature-b")).not.toBe(tips.featureB);
  });

  it("are not named for a rebase GING has no record of", async () => {
    const { repo, todo, git: g, records } = setUp();
    startChildRebase(repo, todo);
    resolveAndContinue(repo); // on to B2
    resolve(repo);

    expect(await continueOperation(g, records)).toEqual([]);
    expect(await g.raw(["log", "-1", "--format=%s", "feature-b"])).toBe("B2\n");
  });

  it("are named at once by a rebase that finished without stopping", async () => {
    const { repo, todo, start, git: g, records } = setUp();

    const moved = await runChildRebase(
      g,
      start,
      async () => startChildRebase(repo, todo, "side"),
      records
    );

    expect(moved).toEqual(["feature-b"]);
  });

  it("are kept, when the rebase stops on a conflict, for the Continue that finishes it", async () => {
    const { repo, todo, start, git: g, records } = setUp();

    await expect(
      runChildRebase(
        g,
        start,
        async () => {
          startChildRebase(repo, todo);
          throw new Error("CONFLICT");
        },
        records
      )
    ).rejects.toThrow("CONFLICT");
    resolveAndContinue(repo); // past A2, on to B2
    resolve(repo);

    expect(await continueOperation(g, records)).toEqual(["feature-b"]);
  });

  it("are forgotten with a rebase aborted through GING", async () => {
    const { repo, todo, start, git: g, records } = setUp();
    await beginChildRebase(g, start, records);
    startChildRebase(repo, todo);
    await abortOperation(g, records);

    // The very same rebase again, started from a terminal this time.
    startChildRebase(repo, todo);
    resolveAndContinue(repo);
    resolve(repo);

    expect(await continueOperation(g, records)).toEqual([]);
  });

  it("are not named for a later rebase once the recorded one was finished from a terminal", async () => {
    const { repo, todo, start, git: g, records } = setUp();
    await beginChildRebase(g, start, records);
    startChildRebase(repo, todo);
    resolveAndContinue(repo);
    resolveAndContinue(repo); // finished, from the terminal: nothing asks
    // A rebase of another kind, its conflict continued through GING.
    git(["checkout", "-q", "main"], repo);
    fs.writeFileSync(path.join(repo, "f"), "main again");
    git(["commit", "-qam", "main again"], repo);
    git(["checkout", "-q", "feature-a"], repo);
    try {
      git(["rebase", "main"], repo);
    } catch {
      /* stops on f */
    }
    resolve(repo);

    expect(await continueOperation(g, records)).toEqual([]);
  });

  // Review F1: the same branch rebased again from the same commit, by a
  // plain rebase, is not the recorded one, though git's ORIG_HEAD after it
  // says the same.
  it("are not named for a plain rebase of the same commit after the recorded one was aborted from a terminal", async () => {
    const { repo, todo, start, git: g, records } = setUp();
    await beginChildRebase(g, start, records);
    startChildRebase(repo, todo);
    git(["rebase", "--abort"], repo);
    // feature-b moves on its own, so a stale record would call it moved.
    git(["checkout", "-q", "feature-b"], repo);
    fs.writeFileSync(path.join(repo, "b2.txt"), "b2");
    git(["add", "."], repo);
    git(["commit", "-qm", "B3"], repo);
    git(["checkout", "-q", "feature-a"], repo);

    await expect(rebaseOn(g, { obj: "main" })).rejects.toThrow();
    resolve(repo);

    expect(await continueOperation(g, records)).toEqual([]);
  });

  // Review F2: a second child rebase git refuses, a rebase being paused
  // already, leaves the paused one's record as it was.
  it("are still named for the paused rebase after git refused another one", async () => {
    const { repo, todo, start, git: g, records } = setUp();
    await beginChildRebase(g, start, records);
    startChildRebase(repo, todo); // stops on A2

    await expect(
      runChildRebase(
        g,
        { tip: "feature-a", children: [{ name: "side", expectedTip: rev(repo, "side") }] },
        async () => {
          await g.raw(["rebase", "main"]);
        },
        records
      )
    ).rejects.toThrow();
    resolveAndContinue(repo); // past A2, on to B2
    resolve(repo);

    expect(await continueOperation(g, records)).toEqual(["feature-b"]);
  });

  // Review F3: a reset during the pause rewrites ORIG_HEAD; the rebase is
  // still the recorded one.
  it("are named after a reset during the pause", async () => {
    const { repo, todo, start, git: g, records } = setUp();
    await beginChildRebase(g, start, records);
    startChildRebase(repo, todo);
    resolveAndContinue(repo); // on to B2
    git(["reset", "--hard", "HEAD"], repo);
    resolve(repo);

    expect(await continueOperation(g, records)).toEqual(["feature-b"]);
  });
});
