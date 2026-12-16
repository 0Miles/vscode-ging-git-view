import * as fs from "node:fs/promises";
import * as path from "node:path";

import type { SimpleGit } from "simple-git";

import { resolveFiles } from "@ging/core/backend/actions/workingTree";
import { encodeFileText } from "@ging/core/backend/queries/commitFileContent";
import {
  leavesRepository,
  readConflictIndex,
  stageIds
} from "@ging/core/backend/queries/conflictSides";
import { unmergedFiles } from "@ging/core/backend/queries/unmergedFiles";
import type {
  ActionPayload,
  ActionResponseExtra,
  ConflictStages,
  SaveMergeFailure
} from "@ging/shared/backend/types";

/** A merge editor's save that did not go through, and why
 *  (`SaveMergeFailure`). */
export class MergeResultError extends Error {
  constructor(
    readonly failure: SaveMergeFailure,
    file: string
  ) {
    super(
      failure === "notConflicted"
        ? `${file} is no longer in conflict`
        : failure === "stagesChanged"
          ? `the conflict in ${file} has changed since it was read`
          : `${file} is still in conflict`
    );
    this.name = "MergeResultError";
  }
}

/** What a save reports beside its status. */
export function saveMergeFacts(error: unknown): ActionResponseExtra<"saveMergeResult"> {
  return { saveMergeFailure: error instanceof MergeResultError ? error.failure : null };
}

const sameStages = (a: ConflictStages, b: ConflictStages) =>
  a.base === b.base && a.ours === b.ours && a.theirs === b.theirs;

/**
 * The merge editor's save (#703): `input.text` written as the working tree's
 * `input.filePath`, in `encoding` (the `defaultFileEncoding` setting), then
 * marked resolved through the Working Tree panel's `resolveFiles`.
 *
 * Judged by the unmerged paths before and after it (ADR-0030), and refused
 * with nothing written (`MergeResultError`) when the file is no longer
 * unmerged, or when a stage is no longer the blob in `input.expectedStages`:
 * the conflict changed under the editor — a merge aborted and run again, a
 * stage rewritten — and the text was made for another one. A file still
 * unmerged once marked resolved is a `stillConflicted` failure.
 *
 * The checks narrow the window before the write, they do not close it: the
 * index may still change between the last read and the write.
 */
export async function saveMergeResult(
  git: SimpleGit,
  input: ActionPayload<"saveMergeResult">,
  encoding: string
): Promise<void> {
  const file = input.filePath;
  if (leavesRepository(file) || !(await unmergedFiles(git)).includes(file)) {
    throw new MergeResultError("notConflicted", file);
  }
  if (!sameStages(stageIds(await readConflictIndex(git, file)), input.expectedStages)) {
    throw new MergeResultError("stagesChanged", file);
  }
  const top = (await git.revparse(["--show-toplevel"])).trim();
  await fs.writeFile(path.resolve(top, file), encodeFileText(input.text, encoding));
  await resolveFiles(git, [file]);
  if ((await unmergedFiles(git)).includes(file)) {
    throw new MergeResultError("stillConflicted", file);
  }
}
