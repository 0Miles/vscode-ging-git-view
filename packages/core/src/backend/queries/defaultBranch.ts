import type { SimpleGit } from "simple-git";

import {
  branchKeyFromRefname,
  parseRefnames,
  PRIMARY_BRANCHES,
  refnameFromBranchKey,
  REMOTE_PREFIX,
  splitRemoteRef
} from "@ging/shared/backend/utils/branchRef";

/** The remote names appearing in a ref list, `origin` first when present. */
function remotesIn(refs: readonly string[]): string[] {
  const seen: string[] = [];
  for (const ref of refs) {
    const split = splitRemoteRef(ref);
    if (split === null || seen.includes(split.remote)) continue;
    seen.push(split.remote);
  }
  return seen.includes("origin") ? ["origin", ...seen.filter((r) => r !== "origin")] : seen;
}

/** The refnames in `git for-each-ref --format=%(refname)` output. */
function refnameSet(raw: string): Set<string> {
  return new Set(raw.split("\n").map((line) => line.trim()));
}

/** The full refname of the branch `ref` names, for a caller with no ref list
 *  at hand; see {@link refnameFromBranchKey}. Only a `remotes/…` name has to
 *  be looked up. One that cannot be reads as a local branch. */
export async function branchRefname(git: SimpleGit, ref: string): Promise<string> {
  let raw = "";
  if (ref.startsWith(REMOTE_PREFIX)) {
    try {
      raw = await git.raw(["for-each-ref", "--format=%(refname)", "refs/" + ref]);
    } catch {
      /* as above */
    }
  }
  return refnameFromBranchKey(ref, refnameSet(raw));
}

export type DefaultBranch = {
  /** As {@link resolveDefaultBranch} gives it. */
  branch: string;
  /** Its full refname: what to hand git (#781). */
  refname: string;
  /** Every branch's full refname, from the same read. */
  refnames: ReadonlySet<string>;
};

/** {@link resolveDefaultBranch} against the repo's own ref list — the entry
 *  point for callers that don't already hold one. Deliberately scans both
 *  namespaces regardless of what the view is showing (see the note on
 *  `allRefs` below), and reports null on a failed read, which disables every
 *  default-branch-derived feature. */
export async function detectDefaultBranch(git: SimpleGit): Promise<DefaultBranch | null> {
  try {
    const raw = await git.raw([
      "for-each-ref",
      "--format=%(refname)",
      "refs/heads",
      "refs/remotes"
    ]);
    const branch = await resolveDefaultBranch(git, parseRefnames(raw));
    if (branch === null) return null;
    const refnames = refnameSet(raw);
    return { branch, refname: refnameFromBranchKey(branch, refnames), refnames };
  } catch {
    return null;
  }
}

/**
 * The repo's default branch — the sole basis for merged-branch classification —
 * as a ref in branch-list format (`main`, or `remotes/origin/main`), or null
 * when it can't be determined. Callers disable merged classification entirely
 * on null rather than guessing: the marking promises "safe to delete", and the
 * wrong default branch would break that.
 *
 * Resolution order: `<remote>/HEAD` (origin first), then a primary branch on a
 * remote, then a local primary branch.
 *
 * `allRefs` must be the repo's **complete** ref list, not the subset the view
 * happens to be showing. Which branch is the default is a fact about the repo;
 * deriving it from the displayed list would make "show remote branches" silently
 * turn merged classification off in any repo whose default branch lives only
 * on the remote.
 */
export async function resolveDefaultBranch(
  git: SimpleGit,
  allRefs: readonly string[]
): Promise<string | null> {
  const available = new Set(allRefs);
  const remotes = remotesIn(allRefs);

  // Asked of every remote at once, then consumed in priority order: the answers
  // are independent, and all but the first are usually thrown away.
  const heads = await Promise.all(
    remotes.map(async (remote) => {
      try {
        // Not `--short`: how far git shortens depends on what else has the
        // name, so a tag `origin/main` turns it into `remotes/origin/main`.
        const raw = await git.raw(["symbolic-ref", "refs/remotes/" + remote + "/HEAD"]);
        const target = raw.split("\n")[0].trim();
        // One set by hand to a local branch says nothing about the remote's.
        return target.startsWith("refs/remotes/") ? branchKeyFromRefname(target) : null;
      } catch {
        return null; // this remote has no HEAD configured
      }
    })
  );
  for (const ref of heads) {
    if (ref !== null && available.has(ref)) return ref;
  }

  for (const remote of remotes) {
    for (const name of PRIMARY_BRANCHES) {
      const ref = REMOTE_PREFIX + remote + "/" + name;
      if (available.has(ref)) return ref;
    }
  }

  for (const name of PRIMARY_BRANCHES) {
    if (available.has(name)) return name;
  }

  return null;
}
