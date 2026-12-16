/* The main process's half of the merge editor (#707, part of #411): what a
 * conflicted file of a Tab's repository is made of — its three sides and the
 * merge cut into blocks, read by core's `conflictSides` (#703) per the
 * `defaultFileEncoding` setting — sent to that Tab's page, which draws it
 * over its graph in the diff viewer's panel
 * (packages/webview/src/desktop/diff/). Its save is the graph's own
 * `saveMergeResult` (graphInstance.ts asks first when conflict markers are
 * left in it). Which of the app's ways into a conflict open it, and when, is
 * #704's: this is what they open it with. */

import path from "node:path";

import type { GitInstance } from "@ging/core/backend/gitClient";
import type { FileCodec } from "@ging/core/backend/utils/fileText";
import { readConflict } from "@ging/core/extension/fileContents";
import type { L10n } from "@ging/core/host/ports";
import type { UnmergeableReason } from "@ging/shared/backend/types";
import type { MergeEditorStrings, ShowMergeMessage } from "@ging/webview/desktop/diff/protocol";

/** What became of a merge editor asked for: shown; not, the page gone; or
 *  not, the file one the merge editor cannot take, and why (#703) — a file
 *  for another tool, which is the caller's to offer. */
export type MergeShown = "shown" | "pageGone" | UnmergeableReason;

/** Show `file`, repository-relative and conflicted in `repo`, in the merge
 *  editor of the Tab's page. Rejects when `repo` is not the Tab's
 *  repository, `file` leads out of it, or git failed. */
export type ShowMerge = (repo: string, file: string) => Promise<MergeShown>;

export type MergeEditorDeps = {
  /** git on the Tab's repository. */
  git: GitInstance;
  /** The `defaultFileEncoding` setting's codec, read for each merge: what
   *  the sides are read in, and what the save writes the result in. */
  fileCodec: () => FileCodec;
  l10n: Pick<L10n, "t">;
  /** The Tab's repository: the only one it reads conflicts of. */
  repoRoot: () => string;
  /** Hand the Tab's page a message; false when there is no page to take it. */
  post: (message: ShowMergeMessage) => boolean;
};

/** The merge editor's words for `file`, in the host's language. */
export function mergeEditorStrings(l10n: Pick<L10n, "t">, file: string): MergeEditorStrings {
  return {
    ours: l10n.t("desktop.merge.ours"),
    theirs: l10n.t("desktop.merge.theirs"),
    result: l10n.t("desktop.merge.result"),
    acceptOurs: l10n.t("desktop.merge.acceptOurs"),
    acceptTheirs: l10n.t("desktop.merge.acceptTheirs"),
    acceptName: l10n.t("desktop.merge.acceptName"),
    edited: l10n.t("desktop.merge.edited"),
    unresolved: l10n.t("desktop.merge.unresolved"),
    keyboard: l10n.t("desktop.merge.keyboard"),
    remainingNone: l10n.t("desktop.merge.remainingNone"),
    remainingOne: l10n.t("desktop.merge.remainingOne"),
    remainingMany: l10n.t("desktop.merge.remainingMany"),
    save: l10n.t("desktop.merge.save"),
    cancel: l10n.t("desktop.merge.cancel"),
    discardQuestion: l10n.t("desktop.merge.discardQuestion", file),
    discard: l10n.t("desktop.merge.discard"),
    notConflicted: l10n.t("desktop.merge.notConflicted", file),
    stagesChanged: l10n.t("desktop.merge.stagesChanged", file),
    stillConflicted: l10n.t("desktop.merge.stillConflicted", file),
    saveFailed: l10n.t("desktop.merge.saveFailed"),
    cannotShow: l10n.t("desktop.merge.cannotShow"),
    unplaced: l10n.t("desktop.merge.unplaced", file)
  };
}

export function createShowMerge(deps: MergeEditorDeps): ShowMerge {
  const { git, fileCodec, l10n, repoRoot, post } = deps;
  return async (repo, file) => {
    if (path.relative(path.resolve(repoRoot()), path.resolve(repo)) !== "") {
      throw new Error(`${repo} is not this Tab's repository`);
    }
    const sides = await readConflict(git(), file, fileCodec());
    // One it cannot take is not opened at all: the caller offers another way.
    if (!sides.mergeable) return sides.reason;
    const shown = post({
      command: "showMerge",
      title: l10n.t("desktop.merge.title", file),
      repo,
      path: file,
      base: sides.base,
      ours: sides.ours,
      theirs: sides.theirs,
      // What the result starts as: whatever was done in the file is kept.
      working: sides.working,
      blocks: sides.blocks,
      stages: sides.stages,
      strings: mergeEditorStrings(l10n, file)
    });
    return shown ? "shown" : "pageGone";
  };
}
