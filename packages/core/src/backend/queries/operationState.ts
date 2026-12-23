import * as fs from "node:fs";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import { unmergedFiles } from "@ging/core/backend/queries/unmergedFiles";
import type { ChildRebaseProgress, GitOperation } from "@ging/shared/backend/types";

/** The repository's own git dir, absolute; null when git cannot say. */
export async function absoluteGitDir(git: SimpleGit): Promise<string | null> {
  try {
    return (await git.raw(["rev-parse", "--absolute-git-dir"])).trim();
  } catch {
    return null;
  }
}

/** The operation whose markers are in `gitDir`, or null with none. */
export function operationIn(gitDir: string): GitOperation | null {
  const has = (marker: string): boolean => fs.existsSync(path.join(gitDir, marker));
  if (has("MERGE_HEAD")) return "merge";
  // rebase-merge (interactive/merge backend) or rebase-apply (am backend).
  if (has("rebase-merge") || has("rebase-apply")) return "rebase";
  if (has("CHERRY_PICK_HEAD")) return "cherrypick";
  if (has("REVERT_HEAD")) return "revert";
  return null;
}

/** Detect an in-progress git operation by the marker files/dirs git leaves in
 *  the git dir while it is paused (typically on conflict). Returns null when the
 *  working tree is in a normal state. */
export async function detectOperation(git: SimpleGit): Promise<GitOperation | null> {
  const gitDir = await absoluteGitDir(git);
  return gitDir === null ? null : operationIn(gitDir);
}

/** One todo line's command, spelled out, and the word after it. git accepts a
 *  one-letter form of each command read here. */
type TodoStep = { command: string; arg: string };
const LONG_FORM: Record<string, string> = { l: "label", t: "reset", u: "update-ref" };

function stepsOf(text: string): TodoStep[] {
  const steps: TodoStep[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const [word, arg = ""] = line.split(/\s+/);
    steps.push({ command: LONG_FORM[word] ?? word, arg });
  }
  return steps;
}

/** A ref as a branch name: `refs/heads/` dropped, any other ref in full. */
export const branchOf = (ref: string): string =>
  ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;

const isUpdateRef = (step: TodoStep) => step.command === "update-ref";

/**
 * How far a rebase that moves child branches along has got (#702), from what
 * git keeps in `rebase-merge/`: `headName` (`head-name`: the rebased branch's
 * ref, or `detached HEAD`), `done` (the todo lines already run, the one it
 * stopped on last) and `todo` (`git-rebase-todo`: the lines still to run).
 * Null when neither holds an `update-ref`: a rebase moving no other branch,
 * whose answer stays as it was.
 *
 * Which branch's commit it stopped on follows how the todo is laid out
 * (#194): a child branch's commits start with a `reset` to the label of where
 * it branches off and end with its `update-ref`. So until `done` holds a
 * `reset`, the rebase is still on the rebased branch's own commits. After
 * one, it is on the commits of the branch whose `update-ref` comes next in
 * `todo` — a nested child grown from another's tip follows that one's
 * `update-ref` with no `reset` between them — unless a `reset` comes first,
 * or none comes: then the todo has gone back to the rebased branch.
 */
export function childRebaseProgress(
  headName: string,
  done: string,
  todo: string
): ChildRebaseProgress | null {
  const ran = stepsOf(done);
  const left = stepsOf(todo);
  if (!ran.some(isUpdateRef) && !left.some(isUpdateRef)) return null;
  const rebased = headName.startsWith("refs/heads/") ? branchOf(headName) : null;
  const remaining = left.filter(isUpdateRef).length;
  if (!ran.some((step) => step.command === "reset")) return { branch: rebased, remaining };
  for (const step of left) {
    if (step.command === "reset") break;
    if (isUpdateRef(step)) return { branch: branchOf(step.arg), remaining };
  }
  return { branch: rebased, remaining };
}

/** {@link childRebaseProgress} of the rebase paused in `gitDir`, or null when
 *  there is none or its files cannot be read (the am backend's
 *  `rebase-apply`, say, which keeps no todo). */
function readChildRebaseProgress(gitDir: string): ChildRebaseProgress | null {
  const dir = path.join(gitDir, "rebase-merge");
  try {
    return childRebaseProgress(
      fs.readFileSync(path.join(dir, "head-name"), "utf8").trim(),
      fs.readFileSync(path.join(dir, "done"), "utf8"),
      fs.readFileSync(path.join(dir, "git-rebase-todo"), "utf8")
    );
  } catch {
    return null;
  }
}

/** The operation in progress, as {@link detectOperation} finds it, with a
 *  rebase's child-branch progress when it has any. */
export async function detectOperationProgress(
  git: SimpleGit
): Promise<{ operation: GitOperation | null; childRebase?: ChildRebaseProgress }> {
  const gitDir = await absoluteGitDir(git);
  if (gitDir === null) return { operation: null };
  const operation = operationIn(gitDir);
  if (operation !== "rebase") return { operation };
  const childRebase = readChildRebaseProgress(gitDir);
  return childRebase === null ? { operation } : { operation, childRebase };
}

/** The in-progress operation (if any), the files with unresolved conflicts,
 *  and, for a rebase moving child branches along, how far it has got. */
export async function operationState(git: SimpleGit): Promise<{
  operation: GitOperation | null;
  conflictedFiles: string[];
  childRebase?: ChildRebaseProgress;
}> {
  const { operation, childRebase } = await detectOperationProgress(git);
  if (operation === null) return { operation: null, conflictedFiles: [] };
  let conflictedFiles: string[] = [];
  try {
    conflictedFiles = await unmergedFiles(git);
  } catch {
    /* leave the list empty — the operation banner still shows continue/abort */
  }
  return childRebase === undefined
    ? { operation, conflictedFiles }
    : { operation, conflictedFiles, childRebase };
}
