/**
 * What a host reads of git to decide how a conflicted file opens by default
 * (#411): the merge tool the user configured for git. Host-neutral; the
 * desktop host is its only caller — its opener, which opens a file in the
 * merge tool when one is configured and in its built-in merge editor
 * otherwise. Whether the merge editor takes the file is the merge editor's
 * own reading (#707's `showMerge`, by `conflictSides`), not asked here.
 */

import type { SimpleGit } from "simple-git";

import { configuredMergeTool } from "@ging/core/backend/actions/mergeTool";

export type ConflictOpeningDeps = {
  /** The repository's git client. */
  git: () => SimpleGit;
};

export type ConflictOpeningReads = {
  /** The merge tool configured for git — `merge.guitool`, falling back to
   *  `merge.tool` — or `null` with none. */
  configuredMergeTool(): Promise<string | null>;
};

export function createConflictOpening(deps: ConflictOpeningDeps): ConflictOpeningReads {
  return { configuredMergeTool: () => configuredMergeTool(deps.git()) };
}
