import { GitPluginError } from "simple-git";

/** A git run stopped because the signal it was handed aborted: the instance
 *  that started it disposed of, or the app quitting (#450). Nobody is left to
 *  tell, so it is logged, never shown (`isGitAborted`). */
export class GitAbortedError extends Error {
  /** `what` names the run: `git fetch`, say. */
  constructor(what: string) {
    super(`${what}: aborted`);
    this.name = "GitAbortedError";
  }
}

/** Whether `error` is a git run stopped by its abort signal: ours, or a
 *  git client's handed one (`gitClientFactory`'s `signal`, simple-git's
 *  `abort` plugin), which refuses a run once it has aborted and kills one
 *  under way (#615). */
export function isGitAborted(error: unknown): error is Error {
  return (
    error instanceof GitAbortedError ||
    (error instanceof GitPluginError && error.plugin === "abort")
  );
}

/** Everything git (via simple-git) said about a failure — the text the
 *  classifiers below read before `formatGitError` narrows it to one line. */
function rawGitErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Several git commands of one action that failed on their own, each under
 *  the name of what it was run for (a remote, say). The message is every
 *  failure's raw text, so the classifiers below see all of them; and
 *  `formatGitError` gives one labelled line per failure rather than picking
 *  one failure's line for all. */
export class LabelledGitErrors extends Error {
  constructor(readonly failures: readonly { label: string; error: unknown }[]) {
    super(failures.map((f) => rawGitErrorText(f.error)).join("\n"));
  }
}

/** Run `attempt` once per remote, concurrently, and settle only once every
 *  remote has answered (#264). A lone failure is thrown as it is, so one
 *  remote reads as it always has; several are thrown together as
 *  {@link LabelledGitErrors}, each under its remote's name, since git's own
 *  output names a remote only by URL. */
export async function attemptOnEachRemote(
  remotes: readonly string[],
  attempt: (remote: string) => Promise<unknown>
): Promise<void> {
  const outcomes = await Promise.allSettled(remotes.map(attempt));
  const failures = outcomes.flatMap((outcome, i) =>
    outcome.status === "rejected" ? [{ label: remotes[i], error: outcome.reason }] : []
  );
  if (failures.length === 1) throw failures[0].error;
  if (failures.length > 1) throw new LabelledGitErrors(failures);
}

/** Lines git itself writes around a remote's failure, never ssh's reason for
 *  it: hints and warnings, clone's banner, and `fetch --all`'s progress — the
 *  `Fetching <remote>` header, the `From <url>` / `To <url>` heading and a ref
 *  update (` * [new branch] x -> origin/x`, `   abc..def  main -> origin/main`),
 *  which belong to the remote fetched just before the failing one (#533). */
const GIT_OWN_LINE = /^(?:hint|warning|fatal|error):|^(?:Cloning into|Fetching|From|To) |\s->\s/i;

/** Turn a noisy git / simple-git error into a concise, human-readable message.
 *
 *  simple-git concatenates the failed command's stdout and stderr into
 *  `Error.message`, so the cause the user actually cares about is usually one
 *  of a few well-known line shapes buried in a wall of output (progress lines,
 *  hints, decorative separators). Rather than surface the whole dump, we pick
 *  the most informative line, preferring — in order — a remote-provided reason
 *  (push hooks, branch protection), a push/fetch rejection reason, then git's
 *  own `fatal:` / `error:` line. Falls back to the first meaningful line.
 *
 *  The result is always one line (one per failure for {@link LabelledGitErrors}):
 *  `status` crosses the bridge as it, and the batch dialog joins one per ref
 *  (#533). Several remote reasons, or ssh's reason in front of git's catch-all,
 *  are joined with a space. That `fatal:` / `error:` stay English is
 *  `gitChildEnv`'s doing (`LC_MESSAGES=C`, `LANGUAGE=C`). */
export function formatGitError(error: unknown): string {
  if (error instanceof LabelledGitErrors) {
    return error.failures.map((f) => f.label + ": " + formatGitError(f.error)).join("\n");
  }
  const raw = rawGitErrorText(error);
  const lines = raw
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return raw.trim();

  // 1. Reasons the remote reported (pre-receive hook, branch protection, server
  //    policy). Strip the "remote:" prefix and drop decorative separator lines.
  const remote = lines
    .filter((line) => line.startsWith("remote:"))
    .map((line) => line.slice("remote:".length).trim())
    .filter((line) => line.length > 0 && !/^[=\-*!_.\s]+$/.test(line));
  if (remote.length > 0) return remote.join(" ");

  // 2. A push/fetch rejection carries its reason in parentheses, e.g.
  //    "! [rejected] main -> main (non-fast-forward)".
  const rejected = lines.find(
    (line) => line.includes("[rejected]") || line.includes("[remote rejected]")
  );
  if (rejected !== undefined) return rejected.replace(/^!\s*/, "");

  // 3. git's primary error line wins (strip the redundant prefix).
  const fatalAt = lines.findIndex((line) => /^(fatal|error):/i.test(line));
  if (fatalAt !== -1) {
    const fatal = lines[fatalAt].replace(/^(fatal|error):\s*/i, "");
    // git's catch-all when ssh gave up; ssh says why on the line before it
    // ("Host key verification failed.", "Permission denied (publickey).").
    const before = lines[fatalAt - 1];
    if (
      fatal !== "Could not read from remote repository." ||
      before === undefined ||
      GIT_OWN_LINE.test(before)
    ) {
      return fatal;
    }
    return before + " " + fatal;
  }

  // 4. Nothing recognisable — surface the first non-empty line.
  return lines[0];
}

/** Whether git refused an operation only because a branch is not fully merged
 *  (so the same delete with `-D` would succeed).
 *
 *  git puts the branch name and the refusal on its `error:` line, but the hint
 *  that identifies the case — the literal command `git branch -D`, which stays
 *  in English across locales — on the *next* line:
 *
 *      error: The branch 'x' is not fully merged.
 *      If you are sure you want to delete it, run 'git branch -D x'.
 *
 *  `formatGitError` keeps only the first of those, so this must be read off the
 *  **raw** error, before formatting — a caller that classifies the formatted
 *  message can never match. */
export function isNotFullyMergedError(error: unknown): boolean {
  return rawGitErrorText(error).includes("git branch -D");
}

/** Whether a force-with-lease push was refused because the remote tip is not
 *  integrated into the local branch (`push.useForceIfIncludes`, ADR-0025):
 *
 *      ! [rejected]        x -> x (remote ref updated since checkout)
 *
 *  The reason in parentheses is not translated by git, unlike the hints that
 *  follow it, so it is what this matches. Read off the raw error like
 *  {@link isNotFullyMergedError}. It does not mean the remote has new commits:
 *  a branch with no reflog is refused the same way. */
export function isRemoteUpdatedSinceCheckoutError(error: unknown): boolean {
  return rawGitErrorText(error).includes("remote ref updated since checkout");
}

/** Whether a force-with-lease push was refused before the integration check
 *  ever ran, because the local remote-tracking ref does not match the remote:
 *  there is none while the remote has the branch, or it is out of date (behind,
 *  or the remote was rewound or has diverged).
 *
 *      ! [rejected]        x -> x (stale info)
 *
 *  Untranslated like {@link isRemoteUpdatedSinceCheckoutError}'s reason. */
export function isStaleLeaseInfoError(error: unknown): boolean {
  return rawGitErrorText(error).includes("(stale info)");
}

/** What git ends with when a worktree's folder in the git dir goes while it
 *  reads the worktrees, as git 2.51 says it; the second path may be relative
 *  to where git runs:
 *
 *      fatal: Invalid path '/repo/.git/worktrees/w': No such file or directory
 *      fatal: failed to read .git/worktrees/w/commondir: No such file or directory
 *
 *  Removing the last linked worktree takes `worktrees` itself with it. */
const WORKTREE_REMOVED_MEANWHILE = [
  /Invalid path '(?:.*[/\\])?worktrees(?:[/\\][^/\\]+)?'/,
  /failed to read (?:.*[/\\])?worktrees[/\\][^/\\]+[/\\]commondir\b/
];

/** Whether a read of git's failed only because a worktree was removed while
 *  it ran (#800): git reads the worktrees one by one, for `git worktree list`
 *  and `git branch` alike, and gives up on one gone halfway. Asked again, it
 *  answers with those left. Takes an error, or what git printed on stderr;
 *  that it is in English is `gitChildEnv`'s doing. */
export function isWorktreeRemovedMeanwhileError(error: unknown): boolean {
  const text = rawGitErrorText(error);
  return WORKTREE_REMOVED_MEANWHILE.some((said) => said.test(text));
}

/** What `read`, a read of git's, answers; asked once more, and only once,
 *  when a worktree was removed while it ran. */
export async function readPastWorktreeRemoval<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!isWorktreeRemovedMeanwhileError(error)) throw error;
    return read();
  }
}
