/**
 * A conflict, as a host with no merge editor of its own works it (#410): a
 * conflicted file handed to the merge tool the user configured for git, and
 * the question to ask before a file still holding conflict markers is marked
 * resolved. Host-neutral; the desktop host is today's only caller — its
 * `Opener.openMergeEditor`, the Mark Resolved of the graph's conflict banner,
 * its working tree panel, and its own merge editor's save (#707). VS Code opens its own merge editor instead, and
 * its Mark Resolved asks nothing.
 */

import type { SimpleGit } from "simple-git";

import {
  configuredMergeTool,
  type MergeToolRun,
  mergeToolCanName,
  runMergeTool
} from "@ging/core/backend/actions/mergeTool";
import {
  filesWithConflictMarkers,
  holdsConflictMarker
} from "@ging/core/backend/queries/conflictMarkers";
import { unmergedFiles } from "@ging/core/backend/queries/unmergedFiles";
import { formatGitError, isGitAborted } from "@ging/core/backend/utils/gitError";
import type { HostLogger, L10n, Prompts, RunRepoMutation } from "@ging/core/host/ports";

export type ConflictCommandsDeps = {
  prompts: Pick<Prompts, "showInformation" | "showWarning" | "showError" | "choose">;
  l10n: L10n;
  logger: Pick<HostLogger, "log">;
  /** The repository's git client, for what is read and asked of git. */
  git: () => SimpleGit;
  /** Where and with what `git mergetool` runs: the repository's top, the
   *  client's git and environment. */
  mergeToolRun: () => MergeToolRun;
  /** The repository, for `runRepoMutation` and for reading its files. */
  repo: () => string;
  /** How the host makes a change to the repository outside the graph's
   *  bridge, the graph refreshed after it (ADR-0013). */
  runRepoMutation: RunRepoMutation;
};

export type ConflictCommands = {
  /**
   * Hand the conflicted `file`, repository-relative, to the merge tool the
   * user configured, and say what came of it once `git mergetool` has
   * returned: that the file is still in conflict, and what to do if the
   * tool is in fact still open, or nothing when it is resolved — the graph and
   * the panel, refreshed, show that. Says why when it runs nothing: the file
   * is in no conflict, no tool is configured, or one is still open.
   */
  mergeTool(file: string): Promise<void>;
  /** Whether to go on marking `files` resolved: `true` straight away when
   *  none still holds a conflict marker, the user's answer otherwise. A file
   *  in `texts` is judged by the text given there, about to be written in its
   *  place — the merge editor's result (#707) — and not by what is on disk. */
  confirmResolve(files: readonly string[], texts?: ReadonlyMap<string, string>): Promise<boolean>;
};

export function createConflictCommands(deps: ConflictCommandsDeps): ConflictCommands {
  const { prompts, l10n, logger } = deps;
  /** The file whose merge tool is open: one at a time. Two would each stage
   *  their file when done, and race for the index. */
  let open: string | null = null;

  const mergeTool = async (file: string): Promise<void> => {
    if (open !== null) {
      void prompts.showInformation(l10n.t("mergeTool.busy", open));
      return;
    }
    open = file;
    try {
      const git = deps.git();
      if (!(await unmergedFiles(git)).includes(file)) {
        void prompts.showInformation(l10n.t("mergeTool.notConflicted", file));
        return;
      }
      if (!mergeToolCanName(file)) {
        void prompts.showError(l10n.t("mergeTool.cannotName", file));
        return;
      }
      const tool = await configuredMergeTool(git);
      if (tool === null) {
        // `git mergetool` would guess one: a program the user never chose.
        // The desktop opener hands a file here with none configured only
        // when the user names the merge tool: by default it opens the merge
        // editor instead (#411).
        void prompts.showError(l10n.t("mergeTool.notConfigured"));
        return;
      }
      // Not muted while it is open: that is the user's own session, minutes
      // long it may be, and the watcher is a flag a mute would hold down for
      // all of it (repoMutation.ts). What it did is read after, refreshed.
      const run = deps.mergeToolRun();
      logger.log(`mergeTool: ${tool} on ${file} in ${run.repoPath}`);
      const outcome = await runMergeTool(run, tool, file);
      let resolved = false;
      // Judged by the working tree, not by what git said (ADR-0030).
      await deps.runRepoMutation(deps.repo(), async () => {
        resolved = !(await unmergedFiles(git)).includes(file);
      });
      logger.log(
        `mergeTool: ${tool} on ${file} exited ${outcome.exitCode}; ${resolved ? "resolved" : "still in conflict"}`
      );
      // Said as "exited", not "closed": a GUI tool that forks returns at once,
      // and a terminal tool (vimdiff as `merge.tool`) fails with no terminal
      // to run in. Either way git has put the file back from its backup, so
      // what the tool saves afterwards is the user's to mark resolved.
      if (!resolved) void prompts.showWarning(l10n.t("mergeTool.unresolved", file, tool));
    } catch (e: unknown) {
      // Its host gone while the tool was open (#450): nobody left to tell.
      if (isGitAborted(e)) logger.log(`mergeTool: ${e.message}`);
      else void prompts.showError(l10n.t("mergeTool.failed", formatGitError(e)));
    } finally {
      open = null;
    }
  };

  const confirmResolve = async (
    files: readonly string[],
    texts: ReadonlyMap<string, string> = new Map()
  ): Promise<boolean> => {
    const onDisk = await filesWithConflictMarkers(
      deps.repo(),
      files.filter((file) => !texts.has(file))
    );
    const marked = files.filter((file) => {
      const text = texts.get(file);
      return text === undefined ? onDisk.includes(file) : holdsConflictMarker(text);
    });
    if (marked.length === 0) return true;
    const answer = await prompts.choose(
      marked.length === 1
        ? l10n.t("conflict.markersRemain", marked[0])
        : l10n.t("conflict.markersRemainMany", marked.length),
      {
        ...(marked.length > 1 && { detail: marked.join("\n") }),
        actions: [{ label: l10n.t("conflict.markResolvedAnyway"), value: true }]
      }
    );
    return answer === true;
  };

  return { mergeTool, confirmResolve };
}
