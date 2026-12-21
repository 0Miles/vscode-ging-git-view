/* A Tab's working tree panel (#403) — its side views' Changes view — as the main process answers it: each of
 * the panel's requests handed to core's working tree service, and its answer
 * put back in the panel's words. Apart from Electron, so the tests drive it
 * as the page does. */

import type { ConflictCommands } from "@ging/core/extension/conflictCommands";
import type { WorkingTreeService } from "@ging/core/extension/workingTreeService";
import type { L10n } from "@ging/core/host/ports";
import type { ConflictOpener } from "@ging/webview/desktop/conflictOpen/protocol";
import type {
  WorkingTreeRequest,
  WorkingTreeShowDiffRequest,
  WorkingTreeStatusMessage,
  WorkingTreeStrings
} from "@ging/webview/desktop/workingTree/protocol";

/** The panel's words, in the app's language, its shortcut the platform's. */
export function workingTreeStrings(
  l10n: Pick<L10n, "t">,
  platform: NodeJS.Platform
): WorkingTreeStrings {
  const t = (key: string, ...args: string[]) => l10n.t(`desktop.workingTree.${key}`, ...args);
  return {
    title: t("title"),
    // The column's other views' Refresh, in the same words.
    refresh: l10n.t("desktop.sideView.refresh"),
    // And their More Actions, on the heading's "…" when its buttons do not
    // all fit beside its title.
    moreActions: l10n.t("desktop.sideView.more"),
    message: t("message", platform === "darwin" ? "⌘Enter" : "Ctrl+Enter"),
    commit: t("commit"),
    staged: t("staged"),
    unstaged: t("unstaged"),
    conflicted: t("conflicted"),
    stage: t("stage"),
    stageAll: t("stageAll"),
    unstage: t("unstage"),
    unstageAll: t("unstageAll"),
    clean: t("clean"),
    // Filled in by the panel, which knows the count.
    more: t("more", "{0}"),
    submodule: t("submodule"),
    changes: {
      added: t("change.added"),
      modified: t("change.modified"),
      deleted: t("change.deleted"),
      renamed: t("change.renamed"),
      copied: t("change.copied"),
      typeChanged: t("change.typeChanged"),
      untracked: t("change.untracked"),
      conflicted: t("change.conflicted")
    },
    amend: t("amend"),
    amendCommit: t("amendCommit"),
    signOff: t("signOff"),
    signOffDetail: t("signOffDetail"),
    cannotAmend: {
      unborn: t("cannotAmend.unborn"),
      merge: t("cannotAmend.merge"),
      rebase: t("cannotAmend.rebase"),
      cherrypick: t("cannotAmend.cherrypick"),
      revert: t("cannotAmend.revert")
    },
    // Filled in by the panel, which knows the branches.
    amendPushed: t("amendPushed", "{0}"),
    amendPushedConfirm: t("amendPushedConfirm"),
    identityUnknown: t("identityUnknown"),
    // Its button opens a conflicted file the default way (#411); its menu
    // names both ways, as the graph's banner's menu does.
    openConflict: t("openConflict"),
    openInMergeEditor: l10n.t("desktop.conflict.openInMergeEditor"),
    openInMergeTool: l10n.t("desktop.conflict.openInMergeTool"),
    // The graph's conflict banner's words, for the same buttons.
    markResolved: l10n.t("conflict.markResolved"),
    // Filled in by the panel, which knows the operation.
    inProgress: t("inProgress", "{0}"),
    operations: {
      merge: l10n.t("conflict.op.merge"),
      rebase: l10n.t("conflict.op.rebase"),
      cherrypick: l10n.t("conflict.op.cherryPick"),
      revert: l10n.t("conflict.op.revert")
    },
    // The graph's conflict banner's words (#702); filled in by the panel,
    // which knows the branch and the count.
    childRebase: {
      progress: l10n.t("conflict.childRebase.progress", "{0}", "{1}"),
      remaining: l10n.t("conflict.childRebase.remaining", "{0}")
    },
    continue: l10n.t("conflict.continue"),
    abort: l10n.t("conflict.abort"),
    openFile: t("openFile"),
    discard: t("discard"),
    discardAll: t("discardAll"),
    // Filled in by the panel, which knows the file or the count.
    discardOne: t("discardOne", "{0}"),
    deleteOne: t("deleteOne", "{0}"),
    discardMany: t("discardMany", "{0}"),
    discardManyUntracked: t("discardManyUntracked", "{0}"),
    discardConfirm: t("discardConfirm"),
    deleteConfirm: t("deleteConfirm"),
    viewAsTree: t("viewAsTree"),
    viewAsList: t("viewAsList")
  };
}

/** How the panel's conflicts are worked (#410, #411): a file opened in the
 *  merge tool or the merge editor (`DesktopOpener.openConflict`), and the
 *  question before one still holding markers is marked resolved. */
export type WorkingTreeConflicts = Pick<ConflictCommands, "confirmResolve"> & {
  openConflict(file: string, using?: ConflictOpener): Promise<void>;
  /** Open the working tree's `file`, by its path in the repository, as the
   *  graph's Open File does (`Opener.openFile`); rejects when it could not. */
  openFile(file: string): PromiseLike<unknown>;
};

/** Answer one of the panel's requests: the working tree after it, why it
 *  failed, if it did, and the panel's `strings`. A conflict's (#410) go
 *  through `conflicts` first: a file still holding markers is marked resolved
 *  only once the user says so, and a file is opened, not waited on — the
 *  merge tool or the merge editor is open as long as the user works in it,
 *  and what it changes refreshes the graph, which reads the panel anew. */
export async function answerWorkingTree(
  service: WorkingTreeService,
  conflicts: WorkingTreeConflicts,
  strings: WorkingTreeStrings,
  request: Exclude<WorkingTreeRequest, WorkingTreeShowDiffRequest>
): Promise<WorkingTreeStatusMessage> {
  const answer = await (async () => {
    switch (request.command) {
      case "workingTreeLoad":
        return service.status();
      case "workingTreeStage":
        return service.stage(request.paths);
      case "workingTreeUnstage":
        return service.unstage(request.paths);
      // Asked about in the panel, which knows which are untracked.
      case "workingTreeDiscard":
        return service.discard(request.paths);
      case "workingTreeOpenFile": {
        const failed = await Promise.resolve(conflicts.openFile(request.path)).then(
          () => null,
          (e: unknown) => (e instanceof Error ? e.message : String(e))
        );
        const read = await service.status();
        return failed === null ? read : { ...read, error: failed };
      }
      case "workingTreeCommit":
        return service.commit({
          message: request.message,
          amend: request.amend === true,
          signOff: request.signOff === true,
          rewritePushed: request.rewritePushed
        });
      case "workingTreeOpenConflict":
        void conflicts.openConflict(request.path, request.using);
        return service.status();
      case "workingTreeResolve":
        return (await conflicts.confirmResolve(request.paths))
          ? service.resolve(request.paths)
          : service.status();
      case "workingTreeContinue":
        return service.continueOperation();
      case "workingTreeAbort":
        return service.abortOperation();
    }
  })();
  return {
    command: "workingTreeStatus",
    request: request.command,
    ...answer,
    strings
  };
}
