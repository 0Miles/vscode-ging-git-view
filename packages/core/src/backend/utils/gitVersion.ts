import type { SimpleGit } from "simple-git";

/** A git release, as `git --version` names it. */
export type GitVersion = { major: number; minor: number; patch: number };

/**
 * The release `git --version` printed, or null when the line names none.
 *
 * Distributions append their own words after the release — Apple's
 * `2.39.3 (Apple Git-146)`, Git for Windows' `2.45.1.windows.1` — so only the
 * leading `major.minor[.patch]` is read and the rest is ignored. A release
 * named without a patch number reads as patch 0.
 */
export function parseGitVersion(line: string): GitVersion | null {
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(line);
  if (match === null) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: match[3] === undefined ? 0 : Number(match[3])
  };
}

/** Whether `version` is `major.minor` or later. */
export function gitVersionAtLeast(
  version: GitVersion | null,
  major: number,
  minor: number
): boolean {
  if (version === null) return false;
  return version.major !== major ? version.major > major : version.minor >= minor;
}

/**
 * Whether the git that printed `line` knows the sequencer todo's `update-ref`
 * command, which git 2.38 added (with `rebase --update-refs`).
 *
 * Judged by the version rather than by trying it: a todo command is only read
 * while an interactive rebase is under way, so the one way to try it is to
 * start a rebase — which moves HEAD and writes `rebase-merge/` in the user's
 * repository — and then read the refusal, whose wording changes from one git
 * to the next. The version is a read with no side effects, and the command is
 * tied to a single release.
 */
export function supportsTodoUpdateRef(line: string): boolean {
  return gitVersionAtLeast(parseGitVersion(line), 2, 38);
}

/** What `git --version` printed, or null when git could not be run. */
export async function readGitVersionLine(git: SimpleGit): Promise<string | null> {
  try {
    return (await git.raw(["--version"])).trim();
  } catch {
    return null;
  }
}
