import type { SimpleGit } from "simple-git";

import { refnameFromBranchKey } from "@ging/shared/backend/utils/branchRef";

const REMOTES = "refs/remotes/";

/**
 * The remote-tracking refs the local branches among `branchNames` have as their
 * upstream, as full refnames, less those the branch filter names already.
 *
 * Only what git is configured to track counts: a branch without an upstream
 * gets none, however a remote branch is called. Left out as well are an
 * upstream that is another local branch, one whose remote is hidden, and one
 * that is gone — the configuration outlives a pruned ref, and a revision git
 * cannot resolve fails the whole `git log`.
 *
 * Every ref is listed, rather than each branch's `%(upstream:track)` read for
 * its `[gone]`: that would have git count how far each has diverged.
 */
export async function upstreamRefs(
  git: SimpleGit,
  branchNames: readonly string[],
  hiddenRemotes: readonly string[]
): Promise<string[]> {
  let raw: string;
  try {
    raw = await git.raw([
      "for-each-ref",
      "--format=%(refname)%09%(upstream)",
      "refs/heads",
      "refs/remotes"
    ]);
  } catch {
    // Best-effort: the filtered branches are still shown.
    return [];
  }
  const upstreamOf = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const [refname, upstream = ""] = line.split("\t");
    if (refname !== "") upstreamOf.set(refname, upstream);
  }
  const refnames = new Set(upstreamOf.keys());
  const filtered = branchNames.map((branch) => refnameFromBranchKey(branch, refnames));
  const upstreams = new Set<string>();
  for (const refname of filtered) {
    const upstream = upstreamOf.get(refname) ?? "";
    if (!upstream.startsWith(REMOTES) || !refnames.has(upstream)) continue;
    if (filtered.includes(upstream)) continue;
    if (hiddenRemotes.some((remote) => upstream.startsWith(REMOTES + remote + "/"))) continue;
    upstreams.add(upstream);
  }
  return [...upstreams];
}
