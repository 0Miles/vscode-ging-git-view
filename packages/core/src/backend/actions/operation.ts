import type { SimpleGit } from "simple-git";

import { resolveFiles } from "@ging/core/backend/actions/workingTree";
import {
  type ChildRebaseRecords,
  childRebaseRecords,
  claimChildRebase,
  forgetChildRebase,
  settleChildRebase
} from "@ging/core/backend/childRebaseRecord";
import { detectOperation, operationState } from "@ging/core/backend/queries/operationState";
import type { ActionPayload, GitOperation } from "@ging/shared/backend/types";

/** The git subcommand that owns `--continue` / `--abort` for each operation. */
function operationCommand(operation: GitOperation): string {
  return operation === "cherrypick" ? "cherry-pick" : operation;
}

/** Continue the in-progress operation. No-op if nothing is in progress; fails
 *  early with a clear message if conflicts remain (rather than letting git emit
 *  its lower-level "you have unmerged files" error). The commit-message editor
 *  is a no-op for every git child (see gitClient), so this never blocks.
 *
 *  Resolves to the child branches moved along by a rebase GING started and
 *  this finished (#702): none for any other operation, for a rebase it only
 *  took to its next conflict, and for one GING has no record of. */
export async function continueOperation(
  git: SimpleGit,
  records: ChildRebaseRecords = childRebaseRecords
): Promise<string[]> {
  const { operation, conflictedFiles } = await operationState(git);
  if (operation === null) return [];
  if (conflictedFiles.length > 0) {
    throw new Error(`Resolve the remaining conflicts first: ${conflictedFiles.join(", ")}`);
  }
  // Matched to GING's record while the rebase is still paused: what git
  // leaves once it ends cannot tell one rebase from another.
  const recorded = operation === "rebase" && (await claimChildRebase(git, records));
  await git.raw([operationCommand(operation), "--continue"]);
  return recorded ? settleChildRebase(git, records) : [];
}

/** Abort the in-progress operation, restoring the pre-operation state. No-op if
 *  nothing is in progress. An aborted rebase moved no child branch, so GING's
 *  record of the ones it was moving goes with it. */
export async function abortOperation(
  git: SimpleGit,
  records: ChildRebaseRecords = childRebaseRecords
): Promise<void> {
  const operation = await detectOperation(git);
  if (operation === null) return;
  await git.raw([operationCommand(operation), "--abort"]);
  if (operation === "rebase") await forgetChildRebase(git, records);
}

/** Mark a conflicted file resolved from the graph's conflict banner, through
 *  the Working Tree panel's `resolveFiles` (#410): the name is taken as
 *  written rather than as a pathspec pattern (#468), and a file the user
 *  deleted is recorded as deleted. A path not in conflict is left alone. */
export async function markResolved(
  git: SimpleGit,
  input: ActionPayload<"markResolved">
): Promise<void> {
  await resolveFiles(git, [input.filePath]);
}
