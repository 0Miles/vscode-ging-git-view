import * as fs from "node:fs";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import { absoluteGitDir, detectOperation } from "@ging/core/backend/queries/operationState";

/** A child branch GING set out to move along with a rebase (#194): its name,
 *  and the commit it pointed at when the rebase started. */
export type ChildRebaseChild = { name: string; expectedTip: string };

/** What GING notes as it starts a rebase moving child branches along: the
 *  branch or commit being rebased, and the children it chose to move. */
export type ChildRebaseStart = { tip: string; children: readonly ChildRebaseChild[] };

type Recorded = { origHead: string; children: readonly ChildRebaseChild[] };

/**
 * The child branches each rebase GING started is moving along (#702), by the
 * repository's git dir, so that whichever of GING's actions finishes it — the
 * one that started it, or a Continue from the graph or the working tree
 * panel — can say which branches it moved.
 *
 * Kept in memory only, on purpose: after a reload there is no record, and a
 * rebase finished from a terminal never asks for it; either way nothing is
 * said, and nothing fails. A record outliving its rebase that way is dropped
 * the next time GING finishes a rebase there: that one is told apart by the
 * commit it started from, which git keeps as `orig-head` while it runs and as
 * `ORIG_HEAD` after.
 */
export class ChildRebaseRecords {
  private readonly byGitDir = new Map<string, Recorded>();

  set(gitDir: string, recorded: Recorded): void {
    this.byGitDir.set(gitDir, recorded);
  }
  get(gitDir: string): Recorded | undefined {
    return this.byGitDir.get(gitDir);
  }
  delete(gitDir: string): void {
    this.byGitDir.delete(gitDir);
  }
}

/** The one shared by every caller in the process: a rebase started from one
 *  panel may be continued from another. */
export const childRebaseRecords = new ChildRebaseRecords();

/** The file `name` in `gitDir`, trimmed; null when there is none. */
function readGitFile(gitDir: string, ...name: string[]): string | null {
  try {
    return fs.readFileSync(path.join(gitDir, ...name), "utf8").trim();
  } catch {
    return null;
  }
}

/** Note that a rebase of `start.tip` moving `start.children` along is about
 *  to start. Throws when `tip` names no commit, as the rebase would. */
export async function beginChildRebase(
  git: SimpleGit,
  start: ChildRebaseStart,
  records: ChildRebaseRecords = childRebaseRecords
): Promise<void> {
  const gitDir = await absoluteGitDir(git);
  if (gitDir === null) return;
  const origHead = (await git.raw(["rev-parse", "--verify", `${start.tip}^{commit}`])).trim();
  records.set(gitDir, { origHead, children: [...start.children] });
}

/** Drop the repository's record: its rebase was aborted. */
export async function forgetChildRebase(
  git: SimpleGit,
  records: ChildRebaseRecords = childRebaseRecords
): Promise<void> {
  const gitDir = await absoluteGitDir(git);
  if (gitDir !== null) records.delete(gitDir);
}

/**
 * After one of GING's actions ran a rebase on: the child branches it moved,
 * once it has finished. None while it is still paused — the record is kept
 * for the Continue that finishes it, unless the rebase paused there is
 * another one — and none without a record.
 *
 * A branch counts as moved when it now points somewhere other than where it
 * did when the rebase started. One git could not move (deleted, or moved by
 * hand meanwhile, which git refuses to overwrite) is left out, as is one the
 * rebase left where it was.
 */
export async function settleChildRebase(
  git: SimpleGit,
  records: ChildRebaseRecords = childRebaseRecords
): Promise<string[]> {
  const gitDir = await absoluteGitDir(git);
  if (gitDir === null) return [];
  const recorded = records.get(gitDir);
  if (recorded === undefined) return [];
  if ((await detectOperation(git)) === "rebase") {
    if (readGitFile(gitDir, "rebase-merge", "orig-head") !== recorded.origHead) {
      records.delete(gitDir);
    }
    return [];
  }
  records.delete(gitDir);
  if (readGitFile(gitDir, "ORIG_HEAD") !== recorded.origHead) return [];
  if (recorded.children.length === 0) return [];
  const tips = new Map<string, string>();
  const listed = await git.raw([
    "for-each-ref",
    "--format=%(objectname) %(refname)",
    ...recorded.children.map((child) => `refs/heads/${child.name}`)
  ]);
  for (const line of listed.split("\n")) {
    const space = line.indexOf(" ");
    if (space > 0) tips.set(line.slice(space + 1), line.slice(0, space));
  }
  return recorded.children
    .filter((child) => {
      const tip = tips.get(`refs/heads/${child.name}`);
      return tip !== undefined && tip !== child.expectedTip;
    })
    .map((child) => child.name);
}

/**
 * Run `rebase`, a rebase moving `start.children` along, recorded as it
 * starts, and answer the children it moved when it finished at once. When it
 * stops on a conflict the record stays for the Continue that finishes it, and
 * the conflict goes on to the caller; when it fails without starting, the
 * record goes too.
 */
export async function runChildRebase(
  git: SimpleGit,
  start: ChildRebaseStart,
  rebase: () => Promise<void>,
  records: ChildRebaseRecords = childRebaseRecords
): Promise<string[]> {
  await beginChildRebase(git, start, records);
  try {
    await rebase();
  } catch (e: unknown) {
    if ((await detectOperation(git)) !== "rebase") await forgetChildRebase(git, records);
    throw e;
  }
  return settleChildRebase(git, records);
}
