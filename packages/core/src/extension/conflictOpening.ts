/**
 * What a host reads of git to decide how a conflicted file opens (#411): the
 * merge tool the user configured for git, and whether the merge editor takes
 * the file. Host-neutral; the desktop host is its only caller — its opener,
 * which opens a file in the merge tool when one is configured and in its
 * built-in merge editor otherwise, saying why when the editor does not take
 * it.
 */

import type { SimpleGit } from "simple-git";

import { configuredMergeTool } from "@ging/core/backend/actions/mergeTool";
import { conflictSides } from "@ging/core/backend/queries/conflictSides";
import { FILE_TEXT_LIMIT, type FileCodec } from "@ging/core/backend/utils/fileText";
import type { UnmergeableReason } from "@ging/shared/backend/types";

export type ConflictOpeningDeps = {
  /** The repository's git client. */
  git: () => SimpleGit;
  /** The codec of the `defaultFileEncoding` setting, as the merge editor
   *  reads the file with it. */
  codec: () => FileCodec;
};

export type ConflictOpeningReads = {
  /** The merge tool configured for git — `merge.guitool`, falling back to
   *  `merge.tool` — or `null` with none. */
  configuredMergeTool(): Promise<string | null>;
  /** Why the merge editor does not take `file`, repository-relative, or
   *  `null` when it does: read as the merge editor reads it (`conflictSides`,
   *  #703), up to the same limit. Rejects when git fails. */
  unmergeable(file: string): Promise<UnmergeableReason | null>;
};

export function createConflictOpening(deps: ConflictOpeningDeps): ConflictOpeningReads {
  return {
    configuredMergeTool: () => configuredMergeTool(deps.git()),
    unmergeable: async (file) => {
      const sides = await conflictSides(deps.git(), file, {
        codec: deps.codec(),
        limit: FILE_TEXT_LIMIT
      });
      return sides.mergeable ? null : sides.reason;
    }
  };
}
